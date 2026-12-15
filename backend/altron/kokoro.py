"""Kokoro: natural, human-sounding voices that run fully offline on this Mac (free, no limits).

Model and voices live in data/voices/kokoro/ (kokoro-v1.0.onnx + voices-v1.0.bin, from
https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX). Text becomes phonemes with espeak-ng
(via the kokoro-onnx package's tokenizer), then one ONNX run per sentence-sized chunk.
"""
import importlib.util
import io
import re
import sys
import threading
import wave
from pathlib import Path

from . import config

DIR = config.DATA_DIR / "voices" / "kokoro"
MODEL = DIR / "kokoro-v1.0.onnx"
VOICES = DIR / "voices-v1.0.bin"
RATE_HZ = 24000
MAX_PHONEMES = 500

# id -> (name, espeak language, gender, description)
VOICE_INFO = {
    "af_heart": ("Heart", "en-us", "female", "warm and natural"),
    "af_bella": ("Bella", "en-us", "female", "bright and lively"),
    "af_nicole": ("Nicole", "en-us", "female", "soft and close"),
    "af_sarah": ("Sarah", "en-us", "female", "clear and friendly"),
    "af_aoede": ("Aoede", "en-us", "female", "light and airy"),
    "am_michael": ("Michael", "en-us", "male", "calm and natural"),
    "am_fenrir": ("Fenrir", "en-us", "male", "bold and energetic"),
    "am_puck": ("Puck", "en-us", "male", "playful"),
    "am_onyx": ("Onyx", "en-us", "male", "deep and smooth"),
    "bf_emma": ("Emma", "en-gb", "female", "British, elegant"),
    "bf_isabella": ("Isabella", "en-gb", "female", "British, warm"),
    "bm_george": ("George", "en-gb", "male", "British, rich"),
    "bm_fable": ("Fable", "en-gb", "male", "British, storyteller"),
    "hf_alpha": ("Alpha", "hi", "female", "Hindi"),
    "hf_beta": ("Beta", "hi", "female", "Hindi, gentle"),
    "hm_omega": ("Omega", "hi", "male", "Hindi"),
    "hm_psi": ("Psi", "hi", "male", "Hindi, deep"),
    # Original character voices: blends of the voices above, made on this computer.
    "x_zoro": ("Zoro", "hi", "male", "Hinglish swordsman: deep, calm, steady"),
    "x_pari": ("Pari", "hi", "female", "Hinglish anime girl: sweet, bright, cheerful"),
    "x_nyra": ("Nyra", "hi", "female", "Hinglish, calm and low: a night-time voice"),
}
# (voice mix, natural speed, pitch): pitch > 1 plays the voice higher without changing its speed
BLENDS = {"x_zoro": ([("hm_psi", 0.72), ("am_onyx", 0.28)], 0.9, 1.0),
          "x_pari": ([("hf_alpha", 0.65), ("hf_beta", 0.35)], 1.0, 1.08),
          "x_nyra": ([("hf_beta", 0.7), ("af_nicole", 0.3)], 0.95, 0.98)}

_lock = threading.Lock()
_st = {"sess": None, "voices": None, "tok": None, "error": ""}
DEVANAGARI = re.compile(r"[ऀ-ॿ]")


def _patch_py39():
    """kokoro-onnx uses `str | None` type hints, which Python 3.9 can't evaluate. Adding the standard
    `from __future__ import annotations` line makes them plain strings; behaviour is unchanged."""
    if sys.version_info >= (3, 10):
        return
    spec = importlib.util.find_spec("kokoro_onnx")
    if not spec or not spec.submodule_search_locations:
        return
    pkg = Path(list(spec.submodule_search_locations)[0])
    for name in ("config.py", "__init__.py", "tokenizer.py"):
        f = pkg / name
        try:
            src = f.read_text("utf-8")
            if "from __future__ import annotations" not in src:
                f.write_text("from __future__ import annotations\n" + src, "utf-8")
        except OSError:
            pass


def installed():
    return MODEL.exists() and VOICES.exists() and importlib.util.find_spec("kokoro_onnx") is not None


def _load():
    if _st["sess"] is not None:
        return
    _patch_py39()
    import numpy as np
    import onnxruntime as rt
    from kokoro_onnx.tokenizer import Tokenizer
    opts = rt.SessionOptions()
    opts.intra_op_num_threads = 4
    _st["sess"] = rt.InferenceSession(str(MODEL), opts, providers=["CPUExecutionProvider"])
    _st["voices"] = dict(np.load(str(VOICES)))
    for vid, (mix, *_) in BLENDS.items():
        if all(n in _st["voices"] for n, _w in mix):
            _st["voices"][vid] = sum(_st["voices"][n] * w for n, w in mix)
    _st["tok"] = Tokenizer()


