"""
backend/glossary_engine.py — 本地词库匹配与 DeepSeek 术语自动抽取引擎

教学说明：
为什么传统机器翻译翻计算机论文总是怪怪的？因为没有“术语约束”。
本模块实现了两项核心技巧：
1. 段落级术语匹配 (match_terms_in_text)：
   利用正则词边界 `\\b` 忽略大小写匹配当前文本命中的术语，只把命中的那几条塞进 Prompt，
   既大幅节省 API Token，又避免无关术语干扰大模型。
2. 论文摘要自动术语抽取 (extract_paper_terms)：
   翻译整篇论文前，先用 PyMuPDF 抽出前 2 页文本发给 DeepSeek，让它以严格 JSON 格式
   找出本文特有的模型名、缩写、模块名（比如 LoRA、MoE、RoPE），自动加入临时词库。
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List

from openai import OpenAI


def match_terms_in_text(text: str, glossary: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """找出某段英文文本中实际命中的本地术语列表。"""
    if not text or not glossary:
        return []
    matched: List[Dict[str, Any]] = []
    seen = set()
    for term in glossary:
        en = (term.get("en") or "").strip()
        if not en or en.lower() in seen:
            continue
        # 使用单词边界匹配，避免 "cat" 误匹配到 "concatenation"
        pattern = r"(?i)(?<!\w)" + re.escape(en) + r"(?!\w)"
        if re.search(pattern, text):
            matched.append(term)
            seen.add(en.lower())
    return matched


def build_glossary_prompt_block(glossary: List[Dict[str, Any]], max_items: int = 40) -> str:
    """
    把术语列表格式化为清晰的规则段落，供注入到 PDFMathTranslate / DeepSeek 的 Prompt 中。
    """
    if not glossary:
        return ""
    lines = ["【计算机专业术语约束（请严格遵守）】"]
    for item in glossary[:max_items]:
        en = item["en"]
        zh = item["zh"]
        strategy = item.get("strategy", "force")
        if strategy == "keep_en":
            lines.append(f"- {en} -> 保留英文原文不翻译")
        elif strategy == "first_en":
            lines.append(f"- {en} -> 首次出现译为「{zh}（{en}）」，后续译为「{zh}」")
        else:
            lines.append(f"- {en} -> 统一译为「{zh}」")
    return "\n".join(lines)


def extract_paper_terms(
    first_pages_text: str,
    api_key: str,
    base_url: str,
    model: str,
    domain: str,
) -> List[Dict[str, Any]]:
    """
    调用 DeepSeek 从论文前两页（标题/摘要/引言）自动抽取专有名词与缩写。
    返回结构化术语列表，可直接写入数据库供全文翻译复用。
    """
    if not api_key or not first_pages_text.strip():
        return []

    client = OpenAI(api_key=api_key, base_url=base_url, timeout=30.0)
    snippet = first_pages_text[:3500]

    prompt = f"""你是一位计算机科学（{domain} 方向）资深学者。
请阅读下面这篇英文论文的标题与摘要片段，抽取出 5~10 个最关键的专有名词、模型名、算法缩写或领域术语，
并决定它们在中文翻译中应该如何处理：
- 如果是模型名/指标缩写/约定俗成不翻译的词（如 Transformer, BLEU, LoRA, GPU），strategy 设为 "keep_en"，zh 填英文原文；
- 如果有标准中文译法（如 Ablation Study -> 消融实验），strategy 设为 "force"；
- 如果是首次出现建议附英文的词（如 Zero-shot -> 零样本），strategy 设为 "first_en"。

请只返回一个纯 JSON 数组，不要任何额外解释，格式如下：
[
  {{"en": "FlashAttention", "zh": "FlashAttention", "strategy": "keep_en", "note": "本文提出的注意力算法名"}}
]

论文片段：
{snippet}
"""

    try:
        resp = client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.1,
        )
        content = (resp.choices[0].message.content or "").strip()
        # 兼容模型可能输出 ```json ... ``` 代码块的情况
        match = re.search(r"\[[\s\S]*\]", content)
        if not match:
            return []
        raw_items = json.loads(match.group(0))
        results: List[Dict[str, Any]] = []
        for item in raw_items:
            en = str(item.get("en", "")).strip()
            zh = str(item.get("zh", "")).strip() or en
            strategy = item.get("strategy", "force")
            if strategy not in ("force", "keep_en", "first_en"):
                strategy = "force"
            if en:
                results.append(
                    {
                        "en": en,
                        "zh": en if strategy == "keep_en" else zh,
                        "strategy": strategy,
                        "domain": domain,
                        "source": "auto_paper",
                        "note": str(item.get("note", "摘要自动抽取")),
                    }
                )
        return results
    except Exception:
        # 术语自动抽取属于增强步骤，失败时静默降级，不阻断主翻译流程
        return []
