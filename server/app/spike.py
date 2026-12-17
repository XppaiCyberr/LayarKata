"""CLI harness: print live captions from the mic or a file.

  uv run python -m app.spike                # default mic
  uv run python -m app.spike --file x.mp3   # simulate a stream from a file
"""

from __future__ import annotations

import argparse
import queue
import sys
import time

import numpy as np

from .asr import SR, StreamingTranscriber, load_model
from .audio import MicSource, resolve_device
from .config import Config
from .filters import TextFilter


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--file")
    ap.add_argument("--realtime", action="store_true", help="pace file input at 1x speed")
    ap.add_argument("--model")
    args = ap.parse_args()

    cfg = Config()
    asr_cfg = dict(cfg["asr"])
    if args.model:
        asr_cfg["model"] = args.model
    t0 = time.perf_counter()
    model = load_model(asr_cfg)
    print(f"model {asr_cfg['model']} loaded on {asr_cfg['device']} in {time.perf_counter() - t0:.1f}s", file=sys.stderr)
    tf = TextFilter(cfg["filters"]["blocklist"], cfg["filters"]["replacements"])
    st = StreamingTranscriber(model, asr_cfg, tf)

    def show(events):
        for e in events:
            if e["type"] == "final":
                print(f"\r\033[K[{e['start']:6.2f}-{e['end']:6.2f}] {e['text']}  ({e['proc_ms']} ms)", flush=True)
            else:
                line = f"{e['stable']} \033[2m{e['unstable']}\033[0m  ({e['proc_ms']} ms)"
                print(f"\r\033[K… {line[-150:]}", end="", flush=True)

    if args.file:
        from faster_whisper import decode_audio

        audio = decode_audio(args.file, sampling_rate=SR)
        audio = np.concatenate([audio, np.zeros(SR * 2, dtype=np.float32)])
        chunk = int(SR * 0.1)
        wall0 = time.perf_counter()
        for i in range(0, len(audio), chunk):
            show(st.push(audio[i : i + chunk]))
            if args.realtime:
                lag = (i + chunk) / SR - (time.perf_counter() - wall0)
                if lag > 0:
                    time.sleep(lag)
        show(st.flush())
        wall = time.perf_counter() - wall0
        print(f"\naudio {len(audio) / SR:.1f}s processed in {wall:.1f}s (RTF {wall / (len(audio) / SR):.2f})", file=sys.stderr)
        return

    dev = resolve_device(cfg["audio"]["device"])
    print(f"listening on: {dev.label}  (Ctrl+C to stop)", file=sys.stderr)
    mic = MicSource(dev)
    mic.start()
    try:
        while True:
            chunks = [mic.queue.get()]
            while True:
                try:
                    chunks.append(mic.queue.get_nowait())
                except queue.Empty:
                    break
            show(st.push(np.concatenate(chunks)))
    except KeyboardInterrupt:
        show(st.flush())
    finally:
        mic.stop()


if __name__ == "__main__":
    main()
