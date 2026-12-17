"""Model preset catalog, local Hugging Face cache detection, and CUDA availability."""

from __future__ import annotations

from pathlib import Path

from . import cuda_dlls  # noqa: F401
import ctranslate2
from faster_whisper.utils import _MODELS
from huggingface_hub import try_to_load_from_cache

MODEL_PRESETS = [
    {
        "id": "large-v3-turbo",
        "name": "large-v3-turbo",
        "tag": "Best balance",
        "vram": "~1.5–2 GB",
        "size_gb": 1.6,
    },
    {
        "id": "Dafisns/whisper-turbo-multilingual-cf-ct2",
        "name": "whisper-turbo-multilingual-cf-ct2",
        "tag": "ID + ID-accent EN fine-tune",
        "vram": "~1.5–2 GB",
        "size_gb": 1.6,
    },
    {
        "id": "large-v3",
        "name": "large-v3",
        "tag": "Highest accuracy, slower",
        "vram": "~3 GB",
        "size_gb": 3.1,
    },
    {
        "id": "medium",
        "name": "medium",
        "tag": "Lighter GPU load",
        "vram": "~1.2 GB",
        "size_gb": 1.5,
    },
    {
        "id": "small",
        "name": "small",
        "tag": "Fastest, gaming / CPU friendly",
        "vram": "~0.6 GB",
        "size_gb": 0.5,
    },
]


def cuda_available() -> bool:
    try:
        return ctranslate2.get_cuda_device_count() > 0
    except Exception:  # noqa: BLE001
        return False


def is_model_cached(model_id: str) -> bool:
    """Fast local check (no network) for whether a CTranslate2 model is already cached."""
    p = Path(model_id)
    if p.is_dir() and (p / "model.bin").is_file():
        return True
    repo = _MODELS.get(model_id, model_id)
    try:
        hit = try_to_load_from_cache(repo, "model.bin")
        return isinstance(hit, str) and Path(hit).is_file()
    except Exception:  # noqa: BLE001
        return False


def list_models() -> list[dict]:
    return [{**m, "cached": is_model_cached(m["id"])} for m in MODEL_PRESETS]
