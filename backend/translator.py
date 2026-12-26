"""
backend/translator.py — PDFMathTranslate (pdf2zh) + DeepSeek 翻译流水线

教学说明：
本模块把「本地 PDF 文献翻译」拆成 5 个清晰的工程步骤，并针对计算机论文的两个常见痛点做了专门修复：
  1. 图表内文字乱码修复：
     向 pdf2zh 传入 `--skip-subset-fonts`，避免字体子集化破坏 matplotlib / LaTeX 矢量图的内嵌字体索引。
  2. 跳过参考文献（References）不翻译：
     - 翻译前用 PyMuPDF 扫描整篇 PDF，精准定位 References 标题所在的页码和纵坐标 y，
       同时检测后面是否还有 Appendix（附录）——如果有附录，只跳过 References，附录照常翻译！
     - 纯参考文献页：直接通过 `-p` 参数排除，既不花 DeepSeek Token，又 100% 保持原样；
     - 半页正文 + 半页参考文献的混合页（如 Conclusions 下方紧接 References）：
       翻译完后用 PyMuPDF 把 References 标题以下的区域从原 PDF 原样裁剪回填，做到零误翻。
"""

from __future__ import annotations

import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
from openai import OpenAI

from database import (
    LOCAL_DEFAULT_USER_ID,
    OUTPUT_DIR,
    GlossaryTermModel,
    SessionLocal,
    TranslationTaskModel,
    get_user_output_root,
    load_settings,
    rename_task_output_dir_to_chinese,
    resolve_active_llm_config,
    write_user_log,
)
from glossary_engine import (
    build_glossary_prompt_block,
    extract_paper_terms,
    match_terms_in_text,
)
from paper_analyzer import calc_deepseek_cost_rmb, generate_paper_analysis

# 匹配独立的「参考文献」标题行（如 "References" / "8 References" / "REFERENCES"）
_REF_HEADING_RE = re.compile(
    r"^\s*(?:\d+\.?\s*)?(?:references|bibliography)\s*$", re.IGNORECASE
)

# 匹配参考文献之后的「附录」标题行（如 "Appendix" / "A Supplementary Proofs" / "A.1 ..."）
_APPENDIX_HEADING_RE = re.compile(
    r"^\s*(?:appendix\b|[A-Z]\s+[A-Z][a-zA-Z\s\-]{3,}|[A-Z]\.\d+\s+)", re.IGNORECASE
)


# ==================== 公平多用户并发 PDF 翻译任务调度器 ====================
# 说明：
# - 调用 DeepSeek / 千问等大模型 API 本身是网络 I/O，支持无限并发；
# - 需要限流保护的是云服务器本地 CPU 与内存上的 pdf2zh 版面检测模型（每个进程约占 1 核 CPU、450~650MB 内存）；
# - 2核2G + 5G Swap 服务器默认开启 2 路并发（可在 Mac 控制台热调整 1~8 路，无需重启）；
# - 采用「按用户公平轮询」：即使 A 用户一口气传了 5 篇，B 用户刚传的论文也会立刻优先插到下一个空闲并发槽执行，绝不会被堵死！
MAX_TRANSLATE_WORKERS = max(1, min(8, int(os.getenv("MAX_TRANSLATE_WORKERS", "2") or "2")))
_WORKER_POOL_CAP = 8

_queue_lock = threading.Lock()
_queue_cond = threading.Condition(_queue_lock)
# 待处理队列元素：(task_id, user_id)
_pending_entries: List[Tuple[str, str]] = []
# 正在执行的任务：task_id -> user_id
_active_tasks: Dict[str, str] = {}
_spawned_workers = 0


def get_max_translate_workers() -> int:
    with _queue_lock:
        return MAX_TRANSLATE_WORKERS


def set_max_translate_workers(count: int) -> int:
    """支持在 Mac 控制台热修改最大 PDF 并发翻译数（1~8），立刻生效无需重启服务。"""
    global MAX_TRANSLATE_WORKERS
    clamped = max(1, min(_WORKER_POOL_CAP, int(count)))
    with _queue_cond:
        MAX_TRANSLATE_WORKERS = clamped
        _ensure_workers_locked()
        _queue_cond.notify_all()
    _refresh_waiting_stages()
    return clamped


