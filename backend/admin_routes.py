"""
backend/admin_routes.py — 面向站长 Mac 桌面控制台的服务器管理 API 路由

教学说明：
1. 本模块全部路由均挂在 `/api/admin/*` 下，严格校验请求头 `X-Admin-Token`
   （服务端在 `/opt/omni-paper-reader/.env` 的 `ADMIN_SECRET_TOKEN` 中保存高强度随机密钥），
   普通用户即使拿到 JWT 也完全无法访问管理员接口。
2. 提供 4 大核心运维能力：
   - **实时在线监控**：统计最近 5 分钟活跃在线用户数与列表、CPU / 内存 / Swap / 磁盘占用、翻译队列状态；
   - **用户管理**：列出全部注册账号、每人文献数与费用、一键重置任意用户密码、一键删除用户并清空其云端文件；
   - **数据库表浏览器**：安全分页查看数据库所有表内容，自动脱敏密码哈希 (`password_hash`) 与加密 API Key (`enc:...`)；
   - **在线版本与服务配置发布**：在 Mac 控制台上直接修改最新客户端版本号（如 0.1 -> 0.2）、更新日志、下载地址、开放注册开关与上传大小上限，持久化到 `data/server_config.json` 并立即生效！
"""

from __future__ import annotations

import hmac
import json
import os
import re
import shutil
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, inspect, text
from sqlalchemy.orm import Session

from auth import get_session_live_ts, hash_password, mark_session_offline
from database import (
    DATA_DIR,
    GlossaryTermModel,
    PaperFolderModel,
    RELEASES_DIR,
    SystemLogModel,
    TextTranslationCacheModel,
    TextTranslationLogModel,
    TranslationTaskModel,
    UserModel,
    UserSessionModel,
    delete_user_account_data,
    engine,
    get_db,
    seed_user_defaults,
)
from translator import (
    get_max_translate_workers,
    get_queue_status,
    set_max_translate_workers,
)

# ==================== 1. 精准多设备实时在线追踪（90 秒心跳窗口 + 登出即刻离线） ====================

ONLINE_WINDOW_SECONDS = 90.0  # 客户端每 30 秒心跳；主动退出立刻离线，直接关窗最多 90 秒离线


def _serialize_session(s: UserSessionModel, now_ts: float) -> Dict[str, Any]:
    live_ts = get_session_live_ts(s.id, float(s.last_active_ts or 0.0))
    live_online = bool(s.is_online) and (now_ts - live_ts <= ONLINE_WINDOW_SECONDS)
    last_str = (
        datetime.fromtimestamp(live_ts).strftime("%Y-%m-%d %H:%M:%S")
        if live_ts > 0
        else (s.last_active_at or "")
    )
    return {
        "id": s.id,
        "userId": s.user_id,
        "username": s.username,
        "deviceId": s.device_id,
        "deviceName": s.device_name or "未知设备",
        "platform": s.platform or "web",
        "appVersion": s.app_version or "",
        "ipAddress": s.ip_address or "",
        "isActiveSession": bool(s.is_online),
        "isOnline": live_online,
        "lastActiveAt": last_str,
        "lastActiveTs": live_ts,
        "createdAt": s.created_at or "",
    }


def get_online_sessions_by_user(db: Session) -> Dict[str, List[Dict[str, Any]]]:
    """返回所有用户当前在线的设备列表：user_id -> [session_dict, ...]"""
    now_ts = time.time()
    rows = (
        db.query(UserSessionModel)
        .filter(UserSessionModel.is_online == 1)
        .order_by(UserSessionModel.last_active_ts.desc())
        .all()
    )
    by_user: Dict[str, List[Dict[str, Any]]] = {}
    for s in rows:
        item = _serialize_session(s, now_ts)
        if item["isOnline"]:
            by_user.setdefault(s.user_id, []).append(item)
    return by_user


