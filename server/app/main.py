"""FastAPI server: WebSocket caption feed + live overlay sync + control API + static UI.

  uv run python -m app
  uv run python -m app --tray --open
"""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any

from fastapi import Body, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .audio import list_input_devices
from .config import ROOT, Config
from .engine import Engine
from .models import cuda_available, list_models

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
log = logging.getLogger("caption.server")

WEB_DIST = ROOT.parent / "web" / "dist"
RESTART_KEYS = {"audio", "asr", "filters"}

cfg = Config()
clients: set[WebSocket] = set()
loop: asyncio.AbstractEventLoop | None = None


async def _broadcast(event: dict) -> None:
    msg = json.dumps(event, ensure_ascii=False)
    dead = []
    for ws in list(clients):
        try:
            await ws.send_text(msg)
        except Exception:  # noqa: BLE001
            dead.append(ws)
    for ws in dead:
        clients.discard(ws)


def emit_threadsafe(event: dict) -> None:
    if loop is not None and not loop.is_closed():
        asyncio.run_coroutine_threadsafe(_broadcast(event), loop)


engine = Engine(cfg, emit_threadsafe)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global loop
    loop = asyncio.get_running_loop()
    if cfg["autostart"]:
        engine.start()
    yield
    await asyncio.to_thread(engine.stop)


app = FastAPI(title="LayarKata", lifespan=lifespan)


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    clients.add(ws)
    try:
        await ws.send_text(
            json.dumps(
                {
                    "type": "hello",
                    "status": engine.status(),
                    "overlay": cfg["overlay"],
                    "recent": list(engine.recent)[-20:],
                },
                ensure_ascii=False,
            )
        )
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)


@app.get("/api/status")
def api_status() -> dict:
    return engine.status()


@app.get("/api/devices")
def api_devices() -> list[dict]:
    return [
        {"label": d.label, "name": d.name, "hostapi": d.hostapi, "is_default": d.is_default}
        for d in list_input_devices()
    ]


@app.get("/api/models")
def api_models() -> dict:
    return {"cuda": cuda_available(), "models": list_models()}


@app.get("/api/config")
def api_get_config() -> dict:
    return cfg.data


@app.post("/api/config")
async def api_set_config(patch: dict[str, Any] = Body(...)) -> dict:
    cfg.update(patch)
    if "overlay" in patch:
        await _broadcast({"type": "style", "overlay": cfg["overlay"]})
    if RESTART_KEYS & patch.keys() and engine.state in ("running", "loading", "error"):
        await asyncio.to_thread(engine.restart)
    return cfg.data


@app.get("/api/overlay")
def api_get_overlay() -> dict:
    return cfg["overlay"]


@app.post("/api/overlay")
async def api_set_overlay(style: dict[str, Any] = Body(...)) -> dict:
    """Save overlay style and live-sync it to every connected OBS Browser Source."""
    cfg.update({"overlay": style})
    await _broadcast({"type": "style", "overlay": cfg["overlay"]})
    return cfg["overlay"]


@app.post("/api/start")
async def api_start() -> dict:
    engine.start()
    return engine.status()


@app.post("/api/stop")
async def api_stop() -> dict:
    await asyncio.to_thread(engine.stop)
    return engine.status()


@app.post("/api/unload")
async def api_unload() -> dict:
    await asyncio.to_thread(engine.unload_model)
    return engine.status()


@app.post("/api/clear")
async def api_clear() -> dict:
    await _broadcast({"type": "clear"})
    return {"ok": True}


@app.post("/api/transcript/clear")
def api_clear_transcript() -> dict:
    engine.clear_transcript()
    return {"ok": True}


@app.get("/api/transcript.srt")
def api_export_srt() -> PlainTextResponse:
    content = engine.export_srt()
    fname = f"LayarKata_{datetime.now():%Y-%m-%d_%H%M%S}.srt"
    return PlainTextResponse(
        content,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.post("/api/test")
async def api_test(body: dict[str, Any] = Body(default={})) -> dict:
    """Send a fake caption (for styling the overlay without talking)."""
    text = body.get("text") or "Halo semuanya, ini adalah contoh teks caption untuk mengatur tampilan."
    await _broadcast({"type": "final", "id": -1, "text": text, "test": True})
    return {"ok": True}


@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse("/panel/")


if WEB_DIST.is_dir():
    app.mount("/", StaticFiles(directory=WEB_DIST, html=True), name="web")
else:

    @app.get("/{path:path}", include_in_schema=False)
    def not_built(path: str):  # noqa: ARG001
        return HTMLResponse(
            "<h3>Web UI not built.</h3><p>Run <code>pnpm install &amp;&amp; pnpm build</code> in <code>web/</code>.</p>",
            status_code=503,
        )
