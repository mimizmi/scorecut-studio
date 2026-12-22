from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path


def get_data_root() -> Path:
    env_dir = os.environ.get("SCORECUT_DATA_DIR", "").strip()
    if env_dir:
        p = Path(env_dir)
    elif getattr(sys, "frozen", False):
        # Default writable user data directory when running as frozen desktop app
        appdata = os.environ.get("APPDATA")
        if appdata:
            p = Path(appdata) / "ScoreCut Studio" / "data"
        else:
            p = Path.home() / ".scorecut-studio" / "data"
    else:
        p = Path(__file__).resolve().parent.parent / "data"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_frontend_dist_dir() -> Path | None:
    env_dir = os.environ.get("SCORECUT_FRONTEND_DIR", "").strip()
    if env_dir:
        p = Path(env_dir)
        if (p / "index.html").exists():
            return p

    candidates: list[Path] = []
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([
            exe_dir / "frontend_dist",
            exe_dir.parent / "frontend_dist",
        ])
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            candidates.append(Path(meipass) / "frontend_dist")
    else:
        repo_root = Path(__file__).resolve().parent.parent.parent
        candidates.append(repo_root / "frontend" / "dist")

    for c in candidates:
        if (c / "index.html").exists():
            return c
    return None


def get_ffmpeg_executable() -> str:
    env_ff = os.environ.get("SCORECUT_FFMPEG_PATH", "").strip()
    if env_ff and Path(env_ff).exists():
        return env_ff

    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        for cand in [
            exe_dir / "ffmpeg.exe",
            exe_dir / "bin" / "ffmpeg.exe",
            exe_dir.parent / "bin" / "ffmpeg.exe",
        ]:
            if cand.exists():
                return str(cand)

    found = shutil.which("ffmpeg")
    return found or "ffmpeg"


def subprocess_no_window_kwargs() -> dict:
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}