def get_all_sessions_by_user(db: Session) -> Dict[str, List[Dict[str, Any]]]:
    """返回所有用户的全部去重设备会话（按 device_id 去重并过滤离线的 auto-* 幽灵记录），在线设备排在最前面。"""
    now_ts = time.time()
    rows = (
        db.query(UserSessionModel)
        .order_by(UserSessionModel.is_online.desc(), UserSessionModel.last_active_ts.desc())
        .all()
    )
    by_user_did: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for s in rows:
        item = _serialize_session(s, now_ts)
        if item["deviceName"] == "K (Android)":
            item["deviceName"] = "Android 平板客户端"
        if (s.device_id or "").startswith("auto-") and not item["isOnline"]:
            continue
        user_bucket = by_user_did.setdefault(s.user_id, {})
        prev = user_bucket.get(s.device_id)
        if prev is None or item["lastActiveTs"] > prev["lastActiveTs"]:
            user_bucket[s.device_id] = item
    by_user: Dict[str, List[Dict[str, Any]]] = {}
    for uid, dmap in by_user_did.items():
        lst = list(dmap.values())
        lst.sort(key=lambda d: (0 if d["isOnline"] else 1, -d["lastActiveTs"]))
        by_user[uid] = lst
    return by_user


# ==================== 2. 可热更新的云端服务运行配置（持久化 JSON） ====================

SERVER_CONFIG_PATH = DATA_DIR / "server_config.json"
_config_lock = threading.Lock()

DEFAULT_RUNTIME_CONFIG: Dict[str, Any] = {
    "appVersion": os.getenv("APP_VERSION", "0.3"),
    "releaseNotes": os.getenv(
        "APP_RELEASE_NOTES",
        "v0.3 正式发布：多端设备在线监控、本地 PDF 秒开缓存、公平多用户并发翻译与 QQ 式记住账号密码。",
    ),
    "downloadUrl": os.getenv(
        "APP_DOWNLOAD_URL",
        "https://aipczzcc.asia/api/app/download/auto",
    ),
    "registrationEnabled": os.getenv("REGISTRATION_ENABLED", "1") != "0",
    "maxUploadMb": max(1, int(os.getenv("MAX_UPLOAD_MB", "25") or "25")),
    "maxTranslateWorkers": max(1, min(8, int(os.getenv("MAX_TRANSLATE_WORKERS", "2") or "2"))),
    # 桌面端（Windows / Mac）支持 160KB 极速热更新所需的最低壳版本；仅改 Electron 主进程时才调高此值
    "minShellVersion": os.getenv("MIN_SHELL_VERSION", "0.23"),
}


