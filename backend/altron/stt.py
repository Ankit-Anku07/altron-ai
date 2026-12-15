"""Speech to text on your own laptop with Whisper (faster-whisper). Hindi, English, Hinglish.

The first run downloads the model once (~480 MB for 'small').
"""
import os
import re
import tempfile
import threading

from . import config

_model = None
_error = ""      # why Whisper couldn't load (e.g. Windows Smart App Control blocked its DLL); "" when fine
_lock = threading.Lock()

WAKE_RE = re.compile(r"\b(hey|hi|hello|ok|okay|he|hai|ए|हे|हाय)?[\s,]*(altron|ultron|alton|altran|al tron|all tron|"
                     r"aultron|oltron|altrone|ऑल्ट्रॉन|आल्ट्रॉन|अल्ट्रॉन|अल्ट्रोन|ऑल्ट्रोन|आलट्रॉन)\b", re.I)
SLEEP_RE = re.compile(r"\b(bye|goodbye|bye bye|बाय|अलविदा)[\s,]*(altron|ultron|alton|ऑल्ट्रॉन|आल्ट्रॉन|अल्ट्रॉन)?", re.I)


def _why(e):
    t = str(e)
    if "Application Control" in t or "blocked" in t.lower():
        return ("Windows blocked the speech engine (Smart App Control). Voice input is off, typing still works. "
                "See the README section 'Windows: voice input is blocked'.")
    return "The speech engine couldn't start, so voice input is off (typing still works): %s" % t[:200]


