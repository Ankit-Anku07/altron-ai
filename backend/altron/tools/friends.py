"""Zoro-to-Zoro calls: friends who also run Zoro can call and text each other over the internet.

Each install has a permanent secret call key (ZR-XXXX-XXXX-XXXX). Share it with someone and they can send a
friend request or call you. The page does the networking: PeerJS's free public server only introduces the
two laptops, then the voice and messages go directly between them, encrypted (WebRTC). This file keeps
the address book on this laptop in data/friends.json (git-ignored): your key, friends, requests, messages
and the call log. The tools below let the person say "call Rahul" or "message Rahul ..." to Zoro.
"""
import datetime as dt
import os
import re
import secrets
import uuid

from .. import bus, config
from . import ToolError, S, tool

FILE = "friends.json"
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"        # no 0/O, 1/I/L: easy to read out and type
KEY_RE = re.compile(r"^ZR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$")
MAX_MESSAGES = 300                                  # per friend
MAX_CALLS = 40
# PeerJS server: blank = PeerJS's free cloud server. Your own: ALTRON_CALL_SERVER=https://host:443/path
SERVER = os.environ.get("ALTRON_CALL_SERVER", "").strip()


def _now():
    return dt.datetime.now().isoformat(timespec="seconds")


def new_key():
    raw = "".join(secrets.choice(ALPHABET) for _ in range(12))
    return "ZR-%s-%s-%s" % (raw[:4], raw[4:8], raw[8:])


def norm_key(k):
    """'zr 7k3m q9xp 2dwa' -> 'ZR-7K3M-Q9XP-2DWA', or None if it can't be a key."""
    s = re.sub(r"[^A-Z0-9]", "", str(k or "").upper())
    s = s[2:] if s.startswith("ZR") and len(s) == 14 else s
    return "ZR-%s-%s-%s" % (s[:4], s[4:8], s[8:]) if len(s) == 12 else None


def _clean_name(n, fallback=""):
    n = re.sub(r"[\x00-\x1f<>]", "", str(n or "")).strip()[:40]
    return n or fallback


def load():
    d = config.load_json(FILE, {})
    changed = False
    if not KEY_RE.match(d.get("key") or ""):
        d["key"] = new_key()
        changed = True
    for k, v in (("name", ""), ("allow_unknown", True), ("friends", []), ("incoming", []), ("outgoing", []),
                 ("messages", {}), ("calls", [])):
        if k not in d:
            d[k] = v
            changed = True
    if changed:
        config.save_json(FILE, d)
    return d


def save(d):
    config.save_json(FILE, d)
    bus.emit("friends_changed")


def my_name(d=None):
    d = d or load()
    return d.get("name") or config.settings().get("user_name") or "A Zoro user"


def public():
    """What the page needs (this stays on the laptop: the page runs on 127.0.0.1)."""
    d = load()
    return {"key": d["key"], "name": my_name(d), "name_set": bool(d.get("name")), "allow_unknown": d["allow_unknown"],
            "friends": d["friends"], "incoming": d["incoming"], "outgoing": d["outgoing"],
            "messages": d["messages"], "calls": d["calls"][-MAX_CALLS:], "server": SERVER}


def find_friend(who):
    """A friend by name (exact, then starts-with, then contains) or by key."""
    d = load()
    k = norm_key(who)
    if k:
        return next((f for f in d["friends"] if f["key"] == k), None)
    w = str(who or "").strip().lower()
    if not w:
        return None
    fs = d["friends"]
    for test in (lambda n: n == w, lambda n: n.startswith(w), lambda n: w in n):
        hit = [f for f in fs if test(f["name"].lower())]
        if len(hit) == 1:
            return hit[0]
        if len(hit) > 1:
            raise ToolError("More than one friend matches '%s': %s. Which one?" % (who, ", ".join(f["name"] for f in hit)))
    return None


def _friend_names():
    return ", ".join(f["name"] for f in load()["friends"]) or "none yet"


def prompt_note():
    fs = load()["friends"]
    return ("Zoro friends (internet calls/texts with zoro_call / zoro_message): " + ", ".join(f["name"] for f in fs)) if fs else ""


# ---- changes from the page --------------------------------------------------

