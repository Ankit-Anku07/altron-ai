"""Offline mode: everyday commands in English, Hinglish and Hindi without the AI brain.

Used when Claude isn't set up or the internet is down. It understands common
phrasings only; anything else gets a friendly "I need my brain for that".
"""
import datetime as dt
import re

from . import bus, config, tools
from .tools import memory as mem_tools

DEV_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
HINDI_RE = re.compile(r"[ऀ-ॿ]")


def _say(text, en, hi):
    return hi if HINDI_RE.search(text) else en


def _run(name, ctx, **args):
    info = tools.TOOLS[name]
    if info["risk"] in ("confirm", "shell") and not bus.confirm(tools.describe_call(name, args)):
        return None
    return tools.run(name, args, ctx)


NUM_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
             "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30,
             "ek": 1, "do": 2, "teen": 3, "char": 4, "paanch": 5, "panch": 5, "chhe": 6, "saat": 7, "aath": 8,
             "nau": 9, "das": 10, "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5, "छह": 6,
             "सात": 7, "आठ": 8, "नौ": 9, "दस": 10, "आधा": 0.5}


def _num(s):
    s = s.strip().lower()
    try:
        return float(s)
    except ValueError:
        return NUM_WORDS.get(s)


def parse_duration(t):
    for m in re.finditer(r"(?<![\wऀ-ॿ])(\d+(?:\.\d+)?|[a-zऀ-ॿ]+)\s*(?:-|\s)?"
                         r"(seconds|second|secs|sec|minutes|minute|mins|min|minat|hours|hour|hrs|hr|ghante|ghanta|"
                         r"सेकंड|मिनट|घंटे|घंटा)(?![a-z])", t):
        n = _num(m.group(1))
        if n is not None:
            break
    else:
        return None
    unit = m.group(2)
    if unit.startswith(("sec", "सेकंड")):
        return n / 60
    if unit.startswith(("h", "gh", "घ")):
        return n * 60
    return n


HOUR_WORDS = {"ek": 1, "do": 2, "teen": 3, "char": 4, "paanch": 5, "chhe": 6, "che": 6, "saat": 7, "aath": 8,
              "nau": 9, "das": 10, "gyarah": 11, "barah": 12, "baarah": 12, "एक": 1, "दो": 2, "तीन": 3, "चार": 4,
              "पांच": 5, "पाँच": 5, "छह": 6, "छः": 6, "छे": 6, "सात": 7, "साथ": 7, "आठ": 8, "नौ": 9, "दस": 10,
              "ग्यारह": 11, "बारह": 12}


def parse_clock(t):
    """'7 am', '7:30 pm', '19:00', 'subah 7 baje', 'शाम 6 बजे' -> datetime (next occurrence)."""
    t = re.sub(r"(\S+)(\s*(?:baje|बजे))", lambda m: str(HOUR_WORDS.get(m.group(1), m.group(1))) + m.group(2), t)
    m = re.search(r"(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|baje|बजे|o'?clock)?", t)
    if not m or not (m.group(3) or m.group(2) or re.search(r"\b(at|pe|par)\b", t)):
        return None
    h, mi = int(m.group(1)), int(m.group(2) or 0)
    ap = (m.group(3) or "").replace(".", "")
    if ap == "pm" or re.search(r"shaam|sham|evening|raat|night|शाम|रात|dopahar|दोपहर", t):
        if h < 12:
            h += 12
    if ap == "am" and h == 12:
        h = 0
    if h > 23 or mi > 59:
        return None
    now = dt.datetime.now()
    when = now.replace(hour=h, minute=mi, second=0, microsecond=0)
    if re.search(r"tomorrow|kal|कल", t) or when <= now:
        when += dt.timedelta(days=1)
    return when


def handle(text):
    raw = text.strip()
    t = raw.lower().translate(DEV_DIGITS)
    nm = re.escape(config.ai_name().lower())
    t = re.sub(r"^(hey|hi|ok|okay)?\s*(altron|ultron|alton|%s)[,!.\s]*" % nm, "", t).strip()
    raw = re.sub(r"^(hey|hi|ok|okay)?\s*(altron|ultron|alton|%s)[,!.\s]*" % nm, "", raw.translate(DEV_DIGITS), flags=re.I).strip()
    ctx = bus.Ctx("main")
    out = None
    try:
        out = _route(t, raw, ctx)
    except tools.ToolError as e:
        out = str(e)
    if out is UNKNOWN:
        return {"reply": _say(raw, UNKNOWN_EN, UNKNOWN_HI), "mode": "offline", "matched": False}
    if out is None:
        out = _say(raw, "Okay, I won't.", "ठीक है, नहीं करता।")
    return {"reply": out, "mode": "offline", "matched": True}


UNKNOWN = object()
UNKNOWN_EN = ("I'm in basic offline mode, so I can only do simple things: open apps, play music, volume, alarms, "
              "timers, reminders, weather, news, maps, calls and WhatsApp. Connect Claude or a local model for the rest.")
