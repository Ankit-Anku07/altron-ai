"""Tool registry. Each tool has a JSON schema for Claude and a risk level.

risk:
  safe     - runs straight away
  confirm  - Zoro asks you (on screen and by voice) before it runs
  control  - needs "Screen control" switched on in settings
  shell    - needs "Terminal commands" switched on, and also asks every time
"""
import traceback

TOOLS = {}


class ToolError(Exception):
    pass


def tool(name, description, params=None, required=None, risk="safe", confirm_text=None):
    def deco(fn):
        TOOLS[name] = {
            "name": name,
            "description": description,
            "schema": {
                "type": "object",
                "properties": params or {},
                "required": required or [],
            },
            "risk": risk,
            "confirm_text": confirm_text,
            "fn": fn,
        }
        return fn
    return deco


def S(desc, enum=None):
    d = {"type": "string", "description": desc}
    if enum:
        d["enum"] = enum
    return d


def N(desc):
    return {"type": "number", "description": desc}


def B(desc):
    return {"type": "boolean", "description": desc}


def A(desc, items):
    return {"type": "array", "description": desc, "items": items}


def claude_tools():
    return [
        {"name": t["name"], "description": t["description"], "input_schema": t["schema"]}
        for t in TOOLS.values()
    ]


def describe_call(name, args):
    t = TOOLS.get(name)
    if t and t["confirm_text"]:
        try:
            return t["confirm_text"](args)
        except Exception:
            pass
    pretty = ", ".join("%s: %s" % (k, str(v)[:80]) for k, v in args.items())
    return "%s (%s)" % (name.replace("_", " "), pretty)


def run(name, args, ctx):
    """Run a tool. Returns str, or a list of content blocks (text/image)."""
    t = TOOLS.get(name)
    if not t:
        raise ToolError("Unknown tool %s" % name)
    try:
        return t["fn"](ctx=ctx, **args)
    except ToolError:
        raise
    except TypeError as e:
        raise ToolError("Bad arguments for %s: %s" % (name, e))
    except Exception as e:
        traceback.print_exc()
        raise ToolError("%s failed: %s" % (name, e))


def load_all():
    # Importing registers the tools.
    from . import system, control, comms, media, schedule, files, web, coding, home, memory, studio, learning, friends, skills  # noqa: F401
