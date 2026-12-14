"""Event hub between the Python side and the browser UI (over a WebSocket).

The brain runs in worker threads, so everything here is thread-safe and
hands messages to the asyncio loop that owns the sockets.
"""
import asyncio
import base64
import threading
import time
import uuid

from . import osys

_loop = None
_clients = set()
_waiting = {}          # id -> {"event": threading.Event, "value": ...}
_wlock = threading.Lock()


def attach_loop(loop):
    global _loop
    _loop = loop


_order = []            # clients, oldest first; the last one that claimed is active


def add_client(ws):
    _clients.add(ws)
    _order.append(ws)


def remove_client(ws):
    _clients.discard(ws)
    if ws in _order:
        _order.remove(ws)


def claim(ws):
    """Make this tab the one that speaks and listens."""
    if ws in _order:
        _order.remove(ws)
        _order.append(ws)


async def announce_active():
    """Tell every open tab whether it is the active one, so only one speaks and listens."""
    active = _order[-1] if _order else None
    for ws in list(_clients):
        try:
            await ws.send_json({"type": "active", "you": ws is active, "tabs": len(_clients), "ts": time.time()})
        except Exception:
            _clients.discard(ws)


def has_ui():
    return bool(_clients)


async def _send_all(msg):
    dead = []
    for ws in list(_clients):
        try:
            await ws.send_json(msg)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _clients.discard(ws)


def emit(kind, **data):
    data["type"] = kind
    data["ts"] = time.time()
    if _loop and _clients:
        asyncio.run_coroutine_threadsafe(_send_all(data), _loop)


def _ask(kind, timeout, **data):
    rid = uuid.uuid4().hex
    slot = {"event": threading.Event(), "value": None}
    with _wlock:
        _waiting[rid] = slot
    emit(kind, id=rid, **data)
    slot["event"].wait(timeout)
    with _wlock:
        _waiting.pop(rid, None)
    return slot["value"]


def answer(rid, value):
    with _wlock:
        slot = _waiting.get(rid)
    if slot:
        slot["value"] = value
        slot["event"].set()
        return True
    return False


def pending_confirm_id():
    with _wlock:
        for rid, slot in _waiting.items():
            if slot.get("kind") == "confirm":
                return rid
    return None


def confirm(text, timeout=60):
    """Ask the person on screen. No UI connected means no."""
    if not has_ui():
        return False
    rid = uuid.uuid4().hex
    slot = {"event": threading.Event(), "value": None, "kind": "confirm"}
    with _wlock:
        _waiting[rid] = slot
    emit("confirm", id=rid, text=text)
    slot["event"].wait(timeout)
    with _wlock:
        _waiting.pop(rid, None)
    emit("confirm_closed", id=rid)
    return slot["value"] is True


def camera_frame(timeout=15):
    """Ask the browser for one camera frame. Returns JPEG bytes or None."""
    if not has_ui():
        return None
    data = _ask("camera_request", timeout)
    if not data or not isinstance(data, str):
        return None
    if "," in data:
        data = data.split(",", 1)[1]
    try:
        return base64.b64decode(data)
    except ValueError:
        return None


def speak(text, title="Altron"):
    """Say something even if nobody asked (alarms, background work)."""
    if has_ui():
        emit("speak", text=text)
    else:
        osys.notify(title, text)
        osys.say(text)


class Ctx:
    """Passed to every tool."""

    def __init__(self, session="main"):
        self.session = session
        self.cancelled = False

    def emit(self, kind, **data):
        emit(kind, **data)

    def status(self, text):
        emit("status", text=text, session=self.session)

    def confirm(self, text):
        return confirm(text)
