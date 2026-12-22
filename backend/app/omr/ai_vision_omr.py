from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import uuid
from pathlib import Path

import httpx

from ..models import (
    Measure,
    OmrResult,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
    VoltaEnding,
)
from .local_omr import rasterize_input_to_images

OMR_SYSTEM_PROMPT = """You are a world-class Optical Music Recognition (OMR) system specializing in BOTH Western five-line staff notation (including piano grand staff) AND Chinese numbered Jianpu notation (简谱 1 2 3 4 5 6 7, including flute/erhu/vocal/folk scores).

Analyze the sheet music image carefully, row by row, measure by measure, from the VERY FIRST measure (including intro / rest bars / pickup measures — NEVER skip intro notes or rest bars!).
Output ONLY valid strict ASCII JSON (no markdown fences, no prose, no smart/curly quotes like “” or ‘’, always use straight ASCII double quotes " and curly braces {}).

Schema:
{
  "title": "string",
  "subtitle": "string",
  "composer": "string",
  "defaultTempo": 80,
  "defaultTimeSignature": {"beats": 4, "beatType": 4},
  "defaultKeySignature": 0,
  "clef": "treble" | "grand" | "bass",
  "measures": [
    {
      "treble": [
        {
          "type": "note",
          "pitches": [{"step": "C", "octave": 4, "alter": 0}],
          "duration": "quarter"
        }
      ]
    }
  ]
}

Optional measure keys (include ONLY when non-default!):
- "rehearsalMark": "A"
- "timeSignature": {"beats": 3, "beatType": 4}
- "keySignature": -1
- "tempo": 72
- "repeatStart": true
- "repeatEnd": true
- "repeatTimes": 3 (only if > 2)
- "introParenStart": true / "introParenEnd": true
- "segno": true / "coda": true
- "navJump": "D.C."|"D.C. al Fine"|"D.C. al Coda"|"D.S."|"D.S. al Fine"|"D.S. al Coda"|"To Coda"|"Fine"
- "ending": {"numbers": "1", "position": "single"|"start"|"middle"|"end", "openRight": false}
- "bass": [...] (ONLY if clef is "grand")

Optional event keys (include ONLY when non-default!):
- "dots": 1 or 2
- "graceNotes": [{"step": "D", "octave": 4, "alter": 0}]
- "chordSymbol": "Am"
- "lyric": "字"
- "dynamic": "mf"
- "articulation": "staccato"|"accent"|"tenuto"|"fermata"|"trill"|"mordent"|"breath"
- "slur": "start"|"end"
- Inside pitch: "tiedToNext": true (ONLY if tied!)

CRITICAL TRANSCRIPTION RULES:
1. NEVER skip intro measures, pickup measures (弱起), full-measure rests (0 0 0 0), or short cue bars! Count EVERY barline from top-left to bottom-right.
2. defaultKeySignature is circle-of-fifths integer (-7..7): C=0, G=1, D=2, A=3, E=4, B=5, F#=6, F=-1, Bb=-2, Eb=-3, Ab=-4, Db=-5.
3. For Jianpu (1 2 3 4 5 6 7) with e.g. 1=F:
   - Middle octave: 1=F4, 2=G4, 3=A4, 4=Bb4, #4=B4, 5=C5, 6=D5, 7=E5.
   - Dots BELOW digit shift down 1 octave per dot (e.g. 5. = C4, 6. = D4, 7. = E4).
   - Dots ABOVE digit shift up 1 octave per dot.
   - Dashes "-" prolong by 1 beat each ("6 - - -" = whole note, "3 - 7 -" = two half notes, "2 - - 2_3" = dotted-half + two eighths).
   - Underlines halve duration (1 underline = eighth, 2 underlines = 16th).
   - "0 0 0 0" = whole rest: {"type":"rest","duration":"whole"}.
4. REPEAT BARLINES & NAVIGATION:
   - "||:" on left -> "repeatStart": true.
   - ":||" on right -> "repeatEnd": true. A single measure CAN have both!
   - Intro parentheses "( ... )" -> "introParenStart": true / "introParenEnd": true.
   - VOLTA ENDINGS (1. / 2. / 1,2. / 3. brackets): Even if a bracket spans 4-12 measures or crosses a line break, mark EVERY measure under it: single="single", multi="start", "middle"..., "end" (openRight=true for open-ended 2nd endings).
5. GRACE NOTES (前倚音): tiny digits/notes before main note go in "graceNotes".
6. SLURS & TIES: "slur":"start"/"end" for phrase arcs; "tiedToNext":true when connecting identical pitches (including across barlines).
7. Always use valid JSON with straight ASCII double quotes " and curly braces {}. Never output markdown fences or commentary."""

