"""
Application-Layer Backend Load Balancer & Traffic Router for MediTrack API.

Distributes traffic across backend API servers under high load (3M+ users):
  - Supports 4 routing strategies:
      * adaptive (active_connections + EWMA latency + weight + error rate)
      * least_connections
      * weighted_round_robin (NGINX smooth weighted round-robin)
      * consistent_hash (deterministic SHA-256 affinity for cache locality)
  - Per-node circuit breaker with automatic failover and half-open recovery
  - Worker concurrency backpressure / load-shedding with Retry-After
  - Reverse-proxy forwarding to peer nodes when UPSTREAM_API_NODES & LB_PROXY_MODE=true
"""

from __future__ import annotations

import hashlib
import os
import socket
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response


@dataclass
class UpstreamNode:
    node_id: str
    url: str
    weight: int = 1
    is_local: bool = False
    active_connections: int = 0
    total_requests: int = 0
    failed_requests: int = 0
    consecutive_failures: int = 0
    ewma_latency_ms: float = 12.0
    circuit_state: str = "closed"  # closed | open | half_open
    circuit_open_until: float = 0.0
    current_weight: int = 0
    last_checked_at: float = field(default_factory=time.time)

    def is_available(self, now: float) -> bool:
        if self.circuit_state == "open":
            if now >= self.circuit_open_until:
                self.circuit_state = "half_open"
                return True
            return False
        return True

    def adaptive_score(self) -> float:
        error_rate = self.failed_requests / max(1, self.total_requests)
        latency_factor = max(self.ewma_latency_ms, 5.0)
        penalty = 1.0 + (error_rate * 5.0)
        return ((self.active_connections + 1) * latency_factor * penalty) / max(1, self.weight)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "node_id": self.node_id,
            "url": self.url,
            "weight": self.weight,
            "is_local": self.is_local,
            "active_connections": self.active_connections,
            "total_requests": self.total_requests,
            "failed_requests": self.failed_requests,
            "ewma_latency_ms": round(self.ewma_latency_ms, 2),
            "circuit_state": self.circuit_state,
            "score": round(self.adaptive_score(), 2),
        }


class LoadBalancer:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.strategy = os.getenv("LB_STRATEGY", "adaptive").strip().lower()
        self.proxy_mode = os.getenv("LB_PROXY_MODE", "false").strip().lower() == "true"
        self.cb_failure_threshold = max(2, int(os.getenv("CB_FAILURE_THRESHOLD", "5")))
        self.cb_recovery_seconds = max(5, int(os.getenv("CB_RECOVERY_SECONDS", "30")))
        self.max_concurrent = max(100, int(os.getenv("MAX_CONCURRENT_REQUESTS", "2500")))
        self.worker_id = f"{socket.gethostname()}-pid-{os.getpid()}"
        self.active_local_requests = 0
        self.shed_requests = 0
        self.proxied_requests = 0

        self._proxy_session = requests.Session()
        adapter = HTTPAdapter(
            pool_connections=100,
            pool_maxsize=200,
            max_retries=Retry(total=1, backoff_factor=0.05, status_forcelist=[502, 503, 504]),
        )
        self._proxy_session.mount("http://", adapter)
        self._proxy_session.mount("https://", adapter)

        self.nodes: List[UpstreamNode] = self._build_initial_pool()

    def _build_initial_pool(self) -> List[UpstreamNode]:
        raw = os.getenv("UPSTREAM_API_NODES", "").strip()
        parsed: List[UpstreamNode] = []
        if raw:
            for idx, item in enumerate(raw.split(","), start=1):
                spec = item.strip()
                if not spec:
                    continue
                weight = 1
                if "|weight=" in spec:
                    url_part, w_part = spec.split("|weight=", 1)
                    try:
                        weight = max(1, int(w_part.strip()))
                    except ValueError:
                        weight = 1
                else:
                    url_part = spec
                parsed.append(
                    UpstreamNode(
                        node_id=f"upstream-node-{idx}",
                        url=url_part.strip().rstrip("/"),
                        weight=weight,
                        is_local=False,
                    )
                )

        # Always register local worker so standalone & multi-worker deployments work seamlessly
        local_port = os.getenv("PORT", "3000")
        parsed.append(
            UpstreamNode(
                node_id=f"local-{self.worker_id}",
                url=f"http://127.0.0.1:{local_port}",
                weight=int(os.getenv("LOCAL_NODE_WEIGHT", "2")),
                is_local=True,
            )
        )
        return parsed

    def select_node(self, affinity_key: str = "", prefer_remote: bool = False) -> UpstreamNode:
        now = time.time()
        with self._lock:
            candidates = [n for n in self.nodes if n.is_available(now)]
            if prefer_remote:
                remote_only = [n for n in candidates if not n.is_local]
                if remote_only:
                    candidates = remote_only
            if not candidates:
                # Fail-open to local worker when every remote circuit is open
                candidates = [n for n in self.nodes if n.is_local] or self.nodes

            if self.strategy == "least_connections":
                chosen = min(candidates, key=lambda n: (n.active_connections / max(1, n.weight), n.ewma_latency_ms))
            elif self.strategy == "weighted_round_robin":
                total_weight = sum(max(1, n.weight) for n in candidates)
                best = candidates[0]
                for node in candidates:
                    node.current_weight += max(1, node.weight)
                    if node.current_weight > best.current_weight:
                        best = node
                best.current_weight -= total_weight
                chosen = best
            elif self.strategy == "consistent_hash" and affinity_key:
                digest = int(hashlib.sha256(affinity_key.encode("utf-8")).hexdigest(), 16)
                chosen = candidates[digest % len(candidates)]
            else:
                # Default: adaptive load-aware routing (connections + latency + error rate + weight)
                chosen = min(candidates, key=lambda n: n.adaptive_score())

            chosen.active_connections += 1
            chosen.total_requests += 1
            return chosen

    def release_node(self, node: UpstreamNode, latency_ms: float, failed: bool = False) -> None:
        now = time.time()
        with self._lock:
            node.active_connections = max(0, node.active_connections - 1)
            node.ewma_latency_ms = (0.8 * node.ewma_latency_ms) + (0.2 * max(latency_ms, 0.5))
            node.last_checked_at = now

            if failed:
                node.failed_requests += 1
                node.consecutive_failures += 1
                if node.consecutive_failures >= self.cb_failure_threshold and not node.is_local:
                    node.circuit_state = "open"
                    node.circuit_open_until = now + self.cb_recovery_seconds
            else:
                node.consecutive_failures = 0
                if node.circuit_state in ("open", "half_open"):
                    node.circuit_state = "closed"
                    node.circuit_open_until = 0.0

    def has_remote_peers(self) -> bool:
        return any(not n.is_local for n in self.nodes)

    def forward_to_peer(self, node: UpstreamNode, request: Request, body: bytes) -> Response:
        target_url = f"{node.url}{request.url.path}"
        if request.url.query:
            target_url = f"{target_url}?{request.url.query}"

        fwd_headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower() not in ("host", "content-length", "connection")
        }
        fwd_headers["X-Forwarded-By-LB"] = self.worker_id
        fwd_headers["X-LB-Hop"] = str(int(request.headers.get("x-lb-hop", "0")) + 1)

        upstream_resp = self._proxy_session.request(
            method=request.method,
            url=target_url,
            headers=fwd_headers,
            data=body if body else None,
            timeout=(3.0, 12.0),
        )
        resp_headers = {
            k: v
            for k, v in upstream_resp.headers.items()
            if k.lower() not in ("transfer-encoding", "connection", "content-encoding", "content-length")
        }
        resp_headers["X-Upstream-Node"] = node.node_id
        resp_headers["X-Load-Balancer-Proxied"] = "true"
        with self._lock:
            self.proxied_requests += 1
        return Response(
            content=upstream_resp.content,
            status_code=upstream_resp.status_code,
            headers=resp_headers,
            media_type=upstream_resp.headers.get("content-type"),
        )

    def get_pool_status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "worker_id": self.worker_id,
                "strategy": self.strategy,
                "proxy_mode": self.proxy_mode,
                "active_local_requests": self.active_local_requests,
                "max_concurrent_requests": self.max_concurrent,
                "utilization_percent": round((self.active_local_requests / self.max_concurrent) * 100.0, 2),
                "proxied_requests": self.proxied_requests,
                "shed_requests": self.shed_requests,
                "healthy_nodes": sum(1 for n in self.nodes if n.circuit_state != "open"),
                "total_nodes": len(self.nodes),
                "nodes": [n.to_dict() for n in self.nodes],
            }


