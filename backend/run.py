"""Start Altron:  python run.py   then open http://127.0.0.1:8765"""
import os
import threading

import uvicorn

PORT = int(os.environ.get("ALTRON_PORT", "8765"))

if __name__ == "__main__":
    if os.environ.get("ALTRON_NO_BROWSER") != "1":
        from altron import osys
        threading.Timer(1.5, lambda: osys.open_target("http://127.0.0.1:%d" % PORT)).start()
    uvicorn.run("altron.main:app", host="127.0.0.1", port=PORT, log_level="warning")
