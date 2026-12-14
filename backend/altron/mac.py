"""Small helpers around macOS command-line tools."""
import json
import os
import subprocess
import sys

IS_MAC = sys.platform == "darwin"


def run(cmd, timeout=20, input_text=None):
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=input_text)
    if p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout or "command failed").strip()[:400])
    return p.stdout.strip()


def osa(script, timeout=20):
    """Run AppleScript. The script goes in on stdin, never through a shell."""
    return run(["osascript", "-"], timeout=timeout, input_text=script)


def jxa(script, timeout=20):
    return run(["osascript", "-l", "JavaScript", "-"], timeout=timeout, input_text=script)


def q(s):
    """Quote a Python string as an AppleScript string literal."""
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def js(s):
    return json.dumps(str(s))


def browser_app():
    """Browser Altron uses for web links: ALTRON_BROWSER, else Brave if installed, else the Mac default."""
    name = os.environ.get("ALTRON_BROWSER", "Brave Browser").strip()
    if name.lower() in ("", "default", "system"):
        return None
    if os.path.isdir("/Applications/%s.app" % name) or os.path.isdir(os.path.expanduser("~/Applications/%s.app" % name)):
        return name
    return None


def open_target(target, app=None):
    cmd = ["open"]
    t = str(target).lower()
    if not app and (t.startswith(("http://", "https://")) or t.endswith((".html", ".htm"))):
        app = browser_app()
    if app:
        cmd += ["-a", app]
    cmd.append(target)
    return run(cmd)


def notify(title, text):
    try:
        osa("display notification %s with title %s sound name \"Glass\"" % (q(text[:200]), q(title)))
    except Exception:
        pass


def say(text, voice=None, rate=None):
    cmd = ["say"]
    if voice:
        cmd += ["-v", voice]
    if rate:
        cmd += ["-r", str(int(rate))]
    cmd.append(text[:600])
    subprocess.Popen(cmd)


def keystroke(key, modifiers=()):
    """Press a key through System Events (needs Accessibility permission)."""
    mods = ""
    if modifiers:
        mods = " using {%s}" % ", ".join("%s down" % m for m in modifiers)
    if len(key) == 1:
        osa('tell application "System Events" to keystroke %s%s' % (q(key), mods))
    else:
        codes = {"return": 36, "enter": 36, "tab": 48, "space": 49, "escape": 53,
                 "left": 123, "right": 124, "down": 125, "up": 126,
                 "brightness_up": 144, "brightness_down": 145}
        osa('tell application "System Events" to key code %d%s' % (codes[key], mods))
