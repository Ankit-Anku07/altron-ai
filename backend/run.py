"""Start Zoro:  python run.py   then open http://127.0.0.1:8765

run.py watches over the real server (a child process):
- exit code 3 means "restart me" (after Zoro applies or undoes an update to its own code);
- if Zoro crashes within 40 seconds of a self-update, the update is undone (git revert) and the old
  version starts again, so a bad change can't leave you without your assistant.
"""
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

PORT = int(os.environ.get("ALTRON_PORT", "8765"))
HERE = Path(__file__).resolve().parent
RESTART_CODE = 3


def serve():
    """The real server (runs in the child process)."""
    import uvicorn
    parent = os.environ.get("ALTRON_SUPERVISOR_PID")
    if parent:   # if run.py is killed, don't leave the server running on its own
        # Ask whether run.py is still alive. Don't compare os.getppid(): on Windows a venv's python.exe is a
        # launcher that starts the real interpreter, so our parent is the launcher, not run.py.
        try:
            import psutil
            alive = lambda: psutil.pid_exists(int(parent))
        except ImportError:
            alive = (lambda: True) if sys.platform.startswith("win") else (lambda: str(os.getppid()) == parent)

        def watch():
            while True:
                time.sleep(2)
                if not alive():
                    os._exit(0)
        threading.Thread(target=watch, daemon=True).start()
    if os.environ.get("ALTRON_NO_BROWSER") != "1":
        from altron import osys
        threading.Timer(1.5, lambda: osys.open_target("http://127.0.0.1:%d" % PORT)).start()
    uvicorn.run("altron.main:app", host="127.0.0.1", port=PORT, log_level="warning")


def _last_update_file():
    data = Path(os.environ.get("ALTRON_DATA", HERE.parent / "data"))
    return data / "selfdev" / "last_update.json"


def _roll_back():
    """The new version won't start: undo the last self-update."""
    f = _last_update_file()
    try:
        last = json.loads(f.read_text("utf-8"))
    except (OSError, ValueError):
        return False
    if not last.get("pending_check") or not last.get("after"):
        return False
    args = ["git", "revert", "--no-edit"] + (["-m", "1"] if last.get("merge") else []) + [last["after"]]
    ok = subprocess.run(args, cwd=str(HERE.parent), capture_output=True).returncode == 0
    if not ok:
        subprocess.run(["git", "revert", "--abort"], cwd=str(HERE.parent), capture_output=True)
    last.update(pending_check=False, undone=ok, rolled_back=ok)
    f.write_text(json.dumps(last, indent=2), "utf-8")
    print("Zoro: the last self-update wouldn't start, so it was %s." % ("undone" if ok else "NOT undone (git failed)"),
          flush=True)
    return ok


def _clear_pending():
    f = _last_update_file()
    try:
        last = json.loads(f.read_text("utf-8"))
        if last.get("pending_check"):
            last["pending_check"] = False
            f.write_text(json.dumps(last, indent=2), "utf-8")
    except (OSError, ValueError):
        pass


def supervise():
    child = None

    def stop(*_):
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
        sys.exit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    env = dict(os.environ, ALTRON_CHILD="1", ALTRON_SUPERVISOR_PID=str(os.getpid()))
    while True:
        started = time.time()
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve())], env=env, cwd=str(HERE))
        try:
            code = child.wait(timeout=40)
        except subprocess.TimeoutExpired:
            _clear_pending()           # it has been running fine for 40 s: the update is good
            code = child.wait()
        env["ALTRON_NO_BROWSER"] = "1"  # the page is already open; it reloads itself
        if code == RESTART_CODE:
            continue
        if code != 0 and time.time() - started < 40 and _roll_back():
            continue
        sys.exit(code)


if __name__ == "__main__":
    # Windows consoles often use cp1252: printing Hindi or emoji in an error message would crash instead of logging it
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    if os.environ.get("ALTRON_CHILD") == "1":
        serve()
    else:
        supervise()