VALID_STEPS = {"C", "D", "E", "F", "G", "A", "B"}
VALID_DURS = {"whole", "half", "quarter", "eighth", "16th", "32nd"}
VALID_ARTS = {"staccato", "accent", "tenuto", "fermata", "trill", "mordent", "breath"}
VALID_NAVS = {"D.C.", "D.C. al Fine", "D.C. al Coda", "D.S.", "D.S. al Fine", "D.S. al Coda", "To Coda", "Fine"}

DEFAULT_OPTIONS = {
    "thinkingMode": "disabled",  # disabled | auto | enabled
    "jsonMode": True,
    "maxTokens": 16384,
    "temperature": 0.0,
    "imageMaxWidth": 2200,
    "imageQuality": 92,
    "imageDetail": "high",  # high | auto | low
    "maxPages": 6,
    "timeoutSec": 180,
    "maxRetries": 2,
    "compactOutput": True,
    "autoRepairJson": True,
    "customHint": "",
}


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _merge_options(raw_opts: dict | None, provider: str, model: str) -> dict:
    opts = dict(DEFAULT_OPTIONS)
    if isinstance(raw_opts, dict):
        for k in DEFAULT_OPTIONS:
            if k in raw_opts and raw_opts[k] is not None:
                opts[k] = raw_opts[k]
    opts["thinkingMode"] = str(opts["thinkingMode"]) if opts["thinkingMode"] in ("disabled", "auto", "enabled") else "disabled"
    opts["jsonMode"] = bool(opts["jsonMode"])
    opts["maxTokens"] = max(2048, min(65536, int(opts["maxTokens"] or 16384)))
    opts["temperature"] = max(0.0, min(1.0, float(opts["temperature"] if opts["temperature"] is not None else 0.0)))
    opts["imageMaxWidth"] = max(800, min(3200, int(opts["imageMaxWidth"] or 2200)))
    opts["imageQuality"] = max(60, min(98, int(opts["imageQuality"] or 92)))
    opts["imageDetail"] = str(opts["imageDetail"]) if opts["imageDetail"] in ("high", "auto", "low") else "high"
    opts["maxPages"] = max(1, min(12, int(opts["maxPages"] or 6)))
    opts["timeoutSec"] = max(30, min(600, int(opts["timeoutSec"] or 180)))
    opts["maxRetries"] = max(0, min(4, int(opts["maxRetries"] if opts["maxRetries"] is not None else 2)))
    opts["compactOutput"] = bool(opts["compactOutput"])
    opts["autoRepairJson"] = bool(opts["autoRepairJson"])
    opts["customHint"] = str(opts["customHint"] or "").strip()[:1000]
    _ = (provider, model)
    return opts


def _repair_json_syntax(candidate: str) -> str:
    s = candidate
    # Replace curly/smart double quotes & fullwidth quotes with ASCII "
    s = s.translate(str.maketrans({
        "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u201f": '"', "\uff02": '"',
        "\u2018": "'", "\u2019": "'", "\uff07": "'",
    }))
    # Fix fullwidth structural colon / comma right after quotes or numbers
    s = re.sub(r'(["\d\]\}truefalsenull])\s*：\s*', r'\1:', s)
    s = re.sub(r'(["\d\]\}truefalsenull])\s*，\s*(?=["\{\[\]])', r'\1,', s)
    # Fix parentheses mistakenly used as object braces after a key: "foo":("a":1) -> "foo":{"a":1}
    s = re.sub(r'(["\'])\s*:\s*\(\s*(?=["\'])', r'\1:{', s)
    s = re.sub(r'(["\d]|true|false|null)\s*\)\s*(?=[,\}\]])', r'\1}', s)
    # Fix mismatched single/double quote keys or string delimiters: "key': -> "key":, 'key": -> "key":
    s = re.sub(r'"([A-Za-z_][A-Za-z0-9_]*)\'\s*:', r'"\1":', s)
    s = re.sub(r'\'([A-Za-z_][A-Za-z0-9_]*)"\s*:', r'"\1":', s)
    s = re.sub(r'\'([A-Za-z_][A-Za-z0-9_]*)\'\s*:', r'"\1":', s)
    # Fix unquoted ASCII object keys: {beats: 4} -> {"beats": 4}
    s = re.sub(r'([{\[,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', s)
    # Fix simple mismatched empty string ":"," -> ":"",
    s = re.sub(r':\s*",\s*"([A-Za-z_])', r':"", "\1', s)
    # Remove trailing commas before } or ]
    s = re.sub(r",\s*([}\]])", r"\1", s)
    return s


