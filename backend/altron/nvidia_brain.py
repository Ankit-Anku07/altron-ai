"""NVIDIA brain (online, free credits from build.nvidia.com): NVIDIA-hosted open models with all of Zoro's tools.

Key: NVIDIA_API_KEY in backend/.env (saved there by Settings -> Brain -> NVIDIA).
Model: NVIDIA_MODEL, picked on connect from PREFERRED (fast, uses tools well, speaks Hinglish);
if it is down, BACKUP answers instead. Same Chat Completions API as ChatGPT (see openai_brain.ChatBrain).
"""
import re

from .openai_brain import ChatBrain

# best first: tested for tool calls, speed (a few seconds) and natural Hinglish
PREFERRED = ["nvidia/nemotron-3.5-super-vl-120b-a12b", "minimaxai/minimax-m3.1-flash", "mistralai/mistral-large-4-1t-a52b",
             "moonshotai/kimi-k3.1-pro"]
BACKUP = "minimaxai/minimax-m3.1-flash"


def _pick(ids):
    for m in PREFERRED:
        if m in ids:
            return m
    chat = [m for m in ids if not re.search(r"embed|guard|safety|reward|clip|retriever|detector|translate|pii|starcoder|decider", m)]
    return chat[0] if chat else PREFERRED[0]


BRAIN = ChatBrain("NVIDIA", "NVIDIA", "https://integrate.api.nvidia.com/v1", PREFERRED[0],
                  r"nvapi-[A-Za-z0-9_\-]{20,200}", "it starts with nvapi-", _pick, check_with_chat=True,
                  backup_models=[BACKUP], vision=lambda m: bool(re.search(r"(^|-)vl(-|$)|vision|omni", m)))
key, model, available, status = BRAIN.key, BRAIN.model, BRAIN.available, BRAIN.status
connect, disconnect, run_loop, handle = BRAIN.connect, BRAIN.disconnect, BRAIN.run_loop, BRAIN.handle
complete, job, reset = BRAIN.complete, BRAIN.job, BRAIN.reset
