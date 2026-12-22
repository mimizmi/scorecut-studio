from __future__ import annotations

import json
import subprocess
import uuid
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from .audio.analyzer import analyze_audio_file, transcribe_audio_melody_to_score
from .runtime_paths import get_ffmpeg_executable, get_frontend_dist_dir, subprocess_no_window_kwargs
from .models import (
    AudioTrack,
    CreateProjectRequest,
    OmrResult,
    ProjectData,
    ProjectSummary,
)
from .omr.ai_vision_omr import recognize_score_ai_vision
from .omr.local_omr import recognize_score_local
from .parsers.abc_parser import parse_abc_text
from .parsers.midi_parser import export_midi, parse_midi_bytes
from .parsers.musicxml_parser import export_musicxml, parse_musicxml_bytes
from .storage import (
    create_project,
    delete_project,
    duplicate_project,
    ensure_default_project,
    exports_dir,
    list_projects,
    load_project,
    media_dir,
    save_project,
)
from .video.exporter import VideoExportSession

TRACK_COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#2dd4bf"]

app = FastAPI(title="ScoreCut Studio API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "service": "ScoreCut Studio"}


# ---------------------------------------------------------------------------
# Project Management CRUD
# ---------------------------------------------------------------------------

@app.get("/api/projects", response_model=list[ProjectSummary])
def api_list_projects() -> list[ProjectSummary]:
    return list_projects()


@app.get("/api/projects/default", response_model=ProjectData)
def api_default_project() -> ProjectData:
    return ensure_default_project()


@app.post("/api/projects", response_model=ProjectData)
def api_create_project(req: CreateProjectRequest) -> ProjectData:
    return create_project(req)


@app.get("/api/projects/{project_id}", response_model=ProjectData)
def api_get_project(project_id: str) -> ProjectData:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    return proj


@app.put("/api/projects/{project_id}", response_model=ProjectData)
def api_save_project(project_id: str, project: ProjectData) -> ProjectData:
    if project.id != project_id:
        project.id = project_id
    return save_project(project)


@app.post("/api/projects/{project_id}/duplicate", response_model=ProjectData)
def api_duplicate_project(project_id: str, name: str | None = None) -> ProjectData:
    copied = duplicate_project(project_id, new_name=name)
    if not copied:
        raise HTTPException(status_code=404, detail="原项目不存在")
    return copied


@app.delete("/api/projects/{project_id}")
def api_delete_project(project_id: str) -> dict:
    ok = delete_project(project_id)
    if not ok:
        raise HTTPException(status_code=404, detail="项目不存在")
    return {"deleted": True, "id": project_id}


# ---------------------------------------------------------------------------
# Score Import & Export (MusicXML, MIDI, ABC) + OMR (Image / PDF)
# ---------------------------------------------------------------------------

@app.post("/api/projects/{project_id}/import/score")
async def api_import_score(project_id: str, file: UploadFile = File(...)) -> dict:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")

    fname = file.filename or "score"
    lower = fname.lower()
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="上传文件为空")

    try:
        if lower.endswith((".xml", ".musicxml", ".mxl")):
            score = parse_musicxml_bytes(data, fname)
            source = "musicxml"
        elif lower.endswith((".mid", ".midi")):
            score = parse_midi_bytes(data, fname)
            source = "midi"
        elif lower.endswith((".abc", ".txt")):
            score = parse_abc_text(data.decode("utf-8", errors="replace"), fname)
            source = "abc"
        else:
            raise HTTPException(
                status_code=400,
                detail="不支持的数字曲谱格式，请上传 MusicXML (.xml/.musicxml/.mxl)、MIDI (.mid/.midi) 或 ABC (.abc)。",
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"曲谱解析失败: {exc}") from exc

    return {"score": score.model_dump(), "source": source, "filename": fname}


@app.post("/api/projects/{project_id}/import/omr", response_model=OmrResult)
async def api_import_omr(
    project_id: str,
    file: UploadFile = File(...),
    mode: str = Form("local"),
    provider: str = Form("openai"),
    apiKey: str = Form(""),
    baseUrl: str = Form("https://api.openai.com/v1"),
    model: str = Form("gpt-4o"),
    options: str = Form("{}"),
) -> OmrResult:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")

    fname = file.filename or "sheet.png"
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="上传文件为空")

    preview_dir = media_dir(project_id)
    preview_prefix = f"/api/projects/{project_id}/media"

    try:
        if mode == "ai-vision":
            import json as _json
            try:
                parsed_opts = _json.loads(options) if options else {}
            except Exception:
                parsed_opts = {}
            return await recognize_score_ai_vision(
                data=data,
                filename=fname,
                api_key=apiKey,
                base_url=baseUrl,
                model=model,
                provider=provider,
                save_preview_dir=preview_dir,
                preview_url_prefix=preview_prefix,
                options=parsed_opts,
            )
        return recognize_score_local(
            data=data,
            filename=fname,
            save_preview_dir=preview_dir,
            preview_url_prefix=preview_prefix,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"曲谱识别失败: {exc}") from exc


