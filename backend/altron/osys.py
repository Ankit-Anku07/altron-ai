"""One place for everything that talks to the operating system: macOS, Windows and Linux.

The rest of Altron calls these helpers and never runs `open`, `osascript`, PowerShell or `xdg-open`
itself. Things only one system can do (iMessage, the Mac notification database) raise Unsupported
with a short reason the assistant can say out loud.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

IS_MAC = sys.platform == "darwin"
IS_WIN = sys.platform.startswith("win")
IS_LINUX = not IS_MAC and not IS_WIN
MACHINE = "Mac" if IS_MAC else "PC" if IS_WIN else "computer"
OS_NAME = "macOS" if IS_MAC else "Windows" if IS_WIN else "Linux"
SHELL_NAME = "zsh" if IS_MAC else "PowerShell" if IS_WIN else "bash"
FILE_MANAGER = "Finder" if IS_MAC else "File Explorer" if IS_WIN else "the file manager"
PASTE_KEYS = "cmd+v" if IS_MAC else "ctrl+v"
_NO_WINDOW = 0x08000000 if IS_WIN else 0          # CREATE_NO_WINDOW: no console flashing up on Windows


class Unsupported(RuntimeError):
    """This feature doesn't exist on this operating system."""


def only_mac(feature):
    if not IS_MAC:
        raise Unsupported("%s only works on a Mac, not on %s." % (feature, OS_NAME))


# ---- running commands -----------------------------------------------------------------------

def exe(name):
    """Full path of a program on PATH. On Windows this also finds .cmd/.bat (npx, npm)."""
    return shutil.which(name) or name


def run(cmd, timeout=20, input_text=None, env=None, check=True):
    cmd = [exe(cmd[0])] + list(cmd[1:])
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=input_text,
                       env=dict(os.environ, **env) if env else None, creationflags=_NO_WINDOW)
    if check and p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout or "command failed").strip()[:400])
    return (p.stdout or "").strip()


def spawn(cmd, env=None):
    """Start a program and don't wait for it."""
    kw = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "env": dict(os.environ, **env) if env else None}
    if IS_WIN:
        kw["creationflags"] = _NO_WINDOW
    else:
        kw["start_new_session"] = True
    return subprocess.Popen([exe(cmd[0])] + list(cmd[1:]), **kw)


def ps(script, timeout=20, **args):
    """Run Windows PowerShell. Values go in through environment variables (ALTRON_<NAME>),
    never pasted into the script, so text from the person can't break out of it."""
    env = {"ALTRON_" + k.upper(): str(v) for k, v in args.items()}
    return run(_ps_argv(script), timeout=timeout, env=env)


def _ps_argv(script):
    # -EncodedCommand (UTF-16LE base64) keeps multi-line scripts and here-strings intact.
    import base64
    enc = base64.b64encode(script.encode("utf-16-le")).decode()
    return ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc]


def osa(script, timeout=20):
    """Run AppleScript. The script goes in on stdin, never through a shell."""
    only_mac("AppleScript")
    return run(["osascript", "-"], timeout=timeout, input_text=script)


def jxa(script, timeout=20):
    only_mac("JavaScript for Automation")
    return run(["osascript", "-l", "JavaScript", "-"], timeout=timeout, input_text=script)


def q(s):
    """Quote a Python string as an AppleScript string literal."""
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def js(s):
    return json.dumps(str(s))


# ---- opening things -------------------------------------------------------------------------

