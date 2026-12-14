"""ChatGPT brain (online, paid): OpenAI's chat models with all of Altron's tools.

Key: OPENAI_API_KEY in backend/.env (saved there by Settings -> Brain -> ChatGPT).
Model: OPENAI_MODEL, picked automatically on connect (the newest "mini" model the key can use).
Uses the Chat Completions API with function calling.
"""
import base64
import json
import os
import re
import threading
import time

import httpx

from . import config, tools

API = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
ENV_FILE = config.ENV_FILE
MAX_STEPS = 20


class OpenAIError(Exception):
    def __init__(self, msg, status=0):
        super().__init__(msg)
        self.status = status


_state = {"error": "", "no_temp": set(), "until": 0}
_lock = threading.Lock()
_conv = {"messages": [], "last": 0, "images": 0, "model": ""}


def key():
    return os.environ.get("OPENAI_API_KEY", "").strip()


def model():
    return os.environ.get("OPENAI_MODEL", "").strip() or "gpt-4o-mini"


def available():
    return bool(key()) and _state["error"] != "badkey" and time.time() >= _state["until"]


def status():
    err = {"badkey": "The OpenAI key was rejected", "nocredit": "No credit left on the OpenAI account (add some under Billing)"
           }.get(_state["error"], _state["error"])
    if _state["error"] == "nocredit" and time.time() >= _state["until"]:
        err = ""                              # tries again now (credit may have been added)
    if not err and time.time() < _state["until"]:
        err = "Rate limited, back in a minute"
    return {"available": available(), "configured": bool(key()), "model": model(), "error": err}


# ---- connect / disconnect ----------------------------------------------------

def _pick_model(ids):
    """Newest gpt-N-mini the key can use, else gpt-4o-mini, else any gpt chat model."""
    def ver(m):
        return tuple(int(x) for x in re.findall(r"\d+", m.split("-")[1]))
    minis = [m for m in ids if re.fullmatch(r"gpt-\d+(\.\d+)?-mini", m)]
    if minis:
        return max(minis, key=ver)
    if "gpt-4o-mini" in ids:
        return "gpt-4o-mini"
    chat = sorted(m for m in ids if m.startswith("gpt-") and not re.search(r"audio|realtime|tts|transcribe|image|search", m))
    return chat[-1] if chat else "gpt-4o-mini"


def _write_env(updates):
    lines = ENV_FILE.read_text("utf-8").splitlines() if ENV_FILE.exists() else []
    lines = [l for l in lines if not l.startswith(tuple(k + "=" for k in updates))]
    lines += ["%s=%s" % (k, v) for k, v in updates.items() if v is not None]
    ENV_FILE.write_text("\n".join(lines) + "\n", "utf-8")
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass


def connect(k):
    """Check a key with OpenAI (listing models is free), then save it to backend/.env."""
    k = k.strip()
    if not re.fullmatch(r"sk-[A-Za-z0-9_\-]{20,300}", k):
        raise ValueError("That doesn't look like an OpenAI key (it starts with sk-)")
    r = httpx.get(API + "/models", headers={"Authorization": "Bearer " + k}, timeout=20)
    if r.status_code == 401:
        raise ValueError("OpenAI says this key is wrong or was deleted")
    if r.status_code != 200:
        raise ValueError("OpenAI answered %d: %s" % (r.status_code, r.text[:150]))
    m = _pick_model([d.get("id", "") for d in r.json().get("data", [])])
    _write_env({"OPENAI_API_KEY": k, "OPENAI_MODEL": m})
    os.environ["OPENAI_API_KEY"], os.environ["OPENAI_MODEL"] = k, m
    _state.update(error="", until=0)
    reset()
    return status()


def disconnect():
    _write_env({"OPENAI_API_KEY": None, "OPENAI_MODEL": None})
    os.environ.pop("OPENAI_API_KEY", None)
    os.environ.pop("OPENAI_MODEL", None)
    _state.update(error="", until=0)
    reset()


# ---- API calls ---------------------------------------------------------------

def _post(body, timeout=60):
    m = model()
    body = dict(body, model=m)
    if m in _state["no_temp"]:
        body.pop("temperature", None)
    try:
        r = httpx.post(API + "/chat/completions", headers={"Authorization": "Bearer " + key()}, json=body, timeout=timeout)
    except httpx.TimeoutException:
        raise OpenAIError("ChatGPT took too long to answer", 408)
    if r.status_code == 200:
        if _state["error"] == "nocredit":
            _state["error"] = ""
        return r.json()
    try:
        err = r.json().get("error") or {}
    except ValueError:
        err = {}
    msg = err.get("message") or r.text
    if r.status_code == 400 and "temperature" in msg and "temperature" in body:
        _state["no_temp"].add(m)            # reasoning models only take the default temperature
        return _post(body, timeout)
    if r.status_code in (500, 502, 503) and not body.get("_retried"):
        time.sleep(1.5)
        return _post(dict(body, _retried=True), timeout)
    if r.status_code == 401:
        _state["error"] = "badkey"
    elif r.status_code == 429 and err.get("code") == "insufficient_quota":
        _state.update(error="nocredit", until=time.time() + 600)   # try again in 10 minutes
        msg = "The OpenAI account has no credit left"
    elif r.status_code == 429:
        _state["until"] = time.time() + 60
    raise OpenAIError(msg[:300], r.status_code)


