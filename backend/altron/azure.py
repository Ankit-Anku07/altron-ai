"""Microsoft Azure Speech: natural Indian neural voices (great at Hinglish), free tier F0 ≈ 500,000
characters a month. Needs AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in backend/.env (Settings can save them).
Audio streams back as raw 16-bit mono PCM at 24 kHz, same as the Gemini studio voices.
"""
import datetime as dt
import os
import re
import threading
import time
from xml.sax.saxutils import escape

import httpx

from . import config

RATE_HZ = 24000
ENV_FILE = config.ENV_FILE

# Shown only if this Azure region actually offers the voice.
CANDIDATES = [
    ("aarti", "en-IN-AartiNeural", "Aarti", "female", "Natural Hinglish, warm"),
    ("arjun", "en-IN-ArjunNeural", "Arjun", "male", "Natural Hinglish, easy-going"),
    ("neerja", "en-IN-NeerjaNeural", "Neerja", "female", "Bright, expressive Indian English"),
    ("prabhat", "en-IN-PrabhatNeural", "Prabhat", "male", "Clear Indian English"),
    ("ananya", "en-IN-AnanyaNeural", "Ananya", "female", "Young and friendly"),
    ("kunal", "en-IN-KunalNeural", "Kunal", "male", "Young and casual"),
    ("swara", "hi-IN-SwaraNeural", "Swara", "female", "Hindi"),
    ("madhur", "hi-IN-MadhurNeural", "Madhur", "male", "Hindi"),
]
STANDIN = {"female": ("mac:Kiyara (Premium)", 1.0), "male": ("mac:Aman", 1.0)}

_lock = threading.Lock()
_st = {"names": None, "at": 0, "error": ""}
FREE_PER_MONTH = int(os.environ.get("AZURE_FREE_CHARS", "500000"))   # Free F0 tier


def _count(n):
    m = dt.date.today().strftime("%Y-%m")
    with _lock:
        u = config.load_json("azure_usage.json", {})
        if u.get("month") != m:
            u = {"month": m, "chars": 0}
        u["chars"] += n
        config.save_json("azure_usage.json", u)


def usage():
    u = config.load_json("azure_usage.json", {})
    used = u.get("chars", 0) if u.get("month") == dt.date.today().strftime("%Y-%m") else 0
    return {"used": used, "left": max(0, FREE_PER_MONTH - used), "total": FREE_PER_MONTH}


def key():
    return os.environ.get("AZURE_SPEECH_KEY", "").strip()


def region():
    return (os.environ.get("AZURE_SPEECH_REGION", "").strip() or "centralindia").lower()


def _base(reg=None):
    return "https://%s.tts.speech.microsoft.com/cognitiveservices" % (reg or region())


def _list(k, reg):
    r = httpx.get(_base(reg) + "/voices/list", headers={"Ocp-Apim-Subscription-Key": k}, timeout=12)
    if r.status_code == 401:
        raise ValueError("Azure says the key is wrong for region '%s'" % reg)
    r.raise_for_status()
    return {v["ShortName"] for v in r.json()}


def _names():
    if not key():
        return set()
    with _lock:
        if _st["names"] is None or time.time() - _st["at"] > 6 * 3600:
            try:
                _st["names"] = _list(key(), region())
                _st["error"] = ""
            except Exception as e:
                _st["names"] = set()
                _st["error"] = str(e)[:200]
            _st["at"] = time.time()
        return _st["names"]


def status():
    return {"configured": bool(key()), "region": region() if key() else "", "voices": len(presets()),
            "error": _st["error"]}


def presets():
    have = _names()
    out = []
    for pid, short, name, gender, desc in CANDIDATES:
        if short in have:
            fb, pitch = STANDIN[gender]
            out.append({"id": "az:" + pid, "name": name, "group": "Azure · Indian voices", "desc": desc,
                        "gender": gender, "provider": "azure", "fallback": fb, "pitch": pitch, "rate": 1.0})
    return out


def connect(k, reg):
    """Check a key, then save it to backend/.env and use it right away."""
    k, reg = k.strip(), (reg.strip() or "centralindia").lower()
    if not re.fullmatch(r"[A-Za-z0-9]{20,100}", k):
        raise ValueError("That doesn't look like an Azure Speech key")
    if not re.fullmatch(r"[a-z0-9]{3,30}", reg):
        raise ValueError("That doesn't look like an Azure region (e.g. centralindia)")
    names = _list(k, reg)
    lines = ENV_FILE.read_text("utf-8").splitlines() if ENV_FILE.exists() else []
    lines = [l for l in lines if not l.startswith(("AZURE_SPEECH_KEY=", "AZURE_SPEECH_REGION="))]
    lines += ["AZURE_SPEECH_KEY=" + k, "AZURE_SPEECH_REGION=" + reg]
    ENV_FILE.write_text("\n".join(lines) + "\n", "utf-8")
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass
    os.environ["AZURE_SPEECH_KEY"], os.environ["AZURE_SPEECH_REGION"] = k, reg
    with _lock:
        _st.update(names=names, at=time.time(), error="")
    return status()


def disconnect():
    lines = ENV_FILE.read_text("utf-8").splitlines() if ENV_FILE.exists() else []
    ENV_FILE.write_text("\n".join(l for l in lines if not l.startswith(("AZURE_SPEECH_KEY=", "AZURE_SPEECH_REGION="))) + "\n", "utf-8")
    os.environ.pop("AZURE_SPEECH_KEY", None)
    os.environ.pop("AZURE_SPEECH_REGION", None)
    with _lock:
        _st.update(names=None, at=0, error="")


class AzureError(Exception):
    def __init__(self, msg, status=502):
        super().__init__(msg)
        self.status = status


def stream(vid, text, rate=1.0):
    pid = vid.replace("az:", "", 1)
    c = next((c for c in CANDIDATES if c[0] == pid), None)
    if not c:
        raise AzureError("Unknown voice", 400)
    if not key():
        raise AzureError("Azure isn't connected", 503)
    short = c[1]
    pct = int(round((min(1.6, max(0.6, float(rate or 1))) - 1) * 100))
    ssml = ("<speak version='1.0' xml:lang='%s' xmlns='http://www.w3.org/2001/10/synthesis'>"
            "<voice name='%s'><prosody rate='%+d%%'>%s</prosody></voice></speak>"
            % (short[:5], short, pct, escape(text.strip()[:1500])))
    client = httpx.Client(timeout=httpx.Timeout(10, read=15))
    try:
        r = client.send(client.build_request("POST", "https://%s.tts.speech.microsoft.com/cognitiveservices/v1" % region(),
                                             headers={"Ocp-Apim-Subscription-Key": key(),
                                                      "Content-Type": "application/ssml+xml",
                                                      "X-Microsoft-OutputFormat": "raw-24khz-16bit-mono-pcm",
                                                      "User-Agent": "altron"},
                                             content=ssml.encode("utf-8")), stream=True)
    except httpx.HTTPError as e:
        client.close()
        raise AzureError("Azure timed out (%s)" % type(e).__name__, 504)
    if r.status_code != 200:
        r.read()
        r.close()
        client.close()
        raise AzureError("Azure voice error %s" % r.status_code, 429 if r.status_code in (429, 403) else 503)
    _count(len(text.strip()[:1500]))

    def gen():
        try:
            for b in r.iter_bytes(4096):
                yield b
        finally:
            r.close()
            client.close()
    return gen()
