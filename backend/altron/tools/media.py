"""Music & video: YouTube and Spotify."""
import re
import urllib.parse

import httpx

from .. import osys
from . import S, tool
from .system import resolve_app

UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/124 Safari/537.36", "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8"}


def first_youtube_video(query):
    url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote(query)
    try:
        html = httpx.get(url, headers=UA, timeout=10, follow_redirects=True).text
    except httpx.HTTPError:
        return None, url
    m = re.search(r'"videoRenderer":\{"videoId":"([\w-]{11})".{0,1500}?"title":\{"runs":\[\{"text":"(.*?)"\}',
                  html)
    if m:
        title = m.group(2).encode().decode("unicode_escape", "ignore")
        try:
            title = title.encode("latin-1").decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
        return (m.group(1), title), url
    m = re.search(r'"videoId":"([\w-]{11})"', html)
    return ((m.group(1), query) if m else None), url


@tool("play_youtube", "Play a song or video on YouTube (opens and starts the top result).",
      {"query": S("What to play, e.g. 'Arijit Singh songs', 'lofi beats'")}, ["query"])
def play_youtube(ctx, query):
    ctx.status("Finding %s on YouTube" % query)
    hit, search_url = first_youtube_video(query)
    if not hit:
        osys.open_target(search_url)
        return "Opened YouTube search for %s." % query
    vid, title = hit
    osys.open_target("https://www.youtube.com/watch?v=%s&autoplay=1" % vid)
    return "Playing \"%s\" on YouTube." % title


@tool("play_spotify", "Play music on Spotify (app if installed, otherwise the Spotify website).",
      {"query": S("Song, artist or playlist")}, ["query"])
def play_spotify(ctx, query):
    if resolve_app("spotify"):
        osys.open_target("spotify:search:" + urllib.parse.quote(query))
        return ("Opened Spotify search for %s. Say 'play' or ask me to click the first song "
                "(needs screen control)." % query)
    osys.open_target("https://open.spotify.com/search/" + urllib.parse.quote(query))
    return "Spotify isn't installed, so I opened Spotify on the web for %s." % query


@tool("play_local_music", "Play songs saved on this computer (works with no internet). Finds audio/video files by "
      "name, artist or album and plays them in VLC or Music.",
      {"query": S("Song, artist, album, or 'anything' for a shuffle")}, ["query"])
def play_local_music(ctx, query):
    import random
    from pathlib import Path
    roots = [Path.home() / d for d in ("Music", "Downloads", "Desktop", "Documents", "Movies", "Videos")]
    words = [w for w in query.lower().split() if w not in ("anything", "some", "song", "songs", "music", "gaana", "गाना")]
    found = []
    if osys.IS_MAC:     # Spotlight also matches artist/album tags
        kinds = "(kMDItemContentTypeTree == 'public.audio' || kMDItemContentTypeTree == 'public.movie')"
        cond = kinds
        if words:
            cond += " && (" + " && ".join("(kMDItemFSName == '*%s*'cd || kMDItemAuthors == '*%s*'cd || kMDItemAlbum == '*%s*'cd || kMDItemTitle == '*%s*'cd)"
                                          % ((re.sub(r"['\"*\\\\]", "", w),) * 4) for w in words) + ")"
        for r in roots:
            if r.exists():
                try:
                    found += [l for l in osys.run(["mdfind", "-onlyin", str(r), cond], timeout=15).splitlines() if l]
                except Exception:
                    pass
        found = [f for f in found if not f.endswith((".app", ".aiff")) and "/Library/" not in f]
    else:               # by file name
        found = osys.walk_find(roots, words, exts=AUDIO_EXTS, limit=200)
    if not found:
        return "I couldn't find '%s' in your Music, Downloads, Desktop or Documents folders." % query
    if not words:
        random.shuffle(found)
    picks = found[:25]
    app = resolve_app("vlc")
    app = app if app and app.lower().startswith("vlc") else None
    osys.open_with(app, picks)
    return "Playing %s%s." % (Path(picks[0]).stem, " and %d more" % (len(picks) - 1) if app and len(picks) > 1 else "")


AUDIO_EXTS = (".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".wma", ".mp4", ".mkv", ".webm", ".avi", ".mov")
