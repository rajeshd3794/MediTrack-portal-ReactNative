import hashlib
import hmac
import os
import re
from pathlib import Path
from typing import Any, Dict, List
import requests
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from core.cache import cache_manager
from core.database import supabase, SUPABASE_URL
from core.security import create_session_token, security_shield, verify_api_key

router = APIRouter(
    prefix="/api/v1/admin",
    tags=["Admin"],
    dependencies=[Depends(verify_api_key)],
)

ADMIN_HASH_PREFIX = "enc_sha256$"
ADMIN_HASH_ROUNDS = 1000
EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
USERNAME_REGEX = re.compile(r"^[A-Za-z0-9._-]{3,}$")
DUPLICATE_USERNAME_MESSAGE = (
    "This username is already taken by another admin user. "
    "Duplicate usernames are not allowed. Please choose a different username."
)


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
        "username": row.get("username") or row.get("Username"),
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
    username = _extract_field(data, "username", "Username", "userName").lower()
    email = _extract_field(data, "Email", "email").lower()
    password = _extract_field(data, "Password", "password")

    if not first_name or not last_name or not username or not email or not password:
        raise HTTPException(
            status_code=400,
            detail="FirstName, LastName, Username, Email, and Password are all required.",
        )
    if not USERNAME_REGEX.match(username):
        raise HTTPException(
            status_code=400,
            detail="Username must be at least 3 characters and contain only letters, numbers, dots, underscores, or hyphens.",
        )
    if not EMAIL_REGEX.match(email):
        raise HTTPException(status_code=400, detail="Invalid Email format.")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")

    encrypted_password = encrypt_admin_password(email, password)

    try:
        avail_resp = supabase.rpc("check_admin_username_available", {"p_username": username})
        if avail_resp.status_code != 404 and avail_resp.data is False:
            raise HTTPException(status_code=409, detail=DUPLICATE_USERNAME_MESSAGE)
    except HTTPException:
        raise
    except Exception:
        pass

    try:
        rpc_resp = supabase.rpc(
            "register_admin",
            {
                "p_firstname": first_name,
                "p_lastname": last_name,
                "p_username": username,
                "p_email": email,
                "p_password": encrypted_password,
            },
        )
        if rpc_resp.status_code != 404 and rpc_resp.data:
            row = rpc_resp.data[0] if isinstance(rpc_resp.data, list) else rpc_resp.data
            cache_manager.invalidate_login("admin", email)
            return JSONResponse(
                status_code=201,
                content={
                    "success": True,
                    "message": "Admin registered successfully.",
                    "data": sanitize_public_admin(row),
                },
            )

        existing_username = supabase.table("admin").select("id, username").ilike("username", username).execute()
        if existing_username.data:
            raise HTTPException(status_code=409, detail=DUPLICATE_USERNAME_MESSAGE)

        existing = supabase.table("admin").select("id, Email").ilike("Email", email).execute()
        if existing.data:
            raise HTTPException(status_code=409, detail="An admin with this Email already exists.")

        created = (
            supabase.table("admin")
            .insert(
                {
                    "FirstName": first_name,
                    "LastName": last_name,
                    "username": username,
                    "Email": email,
                    "Password": encrypted_password,
                }
            )
            .execute()
        )
        row = created.data[0] if created.data else {
            "FirstName": first_name,
            "LastName": last_name,
            "username": username,
            "Email": email,
        }
        cache_manager.invalidate_login("admin", email)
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
    except requests.exceptions.HTTPError as he:
        err_text = he.response.text.lower() if he.response is not None else ""
        if "username" in err_text or "already taken" in err_text:
            raise HTTPException(status_code=409, detail=DUPLICATE_USERNAME_MESSAGE)
        if "already exists" in err_text or "duplicate" in err_text:
            raise HTTPException(status_code=409, detail="An admin with this Email already exists.")
        raise HTTPException(status_code=500, detail="Failed to register admin account.")
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to register admin account.")


