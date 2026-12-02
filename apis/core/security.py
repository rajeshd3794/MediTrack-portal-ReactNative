"""
Defense-in-Depth Application Security Shield for MediTrack Backend API.

Protects Web, Android, and iOS API traffic against common attack vectors:
  - Constant-time API key verification (prevents timing attacks)
  - HMAC-SHA256 stateless signed session tokens with expiration & role claims
  - Web Application Firewall (WAF) payload inspection blocking SQLi, XSS,
    path traversal, command injection, null-byte attacks, and oversized payloads
  - Sliding-window per-IP rate limiting + progressive auth brute-force lockout
  - Strict HTTP security headers (HSTS, CSP, X-Frame-Options, nosniff, COOP)
  - Structured security event audit ring buffer
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, Optional, Tuple

from dotenv import load_dotenv
from fastapi import HTTPException, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

load_dotenv()

security = HTTPBearer()
API_KEY = os.getenv("MEDITRACK_API_KEY", "mtk_live_48f98c8dfa42k3jds8dj23kx1")
SESSION_SECRET = os.getenv("MEDITRACK_SESSION_SECRET", f"mtk_hmac_{API_KEY}")
MAX_REQUEST_BODY_BYTES = int(os.getenv("MAX_REQUEST_BODY_BYTES", str(1024 * 1024)))  # 1 MB

# Compiled WAF threat detection patterns
WAF_PATTERNS: Tuple[Tuple[str, re.Pattern], ...] = (
    ("sql_injection", re.compile(r"(\bunion\s+(all\s+)?select\b|;\s*(drop|truncate|alter|delete)\s+table|\bor\s+1\s*=\s*1\b|\bsleep\s*\(\s*\d+|\bbenchmark\s*\()", re.IGNORECASE)),
    ("xss_attack", re.compile(r"(<\s*script\b|</\s*script|javascript\s*:|on(error|load|click|mouseover)\s*=|<\s*iframe\b|<\s*object\b)", re.IGNORECASE)),
    ("path_traversal", re.compile(r"(\.\./|\.\.\\|%2e%2e%2f|%2e%2e\\|/etc/passwd|/proc/self)", re.IGNORECASE)),
    ("command_injection", re.compile(r"(;\s*(cat|ls|rm|wget|curl|nc|bash|sh|powershell)\s+|\|\s*(bash|sh|cmd)\b|\$\([^)]+\))", re.IGNORECASE)),
    ("null_byte", re.compile(r"(\x00|%00)")),
)


def verify_api_key(credentials: HTTPAuthorizationCredentials = Security(security)) -> str:
    if credentials.scheme != "Bearer":
        raise HTTPException(status_code=401, detail="Invalid authentication scheme.")
    if not hmac.compare_digest(credentials.credentials or "", API_KEY):
        raise HTTPException(status_code=403, detail="Invalid or expired API key.")
    return credentials.credentials


def detect_threat(value: str) -> Optional[str]:
    if not value:
        return None
    for threat_name, pattern in WAF_PATTERNS:
        if pattern.search(value):
            return threat_name
    return None


def sanitize_value(value: str, max_len: int = 1000) -> str:
    if not isinstance(value, str):
        return str(value)
    cleaned = value.replace("\x00", "").replace("<", "").replace(">", "").strip()
    return cleaned[:max_len]


# --- Signed Stateless Session Tokens (HMAC-SHA256) ---

def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_session_token(subject: str, role: str, ttl_seconds: int = 86400) -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "MTK-JWT"}
    payload = {
        "sub": subject.strip().lower(),
        "role": role.strip().lower(),
        "iat": now,
        "exp": now + max(60, ttl_seconds),
        "jti": secrets.token_hex(12),
    }
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(SESSION_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{p_b64}.{_b64url_encode(sig)}"


def verify_session_token(token: str, expected_role: Optional[str] = None) -> Optional[Dict[str, Any]]:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        h_b64, p_b64, sig_b64 = parts
        signing_input = f"{h_b64}.{p_b64}".encode("ascii")
        expected_sig = _b64url_encode(
            hmac.new(SESSION_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
        )
        if not hmac.compare_digest(sig_b64, expected_sig):
            return None
        payload = json.loads(_b64url_decode(p_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        if expected_role and payload.get("role") != expected_role.lower():
            return None
        return payload
    except Exception:
        return None


# --- Sliding-Window Rate Limiter & Brute-Force Shield ---

class SecurityShieldState:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.general_limit = int(os.getenv("RATE_LIMIT_PER_MIN", "180"))
        self.auth_limit = int(os.getenv("AUTH_RATE_LIMIT_PER_MIN", "25"))
        self.brute_force_threshold = int(os.getenv("BRUTE_FORCE_MAX_FAILURES", "8"))
        self.brute_force_lockout_sec = int(os.getenv("BRUTE_FORCE_LOCKOUT_SECONDS", "300"))
        self._buckets: Dict[str, Deque[float]] = {}
        self._failed_auth: Dict[str, Tuple[int, float, float]] = {}  # key -> (count, window_start, locked_until)
        self._blocked_waf = 0
        self._blocked_rate_limit = 0
        self._blocked_brute_force = 0
        self._recent_events: Deque[Dict[str, Any]] = deque(maxlen=100)

    def _log_event(self, event_type: str, ip: str, path: str, detail: str) -> None:
        self._recent_events.appendleft({
            "timestamp": int(time.time()),
            "event_type": event_type,
            "ip": ip,
            "path": path,
            "detail": detail,
        })

    def check_rate_limit(self, ip: str, path: str, is_auth: bool = False) -> Tuple[bool, int, int, int]:
        now = time.time()
        window = 60.0
        limit = self.auth_limit if is_auth else self.general_limit
        key = f"{'auth' if is_auth else 'api'}:{ip}"
        with self._lock:
            dq = self._buckets.setdefault(key, deque())
            cutoff = now - window
            while dq and dq[0] < cutoff:
                dq.popleft()
            if len(dq) >= limit:
                self._blocked_rate_limit += 1
                self._log_event("rate_limit_exceeded", ip, path, f"Exceeded {limit}/min")
                retry_after = max(1, int(window - (now - dq[0])))
                return False, limit, 0, retry_after
            dq.append(now)
            remaining = max(0, limit - len(dq))
            reset_in = max(1, int(window - (now - dq[0])))
            return True, limit, remaining, reset_in

    def check_brute_force(self, key: str) -> Tuple[bool, int]:
        now = time.time()
        with self._lock:
            rec = self._failed_auth.get(key)
            if not rec:
                return True, 0
            count, window_start, locked_until = rec
            if locked_until > now:
                self._blocked_brute_force += 1
                return False, max(1, int(locked_until - now))
            if now - window_start > 300:
                self._failed_auth.pop(key, None)
            return True, 0

    def record_auth_failure(self, key: str, ip: str = "unknown", path: str = "/login") -> int:
        now = time.time()
        with self._lock:
            rec = self._failed_auth.get(key)
            if not rec or (now - rec[1] > 300):
                count = 1
                window_start = now
            else:
                count = rec[0] + 1
                window_start = rec[1]
            locked_until = now + self.brute_force_lockout_sec if count >= self.brute_force_threshold else 0.0
            self._failed_auth[key] = (count, window_start, locked_until)
            if locked_until > 0:
                self._log_event("brute_force_lockout", ip, path, f"Locked key for {self.brute_force_lockout_sec}s")
            return count

    def clear_auth_failures(self, key: str) -> None:
        with self._lock:
            self._failed_auth.pop(key, None)

    def record_waf_block(self, threat: str, ip: str, path: str) -> None:
        with self._lock:
            self._blocked_waf += 1
            self._log_event("waf_blocked", ip, path, threat)

    def metrics(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "waf_enabled": True,
                "rate_limiting_enabled": True,
                "general_limit_per_min": self.general_limit,
                "auth_limit_per_min": self.auth_limit,
                "blocked_waf_attacks": self._blocked_waf,
                "blocked_rate_limit": self._blocked_rate_limit,
                "blocked_brute_force": self._blocked_brute_force,
                "active_lockouts": sum(1 for _, _, until in self._failed_auth.values() if until > time.time()),
                "recent_security_events": list(self._recent_events)[:20],
            }


security_shield = SecurityShieldState()


class SecurityShieldMiddleware(BaseHTTPMiddleware):
    AUTH_PATHS = ("/api/v1/admin/login", "/api/v1/admin/signup", "/api/v1/admin/password")

    async def dispatch(self, request: Request, call_next):
        client_ip = (
            request.headers.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else "unknown")
        )
        path = request.url.path

        # 1. Payload size guard (prevents memory exhaustion / DoS)
        content_len = request.headers.get("content-length")
        if content_len and content_len.isdigit() and int(content_len) > MAX_REQUEST_BODY_BYTES:
            security_shield.record_waf_block("payload_too_large", client_ip, path)
            return JSONResponse(
                status_code=413,
                content={"success": False, "detail": "Request payload exceeds maximum allowed size."},
            )

        # 2. Sliding-window Rate Limiter (skips Kubernetes/LB health probes)
        rate_headers: Dict[str, str] = {}
        if not path.startswith("/health"):
            is_auth = any(path.startswith(ap) for ap in self.AUTH_PATHS)
            allowed, limit, remaining, reset_sec = security_shield.check_rate_limit(client_ip, path, is_auth=is_auth)
            rate_headers = {
                "X-RateLimit-Limit": str(limit),
                "X-RateLimit-Remaining": str(remaining),
                "X-RateLimit-Reset": str(reset_sec),
            }
            if not allowed:
                return JSONResponse(
                    status_code=429,
                    content={"success": False, "detail": "Rate limit exceeded. Please retry after cooldown."},
                    headers={**rate_headers, "Retry-After": str(reset_sec)},
                )

        # 3. WAF Inspection on URL path, query string, and request body
        threat = detect_threat(path) or detect_threat(request.url.query)
        if not threat and request.method in ("POST", "PUT", "PATCH"):
            body_bytes = await request.body()
            if len(body_bytes) > MAX_REQUEST_BODY_BYTES:
                security_shield.record_waf_block("payload_too_large", client_ip, path)
                return JSONResponse(
                    status_code=413,
                    content={"success": False, "detail": "Request payload exceeds maximum allowed size."},
                )
            if body_bytes:
                body_text = body_bytes.decode("utf-8", errors="ignore")
                threat = detect_threat(body_text)

        if threat:
            security_shield.record_waf_block(threat, client_ip, path)
            return JSONResponse(
                status_code=403,
                content={"success": False, "detail": "Request blocked by MediTrack Security Shield."},
                headers={"X-Security-Shield": f"blocked:{threat}"},
            )

        response = await call_next(request)

        # 4. Defense-in-Depth HTTP Security Headers
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains; preload"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), payment=(), usb=()"
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Content-Security-Policy"] = "default-src 'self'; frame-ancestors 'none'; base-uri 'self'"
        response.headers["X-Security-Shield"] = "active"
        for k, v in rate_headers.items():
            response.headers[k] = v

        return response
