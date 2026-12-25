"""
backend/database.py — SQLAlchemy 数据库层（同时兼容 SQLite 与 MySQL）

教学说明：
1. 为什么用 SQLAlchemy ORM？
   ORM（对象关系映射）把数据库表映射成 Python 类（如 GlossaryTermModel）。
   无论底层是本地免安装的 SQLite，还是你以后安装的 MySQL，业务代码（增删改查）完全不用改，
   只需要切换连接字符串 DATABASE_URL 即可：
   - SQLite: sqlite:///.../data/scholarflow.db
   - MySQL:  mysql+pymysql://root:密码@127.0.0.1:3306/scholarflow?charset=utf8mb4
2. 本文件负责定义三张核心表：术语表、翻译任务表、系统设置表，并在首次启动时写入预置的 CS 词库。
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Generator, Optional

from sqlalchemy import Column, DateTime, Float, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

# 本地数据与输出 PDF 默认存放目录：scholarflow/backend/data/
DATA_DIR = Path(__file__).resolve().parent / "data"
OUTPUT_DIR = DATA_DIR / "outputs"
DATA_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_SQLITE_PATH = DATA_DIR / "scholarflow.db"
DEFAULT_SQLITE_URL = f"sqlite:///{DEFAULT_SQLITE_PATH}"


class Base(DeclarativeBase):
    """SQLAlchemy 2.0 声明式基类，所有数据表模型都继承自它。"""
    pass


class GlossaryTermModel(Base):
    """本地三层术语表：支持全局 CS 基础词、子领域词、单篇论文自动抽取词。"""

    __tablename__ = "glossary_terms"

    id = Column(String(64), primary_key=True)
    en = Column(String(255), nullable=False, index=True)
    zh = Column(String(255), nullable=False)
    # 翻译策略：force（强制中文译名）| keep_en（不翻译白名单）| first_en（首次附英文）
    strategy = Column(String(32), nullable=False, default="force")
    domain = Column(String(64), nullable=False, default="通用 CS")
    # 来源：global（全局手工维护）| auto_paper（摘要自动抽取）
    source = Column(String(32), nullable=False, default="global")
    note = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "en": self.en,
            "zh": self.zh,
            "strategy": self.strategy,
            "domain": self.domain,
            "source": self.source,
            "note": self.note or "",
        }


class PaperFolderModel(Base):
    """文献管理文件夹表：支持为 PDF 文献创建彩色分类文件夹、重命名与整理归档。"""

    __tablename__ = "paper_folders"

    id = Column(String(64), primary_key=True)
    name = Column(String(128), nullable=False)
    # 颜色主题：blue | purple | emerald | amber | rose | teal
    color = Column(String(32), default="blue")
    created_at = Column(String(64), default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "color": self.color or "blue",
            "createdAt": self.created_at,
        }


class TranslationTaskModel(Base):
    """翻译任务队列与历史记录表。"""

    __tablename__ = "translation_tasks"

    id = Column(String(64), primary_key=True)
    file_name = Column(String(255), nullable=False)
    input_path = Column(Text, nullable=False)
    output_dual_path = Column(Text, nullable=True)
    output_mono_path = Column(Text, nullable=True)
    pages = Column(Integer, default=0)
    domain = Column(String(64), default="NLP & LLM")
    # 状态：queued | translating | completed | failed
    status = Column(String(32), default="queued")
    progress = Column(Integer, default=0)
    stage = Column(String(128), default="等待开始")
    matched_terms = Column(Integer, default=0)
    cost_estimate = Column(String(64), default="待估算")
    # 精确记录翻译花费与论文解析花费（单位：人民币元）及所用大模型，供「费用统计」展示
    translate_cost_rmb = Column(Float, default=0.0)
    analysis_cost_rmb = Column(Float, default=0.0)
    analysis_input_tokens = Column(Integer, default=0)
    analysis_output_tokens = Column(Integer, default=0)
    translate_model = Column(String(128), nullable=True)
    analysis_model = Column(String(128), nullable=True)
    duration = Column(String(64), nullable=True)
    error_message = Column(Text, nullable=True)
    # 论文解析状态与结构化结果（含 CCF 2026 评级与 8 维度精读 JSON）
    analysis_status = Column(String(32), default="none")
    analysis_json = Column(Text, nullable=True)
    # 文献管理扩展字段：所属文件夹、星标收藏、防自动清理永久保留、自定义标签 JSON、个人阅读笔记
    folder_id = Column(String(64), nullable=True, index=True)
    is_starred = Column(Integer, default=0)
    keep_forever = Column(Integer, default=0)
    tags_json = Column(Text, nullable=True)
    user_note = Column(Text, nullable=True)
    # 使用完整日期时间 YYYY-MM-DD HH:MM，方便翻译历史按日期检索与排序
    created_at = Column(String(64), default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"))

    def to_dict(self) -> Dict[str, Any]:
        parsed_analysis = None
        if self.analysis_json:
            try:
                parsed_analysis = json.loads(self.analysis_json)
            except Exception:
                parsed_analysis = None
        try:
            parsed_tags = json.loads(self.tags_json) if self.tags_json else []
            if not isinstance(parsed_tags, list):
                parsed_tags = []
        except Exception:
            parsed_tags = []
        return {
            "id": self.id,
            "fileName": self.file_name,
            "filePath": self.input_path,
            "outputDualPath": self.output_dual_path,
            "outputMonoPath": self.output_mono_path,
            "pages": self.pages,
            "domain": self.domain,
            "status": self.status,
            "progress": self.progress,
            "stage": self.stage,
            "matchedTerms": self.matched_terms,
            "costEstimate": self.cost_estimate,
            "translateCostRmb": round(float(self.translate_cost_rmb or 0.0), 4),
            "analysisCostRmb": round(float(self.analysis_cost_rmb or 0.0), 4),
            "analysisInputTokens": int(self.analysis_input_tokens or 0),
            "analysisOutputTokens": int(self.analysis_output_tokens or 0),
            "translateModel": self.translate_model or "",
            "analysisModel": self.analysis_model or "",
            "duration": self.duration,
            "errorMessage": self.error_message,
            "analysisStatus": self.analysis_status or "none",
            "analysis": parsed_analysis,
            "folderId": self.folder_id,
            "isStarred": bool(self.is_starred),
            "keepForever": bool(self.keep_forever),
            "tags": parsed_tags,
            "userNote": self.user_note or "",
            "createdAt": self.created_at,
        }


class TextTranslationLogModel(Base):
    """文本快译流水与费用记录表：精确记录每次实时快译的字符数、Token 与人民币花费。"""

    __tablename__ = "text_translation_logs"

    id = Column(String(64), primary_key=True)
    # 仅保存前 120 字的单行摘要，方便在「费用统计」里辨认那次快译的是哪段文档
    source_preview = Column(String(200), nullable=False)
    direction = Column(String(16), default="en2zh")
    domain = Column(String(64), default="编程与开发")
    char_count = Column(Integer, default=0)
    input_tokens = Column(Integer, default=0)
    output_tokens = Column(Integer, default=0)
    cost_rmb = Column(Float, default=0.0)
    model = Column(String(64), default="deepseek-chat")
    created_at = Column(String(64), default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "sourcePreview": self.source_preview,
            "direction": self.direction or "en2zh",
            "domain": self.domain or "通用 CS",
            "charCount": int(self.char_count or 0),
            "inputTokens": int(self.input_tokens or 0),
            "outputTokens": int(self.output_tokens or 0),
            "costRmb": round(float(self.cost_rmb or 0.0), 6),
            "model": self.model or "deepseek-chat",
            "createdAt": self.created_at,
        }


class TextTranslationCacheModel(Base):
    """
    文本快译本地缓存与历史记录表：
    1. 用 SHA-256(原文 + 方向 + 领域 + 编程文档模式) 作为唯一键，重复粘贴或查看历史时 0ms 直接返回，不重复扣费；
    2. 按 last_used_at 追踪最近使用时间，配合用户设置的 cacheRetentionDays（7/30/90/180天或永不）自动清理释放空间；
    3. 与 TextTranslationLogModel（费用账单表）解耦，清理缓存不会丢失历史消费统计。
    """

    __tablename__ = "text_translation_cache"

    id = Column(String(64), primary_key=True)
    cache_key = Column(String(64), nullable=False, unique=True, index=True)
    # 用户自定义重命名标题（留空时前端自动展示原文首行摘要）
    title = Column(String(200), nullable=True)
    source_text = Column(Text, nullable=False)
    translated_text = Column(Text, nullable=False)
    direction = Column(String(16), default="en2zh")
    domain = Column(String(64), default="编程与开发")
    preserve_code = Column(Integer, default=1)
    protected_tokens_json = Column(Text, nullable=True)
    matched_terms_json = Column(Text, nullable=True)
    hit_count = Column(Integer, default=1)
    created_at = Column(String(64), default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"))
    last_used_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self) -> Dict[str, Any]:
        try:
            protected = json.loads(self.protected_tokens_json) if self.protected_tokens_json else []
        except Exception:
            protected = []
        try:
            matched = json.loads(self.matched_terms_json) if self.matched_terms_json else []
        except Exception:
            matched = []
        return {
            "id": self.id,
            "title": self.title or "",
            "sourceText": self.source_text,
            "translatedText": self.translated_text,
            "direction": self.direction or "en2zh",
            "domain": self.domain or "编程与开发",
            "preserveCode": bool(self.preserve_code),
            "protectedTokens": protected,
            "matchedTerms": matched,
            "hitCount": int(self.hit_count or 1),
            "createdAt": self.created_at,
            "lastUsedAt": (
                self.last_used_at.strftime("%Y-%m-%d %H:%M")
                if isinstance(self.last_used_at, datetime)
                else (self.created_at or "")
            ),
        }


class AppSettingModel(Base):
    """键值对配置表：持久化 DeepSeek API、PDFMathTranslate 选项与数据库偏好。"""

    __tablename__ = "app_settings"

    key = Column(String(64), primary_key=True)
    value_json = Column(Text, nullable=False)


# 内置多厂商 OpenAI 兼容 API 预设（每个服务商独立保存 API Key / Base URL / Model，切换互不覆盖）
DEFAULT_PROVIDER_PROFILES: Dict[str, Dict[str, str]] = {
    "deepseek": {
        "name": "DeepSeek",
        "apiKey": "",
        "baseUrl": "https://api.deepseek.com",
        "model": "deepseek-chat",
    },
    "qwen": {
        "name": "通义千问 (Qwen)",
        "apiKey": "",
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "model": "qwen-plus",
    },
    "doubao": {
        "name": "豆包 (火山引擎)",
        "apiKey": "",
        "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
        "model": "doubao-1-5-pro-32k-250115",
    },
    "zhipu": {
        "name": "智谱清言 (GLM)",
        "apiKey": "",
        "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4-flash",
    },
    "kimi": {
        "name": "Kimi (月之暗面)",
        "apiKey": "",
        "baseUrl": "https://api.moonshot.cn/v1",
        "model": "moonshot-v1-8k",
    },
    "openai": {
        "name": "OpenAI",
        "apiKey": "",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
    },
    "custom": {
        "name": "自定义兼容接口",
        "apiKey": "",
        "baseUrl": "http://127.0.0.1:11434/v1",
        "model": "qwen2.5:14b",
    },
}

# 默认系统设置（与前端 src/data/mockData.ts 保持完全一致的字段名）
DEFAULT_SETTINGS: Dict[str, Any] = {
    "activeProvider": "deepseek",
    "providerProfiles": DEFAULT_PROVIDER_PROFILES,
    "deepseekApiKey": "",
    "deepseekBaseUrl": "https://api.deepseek.com",
    "deepseekModel": "deepseek-chat",
    "concurrency": 8,
    "outputDualPdf": True,
    "outputMonoPdf": True,
    "autoExtractTerms": True,
    "protectMathAndCode": True,
    "skipReferences": True,
    "autoGenerateAnalysis": True,
    "uiFontSize": 16,
    # 软件配色方案（Chrome 风格：chrome_blue / chrome_mint / chrome_lavender / chrome_rose / chrome_amber / chrome_sage / chrome_indigo / chrome_graphite）
    "colorTheme": "chrome_blue",
    # 本地翻译缓存自动保留天数（7 / 30 / 90 / 180，0 表示永不自动删除）
    "cacheRetentionDays": 30,
    # 到期是否同时清理旧 PDF 译文缓存文件（默认关闭，保护学术 PDF，开启后可自动释放磁盘空间）
    "autoCleanPdfCache": False,
    "dbType": "sqlite",
    "mysqlHost": "127.0.0.1",
    "mysqlPort": "3306",
    "mysqlDatabase": "scholarflow",
    "mysqlUser": "root",
    "mysqlPassword": "",
}

# 首次初始化写入的计算机高频基础术语
SEED_GLOSSARY = [
    ("t1", "Transformer", "Transformer", "keep_en", "NLP & LLM", "global", "架构专有名词，建议保留英文"),
    ("t2", "Ablation Study", "消融实验", "force", "通用 CS", "global", "计算机论文高频固定译法"),
    ("t3", "Residual Connection", "残差连接", "force", "通用 CS", "global", ""),
    ("t4", "Layer Normalization", "层归一化", "force", "NLP & LLM", "global", ""),
    ("t5", "Throughput", "吞吐量", "force", "Systems", "global", ""),
    ("t6", "Ground Truth", "真值", "force", "通用 CS", "global", ""),
    ("t7", "Zero-shot", "零样本", "first_en", "NLP & LLM", "global", "首次出现附英文"),
    ("t8", "Fine-tuning", "微调", "force", "NLP & LLM", "global", ""),
    ("t9", "Backbone", "主干网络", "force", "CV", "global", ""),
    ("t10", "Latency", "延迟", "force", "Systems", "global", ""),
    ("t11", "Robustness", "鲁棒性", "force", "通用 CS", "global", ""),
    ("t12", "Overfitting", "过拟合", "force", "通用 CS", "global", ""),
]


# 全局引擎与会话工厂（默认使用本地 SQLite，后续调用 switch_database 可切换 MySQL）
engine = create_engine(
    DEFAULT_SQLITE_URL,
    connect_args={"check_same_thread": False},
    echo=False,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db() -> None:
    """建表、自动平滑迁移旧版 SQLite 新增字段，并写入初始种子数据。"""
    from sqlalchemy import text

    Base.metadata.create_all(bind=engine)

    # 轻量自动迁移：如果旧的 scholarflow.db 缺少新加列，自动 ALTER TABLE 补齐，保留全部历史记录
    with engine.begin() as conn:
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(translation_tasks)"))}
        if "analysis_status" not in cols:
            conn.execute(
                text("ALTER TABLE translation_tasks ADD COLUMN analysis_status VARCHAR(32) DEFAULT 'none'")
            )
        if "analysis_json" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN analysis_json TEXT"))
        if "translate_cost_rmb" not in cols:
            conn.execute(
                text("ALTER TABLE translation_tasks ADD COLUMN translate_cost_rmb REAL DEFAULT 0.0")
            )
        if "analysis_cost_rmb" not in cols:
            conn.execute(
                text("ALTER TABLE translation_tasks ADD COLUMN analysis_cost_rmb REAL DEFAULT 0.0")
            )
        if "analysis_input_tokens" not in cols:
            conn.execute(
                text("ALTER TABLE translation_tasks ADD COLUMN analysis_input_tokens INTEGER DEFAULT 0")
            )
        if "analysis_output_tokens" not in cols:
            conn.execute(
                text("ALTER TABLE translation_tasks ADD COLUMN analysis_output_tokens INTEGER DEFAULT 0")
            )
        if "folder_id" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN folder_id VARCHAR(64)"))
        if "is_starred" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN is_starred INTEGER DEFAULT 0"))
        if "keep_forever" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN keep_forever INTEGER DEFAULT 0"))
        if "translate_model" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN translate_model VARCHAR(128)"))
        if "analysis_model" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN analysis_model VARCHAR(128)"))
        if "tags_json" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN tags_json TEXT"))
        if "user_note" not in cols:
            conn.execute(text("ALTER TABLE translation_tasks ADD COLUMN user_note TEXT"))
        cache_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(text_translation_cache)"))}
        if cache_cols and "title" not in cache_cols:
            conn.execute(text("ALTER TABLE text_translation_cache ADD COLUMN title VARCHAR(200)"))

    with SessionLocal() as db:
        # 把历史已完成任务的文本预估费用（如 "约 ¥0.10"）平滑回填到数值字段，确保左侧总计立刻准确
        import re as _re

        for row in db.query(TranslationTaskModel).filter(TranslationTaskModel.status == "completed").all():
            if not row.translate_cost_rmb and row.cost_estimate:
                m = _re.search(r"(\d+(?:\.\d+)?)", row.cost_estimate)
                if m:
                    row.translate_cost_rmb = float(m.group(1))
            # 历史任务回填默认模型名称，确保「费用统计」里旧记录也有清晰模型标签
            if not row.translate_model:
                row.translate_model = "DeepSeek · deepseek-chat"
            if row.analysis_status == "completed" and row.analysis_json:
                try:
                    adata = json.loads(row.analysis_json)
                    usage = adata.get("usage") or {}
                    if not row.analysis_cost_rmb:
                        row.analysis_cost_rmb = float(usage["costRmb"]) if usage.get("costRmb") else 0.02
                    if not row.analysis_model:
                        used_m = usage.get("model") or "deepseek-chat"
                        row.analysis_model = f"DeepSeek · {used_m}" if "·" not in str(used_m) else str(used_m)
                    # 把历史输出目录平滑重命名为纯中文论文标题目录
                    zh_title = extract_pure_chinese_title(
                        str(adata.get("title") or ""), row.file_name or ""
                    )
                    if zh_title:
                        rename_task_output_dir_to_chinese(row, zh_title)
                except Exception:
                    pass
        db.commit()

    with SessionLocal() as db:
        if db.query(GlossaryTermModel).count() == 0:
            for tid, en, zh, strategy, domain, source, note in SEED_GLOSSARY:
                db.add(
                    GlossaryTermModel(
                        id=tid,
                        en=en,
                        zh=zh,
                        strategy=strategy,
                        domain=domain,
                        source=source,
                        note=note,
                    )
                )
        if db.get(AppSettingModel, "main") is None:
            db.add(
                AppSettingModel(
                    key="main",
                    value_json=json.dumps(DEFAULT_SETTINGS, ensure_ascii=False),
                )
            )
        db.commit()
        # 每次启动按用户设置的保留时长自动清理过期本地缓存，控制磁盘占用
        cleanup_expired_cache(db)


def get_db() -> Generator[Session, None, None]:
    """FastAPI 依赖注入函数：每个请求自动分配并安全关闭一个数据库会话。"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _merge_provider_profiles(saved_data: Dict[str, Any]) -> Dict[str, Any]:
    """合并多厂商 API 配置，并自动向下兼容旧版仅存 deepseekApiKey 的本地数据库。"""
    merged = dict(DEFAULT_SETTINGS)
    merged.update(saved_data)

    raw_profiles = saved_data.get("providerProfiles") or {}
    profiles: Dict[str, Dict[str, str]] = {}
    for pid, defaults in DEFAULT_PROVIDER_PROFILES.items():
        p = dict(defaults)
        if isinstance(raw_profiles.get(pid), dict):
            p.update({k: v for k, v in raw_profiles[pid].items() if v is not None})
        profiles[pid] = p

    # 向下兼容：如果旧库里已有 deepseekApiKey，自动同步进 providerProfiles["deepseek"]
    if not profiles["deepseek"]["apiKey"] and merged.get("deepseekApiKey"):
        profiles["deepseek"]["apiKey"] = str(merged.get("deepseekApiKey") or "")
    if saved_data.get("deepseekBaseUrl") and not raw_profiles.get("deepseek", {}).get("baseUrl"):
        profiles["deepseek"]["baseUrl"] = str(saved_data["deepseekBaseUrl"])
    if saved_data.get("deepseekModel") and not raw_profiles.get("deepseek", {}).get("model"):
        profiles["deepseek"]["model"] = str(saved_data["deepseekModel"])

    # 反向同步：保证 DeepSeek 余额查询等旧字段始终读取最新 DeepSeek Key
    merged["deepseekApiKey"] = profiles["deepseek"]["apiKey"]
    merged["deepseekBaseUrl"] = profiles["deepseek"]["baseUrl"]
    merged["deepseekModel"] = profiles["deepseek"]["model"]
    merged["providerProfiles"] = profiles
    if merged.get("activeProvider") not in profiles:
        merged["activeProvider"] = "deepseek"
    return merged