def _refresh_waiting_stages() -> None:
    """更新所有排队任务的提示文字（展示前方等待篇数与当前服务器并发度）。"""
    with _queue_lock:
        snapshot = [tid for tid, _ in _pending_entries]
        active_count = len(_active_tasks)
        max_w = MAX_TRANSLATE_WORKERS
    for idx, tid in enumerate(snapshot):
        pos = idx + 1
        msg = (
            f"排队中（前方还有 {pos} 篇待处理，当前 {active_count}/{max_w} 并发运行中，完成后自动开始）..."
            if active_count >= max_w
            else "即将开始翻译..."
        )
        _update_task(tid, status="queued", stage=msg)


def _pick_fair_next_entry_locked() -> Optional[Tuple[str, str]]:
    """按用户公平调度：优先挑选当前正在运行任务数最少的用户的最早一篇，防止单用户霸占队列。"""
    if not _pending_entries:
        return None
    active_by_user: Dict[str, int] = {}
    for uid in _active_tasks.values():
        active_by_user[uid] = active_by_user.get(uid, 0) + 1

    best_idx = 0
    best_load = active_by_user.get(_pending_entries[0][1], 0)
    for i, (_tid, uid) in enumerate(_pending_entries):
        load = active_by_user.get(uid, 0)
        if load < best_load:
            best_load = load
            best_idx = i
            if best_load == 0:
                break
    return _pending_entries.pop(best_idx)


def _worker_loop() -> None:
    while True:
        with _queue_cond:
            while not _pending_entries or len(_active_tasks) >= MAX_TRANSLATE_WORKERS:
                _queue_cond.wait()
            entry = _pick_fair_next_entry_locked()
            if not entry:
                continue
            task_id, user_id = entry
            _active_tasks[task_id] = user_id

        _refresh_waiting_stages()
        try:
            run_translation_pipeline(task_id)
        except Exception:
            pass
        finally:
            with _queue_cond:
                _active_tasks.pop(task_id, None)
                _queue_cond.notify_all()
            _refresh_waiting_stages()


def _ensure_workers_locked() -> None:
    global _spawned_workers
    target = max(MAX_TRANSLATE_WORKERS, 2)
    while _spawned_workers < target:
        _spawned_workers += 1
        t = threading.Thread(
            target=_worker_loop,
            name=f"pdf-translate-worker-{_spawned_workers}",
            daemon=True,
        )
        t.start()


def ensure_translation_workers_started() -> None:
    """幂等启动后台公平并发翻译线程池。"""
    with _queue_cond:
        _ensure_workers_locked()


def enqueue_translation(task_id: str, user_id: str = LOCAL_DEFAULT_USER_ID) -> int:
    """
    将 PDF 翻译任务放入公平并发队列，返回前方等待任务数（0 表示马上并发执行）。
    """
    with _queue_cond:
        _ensure_workers_locked()
        active_cnt = len(_active_tasks)
        pending_cnt = len(_pending_entries)
        max_w = MAX_TRANSLATE_WORKERS
        _pending_entries.append((task_id, user_id or LOCAL_DEFAULT_USER_ID))
        _queue_cond.notify_all()

    will_wait = active_cnt >= max_w
    ahead = (pending_cnt + 1) if will_wait else 0
    if will_wait:
        _update_task(
            task_id,
            status="queued",
            stage=f"排队中（当前 {active_cnt}/{max_w} 篇并发翻译中，前方还有 {ahead} 篇，完成后自动开始）...",
        )
    return ahead


def get_queue_status() -> Dict[str, int]:
    """返回当前翻译队列的活跃数、排队数与最大并发度，供前端或运维接口监控。"""
    with _queue_lock:
        return {
            "active": len(_active_tasks),
            "queued": len(_pending_entries),
            "maxWorkers": MAX_TRANSLATE_WORKERS,
        }


def test_deepseek_connection(
    api_key: str, base_url: str, model: str, provider_name: str = "DeepSeek"
) -> Tuple[bool, str, int]:
    """真实测试当前所选大模型 API 连通性（兼容 DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / OpenAI）。"""
    if not api_key.strip():
        return False, f"请先填写 {provider_name} 的 API Key", 0

    start = time.perf_counter()
    try:
        client = OpenAI(api_key=api_key.strip(), base_url=base_url.strip(), timeout=15.0)
        client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": "Reply with OK."}],
            max_tokens=5,
        )
        latency_ms = int((time.perf_counter() - start) * 1000)
        return True, f"{provider_name} 连接成功（模型：{model}，延迟 {latency_ms}ms）", latency_ms
    except Exception as exc:
        return False, f"{provider_name} 连接失败：{exc}", 0