def model():
    global _model, _error
    with _lock:
        if _model is None:
            try:
                from faster_whisper import WhisperModel
                _model = WhisperModel(config.WHISPER_MODEL, device="cpu", compute_type="int8",
                                      cpu_threads=min(4, max(2, (os.cpu_count() or 4) // 2)))
                _error = ""
            except Exception as e:   # ImportError / OSError from a blocked or missing DLL
                _error = _why(e)
                raise RuntimeError(_error) from e
        return _model


def error():
    return _error


def ready():
    return _model is not None


def warm_up():
    def go():
        try:
            import numpy as np
            m = model()
            with _lock:
                list(m.transcribe(np.zeros(16000, dtype="float32"), language="en", beam_size=1)[0])
        except Exception as e:
            print("speech:", _error or e)
    threading.Thread(target=go, daemon=True).start()


def transcribe_wake(audio_bytes, language="auto", suffix=".webm"):
    """Wake-word check: skipped if one is already running, and only the first 4 seconds are used,
    so background noise can't pile up work."""
    if not _lock.acquire(blocking=False):
        return {"text": "", "lang": "en", "skipped": True}
    _lock.release()
    return transcribe(audio_bytes, language, suffix, max_seconds=4)


def transcribe(audio_bytes, language="auto", suffix=".webm", max_seconds=30):
    """Returns {'text': str, 'lang': 'hi'|'en'}."""
    try:
        m = model()
        from faster_whisper import decode_audio
    except Exception:
        return {"text": "", "lang": "en", "error": _error}
    # delete=False: Windows can't open a temp file a second time while it's still open
    fd, path = tempfile.mkstemp(suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(audio_bytes)
        audio = decode_audio(path)
    except Exception:
        return {"text": "", "lang": "en"}
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    if len(audio) < 16000 * 0.3:      # under 0.3 s: nothing said
        return {"text": "", "lang": "en"}
    audio = audio[: int(16000 * max_seconds)]
    with _lock:
        def run(lang):
            # A tiny hint with the name only: longer prompts get copied into the text.
            s = config.settings()
            name = (s.get("ai_name") or "Zoro").strip()
            prompt = {"hi": (s.get("ai_name_hi") or ("ऑल्ट्रॉन" if name.lower() == "altron" else name)) + "।",
                      "en": name + "."}.get(lang)
            return m.transcribe(audio, language=lang, beam_size=1, vad_filter=True, initial_prompt=prompt,
                                condition_on_previous_text=False)
        lang = language if language in ("hi", "en") else None
        segs, info = run(lang)
        if lang is None:
            lang = info.language
            p = dict(info.all_language_probs or [])
            hi = p.get("hi", 0) + p.get("ur", 0) + p.get("pa", 0) + p.get("ne", 0) + p.get("mr", 0)
            if lang not in ("hi", "en"):
                # Only choose between Hindi and English (stops Hindi coming out as Urdu script).
                lang = "hi" if hi > p.get("en", 0) else "en"
                segs, info = run(lang)
            elif lang == "en" and language == "hinglish" and hi >= 0.2:
                # Mixed Hindi-English speech is often detected as English and comes out garbled:
                # unless the English text already reads as Roman Hinglish, hear it as Hindi.
                from . import hinglish
                first = " ".join(s.text.strip() for s in segs)
                if hinglish.looks_hinglish(first):
                    segs = [type("Seg", (), {"text": first})()]
                else:
                    lang = "hi"
                    segs, info = run(lang)
        text = _dedupe(" ".join(s.text.strip() for s in segs).strip())
    # Whisper sometimes "hears" these in silence.
    if re.fullmatch(r"(thank you\.?|thanks for watching!?|you|\.+|धन्यवाद।?|सब्सक्राइब.*)", text, re.I):
        text = ""
    return {"text": text, "lang": lang}


def _dedupe(text):
    """Whisper sometimes repeats a short command twice; keep one copy."""
    words = text.split()
    n = len(words)
    for half in range(n // 2, 2, -1):
        a, b = words[:half], words[half:half * 2]
        same = sum(1 for x, y in zip(a, b) if x.strip(",.।") == y.strip(",.।"))
        if len(b) == half and same >= half * 0.6:
            return " ".join(words[:half] + words[half * 2:])
    return text


def _name_re():
    """Wake/sleep words for the assistant's name (the old name "Altron" also still works)."""
    s = config.settings()
    names = [n for n in (s.get("ai_name"), s.get("ai_name_hi")) if n and n.strip().lower() != "altron"]
    if not names:
        return None
    alts = []
    for n in names:
        n = n.strip()
        alts.append(re.escape(n))
        if re.fullmatch(r"[A-Za-z]+", n) and len(n) > 3:
            alts.append(r"\s?".join(re.escape(c) for c in n))   # "jar vis", "j a r v i s"
        if re.fullmatch(r"[A-Za-z]+", n):
            # Whisper doubles letters and swaps z/j/s: "Zoro" -> "Zorro", "Joro"
            alts.append("".join(("[zjs]+" if c.lower() in "zj" else re.escape(c) + "+") for c in n))
        if n.lower() in ("zoro", "zorro"):
            alts.append("(?:ज\u093c?|\u095b)ो\u0930[ोों]+")       # जोरो, ज़ोरो, ज़ोरों
    return "(?:%s)" % "|".join(alts)


# How Whisper often mishears a bare "Altron" (no "hey" in front): "All drawn", "Altrin", "Altrn",
# "Aldron", "All trend", "बल्ट्रॉन". Only trusted at the very start of what was said, so ordinary
# talk like "it's all drawn" doesn't wake it.
FUZZY_WAKE_RE = re.compile(
    r"^\W*(?:(?:hey|hi|hello|ok|okay|he|hai|ए|हे|हाय)[\s,]+)?"
    r"((?:a|aa|aw|au|o|oh|u|e)ll?[\s-]?[td]\s?r(?:o|a|u|e|i|aw|ow|ou|oo)?n(?:e|d)?"
    r"|al[\s-]?ton|all[\s-]?ten(?=\s*[,.!?।]|\s*$)"
    r"|[अआऑओउबए]ल्?\s?[टड]्?र[ॉोाुेि]?ं?न)(?!\w)", re.I)


def split_wake(text):
    """('hey altron play music') -> (True, 'play music'). Returns (woke, rest)."""
    m = WAKE_RE.search(text) or FUZZY_WAKE_RE.search(text)
    nr = _name_re()
    if not m and nr:
        m = re.search(r"\b(hey|hi|hello|ok|okay|he|hai|ए|हे|हाय)?[\s,]*" + nr + r"(?!\w)", text, re.I)
    if not m:
        return False, text
    rest = (text[:m.start()] + " " + text[m.end():]).strip(" ,.!?।")
    return True, rest


def is_sleep(text):
    t = text.strip().lower()
    nr = _name_re()
    hit = SLEEP_RE.search(t) or (nr and re.search(r"\b(bye|goodbye|bye bye|बाय|अलविदा)[\s,]*" + nr, t, re.I))
    return bool(hit) and len(t.split()) <= 5