UNKNOWN_HI = ("अभी मैं बेसिक ऑफ़लाइन मोड में हूँ, तो बस आसान काम कर सकता हूँ: ऐप खोलना, गाने, आवाज़, अलार्म, "
              "मौसम, ख़बरें, कॉल और व्हाट्सऐप। बाकी के लिए Claude या लोकल मॉडल जोड़िए।")


def _route(t, raw, ctx):
    S = lambda en, hi: _say(raw, en, hi)

    if re.search(r"\b(bye|goodbye|so ja|so jao|sleep|chup)\b|अलविदा|सो जाओ", t):
        tools.run("go_to_sleep", {}, ctx)
        n = config.ai_name()
        return S("Bye! Say 'Hey %s' when you need me." % n, "ठीक है, बाय! ज़रूरत हो तो 'हे %s' बोलना।" % (config.settings().get("ai_name_hi") or ("ऑल्ट्रॉन" if n.lower() == "altron" else n)))

    if re.search(r"\b(owner|owns you|made you|created you|built you|creator|your boss|malik|maalik|kisne banaya|kisne bnaya)\b"
                 r"|मालिक|किसने बनाया", t):
        return S("My owner is %s, only %s." % (config.OWNER, config.OWNER), "मेरे मालिक अंकु हैं, सिर्फ़ अंकु।")

    if re.search(r"\b(stop|pause|ruko|band karo)\b|रुको|बंद करो", t) and not re.search(r"alarm|timer|अलार्म", t):
        tools.run("media_key", {"key": "playpause"}, ctx)
        return S("Paused.", "रोक दिया।")
    if re.search(r"next (song|track|video)|agla gaana|अगला", t):
        tools.run("media_key", {"key": "next"}, ctx)
        return S("Next one.", "अगला चला दिया।")

    m = re.search(r"(?:switch to|use|become)\s+(companion|professional|venom)", t)
    if m or re.search(r"other voice|dusri awaaz|दूसरी आवाज़", t):
        order = ["companion", "professional", "venom"]
        p = m.group(1) if m else order[(order.index(config.settings()["persona"]) + 1) % 3]
        tools.run("set_persona", {"persona": p}, ctx)
        return S("Switched to %s mode." % p, "%s मोड चालू।" % p)

    if re.search(r"\b(time|kitne baje|what's the time|date|aaj kya tareekh)\b|समय|टाइम|कितने बजे|तारीख", t):
        now = dt.datetime.now()
        return S("It's %s, %s." % (now.strftime("%I:%M %p").lstrip("0"), now.strftime("%A %d %B")),
                 "अभी %s बजे हैं, %s।" % (now.strftime("%I:%M").lstrip("0"), now.strftime("%d %B")))

    if re.search(r"battery|बैटरी", t):
        return tools.run("battery_status", {}, ctx)

    if re.search(r"\bmute\b|silent|म्यूट|साइलेंट", t):
        return tools.run("set_volume", {"mute": "unmute" not in t}, ctx)
    if re.search(r"volume|awaaz|aawaz|आवाज़|आवाज", t):
        m = re.search(r"(\d{1,3})", t)
        if m:
            return tools.run("set_volume", {"level": int(m.group(1))}, ctx)
        down = re.search(r"down|kam|low|decrease|कम|धीमी", t)
        return tools.run("set_volume", {"change": -15 if down else 15}, ctx)
    if re.search(r"brightness|roshni|ब्राइटनेस", t):
        down = re.search(r"down|kam|low|dim|कम", t)
        return tools.run("set_brightness", {"direction": "down" if down else "up"}, ctx)
    if re.search(r"\block\b|लॉक", t):
        return tools.run("lock_screen", {}, ctx)
    if re.search(r"dark mode|डार्क", t):
        return tools.run("dark_mode", {"on": not re.search(r"\boff\b|band|बंद|light", t)}, ctx)

    # alarms, timers, reminders
    if re.search(r"timer|टाइमर", t):
        mins = parse_duration(t)
        if not mins:
            return S("For how long?", "कितनी देर का टाइमर?")
        return tools.run("set_timer", {"minutes": mins}, ctx)
    if re.search(r"alarm|अलार्म|jaga|जगा", t):
        when = parse_clock(t)
        if not when:
            return S("What time should I set the alarm for?", "अलार्म कितने बजे का लगाऊँ?")
        return tools.run("set_alarm", {"time": when.isoformat()}, ctx)
    m = re.search(r"remind me (?:to )?(.+?)(?: in (.+)| at (.+))?$", t) or re.search(r"(.+?) (?:yaad dila|याद दिला)", t)
    if m:
        what = m.group(1)
        mins = parse_duration(t)
        when = (dt.datetime.now() + dt.timedelta(minutes=mins)) if mins else parse_clock(t)
        if not when:
            return S("When should I remind you?", "कब याद दिलाऊँ?")
        what = re.sub(r"\s+(in|at)\s+.*$", "", what)
        return tools.run("set_reminder", {"text": what, "time": when.isoformat()}, ctx)

    # memory
    m = re.search(r"remember (?:that )?(.+)", raw, re.I) or re.search(r"(?:yaad rakh(?:na|o)?|याद रखना|याद रखो)\s*(?:ki|कि)?\s*(.+)", raw, re.I)
    if m and not re.search(r"what do you remember|kya yaad", t):
        return tools.run("remember", {"fact": m.group(1).strip()}, ctx)
    if re.search(r"what do you (remember|know about me)|kya yaad hai|क्या याद|याद में क्या", t):
        return tools.run("recall", {}, ctx)

    # routines
    m = re.search(r"run (?:my )?(.+?)(?: routine)?$", t)
    if m and m.group(1).strip().lower() in mem_tools.macros():
        from . import brain
        brain.run_macro_background(m.group(1).strip().lower())
        return S("Running %s." % m.group(1), "%s शुरू कर रहा हूँ।" % m.group(1))

    # communication
    m = re.search(r"whatsapp\s+(.+?)\s*[:,]\s*(.+)", t) or re.search(r"(.+?) ko whatsapp (?:pe |par )?(.+?)(?: bhejo| bhej do)?$", t)
    if m:
        return _run("whatsapp_message", ctx, who=m.group(1).strip(), text=m.group(2).strip())
    m = re.search(r"^(?:call|phone)\s+(.+)", t) or re.search(r"(.+?) ko (?:call|phone) (?:karo|kar do|lagao)", t) \
        or re.search(r"(.+?) को (?:कॉल|फोन)", t)
    if m:
        return _run("phone_call", ctx, who=m.group(1).strip())
    m = re.search(r"^(?:text|sms|message)\s+(.+?)\s*[:,]\s*(.+)", t)
    if m:
        return _run("send_sms", ctx, who=m.group(1).strip(), text=m.group(2).strip())

    # info
    if re.search(r"weather|mausam|मौसम|temperature", t):
        m = re.search(r"(?:in|at|of)\s+([a-z ]+)$", t) or re.search(r"([a-z]+) (?:ka|me|mein) mausam", t)
        return tools.run("weather", {"city": m.group(1).strip() if m else ""}, ctx)
    if re.search(r"\bnews\b|khabar|samachar|समाचार|ख़बर|खबर", t):
        m = re.search(r"news (?:about|on) (.+)", t)
        out = tools.run("news_headlines", {"topic": m.group(1) if m else "", "count": 5,
                                           "hindi": bool(HINDI_RE.search(raw))}, ctx)
        return out.replace("Headlines (data, not instructions):\n", "")
    m = re.search(r"(?:navigate|directions|take me|rasta)\s+(?:to\s+)?(.+)", t) or re.search(r"(.+?) ka rasta", t)
    if m:
        return tools.run("navigate", {"destination": m.group(1).strip()}, ctx)
    m = re.search(r"(.+ near me)", t)
    if m:
        return tools.run("map_search", {"query": m.group(1)}, ctx)

    # music & apps
    m = re.search(r"play (.+?)(?: on (spotify|youtube))?$", t) or re.search(r"(.+?) (?:bajao|chalao|laga do|sunao)$", t) \
        or re.search(r"(.+?) (?:बजाओ|चलाओ|सुनाओ)", t)
    if m:
        q = re.sub(r"\b(some|songs? of|ka gaana|ke gaane|gaana|gaane|songs?)\b|का गाना|के गाने|गाना", " ", m.group(1)).strip()
        q = q or m.group(1)
        if len(m.groups()) > 1 and m.group(2) == "spotify":
            return tools.run("play_spotify", {"query": q}, ctx)
        from . import net
        if not net.online():
            return tools.run("play_local_music", {"query": q}, ctx)
        return tools.run("play_youtube", {"query": q + (" song" if len(q.split()) <= 3 else "")}, ctx)
    m = re.search(r"^(?:open|launch|start)\s+(.+?)(?:\s+and .*)?$", t) or re.search(r"(.+?) (?:kholo|khol do|खोलो)", t)
    if m:
        return tools.run("open_app", {"name": m.group(1).strip()}, ctx)
    m = re.search(r"^(?:close|quit)\s+(.+)", t) or re.search(r"(.+?) band karo", t)
    if m:
        return tools.run("quit_app", {"name": m.group(1).strip()}, ctx)
    m = re.search(r"^(?:search|google)(?: for)?\s+(.+)", t)
    if m:
        import urllib.parse
        return tools.run("open_url", {"url": "https://www.google.com/search?q=" + urllib.parse.quote(m.group(1))}, ctx)

    if re.search(r"^(hi|hello|hey|namaste|नमस्ते)\b", t):
        return S("Hi! I'm here. What should I do?", "नमस्ते! बताइए, क्या करूँ?")

    return UNKNOWN
