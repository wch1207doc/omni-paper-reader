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
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import BackgroundTasks, Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import (
    GlossaryTermModel,
    PaperFolderModel,
    SessionLocal,
    TextTranslationCacheModel,
    TextTranslationLogModel,
    TranslationTaskModel,
    cleanup_expired_cache,
    get_cache_stats,
    get_db,
    init_db,
    load_settings,
    resolve_active_llm_config,
    save_settings,
    test_mysql_connection,
)
from translator import run_analysis_for_task, run_translation_pipeline, test_deepseek_connection

app = FastAPI(title="ScholarFlow Backend API", version="0.1.0")

# 允许本地 Electron 窗口和 Vite 开发服务器跨域访问后端 API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    """服务启动时自动初始化数据库表和默认 CS 术语种子数据。"""
    init_db()


# ==================== Pydantic 请求体校验模型 ====================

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


# ==================== 1. 健康检查 ====================

@app.get("/api/health")
def health_check() -> Dict[str, str]:
    return {"status": "ok", "service": "scholarflow-backend"}


@app.get("/api/stats/costs")
def get_cost_summary(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    汇总所有历史任务的 DeepSeek API 花费（拆分「文献翻译」「论文解析」「文本快译」三项，
    并按自然日聚合每日花费与明细列表），供「费用统计」页面展示与导出账单。
    """
    from datetime import datetime

    today_prefix = datetime.now().strftime("%Y-%m-%d")
    rows = db.query(TranslationTaskModel).all()
    text_rows = (
        db.query(TextTranslationLogModel)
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
def get_deepseek_balance(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    调用 DeepSeek 官方余额查询接口 `GET /user/balance`，拉取账号真实剩余余额（CNY/USD）。
    如果用户尚未填写 API Key 或网络不通，优雅降级返回 ok=False，不影响主界面使用。
    """
    import httpx

    settings = load_settings(db)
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
def list_glossary(db: Session = Depends(get_db)) -> List[Dict[str, Any]]:
    rows = db.query(GlossaryTermModel).order_by(GlossaryTermModel.created_at.desc()).all()
    return [r.to_dict() for r in rows]


@app.post("/api/glossary")
def create_glossary_term(
    req: GlossaryCreateReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    row = GlossaryTermModel(
        id=f"term-{uuid.uuid4().hex[:8]}",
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
    term_id: str, req: GlossaryUpdateReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    row = db.get(GlossaryTermModel, term_id)
    if not row:
        raise HTTPException(status_code=404, detail="术语不存在")
    row.strategy = req.strategy
    row.zh = row.en if req.strategy == "keep_en" else (req.zh.strip() or row.en)
    db.commit()
    db.refresh(row)
    return row.to_dict()


@app.delete("/api/glossary/{term_id}")
def delete_glossary_term(term_id: str, db: Session = Depends(get_db)) -> Dict[str, bool]:
    row = db.get(GlossaryTermModel, term_id)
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
    file: UploadFile = File(...), db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """
    批量导入词库（支持 CSV / Excel .xlsx / JSON）：
    - 已存在的英文术语（忽略大小写）自动更新译法与策略，避免重复；
    - 新术语批量插入数据库并返回最新统计。
    """
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="上传的文件为空")

    raw_rows = _parse_uploaded_glossary(file.filename or "glossary.csv", content)

    # 先把现有词库做成 {en.lower(): row} 字典，O(1) 查重更新
    existing_map = {
        r.en.lower(): r for r in db.query(GlossaryTermModel).all()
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
def get_settings_api(db: Session = Depends(get_db)) -> Dict[str, Any]:
    return load_settings(db)


@app.put("/api/settings")
def update_settings_api(
    payload: Dict[str, Any], db: Session = Depends(get_db)
) -> Dict[str, Any]:
    saved = save_settings(db, payload)
    # 保存设置（例如用户刚调短缓存保留天数）后立刻按新策略清理一次过期缓存
    cleanup_expired_cache(db)
    return saved


@app.post("/api/settings/test-deepseek")
def test_deepseek_api(req: DeepSeekTestReq) -> Dict[str, Any]:
    ok, message, latency_ms = test_deepseek_connection(
        api_key=req.deepseekApiKey,
        base_url=req.deepseekBaseUrl,
        model=req.deepseekModel,
        provider_name=req.providerName or "大模型 API",
    )
    return {"ok": ok, "message": message, "latencyMs": latency_ms}


@app.post("/api/settings/test-mysql")
def test_mysql_api(req: MysqlTestReq) -> Dict[str, Any]:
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
def list_tasks(db: Session = Depends(get_db)) -> List[Dict[str, Any]]:
    # 按创建时间倒序返回，最新翻译的文献排在最前面
    rows = (
        db.query(TranslationTaskModel)
        .order_by(TranslationTaskModel.created_at.desc(), TranslationTaskModel.id.desc())
        .all()
    )
    return [_serialize_task_with_disk_check(r) for r in rows]


@app.post("/api/tasks/translate")
def start_translation_task(
    req: TranslateStartReq,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    pdf_path = Path(req.filePath)
    if not pdf_path.exists():
        raise HTTPException(status_code=400, detail="选中的本地 PDF 文件不存在")

    # 检查本地是否已有同一 PDF 的已完成翻译且译文文件仍在磁盘上，直接 0 花费复用
    if not req.forceRetranslate:
        resolved_input = str(pdf_path.resolve())
        existing_tasks = (
            db.query(TranslationTaskModel)
            .filter(TranslationTaskModel.status == "completed")
            .order_by(TranslationTaskModel.created_at.desc(), TranslationTaskModel.id.desc())
            .all()
        )
        for old in existing_tasks:
            same_path = old.input_path and str(Path(old.input_path).resolve()) == resolved_input
            same_name = (old.file_name or "").strip().lower() == req.fileName.strip().lower()
            has_local_output = bool(
                (old.output_mono_path and Path(old.output_mono_path).exists())
                or (old.output_dual_path and Path(old.output_dual_path).exists())
            )
            if (same_path or same_name) and has_local_output:
                if req.folderId and not old.folder_id:
                    old.folder_id = req.folderId
                    db.commit()
                    db.refresh(old)
                payload = _serialize_task_with_disk_check(old)
                payload["fromCache"] = True
                return payload

    task = TranslationTaskModel(
        id=f"task-{uuid.uuid4().hex[:8]}",
        file_name=req.fileName,
        input_path=req.filePath,
        domain=req.domain,
        folder_id=req.folderId or None,
        status="queued",
        progress=0,
        stage="已加入队列，准备开始...",
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    # 把耗时翻译流水线交给后台线程执行，接口立刻返回 task 对象给前端
    background_tasks.add_task(run_translation_pipeline, task.id)
    return task.to_dict()


@app.get("/api/tasks/{task_id}")
def get_task_detail(task_id: str, db: Session = Depends(get_db)) -> Dict[str, Any]:
    task = db.get(TranslationTaskModel, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return _serialize_task_with_disk_check(task)


@app.post("/api/tasks/{task_id}/analyze")
def trigger_task_analysis(
    task_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """手动触发或重新生成某篇论文的结构化解析与 CCF 2026 等级评定。"""
    task = db.get(TranslationTaskModel, task_id)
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
    task_id: str, req: TaskMetaUpdateReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """
    更新某篇 PDF 文献的管理元数据：
    - 重命名显示标题（不影响磁盘原文件与译文路径）
    - 移动到指定文件夹（传空字符串 "" 可移回「未归类」）
    - 星标收藏、自定义标签列表、个人阅读笔记
    """
    task = db.get(TranslationTaskModel, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    if req.title is not None:
        new_title = req.title.strip()
        if not new_title:
            raise HTTPException(status_code=400, detail="名称不能为空")
        task.file_name = new_title

    if req.folderId is not None:
        task.folder_id = req.folderId.strip() or None

    if req.isStarred is not None:
        task.is_starred = 1 if req.isStarred else 0

    if req.keepForever is not None:
        task.keep_forever = 1 if req.keepForever else 0

    if req.tags is not None:
        cleaned_tags = [t.strip() for t in req.tags if t and t.strip()]
        # 去重保持顺序
        task.tags_json = json.dumps(list(dict.fromkeys(cleaned_tags)), ensure_ascii=False)

    if req.userNote is not None:
        task.user_note = req.userNote

    db.commit()
    db.refresh(task)
    return _serialize_task_with_disk_check(task)


# ==================== 4.5 文献管理文件夹 CRUD ====================

@app.get("/api/folders")
def list_folders(db: Session = Depends(get_db)) -> List[Dict[str, Any]]:
    rows = db.query(PaperFolderModel).order_by(PaperFolderModel.created_at.asc()).all()
    return [r.to_dict() for r in rows]


@app.post("/api/folders")
def create_folder(req: FolderReq, db: Session = Depends(get_db)) -> Dict[str, Any]:
    name = (req.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")
    folder = PaperFolderModel(
        id=f"fld-{uuid.uuid4().hex[:8]}",
        name=name,
        color=req.color or "blue",
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return folder.to_dict()


@app.patch("/api/folders/{folder_id}")
def update_folder(
    folder_id: str, req: FolderReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    folder = db.get(PaperFolderModel, folder_id)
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
def delete_folder(folder_id: str, db: Session = Depends(get_db)) -> Dict[str, bool]:
    """删除文件夹：仅移除文件夹本身，里面的文献自动回到「未归类」，绝不删除文献数据。"""
    folder = db.get(PaperFolderModel, folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")
    db.query(TranslationTaskModel).filter(TranslationTaskModel.folder_id == folder_id).update(
        {TranslationTaskModel.folder_id: None}
    )
    db.delete(folder)
    db.commit()
    return {"deleted": True}


@app.delete("/api/tasks/{task_id}")
def delete_task(task_id: str, db: Session = Depends(get_db)) -> Dict[str, bool]:
    """删除一条历史翻译记录（保留磁盘上的原始论文文件）。"""
    task = db.get(TranslationTaskModel, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    db.delete(task)
    db.commit()
    return {"deleted": True}


@app.get("/api/tasks/{task_id}/pdf/{kind}")
def get_translated_pdf(
    task_id: str, kind: str, db: Session = Depends(get_db)
) -> FileResponse:
    """
    内联流式返回 PDF 文件供前端 <iframe> 实时预览：
    - kind = "original" -> 原始英文 PDF（用于重启应用后恢复上次任务、或打开历史记录）
    - kind = "dual"     -> 双语对照版 PDF
    - kind = "mono"     -> 纯中文原版排版 PDF

    关键修复：
    不传 FileResponse 的 `filename` 参数，并显式设置 `Content-Disposition: inline`。
    之前传了 filename 会导致 FastAPI 自动附带 `attachment` 响应头，
    Electron 的 <iframe> 遇到 attachment 会触发下载而不是渲染，导致预览白屏！
    """
    task = db.get(TranslationTaskModel, task_id)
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
        headers={"Content-Disposition": "inline"},
    )


# ==================== 5. 粘贴文本实时流式翻译（SSE + 本地词库注入） ====================

def _clean_pdf_pasted_text(text: str, preserve_code_layout: bool = False) -> str:
    """
    清理从双栏 PDF 复制文字时常见的「行尾连字符断词」和「段内硬换行」：
    - 如果开启了编程文档模式（preserve_code_layout=True），只要检测到缩进、列对齐空格（>=2空格）、
      命令行选项（-x / --flag）、冒号小标题、列表符号或代码块，就 100% 保留原始换行与缩进位置，
      绝不把帮助文档的命令列表揉成一团。
    """
    import re

    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if preserve_code_layout:
        # 检测任何结构化/编程文档特征：代码块、缩进行、列对齐多空格、CLI 参数、列表项、Usage:/Commands: 标题
        if re.search(
            r"(?m)(^```|^[ \t]{2,}\S|\S[ \t]{2,}\S|^\s*--?[a-zA-Z0-9]|^\s*[$#>*•]\s|:\s*$)",
            normalized,
        ):
            # 仅去掉首尾多余空行，保留首行自身的缩进空格！
            return normalized.strip("\n")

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
    req: TextTranslateReq, db: Session = Depends(get_db)
) -> StreamingResponse:
    """
    面向「文本快译」页面的实时流式翻译接口（Server-Sent Events）：
    1. 自动匹配本地 SQLite/MySQL 术语库并注入 DeepSeek Prompt；
    2. 开启 DeepSeek `stream=True` 逐字吐出译文，前端几乎零等待；
    3. 结束时通过 `stream_options={"include_usage": True}` 返回真实 Token 消耗与花费。
    """
    from openai import OpenAI
    from glossary_engine import build_glossary_prompt_block, match_terms_in_text
    from paper_analyzer import calc_deepseek_cost_rmb

    # 保留首行缩进空格，仅去掉首尾空行，确保复制来的帮助文档行首位置不漂移
    raw_text = (req.text or "").replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    if not raw_text.strip():
        raise HTTPException(status_code=400, detail="待翻译文本不能为空")

    settings = load_settings(db)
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

    # 加载本地词库并按当前文本精准匹配命中术语
    all_terms = [r.to_dict() for r in db.query(GlossaryTermModel).all()]
    domain_terms = [
        t for t in all_terms if t.get("domain") in (req.domain, "通用 CS", "编程与开发")
    ]
    matched_terms = match_terms_in_text(effective_text, domain_terms or all_terms)
    glossary_block = build_glossary_prompt_block(matched_terms, max_items=30)

    # 技术文档模式：自动扫描出 CLI 命令、--flag 参数、函数/变量名并强约束大模型原样保留
    protected_tokens = (
        _extract_protected_code_tokens(effective_text) if req.preserveCodeAndCommands else []
    )
    source_line_count = len(effective_text.split("\n"))
    code_guard_block = ""
    if req.preserveCodeAndCommands:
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
    elif not req.cleanPdfLineBreaks:
        code_guard_block = (
            "\n【排版保留规则】\n"
            f"- 请保持与原文一致的 {source_line_count} 行结构、空行和缩进位置，不要把多行合并成一行。\n"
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

    # 计算本地缓存唯一指纹：同原文 + 同方向 + 同领域 + 同编程保护模式，命中则直接 0 花费返回！
    cache_key = hashlib.sha256(
        f"{direction}|{req.domain or '通用 CS'}|{int(req.preserveCodeAndCommands)}|{effective_text}".encode("utf-8")
    ).hexdigest()

    if not req.forceRefresh:
        cached = (
            db.query(TextTranslationCacheModel)
            .filter(TextTranslationCacheModel.cache_key == cache_key)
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
                        "model": "local-cache",
                    },
                }
                yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"

            return StreamingResponse(
                cache_event_generator(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
            )

    def event_generator():
        # 先发一条 meta 事件，让前端立刻点亮本次命中的本地词库标签 + 自动保护的命令/代码标识
        meta_payload = {
            "type": "meta",
            "direction": direction,
            "cleanedText": effective_text,
            "matchedTerms": matched_terms,
            "protectedTokens": protected_tokens,
            "fromCache": False,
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
                            .filter(TextTranslationCacheModel.cache_key == cache_key)
                            .first()
                        )
                        if existing_cache:
                            existing_cache.translated_text = full_translated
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
                    "model": model,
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
    q: str = "", limit: int = 100, db: Session = Depends(get_db)
) -> List[Dict[str, Any]]:
    """查询本地持久化的文本快译历史记录（点击可直接加载译文，不重新消耗 API）。"""
    query = db.query(TextTranslationCacheModel).order_by(
        TextTranslationCacheModel.last_used_at.desc()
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
    item_id: str, req: RenameReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """重命名某条本地文本快译历史记录，方便按自定义名称（如「git checkout 帮助」）快速查找。"""
    row = db.get(TextTranslationCacheModel, item_id)
    if not row:
        raise HTTPException(status_code=404, detail="缓存记录不存在")
    row.title = (req.title or "").strip()
    db.commit()
    db.refresh(row)
    return row.to_dict()


@app.delete("/api/translate/text/history/{item_id}")
def delete_text_translation_history(
    item_id: str, db: Session = Depends(get_db)
) -> Dict[str, bool]:
    row = db.get(TextTranslationCacheModel, item_id)
    if not row:
        raise HTTPException(status_code=404, detail="缓存记录不存在")
    db.delete(row)
    db.commit()
    return {"deleted": True}


@app.get("/api/cache/stats")
def get_cache_stats_api(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """查询本地缓存（文本快译记录 + PDF 译文文件）的条数与磁盘空间占用。"""
    return get_cache_stats(db)


@app.post("/api/cache/cleanup")
def cleanup_cache_api(
    req: CacheCleanupReq, db: Session = Depends(get_db)
) -> Dict[str, Any]:
    """手动触发清理过期缓存或清空全部文本快译缓存（永久保留费用统计账单）。"""
    return cleanup_expired_cache(
        db,
        clean_pdf=req.cleanExpiredPdf,
        clear_all_text=req.clearAllText,
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8765, reload=False)
