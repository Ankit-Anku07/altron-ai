"""System & settings: apps, volume, brightness, battery, lock, Wi-Fi, notifications."""
import datetime as dt
import plistlib
import re
import sqlite3
from pathlib import Path

from .. import mac
from . import ToolError, S, N, B, tool

APP_ALIASES = {
    "chrome": "Google Chrome", "brave": "Brave Browser", "browser": "Safari",
    "vs code": "Visual Studio Code", "vscode": "Visual Studio Code", "code": "Visual Studio Code",
    "terminal": "Terminal", "settings": "System Settings", "system settings": "System Settings",
    "whatsapp": "WhatsApp", "music": "Music", "notes": "Notes", "calculator": "Calculator",
    "finder": "Finder", "mail": "Mail", "calendar": "Calendar", "photos": "Photos",
    "facetime": "FaceTime", "messages": "Messages", "spotify": "Spotify", "vlc": "VLC",
    "word": "Microsoft Word", "excel": "Microsoft Excel", "powerpoint": "Microsoft PowerPoint",
}

WEB_APPS = {
    "youtube": "https://www.youtube.com", "instagram": "https://www.instagram.com",
    "gmail": "https://mail.google.com", "facebook": "https://www.facebook.com",
    "twitter": "https://x.com", "x": "https://x.com", "linkedin": "https://www.linkedin.com",
    "netflix": "https://www.netflix.com", "chatgpt": "https://chatgpt.com",
    "github": "https://github.com", "google": "https://www.google.com",
    "maps": "https://maps.google.com", "amazon": "https://www.amazon.in",
    "flipkart": "https://www.flipkart.com", "reels": "https://www.instagram.com/reels/",
    "spotify web": "https://open.spotify.com", "whatsapp web": "https://web.whatsapp.com",
}


def installed_apps():
    names = set()
    for base in ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                 str(Path.home() / "Applications")]:
        p = Path(base)
        if p.exists():
            for a in p.glob("*.app"):
                names.add(a.stem)
    return names


def resolve_app(name):
    key = name.strip().lower()
    apps = installed_apps()
    alias = APP_ALIASES.get(key)
    if alias and alias in apps:
        return alias
    for a in apps:
        if a.lower() == key:
            return a
    for a in sorted(apps, key=len):
        if key in a.lower():
            return a
    return None


@tool("open_app", "Open an app on this Mac, or a website by its name (YouTube, Instagram, Gmail...).",
      {"name": S("App or site name, e.g. 'WhatsApp', 'Instagram', 'VS Code'")}, ["name"])
def open_app(ctx, name):
    app = resolve_app(name)
    if app:
        mac.run(["open", "-a", app])
        return "Opened %s." % app
    url = WEB_APPS.get(name.strip().lower())
    if url:
        mac.open_target(url)
        return "Opened %s in the browser." % name
    raise ToolError("No app called %s is installed. Try open_url for a website." % name)


@tool("quit_app", "Quit (close) an app.", {"name": S("App name")}, ["name"])
def quit_app(ctx, name):
    app = resolve_app(name) or name
    mac.osa("tell application %s to quit" % mac.q(app))
    return "Closed %s." % app


@tool("open_url", "Open a web address in the default browser.", {"url": S("Full https URL")}, ["url"])
def open_url(ctx, url):
    if not re.match(r"^https?://", url):
        url = "https://" + url
    mac.open_target(url)
    return "Opened %s." % url


@tool("set_volume", "Set or change the speaker volume, or mute/unmute ('silent mode').",
      {"level": N("0-100 to set exactly"), "change": N("Relative change like +10 or -10"),
       "mute": B("true to mute, false to unmute")})
def set_volume(ctx, level=None, change=None, mute=None):
    if mute is not None:
        mac.osa("set volume %s output muted" % ("with" if mute else "without"))
        return "Muted." if mute else "Unmuted."
    cur = int(mac.osa("output volume of (get volume settings)") or 50)
    if level is None:
        level = cur + (change if change is not None else 10)
    level = max(0, min(100, int(level)))
    mac.osa("set volume output volume %d" % level)
    mac.osa("set volume without output muted")
    return "Volume is %d%%." % level


@tool("set_brightness", "Make the screen brighter or dimmer.",
      {"direction": S("up or down", ["up", "down"]), "steps": N("How many steps, 1-16 (default 2)")},
      ["direction"])
