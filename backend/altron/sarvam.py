"""Sarvam AI "Bulbul" voices: Indian voices made for Hinglish (code-mixed Hindi-English).

Needs SARVAM_API_KEY in backend/.env (Settings -> Voice -> Real voices -> Sarvam can save it).
Sign-up gives free credit (about ₹100); bulbul:v4-flash costs about ₹2 per 1,000 characters.
Audio streams from /text-to-speech/stream as 16-bit mono PCM at 24 kHz, same as the other real voices.
"""
import datetime as dt
import os
import re
import threading

import httpx

from . import config

API = os.environ.get("SARVAM_BASE_URL", "https://api.sarvam.ai").rstrip("/")
MODEL = os.environ.get("SARVAM_MODEL", "bulbul:v4-flash")
RATE_HZ = 24000
ENV_FILE = config.ENV_FILE
DEVANAGARI = re.compile(r"[ऀ-ॿ]")

# (id, Sarvam persona, name, description, offline stand-in)
VOICES = [
    ("simran", "simran_enhi_companion", "Simran", "Hinglish · friendly companion", "mac:Kiyara (Premium)"),
    ("shubh", "shubh_enhi_companion", "Shubh", "Hinglish · easy-going companion", "mac:Aman"),
    ("ishita", "ishita_enhi_companion", "Ishita", "Hinglish · warm companion", "mac:Kiyara (Premium)"),
    ("shalini", "shalini_enhi_companion", "Shalini", "Hinglish · calm companion", "mac:Kiyara (Premium)"),
    ("sanchita", "sanchita_enhi_companion", "Sanchita", "Hinglish · companion", "mac:Kiyara (Premium)"),
    ("sunny", "sunny_enhi_customer", "Sunny", "Hinglish · clear and helpful", "mac:Aman"),
    ("kabir", "kabir_hi_conversational", "Kabir", "Hindi · conversational", "mac:Aman"),
    ("dev", "dev_en_conversational", "Dev", "Indian English · conversational", "mac:Aman"),
]

PRICE_PER_1K = float(os.environ.get("SARVAM_PRICE_PER_1K", "2.0"))   # ₹ per 1,000 characters (bulbul:v4-flash, before GST)
USAGE_FILE = "sarvam_usage.json"

_st = {"error": ""}
_lock = threading.Lock()


class SarvamError(Exception):
    def __init__(self, msg, status=502):
        super().__init__(msg)
        self.status = status


def key():
    return os.environ.get("SARVAM_API_KEY", "").strip()


def _usage():
    u = config.load_json(USAGE_FILE, {})
    u.setdefault("balance", 100.0)        # ₹ when the count started (sign-up credit)
    u.setdefault("since_chars", 0)        # characters since then
    u.setdefault("month", "")
    u.setdefault("month_chars", 0)
    return u


def _count(n):
    with _lock:
        u = _usage()
        m = dt.date.today().strftime("%Y-%m")
        if u["month"] != m:
            u.update(month=m, month_chars=0)
        u["month_chars"] += n
        u["since_chars"] += n
        config.save_json(USAGE_FILE, u)


def set_balance(rupees):
    """Start counting again from a known balance (after a top-up, or to match the dashboard)."""
    with _lock:
        u = _usage()
        u.update(balance=round(max(0.0, float(rupees)), 2), since_chars=0)
        config.save_json(USAGE_FILE, u)


def usage():
    u = _usage()
    month = u["month_chars"] if u["month"] == dt.date.today().strftime("%Y-%m") else 0
    left = max(0.0, u["balance"] - u["since_chars"] / 1000 * PRICE_PER_1K)
    return {"month_chars": month, "month_cost": round(month / 1000 * PRICE_PER_1K, 2), "balance_start": u["balance"],
            "left": round(left, 2), "chars_left": int(left / PRICE_PER_1K * 1000), "price_per_1k": PRICE_PER_1K}


def status():
    return {"configured": bool(key()), "voices": len(presets()), "error": _st["error"], "usage": usage()}


def presets():
    if not key():
        return []
    return [{"id": "sv:" + vid, "name": name, "group": "Sarvam · Bulbul", "desc": desc, "provider": "sarvam",
             "fallback": fb, "pitch": 1.0, "rate": 1.0} for vid, _, name, desc, fb in VOICES]


