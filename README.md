# Zoro: a voice assistant for your Mac or Windows PC

Talk to your laptop in Hindi, English or Hinglish. Zoro wakes when you say its name ("Zoro", "Hey" is optional) and can see your screen. It
opens apps, plays music, sets alarms, sends WhatsApp messages, makes calls through your phone, writes Word/Excel/PPT/PDF
files, builds websites, teaches on a whiteboard and remembers what matters to you.

It has six brains, and it works **fully offline** too:

| Brain | When | What it can do |
|---|---|---|
| **Claude** (online) | Claude is set up and the internet is on | Everything: screen vision, web search, deep research, websites, whiteboard, long tasks |
| **Gemini** (online) | Gemini key in `backend/.env`, internet on, Claude not set up | Talking and every laptop action, screen and camera vision, research, websites, live commentary |
| **NVIDIA** (online, free credits) | NVIDIA key added, internet on, Claude and Gemini not available | Talking and every laptop action, screen vision, websites, live commentary |
| **ChatGPT** (online, paid) | OpenAI key added, internet on, the brains above not available | Talking and every laptop action, screen vision, websites, live commentary |
| **Local AI** (offline) | Ollama is running with `qwen2.5:3b` | Chat and general questions, plus about 45 laptop actions, all on your laptop |
| **Basics** (offline) | Nothing else is available | Instant commands: apps, music, volume, alarms, timers, reminders, memory, calls, WhatsApp |

Speech recognition (Whisper), the offline voices and the wake word always run on the laptop, so with the local brain
nothing leaves your computer.

