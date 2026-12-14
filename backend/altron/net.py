"""Is the internet up? Cached for a few seconds."""
import socket
import time

_cache = {"t": 0, "ok": True}


def online():
    if time.time() - _cache["t"] < 15:
        return _cache["ok"]
    ok = False
    for host in (("1.1.1.1", 53), ("8.8.8.8", 53)):
        try:
            with socket.create_connection(host, timeout=1.2):
                ok = True
                break
        except OSError:
            continue
    _cache.update(t=time.time(), ok=ok)
    return ok
