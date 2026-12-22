from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .models import CreateProjectRequest, ProjectData, ProjectSummary, VideoConfig
from .runtime_paths import get_data_root
from .sample_projects import build_blank_score, build_flute_solo, build_jasmine_flower, build_ode_to_joy

DATA_ROOT = get_data_root()
PROJECTS_DIR = DATA_ROOT / "projects"
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def project_dir(project_id: str) -> Path:
    safe_id = "".join(c for c in project_id if c.isalnum() or c in ("-", "_"))
    return PROJECTS_DIR / safe_id


def media_dir(project_id: str) -> Path:
    p = project_dir(project_id) / "media"
    p.mkdir(parents=True, exist_ok=True)
    return p


def exports_dir(project_id: str) -> Path:
    p = project_dir(project_id) / "exports"
    p.mkdir(parents=True, exist_ok=True)
    return p


def save_project(project: ProjectData) -> ProjectData:
    pdir = project_dir(project.id)
    pdir.mkdir(parents=True, exist_ok=True)
    media_dir(project.id)
    exports_dir(project.id)
    project.updatedAt = _now_iso()
    project_file = pdir / "project.json"
    tmp_file = pdir / "project.json.tmp"
    tmp_file.write_text(project.model_dump_json(indent=2), encoding="utf-8")
    tmp_file.replace(project_file)
    return project


def load_project(project_id: str) -> ProjectData | None:
    project_file = project_dir(project_id) / "project.json"
    if not project_file.exists():
        return None
    raw = json.loads(project_file.read_text(encoding="utf-8"))
    return ProjectData.model_validate(raw)


def list_projects() -> list[ProjectSummary]:
    summaries: list[ProjectSummary] = []
    if not PROJECTS_DIR.exists():
        return summaries
    for entry in PROJECTS_DIR.iterdir():
        pf = entry / "project.json"
        if not entry.is_dir() or not pf.exists():
            continue
        try:
            proj = ProjectData.model_validate(json.loads(pf.read_text(encoding="utf-8")))
            summaries.append(
                ProjectSummary(
                    id=proj.id,
                    name=proj.name,
                    title=proj.score.title,
                    measureCount=len(proj.score.measures),
                    audioTrackCount=len(proj.audioTracks),
                    createdAt=proj.createdAt,
                    updatedAt=proj.updatedAt,
                )
            )
        except Exception:
            continue
    summaries.sort(key=lambda s: s.updatedAt, reverse=True)
    return summaries


def create_project(req: CreateProjectRequest) -> ProjectData:
    pid = f"proj_{uuid.uuid4().hex[:10]}"
    now = _now_iso()
    if req.template == "demo-jasmine":
        score = build_jasmine_flower()
        name = req.name if req.name != "新项目" else "茉莉花 · 示范项目"
    elif req.template == "demo-ode":
        score = build_ode_to_joy()
        name = req.name if req.name != "新项目" else "欢乐颂 · 示范项目"
    elif req.template == "demo-flute":
        score = build_flute_solo()
        name = req.name if req.name != "新项目" else "归来 · 竹笛独奏谱"
    elif req.template == "blank-piano":
        score = build_blank_score(grand=True)
        name = req.name
    else:
        score = build_blank_score(grand=False)
        name = req.name

    vc = VideoConfig()
    if req.template == "demo-flute":
        vc.viewMode = "jianpu"
        vc.systemsPerPage = 4
        vc.measuresPerSystem = 4
        vc.theme = "pure-white"
    elif req.template in ("demo-jasmine", "demo-ode", "blank-piano"):
        vc.systemsPerPage = 2
        vc.measuresPerSystem = 4

    proj = ProjectData(
        id=pid,
        name=name,
        createdAt=now,
        updatedAt=now,
        score=score,
        audioTracks=[],
        videoConfig=vc,
    )
    return save_project(proj)


def duplicate_project(project_id: str, new_name: str | None = None) -> ProjectData | None:
    src = load_project(project_id)
    if not src:
        return None
    new_id = f"proj_{uuid.uuid4().hex[:10]}"
    now = _now_iso()
    src_dir = project_dir(project_id)
    dst_dir = project_dir(new_id)
    if (src_dir / "media").exists():
        shutil.copytree(src_dir / "media", dst_dir / "media", dirs_exist_ok=True)
    copied = src.model_copy(deep=True)
    copied.id = new_id
    copied.name = new_name or f"{src.name} (副本)"
    copied.createdAt = now
    copied.updatedAt = now
    for track in copied.audioTracks:
        track.url = f"/api/projects/{new_id}/media/{track.filename}"
    return save_project(copied)


def delete_project(project_id: str) -> bool:
    pdir = project_dir(project_id)
    if not pdir.exists():
        return False
    shutil.rmtree(pdir, ignore_errors=True)
    return True


def ensure_default_project() -> ProjectData:
    existing = list_projects()
    if existing:
        loaded = load_project(existing[0].id)
        if loaded:
            return loaded
    return create_project(CreateProjectRequest(name="茉莉花 · 示范项目", template="demo-jasmine"))
