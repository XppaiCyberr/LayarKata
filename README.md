# LayarKata

Local real-time **Indonesian** speech-to-text caption overlay for **OBS Studio**, powered by **faster-whisper** (`large-v3-turbo` / Indonesian+English fine-tuned CT2 models on NVIDIA CUDA, with automatic CPU fallback), Silero VAD, and responsive word-by-word animations.

## Features

- **One-Click Launch & System Tray**: Double-click `LayarKata.bat` — first-time setup runs automatically, then LayarKata lives quietly in your Windows System Tray (*Open Studio Panel*, *Start / Stop*, *Copy OBS URL*, *Open Transcripts*, *Quit*).
- **Live-Synced OBS Styling**: Set `http://127.0.0.1:7777/overlay/` **once** in OBS. Changing presets, colors, fonts, or word animations in the Studio Panel updates OBS instantly over WebSocket with zero URL re-pasting.
- **Word-by-Word Responsive OBS Overlay**:
  - 4 live styles (**Word Pop**, **Karaoke**, **Spotlight Pill**, **Smooth Reveal**) + 4 one-click presets (**Gaming Pop**, **TikTok Pill**, **Clean Podcast**, **No-Box Outline**).
  - Scales automatically across `1080p`, `720p`, `4K`, `9:16` vertical (TikTok/Shorts/Reels), and compact lower-third strips.
- **Indonesian-First Local ASR**:
  - Built-in model catalog with local cache indicators (`✓ Ready` vs download size), including `large-v3-turbo` and [`Dafisns/whisper-turbo-multilingual-cf-ct2`](https://huggingface.co/Dafisns/whisper-turbo-multilingual-cf-ct2) (Indonesian + Indonesian-accented English).
  - Automatic CPU (`int8`) fallback when no NVIDIA CUDA GPU is present.
  - Custom vocabulary prompt, word replacements (`gw => gue`), and whole-line / `*`-wildcard hallucination blocklist.
- **Studio Control Panel (`ID | EN`)**:
  - Bilingual **Bahasa Indonesia / English** UI toggle, dismissible 3-step quickstart, live mic VU meter, VRAM unload button, and **Export `.srt`** subtitles for CapCut / Premiere / YouTube.
  - Responsive down to narrow **OBS Custom Browser Dock** widths (`Docks → Custom Browser Docks`).

## Requirements

- Windows 10/11 (NVIDIA CUDA GPU recommended; auto-falls back to CPU `int8`)
- [uv](https://docs.astral.sh/uv/) (`winget install astral-sh.uv`)
- Node.js + [pnpm](https://pnpm.io/) (only needed on first run to build the web UI)

## Quick Start

Double-click **`LayarKata.bat`** in the project folder!

Or from PowerShell (with live terminal logs):

```powershell
.\scripts\start.ps1
```

## Adding to OBS

1. Open the Studio Panel at `http://127.0.0.1:7777/panel/`.
2. Pick your microphone and model in **Audio & Model**.
3. Click **Copy URL** (`http://127.0.0.1:7777/overlay/`).
4. In OBS: **Sources → + → Browser** → paste the URL, set Width `1920`, Height `1080` (or `1080 × 1920` for vertical). The background is transparent automatically.
5. Pick a preset or tweak any slider in **Overlay Style** — OBS updates live!

> Optional per-source overrides: you can still append query parameters to override specific settings on a second OBS Browser Source (`?style=pill&accent=38bdf8&lines=1&pos=top`).

## Development & Tests

```powershell
# Rebuild web UI
cd web; pnpm build

# Run unit & API/WebSocket tests (no GPU needed)
cd server; uv run pytest -m "not gpu" -v

# Run full suite including GPU streaming tests
cd server; uv run pytest -s

# CLI mic / file test without OBS
cd server; uv run python -m app.spike
```
