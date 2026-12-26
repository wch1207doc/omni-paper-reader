"""
backend/auth.py — 多用户认证（JWT + bcrypt）、API Key 对称加密（Fernet）与接口限流

教学说明：
1. **双模式无缝兼容**：
   - 本机 Electron 启动时默认 `LOCAL_SINGLE_USER=1`：无需登录，所有请求自动映射到内置本地账号 `local-default`，
     你平时在 Mac 上离线单机使用体验与之前 100% 一致；
   - 部署到阿里云 Docker 时设置 `LOCAL_SINGLE_USER=0`：开启完整的多用户云端模式，所有接口必须携带有效 JWT Token，
     并按当前用户的 `user_id` 严格隔离文献、文件夹、词库、快译缓存与费用账单。
2. **BYOK API Key 加密存储**：
   - 使用 `cryptography.fernet` 对每个用户填写的 DeepSeek / 千问 / 豆包 API Key 加密后落库（带 `enc:` 前缀），
     即使数据库文件被误拷贝，没有服务器环境变量 `APP_SECRET_KEY` 也无法还原任何用户的明文 Key。
3. **防刷限流**：
   - 使用轻量级内存滑动窗口限流器保护注册、登录、上传和快译接口，防止公网爬虫或恶意脚本打爆 2C2G 服务器。
"""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Deque, Dict, Optional, Tuple

import bcrypt
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from database import DATA_DIR, LOCAL_DEFAULT_USER_ID, UserModel, UserSessionModel, get_db

# 运行模式：默认本地单机免登录（1）；上云 Docker 时通过环境变量设为 0 启用强制多用户登录
LOCAL_SINGLE_USER = os.getenv("LOCAL_SINGLE_USER", "1").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)

JWT_ALGORITHM = "HS256"
JWT_EXPIRE_DAYS = int(os.getenv("JWT_EXPIRE_DAYS", "30") or "30")
ENC_PREFIX = "enc:"

_SECRET_CACHE: Optional[str] = None
_SECRET_LOCK = threading.Lock()
_bearer_scheme = HTTPBearer(auto_error=False)


def _get_master_secret() -> str:
    """
    获取应用主密钥（同时用于 JWT 签名与 Fernet API Key 加密）：
    - 云端生产环境：从环境变量 `APP_SECRET_KEY` 读取（由 .env 配置）；
    - 本地开发环境：若未设置环境变量，自动在 DATA_DIR/.secret_key 生成并持久化一个随机 64 位密钥。
    """
    global _SECRET_CACHE
    if _SECRET_CACHE:
        return _SECRET_CACHE

    with _SECRET_LOCK:
        if _SECRET_CACHE:
            return _SECRET_CACHE

        env_secret = (os.getenv("APP_SECRET_KEY") or "").strip()
        if env_secret and len(env_secret) >= 16:
            _SECRET_CACHE = env_secret
            return _SECRET_CACHE

        secret_file = DATA_DIR / ".secret_key"
        if secret_file.exists():
            stored = secret_file.read_text(encoding="utf-8").strip()
            if stored:
                _SECRET_CACHE = stored
                return _SECRET_CACHE

        generated = secrets.token_urlsafe(48)
        secret_file.write_text(generated, encoding="utf-8")
        try:
            os.chmod(secret_file, 0o600)
        except OSError:
            pass
        _SECRET_CACHE = generated
        return _SECRET_CACHE


