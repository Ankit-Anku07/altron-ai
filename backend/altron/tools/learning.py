"""Getting better over time.

1. Lessons: when the person corrects Altron (or taps 👎 and says what was wrong), a short rule is saved and
   added to every future system prompt, so the same mistake isn't made twice.
2. Self-improvement: Altron can write a change to its own code in a separate copy, test it, and show the
   person the exact changes. Nothing is applied until the person presses Apply in the app.
"""
import datetime as dt
import uuid

from .. import bus, config
from . import ToolError, S, B, tool

MAX_LESSONS = 60


def lessons():
    return config.load_json("lessons.json", [])


def lessons_text():
    ls = lessons()
    if not ls:
        return "None yet."
    return "\n".join("- %s" % x["lesson"] for x in ls[-40:])


def add_lesson(text, source="said"):
    text = " ".join(str(text).split())[:300]
    if len(text) < 4:
        raise ToolError("That lesson is too short.")
    ls = lessons()
    if any(x["lesson"].lower() == text.lower() for x in ls):
        return False
    ls.append({"id": uuid.uuid4().hex[:6], "lesson": text, "source": source, "at": dt.date.today().isoformat()})
    config.save_json("lessons.json", ls[-MAX_LESSONS:])
    bus.emit("memory_changed")
    return True


def delete_lesson(lid):
    ls = lessons()
    keep = [x for x in ls if x["id"] != lid]
    config.save_json("lessons.json", keep)
    bus.emit("memory_changed")
    return len(ls) != len(keep)


def record_feedback(good, asked, reply, note=""):
    """👍 / 👎 on a reply. A 👎 with a note becomes a lesson."""
    fb = config.load_json("feedback.json", [])
    fb.append({"good": bool(good), "asked": str(asked)[:300], "reply": str(reply)[:500], "note": str(note)[:300],
               "at": dt.datetime.now().isoformat(timespec="seconds")})
    config.save_json("feedback.json", fb[-200:])
    if not good and note.strip():
        about = (" (when asked: \"%s\")" % " ".join(str(asked).split())[:80]) if asked else ""
        add_lesson(note.strip().rstrip(".") + about, source="👎")
        return "lesson"
    return "saved"


@tool("learn_lesson", "Save a lesson so you never repeat a mistake. Call it whenever the person corrects you, says "
      "you did something wrong, or tells you how to do it next time. Write ONE short, general rule in English, "
      "e.g. 'When asked to play a song, use YouTube, not Spotify' or 'Keep replies under two sentences'.",
      {"lesson": S("The rule to follow from now on")}, ["lesson"])
def learn_lesson(ctx, lesson):
    return "Learned. I'll do it that way from now on." if add_lesson(lesson) else "I already know that one."


@tool("list_lessons", "List the lessons you've learned from the person's corrections.")
def list_lessons(ctx):
    ls = lessons()
    return "\n".join("[%s] %s" % (x["id"], x["lesson"]) for x in ls) or "No lessons yet."


@tool("forget_lesson", "Remove a learned lesson. Give its id from list_lessons, or words from it.",
      {"about": S("Lesson id or words in it")}, ["about"])
def forget_lesson(ctx, about):
    ls = lessons()
    keep = [x for x in ls if x["id"] != about and about.lower() not in x["lesson"].lower()]
    if len(keep) == len(ls):
        raise ToolError("No lesson matches %s." % about)
    config.save_json("lessons.json", keep)
    bus.emit("memory_changed")
    return "Removed %d lesson(s)." % (len(ls) - len(keep))


# ---- changing its own code -------------------------------------------------------------------

@tool("improve_self", "Add a feature to yourself or fix a bug in your own code (Altron's source). Use it when the "
      "person asks you to improve yourself, learn a new skill that needs code, or fix something about how you "
      "work. It runs in the background: writes the change in a separate copy, tests it, then shows the person "
      "the exact changes to approve. Nothing changes until they press Apply. Give a complete, specific request.",
      {"request": S("What to add or fix, in detail")}, ["request"], risk="confirm",
      confirm_text=lambda a: "Write a change to my own code? I'll test it and show you every change before "
                             "anything is applied.\nRequest: %s" % a.get("request", "")[:200])
def improve_self(ctx, request):
    from .. import selfdev
    pid = selfdev.start(request)
    return ("Self-improvement %s started in the background. Tell the person you're working on it and will show "
            "the changes for approval when it's tested." % pid)


@tool("self_improvement_status", "What happened to your recent self-improvements (working, ready to review, "
      "applied, failed).")
def self_improvement_status(ctx):
    from .. import selfdev
    ps = selfdev.proposals()[-5:]
    if not ps:
        return "No self-improvements yet."
    return "\n".join("%s: %s (%s)%s" % (p["id"], p["request"][:80], p["state"],
                                         " - " + p["note"][:160] if p.get("note") else "") for p in ps)


@tool("undo_self_update", "Undo the last change you applied to your own code, then restart.",
      risk="confirm", confirm_text=lambda a: "Undo my last code update and restart?")
def undo_self_update(ctx):
    from .. import selfdev
    return selfdev.undo_last()
