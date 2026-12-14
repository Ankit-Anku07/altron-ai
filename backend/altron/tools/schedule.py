"""Alarms, timers, reminders (one-off or repeating), calendar events, scheduled routines."""
import datetime as dt
import re
import threading
import time
import uuid

from .. import bus, config, osys
from . import ToolError, S, N, tool

FILE = "reminders.json"
REPEATS = ["none", "daily", "weekdays", "weekly", "hourly"]


def items():
    return config.load_json(FILE, [])


def _save(lst):
    config.save_json(FILE, lst)


def parse_when(when):
    try:
        t = dt.datetime.fromisoformat(when.strip().replace("Z", ""))
    except ValueError:
        raise ToolError("Give the time as ISO like 2026-12-14T07:00:00")
    if t.tzinfo:
        t = t.astimezone().replace(tzinfo=None)
    return t


def add_item(kind, text, due, repeat="none", every_minutes=None, macro=None):
    if repeat not in REPEATS:
        repeat = "none"
    item = {"id": uuid.uuid4().hex[:8], "kind": kind, "text": text, "due": due.isoformat(timespec="seconds"),
            "repeat": repeat, "every_minutes": every_minutes, "macro": macro}
    lst = items()
    lst.append(item)
    _save(lst)
    bus.emit("reminders_changed")
    return item


def nice(t):
    now = dt.datetime.now()
    day = "today" if t.date() == now.date() else (
        "tomorrow" if t.date() == (now + dt.timedelta(days=1)).date() else t.strftime("%a %d %b"))
    return "%s %s" % (t.strftime("%I:%M %p").lstrip("0"), day)


def next_due(item):
    t = dt.datetime.fromisoformat(item["due"])
    now = dt.datetime.now()
    if item.get("every_minutes"):
        step = dt.timedelta(minutes=max(1, int(item["every_minutes"])))
    elif item["repeat"] == "hourly":
        step = dt.timedelta(hours=1)
    elif item["repeat"] == "weekly":
        step = dt.timedelta(days=7)
    elif item["repeat"] in ("daily", "weekdays"):
        step = dt.timedelta(days=1)
    else:
        return None
    while t <= now:
        t += step
        while item["repeat"] == "weekdays" and t.weekday() >= 5:
            t += dt.timedelta(days=1)
    return t


@tool("set_alarm", "Set an alarm. It rings and speaks at the time.",
      {"time": S("Local time as ISO, e.g. 2026-12-14T07:00:00"), "label": S("Optional label"),
       "repeat": S("Repeat", REPEATS)}, ["time"])
def set_alarm(ctx, time, label="Alarm", repeat="none"):
    t = parse_when(time)
    if t <= dt.datetime.now() and repeat == "none":
        t += dt.timedelta(days=1)
    add_item("alarm", label or "Alarm", t, repeat)
    return "Alarm set for %s%s." % (nice(t), "" if repeat == "none" else ", " + repeat)


@tool("set_timer", "Start a countdown timer.", {"minutes": N("Length in minutes (can be decimal)"),
      "label": S("Optional label")}, ["minutes"])
def set_timer(ctx, minutes, label="Timer"):
    t = dt.datetime.now() + dt.timedelta(seconds=float(minutes) * 60)
    add_item("timer", label or "Timer", t)
    return "Timer for %s minutes started." % (int(minutes) if float(minutes).is_integer() else minutes)


@tool("set_reminder", "Spoken reminder at a time, once or repeating ('every weekday at 9', 'every 2 hours').",
      {"text": S("What to remind about"), "time": S("First time, ISO local"),
       "repeat": S("Repeat", REPEATS), "every_minutes": N("Repeat every N minutes instead")},
      ["text", "time"])
def set_reminder(ctx, text, time, repeat="none", every_minutes=None):
    t = parse_when(time)
    add_item("reminder", text, t, repeat, every_minutes)
    rep = ""
    if every_minutes:
        rep = ", every %d minutes" % int(every_minutes)
    elif repeat != "none":
        rep = ", " + repeat
    return "I'll remind you to %s at %s%s." % (text, nice(t), rep)


@tool("schedule_routine", "Run a saved routine (macro) automatically at a time, e.g. every weekday at 8.",
      {"macro": S("Routine name"), "time": S("First run, ISO local"), "repeat": S("Repeat", REPEATS)},
      ["macro", "time"])
def schedule_routine(ctx, macro, time, repeat="daily"):
    if macro.lower() not in {k.lower() for k in config.load_json("macros.json", {})}:
        raise ToolError("There's no routine called %s yet." % macro)
    t = parse_when(time)
    add_item("routine", "Run %s" % macro, t, repeat, macro=macro)
    return "%s will run at %s, %s." % (macro, nice(t), repeat)


