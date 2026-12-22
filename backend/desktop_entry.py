from __future__ import annotations

import os
import sys

# Ensure multiprocessing works cleanly in frozen PyInstaller builds
import multiprocessing

import uvicorn

from app.main import app


def main() -> None:
    multiprocessing.freeze_support()
    host = os.environ.get("SCORECUT_HOST", "0.0.0.0")
    port = int(os.environ.get("SCORECUT_PORT", "18765"))
    # Avoid stdout/stderr None errors in windowed mode
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level="info",
        access_log=False,
        ws="websockets",
    )


if __name__ == "__main__":
    main()
