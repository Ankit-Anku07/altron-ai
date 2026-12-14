"""Gemini brain (online): Google's Gemini with all of Altron's tools.

Key: GEMINI_API_KEY in backend/.env. Model: GEMINI_MODEL (default gemini-flash-latest).
Gemini returns 'thoughtSignature' parts; the model's turn is stored and sent
back exactly as received so they stay valid.
"""
import base64
import os
import threading
import time

import httpx

from . import bus, config, tools

API = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent"
MAX_STEPS = 20


class GeminiError(Exception):
    def __init__(self, msg, status=0):
        super().__init__(msg)
        self.status = status


_state = {"error": "", "limited": {}}     # model -> blocked until (time)
_lock = threading.Lock()
_conv = {"contents": [], "last": 0, "images": 0, "model": ""}


def key():
    return os.environ.get("GEMINI_API_KEY", "").strip()


def models():
    """Main model first, then cheaper fallbacks (each has its own free daily quota)."""
    main = os.environ.get("GEMINI_MODEL", "gemini-flash-latest").strip()
    extra = os.environ.get("GEMINI_FALLBACK", "gemini-flash-lite-latest")
    return [main] + [m.strip() for m in extra.split(",") if m.strip() and m.strip() != main]


def model():
    """The first model that isn't rate-limited right now (or None)."""
    now = time.time()
    return next((m for m in models() if _state["limited"].get(m, 0) < now), None)


def available():
    return bool(key()) and _state["error"] != "badkey" and model() is not None


