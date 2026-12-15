"""Coding & websites: build a site, check it, fix it, push to GitHub, deploy to Vercel."""
import re
import shutil
import subprocess
from pathlib import Path

from .. import config, llm, osys
from . import ToolError, S, B, tool

SITE_SYSTEM = """You are a senior front-end developer. Build complete, polished, responsive static websites
with plain HTML, CSS and JavaScript (no build step, no frameworks, no external images - use CSS gradients,
emoji or inline SVG). Real content, not lorem ipsum. Accessible: semantic tags, alt text, good contrast.

Output every file like this and nothing else:
=== FILE: index.html ===
...file content...
=== FILE: css/style.css ===
...
Use relative paths only. index.html is required."""

FILE_RE = re.compile(r"^=== FILE: (.+?) ===\s*$", re.M)


def parse_files(text):
    parts = FILE_RE.split(text)
    files = {}
    for i in range(1, len(parts) - 1, 2):
        name = parts[i].strip().lstrip("/")
        if ".." in name or name.startswith("~"):
            continue
        body = parts[i + 1].strip("\n")
        body = re.sub(r"^```\w*\n|\n```\s*$", "", body)
        files[name] = body + "\n"
    return files


def check_site(folder):
    problems = []
    index = folder / "index.html"
    if not index.exists():
        return ["index.html is missing"]
    for html in folder.rglob("*.html"):
        text = html.read_text("utf-8", errors="ignore")
        for ref in re.findall(r'(?:src|href)="([^"#?]+)"', text):
            if re.match(r"^(https?:|mailto:|tel:|data:|//|javascript:)", ref):
                continue
            if not (html.parent / ref).resolve().exists():
                problems.append("%s links to %s, which doesn't exist" % (html.name, ref))
    if shutil.which("node"):
        for js in folder.rglob("*.js"):
            p = subprocess.run(["node", "--check", str(js)], capture_output=True, text=True)
            if p.returncode != 0:
                problems.append("%s has a syntax error: %s" % (js.name, p.stderr.strip()[-400:]))
    return problems


def write_files(folder, files):
    for name, body in files.items():
        p = (folder / name).resolve()
        if folder.resolve() not in p.parents:
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, "utf-8")


@tool("build_website", "Plan, write and test a complete website from a description, then open it. "
      "Takes a minute or two. Use it for 'build a website for my cafe' and similar.",
      {"name": S("Short project name, e.g. 'chai-corner'"), "brief": S("What the site is for, sections, style, "
       "business details the person gave")}, ["name", "brief"])
def build_website(ctx, name, brief):
    from .. import brain, gemini_brain
    use = brain.active_brain()
    online_chat = use == "gemini" or use in brain.CHAT_BRAINS
    complete = gemini_brain.complete if use == "gemini" else brain.CHAT_BRAINS[use].complete if online_chat else None
    if use != "claude" and not online_chat:
        # No online brain: hand it to OpenCode running on the local model.
        f = _project_folder(name, "")
        jid = brain.start_opencode_job("Build a complete static website (index.html, style.css, script.js) in "
                                       "this folder. " + brief, f, name)
        return "No online brain, so OpenCode is building it offline (job %s) in %s. I'll say when it's done." % (jid, f)
    slug = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-") or "site"
    folder = config.OUTPUT_DIR / "sites" / slug
    folder.mkdir(parents=True, exist_ok=True)
    ctx.status("Writing the website")
    msgs = [{"role": "user", "content": "Build this website:\n" + brief}]
    if online_chat:
        text = complete(SITE_SYSTEM, "Build this website:\n" + brief, temperature=0.6, timeout=600)
    else:
        msg = llm.stream_final(system=SITE_SYSTEM, max_tokens=48000, messages=msgs,
                               output_config={"effort": "medium"})
        text = llm.text_of(msg)
    files = parse_files(text)
    if not files:
        raise ToolError("The site came back empty. Try again with a little more detail.")
    write_files(folder, files)
    rounds = 0
    problems = check_site(folder)
    while problems and rounds < 2:
        rounds += 1
        ctx.status("Fixing %d problem(s), round %d" % (len(problems), rounds))
        fix = ("I tested it and found these problems:\n- " + "\n- ".join(problems)
               + "\nFix them. Output only the files that change, in the same format.")
        if online_chat:
            current = "\n".join("=== FILE: %s ===\n%s" % (p.relative_to(folder), p.read_text("utf-8", errors="ignore"))
                                for p in sorted(folder.rglob("*")) if p.is_file() and p.suffix in (".html", ".css", ".js"))
            text = complete(SITE_SYSTEM, "Here is the site:\n" + current + "\n\n" + fix, temperature=0.3,
                                         timeout=600)
        else:
            msgs += [{"role": "assistant", "content": msg.content}, {"role": "user", "content": fix}]
            msg = llm.stream_final(system=SITE_SYSTEM, max_tokens=48000, messages=msgs,
                                   output_config={"effort": "medium"})
            text = llm.text_of(msg)
        write_files(folder, parse_files(text))
        problems = check_site(folder)
    osys.open_target(str(folder / "index.html"))
    note = " I fixed %d round(s) of problems." % rounds if rounds else " It passed my checks first time."
    if problems:
        note = " A few problems are left: " + "; ".join(problems[:3])
    return "Built %d files in %s and opened it.%s" % (len(list(folder.rglob('*.*'))), folder, note)