def _clean(body):
    return {k: v for k, v in body.items() if not k.startswith("_")}


def _decls(names=None):
    return [{"type": "function", "function": {"name": t["name"], "description": t["description"][:1000],
                                              "parameters": t["schema"]}}
            for t in tools.TOOLS.values() if not names or t["name"] in names]


def _image_part(block):
    return {"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (block["source"]["media_type"], block["source"]["data"])}}


def run_loop(messages, ctx, tool_names=None, temperature=0.7):
    """Tool loop. `messages` (system first) is appended to in place. Returns the final text."""
    from .brain import exec_tool_call
    decls = _decls(tool_names)
    final = ""
    for _ in range(MAX_STEPS):
        if ctx.cancelled:
            return "Okay, stopped."
        body = {"messages": messages, "temperature": temperature}
        if decls:
            body["tools"] = decls
        data = _post(_clean(body))
        choice = (data.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        if msg.get("refusal"):
            return final or msg["refusal"]
        out_msg = {"role": "assistant", "content": msg.get("content") or ""}
        if msg.get("tool_calls"):
            out_msg["tool_calls"] = msg["tool_calls"]
        messages.append(out_msg)
        if (msg.get("content") or "").strip():
            final = msg["content"].strip()
        calls = msg.get("tool_calls") or []
        if not calls:
            return final or "Sorry, I have no answer for that."
        images = []
        for c in calls:
            fn = c.get("function") or {}
            name = fn.get("name", "")
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except ValueError:
                args = None
            if args is None:
                out, err = "The arguments weren't valid JSON; try again.", True
            elif tool_names and name not in tool_names:
                out, err = "That tool isn't available here.", True
            else:
                out, err = exec_tool_call(name, args, ctx)
            if isinstance(out, list):
                images += [_image_part(b) for b in out if b.get("type") == "image"]
                out = " ".join(b.get("text", "") for b in out if b.get("type") == "text") or "Picture attached below."
            messages.append({"role": "tool", "tool_call_id": c.get("id", ""),
                             "content": ("ERROR: " if err else "") + str(out)[:20000]})
        if images:
            _conv["images"] += len(images)
            messages.append({"role": "user", "content": [{"type": "text", "text": "(Pictures from the tool results above.)"}] + images})
    return final or "That took too many steps, so I stopped."


def handle(text, ctx):
    """One conversational turn (keeps its own history)."""
    from .brain import system_prompt, _now
    with _lock:
        if (time.time() - _conv["last"] > 30 * 60 or len(_conv["messages"]) > 60 or _conv["images"] > 10
                or _conv["model"] != model()):
            _conv.update(messages=[], images=0, model=model())
        _conv["last"] = time.time()
        system = system_prompt(config.settings()["persona"]).replace(
            "Live facts (news, scores, prices, stats, anything recent): use web_search.",
            "Live facts: use news_headlines, weather, or say you can't check live data.")
        msgs = _conv["messages"]
        if not msgs or msgs[0].get("role") != "system":
            msgs.insert(0, {"role": "system", "content": system})
        else:
            msgs[0]["content"] = system
        start = len(msgs)
        msgs.append({"role": "user", "content": "[Now: %s] %s" % (_now(), text)})
        try:
            return run_loop(msgs, ctx)
        except Exception:
            del msgs[start:]                  # drop the unfinished turn
            raise


def complete(system, prompt, images=None, temperature=0.7, timeout=300):
    """Single call without Altron's tools (research, websites, commentary)."""
    content = [{"type": "text", "text": prompt}] + [
        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.standard_b64encode(i).decode()}}
        for i in (images or [])]
    data = _post({"messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
                  "temperature": temperature}, timeout=timeout)
    msg = ((data.get("choices") or [{}])[0].get("message") or {})
    if not (msg.get("content") or "").strip():
        raise OpenAIError("ChatGPT gave no answer")
    return msg["content"].strip()


def job(task, system, ctx):
    """A background job with tools."""
    return run_loop([{"role": "system", "content": system}, {"role": "user", "content": task}], ctx)


def reset():
    with _lock:
        _conv.update(messages=[], images=0, model="")
