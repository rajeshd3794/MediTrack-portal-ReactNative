"""
High-Concurrency, Connection-Pooled & Read-Replica-Aware Supabase Data Layer.

Designed for 3M+ users:
  - Persistent requests.Session with HTTPAdapter connection pooling (pool_maxsize=200)
  - Automatic transient retry with exponential backoff on 502/503/504/429
  - Explicit connect/read timeouts so slow DB calls never stall API workers
  - Read-replica distribution via SUPABASE_READ_URLS (round-robin SELECTs)
  - Keyset / cursor pagination (gt/lt/limit/range) for O(1) deep paging
"""

from __future__ import annotations

import itertools
import os
import threading
from typing import Any, Dict, List, Optional

import requests
from dotenv import load_dotenv
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_ANON_KEY", "")
DB_POOL_CONNECTIONS = int(os.getenv("DB_POOL_CONNECTIONS", "100"))
DB_POOL_MAXSIZE = int(os.getenv("DB_POOL_MAXSIZE", "200"))
DB_CONNECT_TIMEOUT = float(os.getenv("DB_CONNECT_TIMEOUT", "3.0"))
DB_READ_TIMEOUT = float(os.getenv("DB_READ_TIMEOUT", "10.0"))

_RAW_READ_URLS = [
    u.strip().rstrip("/")
    for u in os.getenv("SUPABASE_READ_URLS", "").split(",")
    if u.strip()
]
SUPABASE_READ_URLS: List[str] = _RAW_READ_URLS or ([SUPABASE_URL] if SUPABASE_URL else [])


def _build_pooled_session() -> requests.Session:
    session = requests.Session()
    retry_strategy = Retry(
        total=2,
        backoff_factor=0.15,
        status_forcelist=[429, 502, 503, 504],
        allowed_methods=["GET", "HEAD", "OPTIONS"],
        raise_on_status=False,
    )
    adapter = HTTPAdapter(
        pool_connections=DB_POOL_CONNECTIONS,
        pool_maxsize=DB_POOL_MAXSIZE,
        max_retries=retry_strategy,
    )
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    session.headers.update(
        {
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Connection": "keep-alive",
        }
    )
    return session


_HTTP_SESSION = _build_pooled_session()
_READ_LOCK = threading.Lock()
_READ_CYCLE = itertools.cycle(SUPABASE_READ_URLS) if SUPABASE_READ_URLS else None


def _next_read_base_url() -> str:
    if not _READ_CYCLE:
        return SUPABASE_URL
    with _READ_LOCK:
        return next(_READ_CYCLE)


def handle_request(resp: requests.Response):
    try:
        resp.raise_for_status()
        if not resp.content:
            return []
        return resp.json()
    except requests.exceptions.HTTPError as e:
        if resp.status_code in [404, 400]:
            return []
        raise e