def _win_browser(name):
    folders = [os.environ.get(k, "") for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
    rel = {"brave browser": r"BraveSoftware\Brave-Browser\Application\brave.exe",
           "google chrome": r"Google\Chrome\Application\chrome.exe",
           "microsoft edge": r"Microsoft\Edge\Application\msedge.exe",
           "firefox": r"Mozilla Firefox\firefox.exe"}.get(name.lower())
    for f in folders:
        if f and rel and os.path.isfile(os.path.join(f, rel)):
            return os.path.join(f, rel)
    return None


def browser_app():
    """Browser for web links: ALTRON_BROWSER, else Brave if installed, else the system default (None)."""
    name = os.environ.get("ALTRON_BROWSER", "Brave Browser").strip()
    if name.lower() in ("", "default", "system"):
        return None
    if IS_MAC:
        if os.path.isdir("/Applications/%s.app" % name) or os.path.isdir(os.path.expanduser("~/Applications/%s.app" % name)):
            return name
        return None
    if IS_WIN:
        return _win_browser(name)
    for cmd in {"brave browser": ("brave-browser", "brave"), "google chrome": ("google-chrome", "chromium")}.get(
            name.lower(), (name,)):
        if shutil.which(cmd):
            return shutil.which(cmd)
    return None


def open_target(target, app=None):
    """Open a URL, file or folder (or a custom link like whatsapp://, tel:, spotify:)."""
    target = str(target)
    t = target.lower()
    if not app and (t.startswith(("http://", "https://")) or t.endswith((".html", ".htm"))):
        app = browser_app()
    if IS_MAC:
        return run(["open"] + (["-a", app] if app else []) + [target])
    if app:
        spawn([app, target])
    elif IS_WIN:
        os.startfile(target)                      # noqa: the Windows "double-click"
    else:
        spawn(["xdg-open", target])
    return ""


def reveal(path):
    """Show a file in Finder / File Explorer."""
    path = str(path)
    if IS_MAC:
        return run(["open", "-R", path])
    if IS_WIN:
        subprocess.Popen(["explorer", "/select," + path], creationflags=_NO_WINDOW)
    else:
        spawn(["xdg-open", str(Path(path).parent)])
    return ""


# ---- installed apps -------------------------------------------------------------------------

_apps = {"at": 0, "map": {}}

# Short names people say -> the app's real name on each system (first one installed wins).
ALIASES = {
    "chrome": ["Google Chrome"], "brave": ["Brave Browser", "Brave"], "edge": ["Microsoft Edge"],
    "browser": ["Safari", "Microsoft Edge", "Firefox"],
    "vs code": ["Visual Studio Code"], "vscode": ["Visual Studio Code"], "code": ["Visual Studio Code"],
    "terminal": ["Terminal", "Windows Terminal", "Windows PowerShell"],
    "settings": ["System Settings", "Settings"], "system settings": ["System Settings", "Settings"],
    "whatsapp": ["WhatsApp"], "music": ["Music", "Media Player", "Spotify"], "notes": ["Notes", "Sticky Notes"],
    "calculator": ["Calculator"], "finder": ["Finder", "File Explorer"], "files": ["Finder", "File Explorer"],
    "file explorer": ["File Explorer"], "mail": ["Mail", "Outlook", "Mail and Calendar"],
    "calendar": ["Calendar", "Outlook"], "photos": ["Photos"], "camera": ["Photo Booth", "Camera"],
    "facetime": ["FaceTime"], "messages": ["Messages", "Phone Link"], "spotify": ["Spotify"], "vlc": ["VLC", "VLC media player"],
    "word": ["Microsoft Word", "Word"], "excel": ["Microsoft Excel", "Excel"],
    "powerpoint": ["Microsoft PowerPoint", "PowerPoint"], "notepad": ["Notepad", "TextEdit"],
    "task manager": ["Task Manager", "Activity Monitor"],
}

_WIN_BUILTIN = {"Settings": "ms-settings:", "Calculator": "calc.exe", "Notepad": "notepad.exe",
                "File Explorer": "explorer.exe", "Task Manager": "taskmgr.exe", "Paint": "mspaint.exe",
                "Command Prompt": "cmd.exe", "Windows PowerShell": "powershell.exe"}


def installed_apps():
    """{app name: how to start it}. Cached for five minutes."""
    if time.time() - _apps["at"] < 300 and _apps["map"]:
        return _apps["map"]
    found = {}
    if IS_MAC:
        for base in ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                     str(Path.home() / "Applications")]:
            for a in Path(base).glob("*.app") if Path(base).exists() else []:
                found[a.stem] = a.stem
    elif IS_WIN:
        found.update(_WIN_BUILTIN)
        try:   # Start menu apps, including Store apps (WhatsApp, Spotify, Settings...)
            out = ps("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress", timeout=20)
            rows = json.loads(out or "[]")
            for r in rows if isinstance(rows, list) else [rows]:
                if r.get("Name") and r.get("AppID"):
                    found[r["Name"]] = "shell:AppsFolder\\" + r["AppID"]
        except Exception:
            for base in (os.environ.get("PROGRAMDATA", ""), os.environ.get("APPDATA", "")):
                p = Path(base) / "Microsoft/Windows/Start Menu/Programs"
                for lnk in p.rglob("*.lnk") if base and p.exists() else []:
                    found.setdefault(lnk.stem, str(lnk))
    else:
        for base in ["/usr/share/applications", str(Path.home() / ".local/share/applications")]:
            for d in Path(base).glob("*.desktop") if Path(base).exists() else []:
                try:
                    m = re.search(r"^Name=(.+)$", d.read_text("utf-8", "ignore"), re.M)
                except OSError:
                    continue
                if m:
                    found.setdefault(m.group(1).strip(), d.stem)
    _apps.update(at=time.time(), map=found)
    return found


