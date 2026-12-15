"""Neural voices that run offline (Piper). Voice files live in data/voices/<id>.onnx (+ .onnx.json).

Add more: download any voice from https://huggingface.co/rhasspy/piper-voices into data/voices.
"""
import io
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import warnings
import wave

from . import config, kokoro, osys

VOICES_DIR = config.DATA_DIR / "voices"
_cache = {}
_lock = threading.Lock()

try:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            from piper_tts import PiperVoice, SynthesisConfig
        except ImportError:
            from piper import PiperVoice, SynthesisConfig
except Exception:          # piper not installed: neural voices simply don't show up
    PiperVoice = None

GENDER = {"pratham": "male", "rohan": "male", "priyamvada": "female"}


_mac = {"at": 0, "list": []}


def mac_voices():
    """Apple's downloaded HD voices (Premium / Enhanced) for Indian English and Hindi.
    Browsers don't offer these, so Zoro renders them on the Mac and plays them in the page."""
    if not osys.IS_MAC:
        return []
    if time.time() - _mac["at"] < 60:
        return _mac["list"]
    out = []
    try:
        lines = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, timeout=10).stdout.splitlines()
    except Exception:
        lines = []
    seen = set()
    for line in lines:
        m = re.match(r"^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#", line)
        if not m:
            continue
        name, locale = m.group(1).strip(), m.group(2)
        if locale not in ("en_IN", "hi_IN", "en_US", "en_GB") or name in seen:
            continue
        if locale not in ("en_IN", "hi_IN") and not name.startswith(STANDARD):
            continue
        q = re.search(r"\((Premium|Enhanced)\)", name)
        short = name.split(" (")[0]
        if not q:
            if short in STANDARD and short not in seen:   # plain voices, for the studio voices' offline stand-ins
                seen.add(short)
                out.append({"id": "mac:" + short, "name": short, "quality": "Standard", "lang": "en",
                            "gender": MAC_GENDER.get(short, ""), "locale": locale})
            continue
        seen.add(name)
        out.append({"id": "mac:" + name, "name": name.split(" (")[0], "quality": q.group(1),
                    "lang": locale[:2], "gender": MAC_GENDER.get(name.split(" (")[0], ""), "locale": locale})
    out.sort(key=lambda v: (v["lang"], v["name"], v["quality"] != "Premium"))
    _mac.update(at=time.time(), list=out)
    return out


STANDARD = ("Rishi", "Aman", "Tara", "Samantha", "Daniel")
MAC_GENDER = {"Kiyara": "female", "Lekha": "female", "Isha": "female", "Veena": "female", "Tara": "female",
              "Rishi": "male", "Aman": "male", "Samantha": "female", "Daniel": "male"}


def _mac_synth(text, vid, rate):
    name = vid[4:]
    fd, path = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        subprocess.run(["say", "-v", name, "-r", str(int(185 * rate)), "--file-format=WAVE",
                        "--data-format=LEI16@22050", "-o", path, "-f", "-"],
                       input=text[:1200], text=True, check=True, timeout=60)
        with open(path, "rb") as f:
            return f.read()
    finally:
        os.unlink(path)


def voices():
    return kokoro.voices() + _piper_voices() + mac_voices()


def _piper_voices():
    if PiperVoice is None or not VOICES_DIR.is_dir():
        return []
    out = []
    for f in sorted(VOICES_DIR.glob("*.onnx")):
        meta = f.with_suffix(".onnx.json")
        if not meta.exists():
            continue
        vid = f.stem                                   # e.g. hi_IN-pratham-medium
        parts = vid.split("-")
        try:
            lang = json.loads(meta.read_text("utf-8")).get("language", {}).get("family") or parts[0][:2]
        except (ValueError, OSError):
            lang = parts[0][:2]
        speaker = parts[1] if len(parts) > 1 else vid
        out.append({"id": vid, "name": speaker.capitalize(), "lang": lang, "quality": "Neural",
                    "gender": GENDER.get(speaker, ""), "locale": parts[0]})
    return out


def _voice(vid):
    if vid not in {v["id"] for v in _piper_voices()}:
        raise ValueError("Unknown voice")
    with _lock:
        if vid not in _cache:
            _cache[vid] = PiperVoice.load(str(VOICES_DIR / (vid + ".onnx")))
        return _cache[vid]


def synth(text, vid, rate=1.0):
    """Return WAV bytes for text spoken by voice vid. rate > 1 is faster."""
    rate = min(2.0, max(0.5, float(rate or 1)))
    if vid.startswith("kokoro:"):
        return kokoro.synth(text, vid, rate)
    if vid.startswith("mac:"):
        if vid not in {v["id"] for v in mac_voices()}:
            raise ValueError("Unknown voice")
        return _mac_synth(text, vid, rate)
    v = _voice(vid)
    cfg = SynthesisConfig(length_scale=1.0 / rate, sentence_silence=0.15)
    buf = io.BytesIO()
    with _lock:   # onnx sessions are not meant to be shared across threads at once
        with wave.open(buf, "wb") as w:
            v.synthesize_wav(text[:1200], w, syn_config=cfg)
    return buf.getvalue()


def warm_up():
    """Load the Hindi voice in the background so the first reply isn't slow."""
    def go():
        try:
            if kokoro.installed():
                kokoro.warm_up()
            for v in _piper_voices():
                if v["lang"] == "hi":
                    synth("नमस्ते", v["id"])
            for v in mac_voices():
                if v["quality"] == "Premium":
                    synth("नमस्ते" if v["lang"] == "hi" else "Hello", v["id"])
        except Exception:
            pass
    threading.Thread(target=go, daemon=True).start()


HINDI_VOICES = ["pratham", "priyamvada", "rohan"]
BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/%s/medium/hi_IN-%s-medium.%s"


def download():
    """python -m altron.tts   downloads the Hindi neural voices (about 60 MB each)."""
    import urllib.request
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    for name in HINDI_VOICES:
        for ext in ("onnx.json", "onnx"):
            dest = VOICES_DIR / ("hi_IN-%s-medium.%s" % (name, ext))
            if dest.exists():
                continue
            print("downloading", dest.name)
            tmp = dest.with_suffix(dest.suffix + ".part")
            urllib.request.urlretrieve(BASE % (name, name, ext), tmp)
            tmp.rename(dest)
    print("done:", ", ".join(v["name"] for v in voices()))


if __name__ == "__main__":
    download()