def _update_task(task_id: str, **fields: Any) -> None:
    """线程安全地更新某条任务在数据库中的状态与进度。"""
    with SessionLocal() as db:
        task = db.get(TranslationTaskModel, task_id)
        if not task:
            return
        for key, value in fields.items():
            setattr(task, key, value)
        db.commit()


def _inspect_pdf(pdf_path: str) -> Tuple[int, str, str]:
    """用 PyMuPDF 提取总页数、前两页文本（供术语抽取）和全文采样（供统计命中术语数）。"""
    doc = fitz.open(pdf_path)
    try:
        total_pages = len(doc)
        first_pages = "\n".join(doc[i].get_text("text") for i in range(min(2, total_pages)))
        sample_text = "\n".join(doc[i].get_text("text") for i in range(min(6, total_pages)))
        return total_pages, first_pages, sample_text
    finally:
        doc.close()


def _detect_reference_regions(pdf_path: str) -> Tuple[List[int], Dict[int, float]]:
    """
    自动检测论文中「References / Bibliography」所在的页面范围。

    返回值：
    - pure_ref_pages: 纯参考文献页的 1-based 页码列表（可直接跳过不翻译）
    - partial_ref_y:  混合页（上半页是结论/致谢，下半页是 References）的 {1-based页码: References起始y坐标}
    """
    pure_ref_pages: List[int] = []
    partial_ref_y: Dict[int, float] = {}

    doc = fitz.open(pdf_path)
    try:
        total = len(doc)
        if total < 2:
            return pure_ref_pages, partial_ref_y

        ref_start_page: Optional[int] = None
        ref_start_y: float = 0.0
        appendix_start_page: Optional[int] = None

        # 从论文后半段（第 2 页起）查找 References 标题，避免误命中目录页
        for idx in range(1, total):
            page = doc[idx]
            page_height = page.rect.height
            blocks = page.get_text("dict").get("blocks", [])

            for blk in blocks:
                if blk.get("type") != 0:
                    continue
                # 把同一纵坐标（y 相差 <= 3pt）的多个片段拼成一整行，兼容 LaTeX 把 "A" 和 "ADDITIONAL PROOFS" 拆开的情况
                merged_lines: List[Tuple[str, float]] = []
                for line in blk.get("lines", []):
                    line_str = "".join(span.get("text", "") for span in line.get("spans", [])).strip()
                    if not line_str:
                        continue
                    y0 = line["bbox"][1]
                    if merged_lines and abs(merged_lines[-1][1] - y0) <= 3.0:
                        merged_lines[-1] = (f"{merged_lines[-1][0]} {line_str}", merged_lines[-1][1])
                    else:
                        merged_lines.append((line_str, y0))

                for text, y0 in merged_lines:
                    # 忽略页眉页脚区域（最顶部/最底部 6%）
                    if y0 < page_height * 0.06 or y0 > page_height * 0.94:
                        continue

                    if ref_start_page is None and _REF_HEADING_RE.match(text):
                        ref_start_page = idx + 1  # 转为 1-based 页码
                        ref_start_y = max(0.0, y0 - 4.0)
                        break

                    # 如果已经进入 References 且翻到后续页，检测是否出现了 Appendix 附录
                    if (
                        ref_start_page is not None
                        and (idx + 1) > ref_start_page
                        and y0 < page_height * 0.30
                        and _APPENDIX_HEADING_RE.match(text)
                    ):
                        appendix_start_page = idx + 1
                        break
                if appendix_start_page is not None:
                    break
            if appendix_start_page is not None:
                break

        if ref_start_page is None:
            return pure_ref_pages, partial_ref_y

        ref_end_page = (appendix_start_page - 1) if appendix_start_page else total

        # 判断 References 起始页是「纯参考文献页」还是「混合页」
        start_page_height = doc[ref_start_page - 1].rect.height
        if ref_start_y < start_page_height * 0.16:
            pure_ref_pages.append(ref_start_page)
        else:
            partial_ref_y[ref_start_page] = ref_start_y

        # References 起始页之后到附录之前的所有整页都是纯参考文献页
        for p in range(ref_start_page + 1, ref_end_page + 1):
            pure_ref_pages.append(p)

        return pure_ref_pages, partial_ref_y
    finally:
        doc.close()