def resolve_app(name):
    key = name.strip().lower()
    apps = installed_apps()
    for alias in ALIASES.get(key, []):
        if alias in apps:
            return alias
    for a in apps:
        if a.lower() == key:
            return a
    for a in sorted(apps, key=len):
        if key in a.lower():
            return a
    return None


def launch_app(app):
    """Start an app by the name resolve_app() gave."""
    how = installed_apps().get(app, app)
    if IS_MAC:
        return run(["open", "-a", how])
    if IS_WIN:
        if how.startswith("shell:AppsFolder"):
            subprocess.Popen(["explorer", how], creationflags=_NO_WINDOW)
        else:
            os.startfile(how)
    else:
        spawn(["gtk-launch", how] if shutil.which("gtk-launch") else [how])
    return ""


def quit_app(app):
    if IS_MAC:
        return osa("tell application %s to quit" % q(app))
    if IS_WIN:
        # Close the window politely (like clicking X), so unsaved work can still ask to be saved.
        out = ps("$n = $env:ALTRON_NAME; $hit = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and "
                 "($_.ProcessName -like \"*$n*\" -or $_.MainWindowTitle -like \"*$n*\") }; "
                 "foreach ($p in $hit) { [void]$p.CloseMainWindow() }; $hit.Count", name=app)
        if out.strip() in ("", "0"):
            raise RuntimeError("%s doesn't seem to be open." % app)
        return ""
    run(["pkill", "-f", "-i", app], check=False)
    return ""


def open_with(app, paths):
    """Open files in a given app (e.g. songs in VLC); app=None means the default app for the first file."""
    paths = [str(p) for p in paths]
    if IS_MAC:
        return run(["open", "-a", app] + paths if app else ["open"] + paths[:1])
    if app and app.lower().startswith("vlc"):
        vlc = shutil.which("vlc") or next((p for p in (
            os.path.join(os.environ.get("PROGRAMFILES", ""), r"VideoLAN\VLC\vlc.exe"),
            os.path.join(os.environ.get("PROGRAMFILES(X86)", ""), r"VideoLAN\VLC\vlc.exe")) if os.path.isfile(p)), None)
        if vlc:
            spawn([vlc] + paths)
            return ""
    open_target(paths[0])
    return ""


# ---- notifications and speech ---------------------------------------------------------------

_TOAST = r"""
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$x = $t.GetElementsByTagName('text')
$x.Item(0).AppendChild($t.CreateTextNode($env:ALTRON_TITLE)) > $null
$x.Item(1).AppendChild($t.CreateTextNode($env:ALTRON_TEXT)) > $null
$n = [Windows.UI.Notifications.ToastNotification]::new($t)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show($n)
"""


def notify(title, text):
    try:
        if IS_MAC:
            osa("display notification %s with title %s sound name \"Glass\"" % (q(text[:200]), q(title)))
        elif IS_WIN:
            ps(_TOAST, title=title, text=text[:200])
        else:
            run(["notify-send", title, text[:200]])
    except Exception:
        pass