load_balancer = LoadBalancer()


class LoadBalancerMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        start = time.perf_counter()
        client_ip = request.client.host if request.client else "unknown"
        affinity_key = f"{client_ip}:{request.headers.get('x-client-id', '')}"

        # Prevent proxy loops when forwarding between cluster peers
        hop_count = int(request.headers.get("x-lb-hop", "0"))

        with load_balancer._lock:
            overloaded = load_balancer.active_local_requests >= load_balancer.max_concurrent
            if not overloaded:
                load_balancer.active_local_requests += 1

        prefer_remote = (load_balancer.proxy_mode or overloaded) and load_balancer.has_remote_peers() and hop_count < 2
        if overloaded and not prefer_remote and not request.url.path.startswith("/health"):
            with load_balancer._lock:
                load_balancer.shed_requests += 1
            return JSONResponse(
                status_code=503,
                content={
                    "success": False,
                    "detail": "Server busy under peak traffic. Please retry shortly.",
                },
                headers={"Retry-After": "2", "X-Served-By": load_balancer.worker_id},
            )

        selected = load_balancer.select_node(affinity_key=affinity_key, prefer_remote=prefer_remote)
        failed = False
        try:
            if not selected.is_local and prefer_remote:
                body = await request.body()
                try:
                    response = load_balancer.forward_to_peer(selected, request, body)
                except Exception:
                    failed = True
                    # Automatic failover to local worker if remote peer fails
                    response = await call_next(request)
            else:
                response = await call_next(request)
                if response.status_code >= 500:
                    failed = True
        except Exception:
            failed = True
            raise
        finally:
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            load_balancer.release_node(selected, elapsed_ms, failed=failed)
            if not overloaded:
                with load_balancer._lock:
                    load_balancer.active_local_requests = max(0, load_balancer.active_local_requests - 1)

        response.headers["X-Served-By"] = load_balancer.worker_id
        response.headers["X-Upstream-Node"] = selected.node_id
        response.headers["X-Load-Balancer-Strategy"] = load_balancer.strategy
        response.headers["X-Response-Time-Ms"] = f"{elapsed_ms:.2f}"
        response.headers["X-Active-Connections"] = str(selected.active_connections)
        return response
