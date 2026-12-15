"""Zoro's local server. Only reachable from this computer.

Security: binds to 127.0.0.1, checks the Host and Origin headers (stops other
websites and DNS-rebinding tricks), and every API call needs a random token
that is created at start-up and only placed inside Zoro's own page.
"""
import asyncio
import os
import secrets
import time

import httpx
from fastapi import Body, FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import azure, brain, bus, config, gemini_brain, kokoro, llm, local_brain, net, nvidia_brain, osys, openai_brain, sarvam, stt, studio, tools, tts
from .tools import comms, friends, learning, memory as mem_tools, schedule, skills as skills_tools
from . import selfdev

PORT = int(os.environ.get("ALTRON_PORT", "8765"))
TOKEN = secrets.token_urlsafe(24)
ALLOWED_HOSTS = {"127.0.0.1:%d" % PORT, "localhost:%d" % PORT}
ALLOWED_ORIGINS = {"http://" + h for h in ALLOWED_HOSTS}

app = FastAPI(title="Zoro", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    if request.headers.get("host", "") not in ALLOWED_HOSTS:
        return JSONResponse({"detail": "Forbidden host"}, status_code=403)
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        return JSONResponse({"detail": "Forbidden origin"}, status_code=403)
    if request.url.path.startswith("/api/") and not secrets.compare_digest(
            request.headers.get("x-altron-token", ""), TOKEN):
        return JSONResponse({"detail": "Missing token"}, status_code=401)
    resp = await call_next(request)
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.on_event("startup")
async def startup():
    bus.attach_loop(asyncio.get_running_loop())
    tools.load_all()
    schedule.start_clock()
    if os.environ.get("ALTRON_NO_WARMUP") == "1":     # self-improvement test runs: start fast
        return
    stt.warm_up()
    tts.warm_up()
    if config.settings().get("brain") != "claude":
        local_brain.warm_up()


@app.get("/", response_class=HTMLResponse)
def index():
    html = (config.STATIC_DIR / "index.html").read_text("utf-8")
    return html.replace("__ALTRON_TOKEN__", TOKEN)


def _state():
    s = config.settings()
    reminders = sorted(schedule.items(), key=lambda i: i["due"])
    return {
        "settings": s,
        "brain": llm.status(),
        "local": local_brain.status(),
        "gemini": gemini_brain.status(),
        "openai": openai_brain.status(),
        "nvidia": nvidia_brain.status(),
        "active": brain.active_brain(),
        "online": net.online(),
        "stt_ready": stt.ready(),
        "stt_error": stt.error(),
        "whisper": config.WHISPER_MODEL,
        "reminders": reminders,
        "memory": mem_tools.memories(),
        "lessons": learning.lessons(),
        "selfdev": [selfdev.public(p) for p in selfdev.proposals()[-8:]],
        "selfdev_blocked": selfdev.ready_check(),
        "selfdev_last": config.load_json("selfdev/last_update.json", None),
        "routines": mem_tools.macros(),
        "skills": skills_tools.public(),
        "contacts": comms.my_contacts(),
        "watchlist": config.load_json("watchlist.json", []),
        "jobs": sorted(brain.JOBS.values(), key=lambda j: -j["started"])[:10],
        "output_dir": str(config.OUTPUT_DIR),
        "smart_home": bool(config.HA_URL and config.HA_TOKEN),
        "neural_voices": tts.voices(),
        "studio_voices": studio.presets(),
        "studio_ready": studio.available(),
        "studio_status": studio.status(),
        "azure": azure.status(),
        "os": osys.OS_NAME, "machine": osys.MACHINE,
        "sarvam": sarvam.status(),
        "voice_usage": _voice_usage(),
        "kokoro": kokoro.installed(),
        "friends": friends.public(),
    }


@app.post("/api/friends")
def friends_update(payload: dict = Body(...)):
    """Zoro calls: the page reports requests, messages and calls here; they're kept in data/friends.json."""
    if payload.get("action") == "notify":      # an incoming call or message while the page is in the background
        osys.notify(str(payload.get("title") or "Zoro")[:60], str(payload.get("text") or "")[:200])
        return {"ok": True}
    try:
        return friends.act(payload)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/state")
def state():
    return _state()


@app.post("/api/settings")
def settings_update(changes: dict = Body(...)):
    before = config.settings()
    s = config.update_settings(changes)
    if s["persona"] != before["persona"]:
        brain.note_for_next_turn("Persona switched to %s. From now on: %s" % (s["persona"], brain.PERSONA_STYLE[s["persona"]]))
        bus.emit("persona", persona=s["persona"])
    if s["ai_gender"] != before["ai_gender"]:
        brain.note_for_next_turn(config.gender_note().strip() or "Your character changed: use your usual (masculine) Hindi forms again.")
    if s["language"] != before["language"] or s["city"] != before["city"] or s["ai_name"] != before["ai_name"] \
            or s["uncensored"] != before["uncensored"]:
        brain.reset()   # these live in the system prompt, so start a fresh conversation
    return _state()


@app.post("/api/chat")
async def chat(payload: dict = Body(...)):
    text = str(payload.get("text", ""))[:4000]
    started = time.time()
    result = await run_in_threadpool(brain.handle, text)
    result["ms"] = int((time.time() - started) * 1000)
    return result


@app.post("/api/hear")
async def hear(audio: UploadFile = File(...), mode: str = Form("command")):
    data = await audio.read()
    if len(data) > 15_000_000:
        raise HTTPException(413, "Audio too long")
    lang = config.settings().get("language", "auto")
    if lang == "hinglish":
        lang = "hinglish"      # Hinglish: hear both, but lean Hindi when it's close
    elif lang not in ("hi", "en"):
        lang = "auto"
    suffix = ".wav" if "wav" in (audio.content_type or "") else (".mp4" if "mp4" in (audio.content_type or "") else ".webm")
    fn = stt.transcribe_wake if mode == "wake" else stt.transcribe
    r = await run_in_threadpool(fn, data, lang, suffix)
    text = r["text"]
    woke, rest = stt.split_wake(text)
    r.update(woke=woke, rest=rest, sleep=stt.is_sleep(text))
    return r


@app.post("/api/stop")
def stop():
    brain.cancel()
    brain.stop_watch()
    return {"ok": True}


@app.post("/api/feedback")
def feedback(payload: dict = Body(...)):
    out = learning.record_feedback(bool(payload.get("good")), str(payload.get("asked", "")),
                                   str(payload.get("reply", "")), str(payload.get("note", "")))
    return {"ok": True, "result": out}


@app.post("/api/lessons")
def lessons_api(payload: dict = Body(...)):
    if payload.get("delete"):
        return {"ok": learning.delete_lesson(str(payload["delete"]))}
    try:
        return {"ok": learning.add_lesson(str(payload.get("lesson", "")), source="typed")}
    except tools.ToolError as e:
        raise HTTPException(400, str(e))


@app.get("/api/selfdev")
def selfdev_list():
    last = config.load_json("selfdev/last_update.json", {})
    return {"proposals": [selfdev.public(p) for p in selfdev.proposals()][::-1], "blocked": selfdev.ready_check(),
            "last": {k: last.get(k) for k in ("id", "at", "undone", "rolled_back")} if last else None}


@app.get("/api/selfdev/{pid}")
def selfdev_one(pid: str):
    p = selfdev.get(pid)
    if not p:
        raise HTTPException(404, "No such improvement")
    return p


@app.post("/api/selfdev")
def selfdev_act(payload: dict = Body(...)):
    """Apply / discard / undo come only from the person's clicks in the app."""
    action, pid = payload.get("action"), str(payload.get("id", ""))
    try:
        if action == "start":
            return {"ok": True, "id": selfdev.start(str(payload.get("request", "")))}
        if action == "apply":
            return {"ok": True, "message": selfdev.apply(pid)}
        if action == "discard":
            return {"ok": True, "message": selfdev.discard(pid)}
        if action == "undo":
            return {"ok": True, "message": selfdev.undo_last()}
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    raise HTTPException(400, "Unknown action")


@app.post("/api/answer")
def answer(payload: dict = Body(...)):
    return {"ok": bus.answer(str(payload.get("id", "")), payload.get("value"))}


@app.post("/api/new-chat")
def new_chat():
    brain.reset()
    return {"ok": True}


_glance = {"at": 0, "city": None, "weather": None}


def _weather_now():
    """Small weather card for the home screen; cached 20 minutes, empty when offline."""
    import httpx
    from .tools import web
    city = config.settings().get("city") or ""
    if not city or not net.online():
        return None
    if _glance["city"] == city and time.time() - _glance["at"] < 1200:
        return _glance["weather"]
    try:
        lat, lon, name = web.geocode(city)
        r = httpx.get("https://api.open-meteo.com/v1/forecast", params={
            "latitude": lat, "longitude": lon, "timezone": "auto",
            "current": "temperature_2m,weather_code,is_day", "daily": "temperature_2m_max,temperature_2m_min"}, timeout=8).json()
        c, d = r["current"], r["daily"]
        w = {"city": name.split(",")[0], "temp": round(c["temperature_2m"]), "code": c["weather_code"], "day": bool(c.get("is_day", 1)),
             "text": web.WMO.get(c["weather_code"], "Mixed").capitalize(),
             "hi": round(d["temperature_2m_max"][0]), "lo": round(d["temperature_2m_min"][0])}
    except Exception:
        w = None
    _glance.update(at=time.time(), city=city, weather=w)
    return w


def _battery():
    b = osys.battery()
    return {"pct": b["pct"], "charging": b["charging"]} if b else None


@app.get("/api/glance")
async def glance():
    w, b = await asyncio.gather(run_in_threadpool(_weather_now), run_in_threadpool(_battery))
    return {"weather": w, "battery": b}


@app.post("/api/tts")
async def tts_speak(payload: dict = Body(...)):
    text = str(payload.get("text", "")).strip()
    if not text:
        raise HTTPException(400, "No text")
    try:
        wav = await run_in_threadpool(tts.synth, text, str(payload.get("voice", "")), payload.get("rate") or 1)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return Response(wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@app.post("/api/openai")
def openai_connect(payload: dict = Body(...)):
    """Save an OpenAI key (checked with OpenAI first) to backend/.env."""
    if payload.get("disconnect"):
        openai_brain.disconnect()
        if config.settings().get("brain") == "openai":
            config.update_settings({"brain": "auto"})
        return _state()
    try:
        openai_brain.connect(str(payload.get("key", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, "Couldn't reach OpenAI: %s" % type(e).__name__)
    config.update_settings({"brain": "openai"})
    brain.reset()
    return _state()


@app.post("/api/nvidia")
def nvidia_connect(payload: dict = Body(...)):
    """Save an NVIDIA key (checked with NVIDIA first) to backend/.env."""
    if payload.get("disconnect"):
        nvidia_brain.disconnect()
        if config.settings().get("brain") == "nvidia":
            config.update_settings({"brain": "auto"})
        return _state()
    try:
        nvidia_brain.connect(str(payload.get("key", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, "Couldn't reach NVIDIA: %s" % type(e).__name__)
    brain.reset()
    return _state()


def _voice_usage():
    return {"gemini": studio.usage(), "sarvam": sarvam.usage() if sarvam.key() else None,
            "azure": azure.usage() if azure.key() else None}


@app.get("/api/voice_usage")
def voice_usage():
    return _voice_usage()


@app.post("/api/sarvam")
def sarvam_connect(payload: dict = Body(...)):
    """Save a Sarvam key (checked with one tiny request first) to backend/.env."""
    if payload.get("disconnect"):
        sarvam.disconnect()
        return _state()
    if "balance" in payload:
        try:
            sarvam.set_balance(payload["balance"])
        except (TypeError, ValueError):
            raise HTTPException(400, "Balance must be a number of rupees")
        return _state()
    try:
        sarvam.connect(str(payload.get("key", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return _state()


@app.post("/api/azure")
def azure_connect(payload: dict = Body(...)):
    """Save an Azure Speech key (checked with Azure first) to backend/.env."""
    if payload.get("disconnect"):
        azure.disconnect()
        return _state()
    try:
        azure.connect(str(payload.get("key", "")), str(payload.get("region", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, "Couldn't reach Azure: %s" % type(e).__name__)
    return _state()


@app.post("/api/tts/stream")
def tts_stream(payload: dict = Body(...)):
    """Studio (Gemini) voices: raw 16-bit mono PCM at 24 kHz, streamed as it's made."""
    text = str(payload.get("text", "")).strip()
    vid, rate = str(payload.get("voice", "")), payload.get("rate") or 1
    if not text:
        raise HTTPException(400, "No text")
    hdr = {"Cache-Control": "no-store", "X-Sample-Rate": str(studio.RATE_HZ)}
    hit = studio.cached(vid, text[:900], min(1.6, max(0.6, float(rate))))
    if hit:
        return Response(hit, media_type="application/octet-stream", headers=hdr)
    try:
        gen = studio.stream(vid, text, rate)
    except studio.StudioError as e:
        raise HTTPException(e.status if 400 <= e.status < 600 else 502, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(503, "Studio voice unreachable: %s" % e)
    return StreamingResponse(gen, media_type="application/octet-stream", headers=hdr)


@app.post("/api/say")
def say(payload: dict = Body(...)):
    voice = payload.get("voice")
    if voice and not all(c.isalnum() or c in " ()-_" for c in voice):
        voice = None
    try:
        rate = min(2.0, max(0.5, float(payload.get("rate") or 1))) * 180
    except (TypeError, ValueError):
        rate = None
    osys.say(str(payload.get("text", ""))[:600], voice, rate)
    return {"ok": True}


@app.delete("/api/reminders/{rid}")
def delete_reminder(rid: str):
    try:
        tools.run("cancel_reminder", {"id": rid}, bus.Ctx())
    except tools.ToolError as e:
        raise HTTPException(404, str(e))
    return _state()


@app.post("/api/snooze")
def snooze(payload: dict = Body(...)):
    import datetime as dt
    minutes = max(1, min(60, int(payload.get("minutes", 5))))
    label = str(payload.get("label", "Alarm"))[:100]
    schedule.add_item("alarm", label, dt.datetime.now() + dt.timedelta(minutes=minutes))
    return _state()


@app.delete("/api/skills/{name}")
def delete_skill(name: str):
    try:
        skills_tools.remove(name)
    except Exception as e:
        raise HTTPException(404, str(e))
    brain.reset()
    return _state()


@app.delete("/api/memory/{mid}")
def delete_memory(mid: str):
    m = [x for x in mem_tools.memories() if x["id"] != mid]
    config.save_json("memory.json", m)
    brain.reset()
    return _state()


@app.delete("/api/routines/{name}")
def delete_routine(name: str):
    m = mem_tools.macros()
    m.pop(name.lower(), None)
    config.save_json("macros.json", m)
    return _state()


@app.post("/api/routines/{name}/run")
def run_routine(name: str):
    import threading
    threading.Thread(target=brain.run_macro_background, args=(name.lower(),), daemon=True).start()
    return {"ok": True}


@app.delete("/api/contacts/{name}")
def delete_contact(name: str):
    c = comms.my_contacts()
    c.pop(name, None)
    config.save_json("contacts.json", c)
    return _state()


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    host = websocket.headers.get("host", "")
    origin = websocket.headers.get("origin", "")
    token = websocket.query_params.get("token", "")
    if host not in ALLOWED_HOSTS or origin not in ALLOWED_ORIGINS or not secrets.compare_digest(token, TOKEN):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    bus.add_client(websocket)
    await bus.announce_active()
    try:
        while True:
            msg = await websocket.receive_json()
            if msg.get("type") == "answer":
                bus.answer(str(msg.get("id", "")), msg.get("value"))
            elif msg.get("type") == "claim":
                bus.claim(websocket)
                await bus.announce_active()
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        bus.remove_client(websocket)
        await bus.announce_active()


app.mount("/static", StaticFiles(directory=str(config.STATIC_DIR)), name="static")