@app.get("/api/projects/{project_id}/export/musicxml")
def api_export_musicxml(project_id: str) -> Response:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    xml_str = export_musicxml(proj.score)
    return Response(
        content=xml_str.encode("utf-8"),
        media_type="application/vnd.recordare.musicxml+xml",
        headers={"Content-Disposition": f'attachment; filename="{proj.id}.musicxml"'},
    )


@app.get("/api/projects/{project_id}/export/midi")
def api_export_midi(project_id: str) -> Response:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    midi_bytes = export_midi(proj.score)
    return Response(
        content=midi_bytes,
        media_type="audio/midi",
        headers={"Content-Disposition": f'attachment; filename="{proj.id}.mid"'},
    )


# ---------------------------------------------------------------------------
# Audio Tracks & Auto-Recognition (BPM, Beats, Downbeats, Key, Melody)
# ---------------------------------------------------------------------------

@app.post("/api/projects/{project_id}/audio/upload", response_model=AudioTrack)
async def api_upload_audio(project_id: str, file: UploadFile = File(...)) -> AudioTrack:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")

    orig_name = file.filename or "audio.mp3"
    ext = Path(orig_name).suffix.lower() or ".mp3"
    track_id = f"trk_{uuid.uuid4().hex[:8]}"
    stored_name = f"{track_id}{ext}"
    dest = media_dir(project_id) / stored_name

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="音频文件为空")
    dest.write_bytes(data)

    beats_per_m = proj.score.defaultTimeSignature.beats
    try:
        analysis = analyze_audio_file(dest, beats_per_measure=beats_per_m)
    except Exception as exc:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"音频解析失败: {exc}") from exc

    color = TRACK_COLORS[len(proj.audioTracks) % len(TRACK_COLORS)]
    track = AudioTrack(
        id=track_id,
        name=Path(orig_name).stem,
        filename=stored_name,
        url=f"/api/projects/{project_id}/media/{stored_name}",
        duration=analysis.duration,
        offsetSec=0.0,
        trimStartSec=0.0,
        trimEndSec=analysis.duration,
        volume=1.0,
        pan=0.0,
        muted=False,
        solo=False,
        color=color,
        analysis=analysis,
    )
    proj.audioTracks.append(track)
    save_project(proj)
    return track


@app.post("/api/projects/{project_id}/audio/{track_id}/analyze")
def api_reanalyze_audio(project_id: str, track_id: str, beatsPerMeasure: int = 4) -> dict:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    track = next((t for t in proj.audioTracks if t.id == track_id), None)
    if not track:
        raise HTTPException(status_code=404, detail="音轨不存在")
    fpath = media_dir(project_id) / track.filename
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="音频文件缺失")
    analysis = analyze_audio_file(fpath, beats_per_measure=max(1, min(12, beatsPerMeasure)))
    track.analysis = analysis
    track.duration = analysis.duration
    if track.trimEndSec <= 0 or track.trimEndSec > analysis.duration:
        track.trimEndSec = analysis.duration
    save_project(proj)
    return {"trackId": track_id, "analysis": analysis.model_dump()}


@app.post("/api/projects/{project_id}/audio/{track_id}/transcribe")
def api_transcribe_audio(project_id: str, track_id: str, beatsPerMeasure: int = 4) -> dict:
    proj = load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    track = next((t for t in proj.audioTracks if t.id == track_id), None)
    if not track:
        raise HTTPException(status_code=404, detail="音轨不存在")
    fpath = media_dir(project_id) / track.filename
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="音频文件缺失")
    try:
        score, analysis = transcribe_audio_melody_to_score(
            fpath, track.name, beats_per_measure=max(1, min(12, beatsPerMeasure))
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"音频旋律识别失败: {exc}") from exc
    return {"score": score.model_dump(), "analysis": analysis.model_dump()}


# ---------------------------------------------------------------------------
# Media & Exported Video Serving
# ---------------------------------------------------------------------------

