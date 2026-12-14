"""Studio voices: Gemini's speech model, streamed so the first words play about a second after asking.

Two families:
- Real-human Hinglish voices (relaxed, natural, like a friend on a call).
- Anime-style English voices: original character archetypes, not copies of any real character or actor.

Each preset has a "fallback": a local Mac voice plus a pitch shift, used offline or when Gemini's free
limit is used up. Audio comes back as raw 16-bit mono PCM at 24 kHz.
"""
import base64
import json
import os
import re
import threading
import time
from collections import OrderedDict

import httpx

from . import azure, config, gemini_brain, kokoro, osys, sarvam

MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-2.5-flash-preview-tts"]
API = "https://generativelanguage.googleapis.com/v1beta/models/%s:streamGenerateContent?alt=sse"
RATE_HZ = 24000

# id -> preset. "voice" is a Gemini prebuilt voice; "notes" go in the director's notes (never spoken).
PRESETS = OrderedDict([
    ("riya", {"name": "Riya", "group": "Real human · Hinglish", "gender": "female", "voice": "Aoede",
              "desc": "Warm, relaxed girl next door",
              "notes": "A warm, relaxed young Indian woman casually chatting with a close friend on a call. Natural "
                       "Hinglish with a soft Indian accent: Hindi words sound Hindi, English words sound Indian-English. "
                       "Real conversational pace with tiny natural pauses, a smile in the voice, never like reading aloud.",
              "fallback": "mac:Kiyara (Premium)", "pitch": 1.0, "rate": 1.0}),
    ("kabir", {"name": "Kabir", "group": "Real human · Hinglish", "gender": "male", "voice": "Achird",
               "desc": "Chill, friendly guy",
               "notes": "A chill, friendly young Indian guy talking to his best friend. Natural Hinglish with an easy "
                        "Indian accent, relaxed and confident, light laughter in the voice, real conversational pace.",
               "fallback": "mac:Aman", "pitch": 1.0, "rate": 1.0}),
    ("meher", {"name": "Meher", "group": "Real human · Hinglish", "gender": "female", "voice": "Sulafat",
               "desc": "Soft, calm and caring",
               "notes": "A soft-spoken, calm and caring Indian woman, gentle and reassuring, like late-night talk with "
                        "someone you trust. Natural Hinglish, unhurried, warm, intimate but clear.",
               "fallback": "mac:Kiyara (Premium)", "pitch": 0.97, "rate": 0.95}),
    ("arjun", {"name": "Arjun", "group": "Real human · Hinglish", "gender": "male", "voice": "Algieba",
               "desc": "Smooth, deep RJ voice",
               "notes": "A smooth, deep-voiced Indian radio jockey: charming, upbeat and easy-going, Hinglish with a "
                        "polished Indian accent, natural rhythm, never robotic.",
               "fallback": "mac:Aman", "pitch": 0.97, "rate": 1.0}),
    ("hikari", {"name": "Hikari", "group": "Anime · English", "gender": "female", "voice": "Leda",
                "desc": "Genki heroine, bubbly and excited",
                "notes": "A bubbly, high-energy anime heroine: bright, youthful, excited and cheerful, quick and "
                         "bouncy delivery, light giggles, every line full of enthusiasm.",
                "fallback": "mac:Kiyara (Premium)", "pitch": 1.3, "rate": 1.08}),
    ("ren", {"name": "Ren", "group": "Anime · English", "gender": "male", "voice": "Charon",
             "desc": "Cool, calm swordsman",
             "notes": "A cool, quiet anime swordsman: low, calm and confident, few emotions, short deliberate "
                      "pauses, a hint of mystery.",
             "fallback": "mac:Rishi", "pitch": 0.9, "rate": 0.95}),
    ("yuki", {"name": "Yuki", "group": "Anime · English", "gender": "female", "voice": "Enceladus",
              "desc": "Shy, soft-spoken kuudere",
              "notes": "A shy, soft-spoken anime girl: gentle, breathy and quiet, slightly hesitant, sweet but "
                       "reserved.",
              "fallback": "mac:Kiyara (Premium)", "pitch": 1.2, "rate": 0.92}),
    ("akane", {"name": "Akane", "group": "Anime · English", "gender": "female", "voice": "Kore",
               "desc": "Tsundere, pouty but caring",
               "notes": "A tsundere anime girl: sharp, pouty and a little flustered, acting annoyed while clearly "
                        "caring, quick huffy delivery.",
               "fallback": "mac:Kiyara (Premium)", "pitch": 1.22, "rate": 1.05}),
    ("raiden", {"name": "Raiden", "group": "Anime · English", "gender": "male", "voice": "Fenrir",
                "desc": "Fired-up shonen hero",
                "notes": "A fired-up shonen anime hero: loud, determined and passionate, full of fighting spirit, "
                         "punchy and energetic.",
                "fallback": "mac:Aman", "pitch": 1.08, "rate": 1.12}),
    ("mephisto", {"name": "Mephisto", "group": "Anime · English", "gender": "male", "voice": "Algenib",
                  "desc": "Theatrical villain",
                  "notes": "A theatrical anime villain: deep, gravelly and menacing, slow and amused, savouring every "
                           "word with sinister confidence.",
                  "fallback": "mac:Rishi", "pitch": 0.78, "rate": 0.88}),
    ("sensei", {"name": "Sensei", "group": "Anime · English", "gender": "male", "voice": "Iapetus",
                "desc": "Wise old mentor",
                "notes": "A wise old anime mentor: warm, calm and patient, gently amused, speaking with quiet authority.",
                "fallback": "mac:Rishi", "pitch": 0.85, "rate": 0.9}),
    ("luna", {"name": "Luna", "group": "Anime · English", "gender": "female", "voice": "Zephyr",
              "desc": "Dreamy magical girl",
              "notes": "A dreamy magical-girl anime character: sweet, sparkly and hopeful, light and musical, "
                       "graceful delivery.",
              "fallback": "mac:Kiyara (Premium)", "pitch": 1.28, "rate": 1.0}),
    ("pip", {"name": "Pip", "group": "Anime · English", "gender": "", "voice": "Puck",
             "desc": "Tiny cute mascot",
             "notes": "A tiny, cute anime mascot creature: squeaky, playful and mischievous, very high energy, "
                      "bouncy little voice.",
             "fallback": "mac:Kiyara (Premium)", "pitch": 1.55, "rate": 1.12}),
])

