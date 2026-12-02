from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from core.cache import cache_manager
from core.database import supabase
from core.security import verify_api_key

router = APIRouter(
    prefix="/api/v1/patients",
    tags=["Patients"],
    dependencies=[Depends(verify_api_key)],
)


@router.post("/")
async def create_patient(data: Dict[str, Any], request: Request):
    idem_key = request.headers.get("idempotency-key")
    cached = cache_manager.get_cached_action("patients:create", data, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        response = supabase.table("patients").insert(data).execute()
        cache_manager.invalidate_tags("patients")
        result = {"success": True, "message": "Patient created successfully.", "data": response.data}
        etag = cache_manager.cache_action("patients:create", data, result, tags=["patients"], ttl=30, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to create patient.")


@router.get("/")
async def get_all_patients(
    request: Request,
    cursor_id: Optional[int] = Query(default=None, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
):
    cache_key = f"patients:list:c={cursor_id}:l={limit}"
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
        query = supabase.table("patients").select("*")
        if cursor_id is not None:
            query = query.gt("id", cursor_id).order("id", desc=False).limit(limit)
        else:
            query = query.order("timestamp", desc=True).limit(limit)
        response = query.execute()
        rows = response.data or []
        next_cursor = rows[-1].get("id") if len(rows) == limit and rows else None
        payload = {"success": True, "data": rows, "pagination": {"limit": limit, "next_cursor": next_cursor}}
        etag = cache_manager.set(cache_key, payload, ttl=45, tags=["patients"])
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "MISS"})
        return JSONResponse(
            content=payload,
            headers={"ETag": etag, "X-Cache": "MISS", "Cache-Control": "public, max-age=30, stale-while-revalidate=60"},
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch patients.")


@router.get("/{patient_id}")
async def get_patient_by_id(patient_id: str, request: Request):
    cache_key = f"patients:id:{patient_id.lower()}"
    if_none_match = request.headers.get("if-none-match")
    cached = cache_manager.get(cache_key)
    if cached is not None:
        payload, etag = cached
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "HIT"})
        return JSONResponse(content=payload, headers={"ETag": etag, "X-Cache": "HIT"})

    try:
        response = supabase.table("patients").select("*").or_(f"id.eq.{patient_id},username.eq.{patient_id}").limit(1).execute()
        if not response.data:
            raise HTTPException(status_code=404, detail="Patient not found")
        payload = {"success": True, "data": response.data[0]}
        etag = cache_manager.set(cache_key, payload, ttl=45, tags=["patients", f"patient:{patient_id.lower()}"])
        return JSONResponse(content=payload, headers={"ETag": etag, "X-Cache": "MISS"})
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch patient.")


@router.put("/{patient_id}")
async def update_patient(patient_id: str, data: Dict[str, Any], request: Request):
    idem_key = request.headers.get("idempotency-key")
    action_payload = {"patient_id": patient_id, "data": data}
    cached = cache_manager.get_cached_action("patients:update", action_payload, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        supabase.table("patients").update(data).or_(f"id.eq.{patient_id},username.eq.{patient_id}").execute()
        cache_manager.invalidate_tags("patients", f"patient:{patient_id.lower()}", f"auth:patient:{patient_id.lower()}")
        result = {"success": True, "message": "Patient updated successfully."}
        etag = cache_manager.cache_action("patients:update", action_payload, result, tags=["patients"], ttl=20, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to update patient.")


@router.delete("/{patient_id}")
async def delete_patient(patient_id: str):
    try:
        supabase.table("patients").delete().or_(f"id.eq.{patient_id},username.eq.{patient_id}").execute()
        cache_manager.invalidate_tags("patients", f"patient:{patient_id.lower()}", f"auth:patient:{patient_id.lower()}")
        return JSONResponse(content={"success": True, "message": "Patient deleted successfully."})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to delete patient.")
