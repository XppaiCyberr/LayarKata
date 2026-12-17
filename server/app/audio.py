"""Microphone capture -> 16 kHz mono float32 chunks."""

from __future__ import annotations

import queue
from dataclasses import dataclass

import numpy as np
import sounddevice as sd
import soxr

TARGET_SR = 16000


@dataclass
class InputDevice:
    index: int
    name: str
    hostapi: str
    channels: int
    samplerate: float
    is_default: bool

    @property
    def label(self) -> str:
        return f"{self.name} [{self.hostapi}]"


def list_input_devices() -> list[InputDevice]:
    hostapis = sd.query_hostapis()
    try:
        default_in = sd.default.device[0]
    except Exception:
        default_in = -1
    out: list[InputDevice] = []
    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] <= 0:
            continue
        api = hostapis[d["hostapi"]]["name"]
        # WDM-KS devices are flaky with shared access; hide them.
        if "WDM-KS" in api:
            continue
        out.append(
            InputDevice(
                index=i,
                name=d["name"],
                hostapi=api,
                channels=d["max_input_channels"],
                samplerate=d["default_samplerate"],
                is_default=i == default_in,
            )
        )
    return out


def resolve_device(spec: str | int | None) -> InputDevice:
    devices = list_input_devices()
    if not devices:
        raise RuntimeError("No audio input devices found")
    if spec is None or spec == "":
        for d in devices:
            if d.is_default:
                return d
        return devices[0]
    if isinstance(spec, int):
        for d in devices:
            if d.index == spec:
                return d
    s = str(spec).lower()
    # Exact label match first, then substring; prefer WASAPI (full names, low latency).
    for d in devices:
        if d.label.lower() == s:
            return d
    matches = [d for d in devices if s in d.label.lower()]
    if not matches:
        raise RuntimeError(f"Input device not found: {spec!r}")
    matches.sort(key=lambda d: (0 if "WASAPI" in d.hostapi else 1))
    return matches[0]


class MicSource:
    """Captures audio in a PortAudio callback and exposes 16 kHz mono chunks via a queue."""

    def __init__(self, device: InputDevice):
        self.device = device
        self.queue: queue.Queue[np.ndarray] = queue.Queue(maxsize=400)
        self._stream: sd.InputStream | None = None
        self._resampler: soxr.ResampleStream | None = None
        self.level = 0.0  # last RMS, for the panel meter

    def _callback(self, indata, frames, time_info, status):  # noqa: ARG002
        mono = indata.mean(axis=1, dtype=np.float32) if indata.shape[1] > 1 else indata[:, 0].copy()
        if self._resampler is not None:
            mono = self._resampler.resample_chunk(mono)
        if mono.size == 0:
            return
        self.level = float(np.sqrt(np.mean(mono * mono)))
        try:
            self.queue.put_nowait(mono)
        except queue.Full:
            pass  # consumer is lagging; drop rather than block the audio thread

    def start(self) -> None:
        sr = int(self.device.samplerate)
        channels = min(self.device.channels, 2)
        self._resampler = None if sr == TARGET_SR else soxr.ResampleStream(sr, TARGET_SR, 1, dtype="float32")
        self._stream = sd.InputStream(
            device=self.device.index,
            samplerate=sr,
            channels=channels,
            dtype="float32",
            blocksize=int(sr * 0.05),
            callback=self._callback,
        )
        self._stream.start()

    def stop(self) -> None:
        stream = self._stream
        self._stream = None
        self.level = 0.0
        if stream is not None:
            try:
                stream.abort()
            except Exception:  # noqa: BLE001
                try:
                    stream.stop()
                except Exception:  # noqa: BLE001
                    pass
            try:
                stream.close()
            except Exception:  # noqa: BLE001
                pass