def _site_folder(name):
    p = Path(name).expanduser()
    if not p.is_absolute():
        p = config.OUTPUT_DIR / "sites" / name
    if not p.is_dir():
        raise ToolError("No project folder at %s" % p)
    return p


@tool("github_push", "Put a project folder on GitHub as a new repository (uses the gh command).",
      {"folder": S("Project folder or site name"), "repo": S("Repository name"),
       "public": B("Public repo? default private")}, ["folder", "repo"], risk="confirm",
      confirm_text=lambda a: "Create a %s GitHub repository '%s' and push %s?" % (
          "PUBLIC" if a.get("public") else "private", a.get("repo"), a.get("folder")))
def github_push(ctx, folder, repo, public=False):
    if not shutil.which("gh"):
        raise ToolError("GitHub CLI (gh) isn't installed. Run: brew install gh")
    if subprocess.run(["gh", "auth", "status"], capture_output=True).returncode != 0:
        raise ToolError("You're not signed in to GitHub. Run 'gh auth login' in Terminal once.")
    f = _site_folder(folder)
    if not (f / ".git").exists():
        subprocess.run(["git", "init", "-b", "main"], cwd=f, capture_output=True)
    subprocess.run(["git", "add", "-A"], cwd=f, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Built with Zoro"], cwd=f, capture_output=True)
    p = subprocess.run(["gh", "repo", "create", repo, "--public" if public else "--private",
                        "--source", ".", "--push"], cwd=f, capture_output=True, text=True, timeout=180)
    if p.returncode != 0:
        raise ToolError(p.stderr.strip()[-400:])
    return "Pushed to GitHub: %s" % (p.stdout.strip().splitlines() or [repo])[-1]


@tool("vercel_deploy", "Deploy a site folder to Vercel and return its live URL.",
      {"folder": S("Project folder or site name")}, ["folder"], risk="confirm",
      confirm_text=lambda a: "Deploy %s to Vercel (it will be live on the internet)?" % a.get("folder"))
def vercel_deploy(ctx, folder):
    if not shutil.which("npx"):
        raise ToolError("Node.js isn't installed.")
    f = _site_folder(folder)
    ctx.status("Deploying to Vercel")
    p = subprocess.run([osys.exe("npx"), "--yes", "vercel", "deploy", "--prod", "--yes"], cwd=f,
                       capture_output=True, text=True, timeout=400)
    urls = re.findall(r"https://[\w.-]+\.vercel\.app", p.stdout + p.stderr)
    if p.returncode != 0 or not urls:
        raise ToolError("Vercel said: %s\n(First time? Run 'npx vercel login' in Terminal.)"
                        % (p.stderr or p.stdout).strip()[-400:])
    osys.open_target(urls[-1])
    return "Live at %s" % urls[-1]


@tool("run_command", "Run a terminal (%s) command on this %s and get its output. Only when nothing "
      "else fits." % (osys.SHELL_NAME, osys.MACHINE), {"command": S("The command"), "folder": S("Working folder, default home")}, ["command"],
      risk="shell", confirm_text=lambda a: "Run this command?\n%s" % a.get("command"))
def run_command(ctx, command, folder=""):
    if not config.settings().get("allow_shell"):
        raise ToolError("Terminal commands are switched off. The person can turn on 'Terminal commands' in settings.")
    cwd = Path(folder).expanduser() if folder else Path.home()
    p = subprocess.run(osys.shell_cmd(command), cwd=cwd, capture_output=True, text=True, timeout=180)
    out = (p.stdout + ("\n" + p.stderr if p.stderr else "")).strip()
    return "exit %d\n%s" % (p.returncode, out[-6000:] or "(no output)")


# ---- OpenCode: a full coding agent (online or fully offline through Ollama) --------------

def opencode_model():
    """Which model OpenCode should use: Ollama when offline, OpenCode's own choice when online."""
    import os
    from .. import net
    if not net.online():
        if os.environ.get("OPENCODE_OFFLINE_MODEL"):
            return os.environ["OPENCODE_OFFLINE_MODEL"]
        from .. import local_brain
        local_brain.ensure_running()
        coder = local_brain.ensure_coder()
        return "ollama/" + (coder or local_brain.MODEL)
    return os.environ.get("OPENCODE_MODEL", "")      # empty = OpenCode's default


def _project_folder(name, folder):
    if folder:
        p = Path(folder).expanduser()
        if not p.is_dir():
            raise ToolError("No folder at %s" % folder)
        return p
    slug = re.sub(r"[^a-z0-9-]+", "-", (name or "project").lower()).strip("-") or "project"
    p = config.OUTPUT_DIR / "projects" / slug
    p.mkdir(parents=True, exist_ok=True)
    return p


def _summarise_events(lines):
    """Pull readable text out of OpenCode's JSON event lines (format may change between versions)."""
    import json as _json
    texts, tools_used = [], []
    def walk(o):
        if isinstance(o, dict):
            if o.get("type") == "text" and isinstance(o.get("text"), str):
                texts.append(o["text"])
            if o.get("type") in ("tool", "tool_use", "tool-call") and isinstance(o.get("tool"), str):
                tools_used.append(o["tool"])
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for l in lines:
        try:
            walk(_json.loads(l))
        except ValueError:
            if l.strip():
                texts.append(l.strip())
    return texts, tools_used


def run_opencode(task, folder, ctx, title="Zoro job"):
    """Run OpenCode on a task. Small local models can loop, so repeated edits and step counts are capped."""
    import json as _json
    import time as _t
    if not shutil.which("opencode"):
        raise ToolError("OpenCode isn't installed. Run: " + ("brew install opencode" if osys.IS_MAC else "npm install -g opencode-ai"))
    cmd = [osys.exe("opencode"), "run", "--standalone", "--auto", "--archived", "--format", "json", "--title", title[:60]]
    model = opencode_model()
    offline = model.startswith("ollama/")
    if model:
        cmd += ["-m", model]
    cmd.append(task)
    ctx.status("OpenCode is working%s" % (" offline (%s)" % model if offline else ""))
    proc = subprocess.Popen(cmd, cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    lines, seen, steps, stopped = [], {}, 0, ""
    max_steps = 15 if offline else 80
    start = _t.time()
    for line in proc.stdout:
        lines.append(line)
        try:
            ev = _json.loads(line)
        except ValueError:
            continue
        part = ev.get("part") or {}
        if ev.get("type") == "step_finish":
            steps += 1
        if part.get("type") == "tool":
            inp = _json.dumps((part.get("state") or {}).get("input"), sort_keys=True)[:2000]
            sig = part.get("tool", "") + inp
            seen[sig] = seen.get(sig, 0) + 1
            target = ((part.get("state") or {}).get("input") or {}).get("path") or ""
            ctx.status("OpenCode: %s %s" % (part.get("tool", ""), target))
            if seen[sig] >= 3:
                stopped = "it started repeating the same edit"
        if steps >= max_steps and not stopped:
            stopped = "it reached the %d-step limit" % max_steps
        if ctx.cancelled:
            stopped = "you stopped it"
        if _t.time() - start > (15 if offline else 30) * 60 and not stopped:
            stopped = "it ran too long"
        if stopped:
            proc.terminate()
            break
    try:
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        proc.kill()
    texts, used = _summarise_events(lines)
    err = (proc.stderr.read() or "").strip()
    files = [p.name for p in Path(folder).rglob("*") if p.is_file() and ".git" not in p.parts][:20]
    if stopped:
        tip = (" A bigger local coding model works much better: ollama pull qwen2.5-coder:7b, then set "
               "OPENCODE_OFFLINE_MODEL=ollama/qwen2.5-coder:7b in backend/.env.") if offline else ""
        if not files:
            raise ToolError("OpenCode stopped because %s, and made no files.%s" % (stopped, tip))
        return ("I stopped OpenCode because %s. Files so far: %s.%s" % (stopped, ", ".join(files), tip),
                used, model or "OpenCode default")
    if proc.returncode not in (0, None) and not texts:
        raise ToolError("OpenCode failed: %s" % (err[-400:] or "exit %s" % proc.returncode))
    summary = texts[-1] if texts else ("Done. Files: %s." % ", ".join(files) if files else "Done.")
    return summary[-1500:], used, model or "OpenCode default"


@tool("code_agent", "Hand a real coding job to OpenCode, a full coding agent: build or change a website/app, "
      "fix bugs, add features, write scripts. Works offline with the local model. Runs in the background and "
      "reports when finished. Give a complete, specific task.",
      {"task": S("The full coding task"), "name": S("Short project name for a new project"),
       "folder": S("Existing project folder to work in (optional)")}, ["task"], risk="confirm",
      confirm_text=lambda a: "Let OpenCode work on %s? It can create files and run commands in that folder.\nTask: %s"
      % (a.get("folder") or "a new project '%s'" % (a.get("name") or "project"), a.get("task", "")[:200]))
def code_agent(ctx, task, name="", folder=""):
    from .. import brain
    f = _project_folder(name, folder)
    jid = brain.start_opencode_job(task, f, name or f.name)
    return ("OpenCode job %s started in %s. Tell the person it's working in the background and you'll say "
            "when it's done." % (jid, f))