_cache = OrderedDict()            # (preset, text, rate) -> pcm bytes, so repeated lines cost nothing
_lock = threading.Lock()
# One model for the whole day, so the voice always sounds the same: different models sound different
# even with the same voice name. Move to the next model only when this one's daily allowance is used up.
_dead = {}                        # model -> time it can be used again (daily limit used up, or not usable)
_cur = {"model": None, "day": None, "noseed": set()}


def _pacific_now():
    from datetime import datetime
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("America/Los_Angeles"))
    except Exception:
        return datetime.utcnow()


def _next_reset():
    """Google's free daily quota resets at midnight Pacific time."""
    from datetime import timedelta
    now = _pacific_now()
    nxt = (now + timedelta(days=1)).replace(hour=0, minute=2, second=0, microsecond=0)
    return time.time() + (nxt - now).total_seconds()


def _model():
    now, day = time.time(), _pacific_now().date()
    if _cur["day"] != day:                       # new quota day: back to the best model
        _cur.update(day=day, model=None)
    m = _cur["model"]
    if m and _dead.get(m, 0) <= now:
        return m
    for m in MODELS:
        if _dead.get(m, 0) <= now:
            _cur["model"] = m
            return m
    _cur["model"] = None
    return None


FREE_PER_DAY = int(os.environ.get("ALTRON_TTS_FREE_PER_DAY", "10"))   # Google's free tier: requests per model per day


def _count_gemini(m):
    day = str(_pacific_now().date())
    with _lock:
        u = config.load_json("studio_usage.json", {})
        if u.get("day") != day:
            u = {"day": day, "used": {}}
        u["used"][m] = u["used"].get(m, 0) + 1
        config.save_json("studio_usage.json", u)


def usage():
    """Estimated free studio replies left today (all models together)."""
    day, now = str(_pacific_now().date()), time.time()
    u = config.load_json("studio_usage.json", {})
    used = u.get("used", {}) if u.get("day") == day else {}
    left = sum(0 if _dead.get(m, 0) > now else max(0, FREE_PER_DAY - used.get(m, 0)) for m in MODELS)
    return {"left": left, "total": FREE_PER_DAY * len(MODELS), "used": sum(used.values()),
            "reset_in": int(_next_reset() - now), "ready": available()}


def available():
    return bool(gemini_brain.key()) and bool(_model())


def status():
    now = time.time()
    return {"ready": available(), "model": _cur["model"],
            "resting": {m: int(t - now) for m, t in _dead.items() if t > now}}


# Offline stand-ins for the anime voices when Kokoro is installed: natural English voices, lightly pitched.
KOKORO_STANDIN = {"hikari": ("af_bella", 1.12, 1.05), "ren": ("am_onyx", 0.97, 0.95), "yuki": ("af_nicole", 1.1, 0.92),
                  "akane": ("af_sarah", 1.12, 1.05), "raiden": ("am_fenrir", 1.04, 1.1), "mephisto": ("bm_george", 0.85, 0.88),
                  "sensei": ("bm_fable", 0.92, 0.9), "luna": ("af_aoede", 1.12, 1.0), "pip": ("af_heart", 1.45, 1.1)}


