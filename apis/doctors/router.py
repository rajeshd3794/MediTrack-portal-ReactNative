from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from core.cache import cache_manager
from core.database import supabase
from core.security import verify_api_key

router = APIRouter(
    prefix="/api/v1/doctors",
    tags=["Doctors"],
    dependencies=[Depends(verify_api_key)],
)


@router.post("/")
async def create_doctor(data: Dict[str, Any], request: Request):
    idem_key = request.headers.get("idempotency-key")
    cached = cache_manager.get_cached_action("doctors:create", data, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        response = supabase.table("doctors").insert(data).execute()
        result = {"success": True, "message": "Doctor created successfully.", "data": response.data}
        cache_manager.invalidate_tags("doctors")
        etag = cache_manager.cache_action("doctors:create", data, result, tags=["doctors"], ttl=30, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to create doctor.")


@router.get("/")
async def get_all_doctors(
    request: Request,
    cursor_id: Optional[int] = Query(default=None, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
):
    cache_key = f"doctors:list:c={cursor_id}:l={limit}"
    if_none_match = request.headers.get("if-none-match")

    cached = cache_manager.get(cache_key)
    if cached is not None:
        payload, etag = cached
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "HIT"})
        return JSONResponse(
            content=payload,
            headers={"ETag": etag, "X-Cache": "HIT", "Cache-Control": "public, max-age=30, stale-while-revalidate=60"},
        )

    try:
        query = supabase.table("doctors").select("*")
        if cursor_id is not None:
            query = query.gt("id", cursor_id).order("id", desc=False).limit(limit)
        else:
            query = query.order("timestamp", desc=True).limit(limit)
        response = query.execute()
        rows = response.data or []
        next_cursor = rows[-1].get("id") if len(rows) == limit and rows else None
        payload = {"success": True, "data": rows, "pagination": {"limit": limit, "next_cursor": next_cursor}}
        etag = cache_manager.set(cache_key, payload, ttl=45, tags=["doctors"])
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "MISS"})
        return JSONResponse(
            content=payload,
            headers={"ETag": etag, "X-Cache": "MISS", "Cache-Control": "public, max-age=30, stale-while-revalidate=60"},
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch doctors.")


@router.put("/{doc_id}")
async def update_doctor(doc_id: str, data: Dict[str, Any], request: Request):
    idem_key = request.headers.get("idempotency-key")
    action_payload = {"doc_id": doc_id, "data": data}
    cached = cache_manager.get_cached_action("doctors:update", action_payload, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        supabase.table("doctors").update(data).or_(f"id.eq.{doc_id},username.eq.{doc_id}").execute()
        cache_manager.invalidate_tags("doctors", f"auth:doctor:{doc_id.lower()}")
        result = {"success": True, "message": "Doctor updated successfully."}
        etag = cache_manager.cache_action("doctors:update", action_payload, result, tags=["doctors"], ttl=20, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to update doctor.")


@router.delete("/{doc_id}")
async def delete_doctor(doc_id: str):
    try:
        supabase.table("doctors").delete().or_(f"id.eq.{doc_id},username.eq.{doc_id}").execute()
        cache_manager.invalidate_tags("doctors", f"auth:doctor:{doc_id.lower()}")
        return JSONResponse(content={"success": True, "message": "Doctor deleted successfully."})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to delete doctor.")
