"""Streaming Whisper: turns a live 16 kHz audio stream into partial + final caption events.

Approach
--------
* Silero VAD (bundled with faster-whisper) decides when speech starts and when a pause
  long enough to end a caption line has happened.
* While someone is speaking, the current utterance buffer is re-transcribed every
  `step_seconds`. Words that two consecutive passes agree on are "committed" (stable);
  the rest is shown as an unstable draft (LocalAgreement-2, as in whisper_streaming).
* On a pause the utterance gets one final, higher-quality pass and is emitted as a
  "final" line. Very long monologues are force-split at `max_utterance` seconds.
"""

from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable

import numpy as np

from . import cuda_dlls  # noqa: F401  (must precede faster_whisper import)
from faster_whisper import WhisperModel
from faster_whisper.vad import VadOptions, get_speech_timestamps

from .filters import TextFilter, normalize

SR = 16000
Event = dict[str, Any]


@dataclass
class Word:
    start: float  # absolute stream time (s)
    end: float
    text: str  # includes Whisper's leading space

    @property
    def key(self) -> str:
        return normalize(self.text)


def words_text(words: list[Word]) -> str:
    return "".join(w.text for w in words).strip()


def load_model(asr_cfg: dict) -> WhisperModel:
    return WhisperModel(
        asr_cfg["model"],
        device=asr_cfg["device"],
        compute_type=asr_cfg["compute_type"],
    )


