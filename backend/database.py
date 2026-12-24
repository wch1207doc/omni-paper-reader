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
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Generator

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
    # 精确记录翻译花费与论文解析花费（单位：人民币元），供左侧边栏做费用总结
    translate_cost_rmb = Column(Float, default=0.0)
    analysis_cost_rmb = Column(Float, default=0.0)
    analysis_input_tokens = Column(Integer, default=0)
    analysis_output_tokens = Column(Integer, default=0)
    duration = Column(String(64), nullable=True)
    error_message = Column(Text, nullable=True)
    # 论文解析状态与结构化结果（含 CCF 2026 评级与 8 维度精读 JSON）
    analysis_status = Column(String(32), default="none")
    analysis_json = Column(Text, nullable=True)
    # 使用完整日期时间 YYYY-MM-DD HH:MM，方便翻译历史按日期检索与排序
    created_at = Column(String(64), default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"))

    def to_dict(self) -> Dict[str, Any]:
        parsed_analysis = None
        if self.analysis_json:
            try:
                parsed_analysis = json.loads(self.analysis_json)
            except Exception:
                parsed_analysis = None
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
            "duration": self.duration,
            "errorMessage": self.error_message,
            "analysisStatus": self.analysis_status or "none",
            "analysis": parsed_analysis,
            "createdAt": self.created_at,
        }


class AppSettingModel(Base):
    """键值对配置表：持久化 DeepSeek API、PDFMathTranslate 选项与数据库偏好。"""

    __tablename__ = "app_settings"

    key = Column(String(64), primary_key=True)
    value_json = Column(Text, nullable=False)


# 默认系统设置（与前端 src/data/mockData.ts 保持完全一致的字段名）
DEFAULT_SETTINGS: Dict[str, Any] = {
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

    with SessionLocal() as db:
        # 把历史已完成任务的文本预估费用（如 "约 ¥0.10"）平滑回填到数值字段，确保左侧总计立刻准确
        import re as _re

        for row in db.query(TranslationTaskModel).filter(TranslationTaskModel.status == "completed").all():
            if not row.translate_cost_rmb and row.cost_estimate:
                m = _re.search(r"(\d+(?:\.\d+)?)", row.cost_estimate)
                if m:
                    row.translate_cost_rmb = float(m.group(1))
            if row.analysis_status == "completed" and not row.analysis_cost_rmb and row.analysis_json:
                try:
                    adata = json.loads(row.analysis_json)
                    usage = adata.get("usage") or {}
                    if usage.get("costRmb"):
                        row.analysis_cost_rmb = float(usage["costRmb"])
                    else:
                        # 旧版已解析记录未存 usage 时按单篇平均成本 ¥0.02 兜底统计
                        row.analysis_cost_rmb = 0.02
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


def get_db() -> Generator[Session, None, None]:
    """FastAPI 依赖注入函数：每个请求自动分配并安全关闭一个数据库会话。"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def load_settings(db: Session) -> Dict[str, Any]:
    row = db.get(AppSettingModel, "main")
    if not row:
        return dict(DEFAULT_SETTINGS)
    merged = dict(DEFAULT_SETTINGS)
    merged.update(json.loads(row.value_json))
    return merged


def save_settings(db: Session, payload: Dict[str, Any]) -> Dict[str, Any]:
    merged = dict(DEFAULT_SETTINGS)
    merged.update(payload)
    row = db.get(AppSettingModel, "main")
    if row is None:
        row = AppSettingModel(key="main", value_json=json.dumps(merged, ensure_ascii=False))
        db.add(row)
    else:
        row.value_json = json.dumps(merged, ensure_ascii=False)
    db.commit()
    return merged


def test_mysql_connection(host: str, port: str, database: str, user: str, password: str) -> None:
    """验证用户填写的 MySQL 连接是否可用，失败会抛出异常供前端提示。"""
    url = f"mysql+pymysql://{user}:{password}@{host}:{port}/{database}?charset=utf8mb4"
    temp_engine = create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 5})
    with temp_engine.connect():
        pass
    temp_engine.dispose()
