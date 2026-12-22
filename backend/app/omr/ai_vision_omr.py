from __future__ import annotations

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
Output ONLY valid raw JSON matching this exact schema:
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
      "rehearsalMark": null,
      "timeSignature": null,
      "keySignature": null,
      "tempo": null,
      "repeatStart": false,
      "repeatEnd": false,
      "repeatTimes": 2,
      "introParenStart": false,
      "introParenEnd": false,
      "segno": false,
      "coda": false,
      "navJump": null,
      "ending": null,
      "treble": [
        {
          "type": "note" | "rest",
          "pitches": [{"step": "C"|"D"|"E"|"F"|"G"|"A"|"B", "octave": 4, "alter": 0, "tiedToNext": false}],
          "duration": "whole"|"half"|"quarter"|"eighth"|"16th"|"32nd",
          "dots": 0,
          "graceNotes": [],
          "chordSymbol": null,
          "lyric": null,
          "dynamic": null,
          "articulation": null,
          "slur": null
        }
      ],
      "bass": []
    }
  ]
}

CRITICAL TRANSCRIPTION RULES (read every symbol with extreme care):
1. NEVER skip intro measures, pickup measures (弱起), full-measure rests (0 0 0 0), or short cue bars! Count EVERY barline from top-left to bottom-right.
2. defaultKeySignature is circle-of-fifths integer (-7..7): C=0, G=1, D=2, A=3, E=4, B=5, F#=6, F=-1, Bb=-2, Eb=-3, Ab=-4, Db=-5.
3. For Jianpu (1 2 3 4 5 6 7) with e.g. 1=F:
   - Middle octave: 1=F4, 2=G4, 3=A4, 4=Bb4, #4=B4, 5=C5, 6=D5, 7=E5.
   - Dots BELOW digit shift down 1 octave per dot (e.g. 5. = C4, 6. = D4, 7. = E4).
   - Dots ABOVE digit shift up 1 octave per dot.
   - Dashes "-" prolong by 1 beat each (e.g. "6 - - -" = whole note, "3 - 7 -" = two half notes, "2 - - 2_3" = dotted-half + two eighths).
   - Underlines halve duration (1 underline = eighth, 2 underlines = 16th).
   - "0 0 0 0" = whole rest.
4. REPEAT BARLINES & NAVIGATION (CRITICAL!):
   - If a measure starts with "||:" (forward repeat dots on left), set "repeatStart": true.
   - If a measure ends with ":||" (backward repeat dots on right), set "repeatEnd": true. A single measure CAN have BOTH repeatStart and repeatEnd!
   - If parentheses enclose an intro section "( ... )", set "introParenStart": true on the opening bar and "introParenEnd": true on the closing bar.
   - VOLTA ENDINGS (一房子 / 二房子 / 1. / 2. brackets): Look ABOVE the staff/digits for horizontal bracket lines labeled "1." / "2." / "1,2." / "3.". EVEN IF A BRACKET SPANS 4 TO 12 MEASURES OR CROSSES A LINE BREAK, mark EVERY measure under that bracket:
     - Single measure bracket: {"numbers": "1", "position": "single", "openRight": false}
     - Multi-measure bracket: first measure "start", EVERY intermediate measure "middle", final measure "end" (set "openRight": true for open-ended 2nd endings).
   - Mark "segno": true for 𝄋, "coda": true for 𝄌, and "navJump" as one of: "D.C.", "D.C. al Fine", "D.C. al Coda", "D.S.", "D.S. al Fine", "D.S. al Coda", "To Coda", "Fine".