def status():
    m = model()
    err = ""
    if _state["error"] == "badkey":
        err = "The Gemini key was rejected"
    elif m is None:
        wait = int(min(_state["limited"].values()) - time.time())
        err = "Free limit used up; back in about %s" % ("%d h" % (wait // 3600) if wait > 3600 else "%d min" % (wait // 60 + 1))
    elif m != models()[0]:
        err = "%s hit its daily limit, using %s" % (models()[0], m)
    return {"available": available(), "configured": bool(key()), "model": m or models()[0], "error": err}


def _mark_limited(m, resp):
    wait = 60
    try:
        for d in resp.json().get("error", {}).get("details", []):
            if "retryDelay" in d:
                wait = max(wait, float(str(d["retryDelay"]).rstrip("s")))
    except (ValueError, AttributeError):
        pass
    _state["limited"][m] = time.time() + wait


def _post(body, timeout=45, use_model=None):
    gen = body.setdefault("generationConfig", {})
    if "thinkingConfig" not in gen and not _state.get("no_thinking_cfg"):
        effort = config.settings().get("effort", "low")
        gen["thinkingConfig"] = {"thinkingLevel": effort if effort in ("low", "medium", "high") else "low"}
    if config.settings().get("uncensored") and "safetySettings" not in body:
        body["safetySettings"] = [{"category": c, "threshold": "BLOCK_NONE"} for c in (
            "HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT")] + [
            {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_ONLY_HIGH"}]
    m = use_model or model()
    if not m:
        raise GeminiError("Gemini's free limit is used up for now", 429)
    try:
        r = httpx.post(API % m, headers={"x-goog-api-key": key()},
                       json={k: v for k, v in body.items() if not k.startswith("_")}, timeout=timeout)
    except httpx.TimeoutException:
        raise GeminiError("Gemini took too long to answer", 408)
    if r.status_code == 400 and "thinking" in r.text.lower() and "thinkingConfig" in gen:
        _state["no_thinking_cfg"] = True        # this model doesn't take a thinking level
        gen.pop("thinkingConfig", None)
        return _post(body, timeout, use_model)
    if r.status_code in (500, 503) and not body.get("_retried"):
        time.sleep(1.5)                         # "high demand": one quick retry
        body["_retried"] = True
        try:
            return _post(body, timeout, use_model)
        finally:
            body.pop("_retried", None)
    if r.status_code == 200:
        return r.json()
    try:
        msg = r.json().get("error", {}).get("message", r.text)
    except ValueError:
        msg = r.text
    if r.status_code == 429:
        _mark_limited(m, r)
        if use_model is None and model():       # a one-off call can move on to the next model
            return _post(body, timeout)
    if r.status_code in (400, 403) and "API key" in msg:
        _state["error"] = "badkey"
    raise GeminiError(msg[:300], r.status_code)


def _decls(names=None):
    out = []
    for t in tools.TOOLS.values():
        if names and t["name"] not in names:
            continue
        out.append({"name": t["name"], "description": t["description"][:900],
                    "parametersJsonSchema": t["schema"]})
    return out


def _parts_text(parts):
    return "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()


def _image_part(block):
    return {"inlineData": {"mimeType": block["source"]["media_type"], "data": block["source"]["data"]}}


def run_loop(contents, system, ctx, tool_names=None, temperature=0.7, use_model=None):
    """Tool loop. `contents` is appended to in place. Returns the final text."""
    from .brain import exec_tool_call
    decls = _decls(tool_names)
    final = ""
    for _ in range(MAX_STEPS):
        if ctx.cancelled:
            return "Okay, stopped."
        body = {"systemInstruction": {"parts": [{"text": system}]}, "contents": contents,
                "generationConfig": {"temperature": temperature}}
        if decls:
            body["tools"] = [{"functionDeclarations": decls}]
        data = _post(body, use_model=use_model or model())
        cands = data.get("candidates") or []
        if not cands or "content" not in cands[0]:
            reason = (cands[0].get("finishReason") if cands else None) or \
                data.get("promptFeedback", {}).get("blockReason", "")
            return final or "Sorry, I can't help with that one. (%s)" % (reason or "no answer")
        content = cands[0]["content"]
        content.setdefault("role", "model")
        contents.append(content)                 # kept exactly as received
        parts = content.get("parts", [])
        text = _parts_text(parts)
        if text:
            final = text
        calls = [p["functionCall"] for p in parts if "functionCall" in p]
        if not calls:
            return final
        responses, images = [], []
        for c in calls:
            name, args = c.get("name", ""), c.get("args") or {}
            if tool_names and name not in tool_names:
                out, err = "That tool isn't available here.", True
            else:
                out, err = exec_tool_call(name, args, ctx)
            if isinstance(out, list):
                images += [_image_part(b) for b in out if b.get("type") == "image"]
                out = " ".join(b.get("text", "") for b in out if b.get("type") == "text") or "Picture attached."
            fr = {"name": name, "response": {"error" if err else "result": out}}
            if c.get("id"):
                fr["id"] = c["id"]
            responses.append({"functionResponse": fr})
        _conv["images"] += len(images)
        contents.append({"role": "user", "parts": responses + images})
    return final or "That took too many steps, so I stopped."


def handle(text, ctx):
    """One conversational turn (keeps its own history)."""
    from .brain import system_prompt, _now
    with _lock:
        m = model()
        if not m:
            raise GeminiError("Gemini's free limit is used up for now", 429)
        if (time.time() - _conv["last"] > 30 * 60 or len(_conv["contents"]) > 60 or _conv["images"] > 10
                or _conv["model"] != m):
            _conv.update(contents=[], images=0, model=m)   # a new model starts a fresh conversation
        _conv["last"] = time.time()
        system = system_prompt(config.settings()["persona"]).replace(
            "Live facts (news, scores, prices, stats, anything recent): use web_search.",
            "Live facts: use news_headlines, weather, or say you can't check live data.")
        user = {"role": "user", "parts": [{"text": "[Now: %s] %s" % (_now(), text)}]}
        start = len(_conv["contents"])
        _conv["contents"].append(user)
        try:
            return run_loop(_conv["contents"], system, ctx, use_model=m)
        except GeminiError as e:
            acted = len(_conv["contents"]) > start + 1   # a tool already ran in this turn
            del _conv["contents"][start:]       # drop the unfinished turn
            nxt = model()
            if e.status != 429 or acted or not nxt or nxt == m:
                raise
            # The model hit its daily limit before doing anything: redo the turn on the next model.
            _conv.update(contents=[user], images=0, model=nxt)
            return run_loop(_conv["contents"], system, ctx, use_model=nxt)
        except Exception:
            del _conv["contents"][start:]
            raise


def complete(system, prompt, images=None, search=False, temperature=0.7, timeout=300):
    """Single call without Altron's tools (websites, commentary, research)."""
    parts = [{"text": prompt}] + [{"inlineData": {"mimeType": "image/jpeg",
                                                  "data": base64.standard_b64encode(i).decode()}} for i in (images or [])]
    body = {"systemInstruction": {"parts": [{"text": system}]}, "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"temperature": temperature}}
    if search:
        body["tools"] = [{"googleSearch": {}}]
    data = _post(body, timeout=timeout)
    cands = data.get("candidates") or []
    if not cands or "content" not in cands[0]:
        raise GeminiError("Gemini gave no answer (%s)" % (cands[0].get("finishReason") if cands else "blocked"))
    return _parts_text(cands[0]["content"].get("parts", []))


def reset():
    with _lock:
        _conv.update(contents=[], images=0, model="")
