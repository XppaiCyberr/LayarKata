"""Windows system tray companion for LayarKata."""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
import webbrowser

from PIL import Image, ImageDraw
import pystray
import uvicorn

from .config import ROOT
from .main import app, cfg, engine

log = logging.getLogger("caption.tray")


def _make_icon(live: bool = False) -> Image.Image:
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Rounded LayarKata badge
    draw.rounded_rectangle((4, 4, 60, 60), radius=14, fill=(91, 140, 255, 255))
    # Caption bar lines
    draw.rounded_rectangle((14, 24, 34, 30), radius=3, fill=(255, 255, 255, 255))
    draw.rounded_rectangle((38, 24, 50, 30), radius=3, fill=(250, 204, 21, 255))
    draw.rounded_rectangle((14, 36, 50, 42), radius=3, fill=(255, 255, 255, 225))
    # Small live dot in bottom-right corner
    dot = (34, 197, 94, 255) if live else (148, 163, 184, 255)
    draw.ellipse((44, 44, 60, 60), fill=dot, outline=(14, 17, 24, 255), width=3)
    return img


def _copy_clipboard(text: str) -> None:
    try:
        subprocess.run(["clip"], input=text.encode("utf-8"), check=False, creationflags=0x08000000)
    except Exception:  # noqa: BLE001
        log.warning("Could not copy to clipboard")


def run_with_tray(open_browser: bool = False) -> None:
    if sys.stdout is None or sys.stderr is None:
        log_file = ROOT / "layarkata.log"
        fh = logging.FileHandler(log_file, encoding="utf-8")
        fh.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
        logging.getLogger().addHandler(fh)
        logging.getLogger().setLevel(logging.INFO)

    host = cfg["server"]["host"]
    port = cfg["server"]["port"]
    panel_url = f"http://{host}:{port}/panel/"
    overlay_url = f"http://{host}:{port}/overlay/"

    uv_cfg = uvicorn.Config(app, host=host, port=port, log_level="info")
    server = uvicorn.Server(uv_cfg)
    # Prevent uvicorn from installing signal handlers outside the main thread.
    server.install_signal_handlers = lambda: None  # type: ignore[method-assign]

    srv_thread = threading.Thread(target=server.run, name="uvicorn", daemon=True)
    srv_thread.start()

    def open_panel(_icon=None, _item=None):
        webbrowser.open(panel_url)

    def toggle_engine(icon, _item):
        if engine.state in ("running", "loading"):
            threading.Thread(target=engine.stop, daemon=True).start()
        else:
            engine.start()
        icon.update_menu()

    def copy_overlay(_icon, _item):
        _copy_clipboard(overlay_url)

    def open_transcripts(_icon, _item):
        d = ROOT / cfg["transcripts"].get("dir", "transcripts")
        d.mkdir(parents=True, exist_ok=True)
        os.startfile(str(d))

    def quit_app(icon, _item):
        server.should_exit = True
        icon.stop()

    def toggle_label(_item) -> str:
        return "Stop Captioning" if engine.state in ("running", "loading") else "Start Captioning"

    icon = pystray.Icon(
        "LayarKata",
        _make_icon(live=False),
        "LayarKata · Indonesian Live Captions",
        menu=pystray.Menu(
            pystray.MenuItem("Open Studio Panel", open_panel, default=True),
            pystray.MenuItem(toggle_label, toggle_engine),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Copy OBS Overlay URL", copy_overlay),
            pystray.MenuItem("Open Transcripts Folder", open_transcripts),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit LayarKata", quit_app),
        ),
    )

    stop_watch = threading.Event()

    def watch_state():
        last = None
        while not stop_watch.is_set():
            live = engine.state == "running"
            if live != last:
                last = live
                icon.icon = _make_icon(live=live)
                icon.title = f"LayarKata · {'Live' if live else engine.state.capitalize()}"
                try:
                    icon.update_menu()
                except Exception:  # noqa: BLE001
                    pass
            stop_watch.wait(0.8)

    def on_setup(ic: pystray.Icon):
        ic.visible = True
        if open_browser:
            webbrowser.open(panel_url)
        threading.Thread(target=watch_state, daemon=True).start()

    try:
        icon.run(setup=on_setup)
    finally:
        stop_watch.set()
        server.should_exit = True
        srv_thread.join(timeout=8)
