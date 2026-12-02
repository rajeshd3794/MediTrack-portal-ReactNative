import hashlib
import hmac
import re
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from typing import Dict, Any
from core.database import supabase
from core.security import verify_api_key

router = APIRouter(
    prefix="/api/v1/admin",
    tags=["Admin"],
    dependencies=[Depends(verify_api_key)],
)

ADMIN_HASH_PREFIX = "enc_sha256$"
ADMIN_HASH_ROUNDS = 1000
EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")


def encrypt_admin_password(email: str, plain_password: str) -> str:
    """
    One-way salted SHA-256 password encryption matching db/adminCrypto.ts.
    Strictly non-decryptable so plaintext passwords are never stored or exposed.
    """
    if plain_password.startswith(ADMIN_HASH_PREFIX) and len(plain_password) == 75:
        return plain_password
    salt = f"meditrack_admin_v1:{email.strip().lower()}"
    digest = hashlib.sha256(f"{salt}:{plain_password}".encode("utf-8")).hexdigest()
    for _ in range(1, ADMIN_HASH_ROUNDS):
        digest = hashlib.sha256(f"{digest}:{salt}".encode("utf-8")).hexdigest()
    return f"{ADMIN_HASH_PREFIX}{digest}"


def sanitize_public_admin(row: Dict[str, Any]) -> Dict[str, Any]:
    """Strip password column before returning any Admin object."""
    return {
        "id": row.get("id"),
        "FirstName": row.get("firstname") or row.get("FirstName"),
        "LastName": row.get("lastname") or row.get("LastName"),
        "Email": row.get("email") or row.get("Email"),
        "created_at": row.get("created_at"),
        "updated_at": row.get("updated_at"),
    }


def _extract_field(data: Dict[str, Any], *keys: str) -> str:
    for key in keys:
        if key in data and data[key] is not None:
            return str(data[key]).strip()
    return ""