def get_runtime_config() -> Dict[str, Any]:
    """读取服务端运行配置（优先读 server_config.json，缺失字段回退默认值）。"""
    with _config_lock:
        merged = dict(DEFAULT_RUNTIME_CONFIG)
        if SERVER_CONFIG_PATH.exists():
            try:
                raw = json.loads(SERVER_CONFIG_PATH.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    merged.update({k: v for k, v in raw.items() if v is not None})
            except Exception:
                pass
        return merged


def save_runtime_config(patch: Dict[str, Any]) -> Dict[str, Any]:
    """更新并持久化服务端配置，供 Mac 服务器控制台一键发布新版本或开关注册。"""
    with _config_lock:
        current = dict(DEFAULT_RUNTIME_CONFIG)
        if SERVER_CONFIG_PATH.exists():
            try:
                raw = json.loads(SERVER_CONFIG_PATH.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    current.update(raw)
            except Exception:
                pass
        for k, v in patch.items():
            if v is not None:
                current[k] = v
        SERVER_CONFIG_PATH.write_text(
            json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return current


# ==================== 3. 管理员密钥鉴权依赖 ====================

def _get_admin_secret() -> str:
    return (os.getenv("ADMIN_SECRET_TOKEN") or "").strip()


def require_admin_token(x_admin_token: Optional[str] = Header(default=None, alias="X-Admin-Token")) -> None:
    expected = _get_admin_secret()
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="服务器尚未配置 ADMIN_SECRET_TOKEN，管理接口已锁定",
        )
    provided = (x_admin_token or "").strip()
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=403, detail="管理员密钥无效，拒绝访问")


# ==================== 4. 管理员路由定义 ====================

admin_router = APIRouter(
    prefix="/api/admin",
    tags=["admin"],
    dependencies=[Depends(require_admin_token)],
)


class AdminCreateUserReq(BaseModel):
    username: str
    email: str
    password: str
    role: str = "user"


class AdminUpdateUserReq(BaseModel):
    username: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    newPassword: Optional[str] = None


class AdminResetPasswordReq(BaseModel):
    newPassword: str


class AdminTableRowReq(BaseModel):
    values: Dict[str, Any]


class AdminUpdateConfigReq(BaseModel):
    appVersion: Optional[str] = None
    releaseNotes: Optional[str] = None
    downloadUrl: Optional[str] = None
    registrationEnabled: Optional[bool] = None
    maxUploadMb: Optional[int] = None
    maxTranslateWorkers: Optional[int] = None
    minShellVersion: Optional[str] = None


def _get_system_metrics() -> Dict[str, Any]:
    """采集阿里云服务器 CPU、内存、Swap 与磁盘健康指标。"""
    metrics: Dict[str, Any] = {
        "cpuPercent": 0.0,
        "cpuCores": os.cpu_count() or 1,
        "memUsedMb": 0,
        "memTotalMb": 0,
        "memPercent": 0.0,
        "swapUsedMb": 0,
        "swapTotalMb": 0,
        "swapPercent": 0.0,
        "diskUsedGb": 0.0,
        "diskTotalGb": 0.0,
        "diskPercent": 0.0,
        "serverTime": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    try:
        import psutil

        metrics["cpuPercent"] = round(psutil.cpu_percent(interval=0.1), 1)
        vm = psutil.virtual_memory()
        metrics["memUsedMb"] = round(vm.used / (1024 * 1024))
        metrics["memTotalMb"] = round(vm.total / (1024 * 1024))
        metrics["memPercent"] = round(vm.percent, 1)
        sw = psutil.swap_memory()
        metrics["swapUsedMb"] = round(sw.used / (1024 * 1024))
        metrics["swapTotalMb"] = round(sw.total / (1024 * 1024))
        metrics["swapPercent"] = round(sw.percent, 1)
    except Exception:
        pass

    try:
        usage = shutil.disk_usage(str(DATA_DIR))
        metrics["diskUsedGb"] = round(usage.used / (1024**3), 2)
        metrics["diskTotalGb"] = round(usage.total / (1024**3), 2)
        metrics["diskPercent"] = round((usage.used / usage.total) * 100, 1) if usage.total else 0.0
    except Exception:
        pass
    return metrics


@admin_router.get("/overview")
def admin_overview(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """服务器总览：精准在线人数、在线设备数及设备明细、系统硬件资源、总用户/文献/词库数与当前运行配置。"""
    online_by_user = get_online_sessions_by_user(db)
    user_ids = list(online_by_user.keys())
    user_map: Dict[str, UserModel] = {}
    if user_ids:
        for u in db.query(UserModel).filter(UserModel.id.in_(user_ids)).all():
            user_map[u.id] = u

    online_users: List[Dict[str, Any]] = []
    online_device_count = 0
    for uid, devices in online_by_user.items():
        devices.sort(key=lambda d: d.get("lastActiveTs", 0.0), reverse=True)
        online_device_count += len(devices)
        u = user_map.get(uid)
        online_users.append(
            {
                "userId": uid,
                "username": u.username if u else (devices[0].get("username") or uid),
                "email": (u.email or "") if u else "",
                "lastSeen": devices[0].get("lastActiveAt") or "",
                "lastSeenTs": devices[0].get("lastActiveTs") or 0.0,
                "deviceCount": len(devices),
                "devices": devices,
            }
        )
    online_users.sort(key=lambda x: x.get("lastSeenTs", 0.0), reverse=True)

    total_users = db.query(func.count(UserModel.id)).scalar() or 0
    total_papers = db.query(func.count(TranslationTaskModel.id)).scalar() or 0
    total_glossary = db.query(func.count(GlossaryTermModel.id)).scalar() or 0
    total_folders = db.query(func.count(PaperFolderModel.id)).scalar() or 0
    total_text_cache = db.query(func.count(TextTranslationCacheModel.id)).scalar() or 0
    error_log_count = (
        db.query(func.count(SystemLogModel.id))
        .filter(SystemLogModel.level == "ERROR")
        .scalar()
        or 0
    )

    return {
        "metrics": _get_system_metrics(),
        "onlineCount": len(online_users),
        "onlineDeviceCount": online_device_count,
        "onlineWindowSeconds": int(ONLINE_WINDOW_SECONDS),
        "onlineUsers": online_users,
        "counts": {
            "users": int(total_users),
            "papers": int(total_papers),
            "glossary": int(total_glossary),
            "folders": int(total_folders),
            "textCache": int(total_text_cache),
            "errorLogs": int(error_log_count),
        },
        "queue": get_queue_status(),
        "maxTranslateWorkers": get_max_translate_workers(),
        "config": get_runtime_config(),
    }


@admin_router.get("/users")
def admin_list_users(db: Session = Depends(get_db)) -> List[Dict[str, Any]]:
    """列出所有注册用户及其精准在线状态、各端登录设备列表、文献数、词库数与累计花费。"""
    sessions_by_user = get_all_sessions_by_user(db)
    users = db.query(UserModel).order_by(UserModel.created_at.desc()).all()

    paper_counts = dict(
        db.query(TranslationTaskModel.user_id, func.count(TranslationTaskModel.id))
        .group_by(TranslationTaskModel.user_id)
        .all()
    )
    glossary_counts = dict(
        db.query(GlossaryTermModel.user_id, func.count(GlossaryTermModel.id))
        .group_by(GlossaryTermModel.user_id)
        .all()
    )
    paper_costs = dict(
        db.query(
            TranslationTaskModel.user_id,
            func.coalesce(func.sum(TranslationTaskModel.translate_cost_rmb), 0.0)
            + func.coalesce(func.sum(TranslationTaskModel.analysis_cost_rmb), 0.0),
        )
        .group_by(TranslationTaskModel.user_id)
        .all()
    )
    text_costs = dict(
        db.query(
            TextTranslationLogModel.user_id,
            func.coalesce(func.sum(TextTranslationLogModel.cost_rmb), 0.0),
        )
        .group_by(TextTranslationLogModel.user_id)
        .all()
    )

    result: List[Dict[str, Any]] = []
    for u in users:
        dev_list = sessions_by_user.get(u.id, [])
        online_devs = [d for d in dev_list if d.get("isOnline")]
        # 仅展示当前在线或未主动退出登录的设备（已登出的老设备不干扰视线）
        active_devs = [d for d in dev_list if d.get("isActiveSession") or d.get("isOnline")]
        is_online = len(online_devs) > 0
        last_seen = (
            online_devs[0]["lastActiveAt"]
            if online_devs
            else (dev_list[0]["lastActiveAt"] if dev_list else "暂无记录")
        )
        cost = round(float(paper_costs.get(u.id, 0.0)) + float(text_costs.get(u.id, 0.0)), 4)
        result.append(
            {
                "id": u.id,
                "username": u.username,
                "email": u.email or "",
                "role": u.role or "user",
                "createdAt": u.created_at or "",
                "isOnline": is_online,
                "onlineDeviceCount": len(online_devs),
                "devices": active_devs,
                "lastSeen": last_seen,
                "paperCount": int(paper_counts.get(u.id, 0)),
                "glossaryCount": int(glossary_counts.get(u.id, 0)),
                "totalCostRmb": cost,
            }
        )
    return result


@admin_router.delete("/sessions/{session_id}")
def admin_kick_session(session_id: str, db: Session = Depends(get_db)) -> Dict[str, Any]:
    """管理员强制让某个账号的指定设备会话立刻下线。"""
    ok = mark_session_offline(db, session_id)
    if not ok:
        raise HTTPException(status_code=404, detail="设备会话不存在")
    return {"ok": True, "sessionId": session_id}


@admin_router.post("/users")
def admin_create_user(req: AdminCreateUserReq, db: Session = Depends(get_db)) -> Dict[str, Any]:
    """管理员新建用户账号，并自动为其初始化默认 CS 术语词库。"""
    username = (req.username or "").strip()
    email = (req.email or "").strip().lower()
    password = req.password or ""
    role = (req.role or "user").strip().lower()
    if role not in ("user", "admin"):
        role = "user"

    if not re.match(r"^[a-zA-Z0-9_\-\u4e00-\u9fff]{2,32}$", username):
        raise HTTPException(status_code=400, detail="用户名需为 2~32 位中英文、数字或下划线")
    if not email or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(status_code=400, detail="请填写有效的邮箱地址")
    if len(password) < 6 or len(password) > 128:
        raise HTTPException(status_code=400, detail="密码长度需在 6~128 位之间")

    if db.query(UserModel).filter(UserModel.username == username).first():
        raise HTTPException(status_code=409, detail="该用户名已存在")
    if db.query(UserModel).filter(UserModel.email == email).first():
        raise HTTPException(status_code=409, detail="该邮箱已被注册")

    user = UserModel(
        id=f"usr-{uuid.uuid4().hex[:12]}",
        username=username,
        email=email,
        password_hash=hash_password(password),
        role=role,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    seed_user_defaults(db, user.id)
    return {"ok": True, "user": user.to_dict()}


@admin_router.patch("/users/{user_id}")
def admin_update_user(
    user_id: str, req: AdminUpdateUserReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """管理员修改指定用户的用户名、邮箱、角色或密码。"""
    user = db.get(UserModel, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")

    if req.username is not None:
        uname = req.username.strip()
        if not re.match(r"^[a-zA-Z0-9_\-\u4e00-\u9fff]{2,32}$", uname):
            raise HTTPException(status_code=400, detail="用户名需为 2~32 位中英文、数字或下划线")
        conflict = (
            db.query(UserModel)
            .filter(UserModel.username == uname, UserModel.id != user_id)
            .first()
        )
        if conflict:
            raise HTTPException(status_code=409, detail="该用户名已被其他账号占用")
        user.username = uname

    if req.email is not None:
        em = req.email.strip().lower()
        if not em or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", em):
            raise HTTPException(status_code=400, detail="邮箱格式不正确")
        conflict = (
            db.query(UserModel)
            .filter(UserModel.email == em, UserModel.id != user_id)
            .first()
        )
        if conflict:
            raise HTTPException(status_code=409, detail="该邮箱已被其他账号占用")
        user.email = em

    if req.role is not None:
        r = req.role.strip().lower()
        if r not in ("user", "admin"):
            raise HTTPException(status_code=400, detail="角色只能是 user 或 admin")
        user.role = r

    if req.newPassword is not None and req.newPassword.strip():
        pwd = req.newPassword.strip()
        if len(pwd) < 6 or len(pwd) > 128:
            raise HTTPException(status_code=400, detail="新密码长度需在 6~128 位之间")
        user.password_hash = hash_password(pwd)

    db.commit()
    db.refresh(user)
    return {"ok": True, "user": user.to_dict()}


@admin_router.post("/users/{user_id}/reset-password")
def admin_reset_user_password(
    user_id: str, req: AdminResetPasswordReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """管理员重置指定用户密码。"""
    user = db.get(UserModel, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
    new_pwd = (req.newPassword or "").strip()
    if len(new_pwd) < 6 or len(new_pwd) > 128:
        raise HTTPException(status_code=400, detail="新密码长度需在 6~128 位之间")
    user.password_hash = hash_password(new_pwd)
    db.commit()
    return {"ok": True, "username": user.username}


@admin_router.delete("/users/{user_id}")
def admin_delete_user(user_id: str, db: Session = Depends(get_db)) -> Dict[str, Any]:
    """管理员删除指定用户并清空其全部云端数据与 PDF 文件。"""
    user = db.get(UserModel, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
    username = user.username
    delete_user_account_data(db, user_id)
    return {"ok": True, "deletedUser": username}


# ==================== 5. 数据库表完整增删改查 CRUD（严格白名单防注入 + 敏感字段脱敏） ====================

MASKED_SECRET_PLACEHOLDER = "•••••••• (已隐藏)"


def _mask_sensitive_value(col_name: str, val: Any, truncate: bool = True) -> Any:
    if val is None:
        return None
    lower = col_name.lower()
    if "password" in lower or "secret" in lower:
        return MASKED_SECRET_PLACEHOLDER
    if isinstance(val, str):
        masked = re.sub(r"enc:[A-Za-z0-9_\-=]{12,}", "enc:••••••••(Fernet加密)", val)
        if truncate and len(masked) > 260:
            return masked[:260] + "…"
        return masked
    return val


def _validate_table_and_schema(table_name: str) -> tuple[List[str], str]:
    """校验表名是否在数据库真实白名单中，并返回 (全部列名列表, 主键列名)。"""
    insp = inspect(engine)
    valid_tables = set(insp.get_table_names())
    if table_name not in valid_tables or not re.match(r"^[a-zA-Z0-9_]+$", table_name):
        raise HTTPException(status_code=404, detail=f"数据表 {table_name} 不存在")
    cols = [c["name"] for c in insp.get_columns(table_name)]
    pk_info = insp.get_pk_constraint(table_name) or {}
    pk_cols = pk_info.get("constrained_columns") or []
    pk_col = pk_cols[0] if pk_cols else cols[0]
    return cols, pk_col


@admin_router.get("/tables")
def admin_list_tables(db: Session = Depends(get_db)) -> List[Dict[str, Any]]:
    """列出数据库全部数据表、主键字段及行数统计。"""
    insp = inspect(engine)
    table_names = sorted(insp.get_table_names())
    tables: List[Dict[str, Any]] = []
    for name in table_names:
        if not re.match(r"^[a-zA-Z0-9_]+$", name):
            continue
        cnt = db.execute(text(f'SELECT COUNT(*) FROM "{name}"')).scalar() or 0
        cols = [c["name"] for c in insp.get_columns(name)]
        pk_info = insp.get_pk_constraint(name) or {}
        pk_cols = pk_info.get("constrained_columns") or []
        tables.append(
            {
                "name": name,
                "rowCount": int(cnt),
                "columns": cols,
                "primaryKey": pk_cols[0] if pk_cols else (cols[0] if cols else "id"),
            }
        )
    return tables


@admin_router.get("/tables/{table_name}")
def admin_read_table(
    table_name: str,
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """分页浏览并支持关键词搜索指定数据表（返回完整行数据供编辑 + 敏感字段自动脱敏）。"""
    cols, pk_col = _validate_table_and_schema(table_name)
    keyword = (q or "").strip()

    where_sql = ""
    params: Dict[str, Any] = {"lim": limit, "off": offset}
    if keyword:
        searchable = [
            c for c in cols if "password" not in c.lower() and "secret" not in c.lower()
        ]
        if searchable:
            conds = [f'CAST("{c}" AS TEXT) LIKE :kw' for c in searchable]
            where_sql = " WHERE " + " OR ".join(conds)
            params["kw"] = f"%{keyword}%"

    total = db.execute(text(f'SELECT COUNT(*) FROM "{table_name}"{where_sql}'), params).scalar() or 0
    rows_res = db.execute(
        text(f'SELECT * FROM "{table_name}"{where_sql} LIMIT :lim OFFSET :off'),
        params,
    )
    columns = list(rows_res.keys())
    rows: List[Dict[str, Any]] = []
    for r in rows_res.fetchall():
        mapping = dict(zip(columns, r))
        # 返回表格展示值与可供弹窗编辑的完整非截断值（密码仍脱敏）
        rows.append(
            {
                "_pk": mapping.get(pk_col),
                "display": {k: _mask_sensitive_value(k, v, truncate=True) for k, v in mapping.items()},
                "raw": {k: _mask_sensitive_value(k, v, truncate=False) for k, v in mapping.items()},
            }
        )

    return {
        "table": table_name,
        "primaryKey": pk_col,
        "columns": columns,
        "total": int(total),
        "limit": limit,
        "offset": offset,
        "rows": rows,
    }


@admin_router.post("/tables/{table_name}/rows")
def admin_insert_table_row(
    table_name: str, req: AdminTableRowReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """向指定数据表新增一行记录（严格白名单列名参数化写入，防止 SQL 注入）。"""
    cols, pk_col = _validate_table_and_schema(table_name)
    valid_col_set = set(cols)
    clean_values: Dict[str, Any] = {}

    for k, v in (req.values or {}).items():
        if k not in valid_col_set:
            continue
        if v == "" or v is None:
            continue
        if k == "password_hash" and isinstance(v, str) and not v.startswith("$2"):
            clean_values[k] = hash_password(v)
        else:
            clean_values[k] = v

    # 如果主键未填写且主键为 id，自动生成唯一 ID
    if pk_col not in clean_values and pk_col == "id":
        clean_values[pk_col] = f"row-{uuid.uuid4().hex[:10]}"

    if not clean_values:
        raise HTTPException(status_code=400, detail="请至少填写一个有效字段")

    col_names = list(clean_values.keys())
    cols_sql = ", ".join(f'"{c}"' for c in col_names)
    placeholders = ", ".join(f":v_{i}" for i in range(len(col_names)))
    params = {f"v_{i}": clean_values[c] for i, c in enumerate(col_names)}

    try:
        db.execute(text(f'INSERT INTO "{table_name}" ({cols_sql}) VALUES ({placeholders})'), params)
        db.commit()
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"新增记录失败：{exc}")

    return {"ok": True, "pk": clean_values.get(pk_col)}


@admin_router.put("/tables/{table_name}/rows/{row_pk:path}")
def admin_update_table_row(
    table_name: str, row_pk: str, req: AdminTableRowReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """修改指定数据表中某一行的任意字段（自动忽略未修改的脱敏占位符，保护密钥与密码哈希）。"""
    cols, pk_col = _validate_table_and_schema(table_name)
    valid_col_set = set(cols)

    updates: Dict[str, Any] = {}
    for k, v in (req.values or {}).items():
        if k not in valid_col_set or k == pk_col:
            continue
        if isinstance(v, str) and (
            v == MASKED_SECRET_PLACEHOLDER or "enc:••••••••(Fernet加密)" in v
        ):
            continue
        if k == "password_hash" and isinstance(v, str) and v.strip():
            updates[k] = hash_password(v.strip()) if not v.startswith("$2") else v
        else:
            updates[k] = v

    if not updates:
        return {"ok": True, "updated": 0}

    col_names = list(updates.keys())
    set_sql = ", ".join(f'"{c}" = :v_{i}' for i, c in enumerate(col_names))
    params: Dict[str, Any] = {f"v_{i}": updates[c] for i, c in enumerate(col_names)}
    params["target_pk"] = row_pk

    try:
        res = db.execute(
            text(f'UPDATE "{table_name}" SET {set_sql} WHERE "{pk_col}" = :target_pk'),
            params,
        )
        db.commit()
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到对应的记录")
    except HTTPException:
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"更新记录失败：{exc}")

    return {"ok": True, "updated": res.rowcount}


@admin_router.delete("/tables/{table_name}/rows/{row_pk:path}")
def admin_delete_table_row(
    table_name: str, row_pk: str, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """删除指定数据表中的某一行（若删 users 表则同步彻底清理该用户云端文件与关联记录）。"""
    _cols, pk_col = _validate_table_and_schema(table_name)

    if table_name == "users":
        user = db.get(UserModel, row_pk)
        if not user:
            raise HTTPException(status_code=404, detail="用户不存在")
        delete_user_account_data(db, row_pk)
        return {"ok": True, "deleted": 1}

    try:
        res = db.execute(
            text(f'DELETE FROM "{table_name}" WHERE "{pk_col}" = :target_pk'),
            {"target_pk": row_pk},
        )
        db.commit()
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到对应的记录")
    except HTTPException:
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"删除记录失败：{exc}")

    return {"ok": True, "deleted": res.rowcount}


@admin_router.put("/config")
def admin_update_config(req: AdminUpdateConfigReq) -> Dict[str, Any]:
    """在线修改并立即生效云端运行配置（发布客户端新版本、更新日志、开关开放注册、限制上传大小）。"""
    patch: Dict[str, Any] = {}
    if req.appVersion is not None:
        v = req.appVersion.strip().lstrip("vV")
        if not re.match(r"^\d+(\.\d+){0,3}$", v):
            raise HTTPException(status_code=400, detail="版本号格式不正确，例如 0.1 或 0.2")
        patch["appVersion"] = v
    if req.releaseNotes is not None:
        patch["releaseNotes"] = req.releaseNotes.strip()
    if req.downloadUrl is not None:
        patch["downloadUrl"] = req.downloadUrl.strip()
    if req.registrationEnabled is not None:
        patch["registrationEnabled"] = bool(req.registrationEnabled)
    if req.maxUploadMb is not None:
        if req.maxUploadMb < 1 or req.maxUploadMb > 200:
            raise HTTPException(status_code=400, detail="单篇上传大小限制需在 1 ~ 200 MB 之间")
        patch["maxUploadMb"] = int(req.maxUploadMb)
    if req.maxTranslateWorkers is not None:
        if req.maxTranslateWorkers < 1 or req.maxTranslateWorkers > 8:
            raise HTTPException(status_code=400, detail="PDF 并发翻译上限需在 1 ~ 8 之间")
        patch["maxTranslateWorkers"] = set_max_translate_workers(int(req.maxTranslateWorkers))
    if req.minShellVersion is not None:
        mv = req.minShellVersion.strip().lstrip("vV")
        if mv and re.match(r"^\d+(\.\d+){0,3}$", mv):
            patch["minShellVersion"] = mv

    updated = save_runtime_config(patch)
    return {"ok": True, "config": updated}


# ==================== 6. 用户操作与系统错误日志查询 / 清理 ====================

@admin_router.get("/logs")
def admin_list_logs(
    level: str = Query(default=""),
    category: str = Query(default=""),
    q: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=300),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """按级别、模块与关键词分页查询服务器端持久化用户与错误日志。"""
    query = db.query(SystemLogModel)
    lv = (level or "").strip().upper()
    if lv in ("INFO", "WARN", "ERROR"):
        query = query.filter(SystemLogModel.level == lv)
    cat = (category or "").strip().lower()
    if cat:
        query = query.filter(SystemLogModel.category == cat)
    kw = (q or "").strip()
    if kw:
        like_kw = f"%{kw}%"
        query = query.filter(
            SystemLogModel.username.ilike(like_kw)
            | SystemLogModel.summary.ilike(like_kw)
            | SystemLogModel.detail.ilike(like_kw)
            | SystemLogModel.task_id.ilike(like_kw)
        )

    total = query.count()
    rows = (
        query.order_by(SystemLogModel.created_at.desc(), SystemLogModel.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return {
        "total": int(total),
        "limit": limit,
        "offset": offset,
        "logs": [r.to_dict() for r in rows],
    }


@admin_router.delete("/logs")
def admin_clear_logs(
    level: str = Query(default=""),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """清空全部日志或仅清空指定级别（例如仅清 INFO 保留 ERROR）。"""
    query = db.query(SystemLogModel)
    lv = (level or "").strip().upper()
    if lv in ("INFO", "WARN", "ERROR"):
        query = query.filter(SystemLogModel.level == lv)
    deleted = query.delete(synchronize_session=False)
    db.commit()
    return {"ok": True, "deleted": int(deleted)}


# ==================== 7. 自托管安装包上传（供五端应用内直接下载更新） ====================

RELEASE_FILE_MAP = {
    "android": "omni-paper-android.apk",
    "mac": "omni-paper-mac-arm64.zip",
    "win": "omni-paper-win-x64.zip",
    "web_bundle": "omni-paper-web-bundle.zip",
}


def get_available_platform_downloads(base_url: str = "") -> Dict[str, str]:
    """扫描服务器 releases/ 目录，返回已上传安装包对应的直链地址。"""
    prefix = base_url.rstrip("/")
    available: Dict[str, str] = {}
    for plat, fname in RELEASE_FILE_MAP.items():
        p = RELEASES_DIR / fname
        if p.exists() and p.is_file() and p.stat().st_size > 1024:
            available[plat] = f"{prefix}/api/app/download/{plat}"
    return available