def set_brightness(ctx, direction, steps=2):
    key = "brightness_up" if direction == "up" else "brightness_down"
    for _ in range(max(1, min(16, int(steps)))):
        mac.keystroke(key)
    return "Brightness %s." % direction


@tool("battery_status", "Battery level and whether it's charging.")
def battery_status(ctx):
    out = mac.run(["pmset", "-g", "batt"])
    m = re.search(r"(\d+)%;\s*([^;]+);\s*([^\n]*)", out)
    if not m:
        return out
    return "Battery %s%%, %s, %s." % (m.group(1), m.group(2).strip(), m.group(3).split("present")[0].strip())


@tool("lock_screen", "Lock the Mac.")
def lock_screen(ctx):
    mac.osa('tell application "System Events" to keystroke "q" using {control down, command down}')
    return "Locked."


@tool("wifi", "Turn Wi-Fi on or off.", {"on": B("true for on")}, ["on"], risk="confirm",
      confirm_text=lambda a: "Turn Wi-Fi %s?" % ("on" if a.get("on") else "off"))
def wifi(ctx, on):
    dev = "en0"
    try:
        out = mac.run(["networksetup", "-listallhardwareports"])
        m = re.search(r"Hardware Port: Wi-Fi\nDevice: (\w+)", out)
        if m:
            dev = m.group(1)
    except Exception:
        pass
    mac.run(["networksetup", "-setairportpower", dev, "on" if on else "off"])
    return "Wi-Fi %s." % ("on" if on else "off")


@tool("dark_mode", "Switch the Mac's dark mode.", {"on": B("true for dark, false for light")}, ["on"])
def dark_mode(ctx, on):
    mac.osa('tell application "System Events" to tell appearance preferences to set dark mode to %s'
            % ("true" if on else "false"))
    return "Dark mode %s." % ("on" if on else "off")


@tool("power", "Sleep, restart or shut down the Mac.",
      {"action": S("What to do", ["sleep", "restart", "shutdown"])}, ["action"], risk="confirm",
      confirm_text=lambda a: "%s the Mac now?" % a.get("action", "").capitalize())
def power(ctx, action):
    cmd = {"sleep": "sleep", "restart": "restart", "shutdown": "shut down"}[action]
    mac.osa('tell application "System Events" to %s' % cmd)
    return "Okay."


@tool("system_info", "Current date and time, the Mac's name, disk space and memory.")
def system_info(ctx):
    now = dt.datetime.now().strftime("%A %d %B %Y, %I:%M %p")
    disk = mac.run(["df", "-h", "/"]).splitlines()[-1].split()
    return "It's %s. Disk: %s free of %s." % (now, disk[3], disk[1])


@tool("read_notifications", "Read recent notifications from all apps (needs Full Disk Access).",
      {"limit": N("How many, default 8")})
def read_notifications(ctx, limit=8):
    candidates = [
        Path.home() / "Library/Group Containers/group.com.apple.usernoted/db2/db",
    ]
    try:
        tmpdir = mac.run(["getconf", "DARWIN_USER_DIR"])
        candidates.append(Path(tmpdir) / "com.apple.notificationcenter/db2/db")
    except Exception:
        pass
    path = next((p for p in candidates if p.exists()), None)
    if not path:
        raise ToolError("Couldn't find the notification database on this Mac.")
    try:
        con = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
        rows = con.execute(
            "SELECT app.identifier, record.data FROM record JOIN app ON app.app_id = record.app_id "
            "ORDER BY record.delivered_date DESC LIMIT ?", (int(limit),)).fetchall()
        con.close()
    except sqlite3.Error:
        raise ToolError("macOS blocked reading notifications. Give your Terminal (or the app running "
                        "Altron) Full Disk Access in System Settings > Privacy & Security, then restart Altron.")
    out = []
    for ident, blob in rows:
        try:
            req = plistlib.loads(blob).get("req", {})
        except Exception:
            continue
        app = ident.split(".")[-1].replace("-", " ").title()
        parts = [req.get("titl"), req.get("subt"), req.get("body")]
        out.append("%s: %s" % (app, " - ".join(p for p in parts if p)))
    return "\n".join(out) or "No notifications."