def act(p):
    d = load()
    a = p.get("action")
    key = norm_key(p.get("key")) if p.get("key") else None
    if a not in ("set_name", "allow_unknown", "new_key") and not key:
        raise ValueError("That isn't a Zoro call key (it looks like ZR-XXXX-XXXX-XXXX).")
    if key and key == d["key"] and a in ("request_out", "request_in", "accept", "friend_added"):
        raise ValueError("That's your own key.")
    is_friend = key and any(f["key"] == key for f in d["friends"])
    name = _clean_name(p.get("name"))

    if a == "set_name":
        d["name"] = _clean_name(p.get("name"))
    elif a == "allow_unknown":
        d["allow_unknown"] = bool(p.get("on"))
    elif a == "new_key":                       # the old key stops working; friends keep you by your new key once you talk
        d["key"] = new_key()
    elif a == "request_out":                   # I asked them
        if is_friend:
            raise ValueError("Already your friend.")
        d["outgoing"] = [r for r in d["outgoing"] if r["key"] != key] + [{"key": key, "name": name, "at": _now()}]
    elif a == "request_in":                    # they asked me
        if not is_friend and not any(r["key"] == key for r in d["incoming"]):
            d["incoming"].append({"key": key, "name": name or "Someone", "at": _now()})
            bus.emit("friend_request", name=name or "Someone")
    elif a in ("accept", "friend_added"):      # I accepted / they accepted mine
        req = next((r for r in d["incoming"] + d["outgoing"] if r["key"] == key), None)
        if not is_friend:
            d["friends"].append({"key": key, "name": name or (req or {}).get("name") or "Friend", "since": _now()})
        d["incoming"] = [r for r in d["incoming"] if r["key"] != key]
        d["outgoing"] = [r for r in d["outgoing"] if r["key"] != key]
    elif a == "decline":
        d["incoming"] = [r for r in d["incoming"] if r["key"] != key]
    elif a == "cancel":
        d["outgoing"] = [r for r in d["outgoing"] if r["key"] != key]
    elif a == "remove":
        d["friends"] = [f for f in d["friends"] if f["key"] != key]
        d["messages"].pop(key, None)
    elif a == "rename":
        for f in d["friends"]:
            if f["key"] == key and name:
                f["name"] = name
    elif a == "message":                       # sent or received; the page sends it
        text = str(p.get("text") or "").strip()[:2000]
        if not text:
            raise ValueError("Empty message")
        mid = re.sub(r"[^\w-]", "", str(p.get("id") or uuid.uuid4().hex))[:40]
        box = d["messages"].setdefault(key, [])
        if not any(m["id"] == mid for m in box):
            box.append({"id": mid, "from": "me" if p.get("from") == "me" else "them", "text": text,
                        "at": _now(), "delivered": bool(p.get("delivered"))})
            d["messages"][key] = box[-MAX_MESSAGES:]
    elif a == "delivered":
        for m in d["messages"].get(key, []):
            if m["id"] == p.get("id"):
                m["delivered"] = True
    elif a == "call_log":
        d["calls"] = (d["calls"] + [{"key": key, "name": name, "dir": "in" if p.get("dir") == "in" else "out",
                                     "secs": int(p.get("secs") or 0), "missed": bool(p.get("missed")),
                                     "declined": bool(p.get("declined")), "at": _now()}])[-MAX_CALLS:]
    else:
        raise ValueError("Unknown action")
    save(d)
    return public()


# ---- tools ------------------------------------------------------------------

def _need_page():
    if not bus.has_ui():
        raise ToolError("Zoro calls need Zoro's page open in the browser.")


@tool("zoro_call", "Voice-call a friend who also uses Zoro (an internet call, Zoro to Zoro). Use it for 'call Rahul' "
      "when Rahul is in the Zoro friends list; for phone numbers use the phone call tool instead.",
      {"friend": S("The friend's name as saved, or their Zoro call key")}, ["friend"])
def zoro_call(ctx, friend):
    _need_page()
    f = find_friend(friend)
    if not f:
        raise ToolError("No Zoro friend called '%s'. Friends: %s." % (friend, _friend_names()))
    bus.emit("zoro_call", key=f["key"], name=f["name"])
    return "Calling %s on Zoro." % f["name"]


@tool("zoro_message", "Send a text message to a friend who also uses Zoro (delivered now if they're online, otherwise "
      "the next time both of you are online).",
      {"friend": S("The friend's name as saved"), "text": S("The message")}, ["friend", "text"])
def zoro_message(ctx, friend, text):
    _need_page()
    f = find_friend(friend)
    if not f:
        raise ToolError("No Zoro friend called '%s'. Friends: %s." % (friend, _friend_names()))
    bus.emit("zoro_message", key=f["key"], name=f["name"], text=str(text)[:2000])
    return "Message to %s sent." % f["name"]


@tool("zoro_friends", "List the person's Zoro friends, friend requests waiting for them, and recent missed calls.")
def zoro_friends(ctx):
    d = load()
    out = ["Friends: " + _friend_names()]
    if d["incoming"]:
        out.append("Friend requests waiting: " + ", ".join(r["name"] for r in d["incoming"]) + " (accept them in the Calls tab)")
    missed = [c for c in d["calls"][-10:] if c["missed"] and c["dir"] == "in"]
    if missed:
        out.append("Missed calls: " + ", ".join("%s at %s" % (c["name"] or "someone", c["at"][11:16]) for c in missed))
    return ". ".join(out)


@tool("zoro_hang_up", "End the current Zoro call.")
def zoro_hang_up(ctx):
    _need_page()
    bus.emit("zoro_hangup")
    return "Call ended."


@tool("my_zoro_call_key", "Tell the person their own Zoro call key, which friends need to add or call them.")
def my_zoro_call_key(ctx):
    return "Your Zoro call key is %s. Share it only with people you trust: anyone with it can call you." % load()["key"]