def _rescue_truncated_measures(text: str) -> tuple[dict | None, int]:
    """Attempt to close a truncated JSON response right after the last complete measure object."""
    m_key = text.find('"measures"')
    if m_key == -1:
        return None, 0
    arr_start = text.find("[", m_key)
    if arr_start == -1:
        return None, 0

    in_str = False
    escape = False
    depth = 0
    last_complete_end = -1
    complete_count = 0

    for idx in range(arr_start + 1, len(text)):
        ch = text[idx]
        if escape:
            escape = False
            continue
        if ch == "\\" and in_str:
            escape = True
            continue
        if ch == '"':
            in_str = not in_str
            continue
        if in_str:
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                last_complete_end = idx
                complete_count += 1

    if last_complete_end <= arr_start or complete_count == 0:
        return None, 0

    rebuilt = text[:last_complete_end + 1] + "]}"
    rebuilt = re.sub(r",\s*([}\]])", r"\1", rebuilt)
    try:
        data = json.loads(rebuilt)
        if isinstance(data, dict) and isinstance(data.get("measures"), list) and data["measures"]:
            return data, complete_count
    except json.JSONDecodeError:
        pass
    return None, 0


def _extract_json(
    text: str,
    finish_reason: str = "",
    model: str = "",
    auto_repair: bool = True,
) -> tuple[dict, list[str]]:
    notes: list[str] = []
    # Strip any inline <think>...</think> blocks emitted by reasoning models
    cleaned = re.sub(r"<think>.*?</think>", "", text or "", flags=re.DOTALL | re.IGNORECASE).strip()
    if not cleaned:
        reason_hint = (
            "输出达到 token 上限被截断（思考模式可能占满了输出额度）"
            if finish_reason == "length"
            else f"finish_reason={finish_reason or 'unknown'}"
        )
        raise ValueError(
            f"模型 {model or ''} 返回了空内容（{reason_hint}），未能解析出乐谱 JSON。"
            "可在「高级设置」中关闭思考模式或提高 max_tokens 后重试。"
        )
    m = re.search(r"```(?:json)?\s*(\{.*)\s*```", cleaned, re.DOTALL)
    if m:
        cleaned = m.group(1).strip()
    start = cleaned.find("{")
    if start == -1:
        snippet = cleaned[:220].replace("\n", " ")
        raise ValueError(f"模型未返回有效 JSON 对象：{snippet}")
    end = cleaned.rfind("}")
    candidate = cleaned[start:end + 1] if end > start else cleaned[start:]

    # 1. Strict parse first
    if end > start:
        try:
            return json.loads(candidate), notes
        except json.JSONDecodeError:
            pass

    if not auto_repair:
        snippet = candidate[:240].replace("\n", " ")
        trunc = "输出可能已达到 token 上限被截断。" if finish_reason == "length" else ""
        raise ValueError(f"乐谱 JSON 解析失败。{trunc}返回片段：{snippet}")

    # 2. Trailing comma + syntax repair (smart quotes, fullwidth punct, mismatched quotes/parens)
    repaired = _repair_json_syntax(candidate)
    try:
        data = json.loads(repaired)
        notes.append("检测到模型输出含少量非标准引号/标点，已自动修复 JSON 语法，请对照原谱核对标题与符号。")
        return data, notes
    except json.JSONDecodeError as exc:
        last_exc = exc

    # 3. Partial-measure rescue if truncated mid-stream (e.g. finish_reason == "length")
    rescued, rescued_count = _rescue_truncated_measures(repaired)
    if rescued is not None:
        notes.append(
            f"模型输出被截断，已自动挽救前 {rescued_count} 个完整小节！"
            "建议在「高级设置」中提高 max_tokens 或开启紧凑输出后重新识别，或对照原谱手动补齐末尾小节。"
        )
        return rescued, notes

    snippet = candidate[:240].replace("\n", " ")
    trunc = "输出可能已达到 token 上限被截断。" if finish_reason == "length" else ""
    raise ValueError(
        f"乐谱 JSON 解析失败（{last_exc.msg}）。{trunc}"
        f"建议在「高级设置」中开启「强制 JSON 输出」、关闭思考模式或提高 max_tokens 后重试。"
        f"返回片段：{snippet}"
    ) from last_exc