@app.get("/api/projects/{project_id}/media/{filename}")
def api_get_media(
    project_id: str,
    filename: str,
    format: str | None = None,
) -> FileResponse:
    safe_name = Path(filename).name
    mdir = media_dir(project_id)
    fpath = mdir / safe_name
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="媒体文件不存在")

    # Universal 16-bit 44.1kHz stereo PCM WAV fallback via bundled FFmpeg for codecs
    # unsupported by stock Electron/Chromium WebAudio (e.g. .m4a / .aac / .wma / 24-bit extensible WAV)
    if format == "wav":
        wav_cache = mdir / f".{safe_name}.pcm16_preview.wav"
        if not wav_cache.exists() or wav_cache.stat().st_mtime < fpath.stat().st_mtime:
            cmd = [
                get_ffmpeg_executable(),
                "-y",
                "-v", "error",
                "-i", str(fpath),
                "-vn",
                "-ac", "2",
                "-ar", "44100",
                "-c:a", "pcm_s16le",
                str(wav_cache),
            ]
            proc = subprocess.run(cmd, capture_output=True, check=False, **subprocess_no_window_kwargs())
            if proc.returncode != 0 or not wav_cache.exists():
                err = proc.stderr.decode("utf-8", errors="replace").strip()
                raise HTTPException(status_code=422, detail=f"FFmpeg 预览音频转码失败: {err or '未知错误'}")
        return FileResponse(wav_cache, media_type="audio/wav")

    return FileResponse(fpath)


@app.get("/api/projects/{project_id}/exports")
def api_list_exports(project_id: str) -> list[dict]:
    edir = exports_dir(project_id)
    items: list[dict] = []
    for p in sorted(edir.glob("*.mp4"), key=lambda x: x.stat().st_mtime, reverse=True):
        st = p.stat()
        items.append({
            "filename": p.name,
            "sizeBytes": st.st_size,
            "url": f"/api/projects/{project_id}/exports/{p.name}",
            "modifiedAt": st.st_mtime,
        })
    return items


@app.get("/api/projects/{project_id}/exports/{filename}")
def api_get_export(project_id: str, filename: str) -> FileResponse:
    safe_name = Path(filename).name
    fpath = exports_dir(project_id) / safe_name
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="导出文件不存在")
    return FileResponse(
        fpath,
        media_type="video/mp4",
        filename=safe_name,
    )


# ---------------------------------------------------------------------------
# Streaming Video Export over WebSocket -> FFmpeg H.264/AAC MP4
# ---------------------------------------------------------------------------

@app.websocket("/api/projects/{project_id}/export/video")
async def ws_export_video(websocket: WebSocket, project_id: str) -> None:
    await websocket.accept()
    session: VideoExportSession | None = None
    try:
        # First text message contains export metadata + latest ProjectData snapshot
        init_raw = await websocket.receive_text()
        init_msg = json.loads(init_raw)
        if init_msg.get("type") != "init":
            await websocket.send_json({"type": "error", "message": "缺少导出初始化参数"})
            await websocket.close()
            return

        if "project" in init_msg and init_msg["project"]:
            project = ProjectData.model_validate(init_msg["project"])
            save_project(project)
        else:
            project = load_project(project_id)
            if not project:
                await websocket.send_json({"type": "error", "message": "项目不存在"})
                await websocket.close()
                return

        width = int(init_msg.get("width", 1920))
        height = int(init_msg.get("height", 1080))
        fps = int(init_msg.get("fps", 30))
        total_duration = float(init_msg.get("totalDurationSec", 10.0))
        output_name = init_msg.get("outputName") or project.score.title

        session = VideoExportSession(
            project=project,
            width=width,
            height=height,
            fps=fps,
            total_duration_sec=total_duration,
            output_name=output_name,
        )
        session.start()
        await websocket.send_json({"type": "ready", "filename": session.output_filename})

        frame_count = 0
        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                raise WebSocketDisconnect()
            if "bytes" in msg and msg["bytes"] is not None:
                await session.write_frame(msg["bytes"])
                frame_count += 1
                if frame_count % 15 == 0:
                    await websocket.send_json({"type": "ack", "frames": frame_count})
            elif "text" in msg and msg["text"] is not None:
                ctrl = json.loads(msg["text"])
                if ctrl.get("type") == "finish":
                    out_path = await session.finish()
                    size_bytes = out_path.stat().st_size if out_path.exists() else 0
                    await websocket.send_json({
                        "type": "done",
                        "filename": out_path.name,
                        "url": f"/api/projects/{project_id}/exports/{out_path.name}",
                        "sizeBytes": size_bytes,
                        "frames": frame_count,
                    })
                    break
                elif ctrl.get("type") == "cancel":
                    session.abort()
                    await websocket.send_json({"type": "cancelled"})
                    break
    except WebSocketDisconnect:
        if session:
            session.abort()
    except Exception as exc:
        if session:
            session.abort()
        try:
            await websocket.send_json({"type": "error", "message": str(exc)})
        except Exception:
            pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Static Frontend Serving (used by Standalone Desktop Client & Prod builds)
# ---------------------------------------------------------------------------

_frontend_dist = get_frontend_dist_dir()
if _frontend_dist is not None:
    _assets_dir = _frontend_dist / "assets"
    if _assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="frontend-assets")

    @app.get("/", include_in_schema=False)
    def serve_frontend_root() -> FileResponse:
        return FileResponse(_frontend_dist / "index.html")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        candidate = _frontend_dist / full_path
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_frontend_dist / "index.html")

