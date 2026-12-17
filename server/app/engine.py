"""Background engine: owns the model, the mic and the streaming transcriber thread."""

from __future__ import annotations

import gc
import logging
import queue
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Callable

import numpy as np

from .asr import Event, StreamingTranscriber, load_model
from .audio import MicSource, resolve_device
from .config import ROOT, Config
from .filters import TextFilter

log = logging.getLogger("caption.engine")


class Engine:
    def __init__(self, cfg: Config, emit: Callable[[Event], None]):
        self.cfg = cfg
        self._emit_cb = emit
        self.state = "stopped"  # stopped | loading | running | stopping | error
        self.error = ""
        self.device_label = ""
        self.last_proc_ms = 0
        self.recent: deque[Event] = deque(maxlen=50)
        self._model = None
        self._model_key: tuple | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._mic: MicSource | None = None
        self._lock = threading.Lock()
        self._transcript: Path | None = None

    # ------------------------------------------------------------------ api
    def status(self) -> dict:
        return {
            "state": self.state,
            "error": self.error,
            "device": self.device_label,
            "model": self.cfg["asr"]["model"],
            "model_loaded": self._model is not None,
            "level": round(self._mic.level, 4) if self._mic else 0.0,
            "proc_ms": self.last_proc_ms,
        }

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self.error = ""
            self._set_state("loading")
            self._thread = threading.Thread(target=self._run, name="asr", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            self._stop.set()
            t = self._thread
            if t and t.is_alive() and self.state in ("loading", "running"):
                self._set_state("stopping")
        if t:
            t.join(timeout=15)
        with self._lock:
            if self._thread is t and (t is None or not t.is_alive()):
                self._thread = None
                if self.state != "stopped":
                    self.last_proc_ms = 0
                    self._set_state("stopped")

    def restart(self) -> None:
        self.stop()
        self.start()

    def unload_model(self) -> None:
        self.stop()
        with self._lock:
            self._model = None
            self._model_key = None
            gc.collect()
            self._emit_cb({"type": "status", **self.status()})

    def emit(self, event: Event) -> None:
        if event["type"] == "final":
            self.recent.append(event)
            self._write_transcript(event["text"])
        if "proc_ms" in event and event["proc_ms"]:
            self.last_proc_ms = event["proc_ms"]
        self._emit_cb(event)

    # ------------------------------------------------------------------ internals
    def _set_state(self, state: str, error: str = "") -> None:
        self.state, self.error = state, error
        self._emit_cb({"type": "status", **self.status()})

    def _write_transcript(self, text: str) -> None:
        tcfg = self.cfg["transcripts"]
        if not tcfg.get("enabled"):
            return
        if self._transcript is None:
            d = ROOT / tcfg.get("dir", "transcripts")
            d.mkdir(parents=True, exist_ok=True)
            self._transcript = d / f"{datetime.now():%Y-%m-%d_%H%M%S}.txt"
        with self._transcript.open("a", encoding="utf-8") as f:
            f.write(f"[{datetime.now():%H:%M:%S}] {text}\n")

    def _ensure_model(self):
        a = self.cfg["asr"]
        key = (a["model"], a["device"], a["compute_type"])
        if self._model is None or self._model_key != key:
            self._model = None
            gc.collect()
            t0 = time.perf_counter()
            self._model = load_model(a)
            self._model_key = key
            log.info("model %s loaded in %.1fs", a["model"], time.perf_counter() - t0)
        return self._model

    def _run(self) -> None:
        try:
            if self.state != "loading":
                self._set_state("loading")
            model = self._ensure_model()
            if self._stop.is_set():
                self.last_proc_ms = 0
                self._set_state("stopped")
                return
            dev = resolve_device(self.cfg["audio"]["device"])
            self.device_label = dev.label
            f = self.cfg["filters"]
            st = StreamingTranscriber(model, dict(self.cfg["asr"]), TextFilter(f["blocklist"], f["replacements"]))
            if self._stop.is_set():
                self.last_proc_ms = 0
                self._set_state("stopped")
                return
            mic = MicSource(dev)
            mic.start()
            self._mic = mic
            self._set_state("running")
            log.info("listening on %s", dev.label)
        except Exception as e:  # noqa: BLE001
            log.exception("engine failed to start")
            self._mic = None
            self.last_proc_ms = 0
            self._set_state("error", str(e))
            return

        try:
            while not self._stop.is_set():
                try:
                    chunks = [mic.queue.get(timeout=0.15)]
                except queue.Empty:
                    continue
                if self._stop.is_set():
                    break
                while True:
                    try:
                        chunks.append(mic.queue.get_nowait())
                    except queue.Empty:
                        break
                for ev in st.push(np.concatenate(chunks)):
                    self.emit(ev)
        except Exception as e:  # noqa: BLE001
            log.exception("engine crashed")
            self._set_state("error", str(e))
            return
        finally:
            mic.stop()
            self._mic = None
            self._emit_cb({"type": "partial", "stable": "", "unstable": ""})
        self.last_proc_ms = 0
        self._set_state("stopped")