@tool("list_reminders", "List alarms, timers, reminders and scheduled routines.")
def list_reminders(ctx):
    lst = sorted(items(), key=lambda i: i["due"])
    if not lst:
        return "Nothing set."
    return "\n".join("[%s] %s: %s at %s%s" % (i["id"], i["kind"], i["text"], nice(dt.datetime.fromisoformat(i["due"])),
                                              "" if i["repeat"] == "none" else " (" + i["repeat"] + ")") for i in lst)


@tool("cancel_reminder", "Cancel an alarm/timer/reminder by id, or 'all'.", {"id": S("id from list_reminders, or 'all'")},
      ["id"])
def cancel_reminder(ctx, id):
    lst = items()
    keep = [] if id == "all" else [i for i in lst if i["id"] != id]
    if len(keep) == len(lst):
        raise ToolError("No item with id %s." % id)
    _save(keep)
    bus.emit("reminders_changed")
    return "Cancelled."


@tool("calendar_event", "Add an event to the calendar app" + (" (Mac Calendar)." if osys.IS_MAC else " (opens it to save)."),
      {"title": S("Title"), "start": S("ISO local start"), "minutes": N("Length, default 60"),
       "location": S("Optional place")}, ["title", "start"])
def calendar_event(ctx, title, start, minutes=60, location=""):
    t = parse_when(start)
    if not osys.IS_MAC:
        return _ics_event(title, t, int(minutes), location)
    script = """
set s to current date
set year of s to %d
set month of s to %d
set day of s to %d
set hours of s to %d
set minutes of s to %d
set seconds of s to 0
tell application "Calendar"
  set cal to first calendar whose writable is true
  make new event at end of events of cal with properties {summary:%s, start date:s, end date:(s + %d * minutes), location:%s}
end tell""" % (t.year, t.month, t.day, t.hour, t.minute, osys.q(title), int(minutes), osys.q(location))
    osys.osa(script, timeout=30)
    return "Added \"%s\" to your calendar for %s." % (title, nice(t))


def _ics_event(title, t, minutes, location):
    """Windows/Linux: write a standard .ics file and open it; Outlook/Calendar shows it ready to save."""
    def esc(x):
        return str(x).replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")
    fmt = "%Y%m%dT%H%M%S"
    end = t + dt.timedelta(minutes=minutes)
    body = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Altron//EN", "BEGIN:VEVENT",
                         "UID:%s@altron" % int(time.time() * 1000), "DTSTAMP:%s" % dt.datetime.now().strftime(fmt),
                         "DTSTART:%s" % t.strftime(fmt), "DTEND:%s" % end.strftime(fmt), "SUMMARY:%s" % esc(title),
                         "LOCATION:%s" % esc(location), "END:VEVENT", "END:VCALENDAR", ""])
    folder = config.OUTPUT_DIR / "Calendar"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / ("%s %s.ics" % (t.strftime("%Y-%m-%d %H%M"), re.sub(r"[^\w\- ]+", "", title)[:40] or "event"))
    path.write_text(body, "utf-8")
    osys.open_target(path)
    return "Opened \"%s\" for %s in your calendar app. Press Save there to add it." % (title, nice(t))


# ---- the clock ---------------------------------------------------------------

def _fire(item):
    kind = item["kind"]
    if kind == "routine":
        from .. import brain
        bus.speak("Starting your routine: %s" % item["macro"])
        threading.Thread(target=brain.run_macro_background, args=(item["macro"],), daemon=True).start()
        return
    msg = {"alarm": "Alarm: %s", "timer": "%s is done!", "reminder": "Reminder: %s"}[kind] % item["text"]
    if bus.has_ui():
        bus.emit("alarm", kind=kind, text=msg, id=item["id"])
    else:
        osys.notify("Altron", msg)
        osys.say(msg)


def _tick():
    while True:
        try:
            now = dt.datetime.now()
            lst = items()
            changed = False
            keep = []
            for i in lst:
                if dt.datetime.fromisoformat(i["due"]) <= now:
                    changed = True
                    _fire(i)
                    nxt = next_due(i)
                    if nxt:
                        i["due"] = nxt.isoformat(timespec="seconds")
                        keep.append(i)
                else:
                    keep.append(i)
            if changed:
                _save(keep)
                bus.emit("reminders_changed")
        except Exception as e:  # keep the clock alive
            print("scheduler:", e)
        time.sleep(2)


_started = False


def start_clock():
    global _started
    if not _started:
        _started = True
        threading.Thread(target=_tick, daemon=True).start()
