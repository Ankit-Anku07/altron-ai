"""Calls & SMS (through your iPhone), WhatsApp, email and contacts.

Calls and SMS from a Mac go through iPhone Continuity: the iPhone must be
signed in to the same Apple ID and "Calls on other devices" / "Text message
forwarding" must be on. Sending anything always asks you first.
"""
import re
import time
import urllib.parse

from .. import config, mac
from . import ToolError, S, tool


def norm_phone(p):
    digits = re.sub(r"[^\d+]", "", p or "")
    if not digits:
        return ""
    if digits.startswith("+"):
        return digits
    if digits.startswith("00"):
        return "+" + digits[2:]
    if len(digits) == 10:
        return "+91" + digits
    if len(digits) == 12 and digits.startswith("91"):
        return "+" + digits
    return digits


def my_contacts():
    return config.load_json("contacts.json", {})


def mac_contacts(query):
    script = """
const C = Application('Contacts');
const ps = C.people.whose({name: {_contains: %s}})();
JSON.stringify(ps.slice(0, 5).map(p => ({name: p.name(),
  phones: p.phones().map(x => x.value()), emails: p.emails().map(x => x.value())})));
""" % mac.js(query)
    try:
        import json
        return json.loads(mac.jxa(script, timeout=25) or "[]")
    except Exception:
        return []


def find_contact(name):
    """Altron's own contacts first, then the Mac's Contacts app."""
    key = name.strip().lower()
    mine = my_contacts()
    for n, info in mine.items():
        if n.lower() == key or key in [a.lower() for a in info.get("aliases", [])]:
            return {"name": n, "phones": [info["phone"]], "emails": [info.get("email")] if info.get("email") else []}
    for n, info in mine.items():
        if key in n.lower():
            return {"name": n, "phones": [info["phone"]], "emails": [info.get("email")] if info.get("email") else []}
    found = mac_contacts(name)
    return found[0] if found else None


def resolve_number(who):
    if re.search(r"\d{6,}", who):
        return who, norm_phone(who)
    c = find_contact(who)
    if not c or not c.get("phones"):
        raise ToolError("I don't have a number for %s. Ask for it and save it with save_contact." % who)
    return c["name"], norm_phone(c["phones"][0])


@tool("find_contact", "Look up a person's phone/email in Altron's contacts and the Mac's Contacts app.",
      {"name": S("Name or relation like 'Mom'")}, ["name"])
def find_contact_tool(ctx, name):
    c = find_contact(name)
    if not c:
        return "No contact found for %s." % name
    return "%s: phones %s; emails %s" % (c["name"], ", ".join(c["phones"]) or "none", ", ".join(c["emails"]) or "none")


@tool("save_contact", "Save or update a contact in Altron (e.g. 'Mom' with a number).",
      {"name": S("Name"), "phone": S("Phone number"), "email": S("Email (optional)"),
       "aliases": {"type": "array", "items": {"type": "string"}, "description": "Other names, e.g. ['Mummy','Maa']"}},
      ["name", "phone"])
def save_contact(ctx, name, phone, email="", aliases=None):
    c = my_contacts()
    c[name] = {"phone": norm_phone(phone), "email": email, "aliases": aliases or []}
    config.save_json("contacts.json", c)
    return "Saved %s (%s)." % (name, norm_phone(phone))


@tool("phone_call", "Call someone through the iPhone linked to this Mac (or FaceTime audio).",
      {"who": S("Name or number"), "facetime": {"type": "boolean", "description": "FaceTime audio instead of a phone call"}},
      ["who"], risk="confirm",
      confirm_text=lambda a: "Call %s%s?" % (a.get("who"), " on FaceTime" if a.get("facetime") else ""))
def phone_call(ctx, who, facetime=False):
    name, num = resolve_number(who)
    scheme = "facetime-audio://" if facetime else "tel://"
    mac.open_target(scheme + num)
    time.sleep(1.5)
    return "Calling %s (%s). If a Call button shows up, the Mac is waiting for you to press it." % (name, num)


@tool("send_sms", "Send an iMessage/SMS through the Messages app.",
      {"who": S("Name or number"), "text": S("Message")}, ["who", "text"], risk="confirm",
      confirm_text=lambda a: 'Text %s: "%s"?' % (a.get("who"), a.get("text")))
def send_sms(ctx, who, text):
    name, num = resolve_number(who)
    script = """
tell application "Messages"
  set svc to 1st account whose service type = iMessage
  send %s to participant %s of svc
end tell""" % (mac.q(text), mac.q(num))
    try:
        mac.osa(script)
    except RuntimeError:
        script = script.replace("iMessage", "SMS")
        mac.osa(script)
    return "Sent to %s." % name


@tool("whatsapp_message", "Send a WhatsApp message (WhatsApp desktop app).",
      {"who": S("Name or number"), "text": S("Message")}, ["who", "text"], risk="confirm",
      confirm_text=lambda a: 'WhatsApp %s: "%s"?' % (a.get("who"), a.get("text")))
def whatsapp_message(ctx, who, text):
    name, num = resolve_number(who)
    url = "whatsapp://send?phone=%s&text=%s" % (num.lstrip("+"), urllib.parse.quote(text))
    mac.open_target(url)
    time.sleep(3)
    mac.osa('tell application "WhatsApp" to activate')
    time.sleep(0.5)
    mac.keystroke("return")
    return "Sent on WhatsApp to %s. (If it's still sitting in the box, WhatsApp was slow to open: press Enter.)" % name


@tool("whatsapp_open_chat", "Open someone's WhatsApp chat (to read it, share a photo, or start a voice/video "
      "call - for calls, then look at the screen and click the call button).",
      {"who": S("Name or number")}, ["who"])
def whatsapp_open_chat(ctx, who):
    name, num = resolve_number(who)
    mac.open_target("whatsapp://send?phone=%s" % num.lstrip("+"))
    time.sleep(2)
    return "Opened the WhatsApp chat with %s." % name


@tool("email_draft", "Open a new email in Mail, filled in, for the person to check and send.",
      {"to": S("Email address or contact name"), "subject": S("Subject"), "body": S("Body text")},
      ["to", "subject", "body"])
def email_draft(ctx, to, subject, body):
    addr = to
    if "@" not in to:
        c = find_contact(to)
        if not c or not c.get("emails"):
            raise ToolError("No email address for %s." % to)
        addr = c["emails"][0]
    script = """
tell application "Mail"
  set m to make new outgoing message with properties {subject:%s, content:%s, visible:true}
  tell m to make new to recipient at end of to recipients with properties {address:%s}
  activate
end tell""" % (mac.q(subject), mac.q(body), mac.q(addr))
    mac.osa(script)
    return "The email to %s is ready in Mail. Check it and press Send." % addr
