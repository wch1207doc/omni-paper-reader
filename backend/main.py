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
import io
import json
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import BackgroundTasks, Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import (
    GlossaryTermModel,
    TranslationTaskModel,
    get_db,
    init_db,
    load_settings,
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


class DeepSeekTestReq(BaseModel):
    deepseekApiKey: str
    deepseekBaseUrl: str = "https://api.deepseek.com"
    deepseekModel: str = "deepseek-chat"


class MysqlTestReq(BaseModel):
    mysqlHost: str = "127.0.0.1"
    mysqlPort: str = "3306"
    mysqlDatabase: str = "scholarflow"
    mysqlUser: str = "root"
    mysqlPassword: str = ""


# ==================== 1. 健康检查 ====================

@app.get("/api/health")
def health_check() -> Dict[str, str]:
    return {"status": "ok", "service": "scholarflow-backend"}


@app.get("/api/stats/costs")
def get_cost_summary(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    汇总所有历史任务的 DeepSeek API 花费（拆分「文献翻译」与「论文解析」两项，并统计今日花费），
    用于左侧边栏的实时费用总结卡片。
    """
    from datetime import datetime

    today_prefix = datetime.now().strftime("%Y-%m-%d")
    rows = db.query(TranslationTaskModel).all()

    translate_total = 0.0
    analysis_total = 0.0
    today_total = 0.0
    translated_count = 0
    analyzed_count = 0
    analysis_tokens = 0

    daily_map: Dict[str, Dict[str, Any]] = {}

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

        # 按自然日 YYYY-MM-DD 聚合每天的翻译花费、解析花费与处理篇数
        bucket = daily_map.setdefault(
            day_key,
            {
                "date": day_key,
                "translateCostRmb": 0.0,
                "analysisCostRmb": 0.0,
                "totalCostRmb": 0.0,
                "paperCount": 0,
            },
        )
        bucket["translateCostRmb"] = round(bucket["translateCostRmb"] + t_cost, 4)
        bucket["analysisCostRmb"] = round(bucket["analysisCostRmb"] + a_cost, 4)
        bucket["totalCostRmb"] = round(bucket["translateCostRmb"] + bucket["analysisCostRmb"], 4)
        if r.status == "completed" or r.analysis_status == "completed":
            bucket["paperCount"] += 1

    daily_stats = sorted(daily_map.values(), key=lambda x: x["date"], reverse=True)

    return {
        "totalCostRmb": round(translate_total + analysis_total, 4),
        "translateCostRmb": round(translate_total, 4),
        "analysisCostRmb": round(analysis_total, 4),
        "todayCostRmb": round(today_total, 4),
        "translatedCount": translated_count,
        "analyzedCount": analyzed_count,
        "analysisTokens": analysis_tokens,
        "dailyStats": daily_stats,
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
    return save_settings(db, payload)


@app.post("/api/settings/test-deepseek")
def test_deepseek_api(req: DeepSeekTestReq) -> Dict[str, Any]:
    ok, message, latency_ms = test_deepseek_connection(
        api_key=req.deepseekApiKey,
        base_url=req.deepseekBaseUrl,
        model=req.deepseekModel,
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
    if not Path(req.filePath).exists():
        raise HTTPException(status_code=400, detail="选中的本地 PDF 文件不存在")

    task = TranslationTaskModel(
        id=f"task-{uuid.uuid4().hex[:8]}",
        file_name=req.fileName,
        input_path=req.filePath,
        domain=req.domain,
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


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8765, reload=False)