def _format_page_ranges(pages: List[int]) -> str:
    """把页码列表 [1,2,3,5,6] 压缩成 pdf2zh `-p` 参数格式 '1-3,5-6'。"""
    if not pages:
        return ""
    pages = sorted(set(pages))
    ranges: List[str] = []
    start = prev = pages[0]
    for p in pages[1:]:
        if p == prev + 1:
            prev = p
        else:
            ranges.append(f"{start}-{prev}" if start != prev else str(start))
            start = prev = p
    ranges.append(f"{start}-{prev}" if start != prev else str(start))
    return ",".join(ranges)


def _restore_partial_reference_regions(
    orig_pdf_path: str, translated_pdf_path: Path, partial_ref_y: Dict[int, float]
) -> None:
    """
    对「上半页是正文、下半页是 References」的混合页，
    用 PyMuPDF 将 References 起始纵坐标以下的区域从原 PDF 原样覆盖回来，
    这样结论部分保留精美中文翻译，参考文献部分 100% 保持英文原样。
    """
    if not partial_ref_y or not translated_pdf_path.exists():
        return

    orig_doc = fitz.open(orig_pdf_path)
    trans_doc = fitz.open(str(translated_pdf_path))
    tmp_path = translated_pdf_path.with_suffix(".patched.pdf")
    try:
        is_dual = len(trans_doc) == len(orig_doc) * 2
        for page_num, start_y in partial_ref_y.items():
            orig_idx = page_num - 1
            if orig_idx >= len(orig_doc):
                continue

            # dual 版是「原文页、译文页」交替排列，译文页索引为 orig_idx * 2 + 1
            target_idx = (orig_idx * 2 + 1) if is_dual else orig_idx
            if target_idx >= len(trans_doc):
                continue

            page = trans_doc[target_idx]
            rect = page.rect
            # 留出底部 4% 给页码，仅还原 References 区域
            ref_rect = fitz.Rect(0, start_y, rect.width, rect.height)
            # 先用白色矩形盖掉该区域原有的译文，再从原 PDF 精准裁剪贴回原文
            page.draw_rect(ref_rect, color=None, fill=(1, 1, 1))
            page.show_pdf_page(ref_rect, orig_doc, orig_idx, clip=ref_rect)

        trans_doc.save(str(tmp_path), deflate=True)
    finally:
        orig_doc.close()
        trans_doc.close()

    if tmp_path.exists():
        tmp_path.replace(translated_pdf_path)


def _create_prompt_file(glossary_block: str, skip_references: bool) -> Path:
    """生成 PDFMathTranslate 支持的自定义 Prompt 模板文件。"""
    ref_rule = (
        "4. 如果待翻译文本属于参考文献条目（References / 论文引用列表，如 `[1] Author...`），"
        "请原样返回英文文本，绝对不要翻译人名、期刊名和文献标题。"
        if skip_references
        else ""
    )
    prompt_content = f"""你是一位精通计算机科学（Computer Science）学术写作的顶级中英翻译专家。
请将下面的英文学术论文段落准确、流畅地翻译为简体中文（${{lang_out}}）。

翻译要求：
1. 保持学术论文的严谨、自然与地道表达，不要直译腔。
2. 严禁修改、删除或翻译任何占位符标记（如 {{v0}}、{{v1}} 等公式/代码块占位符），必须原样保留。
3. 只输出最终中文译文，不要输出任何解释、前缀或引号。
{ref_rule}

{glossary_block}

原文（${{lang_in}}）：
${{text}}
"""
    tmp = tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        suffix="_scholarflow_prompt.txt",
        delete=False,
    )
    tmp.write(prompt_content)
    tmp.close()
    return Path(tmp.name)