def voices():
    if not installed():
        return []
    try:
        import numpy as np
        have = set(np.load(str(VOICES)).files)
        have |= {vid for vid, (mix, *_) in BLENDS.items() if all(n in have for n, _w in mix)}
    except Exception:
        return []
    out = []
    for vid, (name, lang, gender, desc) in VOICE_INFO.items():
        if vid in have:
            out.append({"id": "kokoro:" + vid, "name": name, "lang": "hi" if lang == "hi" else "en",
                        "quality": "Kokoro", "gender": gender, "desc": desc, "locale": lang})
    return out


def _chunks(text, lang):
    """Sentence-sized phoneme strings that fit the model (it takes up to ~510 phonemes at once)."""
    real = _st["tok"]
    out = []
    flags = re.compile(r"\([a-z]{2,3}(?:-[a-z]+)?\)")   # espeak's "(en)"/"(hi)" language-switch marks

    class _T:     # phonemize without the marks, so they aren't spoken as "en ... hi"
        @staticmethod
        def phonemize(t, l):
            return flags.sub("", real.phonemize(t, l))
    tok = _T
    for sent in re.findall(r"[^.!?।\n]+[.!?।]*", text) or [text]:
        sent = sent.strip()
        if not sent:
            continue
        ph = tok.phonemize(sent, lang)
        if len(ph) <= MAX_PHONEMES:
            out.append(ph)
            continue
        part = ""                                   # very long sentence: split on commas, then words
        for w in re.split(r"(?<=[,;:])\s+|\s+", sent):
            trial = (part + " " + w).strip()
            if part and len(tok.phonemize(trial, lang)) > MAX_PHONEMES:
                out.append(tok.phonemize(part, lang))
                part = w
            else:
                part = trial
        if part:
            out.append(tok.phonemize(part, lang))
    return [p for p in out if p.strip()]


def synth(text, vid, rate=1.0):
    """WAV bytes for text in Kokoro voice vid ('kokoro:af_heart'). rate > 1 is faster."""
    import numpy as np
    name = vid.split(":", 1)[1]
    if name not in VOICE_INFO:
        raise ValueError("Unknown voice")
    lang = VOICE_INFO[name][1]
    if lang == "hi" and not DEVANAGARI.search(text):
        from . import hinglish
        if hinglish.looks_hinglish(text):
            text = hinglish.to_speech(text)     # Hindi words in Devanagari, English words stay English
        else:
            lang = "en-us"                      # plain English: read it as English
    _mix, natural, pitch = BLENDS.get(name, (None, 1.0, 1.0))
    speed = min(2.0, max(0.5, float(rate or 1) * natural / pitch))   # played back pitch× faster below
    with _lock:
        _load()
        pack = _st["voices"][name]
        audio = []
        gap = np.zeros(int(RATE_HZ * 0.12), dtype=np.float32)
        for ph in _chunks(text[:1500], lang):
            ids = _st["tok"].tokenize(ph)[:MAX_PHONEMES]
            style = pack[min(len(ids), len(pack) - 1)].reshape(1, 256).astype(np.float32)
            out = _st["sess"].run(None, {"input_ids": np.array([[0, *ids, 0]], dtype=np.int64), "style": style,
                                         "speed": np.array([speed], dtype=np.float32)})[0]
            audio += [np.asarray(out, dtype=np.float32).reshape(-1), gap]
    pcm = (np.clip(np.concatenate(audio) if audio else gap, -1, 1) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(RATE_HZ * pitch))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def warm_up():
    try:
        synth("Hi.", "kokoro:af_heart")
    except Exception as e:
        _st["error"] = str(e)


BASE_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


def download():
    """One-time download of the Kokoro model (~325 MB) and voices (~9 MB):  python -m altron.kokoro"""
    import urllib.request
    DIR.mkdir(parents=True, exist_ok=True)
    for f in (MODEL, VOICES):
        if f.exists():
            print("Already have", f.name)
            continue
        print("Downloading", f.name, "...")
        tmp = f.with_suffix(f.suffix + ".part")
        urllib.request.urlretrieve(BASE_URL + f.name, tmp)
        tmp.replace(f)
    print("Kokoro voices are ready.")


if __name__ == "__main__":
    download()
