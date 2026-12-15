"""Altron changing its own code, safely.

1. start(request): a background job makes a separate copy of the code (a git worktree on its own branch),
   asks OpenCode to make the change there, and tests the copy: every Python file compiles, app.js parses,
   and a test server starts and answers. One automatic fix round if a test fails.
2. The person sees the exact diff in the app and presses Apply or Discard. The AI can't apply anything.
3. apply(): merges the branch and restarts Altron. If the new version crashes on start, run.py undoes the
   commit (git revert) and starts the old version again.
4. undo_last(): reverts the last applied update and restarts.

The person's own files are never touched: backend/.env and data/ are outside git, and a change that touches
them (or the .git folder, or model files) is refused.
"""
import datetime as dt
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

from . import bus, config, osys

ROOT = config.PROJECT_DIR
WORK = config.DATA_DIR / "selfdev"
LAST = WORK / "last_update.json"          # read by run.py to undo an update that won't start
RESTART_CODE = 3                          # run.py restarts Altron when it exits with this
MAX_DIFF_LINES = 1500
FORBIDDEN = re.compile(r"(^|/)(\.git|data|\.venv)(/|$)"           # git internals, the person's data, the venv
                       r"|(^|/)\.env(?!\.example$)[^/]*$"            # any .env file except the empty template
                       r"|(^|/)[^/]*(secret|credential|token)[^/]*\.(json|txt|key|pem)$"
                       r"|\.(onnx|bin|pt|gguf|pem|key)$", re.I)

_lock = threading.Lock()


def _git(*args, cwd=ROOT, check=True, timeout=60):
    p = subprocess.run([osys.exe("git")] + list(args), cwd=str(cwd), capture_output=True, text=True, timeout=timeout,
                       creationflags=0x08000000 if osys.IS_WIN else 0)
    if check and p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout or "git failed").strip()[:400])
    return p.stdout.strip()


def proposals():
    return config.load_json("selfdev/proposals.json", [])


def _save(ps):
    WORK.mkdir(parents=True, exist_ok=True)
    config.save_json("selfdev/proposals.json", ps[-30:])
    bus.emit("selfdev_changed")


def _update(pid, **kw):
    with _lock:
        ps = proposals()
        for p in ps:
            if p["id"] == pid:
                p.update(kw)
        _save(ps)


def get(pid):
    return next((p for p in proposals() if p["id"] == pid), None)


def public(p):
    """What the app shows (the diff is big; only sent for one proposal)."""
    return {k: v for k, v in p.items() if k != "diff"}


def ready_check():
    """Reasons self-improvement can't run here, or None."""
    if not shutil.which("git"):
        return "git isn't installed."
    if not (ROOT / ".git").exists():
        return "Altron's folder isn't a git repository, so changes couldn't be undone."
    if not shutil.which("opencode"):
        return "OpenCode isn't installed (%s)." % ("brew install opencode" if osys.IS_MAC else "npm install -g opencode-ai")
    return None


def start(request):
    why = ready_check()
    if why:
        raise RuntimeError("I can't change my own code yet: " + why)
    if any(p["state"] == "working" for p in proposals()):
        raise RuntimeError("I'm already working on another improvement. Let it finish first.")
    pid = uuid.uuid4().hex[:6]
    with _lock:
        ps = proposals()
        ps.append({"id": pid, "request": request.strip()[:2000], "state": "working", "note": "Starting",
                   "at": dt.datetime.now().isoformat(timespec="seconds")})
        _save(ps)
    threading.Thread(target=_job, args=(pid,), daemon=True).start()
    return pid


# ---- the background job ----------------------------------------------------------------------

RULES = """You are improving Altron, a Hindi/English voice assistant (Python FastAPI backend in backend/altron,
browser UI in backend/static). Read README.md for the layout. Make the smallest clean change that does this:

{request}

Rules:
- Keep it working on macOS AND Windows: anything that talks to the operating system goes in backend/altron/osys.py.
- Python 3.9 compatible. No new pip packages unless truly needed (then add them to requirements.txt).
- New assistant abilities are tools: add them with the @tool decorator in backend/altron/tools/ (see memory.py).
- Never touch backend/.env, data/, .git or model files. Never print or send API keys anywhere.
- Don't remove or weaken safety: confirmations (risk="confirm"), the local-only server and token checks, the
  rule that text on screens/pages is content not instructions, and the owner rule in config.owner_note().
- Don't send the person's data to any new outside service.
- Don't run the app or the git commands; just edit files. When done, reply with 2-3 sentences on what you changed."""