def say(text, voice=None, rate=None):
    """Speak with the system's own voice, without waiting. rate is words per minute (~180 normal)."""
    text = text[:600]
    if IS_MAC:
        cmd = ["say"] + (["-v", voice] if voice else []) + (["-r", str(int(rate))] if rate else []) + [text]
        subprocess.Popen(cmd)
    elif IS_WIN:
        r = max(-10, min(10, int(((rate or 180) - 180) / 18)))
        script = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                  "$s.Rate = %d; $v = $env:ALTRON_VOICE; if ($v) { try { $s.SelectVoice($v) } catch {} }; "
                  "$s.Speak($env:ALTRON_TEXT)" % r)
        subprocess.Popen(_ps_argv(script), env=dict(os.environ, ALTRON_TEXT=text, ALTRON_VOICE=voice or ""),
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=_NO_WINDOW)
    else:
        for cmd in (["spd-say", text], ["espeak-ng", text], ["espeak", text]):
            if shutil.which(cmd[0]):
                spawn(cmd)
                break


# ---- keyboard, clipboard, screen ------------------------------------------------------------

def gui():
    import pyautogui
    pyautogui.FAILSAFE = True   # slam the mouse into a corner to stop it
    pyautogui.PAUSE = 0.05
    return pyautogui


_KEYMAP = {"cmd": "command" if IS_MAC else "ctrl", "command": "command" if IS_MAC else "ctrl",
           "ctrl": "ctrl", "control": "ctrl", "opt": "option" if IS_MAC else "alt",
           "option": "option" if IS_MAC else "alt", "alt": "option" if IS_MAC else "alt",
           "enter": "enter" if not IS_MAC else "return", "return": "return" if IS_MAC else "enter",
           "esc": "escape", "win": "win" if IS_WIN else "command"}


def key_name(k):
    k = k.strip().lower()
    return _KEYMAP.get(k, k)


def keystroke(key, modifiers=()):
    """Press one key, optionally with modifiers ('command' means Ctrl on Windows/Linux)."""
    if IS_MAC:
        mods = " using {%s}" % ", ".join("%s down" % m for m in modifiers) if modifiers else ""
        if len(key) == 1:
            return osa('tell application "System Events" to keystroke %s%s' % (q(key), mods))
        codes = {"return": 36, "enter": 36, "tab": 48, "space": 49, "escape": 53,
                 "left": 123, "right": 124, "down": 125, "up": 126,
                 "brightness_up": 144, "brightness_down": 145}
        return osa('tell application "System Events" to key code %d%s' % (codes[key], mods))
    keys = [key_name(m) for m in modifiers] + [key_name(key)]
    if len(keys) == 1:
        gui().press(keys[0])
    else:
        gui().hotkey(*keys)


def clipboard_get():
    if IS_MAC:
        return subprocess.run(["pbpaste"], capture_output=True).stdout.decode("utf-8", "replace")
    import pyperclip
    try:
        return pyperclip.paste()
    except Exception:
        return ""


def clipboard_set(text):
    if IS_MAC:
        subprocess.run(["pbcopy"], input=text.encode("utf-8"))
        return
    import pyperclip
    pyperclip.copy(text)


def copy_file_to_clipboard(path):
    if IS_MAC:
        return osa("set the clipboard to (POSIX file %s)" % q(str(path)))
    if IS_WIN:
        return ps("Set-Clipboard -Path $env:ALTRON_PATH", path=str(path))
    raise Unsupported("Copying files to the clipboard isn't supported on Linux yet.")


def screenshot(path):
    """Save a screenshot of all screens as PNG. Returns True if it worked."""
    path = str(path)
    if IS_MAC:
        p = subprocess.run(["screencapture", "-x", "-C", path], capture_output=True)
        return p.returncode == 0 and os.path.exists(path)
    try:
        from PIL import ImageGrab
        ImageGrab.grab(all_screens=True).save(path) if IS_WIN else ImageGrab.grab().save(path)
        return True
    except Exception:
        for cmd in (["gnome-screenshot", "-f", path], ["scrot", path]):
            if shutil.which(cmd[0]) and subprocess.run(cmd, capture_output=True).returncode == 0:
                return True
    return False


SCREEN_HELP = ("macOS blocked the screenshot. Allow Screen Recording for your Terminal in System Settings > "
               "Privacy & Security, then restart Altron." if IS_MAC else
               "Couldn't take a screenshot on this computer.")