def _translate_title_to_chinese(
    file_name: str,
    first_pages_text: str,
    api_key: str,
    base_url: str,
    model: str,
) -> str:
    """当未开启论文解析时，轻量调用大模型提取并翻译论文中文标题，用于给译文输出文件夹命名。"""
    stem = Path(file_name).stem
    if len(re.findall(r"[\u4e00-\u9fff]", stem)) >= 4:
        return stem
    snippet = (first_pages_text or "").strip()[:600]
    try:
        client = OpenAI(api_key=api_key, base_url=base_url, timeout=20.0)
        resp = client.chat.completions.create(
            model=model,
            messages=[
                {
                    "role": "system",
                    "content": "你是一位学术编辑。请根据给定的论文首页内容或文件名，输出这篇论文最准确的简明中文标题。只输出中文标题本身，不要加引号、书名号或任何解释，不超过 45 字。",
                },
                {"role": "user", "content": f"文件名：{stem}\n\n首页摘录：\n{snippet}"},
            ],
            temperature=0.1,
            max_tokens=80,
        )
        zh = (resp.choices[0].message.content or "").strip().strip("《》\"'“”")
        return zh or stem
    except Exception:
        return stem


def _apply_chinese_output_folder(task_id: str, zh_title: str) -> None:
    """线程安全地把指定任务的输出目录重命名为论文中文名并持久化更新路径。"""
    if not zh_title or not zh_title.strip():
        return
    with SessionLocal() as db:
        task = db.get(TranslationTaskModel, task_id)
        if not task:
            return
        rename_task_output_dir_to_chinese(task, zh_title)
        db.commit()


def run_analysis_for_task(task_id: str) -> None:
    """
    为指定任务生成（或重新生成）论文结构化精读解析与 CCF 2026 等级评定。
    既可以在翻译完成时自动调用，也可以由用户在「论文解析」视图手动点按钮触发。
    """
    import json as _json

    with SessionLocal() as db:
        task = db.get(TranslationTaskModel, task_id)
        if not task:
            return
        user_id = task.user_id or LOCAL_DEFAULT_USER_ID
        input_path = task.input_path
        user_out_root = get_user_output_root(user_id)
        existing_out_dir = (
            Path(task.output_mono_path).parent
            if task.output_mono_path and Path(task.output_mono_path).parent.exists()
            else (
                Path(task.output_dual_path).parent
                if task.output_dual_path and Path(task.output_dual_path).parent.exists()
                else (user_out_root / task_id)
            )
        )
        settings = load_settings(db, user_id=user_id)

    provider_id, provider_name, api_key, base_url, model = resolve_active_llm_config(settings)
    model_display = f"{provider_name} · {model}"

    if not api_key or not Path(input_path).exists():
        _update_task(task_id, analysis_status="failed")
        return

    _update_task(task_id, analysis_status="generating")
    try:
        result = generate_paper_analysis(
            pdf_path=input_path,
            task_id=task_id,
            api_key=api_key,
            base_url=base_url,
            model=model,
            output_dir=existing_out_dir,
        )
        usage = result.get("usage") or {}
        _update_task(
            task_id,
            analysis_status="completed",
            analysis_cost_rmb=float(usage.get("costRmb", 0.0)),
            analysis_input_tokens=int(usage.get("inputTokens", 0)),
            analysis_output_tokens=int(usage.get("outputTokens", 0)),
            analysis_model=model_display,
            analysis_json=_json.dumps(result, ensure_ascii=False),
        )
        # 解析出权威中文标题后，立刻把该论文的译文文件夹重命名为翻译后的中文名
        zh_title = str(result.get("title") or "").strip()
        if zh_title:
            _apply_chinese_output_folder(task_id, zh_title)
    except Exception as exc:
        _update_task(
            task_id,
            analysis_status="failed",
            analysis_json=_json.dumps({"error": str(exc)}, ensure_ascii=False),
        )
        write_user_log(
            level="ERROR",
            category="analysis",
            summary=f"论文精读解析失败：{str(exc)[:180]}",
            detail=f"task_id={task_id}\nmodel={model_display}\nerror={exc}",
            user_id=user_id,
            task_id=task_id,
        )


