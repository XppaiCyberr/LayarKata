"""Quick speed benchmark of transcription settings (dev tool)."""

import time

from app import cuda_dlls  # noqa: F401
from faster_whisper import WhisperModel, decode_audio

audio = decode_audio("samples/id_test.mp3", sampling_rate=16000)[: 16000 * 6]

for ct in ("float16", "int8_float16"):
    m = WhisperModel("large-v3-turbo", device="cuda", compute_type=ct)
    for wt in (True, False):
        for beam in (1, 5):
            ts = []
            for _ in range(4):
                t = time.perf_counter()
                segs, _ = m.transcribe(audio, language="id", beam_size=beam, word_timestamps=wt,
                                       condition_on_previous_text=False, temperature=0.0)
                text = " ".join(s.text for s in segs)
                ts.append((time.perf_counter() - t) * 1000)
            print(f"{ct:13s} words={wt!s:5s} beam={beam}  {min(ts[1:]):6.0f} ms  {text[:60]}")
    # encoder-only cost
    from faster_whisper.audio import pad_or_trim
    feats = m.feature_extractor(audio)
    t = time.perf_counter()
    for _ in range(5):
        m.encode(pad_or_trim(feats))
    print(f"{ct:13s} encode only {(time.perf_counter() - t) / 5 * 1000:6.0f} ms")
    del m
