"""GPU integration tests for the streaming transcriber (needs CUDA + the model).

Run:  uv run pytest -m gpu -s
"""

from pathlib import Path

import numpy as np
import pytest

from app.asr import SR, StreamingTranscriber, load_model
from app.config import Config
from app.filters import TextFilter

SAMPLE = Path(__file__).resolve().parent.parent / "samples" / "id_test.mp3"
pytestmark = pytest.mark.gpu


@pytest.fixture(scope="module")
def setup():
    cfg = Config()
    asr = dict(cfg["asr"])
    model = load_model(asr)
    f = cfg["filters"]
    return model, asr, TextFilter(f["blocklist"], f["replacements"])


def stream(st: StreamingTranscriber, audio: np.ndarray):
    events = []
    chunk = int(SR * 0.1)
    for i in range(0, len(audio), chunk):
        events += st.push(audio[i : i + chunk])
    events += st.flush()
    return events


def test_indonesian_sample(setup):
    from faster_whisper import decode_audio

    model, asr, tf = setup
    audio = decode_audio(str(SAMPLE), sampling_rate=SR)
    audio = np.concatenate([audio, np.zeros(SR * 2, dtype=np.float32)])
    events = stream(StreamingTranscriber(model, asr, tf), audio)
    finals = [e["text"] for e in events if e["type"] == "final"]
    partials = [e for e in events if e["type"] == "partial"]
    print("\n".join(finals))
    text = " ".join(finals).lower()
    for w in ["selamat datang", "siaran langsung", "game", "komentar", "pertanyaan", "grafiknya", "musiknya"]:
        assert w in text, w
    assert len(finals) >= 3, "pauses should split the sample into several lines"
    assert partials, "live partial captions expected"


def test_silence_and_noise_produce_nothing(setup):
    model, asr, tf = setup
    rng = np.random.default_rng(0)
    silence = np.zeros(SR * 10, dtype=np.float32)
    hiss = (rng.standard_normal(SR * 10) * 0.003).astype(np.float32)
    hum = (0.02 * np.sin(2 * np.pi * 50 * np.arange(SR * 10) / SR)).astype(np.float32)
    events = stream(StreamingTranscriber(model, asr, tf), np.concatenate([silence, hiss, hum]))
    finals = [e["text"] for e in events if e["type"] == "final"]
    assert finals == [], finals
