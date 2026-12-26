"""
backend/main.py — ScholarFlow 本地 FastAPI 后端服务入口

教学说明：
1. 本服务监听在 http://127.0.0.1:8765，只在本机回环地址提供服务，安全且无延迟。
2. 接口设计遵循 RESTful 风格，与前端 4 个页面一一对应：
   - /api/glossary          -> 本地词库增删改查
   - /api/settings          -> DeepSeek / PDFMathTranslate / 数据库设置
   - /api/tasks             -> 翻译任务队列、发起翻译、轮询进度、流式读取译文 PDF
3. 通过 FastAPI 的 BackgroundTasks，发起翻译请求时会立刻返回 task_id，
   耗时的 PDF 解析与 DeepSeek 翻译在后台线程异步跑，前端可以平滑轮询进度。
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import (
    LOCAL_SINGLE_USER,
    check_rate_limit,
    create_access_token,
    create_or_reuse_session,
    get_client_ip,
    get_current_user,
    get_session_live_ts,
    hash_password,
    mark_session_offline,
    verify_password,
)
from database import (
    GlossaryTermModel,
    PaperFolderModel,
    RELEASES_DIR,
    SessionLocal,
    TextTranslationCacheModel,
    TextTranslationLogModel,
    TranslationTaskModel,
    UserModel,
    UserSessionModel,
    cleanup_expired_cache,
    delete_user_account_data,
    get_cache_stats,
    get_db,
    get_user_upload_root,
    init_db,
    load_settings,
    resolve_active_llm_config,
    save_settings,
    seed_user_defaults,
    test_mysql_connection,
    write_user_log,
)
from translator import (
    enqueue_translation,
    ensure_translation_workers_started,
    get_max_translate_workers,
    get_queue_status,
    run_analysis_for_task,
    set_max_translate_workers,
    test_deepseek_connection,
)
from admin_routes import (
    ONLINE_WINDOW_SECONDS,
    RELEASE_FILE_MAP,
    admin_router,
    get_available_platform_downloads,
    get_runtime_config,
)

MAX_UPLOAD_MB = max(1, int(os.getenv("MAX_UPLOAD_MB", "25") or "25"))
app = FastAPI(title="全能文献阅读工具 Backend API", version="1.0.0")

# 允许全端（Web / Electron / Capacitor Android & iOS）跨域携带 Bearer Token 访问后端 API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(admin_router)


@app.on_event("startup")
def on_startup() -> None:
    """服务启动时自动初始化数据库表、默认种子数据、修复上次热更新中断的任务并启动翻译队列。"""
    init_db()
    # 若上次服务器热更新重启时有任务正处于 translating/queued，标记清晰提示并写入日志
    with SessionLocal() as db:
        interrupted = (
            db.query(TranslationTaskModel)
            .filter(TranslationTaskModel.status.in_(["translating", "queued"]))
            .all()
        )
        for t in interrupted:
            t.status = "failed"
            t.stage = "服务重启中断，请重试"
            t.error_message = "服务器刚完成热更新重启导致任务中断，请点击「重新翻译」即可恢复"
            write_user_log(
                level="WARN",
                category="translate",
                summary=f"任务因服务器重启被中断：《{t.file_name}》",
                detail=f"task_id={t.id} 在服务重启前处于 translating/queued 状态，已自动标记为可重试",
                user_id=t.user_id or "",
                task_id=t.id,
            )
        if interrupted:
            db.commit()
    cfg_workers = int(get_runtime_config().get("maxTranslateWorkers", 2) or 2)
    set_max_translate_workers(cfg_workers)
    ensure_translation_workers_started()
    write_user_log(
        level="INFO",
        category="system",
        summary=f"云端后端服务启动完成（PDF 并发槽数：{get_max_translate_workers()}）",
    )


# ==================== Pydantic 请求体校验模型 ====================

class AuthRegisterReq(BaseModel):
    username: str
    email: str
    password: str
    deviceId: Optional[str] = None
    deviceName: Optional[str] = None
    platform: Optional[str] = None
    appVersion: Optional[str] = None


class AuthLoginReq(BaseModel):
    account: str
    password: str
    deviceId: Optional[str] = None
    deviceName: Optional[str] = None
    platform: Optional[str] = None
    appVersion: Optional[str] = None


class ChangePasswordReq(BaseModel):
    oldPassword: str
    newPassword: str


class DeleteAccountReq(BaseModel):
    password: str

class GlossaryCreateReq(BaseModel):
    en: str
    zh: str
    strategy: str = "force"
    domain: str = "通用 CS"
    source: str = "global"
    note: Optional[str] = ""


class GlossaryUpdateReq(BaseModel):
    zh: str
    strategy: str = "force"


class TranslateStartReq(BaseModel):
    filePath: str
    fileName: str
    domain: str = "NLP & LLM"
    # 是否强制重新调用 DeepSeek 翻译（False 时若本地已有同文件有效译文则直接 0 花费复用）
    forceRetranslate: bool = False
    # 可选：在文献库某个文件夹内导入文献时，自动归入该文件夹
    folderId: Optional[str] = None


class RenameReq(BaseModel):
    title: str


class TaskMetaUpdateReq(BaseModel):
    title: Optional[str] = None
    folderId: Optional[str] = None
    isStarred: Optional[bool] = None
    keepForever: Optional[bool] = None
    tags: Optional[List[str]] = None
    userNote: Optional[str] = None


class FolderReq(BaseModel):
    name: str
    color: str = "blue"


class DeepSeekTestReq(BaseModel):
    deepseekApiKey: str
    deepseekBaseUrl: str = "https://api.deepseek.com"
    deepseekModel: str = "deepseek-chat"
    providerName: str = "DeepSeek"


class MysqlTestReq(BaseModel):
    mysqlHost: str = "127.0.0.1"
    mysqlPort: str = "3306"
    mysqlDatabase: str = "scholarflow"
    mysqlUser: str = "root"
    mysqlPassword: str = ""


class TextTranslateReq(BaseModel):
    text: str
    # auto（自动检测英⇄中）| en2zh（英译中）| zh2en（中译英学术润色）
    direction: str = "auto"
    domain: str = "NLP & LLM"
    # 是否自动合并从 PDF 复制段落时产生的多余换行与连字符断词
    cleanPdfLineBreaks: bool = True
    # 技术文档模式：自动识别并强保护 CLI 命令、参数开关（--flag）、函数/变量名与代码块不翻译
    preserveCodeAndCommands: bool = True
    # 是否强制跳过本地缓存重新调用 DeepSeek 翻译（默认 False，命中缓存直接 0 花费返回）
    forceRefresh: bool = False


class CacheCleanupReq(BaseModel):
    clearAllText: bool = False
    cleanExpiredPdf: Optional[bool] = None


# ==================== 1. 健康检查、系统模式与多用户认证 ====================

@app.get("/api/health")
def health_check() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "omni-paper-reader-backend",
        "mode": "local" if LOCAL_SINGLE_USER else "cloud",
        "queue": get_queue_status(),
    }


@app.get("/api/system/info")
def system_info(request: Request) -> Dict[str, Any]:
    """供五端客户端探测云端运行状态与最新版本号（附带各平台服务器直链安装包）。"""
    cfg = get_runtime_config()
    base_origin = str(request.base_url).rstrip("/")
    # 反代下统一优先用 https 协议构造下载直链
    if request.headers.get("x-forwarded-proto") == "https" and base_origin.startswith("http://"):
        base_origin = "https://" + base_origin[len("http://"):]
    plat_downloads = get_available_platform_downloads(base_origin)
    return {
        "mode": "local" if LOCAL_SINGLE_USER else "cloud",
        "appVersion": cfg.get("appVersion", "0.23"),
        "minShellVersion": cfg.get("minShellVersion", "0.23"),
        "releaseNotes": cfg.get("releaseNotes", ""),
        "downloadUrl": cfg.get("downloadUrl", f"{base_origin}/api/app/download/auto"),
        "webBundleUrl": plat_downloads.get("web_bundle", ""),
        "platformDownloads": plat_downloads,
        "requireAuth": not LOCAL_SINGLE_USER,
        "registrationEnabled": bool(cfg.get("registrationEnabled", True)),
        "maxUploadMb": int(cfg.get("maxUploadMb", MAX_UPLOAD_MB)),
        "maxTranslateWorkers": get_max_translate_workers(),
        "queue": get_queue_status(),
    }


@app.get("/api/app/version")
def get_app_version(request: Request) -> Dict[str, Any]:
    """独立版本检查接口，供客户端设置页「检查更新」与启动静默检测调用。"""
    cfg = get_runtime_config()
    base_origin = str(request.base_url).rstrip("/")
    if request.headers.get("x-forwarded-proto") == "https" and base_origin.startswith("http://"):
        base_origin = "https://" + base_origin[len("http://"):]
    plat_downloads = get_available_platform_downloads(base_origin)
    return {
        "version": cfg.get("appVersion", "0.23"),
        "minShellVersion": cfg.get("minShellVersion", "0.23"),
        "releaseNotes": cfg.get("releaseNotes", ""),
        "downloadUrl": cfg.get("downloadUrl", f"{base_origin}/api/app/download/auto"),
        "webBundleUrl": plat_downloads.get("web_bundle", ""),
        "platformDownloads": plat_downloads,
    }


@app.api_route("/api/app/download/{platform}", methods=["GET", "HEAD"])
def download_release_package(platform: str, request: Request):
    """
    全平台高速自托管安装包直链下载接口：
    - platform=android -> 下载 vivo Pad / 安卓最新 .apk
    - platform=mac     -> 下载 macOS Apple Silicon 最新 .zip
    - platform=win     -> 下载 Windows 64位最新 .zip
    - platform=auto    -> 根据请求 User-Agent 自动识别设备并推送对应安装包
    """
    plat = (platform or "auto").strip().lower()
    if plat == "auto":
        ua = (request.headers.get("user-agent") or "").lower()
        if "android" in ua:
            plat = "android"
        elif "windows" in ua:
            plat = "win"
        elif "macintosh" in ua or "mac os" in ua:
            plat = "mac"
        else:
            plat = "android"

    fname = RELEASE_FILE_MAP.get(plat)
    if not fname:
        raise HTTPException(status_code=404, detail="不支持的安装包平台")

    file_path = RELEASES_DIR / fname
    if not file_path.exists():
        raise HTTPException(status_code=404, detail=f"服务器尚未上传 {plat} 平台的安装包")

    ver = get_runtime_config().get("appVersion", "0.23")
    if plat == "android":
        media_type = "application/vnd.android.package-archive"
        download_name = f"OmniPaperReader-v{ver}.apk"
    elif plat == "mac":
        media_type = "application/zip"
        download_name = f"OmniPaperReader-mac-v{ver}.zip"
    elif plat == "web_bundle":
        media_type = "application/zip"
        download_name = f"OmniPaperReader-web-bundle-v{ver}.zip"
    else:
        media_type = "application/zip"
        download_name = f"OmniPaperReader-win-v{ver}.zip"

    return FileResponse(
        path=str(file_path),
        media_type=media_type,
        filename=download_name,
    )


@app.post("/api/auth/register")
def register_user(
    req: AuthRegisterReq, request: Request, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """开放注册接口：带 IP 限流、注册总开关、用户名与必填邮箱校验，并自动为新账号初始化默认 CS 词库。"""
    if not get_runtime_config().get("registrationEnabled", True):
        raise HTTPException(status_code=403, detail="当前已暂停开放新用户注册，请联系管理员")
    check_rate_limit(f"register:{get_client_ip(request)}", max_calls=8, window_seconds=3600)

    username = (req.username or "").strip()
    email = (req.email or "").strip().lower()
    password = req.password or ""

    if not re.match(r"^[a-zA-Z0-9_\-\u4e00-\u9fff]{2,32}$", username):
        raise HTTPException(status_code=400, detail="用户名需为 2~32 位中英文、数字或下划线")
    if not email or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(status_code=400, detail="请填写有效的邮箱地址")
    if len(password) < 6 or len(password) > 128:
        raise HTTPException(status_code=400, detail="密码长度需在 6~128 位之间")

    if db.query(UserModel).filter(UserModel.username == username).first():
        raise HTTPException(status_code=409, detail="该用户名已被注册，请换一个")
    if db.query(UserModel).filter(UserModel.email == email).first():
        raise HTTPException(status_code=409, detail="该邮箱已被注册，请直接登录")

    user = UserModel(
        id=f"usr-{uuid.uuid4().hex[:12]}",
        username=username,
        email=email,
        password_hash=hash_password(password),
        role="user",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    seed_user_defaults(db, user.id)

    sess = create_or_reuse_session(
        db,
        user,
        request,
        device_id=req.deviceId,
        device_name=req.deviceName,
        platform=req.platform,
        app_version=req.appVersion,
    )
    token = create_access_token(user.id, user.username, session_id=sess.id)
    write_user_log(
        level="INFO",
        category="auth",
        summary=f"新用户注册并登录：{user.username}（{sess.device_name}）",
        detail=f"ip={sess.ip_address}, platform={sess.platform}, ver={sess.app_version}",
        user_id=user.id,
        username=user.username,
    )
    return {
        "accessToken": token,
        "tokenType": "bearer",
        "sessionId": sess.id,
        "user": user.to_dict(),
    }


@app.post("/api/auth/login")
def login_user(
    req: AuthLoginReq, request: Request, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """支持用户名或邮箱登录，带防暴力破解限流与多设备会话登记。"""
    check_rate_limit(f"login:{get_client_ip(request)}", max_calls=20, window_seconds=600)

    account = (req.account or "").strip()
    password = req.password or ""
    if not account or not password:
        raise HTTPException(status_code=400, detail="请输入账号和密码")

    user = (
        db.query(UserModel)
        .filter((UserModel.username == account) | (UserModel.email == account.lower()))
        .first()
    )
    if not user or not verify_password(password, user.password_hash):
        write_user_log(
            level="WARN",
            category="auth",
            summary=f"登录失败：账号或密码错误（尝试账号：{account[:40]}）",
            detail=f"ip={get_client_ip(request)}",
        )
        raise HTTPException(status_code=401, detail="用户名/邮箱或密码错误")

    sess = create_or_reuse_session(
        db,
        user,
        request,
        device_id=req.deviceId,
        device_name=req.deviceName,
        platform=req.platform,
        app_version=req.appVersion,
    )
    token = create_access_token(user.id, user.username, session_id=sess.id)
    write_user_log(
        level="INFO",
        category="auth",
        summary=f"用户登录成功：{user.username}（{sess.device_name}）",
        detail=f"ip={sess.ip_address}, platform={sess.platform}, ver={sess.app_version}",
        user_id=user.id,
        username=user.username,
    )
    return {
        "accessToken": token,
        "tokenType": "bearer",
        "sessionId": sess.id,
        "user": user.to_dict(),
    }


@app.post("/api/auth/logout")
def logout_user(
    request: Request,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """主动退出登录：立即将当前设备会话标为离线，后台在线人数 0 秒同步下降。"""
    sid = getattr(request.state, "session_id", "")
    if sid:
        sess = db.get(UserSessionModel, sid)
        dev_name = sess.device_name if sess else "当前设备"
        mark_session_offline(db, sid)
        write_user_log(
            level="INFO",
            category="auth",
            summary=f"用户退出登录：{current_user.username}（{dev_name}）",
            detail=f"session_id={sid}, ip={get_client_ip(request)}",
            user_id=current_user.id,
            username=current_user.username,
        )
    return {"ok": True}


@app.post("/api/auth/heartbeat")
def auth_heartbeat(
    request: Request,
    current_user: UserModel = Depends(get_current_user),
) -> Dict[str, Any]:
    """轻量级在线心跳接口（每 30 秒调用一次），保持本设备精准在线状态。"""
    return {
        "ok": True,
        "sessionId": getattr(request.state, "session_id", ""),
        "username": current_user.username,
    }


@app.get("/api/auth/sessions")
def list_my_sessions(
    request: Request,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """列出当前账号在所有已登录设备（Mac / Windows / vivo Pad / iPhone / Web）上的会话与实时在线状态。"""
    import time as _time

    current_sid = getattr(request.state, "session_id", "")
    now_ts = _time.time()
    rows = (
        db.query(UserSessionModel)
        .filter(
            UserSessionModel.user_id == current_user.id,
            UserSessionModel.is_online == 1,
        )
        .order_by(UserSessionModel.last_active_ts.desc())
        .all()
    )
    devices_by_did: Dict[str, Dict[str, Any]] = {}
    for s in rows:
        live_ts = get_session_live_ts(s.id, float(s.last_active_ts or 0.0))
        live_online = (now_ts - live_ts) <= ONLINE_WINDOW_SECONDS
        # 过滤掉已离线的老版本 auto-* 幽灵设备行，保持设备列表干净准确
        if (s.device_id or "").startswith("auto-") and not live_online:
            continue
        last_str = (
            datetime.fromtimestamp(live_ts).strftime("%Y-%m-%d %H:%M:%S")
            if live_ts > 0
            else (s.last_active_at or "")
        )
        is_cur = bool(current_sid and s.id == current_sid)
        item = {
            "id": s.id,
            "deviceId": s.device_id,
            "deviceName": "Android 平板客户端" if s.device_name == "K (Android)" else (s.device_name or "未知设备"),
            "platform": s.platform or "web",
            "appVersion": s.app_version or "",
            "ipAddress": s.ip_address or "",
            "isOnline": live_online,
            "isCurrent": is_cur,
            "lastActiveAt": last_str,
            "lastActiveTs": live_ts,
            "createdAt": s.created_at or "",
        }
        prev = devices_by_did.get(s.device_id)
        if prev is None or is_cur or live_ts > prev["lastActiveTs"]:
            devices_by_did[s.device_id] = item
    devices = list(devices_by_did.values())
    # 当前设备排最前，其次在线设备，再按最近活跃倒序
    devices.sort(key=lambda d: (0 if d["isCurrent"] else 1, 0 if d["isOnline"] else 1, -d["lastActiveTs"]))
    for d in devices:
        d.pop("lastActiveTs", None)
    return {"sessions": devices, "currentSessionId": current_sid}


@app.delete("/api/auth/sessions/{session_id}")
def revoke_my_session(
    session_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """允许用户在个人账号中心远程下线自己的另一台设备。"""
    row = (
        db.query(UserSessionModel)
        .filter(UserSessionModel.id == session_id, UserSessionModel.user_id == current_user.id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="未找到该设备登录会话")
    mark_session_offline(db, session_id)
    return {"ok": True, "sessionId": session_id}


@app.get("/api/auth/me")
def get_me(current_user: UserModel = Depends(get_current_user)) -> Dict[str, Any]:
    return {"user": current_user.to_dict(), "mode": "local" if LOCAL_SINGLE_USER else "cloud"}


@app.post("/api/auth/change-password")
def change_password(
    req: ChangePasswordReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """修改当前登录账号的密码（需校验原密码）。"""
    if LOCAL_SINGLE_USER:
        raise HTTPException(status_code=400, detail="本机单机模式无需密码管理")
    if not verify_password(req.oldPassword or "", current_user.password_hash or ""):
        raise HTTPException(status_code=400, detail="原密码不正确")
    new_pwd = req.newPassword or ""
    if len(new_pwd) < 6 or len(new_pwd) > 128:
        raise HTTPException(status_code=400, detail="新密码长度需在 6~128 位之间")
    if new_pwd == req.oldPassword:
        raise HTTPException(status_code=400, detail="新密码不能与原密码相同")
    current_user.password_hash = hash_password(new_pwd)
    db.commit()
    return {"ok": True, "message": "密码修改成功"}


@app.post("/api/auth/delete-account")
def delete_account(
    req: DeleteAccountReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """永久注销当前云端账号：校验当前密码后彻底删除该用户的全部云端文献、词库、配置与账号记录。"""
    if LOCAL_SINGLE_USER:
        raise HTTPException(status_code=400, detail="本机单机模式不支持注销账号")
    if not verify_password(req.password or "", current_user.password_hash or ""):
        raise HTTPException(status_code=400, detail="当前密码不正确，无法注销账号")
    delete_user_account_data(db, current_user.id)
    return {"ok": True, "deleted": True}


@app.get("/api/stats/costs")
def get_cost_summary(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """
    汇总当前登录用户的 API 花费（拆分「文献翻译」「论文解析」「文本快译」三项，
    并按自然日聚合每日花费与明细列表），供「费用统计」页面展示与导出账单。
    """
    from datetime import datetime

    today_prefix = datetime.now().strftime("%Y-%m-%d")
    rows = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.user_id == current_user.id)
        .all()
    )
    text_rows = (
        db.query(TextTranslationLogModel)
        .filter(TextTranslationLogModel.user_id == current_user.id)
        .order_by(TextTranslationLogModel.created_at.desc(), TextTranslationLogModel.id.desc())
        .all()
    )

    translate_total = 0.0
    analysis_total = 0.0
    text_total = 0.0
    today_total = 0.0
    translated_count = 0
    analyzed_count = 0
    analysis_tokens = 0
    text_count = 0
    text_tokens = 0

    daily_map: Dict[str, Dict[str, Any]] = {}

    def _get_day_bucket(day_key: str) -> Dict[str, Any]:
        return daily_map.setdefault(
            day_key,
            {
                "date": day_key,
                "translateCostRmb": 0.0,
                "analysisCostRmb": 0.0,
                "textTranslateCostRmb": 0.0,
                "totalCostRmb": 0.0,
                "paperCount": 0,
                "textTranslateCount": 0,
            },
        )

    for r in rows:
        t_cost = float(r.translate_cost_rmb or 0.0) if r.status == "completed" else 0.0
        a_cost = float(r.analysis_cost_rmb or 0.0) if r.analysis_status == "completed" else 0.0
        if r.status == "completed":
            translated_count += 1
            translate_total += t_cost
        if r.analysis_status == "completed":
            analyzed_count += 1
            analysis_total += a_cost
            analysis_tokens += int(r.analysis_input_tokens or 0) + int(r.analysis_output_tokens or 0)

        day_key = (r.created_at or today_prefix)[:10]
        if day_key == today_prefix:
            today_total += t_cost + a_cost

        bucket = _get_day_bucket(day_key)
        bucket["translateCostRmb"] = round(bucket["translateCostRmb"] + t_cost, 6)
        bucket["analysisCostRmb"] = round(bucket["analysisCostRmb"] + a_cost, 6)
        bucket["totalCostRmb"] = round(
            bucket["translateCostRmb"] + bucket["analysisCostRmb"] + bucket["textTranslateCostRmb"], 6
        )
        if r.status == "completed" or r.analysis_status == "completed":
            bucket["paperCount"] += 1

    # 聚合「文本快译」的每一次 API 调用花费与 Token 消耗
    for tr in text_rows:
        q_cost = float(tr.cost_rmb or 0.0)
        text_count += 1
        text_total += q_cost
        text_tokens += int(tr.input_tokens or 0) + int(tr.output_tokens or 0)

        day_key = (tr.created_at or today_prefix)[:10]
        if day_key == today_prefix:
            today_total += q_cost

        bucket = _get_day_bucket(day_key)
        bucket["textTranslateCostRmb"] = round(bucket["textTranslateCostRmb"] + q_cost, 6)
        bucket["totalCostRmb"] = round(
            bucket["translateCostRmb"] + bucket["analysisCostRmb"] + bucket["textTranslateCostRmb"], 6
        )
        bucket["textTranslateCount"] += 1

    daily_stats = sorted(daily_map.values(), key=lambda x: x["date"], reverse=True)

    return {
        "totalCostRmb": round(translate_total + analysis_total + text_total, 6),
        "translateCostRmb": round(translate_total, 6),
        "analysisCostRmb": round(analysis_total, 6),
        "textTranslateCostRmb": round(text_total, 6),
        "todayCostRmb": round(today_total, 6),
        "translatedCount": translated_count,
        "analyzedCount": analyzed_count,
        "analysisTokens": analysis_tokens,
        "textTranslateCount": text_count,
        "textTranslateTokens": text_tokens,
        "dailyStats": daily_stats,
        "textLogs": [tr.to_dict() for tr in text_rows[:150]],
    }


@app.get("/api/stats/balance")
def get_deepseek_balance(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """
    调用 DeepSeek 官方余额查询接口 `GET /user/balance`，拉取账号真实剩余余额（CNY/USD）。
    如果用户尚未填写 API Key 或网络不通，优雅降级返回 ok=False，不影响主界面使用。
    """
    import httpx

    settings = load_settings(db, user_id=current_user.id)
    api_key = (settings.get("deepseekApiKey") or "").strip()
    base_url = (settings.get("deepseekBaseUrl") or "https://api.deepseek.com").rstrip("/")
    if not api_key:
        return {"ok": False, "balance": None, "currency": "CNY"}

    # 兼容用户填写 https://api.deepseek.com 或 https://api.deepseek.com/v1 两种写法
    balance_url = base_url[:-3] + "/user/balance" if base_url.endswith("/v1") else f"{base_url}/user/balance"
    try:
        resp = httpx.get(
            balance_url,
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            timeout=6.0,
        )
        if resp.status_code != 200:
            return {"ok": False, "balance": None, "currency": "CNY"}
        data = resp.json()
        infos = data.get("balance_infos") or []
        # 优先显示人民币 CNY 余额
        chosen = next((b for b in infos if b.get("currency") == "CNY"), infos[0] if infos else None)
        if not chosen:
            return {"ok": False, "balance": None, "currency": "CNY"}
        return {
            "ok": True,
            "balance": str(chosen.get("total_balance", "0.00")),
            "currency": str(chosen.get("currency", "CNY")),
            "isAvailable": bool(data.get("is_available", True)),
        }
    except Exception:
        return {"ok": False, "balance": None, "currency": "CNY"}


# ==================== 2. 本地词库 CRUD 接口 ====================

@app.get("/api/glossary")
def list_glossary(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> List[Dict[str, Any]]:
    rows = (
        db.query(GlossaryTermModel)
        .filter(GlossaryTermModel.user_id == current_user.id)
        .order_by(GlossaryTermModel.created_at.desc())
        .all()
    )
    return [r.to_dict() for r in rows]


@app.post("/api/glossary")
def create_glossary_term(
    req: GlossaryCreateReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    row = GlossaryTermModel(
        id=f"term-{uuid.uuid4().hex[:8]}",
        user_id=current_user.id,
        en=req.en.strip(),
        zh=req.en.strip() if req.strategy == "keep_en" else (req.zh.strip() or req.en.strip()),
        strategy=req.strategy,
        domain=req.domain,
        source=req.source,
        note=req.note or "",
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row.to_dict()


@app.put("/api/glossary/{term_id}")
def update_glossary_term(
    term_id: str,
    req: GlossaryUpdateReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    row = (
        db.query(GlossaryTermModel)
        .filter(GlossaryTermModel.id == term_id, GlossaryTermModel.user_id == current_user.id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="术语不存在")
    row.strategy = req.strategy
    row.zh = row.en if req.strategy == "keep_en" else (req.zh.strip() or row.en)
    db.commit()
    db.refresh(row)
    return row.to_dict()


@app.delete("/api/glossary/{term_id}")
def delete_glossary_term(
    term_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, bool]:
    row = (
        db.query(GlossaryTermModel)
        .filter(GlossaryTermModel.id == term_id, GlossaryTermModel.user_id == current_user.id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="术语不存在")
    db.delete(row)
    db.commit()
    return {"deleted": True}


# 支持中英文表头别名的智能列映射，用户自己的 Excel/CSV 不用严格改列名也能直接导入
_EN_COLS = {"en", "english", "term", "source", "英文", "英文术语", "原文", "术语"}
_ZH_COLS = {"zh", "chinese", "translation", "target", "中文", "中文译法", "译文", "译法"}
_STRATEGY_COLS = {"strategy", "策略", "翻译策略"}
_DOMAIN_COLS = {"domain", "category", "领域", "分类", "所属领域"}
_NOTE_COLS = {"note", "remark", "备注", "说明"}


def _pick_col(row_dict: Dict[str, Any], aliases: set[str]) -> str:
    for k, v in row_dict.items():
        if str(k).strip().lower() in aliases and v is not None:
            return str(v).strip()
    return ""


def _normalize_strategy(raw_strategy: str, zh_val: str) -> str:
    s = raw_strategy.strip().lower()
    if s in ("keep_en", "保留英文", "不翻译", "不翻译白名单", "保留原文") or not zh_val:
        return "keep_en"
    if s in ("first_en", "首次附英文", "首次保留英文"):
        return "first_en"
    return "force"


def _parse_uploaded_glossary(filename: str, content: bytes) -> List[Dict[str, str]]:
    """
    解析上传的 .csv / .xlsx / .json 词库文件，统一转成字典列表。
    教学说明：
    Windows / macOS Excel 导出的中文 CSV 常见两种编码：UTF-8 with BOM (utf-8-sig) 或 GB18030，
    按顺序尝试解码可以避免中文乱码。
    """
    ext = Path(filename).suffix.lower()

    if ext == ".json":
        data = json.loads(content.decode("utf-8-sig"))
        if not isinstance(data, list):
            raise HTTPException(status_code=400, detail="JSON 词库必须是数组格式")
        return [item for item in data if isinstance(item, dict)]

    if ext == ".csv":
        text: Optional[str] = None
        for enc in ("utf-8-sig", "gb18030", "utf-8"):
            try:
                text = content.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            raise HTTPException(status_code=400, detail="无法识别 CSV 文件编码，请保存为 UTF-8 格式")

        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            raise HTTPException(status_code=400, detail="CSV 文件缺少表头行")
        return [dict(row) for row in reader]

    if ext in (".xlsx", ".xlsm"):
        import openpyxl

        wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.active
        rows_iter = ws.iter_rows(values_only=True)
        headers = next(rows_iter, None)
        if not headers:
            raise HTTPException(status_code=400, detail="Excel 表格为空")
        header_names = [str(h).strip() if h is not None else "" for h in headers]
        parsed: List[Dict[str, str]] = []
        for values in rows_iter:
            row_dict = {
                header_names[i]: ("" if values[i] is None else str(values[i]).strip())
                for i in range(min(len(header_names), len(values)))
                if header_names[i]
            }
            if any(row_dict.values()):
                parsed.append(row_dict)
        wb.close()
        return parsed

    raise HTTPException(status_code=400, detail="仅支持导入 .csv、.xlsx 或 .json 格式的词库文件")


@app.post("/api/glossary/import")
async def import_glossary_batch(
    file: UploadFile = File(...),
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    批量导入词库（支持 CSV / Excel .xlsx / JSON）：
    - 已存在的英文术语（忽略大小写）自动更新译法与策略，避免重复；
    - 新术语批量插入当前用户词库并返回最新统计。
    """
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="上传的文件为空")

    raw_rows = _parse_uploaded_glossary(file.filename or "glossary.csv", content)

    # 先把当前用户现有词库做成 {en.lower(): row} 字典，O(1) 查重更新
    existing_map = {
        r.en.lower(): r
        for r in db.query(GlossaryTermModel)
        .filter(GlossaryTermModel.user_id == current_user.id)
        .all()
    }

    inserted = 0
    updated = 0
    skipped = 0

    for item in raw_rows:
        en = _pick_col(item, _EN_COLS)
        if not en:
            skipped += 1
            continue

        zh = _pick_col(item, _ZH_COLS)
        strategy = _normalize_strategy(_pick_col(item, _STRATEGY_COLS), zh)
        domain = _pick_col(item, _DOMAIN_COLS) or "通用 CS"
        note = _pick_col(item, _NOTE_COLS)
        final_zh = en if strategy == "keep_en" else (zh or en)

        key = en.lower()
        if key in existing_map:
            row = existing_map[key]
            row.zh = final_zh
            row.strategy = strategy
            row.domain = domain
            if note:
                row.note = note
            updated += 1
        else:
            new_row = GlossaryTermModel(
                id=f"imp-{uuid.uuid4().hex[:8]}",
                user_id=current_user.id,
                en=en,
                zh=final_zh,
                strategy=strategy,
                domain=domain,
                source="global",
                note=note or "批量导入",
            )
            db.add(new_row)
            existing_map[key] = new_row
            inserted += 1

    db.commit()
    return {
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "total": len(existing_map),
    }