It runs on **macOS** and **Windows 10/11** (and basic Linux). A few things only exist on a Mac; see
[Mac and Windows differences](#mac-and-windows-differences).

## Run it

You need **Python 3.9 to 3.12**.

### Windows (easiest)

1. Install **Python 3.12** (not 3.13 or 3.14) from https://www.python.org/downloads/windows/ and tick **"Add python.exe to PATH"** in the installer.
2. Get the code: on GitHub press **Code → Download ZIP** and unzip it, or run
   `git clone https://github.com/Ankit-Anku07/zoro-ai.git`.
3. In that folder, double-click **`setup-windows.bat`** once. It installs everything (a few GB of downloads, so
   it takes a while).
4. After that, double-click **`start-windows.bat`** whenever you want Zoro. It opens http://127.0.0.1:8765 in
   your browser. The first start downloads the speech model once (about 480 MB).

If you prefer typing, these lines work the same in PowerShell and Command Prompt. Run them inside the unzipped folder
(the one with `requirements.txt` in it). Windows' "Extract All" often makes a folder inside a folder
(`zoro-ai-main\zoro-ai-main`): use the inner one. Type `dir` to check that you see `backend` and `requirements.txt`. They don't need `activate`, so PowerShell's script policy doesn't matter:

```
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
cd backend
..\.venv\Scripts\python -m altron.kokoro
..\.venv\Scripts\python run.py
```

Next time, only the last line is needed (from inside `backend`).

### Mac

First time, inside the downloaded folder (the one with `requirements.txt` in it):

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cd backend
../.venv/bin/python -m altron.kokoro      # natural offline voices, about 335 MB, once
../.venv/bin/python run.py
```

Next time: `cd backend` and then `../.venv/bin/python run.py`.

**No API keys come with this project: use your own.** Paste them in **Settings** inside Zoro, or put them in
`backend/.env` (copy `backend/.env.example`). That file stays on your computer: git ignores it, so it is never uploaded.

### Connect a brain

- **Claude (online):** run `ant auth login` once, or put `ANTHROPIC_API_KEY=...` in `backend/.env`, then restart.
  If Claude Code warns that its own `/login` is expiring, run `/login` there first.
- **Gemini (online):** put `GEMINI_API_KEY=...` in `backend/.env` (a free key from https://aistudio.google.com/apikey).
  The free tier allows about 20 requests a day per model. Each command uses 1–3 requests, so when
  `gemini-flash-latest` runs out, Zoro moves to `gemini-flash-lite-latest`, and then to the local brain.
- **NVIDIA (online, free credits):** sign in at https://build.nvidia.com, open any model, press "Get API Key", then paste
  the key (`nvapi-...`) in **Settings → Brain → NVIDIA**. Zoro checks it and picks a fast model that uses tools well
  (`nemotron-3.5-super-vl`, which can also see the screen), with `minimax-m3.1-flash` as a backup if that model is down.
- **ChatGPT (online, paid):** add credit at platform.openai.com, create an API key, and paste it in **Settings → Brain → ChatGPT**.
- **Local AI (offline):** install Ollama (`brew install ollama` on a Mac, or the installer from https://ollama.com on Windows), then `ollama pull qwen2.5:3b`. Zoro starts Ollama itself if it isn't running.
  So it can see your screen offline as well: `ollama pull moondream` and set `ALTRON_LOCAL_VISION=moondream` in `backend/.env`.
- **Coding agent (OpenCode):** `brew install opencode` (Mac) or `npm install -g opencode-ai` (Windows). "Code a todo app" or "Build a website for my cafe" asks you first,
  then runs OpenCode in the background and opens the result when it finishes. Online it uses OpenCode's free default model
  (about 15 s for a simple page). Offline it runs on Ollama through a profile Zoro creates, `altron-coder` (qwen2.5:3b with a
  16k context), which took about 2 minutes on a simple page. A 3B model is slow and weak at bigger projects: for better offline
  code run `ollama pull qwen2.5-coder:7b` and set `OPENCODE_OFFLINE_MODEL=ollama/qwen2.5-coder:7b`. If the model keeps repeating
  the same edit, Zoro stops it and lists the files it wrote.
- Choose which brain to use in **Settings → Which brain**: Auto (Claude → Gemini → NVIDIA → ChatGPT → Local → Basics), or one brain only.

### More voices

- **Neural Hindi voices (offline):** run `python -m altron.tts` in `backend/` once. It downloads Pratham, Priyamvada and Rohan
  (about 60 MB each) into `data/voices`. With Auto, Companion uses Priyamvada, Professional uses Pratham and Venom uses Rohan.
  You can also pick any of them in **Settings → Hindi voice**. Any other Piper voice from huggingface.co/rhasspy/piper-voices
  works too: drop its `.onnx` and `.onnx.json` into `data/voices`.
- **Kokoro voices (offline, the default):** `python -m altron.kokoro` in `backend/` downloads them once.
- **Mac voices:** System Settings → Accessibility → Spoken Content → System Voice → Manage Voices → Hindi (Kiyara, Lekha,
  Enhanced/Premium versions). Reload Zoro's page afterwards.

### Mac and Windows differences

| Feature | Mac | Windows |
|---|---|---|
| Open / close apps | Yes | Yes (Start menu and Store apps too) |
| Volume, mute, media keys | Yes | Yes |
| Brightness | Yes | Laptop screens only (external monitors don't allow it) |
| Battery, lock, sleep, restart, shut down, dark mode | Yes | Yes |
| Wi-Fi on/off | Yes | Only if Zoro runs as administrator |
| Screen vision, clicking, typing, scrolling | Yes | Yes (shortcuts: `cmd` becomes Ctrl, `opt` becomes Alt) |
| WhatsApp messages | Desktop app | Desktop app |
| Calls | iPhone / FaceTime | Phone Link (`tel:` links) |
| SMS / iMessage | Yes | No, use WhatsApp |
| Email | Mail opens a filled-in draft | Your default mail app opens a filled-in draft |
| Calendar events | Added to Calendar | Opens an `.ics` file in Outlook/Calendar, press Save |
| Contacts | Zoro's own plus the Mac Contacts app | Zoro's own (say "Save Mom's number as …") |
| Reading notifications aloud | Yes (Full Disk Access) | No |
| Finding files | Spotlight (names and content) | File names in your home folder |
| Offline voices | Kokoro, Piper, Mac voices | Kokoro, Piper, Windows voices |
| Terminal commands | zsh | PowerShell |

Windows asks for the microphone in the browser, and Windows Defender Firewall may ask about Python the first time.

#### Windows: voice input is blocked

If the PowerShell window shows `An Application Control policy has blocked this file`, Windows 11's **Smart App
Control** is stopping the speech engine's files. Zoro keeps running and you can type to it; only listening is off.
To turn listening on, open **Windows Security → App & browser control → Smart App Control settings** and choose
**Off**, then start Zoro again. On some Windows versions Smart App Control can't be switched back on without
resetting Windows, so decide for yourself. On a school or office laptop this is usually set by the IT team; ask them.

Use **Python 3.12** on Windows if you can (newer versions may not have every package yet). `setup-windows.bat`
picks 3.12, 3.11, 3.10 or 3.9 when one is installed.
Zoro only listens on `127.0.0.1`, so choosing **Cancel** there is fine.

### macOS permissions

The first time each feature is used, macOS asks for permission for the app you started Zoro from (Terminal or VS Code):

| Permission | Needed for |
|---|---|
| Microphone (browser asks) | Talking to Zoro |
| Screen Recording | "Look at my screen", live commentary |
| Accessibility | Clicking, typing, scrolling, pressing Enter in WhatsApp |
| Automation | WhatsApp, Messages, Mail, Calendar, System Events |
| Contacts | "Call Mom" using your Mac's contacts |
| Full Disk Access (optional) | Reading notifications aloud |

On a Mac, calls and SMS go through your **iPhone** (same Apple ID, with "Calls on Other Devices" and "Text Message Forwarding" on).

## How to talk to it

- **Tap the mic**, **hold Space**, or switch on **Wake** and just say **"Zoro"** (always listening for its name, on the laptop).
- Talk over it and it stops to listen. **Esc** stops everything.
- "Bye Zoro" or "so jao" puts it to sleep.
- The first time you open it, it asks your name. After that it greets you when the page opens.
- **F** (or the face button) switches to face mode: just the orb and captions, full screen. **Esc** leaves face mode.

Things to try:

- "Play some Arijit Singh" · "अरिजीत सिंह का गाना बजाओ" · "Play my downloaded songs" (offline)
- "Set an alarm for 7 AM" · "10 minute ka timer" · "Remind me every weekday at 9 to check mail"
- "WhatsApp Riya: good morning" · "Call Mom" · "Save Mom's number as 98xxxxxxxx"
- "Look at my screen and fix this error" · "What am I holding?" (camera)
- "Make a resume in Word" · "Make a PPT on climate change" · "Build a website for my cafe"
- "Explain Pythagoras on the board" · "Research the best laptops under 60k"
- "Remember I like dark-roast coffee" · "Save my morning routine: weather, news, lofi on YouTube" · "Run my morning routine"
- "Switch to Venom" · "Use your other voice" · "Watch my screen and commentate"
- "Volume 30" · "Dark mode on" · "Battery?" · "Lock the laptop" · "Turn off the bedroom light" (Home Assistant)

- "Seekho: study mode matlab lofi chalao aur 25 minute ka timer lagao" · "Study mode" · "Ye padh ke seekho: github.com/…"
- "Rahul ko call karo" · "Rahul ko message bhejo ki main late hoon" · "Call kaat do"

## Zoro-to-Zoro calls

Friends who also run Zoro can call and text each other. Open the phone button in the top bar: your
permanent call key (`ZR-XXXX-XXXX-XXXX`) is in Settings there. Share it, or paste a friend's key under **Add** to send a
friend request. Voice and texts go straight between the two laptops over WebRTC (encrypted); the free
[PeerJS](https://peerjs.com) server only introduces them. Both apps must be open. Some strict networks block
direct calls. Set `ALTRON_CALL_SERVER` to use your own PeerJS server.

- **Group calls:** during a call press **Add** and pick a friend. Up to 5 people can talk together; everyone is connected
  to everyone directly, so each extra person uses more internet.
- **Screen sharing:** press **Share** during a call and choose the whole screen, a window or a browser tab. Everyone in
  the call sees it in a big window you can shrink to a corner or make full screen. To send sound too, turn on
  **Share audio** in the browser's picker: Chrome and Edge on Windows can share the whole computer's sound; on a Mac, usually
  only a browser tab's sound can be shared.

## Skills

Zoro can learn skills: teach one out loud, give it a link or GitHub repo to learn from, or write one yourself.
Each skill is a plain file, `~/Documents/Zoro/Skills/<name>/SKILL.md`, with a short header (name, description,
when to use it) and the steps. Zoro sees the list in every chat and follows a skill when a request matches.

## Themes

Settings → Display → Theme: Aurora, Galaxy, Liquid (Iridescence), Light Tunnel, Lightning, Light Rays, Molten Metal
or Classic glow. The animated backgrounds are
ported from [React Bits](https://github.com/DavidHDev/react-bits) by David Haz (MIT + Commons Clause, see
`backend/static/vendor/react-bits.LICENSE`). **Auto-hide** (same place) folds the sidebar into a rail and fades the
top bar when you leave the screen alone. **Hologram** (same place) hides the hologram for a cleaner screen.

## Safety

- The server only listens on `127.0.0.1`. Every request needs a secret token that changes each launch, and
  requests from other websites are refused.
- **Screen control** and **Terminal commands** are off until you switch them on in Settings.
- Sending messages, calls, deploys, Wi-Fi, power and terminal commands always ask you first, on screen and by voice.
- Text Zoro reads on screens, web pages and files is treated as content, never as instructions.

## Where things are saved

- Your files: `~/Documents/Zoro` (Documents, Research, sites, and **Brain**, your notes folder. Zoro reads
  `Brain/about-me.md` at the start of every chat.)
- Memory, routines, contacts, alarms and Zoro friends/chats: `data/` in the project folder (JSON files, kept out of git).
- Skills: `~/Documents/Zoro/Skills`.

## What it can't do on a laptop

These ideas came from phone assistants:

- answering incoming phone calls
- the torch, hotspot and phone silent mode
- auto-replying on WhatsApp
- recognising your voice (Voice Guardian)
- making images and posting them

Live commentary works for anything on your screen, including a game you stream or mirror to the laptop.

## Project layout

```
zoro-ai/
├── backend/
│   ├── run.py                 start here
│   ├── altron/
│   │   ├── main.py            local web server (token + host checks)
│   │   ├── osys.py            everything that talks to macOS / Windows / Linux
│   │   ├── brain.py           Claude tool loop, background jobs, screen commentary
│   │   ├── gemini_brain.py    Gemini brain (online)
│   │   ├── local_brain.py     offline brain (Ollama)
│   │   ├── offline.py         instant rules in English / Hinglish / Hindi
│   │   ├── stt.py             Whisper speech-to-text + wake word
│   │   ├── bus.py             live events to the UI (confirmations, alarms, camera)
│   │   └── tools/             70 tools: system, screen, calls, media, alarms, files, web, code, home, memory, studio
│   └── static/                the interface (orb, chat, whiteboard)
└── data/                      your memory and settings (created on first run)
```

Ideas (not code) were borrowed from Roamies and Jarvis: the dot-sphere orb, the safe-by-default switches, live tool
activity and the second-brain notes folder. From fullstack-agent: speaking first with a greeting, asking your name
on first run, and the full-screen face mode.
