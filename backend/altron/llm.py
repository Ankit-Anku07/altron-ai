"""One place that talks to Claude."""
import os
import threading

from . import config

FALLBACK_BETA = "server-side-fallback-2026-07-01"
_client = None
_lock = threading.Lock()
_state = {"ok": None, "error": ""}


def client():
    global _client
    with _lock:
        if _client is None:
            import anthropic
            # Reads ANTHROPIC_API_KEY, or an `ant auth login` profile.
            _client = anthropic.Anthropic(max_retries=2, timeout=600)
        return _client


def available():
    """True when Claude can be reached (credentials exist and the last call didn't fail on auth)."""
    if _state["ok"] is False:
        return False
    if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"):
        return True
    from pathlib import Path
    return (Path.home() / ".config" / "anthropic").exists()


def mark(ok, error=""):
    _state["ok"] = ok
    _state["error"] = error


def status():
    return {"available": available(), "error": _state["error"], "model": config.MODEL}


def create(**kw):
    """Messages call with refusal fallback switched on (server picks the fallback model)."""
    kw.setdefault("model", config.MODEL)
    return client().beta.messages.create(betas=[FALLBACK_BETA], fallbacks="default", **kw)


def stream_final(**kw):
    """Streaming call for long outputs; returns the final message."""
    kw.setdefault("model", config.MODEL)
    with client().beta.messages.stream(betas=[FALLBACK_BETA], fallbacks="default", **kw) as s:
        return s.get_final_message()


def text_of(msg):
    return "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")
