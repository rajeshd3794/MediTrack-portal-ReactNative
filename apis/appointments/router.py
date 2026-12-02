from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from core.cache import cache_manager
from core.database import supabase
from core.security import verify_api_key

router = APIRouter(
    prefix="/api/v1/appointments",
    tags=["Appointments"],
    dependencies=[Depends(verify_api_key)],
)


@router.get("/")
async def get_all_appointments(
    request: Request,
    cursor_id: Optional[int] = Query(default=None, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
):
    cache_key = f"appointments:list:c={cursor_id}:l={limit}"
    if_none_match = request.headers.get("if-none-match")
    cached = cache_manager.get(cache_key)
    if cached is not None:
        payload, etag = cached
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "HIT"})
        return JSONResponse(
            content=payload,
            headers={"ETag": etag, "X-Cache": "HIT", "Cache-Control": "public, max-age=20, stale-while-revalidate=40"},
        )

    try:
        rows = None
        try:
            q = supabase.table("appointments").select("*, patients(name, username, condition)")
            if cursor_id is not None:
                q = q.gt("id", cursor_id).order("id").limit(limit)
            else:
                q = q.order("appointment_date").limit(limit)
            response = q.execute()
            if response.data is not None:
                rows = response.data
        except Exception:
            rows = None

        if rows is None:
            q = supabase.table("appointments").select("*")
            if cursor_id is not None:
                q = q.gt("id", cursor_id).order("id").limit(limit)
            else:
                q = q.order("appointment_date").limit(limit)
            rows = q.execute().data or []

        next_cursor = rows[-1].get("id") if len(rows) == limit and rows else None
        payload = {"success": True, "data": rows, "pagination": {"limit": limit, "next_cursor": next_cursor}}
        etag = cache_manager.set(cache_key, payload, ttl=30, tags=["appointments"])
        return JSONResponse(
            content=payload,
            headers={"ETag": etag, "X-Cache": "MISS", "Cache-Control": "public, max-age=20, stale-while-revalidate=40"},
        )
    except Exception:
        return JSONResponse(status_code=500, content={"success": False, "error": "Failed to fetch appointments."})


@router.post("/")
async def create_appointment(data: Dict[str, Any], request: Request):
    idem_key = request.headers.get("idempotency-key")
    cached = cache_manager.get_cached_action("appointments:create", data, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        if "status" not in data:
            data["status"] = "Pending"
        supabase.table("appointments").insert(data).execute()
        cache_manager.invalidate_tags("appointments")
        result = {"success": True, "message": "Appointment created successfully."}
        etag = cache_manager.cache_action("appointments:create", data, result, tags=["appointments"], ttl=20, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to create appointment.")


@router.get("/doctor/{doc_id}")
async def get_doctor_appointments(
    doc_id: str,
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
):
    cache_key = f"appointments:doctor:{doc_id}:l={limit}"
    if_none_match = request.headers.get("if-none-match")
    cached = cache_manager.get(cache_key)
    if cached is not None:
        payload, etag = cached
        if if_none_match and if_none_match == etag:
            return Response(status_code=304, headers={"ETag": etag, "X-Cache": "HIT"})
        return JSONResponse(content=payload, headers={"ETag": etag, "X-Cache": "HIT"})

    try:
        rows = None
        try:
            response = (
                supabase.table("appointments")
                .select("*, patients(name, username, condition)")
                .eq("doctor_id", doc_id)
                .order("appointment_date")
                .limit(limit)
                .execute()
            )
            if response.data is not None:
                rows = response.data
        except Exception:
            rows = None

        if rows is None:
            rows = (
                supabase.table("appointments")
                .select("*")
                .eq("doctor_id", doc_id)
                .order("appointment_date")
                .limit(limit)
                .execute()
                .data
                or []
            )

        payload = {"success": True, "data": rows}
        etag = cache_manager.set(cache_key, payload, ttl=30, tags=["appointments", f"doctor_appts:{doc_id}"])
        return JSONResponse(content=payload, headers={"ETag": etag, "X-Cache": "MISS"})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch doctor appointments.")


@router.put("/{appt_id}/status")
async def update_appointment_status(appt_id: str, data: Dict[str, Any], request: Request):
    status = data.get("status")
    if not status or status not in ("Pending", "Confirmed", "Completed", "Cancelled"):
        raise HTTPException(status_code=400, detail="Valid status (Pending, Confirmed, Completed, Cancelled) is required.")

    idem_key = request.headers.get("idempotency-key")
    action_payload = {"appt_id": appt_id, "status": status}
    cached = cache_manager.get_cached_action("appointments:status", action_payload, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        supabase.table("appointments").update({"status": status}).eq("id", appt_id).execute()
        cache_manager.invalidate_tags("appointments")
        result = {"success": True, "message": f"Appointment marked as {status}."}
        etag = cache_manager.cache_action("appointments:status", action_payload, result, tags=["appointments"], ttl=20, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to update appointment status.")


@router.put("/{appt_id}")
async def update_appointment(appt_id: str, data: Dict[str, Any], request: Request):
    update_data: Dict[str, Any] = {}
    if "appointment_date" in data:
        update_data["appointment_date"] = data["appointment_date"]
    if "status" in data:
        if data["status"] not in ("Pending", "Confirmed", "Completed", "Cancelled"):
            raise HTTPException(status_code=400, detail="Invalid appointment status.")
        update_data["status"] = data["status"]

    if not update_data:
        raise HTTPException(status_code=400, detail="No valid fields provided for update")

    idem_key = request.headers.get("idempotency-key")
    action_payload = {"appt_id": appt_id, "update_data": update_data}
    cached = cache_manager.get_cached_action("appointments:update", action_payload, idempotency_key=idem_key)
    if cached is not None:
        return JSONResponse(content=cached[0], headers={"X-Cache": "HIT", "ETag": cached[1]})

    try:
        supabase.table("appointments").update(update_data).eq("id", appt_id).execute()
        cache_manager.invalidate_tags("appointments")
        result = {"success": True, "message": "Appointment updated successfully."}
        etag = cache_manager.cache_action("appointments:update", action_payload, result, tags=["appointments"], ttl=20, idempotency_key=idem_key)
        return JSONResponse(content=result, headers={"X-Cache": "MISS", "ETag": etag})
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to update appointment.")


@router.delete("/{appt_id}")
async def delete_appointment(appt_id: str):
    try:
        supabase.table("appointments").delete().eq("id", appt_id).execute()
        cache_manager.invalidate_tags("appointments")
        return JSONResponse(content={"success": True, "message": "Appointment deleted successfully."})
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to delete appointment.")