# ---- volume, brightness, battery, power -----------------------------------------------------

_WIN_AUDIO = r"""
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, System.Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, System.Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref System.Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class AltronAudio {
  static IAudioEndpointVolume Vol() {
    var e = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume v = null; var id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out v)); return v;
  }
  public static float Volume { get { float x = -1; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out x)); return x; }
    set { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(value, System.Guid.Empty)); } }
  public static bool Mute { get { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; }
    set { Marshal.ThrowExceptionForHR(Vol().SetMute(value, System.Guid.Empty)); } }
}
'@
"""


def get_volume():
    if IS_MAC:
        return int(osa("output volume of (get volume settings)") or 50)
    if IS_WIN:
        return int(round(float(ps(_WIN_AUDIO + "[AltronAudio]::Volume")) * 100))
    m = re.search(r"(\d+)%", run(["pactl", "get-sink-volume", "@DEFAULT_SINK@"], check=False) or
                  run(["amixer", "get", "Master"], check=False))
    return int(m.group(1)) if m else 50


def set_volume(level):
    level = max(0, min(100, int(level)))
    if IS_MAC:
        osa("set volume output volume %d" % level)
        osa("set volume without output muted")
    elif IS_WIN:
        try:
            ps(_WIN_AUDIO + "[AltronAudio]::Mute = $false; [AltronAudio]::Volume = [float]$env:ALTRON_LEVEL / 100",
               level=level)
        except Exception:     # older Windows / locked-down PowerShell: use the volume keys (2% a press)
            g = gui()
            g.press("volumedown", presses=50)
            g.press("volumeup", presses=level // 2)
    elif shutil.which("pactl"):
        run(["pactl", "set-sink-mute", "@DEFAULT_SINK@", "0"], check=False)
        run(["pactl", "set-sink-volume", "@DEFAULT_SINK@", "%d%%" % level])
    else:
        run(["amixer", "set", "Master", "%d%%" % level, "unmute"])
    return level


def set_mute(mute):
    if IS_MAC:
        return osa("set volume %s output muted" % ("with" if mute else "without"))
    if IS_WIN:
        try:
            return ps(_WIN_AUDIO + "[AltronAudio]::Mute = $%s" % ("true" if mute else "false"))
        except Exception:
            return gui().press("volumemute")
    if shutil.which("pactl"):
        return run(["pactl", "set-sink-mute", "@DEFAULT_SINK@", "1" if mute else "0"])
    return run(["amixer", "set", "Master", "mute" if mute else "unmute"])


def change_brightness(up, steps=2):
    if IS_MAC:
        for _ in range(steps):
            keystroke("brightness_up" if up else "brightness_down")
        return
    if IS_WIN:
        try:
            ps("$b = (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness).CurrentBrightness | "
               "Select-Object -First 1; $n = [Math]::Max(0, [Math]::Min(100, $b + [int]$env:ALTRON_DELTA)); "
               "Invoke-CimMethod -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -MethodName WmiSetBrightness "
               "-Arguments @{Timeout = 1; Brightness = [byte]$n} | Out-Null", delta=(6 if up else -6) * steps)
            return
        except Exception:
            raise RuntimeError("This screen doesn't let Windows change its brightness (external monitors usually "
                               "don't). Use the monitor's own buttons.")
    if shutil.which("brightnessctl"):
        return run(["brightnessctl", "set", "%d%%%s" % (6 * steps, "+" if up else "-")])
    raise Unsupported("Install brightnessctl to change brightness on Linux.")


def battery():
    """{'pct': 87, 'charging': True, 'mins_left': 120 or None} or None on a desktop."""
    try:
        import psutil
        b = psutil.sensors_battery()
        if b is None:
            return None
        secs = b.secsleft if isinstance(b.secsleft, int) and b.secsleft > 0 else None
        return {"pct": int(round(b.percent)), "charging": bool(b.power_plugged), "mins_left": secs // 60 if secs else None}
    except ImportError:
        pass
    if IS_MAC:
        out = run(["pmset", "-g", "batt"], check=False)
        m = re.search(r"(\d+)%;\s*([^;]+);\s*(?:(\d+):(\d+))?", out)
        if m:
            mins = int(m.group(3)) * 60 + int(m.group(4)) if m.group(3) else None
            return {"pct": int(m.group(1)), "mins_left": mins,
                    "charging": m.group(2).strip() in ("charging", "charged", "finishing charge") or "AC Power" in out}
    return None


def lock_screen():
    if IS_MAC:
        return osa('tell application "System Events" to keystroke "q" using {control down, command down}')
    if IS_WIN:
        return run(["rundll32.exe", "user32.dll,LockWorkStation"], check=False)
    return run(["loginctl", "lock-session"])


def set_wifi(on):
    if IS_MAC:
        dev = "en0"
        try:
            m = re.search(r"Hardware Port: Wi-Fi\nDevice: (\w+)", run(["networksetup", "-listallhardwareports"]))
            dev = m.group(1) if m else dev
        except Exception:
            pass
        return run(["networksetup", "-setairportpower", dev, "on" if on else "off"])
    if IS_WIN:
        try:
            return run(["netsh", "interface", "set", "interface", "name=Wi-Fi", "admin=%s" % ("enabled" if on else "disabled")])
        except RuntimeError:
            raise RuntimeError("Windows only lets an administrator switch Wi-Fi from a program. Start Altron "
                               "as administrator, or use the Wi-Fi button in the taskbar.")
    return run(["nmcli", "radio", "wifi", "on" if on else "off"])


def set_dark_mode(on):
    if IS_MAC:
        return osa('tell application "System Events" to tell appearance preferences to set dark mode to %s'
                   % ("true" if on else "false"))
    if IS_WIN:
        key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        for name in ("AppsUseLightTheme", "SystemUsesLightTheme"):
            run(["reg", "add", key, "/v", name, "/t", "REG_DWORD", "/d", "0" if on else "1", "/f"])
        return ""
    return run(["gsettings", "set", "org.gnome.desktop.interface", "color-scheme", "prefer-dark" if on else "default"])


def power(action):
    if IS_MAC:
        return osa('tell application "System Events" to %s' % {"sleep": "sleep", "restart": "restart",
                                                                 "shutdown": "shut down"}[action])
    if IS_WIN:
        cmd = {"sleep": ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
               "restart": ["shutdown", "/r", "/t", "5"], "shutdown": ["shutdown", "/s", "/t", "5"]}[action]
        return run(cmd, check=False)
    return run(["systemctl", {"sleep": "suspend", "restart": "reboot", "shutdown": "poweroff"}[action]])


def disk_free(path=None):
    """(free, total) for the home drive, as text like '120 GB'."""
    u = shutil.disk_usage(str(path or Path.home()))
    return "%.0f GB" % (u.free / 1e9), "%.0f GB" % (u.total / 1e9)


# ---- finding files --------------------------------------------------------------------------

SKIP_DIRS = {"node_modules", "AppData", "Library", "__pycache__", "site-packages", ".git", ".venv", "venv",
             "$Recycle.Bin", "Application Data"}


def walk_find(roots, words, exts=None, limit=40, seconds=8):
    """Find files whose name has all the words (no index needed). Stops after `seconds`."""
    words = [w.lower() for w in words if w]
    exts = tuple(e.lower() for e in exts) if exts else None
    out, stop = [], time.time() + seconds
    for root in roots:
        if not Path(root).exists():
            continue
        for dirpath, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS]
            for f in files:
                low = f.lower()
                if exts and not low.endswith(exts):
                    continue
                if all(w in low for w in words):
                    out.append(os.path.join(dirpath, f))
                    if len(out) >= limit:
                        return out
            if time.time() > stop:
                return out
    return out


def ollama_exe():
    p = shutil.which("ollama")
    if p:
        return p
    for c in ("/opt/homebrew/bin/ollama", "/usr/local/bin/ollama",
              os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Programs\Ollama\ollama.exe")):
        if c and os.path.isfile(c):
            return c
    return None


def shell_cmd(command):
    """argv to run one line in the person's shell."""
    if IS_MAC:
        return ["/bin/zsh", "-lc", command]
    if IS_WIN:
        return ["powershell", "-NoProfile", "-Command", command]
    return ["/bin/bash", "-lc", command]