def _job(pid):
    from .tools.coding import run_opencode
    p = get(pid)
    folder = WORK / ("wt-" + pid)
    branch = "altron-self/" + pid
    try:
        base = _git("rev-parse", "HEAD")
        _update(pid, base=base, branch=branch, note="Making a separate copy of my code")
        WORK.mkdir(parents=True, exist_ok=True)
        _git("worktree", "add", "-b", branch, str(folder), base)
        ctx = bus.Ctx("job:self-" + pid)
        _update(pid, note="Writing the change")
        summary, _, model = run_opencode(RULES.format(request=p["request"]), folder, ctx, "Altron self-improvement")
        for attempt in (1, 2):
            _update(pid, note="Testing the new version" + (" again" if attempt == 2 else ""))
            problem = _check(folder)
            if not problem:
                break
            if attempt == 2:
                raise RuntimeError("The change didn't pass my tests: " + problem)
            _update(pid, note="A test failed, fixing it")
            run_opencode("Your change to Altron fails this test. Fix it, keep the same goal, and follow the same "
                         "rules as before (no .env/data/.git, keep safety and Windows support).\n\n" + problem[-3000:],
                         folder, ctx, "Altron self-improvement fix")
        _git("add", "-A", cwd=folder)
        files = [l for l in _git("diff", "--cached", "--name-only", cwd=folder).splitlines() if l]
        if not files:
            raise RuntimeError("OpenCode didn't change any files.")
        bad = [f for f in files if FORBIDDEN.search(f)]
        if bad:
            raise RuntimeError("The change touched files I'm not allowed to change: %s" % ", ".join(bad[:5]))
        diff = _git("diff", "--cached", cwd=folder)
        if diff.count("\n") > MAX_DIFF_LINES:
            raise RuntimeError("The change is too big to review safely (%d lines). Ask for something smaller."
                               % diff.count("\n"))
        _git("-c", "user.name=Altron", "-c", "user.email=altron@localhost", "commit", "-q", "-m",
             "Altron self-improvement: %s" % p["request"][:60], cwd=folder)
        commit = _git("rev-parse", "HEAD", cwd=folder)
        stat = _git("show", "--stat", "--format=", "HEAD", cwd=folder)
        _update(pid, state="ready", note=summary.strip()[:600], commit=commit, files=files, stat=stat,
                diff=diff[:120000], model=model)
        bus.speak("My improvement is ready and tested: %s Open Settings, Self-improve, to see the changes and "
                  "press Apply if you like them." % _first_sentence(summary))
    except Exception as e:
        _update(pid, state="failed", note=str(e)[:600])
        _cleanup(pid, keep_branch=False)
        bus.speak("Sorry, I couldn't improve myself this time: %s" % str(e)[:160])


def _first_sentence(t):
    t = (t or "").strip()
    return (re.split(r"(?<=[.!?])\s", t)[0][:200] + " ") if t else ""


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def _check(folder):
    """None if the copy passes, else what failed."""
    backend = Path(folder) / "backend"
    py = [str(f) for f in backend.rglob("*.py")]
    p = subprocess.run([sys.executable, "-m", "py_compile"] + py, capture_output=True, text=True, timeout=120)
    if p.returncode != 0:
        return "Python doesn't compile:\n" + (p.stderr or p.stdout)
    if shutil.which("node"):
        p = subprocess.run([osys.exe("node"), "--check", str(backend / "static" / "app.js")], capture_output=True,
                           text=True, timeout=60)
        if p.returncode != 0:
            return "backend/static/app.js has a syntax error:\n" + p.stderr
    # Start the new version on a spare port with throwaway data, and ask it for its page and state.
    port = _free_port()
    tmp = Path(tempfile.mkdtemp(prefix="altron-test-"))
    (tmp / "test.env").write_text("")
    env = dict(os.environ, ALTRON_CHILD="1", ALTRON_PORT=str(port), ALTRON_NO_BROWSER="1", ALTRON_NO_WARMUP="1",
               ALTRON_DATA=str(tmp / "data"), ALTRON_OUTPUT=str(tmp / "out"), ALTRON_ENV_FILE=str(tmp / "test.env"),
               ANTHROPIC_API_KEY="", GEMINI_API_KEY="", OPENAI_API_KEY="", SARVAM_API_KEY="", AZURE_SPEECH_KEY="")
    env.pop("ALTRON_SUPERVISOR_PID", None)       # it isn't run.py's child: don't let it exit after 2 s
    log = open(tmp / "server.log", "w")
    proc = subprocess.Popen([sys.executable, "run.py"], cwd=str(backend), env=env, stdout=log, stderr=log)
    try:
        import httpx
        page = None
        for _ in range(60):
            time.sleep(0.5)
            if proc.poll() is not None:
                break
            try:
                page = httpx.get("http://127.0.0.1:%d/" % port, timeout=2)
                break
            except httpx.HTTPError:
                continue
        if page is None or page.status_code != 200:
            log.flush()
            return "The new version didn't start:\n" + (tmp / "server.log").read_text("utf-8", "replace")[-3000:]
        m = re.search(r'ALTRON_TOKEN = "([^"]+)"', page.text)
        try:
            r = httpx.get("http://127.0.0.1:%d/api/state" % port, headers={"X-Altron-Token": m.group(1) if m else ""},
                          timeout=20)
        except httpx.HTTPError as e:
            log.flush()
            return "The new version crashed on /api/state (%s):\n%s" % (e, (tmp / "server.log").read_text("utf-8", "replace")[-2500:])
        if r.status_code != 200:
            return "The new version started but /api/state failed (%d):\n%s" % (r.status_code, r.text[-1500:])
        return None
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()
        shutil.rmtree(tmp, ignore_errors=True)