def resolve_active_llm_config(settings: Dict[str, Any]) -> tuple[str, str, str, str, str]:
    """返回当前生效大模型服务商的 (provider_id, provider_name, api_key, base_url, model)。"""
    provider_id = str(settings.get("activeProvider") or "deepseek")
    profiles = settings.get("providerProfiles") or DEFAULT_PROVIDER_PROFILES
    profile = profiles.get(provider_id) or profiles.get("deepseek") or DEFAULT_PROVIDER_PROFILES["deepseek"]
    name = str(profile.get("name") or provider_id)
    api_key = str(profile.get("apiKey") or "").strip()
    base_url = str(profile.get("baseUrl") or "https://api.deepseek.com").strip()
    model = str(profile.get("model") or "deepseek-chat").strip()
    return provider_id, name, api_key, base_url, model


def load_settings(db: Session) -> Dict[str, Any]:
    row = db.get(AppSettingModel, "main")
    if not row:
        return _merge_provider_profiles({})
    return _merge_provider_profiles(json.loads(row.value_json))


def save_settings(db: Session, payload: Dict[str, Any]) -> Dict[str, Any]:
    merged = _merge_provider_profiles(payload)
    row = db.get(AppSettingModel, "main")
    if row is None:
        row = AppSettingModel(key="main", value_json=json.dumps(merged, ensure_ascii=False))
        db.add(row)
    else:
        row.value_json = json.dumps(merged, ensure_ascii=False)
    db.commit()
    return merged