@router.post("/login")
async def admin_login(data: Dict[str, Any], request: Request):
    email = _extract_field(data, "Email", "email", "username").lower()
    password = _extract_field(data, "Password", "password")

    if not email or not password:
        raise HTTPException(status_code=400, detail="Email and Password are required.")

    client_ip = (
        request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else "unknown")
    )
    bf_key = f"admin:{client_ip}:{email}"

    # 1. Brute-force lockout shield
    allowed, retry_after = security_shield.check_brute_force(bf_key)
    if not allowed:
        return JSONResponse(
            status_code=429,
            content={
                "success": False,
                "detail": f"Too many failed login attempts. Try again in {retry_after} seconds.",
            },
            headers={"Retry-After": str(retry_after)},
        )

    password_hash = encrypt_admin_password(email, password)

    # 2. Reuse verified unchanged login details from multi-tier cache (zero DB hit!)
    cached_session = cache_manager.get_cached_login("admin", email, password_hash)
    if cached_session is not None:
        return JSONResponse(
            content={
                "success": True,
                "message": "Admin login successful.",
                "cached": True,
                "session_token": cached_session["session_token"],
                "data": cached_session.get("data"),
            },
            headers={"X-Cache": "HIT", "Cache-Control": "private, max-age=900"},
        )

    try:
        rpc_resp = supabase.rpc(
            "verify_admin_login",
            {"p_email": email, "p_password_hash": password_hash},
        )
        if rpc_resp.status_code != 404 and isinstance(rpc_resp.data, bool):
            if not rpc_resp.data:
                security_shield.record_auth_failure(bf_key, client_ip, "/api/v1/admin/login")
                raise HTTPException(status_code=401, detail="Invalid admin credentials.")

            security_shield.clear_auth_failures(bf_key)
            token = create_session_token(subject=email, role="admin", ttl_seconds=86400)
            session_payload = {"session_token": token, "data": {"Email": email}}
            cache_manager.cache_login("admin", email, password_hash, session_payload, ttl=900)
            return JSONResponse(
                content={
                    "success": True,
                    "message": "Admin login successful.",
                    "cached": False,
                    "session_token": token,
                },
                headers={"X-Cache": "MISS"},
            )

        found = supabase.table("admin").select("id, FirstName, LastName, Email, Password").ilike("Email", email).execute()
        if not found.data:
            security_shield.record_auth_failure(bf_key, client_ip, "/api/v1/admin/login")
            raise HTTPException(status_code=401, detail="Invalid admin credentials.")

        record = found.data[0]
        stored_hash = str(record.get("Password") or record.get("password") or "")
        if not hmac.compare_digest(stored_hash, password_hash):
            security_shield.record_auth_failure(bf_key, client_ip, "/api/v1/admin/login")
            raise HTTPException(status_code=401, detail="Invalid admin credentials.")

        security_shield.clear_auth_failures(bf_key)
        token = create_session_token(subject=email, role="admin", ttl_seconds=86400)
        public_admin = sanitize_public_admin(record)
        cache_manager.cache_login("admin", email, password_hash, {"session_token": token, "data": public_admin}, ttl=900)
        return JSONResponse(
            content={
                "success": True,
                "message": "Admin login successful.",
                "cached": False,
                "session_token": token,
                "data": public_admin,
            },
            headers={"X-Cache": "MISS"},
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Admin authentication failed.")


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
            # Immediately invalidate stale cached login credentials for this admin!
            cache_manager.invalidate_login("admin", email)
            return JSONResponse(
                content={
                    "success": True,
                    "message": "Admin password updated successfully.",
                    "data": sanitize_public_admin(row),
                }
            )

        existing = (
            supabase.table("admin")
            .select("id, FirstName, LastName, Email")
            .ilike("Email", email)
            .execute()
        )
        if not existing.data:
            raise HTTPException(status_code=404, detail="Admin record not found for the given Email.")

        record = existing.data[0]
        db_first = str(record.get("FirstName") or record.get("firstname") or "").strip().lower()
        db_last = str(record.get("LastName") or record.get("lastname") or "").strip().lower()
        if db_first != first_name.lower() or db_last != last_name.lower():
            raise HTTPException(
                status_code=400,
                detail="FirstName and LastName do not match the existing Admin record for this Email.",
            )

        updated = (
            supabase.table("admin")
            .update({"Password": encrypted_new_password})
            .eq("id", record["id"])
            .execute()
        )
        updated_row = updated.data[0] if updated.data else record
        cache_manager.invalidate_login("admin", email)
        return JSONResponse(
            content={
                "success": True,
                "message": "Admin password updated successfully.",
                "data": sanitize_public_admin(updated_row),
            }
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to update admin password.")


@router.put("/password")
async def update_admin_password_endpoint(data: Dict[str, Any]):
    return await _handle_update_admin_password(data)


@router.put("/")
async def update_admin_password_root(data: Dict[str, Any]):
    return await _handle_update_admin_password(data)


def _ensure_admin_table_in_supabase() -> bool:
    access_token = os.getenv("SUPABASE_ACCESS_TOKEN", "").strip()
    if not access_token or not SUPABASE_URL:
        return False

    project_ref = SUPABASE_URL.replace("https://", "").replace("http://", "").split(".")[0]
    sql_file = Path(__file__).resolve().parents[2] / "db" / "create_admin_table.sql"
    if not sql_file.exists():
        return False

    sql_content = sql_file.read_text(encoding="utf-8")
    resp = requests.post(
        f"https://api.supabase.com/v1/projects/{project_ref}/database/query",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
        json={"query": sql_content},
        timeout=20,
    )
    return resp.ok


def _decrypt_legacy_v2(enc: str) -> str:
    if not enc or not enc.startswith("v2_"):
        return enc
    hex_str = enc[3:]
    out = []
    for i in range(0, len(hex_str), 2):
        try:
            out.append(chr(int(hex_str[i : i + 2], 16) - 5))
        except ValueError:
            return enc
    return "".join(out)


@router.post("/sync")
async def push_admin_table_to_supabase(data: Dict[str, Any] = None):
    payload = data or {}
    schema_pushed = False

    try:
        schema_pushed = _ensure_admin_table_in_supabase()
    except Exception:
        schema_pushed = False

    records_to_push: Dict[str, Dict[str, str]] = {}

    incoming: List[Dict[str, Any]] = payload.get("records") or []
    for item in incoming:
        first_name = _extract_field(item, "FirstName", "firstName", "firstname")
        last_name = _extract_field(item, "LastName", "lastName", "lastname")
        email = _extract_field(item, "Email", "email").lower()
        username = _extract_field(item, "username", "Username", "userName").lower()
        if not username and email:
            username = re.sub(r"[^a-z0-9._-]", "", email.split("@")[0]) or "admin_user"
        password = _extract_field(item, "Password", "password")
        if first_name and last_name and username and email and EMAIL_REGEX.match(email) and password:
            records_to_push[email] = {
                "firstname": first_name,
                "lastname": last_name,
                "username": username,
                "email": email,
                "password": encrypt_admin_password(email, password),
            }

    if payload.get("migrate_doctors", True):
        try:
            doc_resp = supabase.table("doctors").select("firstname, lastname, email, username, designation, password").limit(200).execute()
            for doc in (doc_resp.data or []):
                uname = str(doc.get("username") or "").strip().lower()
                desig = str(doc.get("designation") or "").lower()
                email = str(doc.get("email") or "").strip().lower()
                if (uname == "admin" or "admin" in desig) and email and EMAIL_REGEX.match(email):
                    if email not in records_to_push:
                        plain_pwd = _decrypt_legacy_v2(str(doc.get("password") or "password123"))
                        fallback_uname = re.sub(r"[^a-z0-9._-]", "", email.split("@")[0]) or "admin_user"
                        records_to_push[email] = {
                            "firstname": str(doc.get("firstname") or "Admin").strip(),
                            "lastname": str(doc.get("lastname") or "User").strip(),
                            "username": uname if len(uname) >= 3 else fallback_uname,
                            "email": email,
                            "password": encrypt_admin_password(email, plain_pwd),
                        }
        except Exception:
            pass

    pushed = 0
    existing = 0
    failed = 0
    synced_records = []

    for rec in records_to_push.values():
        try:
            rpc_resp = supabase.rpc(
                "register_admin",
                {
                    "p_firstname": rec["firstname"],
                    "p_lastname": rec["lastname"],
                    "p_username": rec["username"],
                    "p_email": rec["email"],
                    "p_password": rec["password"],
                },
            )
            if rpc_resp.status_code != 404 and rpc_resp.data:
                pushed += 1
                row = rpc_resp.data[0] if isinstance(rpc_resp.data, list) else rpc_resp.data
                synced_records.append(sanitize_public_admin(row))
                continue
        except requests.exceptions.HTTPError as he:
            if he.response is not None and (
                "already exists" in he.response.text.lower()
                or "already taken" in he.response.text.lower()
            ):
                existing += 1
                synced_records.append(sanitize_public_admin(rec))
                continue
        except Exception:
            pass

        try:
            found = supabase.table("admin").select("id, FirstName, LastName, username, Email").ilike("Email", rec["email"]).execute()
            if found.data:
                existing += 1
                synced_records.append(sanitize_public_admin(found.data[0]))
            else:
                ins = supabase.table("admin").insert({
                    "FirstName": rec["firstname"],
                    "LastName": rec["lastname"],
                    "username": rec["username"],
                    "Email": rec["email"],
                    "Password": rec["password"],
                }).execute()
                if ins.data:
                    pushed += 1
                    synced_records.append(sanitize_public_admin(ins.data[0]))
                else:
                    failed += 1
        except Exception:
            failed += 1

    cache_manager.invalidate_tags("auth:admin")
    return JSONResponse(
        content={
            "success": failed == 0 or (pushed + existing) > 0,
            "schema_pushed": schema_pushed,
            "pushed": pushed,
            "existing": existing,
            "failed": failed,
            "message": f"Admin table sync finished (pushed={pushed}, existing={existing}, failed={failed}).",
            "data": synced_records,
        }
    )
