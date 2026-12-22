from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import uuid
from pathlib import Path
from urllib.parse import urlparse

import httpx
from PIL import Image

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
from .music_dsl import (
    clean_deepseek_ocr_text,
    compile_jianpu_measure,
    compile_staff_measure,
    event_quarter_beats,
    parse_key_to_fifths,
    parse_time_signature,
    slice_page_into_smart_strips,
)

OMR_DSL_SYSTEM_PROMPT = """You are an expert Optical Music Recognition (OMR) engine for BOTH Chinese numbered Jianpu (简谱 1-7) and Western five-line staff notation (including piano grand staff).

You will receive:
1. Full-page overview image(s) for global layout, title/key/time/tempo headers, repeat signs, and long 1st/2nd ending (一房子/二房子) brackets.
2. High-resolution horizontal row strips of each page (unscaled native pixels so you can clearly read every low/high octave dot, underline, grace note, accidental, slur, tie, and lyric).
3. Optional OCR ground-truth text extracted from the sheet (use it to anchor exact Chinese titles, composers, 1=X key, tempo, lyrics, and markings).

Read EVERY row from top to bottom, measure by measure, starting from the VERY FIRST measure (including intro `( ... )`, pickup bars, and `0 0 0 0` rest bars — NEVER skip intro measures!).

Output ONLY one valid strict ASCII JSON object (use straight quotes " and braces {}, no markdown fences, no commentary):
{
  "title": "曲名",
  "subtitle": "副标题或指法说明",
  "composer": "作曲/作词/记谱",
  "notation": "jianpu" | "staff",
  "key": "1=F",
  "timeSignature": "4/4",
  "tempo": 72,
  "clef": "treble" | "grand" | "bass",
  "measures": [
    {
      "jianpu": "0 0 0 0",
      "introParenStart": true
    },
    {
      "jianpu": "{5,}6,. 1/ (2/ 3/) 5,/ {1}7,/",
      "repeatStart": true,
      "lyrics": ["词1", "词2"]
    }
  ]
}

=== COMPACT JIANPU DSL RULES (when the image is 简谱, set "notation": "jianpu") ===
Write EXACTLY the printed Jianpu symbols in each measure's "jianpu" string (tokens separated by spaces) — do NOT transpose to Western C/D/E letters yourself:
- Digits: `1` `2` `3` `4` `5` `6` `7` for notes, `0` for rest.
- Accidentals (prefix before digit): `#4`, `b7`, `=4`.
- Octave dots (suffix right after digit):
  - `,` = 1 dot BELOW digit (低音, e.g. `5,`, `6,`, `7,`); `,,` = 2 dots below.
  - `'` = 1 dot ABOVE digit (高音, e.g. `1'`, `2'`); `''` = 2 dots above.
  - No `,` or `'` = middle octave.
- Underlines / rhythm (suffix after octave):
  - No slash = quarter note (1 beat): `6,`
  - `/` = 1 underline (eighth, 0.5 beat): `2/ 3/`
  - `//` = 2 underlines (16th, 0.25 beat): `5// 6//`
  - `///` = 3 underlines (32nd): `1///`
  - `.` = dotted rhythm (附点, ×1.5): `6,.` (1.5 beats), `1/.` (0.75 beat)
- Prolonging dashes (增时线 `-` as space-separated tokens):
  - `3 - 7, -` = two half notes (2 + 2 = 4 beats)
  - `6, - - -` = whole note (4 beats)
  - `2 - - 2/ 3/` = dotted-half (3 beats) + two eighths (0.5 + 0.5) = 4 beats
  - `0 0 0 0` = whole-bar rest in 4/4
- Grace notes (前倚音): `{5,}6,.` or `{6,}1.` or `{3}2/` (put grace note(s) inside `{...}` right before host note).
- Slurs (连音线 ⌒ connecting different pitches): wrap first and last note in parentheses `(2/ 3/)` or `(2 - - 2/)`.
- Ties (延音线 ⌒ connecting IDENTICAL pitches, including across barlines!): append `~` to the first note, e.g. `3/~` at end of M4 into `3 - - -` at start of M5!
- Ornaments & breath: `[m]` = mordent/波音(~), `[tr]` = trill/颤音, `[v]` = breath/换气(v), `[fermata]` = 延长记号. Example: `#4/[m]`, `3 - - - [v]`.

=== COMPACT STAFF DSL RULES (when the image is 五线谱, set "notation": "staff") ===
Put compact scientific-pitch tokens in `"treble"` (and `"bass"` if `"clef": "grand"`):
- Format: `Pitch/Dur`, e.g. `"E4/q E4/8 G4/8 A4/8 C5/8 C5/8 A4/8"`
- Pitch: `C4`, `F#4`, `Bb3`, chords joined with `+`: `C3+G3/h`, rest: `R/q` or `R/w`.
- Dur codes: `w` (whole), `h.` (dotted half), `h` (half), `q.` (dotted quarter), `q` (quarter), `8.` (dotted 8th), `8` (eighth), `16` (16th), `32` (32nd).
- Grace: `{D4}E4/q.`, Slur: `(E4/8 G4/8)`, Tie: `G4/h~`, Ornament/Dynamic: `C4/w[fermata]`, `E4/q[mf]`.

=== STRUCTURAL MARKERS ON EACH MEASURE (include key ONLY when true / non-null!) ===
- `"repeatStart": true` for left `||:`
- `"repeatEnd": true` for right `:||` (optional `"repeatTimes": 3` if >2)
- `"introParenStart": true` for `(` at start of intro; `"introParenEnd": true` for `)` at end of intro
- `"ending": {"numbers": "1", "position": "single"|"start"|"middle"|"end", "openRight": false}` — check horizontal 1. / 2. brackets above rows carefully! Even if a 1st or 2nd ending spans 2 to 12 measures or crosses a row break, mark EVERY measure under that bracket (`start` -> `middle`... -> `end`; set `openRight: true` on open-ended 2nd endings).
- `"segno": true` (𝄋), `"coda": true` (𝄌), `"navJump": "D.C."|"D.C. al Fine"|"D.C. al Coda"|"D.S."|"D.S. al Fine"|"D.S. al Coda"|"To Coda"|"Fine"`
- Mid-piece changes: `"timeSignature": "2/4"`, `"key": "1=G"`, `"tempo": 88`, `"rehearsalMark": "A"`
- Optional `"lyrics": ["好", "一", "朵"]` (1 string per sung note in the measure), `"chords": ["C", "", "Am"]`.
- Verify that every regular measure's beats sum to the active time signature (e.g. 4.0 quarter-beats in 4/4)."""