def _get_fernet() -> Fernet:
    """用 SHA-256 把主密钥安全派生为 32 字节 Fernet 密钥。"""
    digest = hashlib.sha256(_get_master_secret().encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(plain: str) -> str:
    """将明文 API Key 加密为 `enc:...` 密文；空字符串或已加密字符串原样返回。"""
    s = (plain or "").strip()
    if not s or s.startswith(ENC_PREFIX):
        return s
    token = _get_fernet().encrypt(s.encode("utf-8")).decode("utf-8")
    return f"{ENC_PREFIX}{token}"


def decrypt_secret(cipher: str) -> str:
    """将数据库里的 `enc:...` 密文解密还原为明文 API Key；兼容旧版未加密明文。"""
    s = (cipher or "").strip()
    if not s:
        return ""
    if not s.startswith(ENC_PREFIX):
        return s
    raw = s[len(ENC_PREFIX) :]
    try:
        return _get_fernet().decrypt(raw.encode("utf-8")).decode("utf-8")
    except (InvalidToken, Exception):
        # 如果服务器更换了主密钥导致历史密文不可解，优雅返回空串提示用户重新填写
        return ""


def hash_password(password: str) -> str:
    """使用 bcrypt 对用户密码做加盐不可逆哈希。"""
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12))
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    """校验明文密码与数据库 bcrypt 哈希是否匹配。"""
    if not password or not password_hash:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def create_access_token(user_id: str, username: str, session_id: Optional[str] = None) -> str:
    """签发有效期为 JWT_EXPIRE_DAYS 天的 JWT Token（携带设备会话 ID `sid`，支持单设备精准退出与远程下线）。"""
    now = datetime.now(timezone.utc)
    payload: Dict[str, object] = {
        "sub": user_id,
        "username": username,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(days=JWT_EXPIRE_DAYS)).timestamp()),
    }
    if session_id:
        payload["sid"] = session_id
    return jwt.encode(payload, _get_master_secret(), algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> Optional[Dict[str, str]]:
    """校验并解码 JWT Token，过期或伪造时返回 None。"""
    if not token:
        return None
    try:
        data = jwt.decode(token, _get_master_secret(), algorithms=[JWT_ALGORITHM])
        if not data.get("sub"):
            return None
        return data
    except jwt.PyJWTError:
        return None


# ==================== 轻量级滑动窗口 IP 限流器 ====================

_rate_lock = threading.Lock()
_rate_buckets: Dict[str, Deque[float]] = defaultdict(deque)


def get_client_ip(request: Request) -> str:
    """兼容 Caddy / Nginx 反向代理透传的 X-Forwarded-For，获取真实客户端 IP。"""
    xff = request.headers.get("x-forwarded-for") or request.headers.get("x-real-ip")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def check_rate_limit(bucket_key: str, max_calls: int, window_seconds: int) -> None:
    """滑动窗口限流：超出阈值立即抛出 429 Too Many Requests。"""
    now = time.monotonic()
    cutoff = now - window_seconds
    with _rate_lock:
        q = _rate_buckets[bucket_key]
        while q and q[0] < cutoff:
            q.popleft()
        if len(q) >= max_calls:
            raise HTTPException(
                status_code=429,
                detail="请求过于频繁，请稍后再试",
            )
        q.append(now)


# ==================== 多端设备会话追踪与精准在线状态 ====================

# 会话最近写库时间节流表 + 创建去重锁：防止并发 Promise.all 重复插入同一 device_id
_session_mem_lock = threading.Lock()
_session_create_lock = threading.Lock()
_session_last_mem_ts: Dict[str, float] = {}
_session_last_db_write: Dict[str, float] = {}
_SESSION_DB_WRITE_INTERVAL = 15.0  # 每 15 秒刷一次 SQLite 活跃时间


def get_session_live_ts(session_id: str, db_ts: float) -> float:
    """综合内存心跳与数据库时间戳，返回该会话最准确的最后活跃时间戳。"""
    with _session_mem_lock:
        mem_ts = _session_last_mem_ts.get(session_id, 0.0)
    return max(float(db_ts or 0.0), mem_ts)


def clear_session_mem(session_id: str) -> None:
    with _session_mem_lock:
        _session_last_mem_ts.pop(session_id, None)
        _session_last_db_write.pop(session_id, None)


def parse_device_info(
    request: Request,
    device_id: Optional[str] = None,
    device_name: Optional[str] = None,
    platform: Optional[str] = None,
    app_version: Optional[str] = None,
) -> Tuple[str, str, str, str]:
    """
    解析客户端上报的设备信息（或从请求头与 User-Agent 自动兜底推断）：
    返回 (device_id, device_name, platform, app_version)。
    """
    ua = (request.headers.get("user-agent") or "").strip()
    ua_l = ua.lower()

    raw_plat = (platform or request.headers.get("x-device-platform") or "").strip().lower()
    if raw_plat not in ("macos", "windows", "android", "ios", "web"):
        if "android" in ua_l:
            raw_plat = "android"
        elif "iphone" in ua_l or "ipad" in ua_l or "ios" in ua_l:
            raw_plat = "ios"
        elif "electron" in ua_l and "windows" in ua_l:
            raw_plat = "windows"
        elif "electron" in ua_l and ("mac os" in ua_l or "macintosh" in ua_l):
            raw_plat = "macos"
        elif "windows" in ua_l:
            raw_plat = "windows"
        elif "macintosh" in ua_l or "mac os" in ua_l:
            raw_plat = "macos"
        else:
            raw_plat = "web"

    raw_name = (device_name or request.headers.get("x-device-name") or "").strip()
    if raw_name:
        # 兼容前端 URL 编码的中文设备名
        try:
            from urllib.parse import unquote

            raw_name = unquote(raw_name).strip()
        except Exception:
            pass
    if not raw_name:
        if "android" in ua_l:
            if "pad" in ua_l or "tablet" in ua_l:
                raw_name = "Android 平板客户端"
            else:
                raw_name = "Android 移动端"
        elif "iphone" in ua_l:
            raw_name = "iPhone 端"
        elif "ipad" in ua_l:
            raw_name = "iPad 端"
        elif "electron" in ua_l and "windows" in ua_l:
            raw_name = "Windows 桌面端"
        elif "electron" in ua_l and ("mac" in ua_l):
            raw_name = "macOS 桌面端"
        elif "windows" in ua_l:
            raw_name = "Windows 浏览器"
        elif "mac" in ua_l:
            raw_name = "macOS 浏览器"
        else:
            raw_name = "Web 浏览器"

    raw_ver = (app_version or request.headers.get("x-app-version") or "").strip()[:32]

    raw_did = (device_id or request.headers.get("x-device-id") or "").strip()
    if not raw_did:
        # 旧客户端未传 deviceId 时，用 UA + 平台生成一个稳定指纹
        sig = hashlib.sha256(f"{raw_plat}:{ua}".encode("utf-8")).hexdigest()[:16]
        raw_did = f"auto-{raw_plat}-{sig}"

    return raw_did[:120], raw_name[:120], raw_plat, raw_ver


def create_or_reuse_session(
    db: Session,
    user: UserModel,
    request: Request,
    device_id: Optional[str] = None,
    device_name: Optional[str] = None,
    platform: Optional[str] = None,
    app_version: Optional[str] = None,
) -> UserSessionModel:
    """登录/注册时创建或复用该设备对应的会话记录，立即标记为在线。"""
    did, dname, plat, ver = parse_device_info(
        request, device_id=device_id, device_name=device_name, platform=platform, app_version=app_version
    )
    ip = get_client_ip(request)
    ua = (request.headers.get("user-agent") or "")[:290]
    now_ts = time.time()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    with _session_create_lock:
        # 同一用户在同台设备上重新登录时，直接清理旧会话并写入唯一最新会话；同时清理同平台遗留的 auto-* 幽灵会话
        existing = (
            db.query(UserSessionModel)
            .filter(
                UserSessionModel.user_id == user.id,
                (UserSessionModel.device_id == did)
                | (UserSessionModel.device_id.like(f"auto-{plat}-%")),
            )
            .all()
        )
        for old in existing:
            clear_session_mem(old.id)
            db.delete(old)

        sess = UserSessionModel(
            id=f"ses-{uuid.uuid4().hex[:14]}",
            user_id=user.id,
            username=user.username,
            device_id=did,
            device_name=dname,
            platform=plat,
            app_version=ver,
            ip_address=ip,
            user_agent=ua,
            is_online=1,
            last_active_ts=now_ts,
            last_active_at=now_str,
            created_at=now_str,
        )
        db.add(sess)
        db.commit()
        db.refresh(sess)

    with _session_mem_lock:
        _session_last_mem_ts[sess.id] = now_ts
        _session_last_db_write[sess.id] = now_ts
    return sess


def mark_session_offline(db: Session, session_id: str) -> bool:
    """主动退出或被远程踢下线时立刻将该设备会话置为离线（is_online=0）。"""
    if not session_id:
        return False
    clear_session_mem(session_id)
    row = db.get(UserSessionModel, session_id)
    if not row:
        return False
    row.is_online = 0
    row.last_active_ts = 0.0
    db.commit()
    return True


def _touch_session_activity(db: Session, sess: UserSessionModel, request: Request) -> None:
    now_ts = time.time()
    need_db_write = False
    with _session_mem_lock:
        _session_last_mem_ts[sess.id] = now_ts
        last_write = _session_last_db_write.get(sess.id, 0.0)
        if now_ts - last_write >= _SESSION_DB_WRITE_INTERVAL:
            _session_last_db_write[sess.id] = now_ts
            need_db_write = True

    if need_db_write:
        ip = get_client_ip(request)
        ver = (request.headers.get("x-app-version") or "").strip()[:32]
        raw_dname = (request.headers.get("x-device-name") or "").strip()
        if raw_dname:
            try:
                from urllib.parse import unquote

                decoded = unquote(raw_dname).strip()[:120]
                if decoded and decoded != "K (Android)":
                    sess.device_name = decoded
            except Exception:
                pass
        sess.last_active_ts = now_ts
        sess.last_active_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if ip:
            sess.ip_address = ip
        if ver:
            sess.app_version = ver
        try:
            db.commit()
        except Exception:
            db.rollback()


# ==================== FastAPI 当前用户认证依赖 ====================

def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
    token_query: Optional[str] = Query(default=None, alias="token"),
    db: Session = Depends(get_db),
) -> UserModel:
    """
    所有受保护业务路由的统一认证依赖：
    - 支持 `Authorization: Bearer <token>` 请求头，也支持 `?token=<token>`（方便 PDF <iframe> 预览与移动端下载）；
    - 校验 JWT 中绑定的设备会话 `sid`：如果该设备已主动退出登录或被远程下线，立刻拦截返回 401；
    - 实时刷新该设备会话的最后活跃时间，保证控制台与客户端展示的在线设备 100% 准确。
    """
    raw_token = credentials.credentials if credentials else (token_query or "").strip()

    if raw_token:
        payload = decode_access_token(raw_token)
        if not payload:
            raise HTTPException(status_code=401, detail="登录已过期或凭证无效，请重新登录")
        user = db.get(UserModel, payload["sub"])
        if not user:
            raise HTTPException(status_code=401, detail="账号不存在，请重新登录")

        sid = str(payload.get("sid") or "").strip()
        if sid:
            sess = db.get(UserSessionModel, sid)
            if not sess or not sess.is_online:
                clear_session_mem(sid)
                raise HTTPException(
                    status_code=401,
                    detail="当前设备登录会话已退出或被远程下线，请重新登录",
                )
            _touch_session_activity(db, sess, request)
            request.state.session_id = sid
        else:
            # 向下兼容早期未携带 sid 的旧版 Token：
            # 1) 对于 ?token= 发起的 PDF/下载资源请求，不创建新的 auto-* 幽灵设备记录；
            # 2) 加全局创建锁严格按 (user_id, device_id) 去重，防止并发 Promise.all 瞬间插出多条重复设备。
            explicit_did = (request.headers.get("x-device-id") or "").strip()
            if token_query and not explicit_did:
                request.state.session_id = ""
            else:
                did, dname, plat, ver = parse_device_info(request)
                with _session_create_lock:
                    legacy_rows = (
                        db.query(UserSessionModel)
                        .filter(
                            UserSessionModel.user_id == user.id,
                            UserSessionModel.device_id == did,
                        )
                        .order_by(UserSessionModel.last_active_ts.desc())
                        .all()
                    )
                    if not legacy_rows:
                        now_ts = time.time()
                        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                        legacy_sess = UserSessionModel(
                            id=f"ses-{uuid.uuid4().hex[:14]}",
                            user_id=user.id,
                            username=user.username,
                            device_id=did,
                            device_name=dname,
                            platform=plat,
                            app_version=ver,
                            ip_address=get_client_ip(request),
                            user_agent=(request.headers.get("user-agent") or "")[:290],
                            is_online=1,
                            last_active_ts=now_ts,
                            last_active_at=now_str,
                            created_at=now_str,
                        )
                        db.add(legacy_sess)
                        # 如果该设备带了真实 dev-* ID，顺带清理同平台旧的 auto-* 幽灵行
                        if explicit_did:
                            db.query(UserSessionModel).filter(
                                UserSessionModel.user_id == user.id,
                                UserSessionModel.device_id.like(f"auto-{plat}-%"),
                            ).delete(synchronize_session=False)
                        db.commit()
                        db.refresh(legacy_sess)
                    else:
                        legacy_sess = legacy_rows[0]
                        # 若历史因并发产生重复 device_id 行，自动合并清理多余副本
                        if len(legacy_rows) > 1:
                            for dup in legacy_rows[1:]:
                                clear_session_mem(dup.id)
                                db.delete(dup)
                            db.commit()
                        if legacy_sess.is_online:
                            _touch_session_activity(db, legacy_sess, request)
                request.state.session_id = legacy_sess.id

        return user

    if LOCAL_SINGLE_USER:
        local_user = db.get(UserModel, LOCAL_DEFAULT_USER_ID)
        if local_user is None:
            local_user = UserModel(
                id=LOCAL_DEFAULT_USER_ID,
                username="local",
                email="local@localhost",
                password_hash="",
                role="admin",
            )
            db.add(local_user)
            db.commit()
            db.refresh(local_user)
        request.state.session_id = ""
        return local_user

    raise HTTPException(status_code=401, detail="请先登录账号后再继续操作")
