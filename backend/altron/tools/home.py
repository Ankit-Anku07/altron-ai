"""Smart home through Home Assistant (lights, fans, plugs).

Set HA_URL and HA_TOKEN (a long-lived access token) in backend/.env.
"""
import difflib

import httpx

from .. import config
from . import ToolError, S, tool

DOMAINS = ("light", "switch", "fan", "climate", "media_player", "cover", "scene")


def _ha():
    if not (config.HA_URL and config.HA_TOKEN):
        raise ToolError("Smart home isn't connected. Add HA_URL and HA_TOKEN for your Home Assistant to "
                        "backend/.env and restart Altron.")
    return {"Authorization": "Bearer " + config.HA_TOKEN}


def devices():
    r = httpx.get(config.HA_URL + "/api/states", headers=_ha(), timeout=10)
    r.raise_for_status()
    out = []
    for s in r.json():
        dom = s["entity_id"].split(".")[0]
        if dom in DOMAINS:
            out.append({"id": s["entity_id"], "name": s["attributes"].get("friendly_name", s["entity_id"]),
                        "state": s["state"]})
    return out


@tool("smart_home_devices", "List smart-home devices and whether they're on.")
def smart_home_devices(ctx):
    d = devices()
    return "\n".join("%s (%s): %s" % (x["name"], x["id"], x["state"]) for x in d) or "No devices."


@tool("smart_home", "Switch a light, fan, plug or scene on/off.",
      {"device": S("Device name like 'bedroom light'"), "action": S("Action", ["on", "off", "toggle"])},
      ["device", "action"])
def smart_home(ctx, device, action):
    d = devices()
    names = {x["name"].lower(): x for x in d}
    hit = names.get(device.lower())
    if not hit:
        close = difflib.get_close_matches(device.lower(), list(names), n=1, cutoff=0.4)
        if not close:
            raise ToolError("No device like %s. I have: %s" % (device, ", ".join(x["name"] for x in d)))
        hit = names[close[0]]
    dom = hit["id"].split(".")[0]
    svc = "turn_on" if dom == "scene" else {"on": "turn_on", "off": "turn_off", "toggle": "toggle"}[action]
    r = httpx.post("%s/api/services/%s/%s" % (config.HA_URL, dom, svc), headers=_ha(),
                   json={"entity_id": hit["id"]}, timeout=10)
    r.raise_for_status()
    return "%s is %s." % (hit["name"], "switched" if action == "toggle" else action)
