import uvicorn

from .main import app, cfg

if __name__ == "__main__":
    uvicorn.run(app, host=cfg["server"]["host"], port=cfg["server"]["port"], log_level="info")