def _extract_message_text(message: dict) -> str:
    content = message.get("content")
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") in ("text", "output_text"):
                parts.append(str(item.get("text") or ""))
        return "\n".join(parts)
    if content is None:
        return ""
    return str(content)


def _normalize_chat_url(base_url: str, provider: str) -> str:
    raw = (base_url or "").strip().rstrip("/")
    if not raw:
        raw = "https://api.deepseek.com/v1" if provider == "deepseek" else "https://api.openai.com/v1"
    if raw.endswith("/chat/completions"):
        return raw
    return f"{raw}/chat/completions"


def _parse_json_response(resp: httpx.Response, label: str) -> dict:
    raw = resp.text or ""
    if not raw.strip():
        raise ValueError(
            f"{label} 返回了空响应体（HTTP {resp.status_code}，Content-Type: {resp.headers.get('content-type', 'unknown')}）。"
            "请检查 Base URL、网络代理或模型是否支持图片输入。"
        )
    try:
        data = resp.json()
    except Exception as exc:
        snippet = raw.strip()[:240].replace("\n", " ")
        raise ValueError(
            f"{label} 返回了非 JSON 内容（HTTP {resp.status_code}，Content-Type: {resp.headers.get('content-type', 'unknown')}）：{snippet}"
        ) from exc
    if not isinstance(data, dict):
        raise ValueError(f"{label} 返回了异常 JSON 结构：{str(data)[:200]}")
    if data.get("error"):
        err = data["error"]
        msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
        raise ValueError(f"{label} 返回错误：{msg[:300]}")
    return data


def _sanitize_pitch(p: dict) -> Pitch | None:
    if not isinstance(p, dict):
        return None
    step = str(p.get("step", "C")).upper()[:1]
    if step not in VALID_STEPS:
        return None
    octave = max(1, min(8, int(p.get("octave", 4) or 4)))
    alter = max(-2, min(2, int(p.get("alter", 0) or 0)))
    tied = bool(p.get("tiedToNext", False))
    return Pitch(step=step, octave=octave, alter=alter, tiedToNext=tied)


