"""Whiteboard teaching, personas, sleep, background work, deep research, live screen commentary."""
from .. import bus, config
from . import ToolError, S, N, A, tool

SHAPE = {"type": "object", "description": "One drawing on a 1000x620 board",
         "properties": {
             "shape": {"type": "string", "enum": ["text", "line", "arrow", "rect", "circle", "polygon", "highlight"]},
             "x": {"type": "number"}, "y": {"type": "number"},
             "x2": {"type": "number"}, "y2": {"type": "number"},
             "w": {"type": "number"}, "h": {"type": "number"}, "r": {"type": "number"},
             "points": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}},
             "text": {"type": "string", "description": "For text; may include simple maths like a² + b² = c²"},
             "size": {"type": "number", "description": "Font size, 18-60"},
             "color": {"type": "string", "enum": ["white", "yellow", "cyan", "pink", "green", "orange"]}},
         "required": ["shape"]}

PERSONAS = ["companion", "professional", "venom"]


@tool("whiteboard", "Teach on a full-screen whiteboard. Give steps; each step draws shapes/text and you say "
      "one or two sentences while it appears. Use 3-8 steps. Board is 1000 wide x 620 tall; leave margins.",
      {"title": S("Board title"), "steps": A("Steps", {"type": "object", "properties": {
          "say": {"type": "string", "description": "What to say during this step"},
          "draw": {"type": "array", "items": SHAPE}}, "required": ["say", "draw"]})},
      ["title", "steps"])
def whiteboard(ctx, title, steps):
    if not bus.has_ui():
        raise ToolError("The whiteboard needs the Zoro window open.")
    bus.emit("board", title=title, steps=steps)
    return ("The board is up and I'm narrating the %d steps out loud now. Don't repeat them; just add a "
            "one-line wrap-up or a question to check understanding." % len(steps))


@tool("set_persona", "Switch personality and voice: companion (warm, caring, playful), professional "
      "(crisp and efficient) or venom (dark, witty, savage-but-loyal).",
      {"persona": S("Which", PERSONAS)}, ["persona"])
def set_persona(ctx, persona):
    if persona not in PERSONAS:
        raise ToolError("Choose companion, professional or venom.")
    config.update_settings({"persona": persona})
    bus.emit("persona", persona=persona)
    ctx.persona_changed = persona
    return "Switched to %s." % persona


@tool("go_to_sleep", "Go to sleep (stop listening until the person says the wake word, your name). Use for 'bye', 'so jao'.")
def go_to_sleep(ctx):
    bus.emit("sleep")
    return "Sleeping. Say a short goodbye."


@tool("start_background_task", "Hand off a long job to a background worker so the conversation can carry "
      "on. You'll be told when it's done. Give a complete, self-contained instruction.",
      {"task": S("Full instruction"), "title": S("Short title")}, ["task", "title"])
def start_background_task(ctx, task, title):
    from .. import brain
    tid = brain.start_background(title, task)
    return "Started background job %s (%s). Tell the person you'll let them know when it's done." % (tid, title)


@tool("deep_research", "Research a real question properly in the background: search, read pages, and "
      "write a report with sources. Saves a document and speaks a summary when done.",
      {"question": S("The question")}, ["question"])
def deep_research(ctx, question):
    from .. import brain
    tid = brain.start_background("Research: " + question[:60], question, research=True)
    return "Research job %s started. Tell the person it'll take a few minutes." % tid


@tool("watch_screen", "Watch the screen and comment live out loud (games, matches, videos), or stop. "
      "Each comment looks at a fresh screenshot.",
      {"action": S("start or stop", ["start", "stop"]), "focus": S("What to comment on, e.g. 'BGMI match'"),
       "seconds": N("Seconds between comments, 6-60, default 10"), "minutes": N("Stop after, default 15")},
      ["action"])
def watch_screen(ctx, action, focus="whatever is happening", seconds=10, minutes=15):
    from .. import brain
    if action == "stop":
        brain.stop_watch()
        return "Stopped watching."
    brain.start_watch(focus, max(6, min(60, float(seconds))), max(1, min(60, float(minutes))))
    return "Watching the screen now. Say 'stop watching' to stop."