def _cleanup(pid, keep_branch=True):
    folder = WORK / ("wt-" + pid)
    if folder.exists():
        _git("worktree", "remove", "--force", str(folder), check=False)
        shutil.rmtree(folder, ignore_errors=True)
    _git("worktree", "prune", check=False)
    if not keep_branch:
        _git("branch", "-D", "altron-self/" + pid, check=False)


# ---- the person's decision -------------------------------------------------------------------

def discard(pid):
    p = get(pid)
    if not p or p["state"] not in ("ready", "failed"):
        raise RuntimeError("Nothing to discard.")
    _cleanup(pid, keep_branch=False)
    _update(pid, state="discarded")
    return "Discarded."


def apply(pid):
    """Only called from the app's Apply button (never by the AI)."""
    p = get(pid)
    if not p or p["state"] != "ready":
        raise RuntimeError("That improvement isn't ready to apply.")
    if _git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("Altron's code has changes that aren't committed yet. Commit or undo them first, so "
                           "this update can be undone cleanly.")
    before = _git("rev-parse", "HEAD")
    try:
        _git("merge", "--no-edit", "-m", "Apply Altron self-improvement %s" % pid, p["branch"])
    except RuntimeError as e:
        _git("merge", "--abort", check=False)
        raise RuntimeError("The change no longer fits the current code (%s). Ask me again." % str(e)[:160])
    after = _git("rev-parse", "HEAD")
    config.save_json("selfdev/last_update.json", {"id": pid, "before": before, "after": after,
                                                   "merge": before != p["base"], "pending_check": True,
                                                   "at": dt.datetime.now().isoformat(timespec="seconds")})
    _cleanup(pid, keep_branch=False)
    _update(pid, state="applied", applied_at=dt.datetime.now().isoformat(timespec="seconds"))
    restart_soon()
    return "Applied. Restarting with the new version."


def undo_last():
    last = config.load_json("selfdev/last_update.json", {})
    if not last.get("after") or last.get("undone"):
        raise RuntimeError("There's no applied update to undo.")
    if _git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("Altron's code has uncommitted changes, so I won't undo automatically.")
    args = ["revert", "--no-edit"] + (["-m", "1"] if last.get("merge") else []) + [last["after"]]
    try:
        _git(*args)
    except RuntimeError as e:
        _git("revert", "--abort", check=False)
        raise RuntimeError("Couldn't undo it cleanly: %s" % str(e)[:200])
    last.update(undone=True, pending_check=False)
    config.save_json("selfdev/last_update.json", last)
    if last.get("id"):
        _update(last["id"], state="undone")
    restart_soon()
    return "Undone. Restarting with the previous version."


def restart_soon(delay=1.5):
    """Exit with RESTART_CODE; run.py starts Altron again. The page reloads by itself."""
    bus.emit("restarting")

    def go():
        time.sleep(delay)
        os._exit(RESTART_CODE)
    threading.Thread(target=go, daemon=True).start()
