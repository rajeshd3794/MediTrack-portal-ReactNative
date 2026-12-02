import os
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
import uvicorn

from core.cache import cache_manager
from core.database import supabase
from core.load_balancer import LoadBalancerMiddleware, load_balancer
from core.security import SecurityShieldMiddleware, security_shield, verify_api_key
from patients.router import router as patients_router
from doctors.router import router as doctors_router
from appointments.router import router as appointments_router
from admin.router import router as admin_router

app = FastAPI(
    title="Meditrack Portal APIs",
    description="High-Scale (3M+ Users) Load-Balanced, Cached & Security-Shielded API for Meditrack Web, Android & iOS",
    version="2.0.0",
)

# Strict CORS origin allowlist (replaces unsafe wildcard '*' with credentials)
DEFAULT_ALLOWED_ORIGINS = [
    "https://meditrack-portal.surge.sh",
    "http://localhost:8081",
    "http://localhost:19006",
    "http://localhost:3000",
    "http://127.0.0.1:8081",
    "http://127.0.0.1:3000",
]
ENV_ORIGINS = [
    o.strip() for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()
]
ALLOWED_ORIGINS = list(dict.fromkeys(DEFAULT_ALLOWED_ORIGINS + ENV_ORIGINS))

# Middleware stack (added bottom-to-top; last added runs first on incoming requests)
app.add_middleware(GZipMiddleware, minimum_size=512)
app.add_middleware(LoadBalancerMiddleware)
app.add_middleware(SecurityShieldMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^https://([a-z0-9-]+--)?meditrack-portal\.surge\.sh$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Accept",
        "If-None-Match",
        "Idempotency-Key",
        "X-Client-Id",
        "X-Client-Platform",
        "X-Request-Nonce",
        "Bypass-Tunnel-Reminder",
    ],
    expose_headers=[
        "ETag",
        "X-Cache",
        "X-Served-By",
        "X-Upstream-Node",
        "X-Load-Balancer-Strategy",
        "X-Response-Time-Ms",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "X-Security-Shield",
    ],
)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    # Defense-in-depth: never expose stack traces or raw DB internals to callers
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "detail": "An internal server error occurred. Request has been logged.",
        },
    )


@app.get("/health/live")
async def liveness_probe():
    return {"status": "alive", "worker": load_balancer.worker_id}


@app.get("/health/ready")
async def readiness_probe():
    pool = load_balancer.get_pool_status()
    is_ready = pool["healthy_nodes"] > 0 and pool["utilization_percent"] < 95.0
    status_code = 200 if is_ready else 503
    return JSONResponse(
        status_code=status_code,
        content={
            "status": "ready" if is_ready else "degraded",
            "worker": pool["worker_id"],
            "healthy_nodes": pool["healthy_nodes"],
            "utilization_percent": pool["utilization_percent"],
            "cache_backend": cache_manager.backend_mode,
        },
    )


@app.get("/api/v1/health")
async def health_check():
    return {
        "status": "OK",
        "message": "Meditrack FastAPI Backend is running (3M+ scale architecture active).",
        "worker": load_balancer.worker_id,
        "load_balancer_strategy": load_balancer.strategy,
        "cache_backend": cache_manager.backend_mode,
        "security_shield": "active",
    }


@app.get("/api/v1/system/load-balancer", dependencies=[Depends(verify_api_key)], tags=["System"])
async def system_load_balancer_status():
    return {
        "success": True,
        "load_balancer": load_balancer.get_pool_status(),
        "database_pool": supabase.pool_info(),
    }


@app.get("/api/v1/system/cache", dependencies=[Depends(verify_api_key)], tags=["System"])
async def system_cache_metrics():
    return {
        "success": True,
        "cache": cache_manager.metrics(),
    }


@app.get("/api/v1/system/security", dependencies=[Depends(verify_api_key)], tags=["System"])
async def system_security_metrics():
    return {
        "success": True,
        "security": security_shield.metrics(),
    }


# Include routers
app.include_router(patients_router)
app.include_router(doctors_router)
app.include_router(appointments_router)
app.include_router(admin_router)

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 3000))
    workers = int(os.environ.get("WEB_CONCURRENCY", "1"))
    reload_enabled = os.environ.get("ENV", "development") == "development" and workers == 1
    uvicorn.run("main:app", host="0.0.0.0", port=port, workers=workers, reload=reload_enabled)