def presets():
    ko = kokoro.installed()
    out = []
    for k, p in PRESETS.items():
        fb, pitch, rate = p["fallback"], p["pitch"], p["rate"]
        if ko and k in KOKORO_STANDIN:
            v, pitch, rate = KOKORO_STANDIN[k]
            fb = "kokoro:" + v
        out.append({"id": "gem:" + k, "name": p["name"], "group": p["group"], "desc": p["desc"], "gender": p["gender"],
                    "provider": "gemini", "fallback": fb, "pitch": pitch, "rate": rate})
    out += sarvam.presets() + azure.presets()
    if not osys.IS_MAC:     # the Mac's own voices don't exist here: stand in with Kokoro (or Piper)
        for p in out:
            if str(p.get("fallback", "")).startswith("mac:"):
                male = p.get("gender") == "male" or re.match(r"mac:(Aman|Rishi)", p["fallback"])
                p["fallback"] = "kokoro:" + ("am_michael" if male else "af_heart") if kokoro.installed() else \
                    ("hi_IN-pratham-medium" if male else "hi_IN-priyamvada-medium")
    return out


def _prompt(p, text, rate):
    pace = "" if 0.92 <= rate <= 1.08 else (" Speak a little faster." if rate > 1 else " Speak a little slower.")
    return "### DIRECTOR'S NOTES\nStyle: %s%s\n\n### TRANSCRIPT\n%s" % (p["notes"], pace, text)


class StudioError(Exception):
    def __init__(self, msg, status=502):
        super().__init__(msg)
        self.status = status


def cached(vid, text, rate):
    with _lock:
        return _cache.get((vid, text, round(rate, 2)))


def _keep(vid, text, rate, gen):
    """Pass audio through and remember it, so a repeated line costs nothing."""
    got = []
    for b in gen:
        got.append(b)
        yield b
    with _lock:
        _cache[(vid, text[:900], round(min(1.6, max(0.6, float(rate or 1))), 2))] = b"".join(got)
        while len(_cache) > 80:
            _cache.popitem(last=False)


def stream(vid, text, rate=1.0):
    """Open the stream (raises StudioError before any audio if the service says no), then return a generator of PCM."""
    if vid.startswith("sv:"):
        try:
            return _keep(vid, text, rate, sarvam.stream(vid, text, rate))
        except sarvam.SarvamError as e:
            raise StudioError(str(e), e.status)
    if vid.startswith("az:"):
        try:
            return azure.stream(vid, text, rate)
        except azure.AzureError as e:
            raise StudioError(str(e), e.status)
    p = PRESETS.get(vid.replace("gem:", "", 1))
    if not p:
        raise StudioError("Unknown voice", 400)
    if not gemini_brain.key():
        raise StudioError("No Gemini key", 503)
    text, rate = text.strip()[:900], min(1.6, max(0.6, float(rate or 1)))
    client = httpx.Client(timeout=httpx.Timeout(10, read=12))
    r, retried = None, False
    while r is None:
        m = _model()
        if not m:
            client.close()
            raise StudioError("Studio voices have used today's free limit", 429)
        gc = {"responseModalities": ["AUDIO"],
              "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": p["voice"]}}}}
        if m not in _cur["noseed"]:
            gc.update(seed=7, temperature=0.4)    # steadier: the same voice character every reply
        body = {"contents": [{"parts": [{"text": _prompt(p, text, rate)}]}], "generationConfig": gc}
        try:
            resp = client.send(client.build_request("POST", API % m, headers={"x-goog-api-key": gemini_brain.key()},
                                                    json=body), stream=True)
        except httpx.HTTPError as e:            # a stall: don't switch models (that changes the voice)
            client.close()
            raise StudioError("Studio voice timed out (%s)" % type(e).__name__, 504)
        if resp.status_code == 200:
            r = resp
            _count_gemini(m)
            break
        err = resp.read()[:1500].decode("utf8", "replace")
        resp.close()
        if resp.status_code == 400 and ("seed" in err or "temperature" in err) and m not in _cur["noseed"]:
            _cur["noseed"].add(m)
            continue
        if resp.status_code == 429:
            if "PerDay" in err:
                _dead[m] = _next_reset()        # this model is done for today: move on to the next one
                continue
            wait = re.search(r'"retryDelay":\s*"(\d+)', err)
            if not retried and wait and int(wait.group(1)) <= 6:
                retried = True
                time.sleep(int(wait.group(1)) + 0.3)
                continue
            client.close()
            raise StudioError("Studio voice is busy (per-minute limit)", 429)
        if resp.status_code in (400, 403, 404):
            _dead[m] = time.time() + 6 * 3600
            continue
        client.close()
        raise StudioError("Studio voice error %s" % resp.status_code, 503)

    def gen():
        got = []
        try:
            for line in r.iter_lines():
                if not line.startswith("data:"):
                    continue
                try:
                    d = json.loads(line[5:])
                except ValueError:
                    continue
                for part in (d.get("candidates") or [{}])[0].get("content", {}).get("parts", []):
                    data = part.get("inlineData", {}).get("data")
                    if data:
                        b = base64.b64decode(data)
                        got.append(b)
                        yield b
            with _lock:
                _cache[(vid, text, round(rate, 2))] = b"".join(got)
                while len(_cache) > 80:
                    _cache.popitem(last=False)
        finally:
            r.close()
            client.close()
    return gen()