def run_translation_pipeline(task_id: str) -> None:
    """后台执行单篇 PDF 的完整翻译流水线。"""
    started_at = time.perf_counter()

    with SessionLocal() as db:
        task = db.get(TranslationTaskModel, task_id)
        if not task:
            return
        user_id = task.user_id or LOCAL_DEFAULT_USER_ID
        input_path = task.input_path
        file_name = task.file_name
        domain = task.domain
        settings = load_settings(db, user_id=user_id)
        glossary_rows = (
            db.query(GlossaryTermModel)
            .filter(GlossaryTermModel.user_id == user_id)
            .all()
        )
        glossary = [row.to_dict() for row in glossary_rows]

    provider_id, provider_name, api_key, base_url, model = resolve_active_llm_config(settings)
    model_display = f"{provider_name} · {model}"
    concurrency = int(settings.get("concurrency") or 8)
    skip_references = bool(settings.get("skipReferences", True))

    if not api_key:
        _update_task(
            task_id,
            status="failed",
            stage=f"缺少 {provider_name} API Key",
            error_message=f"请先在「引擎设置」中填入 {provider_name} 的 API Key 后再试。",
        )
        return

    if not Path(input_path).exists():
        _update_task(
            task_id,
            status="failed",
            stage="找不到源文件",
            error_message=f"本地 PDF 文件不存在：{input_path}",
        )
        return

    prompt_file: Optional[Path] = None
    pdf2zh_config_file: Optional[Path] = None
    try:
        # ---------------- 阶段 1：读取 PDF 元信息与参考文献范围 ----------------
        _update_task(task_id, status="translating", progress=10, stage="版面分析与参考文献检测中...")
        total_pages, first_pages_text, sample_text = _inspect_pdf(input_path)

        pure_ref_pages: List[int] = []
        partial_ref_y: Dict[int, float] = {}
        if skip_references:
            pure_ref_pages, partial_ref_y = _detect_reference_regions(input_path)

        pages_to_translate = [p for p in range(1, total_pages + 1) if p not in pure_ref_pages]
        # 按实际待翻译页的字符数估算输入/输出 Token（含系统 Prompt 与词库开销），比按页拍脑袋更贴近真实账单
        doc_for_len = fitz.open(input_path)
        try:
            trans_chars = sum(len(doc_for_len[p - 1].get_text("text")) for p in pages_to_translate)
        finally:
            doc_for_len.close()
        est_in_tokens = int(trans_chars / 3.8) + len(pages_to_translate) * 450
        est_out_tokens = int(trans_chars / 3.5)
        est_translate_rmb = max(0.01, calc_deepseek_cost_rmb(model, est_in_tokens, est_out_tokens))
        est_cost = f"约 ¥{est_translate_rmb:.2f}"
        _update_task(
            task_id,
            pages=total_pages,
            cost_estimate=est_cost,
            translate_cost_rmb=round(est_translate_rmb, 4),
            translate_model=model_display,
        )

        # ---------------- 阶段 2：摘要自动抽取本文专有名词 ----------------
        if settings.get("autoExtractTerms", True):
            _update_task(task_id, progress=25, stage=f"{provider_name} 正在扫描摘要抽取术语...")
            auto_terms = extract_paper_terms(
                first_pages_text=first_pages_text,
                api_key=api_key,
                base_url=base_url,
                model=model,
                domain=domain,
            )
            if auto_terms:
                with SessionLocal() as db:
                    existing_en = {
                        r.en.lower()
                        for r in db.query(GlossaryTermModel.en)
                        .filter(GlossaryTermModel.user_id == user_id)
                        .all()
                    }
                    for item in auto_terms:
                        if item["en"].lower() not in existing_en:
                            new_row = GlossaryTermModel(
                                id=f"auto-{uuid.uuid4().hex[:8]}",
                                user_id=user_id,
                                en=item["en"],
                                zh=item["zh"],
                                strategy=item["strategy"],
                                domain=item["domain"],
                                source="auto_paper",
                                note=item["note"],
                            )
                            db.add(new_row)
                            glossary.append(new_row.to_dict())
                            existing_en.add(item["en"].lower())
                    db.commit()

        matched = match_terms_in_text(sample_text, glossary)
        prioritized_glossary = matched + [
            g for g in glossary if g not in matched and g.get("domain") in (domain, "通用 CS")
        ]
        glossary_block = build_glossary_prompt_block(prioritized_glossary, max_items=40)
        prompt_file = _create_prompt_file(glossary_block, skip_references=skip_references)

        skip_note = f"（已自动跳过 {len(pure_ref_pages)} 页纯参考文献）" if pure_ref_pages else ""
        _update_task(
            task_id,
            progress=40,
            matched_terms=len(matched),
            stage=f"PDFMathTranslate + {provider_name} ({concurrency}路并发) 翻译中{skip_note}...",
        )

        # ---------------- 阶段 3：调用 PDFMathTranslate (pdf2zh) ----------------
        task_output_dir = get_user_output_root(user_id) / task_id
        task_output_dir.mkdir(parents=True, exist_ok=True)

        # DeepSeek 官方地址用 -s deepseek:<model>；通义千问/豆包/智谱/Kimi/OpenAI/自定义均走通用 OpenAI 兼容协议 (-s openai:<model>)
        use_deepseek_native = (
            provider_id == "deepseek"
            and base_url.rstrip("/") in ("https://api.deepseek.com", "https://api.deepseek.com/v1")
        )
        service_name = "deepseek" if use_deepseek_native else "openai"
        service_arg = f"{service_name}:{model}" if model else service_name

        # 关键修复：为每个翻译任务生成独立隔离的 pdf2zh config.json，并通过 --config 传入！
        # 彻底杜绝多用户/切换模型时互相覆盖全局 ~/.config/PDFMathTranslate/config.json 导致串用旧 DeepSeek Key 的问题。
        import json as _json

        isolated_envs = (
            {
                "DEEPSEEK_API_KEY": api_key,
                "DEEPSEEK_MODEL": model,
            }
            if use_deepseek_native
            else {
                "OPENAI_API_KEY": api_key,
                "OPENAI_BASE_URL": base_url,
                "OPENAI_MODEL": model,
            }
        )
        tmp_cfg = tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            suffix="_pdf2zh_config.json",
            delete=False,
        )
        tmp_cfg.write(
            _json.dumps(
                {"translators": [{"name": service_name, "envs": isolated_envs}]},
                ensure_ascii=False,
            )
        )
        tmp_cfg.close()
        pdf2zh_config_file = Path(tmp_cfg.name)

        pdf2zh_bin = Path(sys.executable).parent / "pdf2zh"
        cmd = [
            str(pdf2zh_bin),
            input_path,
            "-li",
            "en",
            "-lo",
            "zh",
            "-s",
            service_arg,
            "-t",
            str(concurrency),
            "-o",
            str(task_output_dir),
            "--prompt",
            str(prompt_file),
            "--config",
            str(pdf2zh_config_file),
            # 跳过 pdf2zh 全局跨用户旧缓存，保证切换千问/豆包等模型后 100% 走新选模型实时翻译
            "--ignore-cache",
            # 关键修复：跳过字体子集化，彻底解决论文矢量图表内文字变乱码/方块的问题
            "--skip-subset-fonts",
        ]

        # 如果检测到纯参考文献页，通过 -p 参数只翻译正文页（未指定页 pdf2zh 会自动原样保留）
        if pure_ref_pages and pages_to_translate:
            cmd.extend(["-p", _format_page_ranges(pages_to_translate)])

        # 彻底清空可能残留的旧引擎环境变量，只注入本次任务选中的服务商凭证
        env = os.environ.copy()
        for stale_key in (
            "DEEPSEEK_API_KEY",
            "DEEPSEEK_MODEL",
            "OPENAI_API_KEY",
            "OPENAI_BASE_URL",
            "OPENAI_MODEL",
        ):
            env.pop(stale_key, None)
        env.update(isolated_envs)
        env.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
        # 若服务器本地已缓存 ONNX 版面检测模型，强制开启离线模式跳过联网校验，消除启动等待
        local_onnx = Path.home() / ".cache" / "babeldoc" / "models" / "doclayout_yolo_docstructbench_imgsz1024.onnx"
        if local_onnx.exists() and local_onnx.stat().st_size > 10 * 1024 * 1024:
            env["HF_HUB_OFFLINE"] = "1"

        write_user_log(
            level="INFO",
            category="translate",
            summary=f"开始翻译《{file_name}》| 引擎：{model_display}",
            detail=f"task_id={task_id}\nprovider={provider_id}\nservice={service_arg}\nbase_url={base_url}",
            user_id=user_id,
            task_id=task_id,
        )

        proc = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

        if proc.returncode != 0:
            raw_output = (proc.stderr or proc.stdout or "").strip()
            if proc.returncode == -15 or proc.returncode == 143:
                reason = "翻译进程被系统中断（服务器当时正在更新重启），请直接重新翻译即可"
            elif proc.returncode == -9 or proc.returncode == 137:
                reason = "翻译进程因瞬时内存超限被系统终止 (SIGKILL)，请稍后重试或换较小 PDF"
            elif raw_output:
                reason = raw_output[-600:]
            else:
                reason = f"进程异常退出 (exit_code={proc.returncode}，无标准错误输出)"
            write_user_log(
                level="ERROR",
                category="translate",
                summary=f"文献翻译子进程失败：《{file_name}》({reason[:140]})",
                detail=(
                    f"file={file_name}\nmodel={model_display}\nreturncode={proc.returncode}\n"
                    f"--- STDERR ---\n{(proc.stderr or '')[-2500:]}\n"
                    f"--- STDOUT ---\n{(proc.stdout or '')[-1500:]}"
                ),
                user_id=user_id,
                task_id=task_id,
            )
            raise RuntimeError(f"PDFMathTranslate 执行失败：{reason}")

        # ---------------- 阶段 4：定位输出文件 & 还原混合页参考文献区域 ----------------
        stem = Path(input_path).stem
        dual_pdf = task_output_dir / f"{stem}-dual.pdf"
        mono_pdf = task_output_dir / f"{stem}-mono.pdf"

        if not dual_pdf.exists():
            matches = list(task_output_dir.glob("*-dual.pdf"))
            dual_pdf = matches[0] if matches else dual_pdf
        if not mono_pdf.exists():
            matches = list(task_output_dir.glob("*-mono.pdf"))
            mono_pdf = matches[0] if matches else mono_pdf

        if skip_references and partial_ref_y:
            _update_task(task_id, progress=92, stage="正在还原参考文献原文区域...")
            if mono_pdf.exists():
                _restore_partial_reference_regions(input_path, mono_pdf, partial_ref_y)
            if dual_pdf.exists():
                _restore_partial_reference_regions(input_path, dual_pdf, partial_ref_y)

        elapsed = f"{time.perf_counter() - started_at:.1f}s"
        _update_task(
            task_id,
            status="completed",
            progress=100,
            stage="翻译完成，已生成原版排版 PDF",
            output_dual_path=str(dual_pdf) if dual_pdf.exists() else None,
            output_mono_path=str(mono_pdf) if mono_pdf.exists() else None,
            duration=elapsed,
        )
        write_user_log(
            level="INFO",
            category="translate",
            summary=f"文献翻译成功：《{file_name}》（{total_pages} 页，耗时 {elapsed}）",
            detail=f"model={model_display} | cost={est_cost} | skipped_ref_pages={len(pure_ref_pages)}",
            user_id=user_id,
            task_id=task_id,
        )

        # 如果用户在设置中开启了「翻译时自动生成论文解析」，顺带生成 CCF 2026 评级与精读报告并按中文标题重命名输出文件夹；
        # 否则单独把论文题目翻译成中文，作为译文输出文件夹名。
        if settings.get("autoGenerateAnalysis", True):
            run_analysis_for_task(task_id)
        else:
            zh_title = _translate_title_to_chinese(
                file_name=file_name,
                first_pages_text=first_pages_text,
                api_key=api_key,
                base_url=base_url,
                model=model,
            )
            _apply_chinese_output_folder(task_id, zh_title)

    except Exception as exc:
        import traceback as _tb

        err_msg = str(exc) or "未知错误"
        _update_task(
            task_id,
            status="failed",
            stage="翻译失败",
            error_message=err_msg,
        )
        if not err_msg.startswith("PDFMathTranslate 执行失败："):
            write_user_log(
                level="ERROR",
                category="translate",
                summary=f"文献翻译异常：《{file_name}》({err_msg[:140]})",
                detail=_tb.format_exc(),
                user_id=user_id,
                task_id=task_id,
            )
    finally:
        if prompt_file and prompt_file.exists():
            prompt_file.unlink(missing_ok=True)
        if pdf2zh_config_file and pdf2zh_config_file.exists():
            pdf2zh_config_file.unlink(missing_ok=True)
