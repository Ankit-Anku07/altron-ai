# Altron: a voice assistant for your Mac

Talk to your laptop in Hindi, English or Hinglish. Altron listens for "Hey Altron" and can see your screen. It
opens apps, plays music, sets alarms, sends WhatsApp messages, calls through your iPhone, writes Word/Excel/PPT/PDF
files, builds websites, teaches on a whiteboard and remembers what matters to you.

It has four brains, and it works **fully offline** too:

| Brain | When | What it can do |
|---|---|---|
| **Claude** (online) | Claude is set up and the internet is on | Everything: screen vision, web search, deep research, websites, whiteboard, long tasks |
| **Gemini** (online) | Gemini key in `backend/.env`, internet on, Claude not set up | Talking and every laptop action, screen and camera vision, research, websites, live commentary |
| **Local AI** (offline) | Ollama is running with `qwen2.5:3b` | Chat and general questions, plus about 45 laptop actions, all on your Mac |
| **Basics** (offline) | Nothing else is available | Instant commands: apps, music, volume, alarms, timers, reminders, memory, calls, WhatsApp |

Speech recognition (Whisper), voices (macOS) and the wake word always run on the laptop, so with the local brain
nothing leaves your Mac.

## Run it

```bash
cd altron-ai
source .venv/bin/activate
cd backend
python run.py
```

It opens http://127.0.0.1:8765 in your browser. The first start downloads the speech model once (about 480 MB).

First-time setup (only if the `.venv` folder is missing):

```bash
cd altron-ai
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### Connect a brain

- **Claude (online):** run `ant auth login` once, or put `ANTHROPIC_API_KEY=...` in `backend/.env`, then restart.
  If Claude Code warns that its own `/login` is expiring, run `/login` there first.
- **Gemini (online):** put `GEMINI_API_KEY=...` in `backend/.env` (a free key from https://aistudio.google.com/apikey).
  The free tier allows about 20 requests a day per model. Each command uses 1–3 requests, so when
  `gemini-flash-latest` runs out, Altron moves to `gemini-flash-lite-latest`, and then to the local brain.
- **Local AI (offline):** `brew install ollama`, then `ollama pull qwen2.5:3b`. Altron starts Ollama itself if it isn't running.
  So it can see your screen offline as well: `ollama pull moondream` and set `ALTRON_LOCAL_VISION=moondream` in `backend/.env`.
- **Coding agent (OpenCode):** `brew install opencode`. "Code a todo app" or "Build a website for my cafe" asks you first,
  then runs OpenCode in the background and opens the result when it finishes. Online it uses OpenCode's free default model
  (about 15 s for a simple page). Offline it runs on Ollama through a profile Altron creates, `altron-coder` (qwen2.5:3b with a
  16k context), which took about 2 minutes on a simple page. A 3B model is slow and weak at bigger projects: for better offline
  code run `ollama pull qwen2.5-coder:7b` and set `OPENCODE_OFFLINE_MODEL=ollama/qwen2.5-coder:7b`. If the model keeps repeating
  the same edit, Altron stops it and lists the files it wrote.
- Choose which brain to use in **Settings → Which brain**: Auto (Claude → Gemini → Local → Basics), Claude, Gemini or Local only.

### More voices

- **Neural Hindi voices (offline):** run `python -m altron.tts` in `backend/` once. It downloads Pratham, Priyamvada and Rohan
  (about 60 MB each) into `data/voices`. With Auto, Companion uses Priyamvada, Professional uses Pratham and Venom uses Rohan.
  You can also pick any of them in **Settings → Hindi voice**. Any other Piper voice from huggingface.co/rhasspy/piper-voices
  works too: drop its `.onnx` and `.onnx.json` into `data/voices`.
- **Mac voices:** System Settings → Accessibility → Spoken Content → System Voice → Manage Voices → Hindi (Kiyara, Lekha,
  Enhanced/Premium versions). Reload Altron's page afterwards.

### macOS permissions

The first time each feature is used, macOS asks for permission for the app you started Altron from (Terminal or VS Code):

| Permission | Needed for |
|---|---|
| Microphone (browser asks) | Talking to Altron |
| Screen Recording | "Look at my screen", live commentary |
| Accessibility | Clicking, typing, scrolling, pressing Enter in WhatsApp |
| Automation | WhatsApp, Messages, Mail, Calendar, System Events |
| Contacts | "Call Mom" using your Mac's contacts |
| Full Disk Access (optional) | Reading notifications aloud |

Calls and SMS go through your **iPhone** (same Apple ID, with "Calls on Other Devices" and "Text Message Forwarding" on).

## How to talk to it

- **Tap the mic**, **hold Space**, or switch on **Hey Altron** (always listening for the wake word, on the laptop).
- Talk over it and it stops to listen. **Esc** stops everything.
- "Bye Altron" or "so jao" puts it to sleep.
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

## Safety

- The server only listens on `127.0.0.1`. Every request needs a secret token that changes each launch, and
  requests from other websites are refused.
- **Screen control** and **Terminal commands** are off until you switch them on in Settings.
- Sending messages, calls, deploys, Wi-Fi, power and terminal commands always ask you first, on screen and by voice.
- Text Altron reads on screens, web pages and files is treated as content, never as instructions.

## Where things are saved

- Your files: `~/Documents/Altron` (Documents, Research, sites, and **Brain**, your notes folder. Altron reads
  `Brain/about-me.md` at the start of every chat.)
- Memory, routines, contacts and alarms: `altron-ai/data/` (JSON files, kept out of git).

## What it can't do on a laptop

These ideas came from phone assistants:

- answering incoming phone calls
- the torch, hotspot and phone silent mode
- auto-replying on WhatsApp
- recognising your voice (Voice Guardian)
- making images and posting them

Live commentary works for anything on your screen, including a game you stream or mirror to the Mac.

## Project layout

```
altron-ai/
├── backend/
│   ├── run.py                 start here
│   ├── altron/
│   │   ├── main.py            local web server (token + host checks)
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
