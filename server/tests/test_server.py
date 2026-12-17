"""FastAPI + WebSocket + Engine lifecycle smoke tests (no GPU or mic required)."""

import queue
import time

from fastapi.testclient import TestClient

from app import engine as eng_mod
from app import main as srv
from app.audio import InputDevice
from app.config import Config
from app.engine import Engine


def test_server_routes_and_websocket(monkeypatch):
    monkeypatch.setattr(srv.engine, "start", lambda: None)
    monkeypatch.setattr(srv.engine, "stop", lambda: None)

    with TestClient(srv.app) as client:
        r = client.get("/", follow_redirects=False)
        assert r.status_code == 307
        assert r.headers["location"] == "/panel/"

        assert client.get("/panel/").status_code == 200
        assert "LayarKata" in client.get("/panel/").text

        ov = client.get("/overlay/")
        assert ov.status_code == 200
        assert 'id="captions"' in ov.text

        st = client.get("/api/status").json()
        assert st["model"] == srv.cfg["asr"]["model"]
        assert "model_loaded" in st

        devs = client.get("/api/devices").json()
        assert isinstance(devs, list)

        models = client.get("/api/models").json()
        assert "cuda" in models and len(models["models"]) >= 4

        with client.websocket_connect("/ws") as ws:
            hello = ws.receive_json()
            assert hello["type"] == "hello"
            assert "status" in hello
            assert "overlay" in hello

            # Live overlay style sync broadcasts immediately to OBS clients
            ov_res = client.post("/api/overlay", json={"style": "pill", "size": 52})
            assert ov_res.status_code == 200
            style_msg = ws.receive_json()
            assert style_msg["type"] == "style"
            assert style_msg["overlay"]["style"] == "pill"
            assert style_msg["overlay"]["size"] == 52

            res = client.post("/api/test", json={"text": "Tes caption langsung"})
            assert res.status_code == 200
            msg = ws.receive_json()
            assert msg["type"] == "final"
            assert msg["text"] == "Tes caption langsung"

            client.post("/api/clear")
            clr = ws.receive_json()
            assert clr["type"] == "clear"

        # Restore default overlay style after test
        client.post("/api/overlay", json={"style": "pop", "size": 44})

        # SRT export endpoint works cleanly
        srv.engine.clear_transcript()
        srv.engine.emit({"type": "final", "id": 1, "text": "Halo semua", "start": 0.0, "end": 1.5})
        srt_res = client.get("/api/transcript.srt")
        assert srt_res.status_code == 200
        assert "Halo semua" in srt_res.text and "-->" in srt_res.text
        srv.engine.clear_transcript()


class _DummyMic:
    def __init__(self, device):
        self.device = device
        self.queue: queue.Queue = queue.Queue()
        self.level = 0.0
        self.started = False
        self.stopped = False

    def start(self):
        self.started = True

    def stop(self):
        self.stopped = True


class _DummyTranscriber:
    def __init__(self, *_args, **_kwargs):
        pass

    def push(self, _audio):
        return []


def test_engine_start_stop_and_cancel_while_loading(monkeypatch, tmp_path):
    cfg = Config(tmp_path / "config.yaml")
    events: list[dict] = []
    dev = InputDevice(0, "Dummy Mic", "WASAPI", 1, 16000.0, True)

    def slow_load(_cfg):
        time.sleep(0.25)
        return object()

    monkeypatch.setattr(eng_mod, "load_model", slow_load)
    monkeypatch.setattr(eng_mod, "resolve_device", lambda _spec: dev)
    monkeypatch.setattr(eng_mod, "MicSource", _DummyMic)
    monkeypatch.setattr(eng_mod, "StreamingTranscriber", _DummyTranscriber)

    eng = Engine(cfg, events.append)

    # 1. Start, then immediately stop while model is still loading
    eng.start()
    assert eng.state == "loading"
    eng.stop()
    assert eng.state == "stopped"
    assert eng.status()["model_loaded"] is True  # model finished loading, mic was NOT started

    # 2. Start again -> reaches running -> stop cleanly
    eng.start()
    deadline = time.monotonic() + 3.0
    while eng.state != "running" and time.monotonic() < deadline:
        time.sleep(0.02)
    assert eng.state == "running"

    eng.stop()
    assert eng.state == "stopped"

    # 3. Unload frees the cached model
    eng.unload_model()
    assert eng.status()["model_loaded"] is False
