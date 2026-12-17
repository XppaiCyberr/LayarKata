from __future__ import annotations

import copy
import threading
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config.yaml"

DEFAULTS: dict[str, Any] = {
    "server": {"host": "127.0.0.1", "port": 7777},
    "autostart": True,
    "audio": {
        # Substring of the input device name, or null for the system default.
        "device": None,
    },
    "asr": {
        "model": "large-v3-turbo",
        "device": "cuda",
        "compute_type": "int8_float16",
        "language": "id",
        "beam_size": 1,  # used for live (partial) passes
        "final_beam_size": 5,  # used once per finished utterance
        "initial_prompt": "",  # optional names, slang, game terms to bias spelling
        "use_context": True,  # feed recent captions back as prompt context
        "step_seconds": 0.7,  # how often to re-transcribe while speaking
        "finalize_silence": 0.7,  # pause length that ends a caption line
        "max_utterance": 15.0,  # force-commit long monologues after N seconds
        "vad_threshold": 0.5,
        "no_speech_threshold": 0.6,
    },
    "filters": {
        # Plain entries only drop when they match the WHOLE line (so a real
        # "terima kasih" inside a sentence survives). Use * for partial match.
        "blocklist": [
            "terima kasih telah menonton",
            "terima kasih sudah menonton",
            "terima kasih atas perhatiannya",
            "terima kasih",
            "sampai jumpa di video berikutnya",
            "sampai jumpa di video selanjutnya",
            "jangan lupa like dan subscribe",
            "jangan lupa subscribe",
            "subtitle by*",
            "subtitles by*",
            "terjemahan oleh*",
            "diterjemahkan oleh*",
            "*amara.org*",
            "thank you for watching",
        ],
        "replacements": {},
    },
    "transcripts": {"enabled": True, "dir": "transcripts"},
    "overlay": {
        "style": "pop",
        "accent": "#facc15",
        "speed": "normal",
        "size": 44,
        "font": "",
        "weight": "700",
        "color": "#ffffff",
        "bgcolor": "#000000",
        "bg": 0.55,
        "stroke": 0,
        "lines": 2,
        "hold": 6,
        "width": 80,
        "margin": 48,
        "pos": "bottom",
        "align": "center",
        "partial": True,
        "upper": False,
    },
}

REPLACE_DICT_KEYS = {"replacements"}


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict) and k not in REPLACE_DICT_KEYS:
            out[k] = _merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


class Config:
    def __init__(self, path: Path = CONFIG_PATH):
        self.path = path
        self._lock = threading.Lock()
        user = {}
        if path.exists():
            user = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        self.data = _merge(DEFAULTS, user)
        if not path.exists():
            self.save()

    def __getitem__(self, key: str) -> Any:
        return self.data[key]

    def update(self, patch: dict) -> None:
        with self._lock:
            self.data = _merge(self.data, patch)
            self.save()

    def save(self) -> None:
        self.path.write_text(
            yaml.safe_dump(self.data, allow_unicode=True, sort_keys=False), encoding="utf-8"
        )