def _err(r):
    try:
        e = r.json().get("error") or {}
    except ValueError:
        e = {}
    return e.get("code", ""), (e.get("message") or r.text or "")[:200]


def _open(k, speaker, text, lang, pace):
    client = httpx.Client(timeout=httpx.Timeout(10, read=20))
    body = {"text": text, "language_code": lang, "model": MODEL, "speaker": speaker, "pace": pace,
            "output_audio_codec": "linear16", "speech_sample_rate": RATE_HZ, "enable_preprocessing": True}
    try:
        r = client.send(client.build_request("POST", API + "/text-to-speech/stream", json=body,
                                             headers={"api-subscription-key": k}), stream=True)
    except httpx.HTTPError as e:
        client.close()
        raise SarvamError("Sarvam timed out (%s)" % type(e).__name__, 504)
    if r.status_code == 200:
        return client, r
    r.read()
    code, msg = _err(r)
    r.close()
    client.close()
    if r.status_code == 403 or code == "invalid_api_key_error":
        _st["error"] = "Sarvam rejected the key"
        raise SarvamError("Sarvam rejected the key", 403)
    if r.status_code == 402 or code == "insufficient_quota_error":
        _st["error"] = "No Sarvam credit left (add some at dashboard.sarvam.ai)"
        raise SarvamError("No Sarvam credit left", 429)
    if r.status_code == 429:
        raise SarvamError("Sarvam is rate limiting, try again in a moment", 429)
    raise SarvamError("Sarvam error %s: %s" % (r.status_code, msg), 400 if r.status_code in (400, 422) else 503)


def _pcm(r):
    """Raw PCM chunks; drops a WAV header if the service sends one."""
    head = b""
    it = r.iter_bytes(4096)
    for b in it:
        head += b
        if len(head) >= 64 or not b:
            break
    if head[:4] == b"RIFF":
        i = head.find(b"data")
        head = head[i + 8:] if i >= 0 else head[44:]
    if head:
        yield head
    for b in it:
        yield b


def stream(vid, text, rate=1.0, k=None):
    k = k or key()
    v = next((v for v in VOICES if "sv:" + v[0] == vid), None)
    if not v:
        raise SarvamError("Unknown voice", 400)
    if not k:
        raise SarvamError("Sarvam isn't connected", 503)
    text = text.strip()[:3000]
    pace = round(min(2.0, max(0.5, float(rate or 1))), 2)
    lang = "hi-IN" if DEVANAGARI.search(text) or "_hi_" in v[1] else "en-IN"
    try:
        client, r = _open(k, v[1], text, lang, pace)
    except SarvamError as e:
        if e.status != 400:
            raise
        client, r = _open(k, v[1], text, "en-IN" if lang == "hi-IN" else "hi-IN", pace)   # persona wants the other language
    _st["error"] = ""
    _count(len(text))                     # Sarvam bills the characters sent

    def gen():
        try:
            yield from _pcm(r)
        finally:
            r.close()
            client.close()
    return gen()


def _write_env(value):
    lines = ENV_FILE.read_text("utf-8").splitlines() if ENV_FILE.exists() else []
    lines = [l for l in lines if not l.startswith("SARVAM_API_KEY=")]
    if value:
        lines.append("SARVAM_API_KEY=" + value)
    ENV_FILE.write_text("\n".join(lines) + "\n", "utf-8")
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass


def connect(k):
    """Check the key with one tiny request (costs a fraction of a paisa), then save it to backend/.env."""
    k = k.strip()
    if not re.fullmatch(r"[A-Za-z0-9_\-]{16,200}", k):
        raise ValueError("That doesn't look like a Sarvam API key")
    try:
        b"".join(stream("sv:simran", "Hi!", 1.0, k=k))
    except SarvamError as e:
        raise ValueError(str(e))
    _write_env(k)
    os.environ["SARVAM_API_KEY"] = k
    _st["error"] = ""
    return status()


def disconnect():
    _write_env(None)
    os.environ.pop("SARVAM_API_KEY", None)
    _st["error"] = ""