def _sanitize_events(raw_events: list[dict]) -> list[ScoreEvent]:
    events: list[ScoreEvent] = []
    for ev in raw_events or []:
        if not isinstance(ev, dict):
            continue
        etype = "rest" if ev.get("type") == "rest" else "note"
        dur = ev.get("duration", "quarter")
        if dur not in VALID_DURS:
            dur = "quarter"
        dots = max(0, min(2, int(ev.get("dots", 0) or 0)))
        pitches: list[Pitch] = []
        if etype == "note":
            for p in ev.get("pitches", []) or []:
                sp = _sanitize_pitch(p)
                if sp:
                    pitches.append(sp)
            if not pitches:
                etype = "rest"
        grace_notes: list[Pitch] = []
        for gp in ev.get("graceNotes", []) or []:
            sp = _sanitize_pitch(gp)
            if sp:
                grace_notes.append(sp)
        art = ev.get("articulation")
        if art not in VALID_ARTS:
            art = None
        slur = ev.get("slur")
        if slur not in ("start", "end"):
            slur = None
        events.append(
            ScoreEvent(
                id=_uid("ev"),
                type=etype,
                pitches=pitches,
                duration=dur,
                dots=dots,
                chordSymbol=ev.get("chordSymbol") or None,
                lyric=ev.get("lyric") or None,
                dynamic=ev.get("dynamic") or None,
                articulation=art,
                slur=slur,
                graceNotes=grace_notes[:4],
            )
        )
    if not events:
        events.append(ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole"))
    return events


def _sanitize_ending(raw_ending) -> VoltaEnding | None:
    if not raw_ending:
        return None
    if isinstance(raw_ending, str):
        nums = raw_ending.strip() or "1"
        return VoltaEnding(numbers=nums, position="single", openRight=False)
    if isinstance(raw_ending, dict):
        nums = str(raw_ending.get("numbers") or raw_ending.get("number") or "1").strip() or "1"
        pos = str(raw_ending.get("position") or "single")
        if pos not in ("single", "start", "middle", "end"):
            pos = "single"
        return VoltaEnding(numbers=nums, position=pos, openRight=bool(raw_ending.get("openRight", False)))
    return None


async def _call_vision_model(
    client: httpx.AsyncClient,
    b64_img: str,
    user_prompt: str,
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    opts: dict,
    use_json_mode: bool | None = None,
) -> tuple[str, str]:
    """Returns (raw_text, finish_reason) with defensive handling for DeepSeek thinking models & gateways."""
    json_mode = opts["jsonMode"] if use_json_mode is None else use_json_mode
    max_tokens = opts["maxTokens"]
    temperature = opts["temperature"]
    detail = opts["imageDetail"]
    thinking_mode = opts["thinkingMode"]

    if provider == "gemini":
        endpoint = (
            f"{base_url.rstrip('/')}/models/{model}:generateContent?key={api_key.strip()}"
            if "generativelanguage" in base_url
            else f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key.strip()}"
        )
        gen_cfg: dict = {
            "temperature": temperature,
            "maxOutputTokens": max(8192, min(65536, max_tokens)),
        }
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"
        resp = await client.post(
            endpoint,
            json={
                "contents": [
                    {
                        "parts": [
                            {"text": OMR_SYSTEM_PROMPT},
                            {"text": user_prompt},
                            {"inline_data": {"mime_type": "image/jpeg", "data": b64_img}},
                        ]
                    }
                ],
                "generationConfig": gen_cfg,
            },
        )
        if resp.status_code >= 400:
            raise ValueError(f"Gemini 接口调用失败 ({resp.status_code}): {resp.text[:300]}")
        body = _parse_json_response(resp, "Gemini 接口")
        candidates = body.get("candidates") or []
        if not candidates:
            raise ValueError(f"Gemini 未返回候选结果：{str(body)[:240]}")
        cand = candidates[0]
        parts = ((cand.get("content") or {}).get("parts")) or []
        text = "".join(str(pt.get("text") or "") for pt in parts if isinstance(pt, dict))
        return text, str(cand.get("finishReason") or "")

    label = "DeepSeek 接口" if provider == "deepseek" else "OpenAI 兼容接口"
    url = _normalize_chat_url(base_url, provider)
    headers = {"Authorization": f"Bearer {api_key.strip()}", "Content-Type": "application/json"}
    is_deepseek_like = provider == "deepseek" or "deepseek" in model.lower()

    img_url_obj: dict = {"url": f"data:image/jpeg;base64,{b64_img}"}
    if detail in ("high", "auto", "low"):
        img_url_obj["detail"] = detail

    payload: dict = {
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "messages": [
            {"role": "system", "content": OMR_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": user_prompt},
                    {"type": "image_url", "image_url": img_url_obj},
                ],
            },
        ],
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    if is_deepseek_like:
        if thinking_mode == "disabled":
            payload["thinking"] = {"type": "disabled"}
        elif thinking_mode == "enabled":
            payload["thinking"] = {"type": "enabled"}

    async def _post_with_fallbacks(cur_payload: dict) -> httpx.Response:
        r = await client.post(url, headers=headers, json=cur_payload)
        for _ in range(6):
            if r.status_code != 400:
                break
            err_low = (r.text or "").lower()
            changed = False
            if "thinking" in cur_payload and "thinking" in err_low:
                cur_payload.pop("thinking", None)
                changed = True
            elif "response_format" in cur_payload and ("response_format" in err_low or "json_object" in err_low):
                cur_payload.pop("response_format", None)
                changed = True
            elif "max_tokens" in cur_payload and "max_tokens" in err_low:
                if cur_payload["max_tokens"] > 16384:
                    cur_payload["max_tokens"] = 16384
                elif cur_payload["max_tokens"] > 8192:
                    cur_payload["max_tokens"] = 8192
                else:
                    cur_payload.pop("max_tokens", None)
                changed = True
            elif "temperature" in cur_payload and "temperature" in err_low:
                cur_payload.pop("temperature", None)
                changed = True
            elif "detail" in err_low:
                for msg in cur_payload.get("messages", []):
                    if isinstance(msg.get("content"), list):
                        for blk in msg["content"]:
                            if isinstance(blk, dict) and blk.get("type") == "image_url":
                                blk["image_url"].pop("detail", None)
                                changed = True
            if not changed:
                break
            r = await client.post(url, headers=headers, json=cur_payload)
        return r

    resp = await _post_with_fallbacks(payload)
    if resp.status_code >= 400:
        raise ValueError(f"{label}返回错误 ({resp.status_code}): {resp.text[:320]}")

    body = _parse_json_response(resp, label)
    choices = body.get("choices") or []
    if not choices:
        raise ValueError(f"{label} 未返回 choices 字段：{str(body)[:240]}")

    choice = choices[0] or {}
    finish_reason = str(choice.get("finish_reason") or "")
    msg_obj = choice.get("message") or {}
    text = _extract_message_text(msg_obj)
    reasoning = str(msg_obj.get("reasoning_content") or "")

    if not text.strip():
        # DeepSeek json_object sanitization replaces invalid JSON with spaces — retry once without json_mode!
        if json_mode and not reasoning.strip():
            return await _call_vision_model(
                client, b64_img, user_prompt, provider, api_key, base_url, model, opts, use_json_mode=False
            )
        if reasoning.strip() and "{" in reasoning and '"measures"' in reasoning:
            return reasoning, finish_reason
        if reasoning.strip():
            hint = (
                "思考过程耗尽了输出 token 上限，导致正文为空。"
                if finish_reason == "length"
                else "模型仅输出了思考过程，未输出 JSON 正文。"
            )
            raise ValueError(
                f"{label}（{model}）{hint} 请在「高级设置」中关闭思考模式或提高 max_tokens。"
            )

    return text, finish_reason