# ==================== 3. 系统设置与连通性测试 ====================

@app.get("/api/settings")
def get_settings_api(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> Dict[str, Any]:
    return load_settings(db, user_id=current_user.id)


@app.put("/api/settings")
def update_settings_api(
    payload: Dict[str, Any],
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    saved = save_settings(db, payload, user_id=current_user.id)
    # 保存设置（例如用户刚调短缓存保留天数）后立刻按新策略清理当前用户过期缓存
    cleanup_expired_cache(db, user_id=current_user.id)
    return saved


@app.post("/api/settings/test-deepseek")
def test_deepseek_api(
    req: DeepSeekTestReq,
    current_user: UserModel = Depends(get_current_user),
) -> Dict[str, Any]:
    ok, message, latency_ms = test_deepseek_connection(
        api_key=req.deepseekApiKey,
        base_url=req.deepseekBaseUrl,
        model=req.deepseekModel,
        provider_name=req.providerName or "大模型 API",
    )
    return {"ok": ok, "message": message, "latencyMs": latency_ms}


@app.post("/api/settings/test-mysql")
def test_mysql_api(
    req: MysqlTestReq,
    current_user: UserModel = Depends(get_current_user),
) -> Dict[str, Any]:
    try:
        test_mysql_connection(
            host=req.mysqlHost,
            port=req.mysqlPort,
            database=req.mysqlDatabase,
            user=req.mysqlUser,
            password=req.mysqlPassword,
        )
        return {"ok": True, "message": f"MySQL 连接成功（{req.mysqlHost}:{req.mysqlPort}/{req.mysqlDatabase}）"}
    except Exception as exc:
        return {"ok": False, "message": f"MySQL 连接失败：{exc}"}


# ==================== 4. PDF 翻译任务队列与输出读取 ====================

def _serialize_task_with_disk_check(task: TranslationTaskModel) -> Dict[str, Any]:
    """
    序列化任务时实时检查磁盘上的译文 PDF 是否还存在。
    如果用户手动删掉了 outputs 里的 PDF，及时把对应路径置空，避免前端继续加载 404 或点击导出没反应。
    """
    data = task.to_dict()
    if data.get("outputDualPath") and not Path(data["outputDualPath"]).exists():
        data["outputDualPath"] = None
    if data.get("outputMonoPath") and not Path(data["outputMonoPath"]).exists():
        data["outputMonoPath"] = None
    return data


@app.get("/api/tasks")
def list_tasks(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> List[Dict[str, Any]]:
    # 仅返回当前登录用户的文献任务，按创建时间倒序排列
    rows = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.user_id == current_user.id)
        .order_by(TranslationTaskModel.created_at.desc(), TranslationTaskModel.id.desc())
        .all()
    )
    return [_serialize_task_with_disk_check(r) for r in rows]


@app.post("/api/tasks/translate")
def start_translation_task(
    req: TranslateStartReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """本机桌面模式接口：按本地磁盘路径发起 PDF 翻译任务（云端/移动端请使用 /api/tasks/upload）。"""
    if not LOCAL_SINGLE_USER:
        raise HTTPException(
            status_code=400,
            detail="云端模式请通过文件上传接口 (/api/tasks/upload) 提交 PDF",
        )
    pdf_path = Path(req.filePath)
    if not pdf_path.exists():
        raise HTTPException(status_code=400, detail="选中的本地 PDF 文件不存在")

    # 获取当前用户启用的引擎名称，确保切换千问/豆包等新模型重传同篇论文时不会误复用旧模型的译文
    _settings_now = load_settings(db, user_id=current_user.id)
    _pid_now, _pname_now, _akey_now, _burl_now, _mod_now = resolve_active_llm_config(_settings_now)
    current_model_display = f"{_pname_now} · {_mod_now}"

    # 检查当前用户是否已有同一 PDF 且使用【相同模型】的已完成翻译，直接 0 花费复用
    if not req.forceRetranslate:
        resolved_input = str(pdf_path.resolve())
        existing_tasks = (
            db.query(TranslationTaskModel)
            .filter(
                TranslationTaskModel.user_id == current_user.id,
                TranslationTaskModel.status == "completed",
            )
            .order_by(TranslationTaskModel.created_at.desc(), TranslationTaskModel.id.desc())
            .all()
        )
        for old in existing_tasks:
            same_path = old.input_path and str(Path(old.input_path).resolve()) == resolved_input
            same_name = (old.file_name or "").strip().lower() == req.fileName.strip().lower()
            same_model = (old.translate_model or "") == current_model_display
            has_local_output = bool(
                (old.output_mono_path and Path(old.output_mono_path).exists())
                or (old.output_dual_path and Path(old.output_dual_path).exists())
            )
            if (same_path or same_name) and same_model and has_local_output:
                if req.folderId and not old.folder_id:
                    old.folder_id = req.folderId
                    db.commit()
                    db.refresh(old)
                payload = _serialize_task_with_disk_check(old)
                payload["fromCache"] = True
                return payload

    task = TranslationTaskModel(
        id=f"task-{uuid.uuid4().hex[:8]}",
        user_id=current_user.id,
        file_name=req.fileName,
        input_path=req.filePath,
        domain=req.domain,
        folder_id=req.folderId or None,
        status="queued",
        progress=0,
        stage=f"已加入队列（引擎：{current_model_display}），准备开始...",
        translate_model=current_model_display,
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    enqueue_translation(task.id, current_user.id)
    db.refresh(task)
    return _serialize_task_with_disk_check(task)


@app.post("/api/tasks/upload")
async def upload_and_translate_pdf(
    request: Request,
    file: UploadFile = File(...),
    domain: str = Form("NLP & LLM"),
    folderId: Optional[str] = Form(None),
    forceRetranslate: bool = Form(False),
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    全平台/云端 PDF 上传与翻译接口（供阿里云部署下的 Mac / iPhone / iPad / 安卓平板统一调用）：
    1. IP + 用户限流，防止公网恶意刷上传；
    2. 校验文件大小上限（默认 25 MB）与 `%PDF-` 文件头魔数，拒绝伪造文件；
    3. 存入 `uploads/{user_id}/` 隔离目录并投递至受控并发翻译队列，防止 2C2G 服务器 OOM。
    """
    check_rate_limit(f"upload:{current_user.id}:{get_client_ip(request)}", max_calls=20, window_seconds=3600)

    raw_name = Path(file.filename or "paper.pdf").name
    if not raw_name.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="仅支持上传 .pdf 格式的文献文件")

    content = await file.read()
    max_bytes = MAX_UPLOAD_MB * 1024 * 1024
    if not content:
        raise HTTPException(status_code=400, detail="上传的 PDF 文件为空")
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"单篇 PDF 不能超过 {MAX_UPLOAD_MB} MB（当前 {len(content) / (1024 * 1024):.1f} MB）",
        )
    if not content[:5] == b"%PDF-":
        raise HTTPException(status_code=400, detail="文件内容不是合法的 PDF 文档")

    # 按文件 SHA-256 + 当前启用模型去重：同一用户用【同一模型】重复上传时 0 花费秒开；切换新模型后自动用新模型重新翻译！
    _settings_up = load_settings(db, user_id=current_user.id)
    _pid_up, _pname_up, _akey_up, _burl_up, _mod_up = resolve_active_llm_config(_settings_up)
    current_upload_model = f"{_pname_up} · {_mod_up}"

    file_hash = hashlib.sha256(content).hexdigest()[:16]
    upload_dir = get_user_upload_root(current_user.id)
    safe_stem = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", Path(raw_name).stem).strip(" .")[:80] or "paper"
    saved_pdf_path = upload_dir / f"{safe_stem}_{file_hash}.pdf"

    if not forceRetranslate:
        existing_tasks = (
            db.query(TranslationTaskModel)
            .filter(
                TranslationTaskModel.user_id == current_user.id,
                TranslationTaskModel.status == "completed",
            )
            .order_by(TranslationTaskModel.created_at.desc(), TranslationTaskModel.id.desc())
            .all()
        )
        for old in existing_tasks:
            same_hash = old.input_path and file_hash in Path(old.input_path).name
            same_model = (old.translate_model or "") == current_upload_model
            has_local_output = bool(
                (old.output_mono_path and Path(old.output_mono_path).exists())
                or (old.output_dual_path and Path(old.output_dual_path).exists())
            )
            if same_hash and same_model and has_local_output:
                if folderId and not old.folder_id:
                    old.folder_id = folderId
                    db.commit()
                    db.refresh(old)
                payload = _serialize_task_with_disk_check(old)
                payload["fromCache"] = True
                return payload

    saved_pdf_path.write_bytes(content)

    task = TranslationTaskModel(
        id=f"task-{uuid.uuid4().hex[:8]}",
        user_id=current_user.id,
        file_name=raw_name,
        input_path=str(saved_pdf_path),
        domain=domain or "NLP & LLM",
        folder_id=(folderId or "").strip() or None,
        status="queued",
        progress=0,
        stage=f"已上传至云端（引擎：{current_upload_model}），加入翻译队列...",
        translate_model=current_upload_model,
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    enqueue_translation(task.id, current_user.id)
    db.refresh(task)
    return _serialize_task_with_disk_check(task)


@app.get("/api/tasks/{task_id}")
def get_task_detail(
    task_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return _serialize_task_with_disk_check(task)


@app.post("/api/tasks/{task_id}/analyze")
def trigger_task_analysis(
    task_id: str,
    background_tasks: BackgroundTasks,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """手动触发或重新生成某篇论文的结构化解析与 CCF 2026 等级评定。"""
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    if not Path(task.input_path).exists():
        raise HTTPException(status_code=400, detail="原始论文 PDF 文件已不存在，无法解析")

    task.analysis_status = "generating"
    db.commit()
    db.refresh(task)
    background_tasks.add_task(run_analysis_for_task, task_id)
    return _serialize_task_with_disk_check(task)


@app.patch("/api/tasks/{task_id}")
def update_task_metadata(
    task_id: str,
    req: TaskMetaUpdateReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    更新某篇 PDF 文献的管理元数据：
    - 重命名显示标题（不影响磁盘原文件与译文路径）
    - 移动到指定文件夹（传空字符串 "" 可移回「未归类」）
    - 星标收藏、防清理永久保留、自定义标签列表、个人阅读笔记
    """
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    if req.title is not None:
        new_title = req.title.strip()
        if not new_title:
            raise HTTPException(status_code=400, detail="名称不能为空")
        task.file_name = new_title

    if req.folderId is not None:
        fid = req.folderId.strip() or None
        if fid:
            owns_folder = (
                db.query(PaperFolderModel)
                .filter(PaperFolderModel.id == fid, PaperFolderModel.user_id == current_user.id)
                .first()
            )
            if not owns_folder:
                raise HTTPException(status_code=404, detail="目标文件夹不存在")
        task.folder_id = fid

    if req.isStarred is not None:
        task.is_starred = 1 if req.isStarred else 0

    if req.keepForever is not None:
        task.keep_forever = 1 if req.keepForever else 0

    if req.tags is not None:
        cleaned_tags = [t.strip() for t in req.tags if t and t.strip()]
        task.tags_json = json.dumps(list(dict.fromkeys(cleaned_tags)), ensure_ascii=False)

    if req.userNote is not None:
        task.user_note = req.userNote

    db.commit()
    db.refresh(task)
    return _serialize_task_with_disk_check(task)


# ==================== 4.5 文献管理文件夹 CRUD ====================

@app.get("/api/folders")
def list_folders(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> List[Dict[str, Any]]:
    rows = (
        db.query(PaperFolderModel)
        .filter(PaperFolderModel.user_id == current_user.id)
        .order_by(PaperFolderModel.created_at.asc())
        .all()
    )
    return [r.to_dict() for r in rows]


@app.post("/api/folders")
def create_folder(
    req: FolderReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    name = (req.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")
    folder = PaperFolderModel(
        id=f"fld-{uuid.uuid4().hex[:8]}",
        user_id=current_user.id,
        name=name,
        color=req.color or "blue",
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return folder.to_dict()


@app.patch("/api/folders/{folder_id}")
def update_folder(
    folder_id: str,
    req: FolderReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    folder = (
        db.query(PaperFolderModel)
        .filter(PaperFolderModel.id == folder_id, PaperFolderModel.user_id == current_user.id)
        .first()
    )
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")
    name = (req.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")
    folder.name = name
    if req.color:
        folder.color = req.color
    db.commit()
    db.refresh(folder)
    return folder.to_dict()


@app.delete("/api/folders/{folder_id}")
def delete_folder(
    folder_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, bool]:
    """删除文件夹：仅移除文件夹本身，里面的文献自动回到「未归类」，绝不删除文献数据。"""
    folder = (
        db.query(PaperFolderModel)
        .filter(PaperFolderModel.id == folder_id, PaperFolderModel.user_id == current_user.id)
        .first()
    )
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")
    db.query(TranslationTaskModel).filter(
        TranslationTaskModel.folder_id == folder_id,
        TranslationTaskModel.user_id == current_user.id,
    ).update({TranslationTaskModel.folder_id: None})
    db.delete(folder)
    db.commit()
    return {"deleted": True}


@app.delete("/api/tasks/{task_id}")
def delete_task(
    task_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, bool]:
    """删除一条历史翻译记录（保留磁盘上的原始论文文件）。"""
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    db.delete(task)
    db.commit()
    return {"deleted": True}


@app.api_route("/api/tasks/{task_id}/pdf/{kind}", methods=["GET", "HEAD"])
def get_translated_pdf(
    task_id: str,
    kind: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    """
    内联流式返回当前用户的 PDF 文件供前端 <iframe> 实时预览或移动端缓存下载：
    - 严格校验 `task.user_id == current_user.id`，防止跨账号越权下载他人文献。
    """
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    if kind == "original":
        target_path = task.input_path
    elif kind == "dual":
        target_path = task.output_dual_path
    else:
        target_path = task.output_mono_path

    if not target_path or not Path(target_path).exists():
        raise HTTPException(status_code=404, detail="对应的 PDF 文件尚未生成或已被移动")

    return FileResponse(
        path=target_path,
        media_type="application/pdf",
        headers={
            "Content-Disposition": "inline",
            "Cache-Control": "private, max-age=3600",
        },
    )


@app.api_route("/api/tasks/{task_id}/analysis/md", methods=["GET", "HEAD"])
def get_analysis_markdown_file(
    task_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    """下载当前用户某篇论文的 Markdown 精读解析文件。"""
    task = (
        db.query(TranslationTaskModel)
        .filter(TranslationTaskModel.id == task_id, TranslationTaskModel.user_id == current_user.id)
        .first()
    )
    if not task or not task.analysis_json:
        raise HTTPException(status_code=404, detail="尚未生成论文解析文档")
    adata = json.loads(task.analysis_json)
    md_path = adata.get("markdownPath")
    if not md_path or not Path(md_path).exists():
        raise HTTPException(status_code=404, detail="解析 Markdown 文件不存在")
    return FileResponse(
        path=md_path,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": "inline"},
    )


# ==================== 5. 粘贴文本实时流式翻译（SSE + 本地词库注入） ====================

def _is_code_or_cli_doc(text: str) -> bool:
    """
    精准判断粘贴文本是否真的属于「编程代码 / CLI 命令行 --help 文档」，
    彻底避免把普通英文文章（含冒号、双空格、项目符号或 PDF 复制导致的单字断行）误判成代码！
    """
    import re

    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [ln for ln in normalized.split("\n") if ln.strip()]
    if not lines:
        return False

    # 1. 明确的 Markdown 代码块
    if re.search(r"(?m)^```", normalized):
        return True

    # 2. 明确的 CLI Usage / Options / Commands 帮助文档头
    if re.search(
        r"(?im)^\s*(?:usage|synopsis|options|commands|subcommands|flags|arguments)\s*:",
        normalized,
    ):
        return True

    # 3. 统计强代码 / 命令行特征行数（必须至少命中 2 行强特征才认定为编程/命令文档）
    cli_opt_lines = len(
        re.findall(r"(?m)^\s*(?:--[a-zA-Z0-9][\w-]*|-[a-zA-Z])(?:\s|,|=|$)", normalized)
    )
    if cli_opt_lines >= 2:
        return True

    # 表格对齐式命令说明行（如 "  checkout    Switch branches"：行首缩进 + 单个命令词 + >=2 空格 + 说明）
    cli_table_lines = len(
        re.findall(r"(?m)^[ \t]{2,}[a-zA-Z0-9_\-\.]{2,28}[ \t]{2,}\S+", normalized)
    )
    if cli_table_lines >= 2:
        return True

    # Shell 提示符或典型编程语言语句行
    code_syntax_lines = len(
        re.findall(
            r"(?m)^\s*(?:\$\s+\S|>>>\s+\S|(?:def|class|function|async\s+function|import|from\s+\S+\s+import|const|let|var|export|interface|type|public|private|fn|func|package|return)\s+\S|.*[{};]\s*$|.*=>\s*)",
            normalized,
        )
    )
    if code_syntax_lines >= 2:
        return True

    return False


def _clean_pdf_pasted_text(text: str, preserve_code_layout: bool = False) -> str:
    """
    清理从双栏 PDF / 网页复制英文文章时常见的「行尾连字符断词」和「逐词/逐行硬换行」：
    - 仅当文本通过 `_is_code_or_cli_doc` 真正识别为编程代码或 CLI 帮助文档时，才原样保留换行与缩进；
    - 对于普通英文文章（哪怕复制出来变成了「一个单词一行」），一律智能拼接成自然流畅的段落！
    """
    import re

    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if preserve_code_layout and _is_code_or_cli_doc(normalized):
        return normalized.strip("\n")

    # 如果复制的普通英文文章出现了「一个单词一行 + 空行隔开」（常见于 PDF/网页复制异常），先检测并把单字行合并！
    raw_lines = [ln.strip() for ln in normalized.split("\n")]
    non_empty = [ln for ln in raw_lines if ln]
    if len(non_empty) >= 6:
        short_word_lines = sum(
            1 for ln in non_empty if len(ln.split()) <= 2 and len(ln) <= 24 and not ln.endswith(":")
        )
        # 超过 65% 的非空行都是 1~2 个单词的碎行 -> 说明复制源把每个词都拆成独立行了，合并成自然句子
        if short_word_lines / len(non_empty) >= 0.65:
            merged_words: List[str] = []
            for ln in non_empty:
                if merged_words and merged_words[-1].endswith("-"):
                    merged_words[-1] = merged_words[-1][:-1] + ln
                else:
                    merged_words.append(ln)
            joined = " ".join(merged_words)
            joined = re.sub(r"\s+([,.;:!?])", r"\1", joined)
            return re.sub(r"\s{2,}", " ", joined).strip()

    paragraphs = re.split(r"\n\s*\n", normalized)
    cleaned_paragraphs: List[str] = []
    for para in paragraphs:
        p = re.sub(r"-\n\s*", "", para)
        p = re.sub(r"\n+", " ", p)
        p = re.sub(r"\s{2,}", " ", p).strip()
        if p:
            cleaned_paragraphs.append(p)
    return "\n\n".join(cleaned_paragraphs)


# 常见编程与 CLI 工具根命令集合（用于自动识别文档中裸写的命令行词，避免被误翻成中文）
_KNOWN_CLI_COMMANDS = {
    "git", "docker", "kubectl", "helm", "npm", "npx", "pnpm", "yarn", "node", "vite",
    "python", "python3", "pip", "conda", "uv", "pytest", "uvicorn", "fastapi",
    "curl", "wget", "ssh", "scp", "rsync", "grep", "awk", "sed", "find", "chmod",
    "chown", "sudo", "brew", "apt", "yum", "make", "cmake", "cargo", "rustc", "go",
    "ffmpeg", "tar", "unzip", "ditto", "lsof", "ps", "kill", "pkill", "export", "env",
    "ls", "cd", "mkdir", "rm", "cp", "mv", "cat", "tail", "head", "echo", "xargs",
}


def _extract_protected_code_tokens(text: str) -> List[str]:
    """
    从英文编程帮助文档中自动提取应该「原样保留不翻译」的命令与代码标识：
    1. 反引号内联代码：`git checkout -b ...`
    2. CLI 参数开关：--force, --output-dir, -rf, -p
    3. 路径与环境变量：/usr/local/bin, ~/.zshrc, $HOME, DEEPSEEK_API_KEY
    4. 代码标识符：snake_case, camelCase, obj.method(), std::vector
    5. 已知 CLI 命令名（如 git, docker, kubectl, pip, npm 等）
    """
    import re

    found: List[str] = []
    seen: set[str] = set()

    def _add(tok: str) -> None:
        t = tok.strip()
        if t and t.lower() not in seen and len(t) <= 60:
            seen.add(t.lower())
            found.append(t)

    # 1. 反引号包裹的内联代码
    for m in re.finditer(r"`([^`\n]{1,60})`", text):
        _add(m.group(1))

    # 2. 长短命令行参数开关（如 --skip-subset-fonts, -rf）与尖括号占位符（如 <branch>, <file>）
    for m in re.finditer(r"(?<!\w)(--[a-zA-Z0-9][a-zA-Z0-9\-_=]*|-[a-zA-Z]{1,4})(?!\w)", text):
        _add(m.group(1))
    for m in re.finditer(r"(<[a-zA-Z0-9_\-\.]+>)", text):
        _add(m.group(1))

    # 3. 环境变量（全大写下划线，如 API_KEY、NODE_ENV）与 $VAR
    for m in re.finditer(r"(?<!\w)(\$[A-Z_][A-Z0-9_]{1,}|[A-Z]{2,}_[A-Z0-9_]{2,})(?!\w)", text):
        _add(m.group(1))

    # 4. 代码标识符（snake_case、camelCase、带括号调用 func()、点调用 os.path）
    for m in re.finditer(
        r"(?<!\w)([a-z]+_[a-z0-9_]+|[a-z]+[A-Z][a-zA-Z0-9]*|[a-zA-Z_]\w*\.[a-zA-Z_]\w*(?:\(\))?|[a-zA-Z_]\w*\(\))(?!\w)",
        text,
    ):
        _add(m.group(1))

    # 5. 已知 CLI 根命令
    for m in re.finditer(r"(?<!\w)([a-zA-Z0-9]+)(?!\w)", text):
        word = m.group(1)
        if word.lower() in _KNOWN_CLI_COMMANDS:
            _add(word)

    return found[:35]


def _detect_direction(text: str, requested: str) -> str:
    if requested in ("en2zh", "zh2en"):
        return requested
    import re

    zh_chars = len(re.findall(r"[\u4e00-\u9fff]", text))
    # 中文字符占比超过 20% 视为中译英，否则默认英译中
    return "zh2en" if (zh_chars / max(1, len(text))) > 0.2 else "en2zh"


@app.post("/api/translate/text/stream")
def stream_text_translation(
    req: TextTranslateReq,
    request: Request,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """
    面向「文本快译」页面的实时流式翻译接口（Server-Sent Events）：
    1. 自动匹配当前用户本地/云端术语库并注入大模型 Prompt；
    2. 开启 `stream=True` 逐字吐出译文，前端几乎零等待；
    3. 结束时通过 `stream_options={"include_usage": True}` 返回真实 Token 消耗与花费。
    """
    from openai import OpenAI
    from glossary_engine import build_glossary_prompt_block, match_terms_in_text
    from paper_analyzer import calc_deepseek_cost_rmb

    check_rate_limit(f"text:{current_user.id}:{get_client_ip(request)}", max_calls=60, window_seconds=600)

    # 保留首行缩进空格，仅去掉首尾空行，确保复制来的帮助文档行首位置不漂移
    raw_text = (req.text or "").replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    if not raw_text.strip():
        raise HTTPException(status_code=400, detail="待翻译文本不能为空")

    user_id = current_user.id
    settings = load_settings(db, user_id=user_id)
    _provider_id, provider_name, api_key, base_url, model = resolve_active_llm_config(settings)

    if not api_key:
        raise HTTPException(
            status_code=400, detail=f"请先在「引擎设置」中填入 {provider_name} 的 API Key"
        )

    effective_text = (
        _clean_pdf_pasted_text(raw_text, preserve_code_layout=req.preserveCodeAndCommands)
        if req.cleanPdfLineBreaks
        else raw_text
    )
    direction = _detect_direction(effective_text, req.direction)

    # 加载当前用户的词库并按当前文本精准匹配命中术语
    all_terms = [
        r.to_dict()
        for r in db.query(GlossaryTermModel).filter(GlossaryTermModel.user_id == user_id).all()
    ]
    domain_terms = [
        t for t in all_terms if t.get("domain") in (req.domain, "通用 CS", "编程与开发")
    ]
    matched_terms = match_terms_in_text(effective_text, domain_terms or all_terms)
    glossary_block = build_glossary_prompt_block(matched_terms, max_items=30)

    # 智能区分「真实编程/命令行帮助文档」与「普通英文文章」：
    # 只有真正检测到代码或 CLI 文档特征时，才启用严格逐行对齐约束；普通英文文章一律按流畅自然段落翻译！
    is_real_code_doc = bool(req.preserveCodeAndCommands and _is_code_or_cli_doc(raw_text))
    protected_tokens = (
        _extract_protected_code_tokens(effective_text) if is_real_code_doc else []
    )
    source_line_count = len(effective_text.split("\n"))
    code_guard_block = ""
    if is_real_code_doc:
        token_list = "、".join(f"`{t}`" for t in protected_tokens) if protected_tokens else "（自动按编程语法识别）"
        code_guard_block = (
            "\n【编程帮助文档保护与逐行原格式对齐规则（必须严格遵守）】\n"
            f"- 严格逐行对应：原文共 {source_line_count} 行，你的译文必须严格保持完全一致的行数、空行位置、行首缩进空格数以及列对齐间距！\n"
            "- 严禁合并原本分行的条目，严禁删减或凭空增加空行，严禁擅自添加或删除 Markdown 符号（如 `-`、`*`、```）。\n"
            "- 对于 `  command    English description` 或 `  -f, --force    Throw away...` 这类帮助文档行："
            "必须原样保留行首空格、左侧命令/参数名以及中间的对齐空格，仅将右侧的英文解释翻译为中文。\n"
            "- 所有命令行名称与子命令（如 git checkout、docker compose、kubectl apply、build、serve 等）、"
            "参数开关（--flag / -x）、尖括号占位符（<branch>）、函数/类/变量/配置项键名、环境变量、文件路径与代码块内容必须 100% 保留英文原样，严禁翻译！\n"
            "- 如果某一行完全是命令、代码或分隔线，请原样照抄该行，确保译文第 N 行与原文第 N 行一一对应。\n"
            f"- 本次自动检测到需原样保留的命令/代码标识：{token_list}\n"
        )
    elif req.preserveCodeAndCommands:
        code_guard_block = (
            "\n【自然文章翻译与零星代码保护规则】\n"
            "- 当前文本为普通英文文章/学术段落，请翻译为通顺、连贯、自然的简体中文完整段落，切勿逐词或机械换行！\n"
            "- 若文中偶有反引号代码、函数名、命令行参数或专有技术标识，请保留其英文原样。\n"
        )
    elif not req.cleanPdfLineBreaks:
        code_guard_block = (
            "\n【排版保留规则】\n"
            f"- 请保持与原文一致的段落结构与空行。\n"
        )

    if direction == "en2zh":
        system_prompt = (
            "你是一位精通计算机科学与软件工程的资深技术文档翻译专家。"
            "请将用户输入的技术/学术英文准确、自然、专业地翻译为简体中文。\n"
            "要求：1. 保留公式、引用编号与原排版结构；"
            "2. 严格遵守下方给出的术语约束与代码保护规则；"
            "3. 只输出最终译文，不要附加任何解释或引号。\n"
            f"{code_guard_block}"
            f"{glossary_block}"
        )
    else:
        system_prompt = (
            "You are a senior software engineer and computer science academic editor. "
            "Translate the user's Chinese text into clear, idiomatic, technical English. "
            "Preserve all commands, flags, code identifiers, and math expressions verbatim. "
            "Output ONLY the English translation.\n"
            f"{code_guard_block}"
            f"{glossary_block}"
        )

    # 计算当前用户 + 当前启用模型隔离的缓存指纹：切换千问/豆包等模型后绝不误读旧模型的历史缓存！
    model_display = f"{provider_name} · {model}"
    cache_key = hashlib.sha256(
        f"v3|{user_id}|{model_display}|{direction}|{req.domain or '通用 CS'}|{int(is_real_code_doc)}|{effective_text}".encode("utf-8")
    ).hexdigest()

    if not req.forceRefresh:
        cached = (
            db.query(TextTranslationCacheModel)
            .filter(
                TextTranslationCacheModel.user_id == user_id,
                TextTranslationCacheModel.cache_key == cache_key,
            )
            .first()
        )
        if cached:
            cached.hit_count = int(cached.hit_count or 1) + 1
            cached.last_used_at = datetime.utcnow()
            db.commit()
            cached_dict = cached.to_dict()

            def cache_event_generator():
                meta_payload = {
                    "type": "meta",
                    "direction": cached_dict["direction"],
                    "cleanedText": effective_text,
                    "matchedTerms": cached_dict["matchedTerms"],
                    "protectedTokens": cached_dict["protectedTokens"],
                    "fromCache": True,
                    "cacheHitCount": cached_dict["hitCount"],
                    "model": cached_dict.get("model") or model_display,
                }
                yield f"data: {json.dumps(meta_payload, ensure_ascii=False)}\n\n"
                yield f"data: {json.dumps({'type': 'delta', 'content': cached_dict['translatedText']}, ensure_ascii=False)}\n\n"
                done_payload = {
                    "type": "done",
                    "fromCache": True,
                    "usage": {
                        "inputTokens": 0,
                        "outputTokens": 0,
                        "costRmb": 0.0,
                        "model": cached_dict.get("model") or model_display,
                    },
                }
                yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"

            return StreamingResponse(
                cache_event_generator(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
            )

    def event_generator():
        # 先发一条 meta 事件，让前端立刻点亮本次命中的本地词库标签 + 自动保护的命令/代码标识 + 实际调用模型
        meta_payload = {
            "type": "meta",
            "direction": direction,
            "cleanedText": effective_text,
            "matchedTerms": matched_terms,
            "protectedTokens": protected_tokens,
            "fromCache": False,
            "model": model_display,
        }
        yield f"data: {json.dumps(meta_payload, ensure_ascii=False)}\n\n"

        try:
            client = OpenAI(api_key=api_key, base_url=base_url, timeout=60.0)
            stream = client.chat.completions.create(
                model=model,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": effective_text},
                ],
                temperature=0.2,
                stream=True,
                stream_options={"include_usage": True},
            )

            in_tokens = 0
            out_tokens = 0
            cache_hit = 0
            translated_chunks: List[str] = []

            for chunk in stream:
                if getattr(chunk, "usage", None):
                    in_tokens = int(getattr(chunk.usage, "prompt_tokens", 0) or 0)
                    out_tokens = int(getattr(chunk.usage, "completion_tokens", 0) or 0)
                    cache_hit = int(getattr(chunk.usage, "prompt_cache_hit_tokens", 0) or 0)

                choices = getattr(chunk, "choices", None) or []
                if choices:
                    delta = getattr(choices[0], "delta", None)
                    piece = getattr(delta, "content", None) if delta else None
                    if piece:
                        translated_chunks.append(piece)
                        yield f"data: {json.dumps({'type': 'delta', 'content': piece}, ensure_ascii=False)}\n\n"

            cost_rmb = calc_deepseek_cost_rmb(model, in_tokens, out_tokens, cache_hit)
            full_translated = "".join(translated_chunks)

            # 流式翻译完成后：1) 写入费用账单表；2) 写入本地缓存表供以后 0 花费直接复用
            try:
                now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
                preview = " ".join(effective_text.split())[:120]
                with SessionLocal() as log_db:
                    if in_tokens > 0 or out_tokens > 0:
                        log_db.add(
                            TextTranslationLogModel(
                                id=f"qt-{uuid.uuid4().hex[:10]}",
                                user_id=user_id,
                                source_preview=preview,
                                direction=direction,
                                domain=req.domain or "通用 CS",
                                char_count=len(effective_text),
                                input_tokens=in_tokens,
                                output_tokens=out_tokens,
                                cost_rmb=float(cost_rmb),
                                model=f"{provider_name} · {model}",
                                created_at=now_str,
                            )
                        )
                    if full_translated.strip():
                        existing_cache = (
                            log_db.query(TextTranslationCacheModel)
                            .filter(
                                TextTranslationCacheModel.user_id == user_id,
                                TextTranslationCacheModel.cache_key == cache_key,
                            )
                            .first()
                        )
                        if existing_cache:
                            existing_cache.translated_text = full_translated
                            existing_cache.model = model_display
                            existing_cache.cost_rmb = float(cost_rmb)
                            existing_cache.protected_tokens_json = json.dumps(
                                protected_tokens, ensure_ascii=False
                            )
                            existing_cache.matched_terms_json = json.dumps(
                                matched_terms, ensure_ascii=False
                            )
                            existing_cache.last_used_at = datetime.utcnow()
                            existing_cache.created_at = now_str
                        else:
                            log_db.add(
                                TextTranslationCacheModel(
                                    id=f"qtc-{uuid.uuid4().hex[:10]}",
                                    user_id=user_id,
                                    cache_key=cache_key,
                                    source_text=effective_text,
                                    translated_text=full_translated,
                                    direction=direction,
                                    domain=req.domain or "通用 CS",
                                    preserve_code=1 if req.preserveCodeAndCommands else 0,
                                    protected_tokens_json=json.dumps(
                                        protected_tokens, ensure_ascii=False
                                    ),
                                    matched_terms_json=json.dumps(
                                        matched_terms, ensure_ascii=False
                                    ),
                                    model=model_display,
                                    cost_rmb=float(cost_rmb),
                                    hit_count=1,
                                    created_at=now_str,
                                    last_used_at=datetime.utcnow(),
                                )
                            )
                    log_db.commit()
            except Exception:
                # 记账或缓存写入失败不影响正常返回译文
                pass

            done_payload = {
                "type": "done",
                "fromCache": False,
                "usage": {
                    "inputTokens": in_tokens,
                    "outputTokens": out_tokens,
                    "costRmb": cost_rmb,
                    "model": model_display,
                },
            }
            yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'message': str(exc)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    )


@app.get("/api/translate/text/history")
def list_text_translation_history(
    q: str = "",
    limit: int = 100,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    """查询当前用户的文本快译历史记录（点击可直接加载译文，不重新消耗 API）。"""
    query = (
        db.query(TextTranslationCacheModel)
        .filter(TextTranslationCacheModel.user_id == current_user.id)
        .order_by(TextTranslationCacheModel.last_used_at.desc())
    )
    rows = query.limit(max(1, min(limit, 300))).all()
    kw = q.strip().lower()
    if kw:
        rows = [
            r
            for r in rows
            if kw in (r.title or "").lower()
            or kw in (r.source_text or "").lower()
            or kw in (r.translated_text or "").lower()
            or kw in (r.domain or "").lower()
            or kw in (r.created_at or "").lower()
        ]
    return [r.to_dict() for r in rows]


@app.patch("/api/translate/text/history/{item_id}")
def rename_text_translation_history(
    item_id: str,
    req: RenameReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """重命名当前用户的某条文本快译历史记录。"""
    row = (
        db.query(TextTranslationCacheModel)
        .filter(
            TextTranslationCacheModel.id == item_id,
            TextTranslationCacheModel.user_id == current_user.id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="缓存记录不存在")
    row.title = (req.title or "").strip()
    db.commit()
    db.refresh(row)
    return row.to_dict()


@app.delete("/api/translate/text/history/{item_id}")
def delete_text_translation_history(
    item_id: str,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, bool]:
    row = (
        db.query(TextTranslationCacheModel)
        .filter(
            TextTranslationCacheModel.id == item_id,
            TextTranslationCacheModel.user_id == current_user.id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="缓存记录不存在")
    db.delete(row)
    db.commit()
    return {"deleted": True}


@app.get("/api/cache/stats")
def get_cache_stats_api(
    current_user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """查询当前用户缓存（文本快译记录 + PDF 译文文件）的条数与磁盘空间占用。"""
    return get_cache_stats(db, user_id=current_user.id)


@app.post("/api/cache/cleanup")
def cleanup_cache_api(
    req: CacheCleanupReq,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """手动触发清理当前用户的过期缓存或清空全部文本快译缓存（永久保留费用统计账单）。"""
    return cleanup_expired_cache(
        db,
        user_id=current_user.id,
        clean_pdf=req.cleanExpiredPdf,
        clear_all_text=req.clearAllText,
    )


# ==================== 9. 可选内置前端静态托管（配合服务器已有 Nginx 反代零冲突） ====================
FRONTEND_DIST_DIR = Path(os.getenv("FRONTEND_DIST_DIR", "/app/frontend-dist"))
if not LOCAL_SINGLE_USER and FRONTEND_DIST_DIR.exists() and (FRONTEND_DIST_DIR / "index.html").exists():
    from fastapi.staticfiles import StaticFiles

    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa_frontend(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API 路径不存在")
        target = (FRONTEND_DIST_DIR / full_path).resolve()
        try:
            target.relative_to(FRONTEND_DIST_DIR.resolve())
        except ValueError:
            raise HTTPException(status_code=403, detail="禁止访问")
        if full_path and target.is_file():
            return FileResponse(str(target))
        return FileResponse(str(FRONTEND_DIST_DIR / "index.html"))


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("BACKEND_PORT", "8765") or "8765")
    uvicorn.run("main:app", host=host, port=port, reload=False)