def extract_pure_chinese_title(raw_title: str, fallback_file_name: str = "") -> str:
    """
    从解析标题（如 "English Title（中文标题）"）或文件名中提取干净的纯中文论文标题用于文件夹命名：
    1. 若标题包含括号内的中文（如 `...（差分隐私循环语言模型）`），优先提取括号中的纯中文；
    2. 若标题以英文为主而文件名本身已有中文（如 `反洗钱中的自适应差分隐私-DPxFin-arXiv-2026.pdf`），优先用文件名里的中文；
    3. 否则保留原标题。
    """
    import re as _re

    t = (raw_title or "").strip()
    if t:
        # 情况 1：英文标题（中文标题） -> 直接提取括号里的中文部分
        paren_matches = _re.findall(r"[（(]([^（）()]*[\u4e00-\u9fff]{2,}[^（）()]*)[）)]", t)
        if paren_matches:
            # 选中文字符最多的括号片段
            best = max(paren_matches, key=lambda s: len(_re.findall(r"[\u4e00-\u9fff]", s)))
            if len(_re.findall(r"[\u4e00-\u9fff]", best)) >= 3:
                return best.strip()
        # 如果标题本身中文字符占主流，直接用它
        zh_cnt = len(_re.findall(r"[\u4e00-\u9fff]", t))
        en_cnt = len(_re.findall(r"[A-Za-z]", t))
        if zh_cnt >= 4 and zh_cnt * 2 >= en_cnt:
            return t

    # 情况 2：原标题几乎全是英文，看文件名是否已有中文名
    if fallback_file_name:
        stem = Path(fallback_file_name).stem
        if len(_re.findall(r"[\u4e00-\u9fff]", stem)) >= 3:
            return stem

    return t or (Path(fallback_file_name).stem if fallback_file_name else "")