5. GRACE NOTES (前倚音, tiny digits/notes before main note): put them in "graceNotes": [{"step": "...", "octave": 4, "alter": 0}].
6. ARTICULATIONS / ORNAMENTS: "mordent" (~), "trill" (tr / ~~~), "breath" (v / '), "fermata", "staccato", "accent", "tenuto".
7. SLURS & TIES: Use "slur": "start" / "end" for curved phrase arcs; use "tiedToNext": true on the pitch when the arc connects two IDENTICAL pitches (especially across barlines!).
8. If single staff/melody, leave "bass": [] and set "clef": "treble". If piano grand staff, populate both "treble" and "bass" and set "clef": "grand".
9. Output ONLY raw JSON without markdown fences or prose."""

VALID_STEPS = {"C", "D", "E", "F", "G", "A", "B"}
VALID_DURS = {"whole", "half", "quarter", "eighth", "16th", "32nd"}
VALID_ARTS = {"staccato", "accent", "tenuto", "fermata", "trill", "mordent", "breath"}
VALID_NAVS = {"D.C.", "D.C. al Fine", "D.C. al Coda", "D.S.", "D.S. al Fine", "D.S. al Coda", "To Coda", "Fine"}


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _extract_json(text: str, finish_reason: str = "", model: str = "") -> dict:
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
            "建议确认模型支持视觉识谱，或重试/更换为 deepseek-flash（非思考模式）/ gpt-4o / gemini-2.5-flash。"
        )
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", cleaned, re.DOTALL)
    if m:
        cleaned = m.group(1)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        snippet = cleaned[:220].replace("\n", " ")
        trunc = "（可能输出被截断，未闭合 JSON）" if finish_reason == "length" else ""
        raise ValueError(f"模型未返回有效 JSON 对象{trunc}：{snippet}")
    candidate = cleaned[start:end + 1]
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        # Remove trailing commas before } or ] that some models emit
        repaired = re.sub(r",\s*([}\]])", r"\1", candidate)
        try:
            return json.loads(repaired)
        except json.JSONDecodeError as exc:
            snippet = candidate[:220].replace("\n", " ")
            trunc = "输出可能已达到 token 上限被截断。" if finish_reason == "length" else ""
            raise ValueError(f"乐谱 JSON 解析失败（{exc.msg}）。{trunc}返回片段：{snippet}") from exc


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
) -> tuple[str, str]:
    """Returns (raw_text, finish_reason) with defensive handling for DeepSeek thinking models & gateways."""
    if provider == "gemini":
        endpoint = (
            f"{base_url.rstrip('/')}/models/{model}:generateContent?key={api_key.strip()}"
            if "generativelanguage" in base_url
            else f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key.strip()}"
        )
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
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json",
                    "maxOutputTokens": 16384,
                },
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

    payload: dict = {
        "model": model,
        "temperature": 0.1,
        "max_tokens": 16384,
        "messages": [
            {"role": "system", "content": OMR_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": user_prompt},
                    {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64_img}", "detail": "high"}},
                ],
            },
        ],
    }
    # DeepSeek Flash / V4 vision enables thinking mode by default, which can burn the entire max_tokens
    # budget inside reasoning_content and leave message.content empty (""). Disable thinking for direct JSON OMR.
    if is_deepseek_like:
        payload["thinking"] = {"type": "disabled"}

    async def _post_with_fallbacks(cur_payload: dict) -> httpx.Response:
        r = await client.post(url, headers=headers, json=cur_payload)
        for _ in range(4):
            if r.status_code != 400:
                break
            err_low = (r.text or "").lower()
            changed = False
            if "thinking" in cur_payload and "thinking" in err_low:
                cur_payload.pop("thinking", None)
                changed = True
            elif "max_tokens" in cur_payload and "max_tokens" in err_low:
                if cur_payload["max_tokens"] > 8192:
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
        # Some reasoning models finish writing JSON inside reasoning_content or exhaust max_tokens while thinking
        if reasoning.strip() and "{" in reasoning and '"measures"' in reasoning:
            return reasoning, finish_reason
        if reasoning.strip():
            hint = (
                "思考过程耗尽了输出 token 上限，导致正文为空。"
                if finish_reason == "length"
                else "模型仅输出了思考过程，未输出 JSON 正文。"
            )
            raise ValueError(
                f"{label}（{model}）{hint} 请检查所选模型或网关是否支持关闭 thinking / 提高 max_tokens。"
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
) -> OmrResult:
    if not api_key.strip():
        raise ValueError("AI 视觉识谱需要提供有效的 API Key。")

    # Higher fidelity page limit & crisp image resolution so tiny grace notes / 1. / 2. / ~ / v remain sharp!
    images = rasterize_input_to_images(data, filename, max_pages=6)
    preview_urls: list[str] = []
    b64_images: list[str] = []

    if save_preview_dir is not None:
        save_preview_dir.mkdir(parents=True, exist_ok=True)

    for p_idx, img in enumerate(images):
        if save_preview_dir is not None:
            pname = f"omr_ai_{uuid.uuid4().hex[:8]}_p{p_idx + 1}.png"
            img.save(save_preview_dir / pname, format="PNG")
            preview_urls.append(f"{preview_url_prefix}/{pname}")
        send_img = img
        if send_img.width > 2200:
            ratio = 2200 / send_img.width
            send_img = send_img.resize((2200, int(send_img.height * ratio)))
        buf = io.BytesIO()
        send_img.save(buf, format="JPEG", quality=92)
        b64_images.append(base64.b64encode(buf.getvalue()).decode("ascii"))

    # Process page-by-page so long multi-page scores never truncate mid-JSON and cross-page volta brackets stay linked!
    part_id = "part_1"
    all_measures: list[Measure] = []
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

    async with httpx.AsyncClient(timeout=180.0) as client:
        for p_idx, b64 in enumerate(b64_images):
            if p_idx == 0:
                prompt = (
                    "Transcribe page 1 of this sheet music completely. "
                    "Be sure NOT to omit any intro measures, rest bars, repeat signs (||: / :||), "
                    "volta endings (1. / 2. including wide multi-measure brackets), intro parentheses, grace notes, or ornaments."
                )
            else:
                prompt = (
                    f"Transcribe page {p_idx + 1} continuing from previous pages. "
                    f"Context: keySignature={default_key}, timeSignature={default_ts.beats}/{default_ts.beatType}, clef={clef}, "
                    f"openVoltaEnding={open_ending_num or 'none'}. "
                    "If an ending bracket continues from the previous page, mark those measures as position 'middle' until 'end'."
                )
            raw_text, finish_reason = await _call_vision_model(client, b64, prompt, provider, api_key, base_url, model)
            parsed = _extract_json(raw_text, finish_reason=finish_reason, model=model)

            if p_idx == 0:
                detected_title = str(parsed.get("title") or detected_title)
                if parsed.get("subtitle"):
                    detected_subtitle = str(parsed["subtitle"])
                detected_composer = str(parsed.get("composer") or "")
                default_tempo = max(20.0, min(320.0, float(parsed.get("defaultTempo", 96) or 96)))
                ts_raw = parsed.get("defaultTimeSignature") or {}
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
                    # Keep multi-measure bracket continuous even if model forgot to repeat "middle"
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

    # Ensure final measure has final barline unless it's a repeat-end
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

    return OmrResult(
        score=score,
        engine=f"ai-vision:{provider}/{model}",
        confidence=0.92,
        warnings=[
            f"AI 视觉识别完成（共 {len(b64_images)} 页）：识别 {len(all_measures)} 个小节、{total_notes} 个音符、"
            f"{repeat_count} 处反复记号、{volta_count} 处一/二房子标记。应用后可开启「对照原谱」边看边校对微调。"
        ],
        previewImages=preview_urls,
        detectedStaffCount=len(all_measures),
        detectedNoteCount=total_notes,
    )
