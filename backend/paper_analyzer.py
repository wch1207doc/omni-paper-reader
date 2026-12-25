"""
backend/paper_analyzer.py — 论文结构化深度解析 + CCF 2026 权威等级评定引擎

教学说明：
本模块参考了 GitHub 热门论文阅读项目（ChatPaper / gpt_academic / CCFrank4dblp）的核心思想，
并针对计算机专业做了两项关键强化：
1. **CCF 2026 本地权威硬匹配**：
   绝不让大模型靠记忆“盲猜”期刊/会议等级（大模型记忆往往停留在 2022 旧版，比如不知道 ICLR 2026 已升为 CCF-A），
   而是先提取论文出处（PDF 首页/页眉 + 可选 DBLP 标题检索），再与解析自《2026 年 CCF 官方目录》的
   `backend/data/ccf_2026.json`（681 条）做精确匹配，给出 100% 权威的：
   - 期刊/会议名称（全称 + 简称）
   - 类型（期刊 / 会议）
   - 所属 CCF 10 大类别
   - 2026 CCF 等级（CCF-A / CCF-B / CCF-C / 未收录）
2. **8 维度结构化论文精读**：
   用 PyMuPDF 抽取论文关键正文（自动跳过参考文献并按预算截取），由 DeepSeek 输出结构化 JSON，
   同时拼装成一份排版精美的 Markdown 报告（支持软件内阅读 + 一键导出到 Obsidian/Typora）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
import httpx
from openai import OpenAI

from database import DATA_DIR, OUTPUT_DIR

CCF_JSON_PATH = DATA_DIR / "ccf_2026.json"
_CCF_CACHE: Optional[List[Dict[str, Any]]] = None

# 常见会议简称别称映射（论文首页常写简称的变体）
_COMMON_VENUE_SYNONYMS: Dict[str, str] = {
    "nips": "NeurIPS",
    "ieee s&p": "S&P",
    "oakland": "S&P",
    "usenix security": "USENIX Security",
    "kdd": "SIGKDD",
    "ubicomp": "UbiComp",
    "acm mm": "ACM MM",
    "mm": "ACM MM",
    "ieee sp": "S&P",
    "the web conference": "WWW",
}


def load_ccf_catalog() -> List[Dict[str, Any]]:
    """懒加载本地 2026 CCF 目录 JSON（681 条），常驻内存实现毫秒级匹配。"""
    global _CCF_CACHE
    if _CCF_CACHE is None:
        if CCF_JSON_PATH.exists():
            _CCF_CACHE = json.loads(CCF_JSON_PATH.read_text(encoding="utf-8"))
        else:
            _CCF_CACHE = []
    return _CCF_CACHE


def _normalize_venue_str(text: str) -> str:
    """清洗期刊/会议名：去除年份、标点、多余空格，便于做精确与模糊匹配。"""
    s = (text or "").lower()
    # 去掉类似 2024 / '25 / (2023) / 1st / 38th 等届次和年份
    s = re.sub(r"\b(19|20)\d{2}\b", " ", s)
    s = re.sub(r"['’]\d{2}\b", " ", s)
    s = re.sub(r"\b\d+(st|nd|rd|th)\b", " ", s)
    s = re.sub(r"[^a-z0-9&\+\-\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def match_ccf_2026(
    candidates: List[str],
    dblp_slug: str = "",
) -> Optional[Dict[str, Any]]:
    """
    将候选期刊/会议名或 DBLP 标识与《2026 CCF 目录》进行多级精准匹配。
    匹配优先级：
      1. DBLP 唯一标识完全匹配（如 conf/iclr, journals/tifs）
      2. 全称或曾用名完全匹配 / 高覆盖包含匹配
      3. 简称完全匹配（对短于 3 字母的简称要求整串精确相等，避免误把正文里的 "AI" 匹配成 AI 期刊）
    """
    catalog = load_ccf_catalog()
    if not catalog:
        return None

    # 1. DBLP slug 精确匹配（最高置信度）
    if dblp_slug:
        slug_clean = dblp_slug.strip().lower()
        for item in catalog:
            if item.get("dblp_slug") and item["dblp_slug"].lower() == slug_clean:
                return item

    # 规范化候选列表并补充常见同义词
    norm_candidates: List[str] = []
    for raw in candidates:
        c = _normalize_venue_str(raw)
        if not c or "arxiv" in c or "preprint" in c:
            continue
        norm_candidates.append(c)
        if c in _COMMON_VENUE_SYNONYMS:
            norm_candidates.append(_normalize_venue_str(_COMMON_VENUE_SYNONYMS[c]))

    if not norm_candidates:
        return None

    # 2. 全称 / 曾用名精确匹配或包含匹配
    for c in norm_candidates:
        for item in catalog:
            full_norm = _normalize_venue_str(item.get("full_name", ""))
            aliases_norm = [_normalize_venue_str(a) for a in item.get("aliases", [])]
            if full_norm and (c == full_norm or (len(full_norm) >= 12 and full_norm in c)):
                return item
            for alias in aliases_norm:
                if alias and (c == alias or (len(alias) >= 10 and alias in c)):
                    return item

    # 3. 简称精确匹配或单词边界匹配
    for c in norm_candidates:
        for item in catalog:
            abbr_norm = _normalize_venue_str(item.get("abbr", ""))
            if not abbr_norm:
                continue
            if c == abbr_norm:
                return item
            # 3 字母及以上的简称支持词边界匹配（如 "published as a conference paper at iclr"）
            if len(abbr_norm) >= 3:
                if re.search(r"(?<!\w)" + re.escape(abbr_norm) + r"(?!\w)", c):
                    return item

    # 4. 针对 IEEE/ACM Transactions 常见缩写变体做核心词重合度匹配
    best_item: Optional[Dict[str, Any]] = None
    best_score = 0.0
    stop_words = {"the", "of", "on", "in", "and", "for", "a", "an", "proceedings", "conference", "international"}
    for c in norm_candidates:
        c_tokens = set(c.split()) - stop_words
        if len(c_tokens) < 3:
            continue
        for item in catalog:
            full_tokens = set(_normalize_venue_str(item.get("full_name", "")).split()) - stop_words
            if len(full_tokens) < 3:
                continue
            overlap = len(c_tokens & full_tokens)
            score = overlap / max(len(full_tokens), len(c_tokens))
            if score >= 0.80 and score > best_score:
                best_score = score
                best_item = item

    return best_item


def lookup_dblp_by_title(title: str) -> Tuple[str, str, str]:
    """
    通过 DBLP 免费公开 API 按论文标题查询正式发表出处（解决 arXiv 预印本 PDF 没写中了哪家顶会的问题）。
    返回：(venue_name, dblp_slug, year)，网络不可达或未命中时返回空元组，不阻塞主流程。
    """
    clean_title = re.sub(r"\s+", " ", (title or "").strip())
    if len(clean_title) < 12:
        return "", "", ""

    try:
        resp = httpx.get(
            "https://dblp.org/search/publ/api",
            params={"q": clean_title, "format": "json", "h": 5},
            timeout=5.0,
        )
        if resp.status_code != 200:
            return "", "", ""
        hits = resp.json().get("result", {}).get("hits", {}).get("hit", [])
        target_tokens = set(_normalize_venue_str(clean_title).split())

        for h in hits:
            info = h.get("info", {})
            hit_title = str(info.get("title", ""))
            hit_tokens = set(_normalize_venue_str(hit_title).split())
            if not hit_tokens or not target_tokens:
                continue
            # 标题相似度 >= 0.78 才认为是同一篇论文，防止张冠李戴
            sim = len(target_tokens & hit_tokens) / max(len(target_tokens), len(hit_tokens))
            if sim < 0.78:
                continue

            venue = str(info.get("venue", "")).strip()
            key = str(info.get("key", "")).strip()  # 如 conf/iclr/McMahanRT018
            year = str(info.get("year", "")).strip()

            # 跳过 CoRR (即 arXiv)，优先找正式期刊/会议版本
            if venue.lower() == "corr" or key.startswith("journals/corr/"):
                continue

            parts = key.split("/")
            slug = f"{parts[0]}/{parts[1]}" if len(parts) >= 2 else ""
            return venue, slug, year
    except Exception:
        return "", "", ""

    return "", "", ""


def _extract_paper_digest_text(pdf_path: str) -> Tuple[str, str]:
    """
    提取论文内容供 DeepSeek 做深度解析：
    - header_text: 第 1~2 页全文 + 页眉/页脚（用于精准识别期刊/会议出处、作者与年份）
    - body_text: 跳过 References 后的正文采样（控制在 ~17,000 字符内，兼顾完整度与低 Token 成本）
    """
    doc = fitz.open(pdf_path)
    try:
        total = len(doc)
        header_pages = [doc[i].get_text("text") for i in range(min(2, total))]
        header_text = "\n\n--- PAGE BREAK ---\n\n".join(header_pages)

        chunks: List[str] = []
        char_budget = 17000
        used = 0
        for i in range(total):
            page_txt = doc[i].get_text("text")
            # 遇到独立 References 章节截断，避免把参考文献列表塞给模型浪费 Token
            ref_m = re.search(r"(?im)^\s*(?:\d+\.?\s*)?(?:references|bibliography)\s*$", page_txt)
            if ref_m and i >= 2:
                page_txt = page_txt[: ref_m.start()]
                if page_txt.strip():
                    chunks.append(f"[Page {i + 1}]\n{page_txt.strip()}")
                break

            remaining = char_budget - used
            if remaining <= 0:
                break
            piece = page_txt[:remaining]
            chunks.append(f"[Page {i + 1}]\n{piece.strip()}")
            used += len(piece)

        return header_text, "\n\n".join(chunks)
    finally:
        doc.close()


def render_analysis_markdown(analysis: Dict[str, Any]) -> str:
    """把结构化解析 JSON 渲染为可直接导入 Obsidian / Typora 的精美 Markdown 文档。"""
    ccf = analysis.get("ccfRating", {})
    title = analysis.get("title") or "未命名论文"
    lines = [
        f"# {title}",
        "",
        "## 一、文献档案与 CCF 2026 等级评定",
        "",
        "| 项目 | 内容 |",
        "| :--- | :--- |",
        f"| **作者与单位** | {analysis.get('authors') or '未识别'} |",
        f"| **发表年份** | {analysis.get('year') or '未识别'} |",
        f"| **期刊 / 会议名称** | {ccf.get('venueName') or analysis.get('detectedVenue') or '未明确标注（可能为预印本）'} |",
        f"| **出版类型** | {ccf.get('venueType') or '未知'} |",
        f"| **所属 CCF 类别** | {ccf.get('category') or '未收录'} |",
        f"| **CCF 2026 等级** | **{ccf.get('rank') or '未收录'}**（{ccf.get('matchSource') or ''}） |",
        f"| **出版商** | {ccf.get('publisher') or '—'} |",
        f"| **代码仓库** | {analysis.get('codeUrl') or '文中未提供'} |",
        "",
        "## 二、一句话速览（TL;DR）",
        "",
        f"> {analysis.get('tldr') or ''}",
        "",
        "## 三、研究背景与核心痛点",
        "",
        analysis.get("motivation") or "",
        "",
        "## 四、核心创新点（Key Contributions）",
        "",
    ]

    for idx, c in enumerate(analysis.get("contributions") or [], start=1):
        lines.append(f"{idx}. {c}")

    lines.extend(
        [
            "",
            "## 五、核心方法与技术原理",
            "",
            analysis.get("methodology") or "",
            "",
        ]
    )

    formulas = analysis.get("keyFormulas") or []
    if formulas:
        lines.append("### 关键公式拆解")
        lines.append("")
        for f in formulas:
            lines.append(f"- **公式**：`{f.get('formula', '')}`")
            lines.append(f"  - **含义与作用**：{f.get('explanation', '')}")
        lines.append("")

    lines.extend(
        [
            "## 六、实验设计与核心结论",
            "",
            analysis.get("experiments") or "",
            "",
            "## 七、局限性与可改进方向（科研灵感）",
            "",
            analysis.get("limitations") or "",
            "",
            "## 八、核心概念与推荐延伸阅读",
            "",
        ]
    )

    for concept in analysis.get("keyConcepts") or []:
        lines.append(f"- **{concept.get('term', '')}**：{concept.get('desc', '')}")

    further = analysis.get("furtherReading") or []
    if further:
        lines.append("")
        lines.append("**推荐追读的关键前置文献：**")
        for ref in further:
            lines.append(f"- {ref}")

    return "\n".join(lines).strip() + "\n"


def calc_deepseek_cost_rmb(
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_hit_tokens: int = 0,
) -> float:
    """
    按各大模型公开阶梯单价（人民币 / 百万 Token）估算本次调用花费，兼容 DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / OpenAI：
    - deepseek-chat:     输入 ¥2/M（命中缓存 ¥0.2/M）、输出 ¥8/M
    - deepseek-reasoner: 输入 ¥4/M（命中缓存 ¥1.0/M）、输出 ¥16/M
    - qwen-turbo / mt:   输入 ¥0.3/M、输出 ¥0.6/M
    - qwen-plus:         输入 ¥0.8/M、输出 ¥2.0/M
    - qwen-max:          输入 ¥2.4/M、输出 ¥9.6/M
    - doubao-lite/flash: 输入 ¥0.3/M、输出 ¥0.6/M
    - doubao-pro/seed:   输入 ¥0.8/M、输出 ¥2.0/M
    - glm-4-flash:       免费（¥0）
    - glm-4-plus/air:    输入 ¥1.0/M、输出 ¥3.0/M
    - moonshot / kimi:   输入 ¥4.0/M、输出 ¥12.0/M
    - gpt-4o-mini:       输入 ¥1.1/M、输出 ¥4.4/M
    - gpt-4o / gpt-4.1:  输入 ¥18.0/M、输出 ¥72.0/M
    """
    m = (model or "").lower()
    if "glm-4-flash" in m:
        return 0.0
    if "reasoner" in m:
        in_miss_rate, in_hit_rate, out_rate = 4.0, 1.0, 16.0
    elif "qwen-turbo" in m or "qwen-mt-turbo" in m:
        in_miss_rate, in_hit_rate, out_rate = 0.3, 0.15, 0.6
    elif "qwen-max" in m:
        in_miss_rate, in_hit_rate, out_rate = 2.4, 1.2, 9.6
    elif "qwen" in m:
        in_miss_rate, in_hit_rate, out_rate = 0.8, 0.4, 2.0
    elif "doubao" in m and ("lite" in m or "flash" in m):
        in_miss_rate, in_hit_rate, out_rate = 0.3, 0.15, 0.6
    elif "doubao" in m or m.startswith("ep-"):
        in_miss_rate, in_hit_rate, out_rate = 0.8, 0.4, 2.0
    elif "glm" in m:
        in_miss_rate, in_hit_rate, out_rate = 1.0, 0.5, 3.0
    elif "moonshot" in m or "kimi" in m:
        in_miss_rate, in_hit_rate, out_rate = 4.0, 1.0, 12.0
    elif "gpt-4o-mini" in m or "gpt-4.1-mini" in m:
        in_miss_rate, in_hit_rate, out_rate = 1.1, 0.55, 4.4
    elif "gpt-4" in m:
        in_miss_rate, in_hit_rate, out_rate = 18.0, 9.0, 72.0
    else:
        in_miss_rate, in_hit_rate, out_rate = 2.0, 0.2, 8.0

    hit = max(0, min(cache_hit_tokens, input_tokens))
    miss = max(0, input_tokens - hit)
    cost = (miss * in_miss_rate + hit * in_hit_rate + output_tokens * out_rate) / 1_000_000.0
    return round(cost, 4)


def generate_paper_analysis(
    pdf_path: str,
    task_id: str,
    api_key: str,
    base_url: str,
    model: str,
    output_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    执行完整的论文深度解析 + CCF 2026 权威等级评定，并把 Markdown 报告保存到任务输出目录。
    """
    header_text, body_text = _extract_paper_digest_text(pdf_path)

    client = OpenAI(api_key=api_key.strip(), base_url=base_url.strip(), timeout=90.0)
    prompt = f"""你是一位顶会（NeurIPS / ICML / ICLR / IEEE S&P / CCS）资深审稿人与计算机科学博士生导师。
请深度阅读以下英文计算机论文内容，提取出最核心的学术要素，帮读者在几分钟内彻底吃透这篇论文。

请严格只返回一个合法的 JSON 对象（不要任何 Markdown 代码块以外的解释文字），字段如下：
{{
  "title": "论文的纯中文翻译标题（准确翻译自原文标题，不要在前面附带英文）",
  "titleEn": "纯英文原标题（用于学术库检索）",
  "authors": "主要作者与所属机构（简洁概括）",
  "year": "发表或挂网年份，如 2026",
  "detectedVenue": "从 PDF 页眉/页脚/首页版权栏识别出的期刊或会议全称；若仅标注 arXiv 请写 arXiv 预印本；若完全找不到请留空字符串",
  "venueAbbr": "期刊或会议英文简称（如 ICLR、TIFS、CCS、ACM ICAIF 等；无则留空）",
  "codeUrl": "文中出现的 GitHub/代码链接（无则留空）",
  "tldr": "2~3 句话精准总结：解决什么核心问题 + 提出了什么方法 + 取得了什么效果",
  "motivation": "用清晰通俗的中文讲清研究背景、现有方法的 2~3 个核心瓶颈/痛点",
  "contributions": ["核心创新点 1", "核心创新点 2", "核心创新点 3"],
  "methodology": "分步骤清晰拆解作者提出的框架/算法流程与模块协作方式，避免空泛套话",
  "keyFormulas": [
    {{"formula": "核心公式 1（纯文本或 LaTeX 表达）", "explanation": "用人话解释每个符号代表什么、为什么要这样设计"}}
  ],
  "experiments": "概括数据集、对比的 Baseline、核心评测指标、关键定量提升幅度，以及消融实验结论",
  "limitations": "客观指出论文的局限性、强假设、计算/通信开销问题，以及 2~3 个可供后续跟进发论文的改进思路",
  "keyConcepts": [
    {{"term": "核心专业术语", "desc": "一句话大白话解释"}}
  ],
  "furtherReading": ["值得顺藤摸瓜追读的关键前置工作或经典方法 1", "关键工作 2"]
}}

=== 论文前两页（含页眉页脚与元信息） ===
{header_text[:4000]}

=== 论文主体内容 ===
{body_text}
"""

    resp = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": prompt}],
        temperature=0.2,
    )
    raw_content = (resp.choices[0].message.content or "").strip()

    # 读取 DeepSeek API 返回的真实 Token 消耗并折算人民币花费
    usage_obj = getattr(resp, "usage", None)
    prompt_tokens = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
    completion_tokens = int(getattr(usage_obj, "completion_tokens", 0) or 0)
    cache_hit_tokens = int(getattr(usage_obj, "prompt_cache_hit_tokens", 0) or 0)
    analysis_cost_rmb = calc_deepseek_cost_rmb(
        model=model,
        input_tokens=prompt_tokens,
        output_tokens=completion_tokens,
        cache_hit_tokens=cache_hit_tokens,
    )

    # 容错提取最外层 JSON 对象
    json_match = re.search(r"\{[\s\S]*\}", raw_content)
    if not json_match:
        raise RuntimeError("DeepSeek 未返回有效的 JSON 格式解析结果")
    parsed: Dict[str, Any] = json.loads(json_match.group(0))
    parsed["usage"] = {
        "inputTokens": prompt_tokens,
        "outputTokens": completion_tokens,
        "cacheHitTokens": cache_hit_tokens,
        "costRmb": analysis_cost_rmb,
        "model": model,
    }

    # ==================== CCF 2026 本地权威硬匹配 ====================
    pdf_candidates = [
        str(parsed.get("detectedVenue") or ""),
        str(parsed.get("venueAbbr") or ""),
        # 同时把首页前 600 字符里的页眉行作为补充候选（如 "Published as a conference paper at ICLR 2018"）
        *[line.strip() for line in header_text[:800].splitlines() if 4 <= len(line.strip()) <= 140],
    ]

    ccf_hit = match_ccf_2026(pdf_candidates)
    match_source = "PDF 原文直接匹配 2026 CCF 目录"
    dblp_venue = ""
    dblp_year = ""

    # 如果 PDF 只是 arXiv 预印本或未直接命中，尝试用论文英文标题去 DBLP 查正式发表版本
    if ccf_hit is None:
        title_en = str(parsed.get("titleEn") or parsed.get("title") or "")
        dblp_venue, dblp_slug, dblp_year = lookup_dblp_by_title(title_en)
        if dblp_venue or dblp_slug:
            ccf_hit = match_ccf_2026([dblp_venue], dblp_slug=dblp_slug)
            if ccf_hit is not None:
                match_source = f"经 DBLP 检索正式发表于 {dblp_venue} ({dblp_year})，匹配 2026 CCF 目录"

    if ccf_hit is not None:
        venue_display = (
            f"{ccf_hit['abbr']} — {ccf_hit['full_name']}"
            if ccf_hit.get("abbr")
            else ccf_hit.get("full_name", "")
        )
        ccf_rating = {
            "rank": ccf_hit["rank"],
            "venueName": venue_display,
            "venueAbbr": ccf_hit.get("abbr") or "",
            "fullName": ccf_hit.get("full_name") or "",
            "venueType": ccf_hit.get("venue_type") or "会议/期刊",
            "category": ccf_hit.get("category") or "",
            "publisher": ccf_hit.get("publisher") or "",
            "dblpUrl": ccf_hit.get("dblp_url") or "",
            "matchSource": match_source,
            "catalogYear": 2026,
        }
        if dblp_year and not parsed.get("year"):
            parsed["year"] = dblp_year
    else:
        raw_venue = str(parsed.get("detectedVenue") or dblp_venue or "").strip()
        is_arxiv = "arxiv" in raw_venue.lower() or "arxiv:" in header_text[:1200].lower()
        ccf_rating = {
            "rank": "预印本" if is_arxiv and not raw_venue.lower().startswith(("ieee", "acm", "springer", "elsevier")) else "未收录",
            "venueName": raw_venue or ("arXiv 预印本" if is_arxiv else "未在文中识别出期刊/会议"),
            "venueAbbr": str(parsed.get("venueAbbr") or ""),
            "fullName": raw_venue,
            "venueType": "预印本" if is_arxiv and not raw_venue else "期刊 / 会议（非 CCF 目录）",
            "category": "未列入 2026 CCF 推荐目录",
            "publisher": "—",
            "dblpUrl": "",
            "matchSource": "已核对 2026 CCF 目录（681 条），未命中推荐列表",
            "catalogYear": 2026,
        }

    parsed["ccfRating"] = ccf_rating
    markdown_text = render_analysis_markdown(parsed)
    parsed["markdown"] = markdown_text

    # 同步把 Markdown 精读报告落盘到任务的输出目录（后续会自动归入中文名文件夹）
    task_out_dir = output_dir if output_dir is not None else (OUTPUT_DIR / task_id)
    task_out_dir.mkdir(parents=True, exist_ok=True)
    md_path = task_out_dir / "analysis.md"
    md_path.write_text(markdown_text, encoding="utf-8")
    parsed["markdownPath"] = str(md_path)

    return parsed