def sanitize_folder_name(raw_name: str, max_len: int = 60) -> str:
    """将论文中文名清洗为合法、整洁的 macOS 文件夹名称。"""
    import re as _re

    cleaned = _re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", (raw_name or "").strip())
    cleaned = _re.sub(r"\s+", " ", cleaned).strip(" ._-")
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" ._-")
    return cleaned


def rename_task_output_dir_to_chinese(task: TranslationTaskModel, zh_title: str) -> Optional[Path]:
    """
    把任务的输出目录（原 `outputs/task-xxxx/`）重命名为论文翻译后的中文名目录（`outputs/<中文名>/`），
    并同步更新数据库中的 output_mono_path、output_dual_path 和 analysis.markdownPath。
    """
    clean_name = sanitize_folder_name(extract_pure_chinese_title(zh_title, task.file_name or ""))
    if not clean_name:
        return None

    output_root = OUTPUT_DIR.resolve()
    current_dir: Optional[Path] = None
    for candidate in (task.output_mono_path, task.output_dual_path):
        if candidate:
            p = Path(candidate).parent
            if p.exists() and p.resolve().parent == output_root:
                current_dir = p
                break
    if current_dir is None:
        fallback_dir = OUTPUT_DIR / task.id
        if fallback_dir.exists():
            current_dir = fallback_dir
    if current_dir is None:
        return None

    if current_dir.name == clean_name:
        return current_dir

    target_dir = OUTPUT_DIR / clean_name
    suffix = 2
    while target_dir.exists() and target_dir.resolve() != current_dir.resolve():
        target_dir = OUTPUT_DIR / f"{clean_name}_{suffix}"
        suffix += 1

    try:
        current_dir.rename(target_dir)
    except OSError:
        return current_dir

    # 同步刷新数据库内所有指向旧目录的文件路径，确保外部打开、导出与预览无缝生效
    old_prefix = str(current_dir)
    new_prefix = str(target_dir)
    if task.output_mono_path and task.output_mono_path.startswith(old_prefix):
        task.output_mono_path = new_prefix + task.output_mono_path[len(old_prefix):]
    if task.output_dual_path and task.output_dual_path.startswith(old_prefix):
        task.output_dual_path = new_prefix + task.output_dual_path[len(old_prefix):]
    if task.analysis_json:
        try:
            adata = json.loads(task.analysis_json)
            md_file = target_dir / "analysis.md"
            if md_file.exists():
                adata["markdownPath"] = str(md_file)
                task.analysis_json = json.dumps(adata, ensure_ascii=False)
        except Exception:
            pass
    return target_dir


