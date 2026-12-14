"""System & settings (macOS, Windows, Linux): apps, volume, brightness, battery, lock, Wi-Fi, notifications."""
import datetime as dt
import plistlib
import re
import sqlite3
from pathlib import Path

from .. import osys
from . import ToolError, S, N, B, tool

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
    return set(osys.installed_apps())


def resolve_app(name):
    return osys.resolve_app(name)


@tool("open_app", "Open an app on this %s, or a website by its name (YouTube, Instagram, Gmail...)." % osys.MACHINE,
      {"name": S("App or site name, e.g. 'WhatsApp', 'Instagram', 'VS Code'")}, ["name"])
def open_app(ctx, name):
    app = resolve_app(name)
    if app:
        osys.launch_app(app)
        return "Opened %s." % app
    url = WEB_APPS.get(name.strip().lower())
    if url:
        osys.open_target(url)
        return "Opened %s in the browser." % name
    raise ToolError("No app called %s is installed. Try open_url for a website." % name)


@tool("quit_app", "Quit (close) an app.", {"name": S("App name")}, ["name"])
def quit_app(ctx, name):
    app = resolve_app(name) or name
    osys.quit_app(app)
    return "Closed %s." % app


@tool("open_url", "Open a web address in the default browser.", {"url": S("Full https URL")}, ["url"])
def open_url(ctx, url):
    if not re.match(r"^https?://", url):
        url = "https://" + url
    osys.open_target(url)
    return "Opened %s." % url


@tool("set_volume", "Set or change the speaker volume, or mute/unmute ('silent mode').",
      {"level": N("0-100 to set exactly"), "change": N("Relative change like +10 or -10"),
       "mute": B("true to mute, false to unmute")})
def set_volume(ctx, level=None, change=None, mute=None):
    if mute is not None:
        osys.set_mute(bool(mute))
        return "Muted." if mute else "Unmuted."
    if level is None:
        level = osys.get_volume() + (change if change is not None else 10)
    return "Volume is %d%%." % osys.set_volume(level)


@tool("set_brightness", "Make the screen brighter or dimmer.",
      {"direction": S("up or down", ["up", "down"]), "steps": N("How many steps, 1-16 (default 2)")},
      ["direction"])
def set_brightness(ctx, direction, steps=2):
    osys.change_brightness(direction == "up", max(1, min(16, int(steps))))
    return "Brightness %s." % direction


def battery_text():
    b = osys.battery()
    if not b:
        return "This computer has no battery (it's plugged in)."
    left = ""
    if b.get("mins_left") and not b["charging"]:
        left = ", about %d:%02d left" % divmod(b["mins_left"], 60)
    return "Battery %d%%, %s%s." % (b["pct"], "charging" if b["charging"] else "on battery", left)


@tool("battery_status", "Battery level and whether it's charging.")
def battery_status(ctx):
    return battery_text()


@tool("lock_screen", "Lock the %s." % osys.MACHINE)
def lock_screen(ctx):
    osys.lock_screen()
    return "Locked."


@tool("wifi", "Turn Wi-Fi on or off.", {"on": B("true for on")}, ["on"], risk="confirm",
      confirm_text=lambda a: "Turn Wi-Fi %s?" % ("on" if a.get("on") else "off"))
def wifi(ctx, on):
    osys.set_wifi(bool(on))
    return "Wi-Fi %s." % ("on" if on else "off")


@tool("dark_mode", "Switch the %s's dark mode." % osys.MACHINE, {"on": B("true for dark, false for light")}, ["on"])
def dark_mode(ctx, on):
    osys.set_dark_mode(bool(on))
    return "Dark mode %s." % ("on" if on else "off")


@tool("power", "Sleep, restart or shut down the %s." % osys.MACHINE,
      {"action": S("What to do", ["sleep", "restart", "shutdown"])}, ["action"], risk="confirm",
      confirm_text=lambda a: "%s the %s now?" % (a.get("action", "").capitalize(), osys.MACHINE))
def power(ctx, action):
    osys.power(action)
    return "Okay."


@tool("system_info", "Current date and time, the %s's name, disk space and memory." % osys.MACHINE)
def system_info(ctx):
    now = dt.datetime.now().strftime("%A %d %B %Y, %I:%M %p")
    free, total = osys.disk_free()
    return "It's %s. Disk: %s free of %s." % (now, free, total)


@tool("read_notifications", "Read recent notifications from all apps (needs Full Disk Access).",
      {"limit": N("How many, default 8")})
def read_notifications(ctx, limit=8):
    if not osys.IS_MAC:
        raise ToolError("Reading other apps' notifications only works on a Mac. On %s, I can't see them." % osys.OS_NAME)
    candidates = [
        Path.home() / "Library/Group Containers/group.com.apple.usernoted/db2/db",
    ]
    try:
        tmpdir = osys.run(["getconf", "DARWIN_USER_DIR"])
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