@router.post("/signup")
async def admin_signup(data: Dict[str, Any]):
    first_name = _extract_field(data, "FirstName", "firstName", "firstname")
    last_name = _extract_field(data, "LastName", "lastName", "lastname")
    email = _extract_field(data, "Email", "email").lower()
    password = _extract_field(data, "Password", "password")

    if not first_name or not last_name or not email or not password:
        raise HTTPException(
            status_code=400,
            detail="FirstName, LastName, Email, and Password are all required.",
        )
    if not EMAIL_REGEX.match(email):
        raise HTTPException(status_code=400, detail="Invalid Email format.")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")

    encrypted_password = encrypt_admin_password(email, password)

    try:
        rpc_resp = supabase.rpc(
            "register_admin",
            {
                "p_firstname": first_name,
                "p_lastname": last_name,
                "p_email": email,
                "p_password": encrypted_password,
            },
        )
        if rpc_resp.status_code != 404 and rpc_resp.data:
            row = rpc_resp.data[0] if isinstance(rpc_resp.data, list) else rpc_resp.data
            return JSONResponse(
                status_code=201,
                content={
                    "success": True,
                    "message": "Admin registered successfully.",
                    "data": sanitize_public_admin(row),
                },
            )

        existing = supabase.table("admin").select("id, email").ilike("email", email).execute()
        if existing.data:
            raise HTTPException(status_code=409, detail="An admin with this Email already exists.")

        created = (
            supabase.table("admin")
            .insert(
                {
                    "firstname": first_name,
                    "lastname": last_name,
                    "email": email,
                    "password": encrypted_password,
                }
            )
            .execute()
        )
        row = created.data[0] if created.data else {"firstname": first_name, "lastname": last_name, "email": email}
        return JSONResponse(
            status_code=201,
            content={
                "success": True,
                "message": "Admin registered successfully.",
                "data": sanitize_public_admin(row),
            },
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/login")
async def admin_login(data: Dict[str, Any]):
    email = _extract_field(data, "Email", "email", "username").lower()
    password = _extract_field(data, "Password", "password")

    if not email or not password:
        raise HTTPException(status_code=400, detail="Email and Password are required.")

    password_hash = encrypt_admin_password(email, password)

    try:
        rpc_resp = supabase.rpc(
            "verify_admin_login",
            {"p_email": email, "p_password_hash": password_hash},
        )
        if rpc_resp.status_code != 404 and isinstance(rpc_resp.data, bool):
            if not rpc_resp.data:
                raise HTTPException(status_code=401, detail="Invalid admin credentials.")
            return JSONResponse(content={"success": True, "message": "Admin login successful."})

        found = supabase.table("admin").select("id, firstname, lastname, email, password").ilike("email", email).execute()
        if not found.data:
            raise HTTPException(status_code=401, detail="Invalid admin credentials.")

        record = found.data[0]
        stored_hash = str(record.get("password", ""))
        if not hmac.compare_digest(stored_hash, password_hash):
            raise HTTPException(status_code=401, detail="Invalid admin credentials.")

        return JSONResponse(
            content={
                "success": True,
                "message": "Admin login successful.",
                "data": sanitize_public_admin(record),
            }
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


async def _handle_update_admin_password(data: Dict[str, Any]):
    first_name = _extract_field(data, "FirstName", "firstName", "firstname")
    last_name = _extract_field(data, "LastName", "lastName", "lastname")
    email = _extract_field(data, "Email", "email").lower()
    new_password = _extract_field(
        data, "NewPassword", "New Password", "newPassword", "new_password", "Password", "password"
    )

    if not first_name or not last_name or not email or not new_password:
        raise HTTPException(
            status_code=400,
            detail="FirstName, LastName, Email, and NewPassword are all required.",
        )
    if not EMAIL_REGEX.match(email):
        raise HTTPException(status_code=400, detail="Invalid Email format.")
    if len(new_password) < 6:
        raise HTTPException(status_code=400, detail="NewPassword must be at least 6 characters.")

    encrypted_new_password = encrypt_admin_password(email, new_password)

    try:
        # 1. Preferred: Secure Supabase RPC (works even with strict RLS blocking direct table access)
        rpc_resp = supabase.rpc(
            "update_admin_password",
            {
                "p_firstname": first_name,
                "p_lastname": last_name,
                "p_email": email,
                "p_new_password_hash": encrypted_new_password,
            },
        )
        if rpc_resp.status_code != 404:
            if not rpc_resp.data:
                raise HTTPException(
                    status_code=404,
                    detail="No matching Admin record found for the provided FirstName, LastName, and Email.",
                )
            row = rpc_resp.data[0] if isinstance(rpc_resp.data, list) else rpc_resp.data
            return JSONResponse(
                content={
                    "success": True,
                    "message": "Admin password updated successfully.",
                    "data": sanitize_public_admin(row),
                }
            )

        # 2. Fallback: Direct Supabase table lookup & update on existing record
        existing = (
            supabase.table("admin")
            .select("id, firstname, lastname, email")
            .ilike("email", email)
            .execute()
        )
        if not existing.data:
            raise HTTPException(status_code=404, detail="Admin record not found for the given Email.")

        record = existing.data[0]
        db_first = str(record.get("firstname", "")).strip().lower()
        db_last = str(record.get("lastname", "")).strip().lower()
        if db_first != first_name.lower() or db_last != last_name.lower():
            raise HTTPException(
                status_code=400,
                detail="FirstName and LastName do not match the existing Admin record for this Email.",
            )

        updated = (
            supabase.table("admin")
            .update({"password": encrypted_new_password})
            .eq("id", record["id"])
            .execute()
        )
        updated_row = updated.data[0] if updated.data else record
        return JSONResponse(
            content={
                "success": True,
                "message": "Admin password updated successfully.",
                "data": sanitize_public_admin(updated_row),
            }
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/password")
async def update_admin_password_endpoint(data: Dict[str, Any]):
    return await _handle_update_admin_password(data)


@router.put("/")
async def update_admin_password_root(data: Dict[str, Any]):
    return await _handle_update_admin_password(data)