def test_mysql_connection(host: str, port: str, database: str, user: str, password: str) -> None:
    """验证用户填写的 MySQL 连接是否可用，失败会抛出异常供前端提示。"""
    url = f"mysql+pymysql://{user}:{password}@{host}:{port}/{database}?charset=utf8mb4"
    temp_engine = create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 5})
    with temp_engine.connect():
        pass


def get_cache_stats(db: Session) -> Dict[str, Any]:
    """统计本地文本快译缓存条数、字节占用以及本地 PDF 译文文件占用空间。"""
    settings = load_settings(db)
    text_rows = db.query(TextTranslationCacheModel).all()
    text_bytes = sum(
        len((r.source_text or "").encode("utf-8")) + len((r.translated_text or "").encode("utf-8"))
        for r in text_rows
    )

    pdf_file_count = 0
    pdf_bytes = 0
    if OUTPUT_DIR.exists():
        for p in OUTPUT_DIR.rglob("*"):
            if p.is_file():
                pdf_file_count += 1
                try:
                    pdf_bytes += p.stat().st_size
                except OSError:
                    pass

    db_bytes = 0
    if DEFAULT_SQLITE_PATH.exists():
        try:
            db_bytes = DEFAULT_SQLITE_PATH.stat().st_size
        except OSError:
            pass

    return {
        "textCacheCount": len(text_rows),
        "textCacheBytes": text_bytes,
        "pdfCacheCount": pdf_file_count,
        "pdfCacheBytes": pdf_bytes,
        "dbBytes": db_bytes,
        "totalBytes": text_bytes + pdf_bytes + db_bytes,
        "retentionDays": int(settings.get("cacheRetentionDays", 30) or 0),
        "autoCleanPdfCache": bool(settings.get("autoCleanPdfCache", False)),
        "dataDir": str(DATA_DIR),
        "dbPath": str(DEFAULT_SQLITE_PATH),
        "outputDir": str(OUTPUT_DIR),
    }