async def recognize_score_ai_vision(
    data: bytes,
    filename: str,
    api_key: str,
    base_url: str = "https://api.openai.com/v1",
    model: str = "gpt-4o",
    provider: str = "openai",
    save_preview_dir: Path | None = None,
    preview_url_prefix: str = "",
    options: dict | None = None,
) -> OmrResult:
    if not api_key.strip():
        raise ValueError("AI 视觉识谱需要提供有效的 API Key。")

    opts = _merge_options(options, provider, model)
    images = rasterize_input_to_images(data, filename, max_pages=opts["maxPages"])
    preview_urls: list[str] = []
    b64_images: list[str] = []

    if save_preview_dir is not None:
        save_preview_dir.mkdir(parents=True, exist_ok=True)

    max_w = opts["imageMaxWidth"]
    jpeg_q = opts["imageQuality"]
    for p_idx, img in enumerate(images):
        if save_preview_dir is not None:
            pname = f"omr_ai_{uuid.uuid4().hex[:8]}_p{p_idx + 1}.png"
            img.save(save_preview_dir / pname, format="PNG")
            preview_urls.append(f"{preview_url_prefix}/{pname}")
        send_img = img
        if send_img.width > max_w:
            ratio = max_w / send_img.width
            send_img = send_img.resize((max_w, int(send_img.height * ratio)))
        buf = io.BytesIO()
        send_img.save(buf, format="JPEG", quality=jpeg_q)
        b64_images.append(base64.b64encode(buf.getvalue()).decode("ascii"))

    part_id = "part_1"
    all_measures: list[Measure] = []
    all_warnings: list[str] = []
    total_notes = 0
    detected_title = filename.rsplit(".", 1)[0]
    detected_subtitle = "AI 视觉识别乐谱"
    detected_composer = ""
    default_tempo = 96.0
    default_ts = TimeSignature(beats=4, beatType=4)
    default_key = 0
    clef = "treble"
    open_ending_num: str | None = None
    repeat_count = 0
    volta_count = 0

    compact_clause = (
        " Use compact sparse JSON: OMIT every null, false, empty array [], and default field (e.g. skip alter:0, tiedToNext:false, repeatStart:false, repeatEnd:false, repeatTimes:2, bass:[] for single staff)."
        if opts["compactOutput"]
        else ""
    )
    hint_clause = f" Extra user note: {opts['customHint']}" if opts["customHint"] else ""

    async with httpx.AsyncClient(timeout=float(opts["timeoutSec"])) as client:
        for p_idx, b64 in enumerate(b64_images):
            if p_idx == 0:
                base_prompt = (
                    "Transcribe page 1 of this sheet music completely into valid strict ASCII JSON. "
                    "Do NOT omit intro measures, rest bars, repeat signs (||: / :||), "
                    "volta endings (1. / 2. including wide multi-measure brackets), intro parentheses, grace notes, or ornaments."
                    f"{compact_clause}{hint_clause}"
                )
            else:
                base_prompt = (
                    f"Transcribe page {p_idx + 1} continuing from previous pages into valid strict ASCII JSON. "
                    f"Context: keySignature={default_key}, timeSignature={default_ts.beats}/{default_ts.beatType}, clef={clef}, "
                    f"openVoltaEnding={open_ending_num or 'none'}. "
                    "If an ending bracket continues from the previous page, mark those measures as position 'middle' until 'end'."
                    f"{compact_clause}{hint_clause}"
                )

            parsed: dict | None = None
            repair_notes: list[str] = []
            last_err: Exception | None = None
            attempts = 1 + opts["maxRetries"]

            for attempt in range(attempts):
                prompt = base_prompt if attempt == 0 else (
                    base_prompt
                    + " CRITICAL: Output strictly valid JSON using ONLY straight ASCII double quotes \" and curly braces {}. Omit all null/false/empty fields to keep output short and complete."
                )
                try:
                    raw_text, finish_reason = await _call_vision_model(
                        client, b64, prompt, provider, api_key, base_url, model, opts
                    )
                    parsed, repair_notes = _extract_json(
                        raw_text,
                        finish_reason=finish_reason,
                        model=model,
                        auto_repair=opts["autoRepairJson"],
                    )
                    break
                except (httpx.TimeoutException, httpx.TransportError) as net_err:
                    last_err = ValueError(f"第 {p_idx + 1} 页网络/超时错误：{net_err}")
                    if attempt + 1 < attempts:
                        await asyncio.sleep(1.2 * (attempt + 1))
                except Exception as exc:
                    last_err = exc
                    msg_low = str(exc).lower()
                    # Don't waste retries on auth/quota/bad-key 401/403/404 errors
                    if any(code in msg_low for code in ("(401)", "(403)", "(404)", "api key")):
                        raise
                    if attempt + 1 < attempts:
                        await asyncio.sleep(0.8 * (attempt + 1))

            if parsed is None:
                raise last_err or ValueError(f"第 {p_idx + 1} 页识别失败")

            for rn in repair_notes:
                all_warnings.append(f"第 {p_idx + 1} 页：{rn}")

            if p_idx == 0:
                detected_title = str(parsed.get("title") or detected_title)
                if parsed.get("subtitle"):
                    detected_subtitle = str(parsed["subtitle"])
                detected_composer = str(parsed.get("composer") or "")
                default_tempo = max(20.0, min(320.0, float(parsed.get("defaultTempo", 96) or 96)))
                ts_raw = parsed.get("defaultTimeSignature") or {}
                if isinstance(ts_raw, dict):
                    default_ts = TimeSignature(
                        beats=max(1, min(16, int(ts_raw.get("beats", 4) or 4))),
                        beatType=max(1, min(16, int(ts_raw.get("beatType", 4) or 4))),
                    )
                default_key = max(-7, min(7, int(parsed.get("defaultKeySignature", 0) or 0)))
                c_raw = parsed.get("clef", "treble")
                if c_raw in ("treble", "bass", "grand", "alto"):
                    clef = c_raw

            raw_measures = parsed.get("measures") or []
            for rm in raw_measures:
                if not isinstance(rm, dict):
                    continue
                tr_events = _sanitize_events(rm.get("treble") or [])
                total_notes += sum(len(e.pitches) for e in tr_events if e.type == "note")
                staves = {f"{part_id}:0": StaffData(events=tr_events)}
                if clef == "grand":
                    bs_events = _sanitize_events(rm.get("bass") or [])
                    total_notes += sum(len(e.pitches) for e in bs_events if e.type == "note")
                    staves[f"{part_id}:1"] = StaffData(events=bs_events)

                rep_s = bool(rm.get("repeatStart", False))
                rep_e = bool(rm.get("repeatEnd", False))
                if rep_s or rep_e:
                    repeat_count += 1
                rep_times = max(2, min(8, int(rm.get("repeatTimes", 2) or 2)))

                ending_obj = _sanitize_ending(rm.get("ending"))
                if ending_obj is not None:
                    volta_count += 1
                    if ending_obj.position == "start":
                        open_ending_num = ending_obj.numbers
                    elif ending_obj.position in ("end", "single"):
                        open_ending_num = None
                elif open_ending_num is not None:
                    if rep_e:
                        ending_obj = VoltaEnding(numbers=open_ending_num, position="end", openRight=False)
                        open_ending_num = None
                    else:
                        ending_obj = VoltaEnding(numbers=open_ending_num, position="middle", openRight=False)

                nav_raw = rm.get("navJump")
                nav_jump = nav_raw if nav_raw in VALID_NAVS else None

                ts_override = None
                if isinstance(rm.get("timeSignature"), dict):
                    tr = rm["timeSignature"]
                    try:
                        ts_override = TimeSignature(
                            beats=max(1, min(16, int(tr.get("beats", default_ts.beats)))),
                            beatType=max(1, min(16, int(tr.get("beatType", default_ts.beatType)))),
                        )
                    except Exception:
                        pass

                ks_override = None
                if rm.get("keySignature") is not None:
                    try:
                        ks_override = max(-7, min(7, int(rm["keySignature"])))
                    except Exception:
                        pass

                tempo_override = None
                if rm.get("tempo") is not None:
                    try:
                        tempo_override = max(20.0, min(320.0, float(rm["tempo"])))
                    except Exception:
                        pass

                barline = "repeat-end" if rep_e else ("repeat-start" if rep_s else "normal")
                all_measures.append(
                    Measure(
                        id=_uid("m"),
                        number=len(all_measures) + 1,
                        timeSignature=ts_override,
                        keySignature=ks_override,
                        tempo=tempo_override,
                        rehearsalMark=rm.get("rehearsalMark") or None,
                        barline=barline,
                        repeatStart=rep_s,
                        repeatEnd=rep_e,
                        repeatTimes=rep_times,
                        ending=ending_obj,
                        introParenStart=bool(rm.get("introParenStart", False)),
                        introParenEnd=bool(rm.get("introParenEnd", False)),
                        segno=bool(rm.get("segno", False)),
                        coda=bool(rm.get("coda", False)),
                        navJump=nav_jump,
                        staves=staves,
                    )
                )

    if not all_measures:
        raise ValueError("AI 视觉模型返回了空小节列表，请检查图片清晰度或更换视觉模型。")

    if not all_measures[-1].repeatEnd:
        all_measures[-1].barline = "final"

    score = ScoreDocument(
        title=detected_title,
        subtitle=detected_subtitle,
        composer=detected_composer,
        defaultTempo=default_tempo,
        defaultTimeSignature=default_ts,
        defaultKeySignature=default_key,
        parts=[Part(id=part_id, name="钢琴" if clef == "grand" else "主旋律", instrument="piano", clef=clef)],
        measures=all_measures,
    )

    summary = (
        f"AI 视觉识别完成（共 {len(b64_images)} 页）：识别 {len(all_measures)} 个小节、{total_notes} 个音符、"
        f"{repeat_count} 处反复记号、{volta_count} 处一/二房子标记。应用后可开启「对照原谱」边看边校对微调。"
    )
    return OmrResult(
        score=score,
        engine=f"ai-vision:{provider}/{model}",
        confidence=0.92,
        warnings=[summary, *all_warnings],
        previewImages=preview_urls,
        detectedStaffCount=len(all_measures),
        detectedNoteCount=total_notes,
    )
