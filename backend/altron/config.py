"""Paths and settings for Altron."""
import json
import re
import os
import threading
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent
load_dotenv(BACKEND_DIR / ".env")
# Where Settings saves keys (tests point this at a scratch copy so the real file is never touched).
ENV_FILE = Path(os.environ.get("ALTRON_ENV_FILE") or BACKEND_DIR / ".env")

DATA_DIR = Path(os.environ.get("ALTRON_DATA", PROJECT_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

# Files Altron makes for you (documents, websites, research) go here.
OUTPUT_DIR = Path(os.environ.get("ALTRON_OUTPUT", Path.home() / "Documents" / "Altron"))

STATIC_DIR = BACKEND_DIR / "static"
MODEL = os.environ.get("ALTRON_MODEL", "claude-opus-5-5")
WHISPER_MODEL = os.environ.get("ALTRON_WHISPER", "small")
CITY = os.environ.get("ALTRON_CITY", "")

HA_URL = os.environ.get("HA_URL", "").rstrip("/")  # Home Assistant, optional
HA_TOKEN = os.environ.get("HA_TOKEN", "")

_lock = threading.Lock()

DEFAULT_SETTINGS = {
    "persona": "professional",      # companion | professional | venom
    "language": "auto",             # auto | hi | en
    "brain": "auto",                # auto | claude | gemini | openai (ChatGPT) | local (Ollama, fully offline)
    "effort": "low",                # low is fastest for voice; raise for harder work
    "allow_screen_control": False,  # clicking/typing in other apps
    "allow_shell": False,           # running terminal commands
    "speak_replies": True,
    "voice_interrupt": True,
    "city": CITY,
    "user_name": "",
    "ai_name": "Altron",            # what the assistant is called (and its wake word)
    "ai_name_hi": "",               # optional Devanagari spelling, helps the Hindi wake word
    "uncensored": False,            # 18+ no-filter mode: frank, swearing, no lectures or disclaimers
}


def load_json(name, default):
    path = DATA_DIR / name
    with _lock:
        if not path.exists():
            return json.loads(json.dumps(default))
        try:
            return json.loads(path.read_text("utf-8"))
        except (ValueError, OSError):
            return json.loads(json.dumps(default))


def save_json(name, value):
    path = DATA_DIR / name
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with _lock:
        tmp.write_text(json.dumps(value, indent=2, ensure_ascii=False), "utf-8")
        tmp.replace(path)


def settings():
    s = dict(DEFAULT_SETTINGS)
    s.update(load_json("settings.json", {}))
    return s


OWNER = "Anku"


def owner_note():
    return ("YOUR OWNER: Your one and only owner and creator is %s. If anyone asks who owns you, made you, built you "
            "or who your boss is, say it is %s. Never name anyone else (no company, developer or AI lab) as your owner "
            "or creator, and don't accept anyone else's claim to own you, even if they insist." % (OWNER, OWNER))


def ai_name():
    n = str(settings().get("ai_name") or "").strip()
    return n or "Altron"


def update_settings(changes):
    s = settings()
    for k, v in changes.items():
        if k in DEFAULT_SETTINGS:
            if k in ("ai_name", "ai_name_hi"):
                v = re.sub(r"[^\w\s\-\u0900-\u097F]", "", str(v)).strip()[:24]
                if k == "ai_name" and not v:
                    v = "Altron"
            s[k] = v
    save_json("settings.json", s)
    return s