def cleanup_expired_cache(
    db: Session,
    retention_days: Optional[int] = None,
    clean_pdf: Optional[bool] = None,
    clear_all_text: bool = False,
) -> Dict[str, Any]:
    """
    按保留天数清理过期的文本快译本地缓存（可选同时清理过期 PDF 译文缓存文件），
    绝不删除费用账单记录（text_translation_logs / 任务的费用字段）。
    """
    settings = load_settings(db)
    days = int(settings.get("cacheRetentionDays", 30) if retention_days is None else retention_days)
    should_clean_pdf = (
        bool(settings.get("autoCleanPdfCache", False)) if clean_pdf is None else bool(clean_pdf)
    )

    deleted_text = 0
    deleted_pdf_files = 0
    freed_bytes = 0

    if clear_all_text:
        rows = db.query(TextTranslationCacheModel).all()
        for r in rows:
            freed_bytes += len((r.source_text or "").encode("utf-8")) + len(
                (r.translated_text or "").encode("utf-8")
            )
            db.delete(r)
            deleted_text += 1
    elif days > 0:
        cutoff = datetime.utcnow() - timedelta(days=days)
        expired_rows = (
            db.query(TextTranslationCacheModel)
            .filter(TextTranslationCacheModel.last_used_at < cutoff)
            .all()
        )
        for r in expired_rows:
            freed_bytes += len((r.source_text or "").encode("utf-8")) + len(
                (r.translated_text or "").encode("utf-8")
            )
            db.delete(r)
            deleted_text += 1

    if should_clean_pdf and days > 0:
        cutoff_str = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
        old_tasks = db.query(TranslationTaskModel).all()
        output_root = OUTPUT_DIR.resolve()
        for task in old_tasks:
            # 跳过用户在文献管理库中标记为「永久保留 / 免清理」的文献
            if task.keep_forever:
                continue
            task_day = (task.created_at or "")[:10]
            if not task_day or task_day >= cutoff_str:
                continue
            for attr in ("output_dual_path", "output_mono_path"):
                fpath = getattr(task, attr)
                if not fpath:
                    continue
                p = Path(fpath)
                try:
                    # 仅允许删除应用自身 OUTPUT_DIR 内的译文缓存，绝不误删用户原文件
                    if p.exists() and output_root in p.resolve().parents:
                        freed_bytes += p.stat().st_size
                        p.unlink(missing_ok=True)
                        deleted_pdf_files += 1
                        setattr(task, attr, None)
                except OSError:
                    pass

    db.commit()
    return {
        "deletedTextCount": deleted_text,
        "deletedPdfFiles": deleted_pdf_files,
        "freedBytes": freed_bytes,
        "stats": get_cache_stats(db),
    }
    temp_engine.dispose()