VALID_STEPS = {"C", "D", "E", "F", "G", "A", "B"}
VALID_DURS = {"whole", "half", "quarter", "eighth", "16th", "32nd"}
VALID_ARTS = {"staccato", "accent", "tenuto", "fermata", "trill", "mordent", "breath"}
VALID_NAVS = {"D.C.", "D.C. al Fine", "D.C. al Coda", "D.S.", "D.S. al Fine", "D.S. al Coda", "To Coda", "Fine"}

DEFAULT_OPTIONS = {
    "pipelineMode": "ocr-vision",  # ocr-vision | vision-1m | page-by-page
    "reasoningEffort": "low",      # none | low | high | max (legacy thinkingMode also mapped!)
    "thinkingMode": None,          # legacy compat: disabled | auto | enabled
    "jsonMode": True,
    "useStream": True,             # SSE streaming prevents long-request gateway timeouts
    "sliceStrips": True,           # High-res horizontal strip cropping (<1.55M px -> 0 auto-downscale!)
    "ocrPurpose": "rich_layout_recognition",  # rich_layout_recognition | text_recognition | off
    "filesApiMode": "auto",        # auto | inline | files-api
    "maxTokens": 65536,            # DeepSeek V4.1 Flash supports up to 384K (393,216) output tokens!
    "temperature": 0.0,
    "imageMaxWidth": 2400,
    "imageQuality": 92,
    "imageDetail": "high",         # high | original | auto | low
    "maxPages": 8,
    "batchPages": 6,               # Pages per 1M-context call
    "timeoutSec": 240,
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

    # Legacy thinkingMode compatibility -> reasoningEffort
    if raw_opts and "reasoningEffort" not in raw_opts and raw_opts.get("thinkingMode"):
        tm = str(raw_opts["thinkingMode"])
        if tm == "disabled":
            opts["reasoningEffort"] = "none"
        elif tm == "enabled":
            opts["reasoningEffort"] = "low"

    pm = str(opts["pipelineMode"])
    opts["pipelineMode"] = pm if pm in ("ocr-vision", "vision-1m", "page-by-page") else "ocr-vision"

    re_eff = str(opts["reasoningEffort"]).lower()
    opts["reasoningEffort"] = re_eff if re_eff in ("none", "low", "high", "max") else "low"

    opts["jsonMode"] = bool(opts["jsonMode"])
    opts["useStream"] = bool(opts["useStream"])
    opts["sliceStrips"] = bool(opts["sliceStrips"])

    ocr_p = str(opts["ocrPurpose"])
    opts["ocrPurpose"] = ocr_p if ocr_p in ("rich_layout_recognition", "text_recognition", "off") else "rich_layout_recognition"

    fa = str(opts["filesApiMode"])
    opts["filesApiMode"] = fa if fa in ("auto", "inline", "files-api") else "auto"

    # Official DeepSeek ceiling is 393,216 (384K)
    opts["maxTokens"] = max(4096, min(393216, int(opts["maxTokens"] or 65536)))
    opts["temperature"] = max(0.0, min(1.0, float(opts["temperature"] if opts["temperature"] is not None else 0.0)))
    opts["imageMaxWidth"] = max(1000, min(3600, int(opts["imageMaxWidth"] or 2400)))
    opts["imageQuality"] = max(65, min(98, int(opts["imageQuality"] or 92)))
    det = str(opts["imageDetail"])
    opts["imageDetail"] = det if det in ("high", "original", "auto", "low") else "high"
    opts["maxPages"] = max(1, min(16, int(opts["maxPages"] or 8)))
    opts["batchPages"] = max(1, min(12, int(opts["batchPages"] or 6)))
    opts["timeoutSec"] = max(45, min(600, int(opts["timeoutSec"] or 240)))
    opts["maxRetries"] = max(0, min(4, int(opts["maxRetries"] if opts["maxRetries"] is not None else 2)))
    opts["compactOutput"] = bool(opts["compactOutput"])
    opts["autoRepairJson"] = bool(opts["autoRepairJson"])
    opts["customHint"] = str(opts["customHint"] or "").strip()[:1200]
    _ = (provider, model)
    return opts


def _resolve_endpoints(base_url: str, provider: str) -> dict:
    """Resolve exact Chat, OCR (/v1/tools/ocr), and Files (/files) URLs for official DeepSeek & compatible relays."""
    raw = (base_url or "").strip().rstrip("/")
    if not raw:
        raw = "https://api.deepseek.com" if provider == "deepseek" else "https://api.openai.com/v1"
    for suffix in ("/chat/completions",):
        if raw.endswith(suffix):
            raw = raw[: -len(suffix)].rstrip("/")

    parsed = urlparse(raw)
    host = (parsed.netloc or "").lower()
    is_official_deepseek = "api.deepseek.com" in host

    origin_no_v1 = raw[:-3].rstrip("/") if raw.endswith("/v1") else raw
    if is_official_deepseek:
        return {
            "is_official_deepseek": True,
            "chat_url": f"{origin_no_v1}/chat/completions",
            "ocr_url": f"{origin_no_v1}/v1/tools/ocr",
            "files_url": f"{origin_no_v1}/files",
        }
    return {
        "is_official_deepseek": False,
        "chat_url": f"{raw}/chat/completions",
        "ocr_url": f"{origin_no_v1}/v1/tools/ocr",
        "files_url": f"{raw}/files" if raw.endswith("/v1") else f"{origin_no_v1}/v1/files",
    }


def _normalize_chat_url(base_url: str, provider: str) -> str:
    return _resolve_endpoints(base_url, provider)["chat_url"]


def _repair_json_syntax(candidate: str) -> str:
    s = candidate
    s = s.translate(str.maketrans({
        "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u201f": '"', "\uff02": '"',
        "\u2018": "'", "\u2019": "'", "\uff07": "'",
    }))
    s = re.sub(r'(["\d\]\}truefalsenull])\s*：\s*', r'\1:', s)
    s = re.sub(r'(["\d\]\}truefalsenull])\s*，\s*(?=["\{\[\]])', r'\1,', s)
    s = re.sub(r'(["\'])\s*:\s*\(\s*(?=["\'])', r'\1:{', s)
    s = re.sub(r'(["\d]|true|false|null)\s*\)\s*(?=[,\}\]])', r'\1}', s)
    s = re.sub(r'"([A-Za-z_][A-Za-z0-9_]*)\'\s*:', r'"\1":', s)
    s = re.sub(r'\'([A-Za-z_][A-Za-z0-9_]*)"\s*:', r'"\1":', s)
    s = re.sub(r'\'([A-Za-z_][A-Za-z0-9_]*)\'\s*:', r'"\1":', s)
    s = re.sub(r'([{\[,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', s)
    s = re.sub(r':\s*",\s*"([A-Za-z_])', r':"", "\1', s)
    s = re.sub(r",\s*([}\]])", r"\1", s)
    return s


def _rescue_truncated_measures(text: str) -> tuple[dict | None, int]:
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

    rebuilt = re.sub(r",\s*([}\]])", r"\1", text[: last_complete_end + 1] + "]}")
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
    cleaned = re.sub(r"<think>.*?</think>", "", text or "", flags=re.DOTALL | re.IGNORECASE).strip()
    if not cleaned:
        reason_hint = (
            "输出达到 token 上限被截断"
            if finish_reason == "length"
            else f"finish_reason={finish_reason or 'unknown'}"
        )
        raise ValueError(
            f"模型 {model or ''} 返回了空内容（{reason_hint}），未能解析出乐谱 JSON。"
            "可在「高级设置」中调低思考强度（low/none）或提高最大输出 Token。"
        )
    m = re.search(r"```(?:json)?\s*(\{.*)\s*```", cleaned, re.DOTALL)
    if m:
        cleaned = m.group(1).strip()
    start = cleaned.find("{")
    if start == -1:
        snippet = cleaned[:220].replace("\n", " ")
        raise ValueError(f"模型未返回有效 JSON 对象：{snippet}")
    end = cleaned.rfind("}")
    candidate = cleaned[start : end + 1] if end > start else cleaned[start:]

    if end > start:
        try:
            return json.loads(candidate), notes
        except json.JSONDecodeError:
            pass

    if not auto_repair:
        snippet = candidate[:240].replace("\n", " ")
        raise ValueError(f"乐谱 JSON 解析失败。返回片段：{snippet}")

    repaired = _repair_json_syntax(candidate)
    try:
        data = json.loads(repaired)
        notes.append("已自动修复模型输出中的少量非标准引号/括号语法。")
        return data, notes
    except json.JSONDecodeError as exc:
        last_exc = exc

    rescued, rescued_count = _rescue_truncated_measures(repaired)
    if rescued is not None:
        notes.append(
            f"模型输出在末尾截断，已自动挽救前 {rescued_count} 个完整小节（可结合「对照原谱」核对末尾小节）。"
        )
        return rescued, notes

    snippet = candidate[:240].replace("\n", " ")
    trunc = "输出可能已达到 token 上限被截断。" if finish_reason == "length" else ""
    raise ValueError(f"乐谱 JSON 解析失败（{last_exc.msg}）。{trunc}返回片段：{snippet}") from last_exc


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


def _parse_json_response(resp: httpx.Response, label: str) -> dict:
    # Note: DeepSeek OCR & long endpoints may prepend keep-alive '\n' whitespace before JSON
    raw = (resp.text or "").strip()
    if not raw:
        raise ValueError(
            f"{label} 返回了空响应体（HTTP {resp.status_code}，Content-Type: {resp.headers.get('content-type', 'unknown')}）。"
        )
    try:
        data = json.loads(raw)
    except Exception as exc:
        snippet = raw[:240].replace("\n", " ")
        raise ValueError(
            f"{label} 返回了非 JSON 内容（HTTP {resp.status_code}）：{snippet}"
        ) from exc
    if not isinstance(data, dict):
        raise ValueError(f"{label} 返回了异常 JSON 结构：{str(data)[:200]}")
    if data.get("error"):
        err = data["error"]
        msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
        raise ValueError(f"{label} 返回错误：{msg[:320]}")
    return data


async def call_deepseek_ocr(
    client: httpx.AsyncClient,
    ocr_url: str,
    api_key: str,
    file_bytes: bytes,
    filename: str,
    purpose: str = "rich_layout_recognition",
) -> list[str]:
    """
    Call official DeepSeek OCR API: POST /v1/tools/ocr
    Strictly sends ONLY 'purpose' and 'file' in multipart/form-data (extra fields return 400 per official docs!).
    Handles keep-alive leading newlines and HTTP-200 error objects.
    """
    mime = "application/pdf" if (filename.lower().endswith(".pdf") or file_bytes[:4] == b"%PDF") else "image/png"
    resp = await client.post(
        ocr_url,
        headers={"Authorization": f"Bearer {api_key.strip()}"},
        data={"purpose": purpose},
        files={"file": (filename, file_bytes, mime)},
    )
    if resp.status_code >= 400:
        raise ValueError(f"DeepSeek OCR 接口返回 HTTP {resp.status_code}: {resp.text[:240]}")
    body = _parse_json_response(resp, "DeepSeek OCR 接口")
    pages = body.get("pages") or []
    cleaned_pages: list[str] = []
    for pg in pages:
        if isinstance(pg, dict):
            cleaned_pages.append(clean_deepseek_ocr_text(str(pg.get("text") or "")))
    return cleaned_pages


async def upload_deepseek_file(
    client: httpx.AsyncClient,
    files_url: str,
    api_key: str,
    img_bytes: bytes,
    filename: str,
) -> str:
    """Upload an image via DeepSeek Files API (POST /files) and return file_id (file-api-...)."""
    resp = await client.post(
        files_url,
        headers={"Authorization": f"Bearer {api_key.strip()}"},
        files={"file": (filename, img_bytes, "image/jpeg")},
    )
    if resp.status_code >= 400:
        raise ValueError(f"Files API 上传失败 ({resp.status_code}): {resp.text[:240]}")
    body = _parse_json_response(resp, "DeepSeek Files API")
    fid = str(body.get("id") or "")
    if not fid:
        raise ValueError(f"Files API 未返回 file_id: {str(body)[:200]}")
    return fid


async def delete_deepseek_file(
    client: httpx.AsyncClient,
    files_url: str,
    api_key: str,
    file_id: str,
) -> None:
    try:
        await client.delete(
            f"{files_url.rstrip('/')}/{file_id}",
            headers={"Authorization": f"Bearer {api_key.strip()}"},
        )
    except Exception:
        pass


def _encode_jpeg(img: Image.Image, max_width: int, quality: int) -> bytes:
    work = img
    if work.width > max_width:
        ratio = max_width / work.width
        work = work.resize((max_width, max(1, int(work.height * ratio))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    work.save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue()


async def _consume_sse_chat_stream(resp: httpx.Response, label: str) -> tuple[str, str, str, dict]:
    """Consume OpenAI/DeepSeek SSE stream (`stream: true`), returning (content, reasoning, finish_reason, usage)."""
    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    finish_reason = ""
    usage: dict = {}
    raw_non_sse: list[str] = []

    async for line in resp.aiter_lines():
        s = line.strip()
        if not s:
            continue
        if not s.startswith("data:"):
            if len(raw_non_sse) < 20:
                raw_non_sse.append(s)
            continue
        payload_str = s[5:].strip()
        if payload_str == "[DONE]":
            break
        try:
            chunk = json.loads(payload_str)
        except json.JSONDecodeError:
            continue
        if isinstance(chunk, dict):
            if chunk.get("error"):
                err = chunk["error"]
                msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                raise ValueError(f"{label} 流式返回错误：{msg[:300]}")
            if isinstance(chunk.get("usage"), dict):
                usage = chunk["usage"]
            choices = chunk.get("choices") or []
            if choices:
                c0 = choices[0] or {}
                if c0.get("finish_reason"):
                    finish_reason = str(c0["finish_reason"])
                delta = c0.get("delta") or c0.get("message") or {}
                if delta.get("reasoning_content"):
                    reasoning_parts.append(str(delta["reasoning_content"]))
                if delta.get("content"):
                    content_parts.append(str(delta["content"]))

    # Handle gateways that ignored stream:true and returned a plain JSON object
    if not content_parts and not reasoning_parts and raw_non_sse:
        joined = "\n".join(raw_non_sse).strip()
        if joined.startswith("{"):
            data = json.loads(joined)
            if data.get("error"):
                err = data["error"]
                msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                raise ValueError(f"{label} 返回错误：{msg[:300]}")
            choices = data.get("choices") or []
            if choices:
                c0 = choices[0] or {}
                finish_reason = str(c0.get("finish_reason") or "")
                msg_obj = c0.get("message") or {}
                return (
                    _extract_message_text(msg_obj),
                    str(msg_obj.get("reasoning_content") or ""),
                    finish_reason,
                    data.get("usage") or {},
                )

    return "".join(content_parts), "".join(reasoning_parts), finish_reason, usage


async def _call_vision_chat(
    client: httpx.AsyncClient,
    content_blocks: list[dict],
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    opts: dict,
    use_json_mode: bool | None = None,
    use_stream: bool | None = None,
) -> tuple[str, str, dict]:
    """
    Unified multimodal chat caller supporting:
      - DeepSeek 1M context + SSE streaming + thinking/reasoning_effort + 384K max_tokens + json_object
      - OpenAI-compatible vision relays with automatic 400 parameter negotiation
      - Google Gemini native generateContent
    Returns (raw_text, finish_reason, usage_dict).
    """
    json_mode = opts["jsonMode"] if use_json_mode is None else use_json_mode
    stream_mode = opts["useStream"] if use_stream is None else use_stream
    max_tokens = opts["maxTokens"]
    temperature = opts["temperature"]
    effort = opts["reasoningEffort"]

    if provider == "gemini":
        endpoint = (
            f"{base_url.rstrip('/')}/models/{model}:generateContent?key={api_key.strip()}"
            if "generativelanguage" in base_url
            else f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key.strip()}"
        )
        parts: list[dict] = [{"text": OMR_DSL_SYSTEM_PROMPT}]
        for blk in content_blocks:
            if blk.get("type") == "text":
                parts.append({"text": blk["text"]})
            elif blk.get("type") == "image_url":
                u = blk["image_url"]["url"]
                b64 = u.split(",", 1)[1] if "," in u else u
                parts.append({"inline_data": {"mime_type": "image/jpeg", "data": b64}})
        gen_cfg: dict = {
            "temperature": temperature,
            "maxOutputTokens": max(8192, min(65536, max_tokens)),
        }
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"
        resp = await client.post(endpoint, json={"contents": [{"parts": parts}], "generationConfig": gen_cfg})
        if resp.status_code >= 400:
            raise ValueError(f"Gemini 接口调用失败 ({resp.status_code}): {resp.text[:300]}")
        body = _parse_json_response(resp, "Gemini 接口")
        candidates = body.get("candidates") or []
        if not candidates:
            raise ValueError(f"Gemini 未返回候选结果：{str(body)[:240]}")
        cand = candidates[0]
        cparts = ((cand.get("content") or {}).get("parts")) or []
        text = "".join(str(pt.get("text") or "") for pt in cparts if isinstance(pt, dict))
        return text, str(cand.get("finishReason") or ""), body.get("usageMetadata") or {}

    ep = _resolve_endpoints(base_url, provider)
    url = ep["chat_url"]
    label = "DeepSeek 接口" if (provider == "deepseek" or ep["is_official_deepseek"]) else "OpenAI 兼容接口"
    headers = {"Authorization": f"Bearer {api_key.strip()}", "Content-Type": "application/json"}
    is_deepseek_like = provider == "deepseek" or ep["is_official_deepseek"] or "deepseek" in model.lower()

    payload: dict = {
        "model": model,
        "max_tokens": max_tokens,
        "messages": [
            {"role": "system", "content": OMR_DSL_SYSTEM_PROMPT},
            {"role": "user", "content": content_blocks},
        ],
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    if is_deepseek_like:
        if effort == "none":
            payload["thinking"] = {"type": "disabled"}
            payload["temperature"] = temperature
        else:
            # Official DeepSeek thinking_mode spec: thinking enabled + reasoning_effort (low/high/max); omit temperature
            payload["thinking"] = {"type": "enabled"}
            payload["reasoning_effort"] = effort
    else:
        payload["temperature"] = temperature

    if stream_mode:
        payload["stream"] = True
        payload["stream_options"] = {"include_usage": True}

    def _negotiate_400(cur: dict, err_text: str) -> bool:
        err_low = (err_text or "").lower()
        if "stream_options" in cur and "stream_options" in err_low:
            cur.pop("stream_options", None)
            return True
        if "reasoning_effort" in cur and ("reasoning_effort" in err_low or "effort" in err_low):
            cur.pop("reasoning_effort", None)
            return True
        if "thinking" in cur and "thinking" in err_low:
            cur.pop("thinking", None)
            return True
        if "response_format" in cur and ("response_format" in err_low or "json_object" in err_low):
            cur.pop("response_format", None)
            return True
        if "max_tokens" in cur and ("max_tokens" in err_low or "range" in err_low or "limit" in err_low):
            mt = cur["max_tokens"]
            for step_down in (65536, 32768, 16384, 8192):
                if mt > step_down:
                    cur["max_tokens"] = step_down
                    return True
            cur.pop("max_tokens", None)
            return True
        if "temperature" in cur and "temperature" in err_low:
            cur.pop("temperature", None)
            return True
        if "detail" in err_low:
            changed = False
            for msg in cur.get("messages", []):
                if isinstance(msg.get("content"), list):
                    for blk in msg["content"]:
                        if isinstance(blk, dict) and blk.get("type") == "image_url":
                            blk["image_url"].pop("detail", None)
                            changed = True
            if changed:
                return True
        return False

    if stream_mode:
        for _ in range(7):
            async with client.stream("POST", url, headers=headers, json=payload) as resp:
                if resp.status_code == 400:
                    err_body = (await resp.aread()).decode("utf-8", errors="replace")
                    if _negotiate_400(payload, err_body):
                        continue
                    raise ValueError(f"{label}返回参数错误 (400): {err_body[:320]}")
                if resp.status_code >= 400:
                    err_body = (await resp.aread()).decode("utf-8", errors="replace")
                    raise ValueError(f"{label}返回错误 ({resp.status_code}): {err_body[:320]}")
                text, reasoning, finish_reason, usage = await _consume_sse_chat_stream(resp, label)
                break
        else:
            raise ValueError(f"{label} 参数协商超出重试上限")
    else:
        resp = await client.post(url, headers=headers, json=payload)
        for _ in range(7):
            if resp.status_code != 400:
                break
            if not _negotiate_400(payload, resp.text):
                break
            resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise ValueError(f"{label}返回错误 ({resp.status_code}): {resp.text[:320]}")
        body = _parse_json_response(resp, label)
        choices = body.get("choices") or []
        if not choices:
            raise ValueError(f"{label} 未返回 choices 字段：{str(body)[:240]}")
        c0 = choices[0] or {}
        finish_reason = str(c0.get("finish_reason") or "")
        msg_obj = c0.get("message") or {}
        text = _extract_message_text(msg_obj)
        reasoning = str(msg_obj.get("reasoning_content") or "")
        usage = body.get("usage") or {}

    if not text.strip():
        # Official DeepSeek JSON Output doc: invalid JSON is sanitized into U+0020 spaces -> retry without json_mode
        if json_mode and not reasoning.strip():
            return await _call_vision_chat(
                client, content_blocks, provider, api_key, base_url, model, opts,
                use_json_mode=False, use_stream=stream_mode,
            )
        if reasoning.strip() and "{" in reasoning and '"measures"' in reasoning:
            return reasoning, finish_reason, usage
        if reasoning.strip():
            hint = (
                "思考过程达到了 max_tokens 上限，导致 JSON 正文为空。"
                if finish_reason == "length"
                else "模型仅返回了思考内容，未输出 JSON 正文。"
            )
            raise ValueError(f"{label}（{model}）{hint} 请在「高级设置」中将思考强度调为 low/none 或调大最大输出 Token。")

    return text, finish_reason, usage


# Backwards-compatible helper used by unit tests
async def _call_vision_model(
    client: httpx.AsyncClient,
    b64_img: str,
    user_prompt: str,
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    opts: dict | None = None,
    use_json_mode: bool | None = None,
) -> tuple[str, str]:
    merged = _merge_options(opts, provider, model)
    if opts is None or "useStream" not in opts:
        merged["useStream"] = False
    img_obj: dict = {"url": f"data:image/jpeg;base64,{b64_img}"}
    if merged["imageDetail"] in ("high", "original", "auto", "low"):
        img_obj["detail"] = merged["imageDetail"]
    blocks = [
        {"type": "text", "text": user_prompt},
        {"type": "image_url", "image_url": img_obj},
    ]
    txt, fr, _ = await _call_vision_chat(
        client, blocks, provider, api_key, base_url, model, merged, use_json_mode=use_json_mode
    )
    return txt, fr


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
        nums = raw_ending.strip().rstrip(".") or "1"
        return VoltaEnding(numbers=nums, position="single", openRight=False)
    if isinstance(raw_ending, dict):
        nums = str(raw_ending.get("numbers") or raw_ending.get("number") or "1").strip().rstrip(".") or "1"
        pos = str(raw_ending.get("position") or "single")
        if pos not in ("single", "start", "middle", "end"):
            pos = "single"
        return VoltaEnding(numbers=nums, position=pos, openRight=bool(raw_ending.get("openRight", False)))
    return None


def _compile_measure_staves(
    rm: dict,
    notation: str,
    clef: str,
    active_fifths: int,
    active_ts: TimeSignature,
    part_id: str,
) -> dict[str, StaffData]:
    lyrics = [str(x) for x in rm["lyrics"]] if isinstance(rm.get("lyrics"), list) else None
    chords = [str(x) for x in rm["chords"]] if isinstance(rm.get("chords"), list) else None

    # 1. Native Jianpu DSL string ("jianpu": "{5,}6,. 1/ ...")
    if isinstance(rm.get("jianpu"), str):
        evs = compile_jianpu_measure(rm["jianpu"], fifths=active_fifths, time_sig=active_ts, lyrics=lyrics, chords=chords)
        staves = {f"{part_id}:0": StaffData(events=evs)}
        if clef == "grand":
            if isinstance(rm.get("jianpuBass"), str):
                bevs = compile_jianpu_measure(rm["jianpuBass"], fifths=active_fifths, time_sig=active_ts)
            elif isinstance(rm.get("bass"), str):
                bevs = compile_staff_measure(rm["bass"], time_sig=active_ts)
            elif isinstance(rm.get("bass"), list):
                bevs = _sanitize_events(rm["bass"])
            else:
                bevs = compile_staff_measure("", time_sig=active_ts)
            staves[f"{part_id}:1"] = StaffData(events=bevs)
        return staves

    # 2. Compact Staff DSL string or Jianpu string placed in "treble" / "notes"
    tr_raw = rm.get("treble") if "treble" in rm else rm.get("notes")
    if isinstance(tr_raw, str):
        if notation == "jianpu" and not re.search(r"[A-Ga-g][#b]?\d", tr_raw):
            tr_evs = compile_jianpu_measure(tr_raw, fifths=active_fifths, time_sig=active_ts, lyrics=lyrics, chords=chords)
        else:
            tr_evs = compile_staff_measure(tr_raw, time_sig=active_ts, lyrics=lyrics, chords=chords)
    elif isinstance(tr_raw, list):
        tr_evs = _sanitize_events(tr_raw)
    else:
        tr_evs = compile_staff_measure("", time_sig=active_ts)

    staves = {f"{part_id}:0": StaffData(events=tr_evs)}
    if clef == "grand":
        bs_raw = rm.get("bass")
        if isinstance(bs_raw, str):
            bs_evs = compile_staff_measure(bs_raw, time_sig=active_ts)
        elif isinstance(bs_raw, list):
            bs_evs = _sanitize_events(bs_raw)
        else:
            bs_evs = compile_staff_measure("", time_sig=active_ts)
        staves[f"{part_id}:1"] = StaffData(events=bs_evs)
    return staves


async def recognize_score_ai_vision(
    data: bytes,
    filename: str,
    api_key: str,
    base_url: str = "https://api.deepseek.com",
    model: str = "deepseek-flash",
    provider: str = "deepseek",
    save_preview_dir: Path | None = None,
    preview_url_prefix: str = "",
    options: dict | None = None,
) -> OmrResult:
    if not api_key.strip():
        raise ValueError("AI 视觉识谱需要提供有效的 API Key。")

    opts = _merge_options(options, provider, model)
    ep = _resolve_endpoints(base_url, provider)
    all_warnings: list[str] = []

    # Auto-guard: official DeepSeek only supports vision on deepseek-flash (not deepseek-v4-pro / deepseek-chat)
    effective_model = model.strip() or ("deepseek-flash" if provider == "deepseek" else "gpt-4o")
    if ep["is_official_deepseek"] and effective_model in ("deepseek-chat", "deepseek-reasoner", "deepseek-v4-pro"):
        all_warnings.append(
            f"官方模型 {effective_model} 不支持图像理解输入，已自动切换至官方 1M 上下文视觉模型 deepseek-flash。"
        )
        effective_model = "deepseek-flash"

    # Rasterize at higher ~187 DPI (2.6x) so low-octave dots, grace slashes & 1./2. brackets are razor sharp
    images = rasterize_input_to_images(data, filename, max_pages=opts["maxPages"], pdf_scale=2.6, max_width=opts["imageMaxWidth"])
    if not images:
        raise ValueError("无法从上传的文件中解析出有效图像页。")

    preview_urls: list[str] = []
    if save_preview_dir is not None:
        save_preview_dir.mkdir(parents=True, exist_ok=True)
        for p_idx, img in enumerate(images):
            pname = f"omr_ai_{uuid.uuid4().hex[:8]}_p{p_idx + 1}.png"
            img.save(save_preview_dir / pname, format="PNG")
            preview_urls.append(f"{preview_url_prefix}/{pname}")

    uploaded_file_ids: list[str] = []
    ocr_pages_text: list[str] = []
    total_prompt_tokens = 0
    total_completion_tokens = 0
    total_strips_sent = 0

    async with httpx.AsyncClient(timeout=float(opts["timeoutSec"])) as client:
        try:
            # Stage 1: Optional Official DeepSeek OCR API (/v1/tools/ocr) for exact text/header/lyric/box grounding!
            want_ocr = (
                opts["pipelineMode"] == "ocr-vision"
                and opts["ocrPurpose"] != "off"
                and (provider == "deepseek" or ep["is_official_deepseek"])
            )
            if want_ocr:
                try:
                    ocr_pages_text = await call_deepseek_ocr(
                        client,
                        ep["ocr_url"],
                        api_key,
                        data,
                        filename,
                        purpose=opts["ocrPurpose"],
                    )
                except Exception as ocr_exc:
                    # Non-fatal: e.g. third-party DeepSeek-compatible gateway without /v1/tools/ocr
                    all_warnings.append(f"OCR 预提取已跳过（自动降级为高清分条纯视觉）：{str(ocr_exc)[:120]}")
                    ocr_pages_text = []

            # Stage 2: Build image payloads per page (Overview + Smart Zero-Downscale Horizontal Strips)
            # Determine whether to upload via DeepSeek Files API (/files) or inline Base64
            page_bundles: list[list[tuple[str, bytes]]] = []  # per page: [(label, jpeg_bytes), ...]
            total_jpeg_bytes = 0
            for p_idx, img in enumerate(images):
                items: list[tuple[str, bytes]] = []
                strips = slice_page_into_smart_strips(img) if opts["sliceStrips"] else []
                if strips:
                    # Overview at moderate 1450px width + full-sharpness native strips (<1.55M px -> 0 auto-downscale!)
                    ov_bytes = _encode_jpeg(img, max_width=min(1450, opts["imageMaxWidth"]), quality=86)
                    items.append((f"[Page {p_idx + 1} Full Overview]", ov_bytes))
                    total_jpeg_bytes += len(ov_bytes)
                    for s_i, st_img in enumerate(strips):
                        st_bytes = _encode_jpeg(st_img, max_width=opts["imageMaxWidth"], quality=opts["imageQuality"])
                        items.append((f"[Page {p_idx + 1} High-Res Strip {s_i + 1}/{len(strips)} (top-to-bottom)]", st_bytes))
                        total_jpeg_bytes += len(st_bytes)
                        total_strips_sent += 1
                else:
                    full_bytes = _encode_jpeg(img, max_width=opts["imageMaxWidth"], quality=opts["imageQuality"])
                    items.append((f"[Page {p_idx + 1} Full Image]", full_bytes))
                    total_jpeg_bytes += len(full_bytes)
                page_bundles.append(items)

            use_files_api = (
                ep["is_official_deepseek"]
                and provider != "gemini"
                and (
                    opts["filesApiMode"] == "files-api"
                    or (opts["filesApiMode"] == "auto" and total_jpeg_bytes > 18 * 1024 * 1024)
                )
            )

            async def _make_img_block(jpeg_bytes: bytes, tag_name: str) -> dict:
                if use_files_api:
                    fid = await upload_deepseek_file(client, ep["files_url"], api_key, jpeg_bytes, tag_name)
                    uploaded_file_ids.append(fid)
                    return {"type": "file", "file_id": fid}
                b64 = base64.b64encode(jpeg_bytes).decode("ascii")
                img_obj: dict = {"url": f"data:image/jpeg;base64,{b64}"}
                if opts["imageDetail"] in ("high", "original", "auto", "low"):
                    img_obj["detail"] = opts["imageDetail"]
                return {"type": "image_url", "image_url": img_obj}

            # Stage 3: Group pages into 1M-Context Batches (or 1 page per batch in page-by-page compatibility mode)
            batch_size = 1 if opts["pipelineMode"] == "page-by-page" else opts["batchPages"]
            batches = [list(range(i, min(len(images), i + batch_size))) for i in range(0, len(images), batch_size)]

            part_id = "part_1"
            all_measures: list[Measure] = []
            total_notes = 0
            detected_title = filename.rsplit(".", 1)[0]
            detected_subtitle = "AI 视觉识别乐谱"
            detected_composer = ""
            detected_notation = "jianpu"
            default_tempo = 96.0
            default_ts = TimeSignature(beats=4, beatType=4)
            default_key = 0
            clef = "treble"
            open_ending_num: str | None = None
            repeat_count = 0
            volta_count = 0
            beat_ok_measures = 0

            hint_clause = f"\nUser extra instruction: {opts['customHint']}" if opts["customHint"] else ""

            for b_idx, page_indices in enumerate(batches):
                blocks: list[dict] = []
                p_first = page_indices[0] + 1
                p_last = page_indices[-1] + 1

                if b_idx == 0:
                    intro_text = (
                        f"Transcribe pages {p_first}..{p_last} (total {len(page_indices)} page(s)) of this sheet music "
                        "into ONE unified strict ASCII JSON object using the compact Musical DSL. "
                        "Read the Full Overview for structure/headers/volta spans, and read each High-Res Strip in order "
                        "so every octave dot, underline, grace note, accidental, slur, tie, and intro/repeat bar is 100% accurate."
                        f"{hint_clause}"
                    )
                else:
                    intro_text = (
                        f"Continue transcribing pages {p_first}..{p_last} into strict ASCII JSON. "
                        f"Previous context: notation={detected_notation}, keySignature={default_key}, "
                        f"timeSignature={default_ts.beats}/{default_ts.beatType}, clef={clef}, "
                        f"openVoltaEnding={open_ending_num or 'none'}."
                        f"{hint_clause}"
                    )
                blocks.append({"type": "text", "text": intro_text})

                # Attach OCR ground-truth text + image blocks per page in exact reading order
                for p_i in page_indices:
                    if p_i < len(ocr_pages_text) and ocr_pages_text[p_i].strip():
                        ocr_snippet = ocr_pages_text[p_i][:6000]
                        blocks.append({
                            "type": "text",
                            "text": f"=== Page {p_i + 1} DeepSeek OCR Ground-Truth Text (anchor title, 1=key, tempo, lyrics & numbers) ===\n{ocr_snippet}",
                        })
                    for idx_im, (lbl, jbytes) in enumerate(page_bundles[p_i]):
                        blocks.append({"type": "text", "text": lbl})
                        blocks.append(await _make_img_block(jbytes, f"p{p_i + 1}_{idx_im}.jpg"))

                parsed: dict | None = None
                repair_notes: list[str] = []
                last_err: Exception | None = None
                attempts = 1 + opts["maxRetries"]

                for attempt in range(attempts):
                    call_blocks = list(blocks)
                    if attempt > 0:
                        call_blocks.append({
                            "type": "text",
                            "text": "CRITICAL RETRY REMINDER: Output strictly valid ASCII JSON using straight double quotes \" and curly braces {}. Use the compact Jianpu/Staff DSL strings per measure.",
                        })
                    try:
                        raw_text, finish_reason, usage = await _call_vision_chat(
                            client, call_blocks, provider, api_key, base_url, effective_model, opts
                        )
                        total_prompt_tokens += int(usage.get("prompt_tokens") or 0)
                        total_completion_tokens += int(usage.get("completion_tokens") or 0)
                        parsed, repair_notes = _extract_json(
                            raw_text,
                            finish_reason=finish_reason,
                            model=effective_model,
                            auto_repair=opts["autoRepairJson"],
                        )
                        break
                    except (httpx.TimeoutException, httpx.TransportError) as net_err:
                        last_err = ValueError(f"网络或读取超时：{net_err}")
                        if attempt + 1 < attempts:
                            await asyncio.sleep(1.5 * (attempt + 1))
                    except Exception as exc:
                        last_err = exc
                        msg_low = str(exc).lower()
                        if any(code in msg_low for code in ("(401)", "(402)", "(403)", "(404)", "api key", "余额不足")):
                            raise
                        if attempt + 1 < attempts:
                            await asyncio.sleep(1.0 * (attempt + 1))

                if parsed is None:
                    raise last_err or ValueError("AI 视觉识谱未能解析出有效结果。")

                for rn in repair_notes:
                    all_warnings.append(rn)

                if b_idx == 0:
                    detected_title = str(parsed.get("title") or detected_title).strip() or detected_title
                    if parsed.get("subtitle"):
                        detected_subtitle = str(parsed["subtitle"]).strip()
                    detected_composer = str(parsed.get("composer") or "").strip()
                    not_raw = str(parsed.get("notation") or "").lower()
                    if not_raw in ("jianpu", "staff"):
                        detected_notation = not_raw
                    t_val = parsed.get("tempo") if parsed.get("tempo") is not None else parsed.get("defaultTempo", 96)
                    try:
                        default_tempo = max(20.0, min(320.0, float(t_val or 96)))
                    except Exception:
                        default_tempo = 96.0
                    ts_parsed = parse_time_signature(
                        parsed.get("timeSignature") or parsed.get("defaultTimeSignature"),
                        fallback=default_ts,
                    )
                    if ts_parsed:
                        default_ts = ts_parsed
                    raw_k = parsed.get("key") if parsed.get("key") is not None else parsed.get("defaultKeySignature")
                    default_key = parse_key_to_fifths(raw_k, fallback=0)
                    c_raw = str(parsed.get("clef") or "treble").lower()
                    if c_raw in ("treble", "bass", "grand", "alto"):
                        clef = c_raw

                active_ts = default_ts
                active_fifths = default_key
                raw_measures = parsed.get("measures") or []

                for rm in raw_measures:
                    if not isinstance(rm, dict):
                        continue

                    ts_override = parse_time_signature(rm.get("timeSignature"), fallback=None)
                    if ts_override:
                        active_ts = ts_override

                    ks_override: int | None = None
                    if rm.get("key") is not None or rm.get("keySignature") is not None:
                        rk = rm.get("key") if rm.get("key") is not None else rm.get("keySignature")
                        ks_val = parse_key_to_fifths(rk, fallback=active_fifths)
                        if ks_val != active_fifths:
                            ks_override = ks_val
                            active_fifths = ks_val

                    tempo_override: float | None = None
                    if rm.get("tempo") is not None:
                        try:
                            tempo_override = max(20.0, min(320.0, float(rm["tempo"])))
                        except Exception:
                            pass

                    staves = _compile_measure_staves(
                        rm,
                        notation=detected_notation,
                        clef=clef,
                        active_fifths=active_fifths,
                        active_ts=active_ts,
                        part_id=part_id,
                    )
                    tr_evs = staves[f"{part_id}:0"].events
                    total_notes += sum(len(e.pitches) for e in tr_evs if e.type == "note")
                    if f"{part_id}:1" in staves:
                        total_notes += sum(len(e.pitches) for e in staves[f"{part_id}:1"].events if e.type == "note")

                    cap_q = active_ts.beats * (4.0 / max(1, active_ts.beatType))
                    used_q = sum(event_quarter_beats(e) for e in tr_evs)
                    if abs(used_q - cap_q) <= 0.15:
                        beat_ok_measures += 1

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
                    barline = "repeat-end" if rep_e else ("repeat-start" if rep_s else "normal")

                    all_measures.append(
                        Measure(
                            id=_uid("m"),
                            number=len(all_measures) + 1,
                            timeSignature=ts_override,
                            keySignature=ks_override,
                            tempo=tempo_override,
                            rehearsalMark=rm.get("rehearsalMark") or rm.get("rehearsal") or None,
                            barline=barline,
                            repeatStart=rep_s,
                            repeatEnd=rep_e,
                            repeatTimes=rep_times,
                            ending=ending_obj,
                            introParenStart=bool(rm.get("introParenStart") or rm.get("introStart", False)),
                            introParenEnd=bool(rm.get("introParenEnd") or rm.get("introEnd", False)),
                            segno=bool(rm.get("segno", False)),
                            coda=bool(rm.get("coda", False)),
                            navJump=nav_jump,
                            staves=staves,
                        )
                    )
        finally:
            for fid in uploaded_file_ids:
                await delete_deepseek_file(client, ep["files_url"], api_key, fid)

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
        parts=[
            Part(
                id=part_id,
                name="钢琴" if clef == "grand" else "主旋律",
                instrument="piano",
                clef=clef,
            )
        ],
        measures=all_measures,
    )

    ocr_tag = f"OCR 辅助({len(ocr_pages_text)}页) + " if ocr_pages_text else ""
    strip_tag = f"高清防缩放分条({total_strips_sent}条) + " if total_strips_sent > 0 else ""
    tok_tag = (
        f" · Token {total_prompt_tokens}+{total_completion_tokens}"
        if (total_prompt_tokens or total_completion_tokens)
        else ""
    )
    summary = (
        f"识别完成 [{ocr_tag}{strip_tag}1M 上下文编译]：共 {len(images)} 页 → {len(all_measures)} 小节、"
        f"{total_notes} 音符（拍数吻合 {beat_ok_measures}/{len(all_measures)} 小节，"
        f"{repeat_count} 处反复，{volta_count} 处房子）{tok_tag}。"
    )

    return OmrResult(
        score=score,
        engine=f"ai-vision:{provider}/{effective_model}",
        confidence=round(min(0.97, 0.78 + 0.18 * (beat_ok_measures / max(1, len(all_measures)))), 2),
        warnings=[summary, *all_warnings],
        previewImages=preview_urls,
        detectedStaffCount=len(all_measures),
        detectedNoteCount=total_notes,
    )