class SupabaseTableProxy:
    def __init__(self, table_name: str, base_url: str, key: str):
        self.table_name = table_name
        self.base_url = base_url
        self.endpoint = f"{base_url}/rest/v1/{table_name}"
        self.headers = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }

    def insert(self, data):
        parent = self

        class Action:
            def execute(self):
                resp = _HTTP_SESSION.post(
                    parent.endpoint,
                    json=data,
                    headers=parent.headers,
                    timeout=(DB_CONNECT_TIMEOUT, DB_READ_TIMEOUT),
                )
                data_parsed = handle_request(resp)
                return type("Resp", (object,), {"data": data_parsed})()

        return Action()

    def select(self, columns: str = "*"):
        class Action:
            def __init__(self, parent: SupabaseTableProxy):
                self.parent = parent
                self.params: Dict[str, Any] = {"select": columns}
                self.order_col: Optional[str] = None
                self.order_desc: bool = False
                self.eq_filters: Dict[str, str] = {}
                self.or_filter: Optional[str] = None
                self.limit_val: Optional[int] = None
                self.offset_val: Optional[int] = None

            def eq(self, column: str, value: Any):
                self.eq_filters[column] = f"eq.{value}"
                return self

            def gt(self, column: str, value: Any):
                self.eq_filters[column] = f"gt.{value}"
                return self

            def lt(self, column: str, value: Any):
                self.eq_filters[column] = f"lt.{value}"
                return self

            def ilike(self, column: str, value: Any):
                self.eq_filters[column] = f"ilike.{value}"
                return self

            def or_(self, filter_string: str):
                self.or_filter = f"({filter_string})"
                return self

            def order(self, column: str, desc: bool = False):
                self.order_col = column
                self.order_desc = desc
                return self

            def limit(self, count: int):
                self.limit_val = max(1, min(int(count), 500))
                return self

            def offset(self, count: int):
                self.offset_val = max(0, int(count))
                return self

            def execute(self):
                params = self.params.copy()
                params.update(self.eq_filters)
                if self.or_filter:
                    params["or"] = self.or_filter
                if self.order_col:
                    params["order"] = f"{self.order_col}.{'desc' if self.order_desc else 'asc'}"
                if self.limit_val is not None:
                    params["limit"] = str(self.limit_val)
                if self.offset_val is not None:
                    params["offset"] = str(self.offset_val)

                read_base = _next_read_base_url()
                read_endpoint = f"{read_base}/rest/v1/{self.parent.table_name}"
                resp = _HTTP_SESSION.get(
                    read_endpoint,
                    params=params,
                    headers=self.parent.headers,
                    timeout=(DB_CONNECT_TIMEOUT, DB_READ_TIMEOUT),
                )
                data_parsed = handle_request(resp)
                return type("Resp", (object,), {"data": data_parsed})()

        return Action(self)

    def update(self, data):
        class Action:
            def __init__(self, parent: SupabaseTableProxy):
                self.parent = parent
                self.or_filter: Optional[str] = None
                self.eq_filter: Dict[str, str] = {}

            def or_(self, filter_string: str):
                self.or_filter = f"({filter_string})"
                return self

            def eq(self, column: str, value: Any):
                self.eq_filter[column] = f"eq.{value}"
                return self

            def ilike(self, column: str, value: Any):
                self.eq_filter[column] = f"ilike.{value}"
                return self

            def execute(self):
                params: Dict[str, str] = {}
                if self.or_filter:
                    params["or"] = self.or_filter
                if self.eq_filter:
                    params.update(self.eq_filter)

                resp = _HTTP_SESSION.patch(
                    self.parent.endpoint,
                    params=params,
                    json=data,
                    headers=self.parent.headers,
                    timeout=(DB_CONNECT_TIMEOUT, DB_READ_TIMEOUT),
                )
                data_parsed = handle_request(resp)
                return type("Resp", (object,), {"data": data_parsed})()

        return Action(self)

    def delete(self):
        class Action:
            def __init__(self, parent: SupabaseTableProxy):
                self.parent = parent
                self.or_filter: Optional[str] = None
                self.eq_filter: Optional[Dict[str, str]] = None

            def or_(self, filter_string: str):
                self.or_filter = f"({filter_string})"
                return self

            def eq(self, column: str, value: Any):
                self.eq_filter = {column: f"eq.{value}"}
                return self

            def execute(self):
                params: Dict[str, str] = {}
                if self.or_filter:
                    params["or"] = self.or_filter
                if self.eq_filter:
                    params.update(self.eq_filter)

                resp = _HTTP_SESSION.delete(
                    self.parent.endpoint,
                    params=params,
                    headers=self.parent.headers,
                    timeout=(DB_CONNECT_TIMEOUT, DB_READ_TIMEOUT),
                )
                if resp.status_code not in [204, 404, 400]:
                    resp.raise_for_status()
                return type("Resp", (object,), {"data": []})()

        return Action(self)


class SupabaseClientMock:
    def table(self, table_name: str) -> SupabaseTableProxy:
        return SupabaseTableProxy(table_name, SUPABASE_URL, SUPABASE_KEY)

    def rpc(self, fn_name: str, payload: dict):
        endpoint = f"{SUPABASE_URL}/rest/v1/rpc/{fn_name}"
        headers = {
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": "application/json",
        }
        resp = _HTTP_SESSION.post(
            endpoint,
            json=payload,
            headers=headers,
            timeout=(DB_CONNECT_TIMEOUT, DB_READ_TIMEOUT),
        )
        if resp.status_code == 404:
            return type("Resp", (object,), {"data": None, "status_code": 404})()
        resp.raise_for_status()
        return type("Resp", (object,), {"data": resp.json(), "status_code": resp.status_code})()

    def pool_info(self) -> Dict[str, Any]:
        return {
            "pool_connections": DB_POOL_CONNECTIONS,
            "pool_maxsize": DB_POOL_MAXSIZE,
            "connect_timeout_sec": DB_CONNECT_TIMEOUT,
            "read_timeout_sec": DB_READ_TIMEOUT,
            "read_replicas_configured": len(SUPABASE_READ_URLS),
        }


supabase = SupabaseClientMock()
