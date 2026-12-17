"""Make the pip-installed NVIDIA DLLs (cuBLAS, cuDNN) visible to CTranslate2 on Windows.

Must be imported before faster_whisper / ctranslate2.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

_done = False


def register() -> None:
    global _done
    if _done or sys.platform != "win32":
        return
    _done = True
    for base in map(Path, sys.path):
        nv = base / "nvidia"
        if not nv.is_dir():
            continue
        for bin_dir in nv.glob("*/bin"):
            if bin_dir.is_dir():
                os.add_dll_directory(str(bin_dir))
                os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


register()