class StreamingTranscriber:
    def __init__(self, model: WhisperModel, asr_cfg: dict, text_filter: TextFilter):
        self.model = model
        self.cfg = asr_cfg
        self.filter = text_filter
        self.vad_opts = VadOptions(
            threshold=asr_cfg["vad_threshold"],
            min_speech_duration_ms=150,
            min_silence_duration_ms=200,
            speech_pad_ms=80,
        )
        self.context: deque[str] = deque(maxlen=6)
        self.final_id = 0
        self.reset()

    # ------------------------------------------------------------------ state
    def reset(self) -> None:
        self.buffer = np.zeros(0, dtype=np.float32)
        self.buf_start = 0.0  # absolute time of buffer[0]
        self.total = 0  # samples received overall
        self.since_step = 0
        self.speaking = False
        self.committed: list[Word] = []
        self.hypothesis: list[Word] = []
        self.last_partial = ("", "")

    @property
    def now(self) -> float:
        return self.total / SR

    def _drop_until(self, t_abs: float) -> None:
        n = int(round((t_abs - self.buf_start) * SR))
        n = max(0, min(n, len(self.buffer)))
        self.buffer = self.buffer[n:]
        self.buf_start += n / SR

    # ------------------------------------------------------------------ public
    def push(self, audio: np.ndarray) -> list[Event]:
        self.buffer = np.concatenate([self.buffer, audio.astype(np.float32, copy=False)])
        self.total += len(audio)
        self.since_step += len(audio)
        # While idle, run cheap CPU VAD every 0.2s so speech onset is detected quickly
        # without waiting for a full step_seconds interval.
        interval = self.cfg["step_seconds"] if self.speaking else min(0.2, self.cfg["step_seconds"])
        if self.since_step < interval * SR:
            return []
        self.since_step = 0
        return self._step()

    def flush(self) -> list[Event]:
        if self.speaking or self.committed:
            return self._finalize(self.buf_start + len(self.buffer) / SR)
        return []

    # ------------------------------------------------------------------ core
    def _step(self) -> list[Event]:
        dur = len(self.buffer) / SR
        speech = get_speech_timestamps(self.buffer, self.vad_opts, sampling_rate=SR)

        if not self.speaking:
            if not speech:
                # Keep a short pre-roll so the first syllable isn't clipped.
                self._drop_until(self.buf_start + max(0.0, dur - 0.5))
                return []
            # Wait until at least ~0.3s of speech has accumulated before the first GPU pass
            # so Whisper has enough context for the opening word.
            speech_dur = (speech[-1]["end"] - speech[0]["start"]) / SR
            if speech_dur < 0.3:
                return []
            self.speaking = True
            self._drop_until(self.buf_start + max(0.0, speech[0]["start"] / SR - 0.25))
            speech = get_speech_timestamps(self.buffer, self.vad_opts, sampling_rate=SR)
            dur = len(self.buffer) / SR

        last_speech_end = speech[-1]["end"] / SR if speech else 0.0
        if dur - last_speech_end >= self.cfg["finalize_silence"]:
            return self._finalize(self.buf_start + last_speech_end + 0.15)

        events: list[Event] = []
        if dur >= self.cfg["max_utterance"]:
            events += self._force_split()
        events += self._partial()
        return events

    def _prompt(self) -> str | None:
        parts = [self.cfg.get("initial_prompt") or ""]
        if self.cfg.get("use_context"):
            ctx = " ".join(self.context)
            if len(ctx) > 200:
                ctx = ctx[-200:].split(" ", 1)[-1]
            parts.append(ctx)
        p = " ".join(x for x in parts if x).strip()
        return p or None

    def _transcribe(self, audio: np.ndarray, beam: int) -> tuple[list[Word], float]:
        t0 = time.perf_counter()
        segments, _info = self.model.transcribe(
            audio,
            language=self.cfg["language"],
            beam_size=beam,
            word_timestamps=True,
            condition_on_previous_text=False,
            initial_prompt=self._prompt(),
            vad_filter=False,
            temperature=0.0,
        )
        words: list[Word] = []
        for seg in segments:
            if seg.no_speech_prob > self.cfg["no_speech_threshold"] and seg.avg_logprob < -1.0:
                continue
            if seg.compression_ratio > 2.4:
                continue
            for w in seg.words or []:
                words.append(Word(self.buf_start + w.start, self.buf_start + w.end, w.word))
        return words, (time.perf_counter() - t0) * 1000

    def _new_words(self, words: list[Word]) -> list[Word]:
        """Words that come after what is already committed in this line."""
        if not self.committed:
            return words
        cut = self.committed[-1].end - 0.1
        new = [w for w in words if w.start > cut]
        # Remove an overlapping n-gram between committed tail and new head.
        for k in range(min(5, len(new), len(self.committed)), 0, -1):
            if [w.key for w in self.committed[-k:]] == [w.key for w in new[:k]]:
                return new[k:]
        return new

    def _partial(self) -> list[Event]:
        words, ms = self._transcribe(self.buffer, self.cfg["beam_size"])
        new = self._new_words(words)
        # Keep words right at the trailing edge of live audio as unstable draft
        # until slightly more audio confirms them.
        safe_end = self.buf_start + len(self.buffer) / SR - 0.25
        agree = 0
        for a, b in zip(self.hypothesis, new):
            if a.key != b.key or b.end > safe_end:
                break
            agree += 1
        self.committed += new[:agree]
        self.hypothesis = new[agree:]

        stable = self.filter.apply(words_text(self.committed))
        unstable = words_text(self.hypothesis)
        if not stable and unstable[:1].islower():
            unstable = unstable[0].upper() + unstable[1:]
        if self.filter.is_hallucination(f"{stable} {unstable}"):
            stable, unstable = "", ""
        if (stable, unstable) == self.last_partial:
            return []
        self.last_partial = (stable, unstable)
        return [{"type": "partial", "stable": stable, "unstable": unstable, "proc_ms": round(ms)}]

    def _emit_final(self, text: str, start: float, end: float, ms: float) -> list[Event]:
        text = self.filter.apply(text)
        self.last_partial = ("", "")
        if not text or self.filter.is_hallucination(text):
            return [{"type": "partial", "stable": "", "unstable": "", "proc_ms": round(ms)}]
        self.final_id += 1
        self.context.append(text)
        return [
            {
                "type": "final",
                "id": self.final_id,
                "text": text,
                "start": round(start, 2),
                "end": round(end, 2),
                "proc_ms": round(ms),
            }
        ]

    def _force_split(self) -> list[Event]:
        """Utterance too long: emit committed words as a final line and trim the buffer."""
        if not self.committed:
            return self._finalize(self.buf_start + len(self.buffer) / SR, keep_speaking=True)
        start, end = self.committed[0].start, self.committed[-1].end
        events = self._emit_final(words_text(self.committed), start, end, 0)
        self._drop_until(end)
        self.committed = []
        return events

    def _finalize(self, cut_abs: float, keep_speaking: bool = False) -> list[Event]:
        n = int(round((cut_abs - self.buf_start) * SR))
        audio = self.buffer[: max(0, n)]
        ms = 0.0
        words: list[Word] = []
        if len(audio) >= int(0.3 * SR):
            # Re-transcribe the complete utterance with higher beam size so any
            # early partial mistakes or timestamp shifts are cleaned up.
            words, ms = self._transcribe(audio, self.cfg["final_beam_size"])
        events: list[Event] = []
        if words:
            events = self._emit_final(words_text(words), words[0].start, words[-1].end, ms)
        elif self.last_partial != ("", ""):
            events = [{"type": "partial", "stable": "", "unstable": "", "proc_ms": round(ms)}]
            self.last_partial = ("", "")
        self._drop_until(cut_abs)
        self.committed, self.hypothesis = [], []
        self.speaking = keep_speaking
        return events
