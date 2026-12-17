import argparse
import threading
import time
import webbrowser

import uvicorn

from .main import app, cfg


def main() -> None:
    ap = argparse.ArgumentParser(description="LayarKata local caption server")
    ap.add_argument("--tray", action="store_true", help="Run with a Windows system tray icon")
    ap.add_argument("--open", dest="open_browser", action="store_true", help="Open the Studio Panel in your browser")
    args = ap.parse_args()

    if args.tray:
        from .tray import run_with_tray

        run_with_tray(open_browser=args.open_browser)
        return

    host = cfg["server"]["host"]
    port = cfg["server"]["port"]
    if args.open_browser:
        threading.Timer(1.2, lambda: webbrowser.open(f"http://{host}:{port}/panel/")).start()
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
