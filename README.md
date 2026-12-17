# LayarKata

Local real-time **Indonesian** speech-to-text caption overlay for **OBS Studio**, powered by **faster-whisper** (`large-v3-turbo` / Indonesian+English fine-tuned CT2 models on NVIDIA CUDA), Silero VAD, and responsive word-by-word animations.

## Features

- **100% Local GPU ASR**: Runs `faster-whisper` (`int8_float16` on CUDA) with Silero VAD to skip silence and avoid GPU load when you're not speaking.
- **Indonesian-first Tuning**: Forced Indonesian decoding (`language="id"`), custom vocabulary prompt, word replacements (`gw => gue`), and whole-line / `*`-wildcard hallucination filtering (e.g. drops *"Terima kasih telah menonton"* on silence while keeping *"Terima kasih buat donasinya!"*).
- **Word-by-Word Responsive OBS Overlay**:
  - 4 live caption styles: **Word Pop**, **Karaoke**, **Spotlight Pill** (TikTok/CapCut style), and **Smooth Reveal**.
  - Responsive canvas scaling across `1080p`, `720p`, `4K`, `9:16` vertical (TikTok/Shorts/Reels), and compact lower-third OBS Browser Sources.
- **Studio Control Panel**:
  - Start / Stop / Unload VRAM controls, live mic VU meter, latency readout, and live transcript feed.
  - Interactive 16:9 / 9:16 / Strip live preview over Transparent, Dark Game, and Bright Scene backdrops.
  - Built-in model presets including `large-v3-turbo` and [`Dafisns/whisper-turbo-multilingual-cf-ct2`](https://huggingface.co/Dafisns/whisper-turbo-multilingual-cf-ct2) (Indonesian + Indonesian-accented English).
  - Dockable inside OBS via **Docks → Custom Browser Docks**.

## Requirements

- Windows 10/11 with an NVIDIA CUDA GPU
- [uv](https://docs.astral.sh/uv/) (auto-manages Python 3.12 + CUDA runtime libraries)
- Node.js + [pnpm](https://pnpm.io/)

## Quick Start

```powershell
# 1. Install backend & web dependencies (first time only)
cd server; uv sync
cd ..\web; pnpm install; pnpm build
cd ..

# 2. Launch LayarKata (starts server + opens Studio Panel)
.\scripts\start.ps1
```

If PowerShell blocks local scripts:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

## Adding to OBS

1. Open the Studio Panel at `http://127.0.0.1:7777/panel/`.
2. Pick your microphone and model in **Audio & Model**, and style your captions in **Overlay Style**.
3. Click **Copy URL** (e.g. `http://127.0.0.1:7777/overlay/?style=pill`).
4. In OBS: **Sources → + → Browser** → paste the URL, set Width `1920`, Height `1080` (or `1080 × 1920` for vertical). The background is transparent automatically.
5. Use **Send Test** in the panel to preview styling in OBS without talking.

## Overlay URL Parameters

All optional (or configure visually via the Studio Panel):

`style` (`pop` | `karaoke` | `pill` | `typewriter`), `accent` (active-word hex without `#`), `speed` (`fast` | `normal` | `smooth`), `size` (base px at 1920×1080, scales responsively), `font`, `weight`, `color` (hex without `#`), `draft`, `bg` (opacity `0..1`), `bgcolor`, `stroke` (px), `lines`, `hold` (seconds before fade-out, `0` = stay), `width` (`%`), `margin` (base px, scales responsively), `pos` (`bottom` | `top`), `align` (`left` | `center` | `right`), `partial` (`1` | `0`), `upper` (`0` | `1`).

## Tuning & Transcripts

- Edit settings in the Studio Panel or directly in `server/config.yaml`.
- **Lower GPU load while gaming**: switch model to `medium` or `small`, or increase `asr.step_seconds` (default `0.7`).
- **Transcripts**: saved automatically to `server/transcripts/`.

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
