"""Chat-Completions brains (online): ChatGPT, and anything else that speaks the same API (NVIDIA, see nvidia_brain.py).

ChatGPT key: OPENAI_API_KEY in backend/.env (saved there by Settings -> Brain -> ChatGPT).
Model: OPENAI_MODEL, picked automatically on connect (the newest "mini" model the key can use).
Uses the Chat Completions API with function calling.
"""
import base64
import json
import os
import re
import threading
import time
import uuid

import httpx

from . import config, tools

ENV_FILE = config.ENV_FILE
MAX_STEPS = 20


class OpenAIError(Exception):
    def __init__(self, msg, status=0):
        super().__init__(msg)
        self.status = status


def _write_env(updates):
    lines = ENV_FILE.read_text("utf-8").splitlines() if ENV_FILE.exists() else []
    lines = [l for l in lines if not l.startswith(tuple(k + "=" for k in updates))]
    lines += ["%s=%s" % (k, v) for k, v in updates.items() if v is not None]
    ENV_FILE.write_text("\n".join(lines) + "\n", "utf-8")
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass


def _image_part(block):
    return {"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (block["source"]["media_type"], block["source"]["data"])}}


class ChatBrain:
    """One provider. label is what the person sees ("ChatGPT"); env_prefix names its .env keys (OPENAI_API_KEY, ...)."""

    def __init__(self, label, env_prefix, base_url, default_model, key_re, key_hint, pick_model,
                 check_with_chat=False, backup_models=(), vision=lambda m: True):
        self.label, self.prefix, self.api = label, env_prefix, base_url.rstrip("/")
        self.default_model, self.key_re, self.key_hint, self.pick_model = default_model, key_re, key_hint, pick_model
        self.check_with_chat, self.backup_models, self.vision = check_with_chat, tuple(backup_models), vision
        self._state = {"error": "", "no_temp": set(), "until": 0}
        self._lock = threading.Lock()
        self._conv = {"messages": [], "last": 0, "images": 0, "model": ""}

    # ---- config ----
    def key(self):
        return os.environ.get(self.prefix + "_API_KEY", "").strip()

    def model(self):
        return os.environ.get(self.prefix + "_MODEL", "").strip() or self.default_model

    def available(self):
        return bool(self.key()) and self._state["error"] != "badkey" and time.time() >= self._state["until"]

    def status(self):
        st = self._state
        err = {"badkey": "The %s key was rejected" % self.label,
               "nocredit": "No credit left on the %s account" % self.label}.get(st["error"], st["error"])
        if st["error"] == "nocredit" and time.time() >= st["until"]:
            err = ""                              # tries again now (credit may have been added)
        if not err and time.time() < st["until"]:
            err = "Rate limited, back in a minute"
        return {"available": self.available(), "configured": bool(self.key()), "model": self.model(), "error": err}

    # ---- connect / disconnect ----
    def connect(self, k):
        """Check a key with the provider, then save it to backend/.env."""
        k = k.strip()
        if not re.fullmatch(self.key_re, k):
            raise ValueError("That doesn't look like a valid %s key (%s)" % (self.label, self.key_hint))
        hdr = {"Authorization": "Bearer " + k}
        r = httpx.get(self.api + "/models", headers=hdr, timeout=20)
        if r.status_code == 401:
            raise ValueError("%s says this key is wrong or was deleted" % self.label)
        if r.status_code != 200:
            raise ValueError("%s answered %d: %s" % (self.label, r.status_code, r.text[:150]))
        m = self.pick_model([d.get("id", "") for d in r.json().get("data", [])])
        if self.check_with_chat:                  # the model list is public here, so try the key with a one-word answer
            r = httpx.post(self.api + "/chat/completions", headers=hdr, timeout=60,
                           json={"model": m, "messages": [{"role": "user", "content": "Say hi"}], "max_tokens": 4})
            if r.status_code in (401, 403):
                raise ValueError("%s says this key is wrong or was deleted" % self.label)
            if r.status_code != 200:
                raise ValueError("%s answered %d: %s" % (self.label, r.status_code, r.text[:150]))
        _write_env({self.prefix + "_API_KEY": k, self.prefix + "_MODEL": m})
        os.environ[self.prefix + "_API_KEY"], os.environ[self.prefix + "_MODEL"] = k, m
        self._state.update(error="", until=0)
        self.reset()
        return self.status()

    def disconnect(self):
        _write_env({self.prefix + "_API_KEY": None, self.prefix + "_MODEL": None})
        os.environ.pop(self.prefix + "_API_KEY", None)
        os.environ.pop(self.prefix + "_MODEL", None)
        self._state.update(error="", until=0)
        self.reset()

    # ---- API calls ----
    def _post(self, body, timeout=60, model=None, retried=False):
        m = model or self.model()
        body = dict(body, model=m)
        if m in self._state["no_temp"]:
            body.pop("temperature", None)
        if not self.vision(m):
            body["messages"] = [self._no_images(x) for x in body["messages"]]
        backup = next((b for b in self.backup_models if b != m), None) if not model else None
        try:
            r = httpx.post(self.api + "/chat/completions", headers={"Authorization": "Bearer " + self.key()}, json=body, timeout=timeout)
        except httpx.TimeoutException:
            if backup:
                return self._post(body, timeout, backup)
            raise OpenAIError("%s took too long to answer" % self.label, 408)
        if r.status_code == 200:
            if self._state["error"] == "nocredit":
                self._state["error"] = ""
            return r.json()
        try:
            data = r.json()
        except ValueError:
            data = {}
        data = data if isinstance(data, dict) else {}
        err = data.get("error") or {}
        err = err if isinstance(err, dict) else {"message": str(err)}
        msg = str(err.get("message") or data.get("detail") or r.text)
        if r.status_code == 400 and "temperature" in msg and "temperature" in body:
            self._state["no_temp"].add(m)            # reasoning models only take the default temperature
            return self._post(body, timeout, model, retried)
        if r.status_code in (404, 410, 500, 502, 503, 504) and backup:
            return self._post(body, timeout, backup)  # that model is down or gone: the backup answers
        if r.status_code in (500, 502, 503) and not retried:
            time.sleep(1.5)
            return self._post(body, timeout, model, True)
        if r.status_code in (401, 403):
            self._state["error"] = "badkey"
        elif r.status_code == 402 or (r.status_code == 429 and err.get("code") == "insufficient_quota"):
            self._state.update(error="nocredit", until=time.time() + 600)   # try again in 10 minutes
            msg = "The %s account has no credit left" % self.label
        elif r.status_code == 429:
            self._state["until"] = time.time() + 60
        raise OpenAIError(msg[:300], r.status_code)

    @staticmethod
    def _no_images(msg):
        c = msg.get("content")
        if isinstance(c, list):
            text = " ".join(p.get("text", "") for p in c if p.get("type") == "text")
            return dict(msg, content=text + (" (A picture was attached, but this model can't see pictures.)" if len(c) > 1 else ""))
        return msg

    def _decls(self, names=None):
        return [{"type": "function", "function": {"name": t["name"], "description": t["description"][:1000],
                                                  "parameters": t["schema"]}}
                for t in tools.TOOLS.values() if not names or t["name"] in names]

    def run_loop(self, messages, ctx, tool_names=None, temperature=0.7):
        """Tool loop. `messages` (system first) is appended to in place. Returns the final text."""
        from .brain import exec_tool_call
        decls = self._decls(tool_names)
        final = ""
        for _ in range(MAX_STEPS):
            if ctx.cancelled:
                return "Okay, stopped."
            body = {"messages": messages, "temperature": temperature}
            if decls:
                body["tools"] = decls
            data = self._post(body)
            choice = (data.get("choices") or [{}])[0]
            msg = choice.get("message") or {}
            if msg.get("refusal"):
                return final or msg["refusal"]
            calls = msg.get("tool_calls") or []
            for c in calls:
                c["id"] = c.get("id") or "call_" + uuid.uuid4().hex[:12]   # some models leave ids out
            out_msg = {"role": "assistant", "content": msg.get("content") or ""}
            if calls:
                out_msg["tool_calls"] = calls
            messages.append(out_msg)
            if (msg.get("content") or "").strip():
                final = msg["content"].strip()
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
                if not isinstance(args, dict):
                    out, err = "The arguments weren't valid JSON; try again.", True
                elif tool_names and name not in tool_names:
                    out, err = "That tool isn't available here.", True
                else:
                    out, err = exec_tool_call(name, args, ctx)
                if isinstance(out, list):
                    images += [_image_part(b) for b in out if b.get("type") == "image"]
                    out = " ".join(b.get("text", "") for b in out if b.get("type") == "text") or "Picture attached below."
                messages.append({"role": "tool", "tool_call_id": c["id"],
                                 "content": ("ERROR: " if err else "") + str(out)[:20000]})
            if images:
                self._conv["images"] += len(images)
                messages.append({"role": "user", "content": [{"type": "text", "text": "(Pictures from the tool results above.)"}] + images})
        return final or "That took too many steps, so I stopped."

    def handle(self, text, ctx):
        """One conversational turn (keeps its own history)."""
        from .brain import system_prompt, _now
        conv = self._conv
        with self._lock:
            if (time.time() - conv["last"] > 30 * 60 or len(conv["messages"]) > 60 or conv["images"] > 10
                    or conv["model"] != self.model()):
                conv.update(messages=[], images=0, model=self.model())
            conv["last"] = time.time()
            system = system_prompt(config.settings()["persona"]).replace(
                "Live facts (news, scores, prices, stats, anything recent): use web_search.",
                "Live facts: use news_headlines, weather, or say you can't check live data.")
            msgs = conv["messages"]
            if not msgs or msgs[0].get("role") != "system":
                msgs.insert(0, {"role": "system", "content": system})
            else:
                msgs[0]["content"] = system
            start = len(msgs)
            msgs.append({"role": "user", "content": "[Now: %s] %s" % (_now(), text)})
            try:
                return self.run_loop(msgs, ctx)
            except Exception:
                del msgs[start:]                  # drop the unfinished turn
                raise

    def complete(self, system, prompt, images=None, temperature=0.7, timeout=300):
        """Single call without Zoro's tools (research, websites, commentary)."""
        content = [{"type": "text", "text": prompt}] + [
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.standard_b64encode(i).decode()}}
            for i in (images or [])]
        data = self._post({"messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
                           "temperature": temperature}, timeout=timeout)
        msg = ((data.get("choices") or [{}])[0].get("message") or {})
        if not (msg.get("content") or "").strip():
            raise OpenAIError("%s gave no answer" % self.label)
        return msg["content"].strip()

    def job(self, task, system, ctx):
        """A background job with tools."""
        return self.run_loop([{"role": "system", "content": system}, {"role": "user", "content": task}], ctx)

    def reset(self):
        with self._lock:
            self._conv.update(messages=[], images=0, model="")


# ---- ChatGPT ----------------------------------------------------------------

def _pick_openai(ids):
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


BRAIN = ChatBrain("ChatGPT", "OPENAI", os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1"), "gpt-4o-mini",
                  r"sk-[A-Za-z0-9_\-]{20,300}", "it starts with sk-", _pick_openai)
key, model, available, status = BRAIN.key, BRAIN.model, BRAIN.available, BRAIN.status
connect, disconnect, run_loop, handle = BRAIN.connect, BRAIN.disconnect, BRAIN.run_loop, BRAIN.handle
complete, job, reset = BRAIN.complete, BRAIN.job, BRAIN.reset
