"""Search and stream lookup for YouTube, YouTube Music and SoundCloud.

Everything that touches yt-dlp or ytmusicapi lives here. The rest of the
server only sees plain dicts ("items" for search results, "tracks" for
resolved streams).
"""
from __future__ import annotations

import os
import threading
import time
from urllib.parse import parse_qs, quote_plus, urlparse

import yt_dlp

POT_URL = os.environ.get("POT_URL", "http://127.0.0.1:4416")
COOKIES_FILE = os.environ.get("COOKIES_FILE", "")
YT_CLIENTS = [c for c in os.environ.get("YT_CLIENTS", "").split(",") if c]

SOURCES = ("youtube", "soundcloud")


class ExtractError(Exception):
    """A lookup failed. `message` is safe to show in the app."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


def ydl_opts(**extra) -> dict:
    yt_args: dict = {}
    if YT_CLIENTS:
        yt_args["player_client"] = YT_CLIENTS
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "socket_timeout": 15,
        "extractor_args": {
            # PO tokens come from the bgutil container (see docker-compose.yml)
            "youtubepot-bgutilhttp": {"base_url": [POT_URL]},
            **({"youtube": yt_args} if yt_args else {}),
        },
    }
    if COOKIES_FILE and os.path.exists(COOKIES_FILE):
        opts["cookiefile"] = COOKIES_FILE
    opts.update(extra)
    return opts


def friendly(err: Exception) -> ExtractError:
    text = str(err)
    if "confirm you" in text and "bot" in text:
        return ExtractError("YouTube wants a bot check. See 'If YouTube asks for a bot check' in SETUP.md.")
    if "Private video" in text or "unavailable" in text.lower():
        return ExtractError("This one isn't available.", 404)
    if "age" in text.lower() and "sign in" in text.lower():
        return ExtractError("YouTube needs a signed-in account for this one (age check).", 403)
    return ExtractError("Couldn't load this. Try again, or update yt-dlp from the Status page.")


# ---------------------------------------------------------------- items

def item(source, id, title, artist, duration, thumb, origin=None, kind="video"):
    return {
        "source": source,
        "id": str(id),
        "key": f"{source}:{id}",
        "title": title or "Untitled",
        "artist": artist or "",
        "duration": int(duration) if duration else None,
        "thumb": thumb or "",
        "origin": origin or source,
        "kind": kind,
    }


def yt_thumb(entry: dict) -> str:
    thumbs = entry.get("thumbnails") or []
    if thumbs:
        best = max(thumbs, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
        if best.get("url"):
            return best["url"]
    return f"https://i.ytimg.com/vi/{entry['id']}/mqdefault.jpg"


def sc_thumb(entry: dict) -> str:
    thumbs = entry.get("thumbnails") or []
    url = ""
    for t in thumbs:
        if t.get("id") == "t500x500" or "t500x500" in (t.get("url") or ""):
            return t["url"]
        url = t.get("url") or url
    return url.replace("-large.", "-t500x500.") if url else ""


# --------------------------------------------------------------- search

def search_youtube(q: str, n: int = 15) -> list[dict]:
    # sp=EgIQAQ%3D%3D limits results to videos (no channels or playlists)
    url = f"https://www.youtube.com/results?search_query={quote_plus(q)}&sp=EgIQAQ%253D%253D"
    try:
        with yt_dlp.YoutubeDL(ydl_opts(extract_flat="in_playlist", playlistend=n)) as y:
            info = y.extract_info(url, download=False)
    except Exception as e:  # noqa: BLE001
        raise friendly(e) from e
    out = []
    for e in info.get("entries") or []:
        if not e or not e.get("id") or e.get("live_status") == "is_upcoming":
            continue
        out.append(item("youtube", e["id"], e.get("title"), e.get("channel") or e.get("uploader"),
                        e.get("duration"), yt_thumb(e),
                        kind="live" if e.get("live_status") == "is_live" else "video"))
    return out


_ytm = None
_ytm_lock = threading.Lock()


def _ytmusic():
    global _ytm
    with _ytm_lock:
        if _ytm is None:
            from ytmusicapi import YTMusic
            _ytm = YTMusic()
        return _ytm


def ytm_thumb(r: dict) -> str:
    thumbs = r.get("thumbnails") or []
    if not thumbs:
        return f"https://i.ytimg.com/vi/{r['videoId']}/mqdefault.jpg"
    url = thumbs[-1]["url"]
    # lh3 artwork takes a size suffix; ask for a square big enough for the player
    if "googleusercontent.com" in url and "=w" in url:
        url = url.split("=w")[0] + "=w544-h544-l90-rj"
    return url


def clock_to_seconds(s) -> int | None:
    """'4:12' or '1:02:03' -> seconds."""
    if not isinstance(s, str) or not s.replace(":", "").isdigit():
        return None
    total = 0
    for part in s.split(":"):
        total = total * 60 + int(part)
    return total


def search_music(q: str, n: int = 12) -> list[dict]:
    try:
        ytm = _ytmusic()
        results = ytm.search(q, filter="songs", limit=n) or []
        if not results:
            # The songs filter sometimes comes back empty; use the mixed results
            results = [r for r in ytm.search(q, limit=n * 2) or []
                       if r.get("resultType") in ("song", "video")]
    except Exception as e:  # noqa: BLE001
        raise ExtractError("YouTube Music search failed.") from e
    out = []
    for r in results:
        vid = r.get("videoId")
        if not vid:
            continue
        artists = ", ".join(a["name"] for a in r.get("artists") or [] if a.get("name"))
        out.append(item("youtube", vid, r.get("title"), artists,
                        r.get("duration_seconds") or clock_to_seconds(r.get("duration")),
                        ytm_thumb(r), origin="music",
                        kind="song" if r.get("resultType", "song") == "song" else "video"))
        if len(out) >= n:
            break
    return out


def search_soundcloud(q: str, n: int = 12) -> list[dict]:
    try:
        with yt_dlp.YoutubeDL(ydl_opts(extract_flat="in_playlist")) as y:
            info = y.extract_info(f"scsearch{n}:{q}", download=False)
    except Exception as e:  # noqa: BLE001
        raise friendly(e) from e
    out = []
    for e in info.get("entries") or []:
        if not e or not e.get("id"):
            continue
        # Go+ tracks only stream a 30.0 s preview; full tracks have fractional lengths
        if e.get("duration") == 30.0:
            continue
        out.append(item("soundcloud", e["id"], e.get("title"), e.get("uploader"),
                        e.get("duration"), sc_thumb(e), kind="track"))
    return out


SEARCHERS = {"youtube": search_youtube, "music": search_music, "soundcloud": search_soundcloud}


# -------------------------------------------------------------- resolve

def page_url(source: str, id: str) -> str:
    if source == "youtube":
        return f"https://www.youtube.com/watch?v={id}"
    if source == "soundcloud":
        return f"https://api.soundcloud.com/tracks/{id}"
    raise ExtractError("Unknown source.", 400)


def is_hls(f: dict) -> bool:
    return (f.get("protocol") or "").startswith("m3u8")


def pick_audio(formats: list[dict]) -> dict | None:
    """Best audio for an <audio> element on iPhone: progressive AAC first."""
    cands = []
    for f in formats:
        if not f.get("url") or "preview" in (f.get("format_id") or ""):
            continue
        if f.get("vcodec") not in (None, "none") or f.get("acodec") in (None, "none"):
            continue
        acodec = (f.get("acodec") or "").lower()
        codec_rank = 0 if acodec.startswith("mp4a") or f.get("ext") == "m4a" else 1 if "mp3" in acodec else 2
        proto_rank = 1 if is_hls(f) else 0
        cands.append(((proto_rank, codec_rank, -(f.get("abr") or 0)), f))
    if not cands:
        return None
    return min(cands, key=lambda c: c[0])[1]


def pick_video(formats: list[dict]) -> dict | None:
    """Video with sound: HLS (adaptive, plays natively on iPhone) or a muxed file."""
    hls = [f for f in formats if f.get("url") and is_hls(f) and f.get("vcodec") not in (None, "none")
           and (f.get("height") or 0) <= 1080]
    if hls:
        return max(hls, key=lambda f: (f.get("acodec") not in (None, "none"), f.get("height") or 0))
    muxed = [f for f in formats if f.get("url") and not is_hls(f)
             and f.get("vcodec") not in (None, "none") and f.get("acodec") not in (None, "none")]
    if muxed:
        return max(muxed, key=lambda f: f.get("height") or 0)
    return None


def slim(f: dict | None) -> dict | None:
    if not f:
        return None
    return {
        "format_id": f.get("format_id"),
        "url": f["url"],
        "manifest_url": f.get("manifest_url"),
        "hls": is_hls(f),
        "ext": f.get("ext"),
        "headers": f.get("http_headers") or {},
        "height": f.get("height"),
    }


def ttl_for(source: str, f: dict | None) -> float:
    if source == "youtube" and f:
        exp = parse_qs(urlparse(f["url"]).query).get("expire", [None])[0]
        if exp and exp.isdigit():
            return max(60.0, min(int(exp) - time.time() - 600, 4 * 3600))
        return 3 * 3600
    return 10 * 60


_cache: dict[str, tuple[float, dict]] = {}
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def forget(source: str, id: str) -> None:
    _cache.pop(f"{source}:{id}", None)


def resolve(source: str, id: str) -> dict:
    """Look up the stream for one track. Cached until its links expire."""
    if source not in SOURCES:
        raise ExtractError("Unknown source.", 400)
    key = f"{source}:{id}"
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    with _lock_for(key):  # one lookup per track even if the phone asks twice
        hit = _cache.get(key)
        if hit and hit[0] > time.time():
            return hit[1]
        try:
            with yt_dlp.YoutubeDL(ydl_opts()) as y:
                info = y.extract_info(page_url(source, id), download=False)
        except ExtractError:
            raise
        except Exception as e:  # noqa: BLE001
            raise friendly(e) from e
        formats = info.get("formats") or []
        audio, video = pick_audio(formats), pick_video(formats)
        if source == "soundcloud" and not audio:
            if any("preview" in (f.get("format_id") or "") for f in formats):
                raise ExtractError("SoundCloud only gives a 30-second preview of this one.", 409)
        if not audio and not video:
            raise ExtractError("No playable stream found.", 404)
        if source == "youtube":
            title, artist = info.get("track") or info.get("title"), info.get("artist") or info.get("channel")
            thumb, kind = yt_thumb(info), "video"
        else:
            title, artist = info.get("title"), info.get("uploader")
            thumb, kind = sc_thumb(info), "track"
        track = {
            **item(source, id, title, artist or info.get("uploader"), info.get("duration"), thumb, kind=kind),
            "audio": slim(audio),
            "video": slim(video),
            "live": info.get("live_status") == "is_live",
        }
        _cache[key] = (time.time() + ttl_for(source, audio or video), track)
        return track


def public_track(t: dict) -> dict:
    """What the app sees: no upstream URLs, just what can be played."""
    out = {k: v for k, v in t.items() if k not in ("audio", "video")}
    out["audio"] = ({"type": "hls" if t["audio"]["hls"] else "file"} if t.get("audio") else None)
    out["video"] = ({"type": "hls" if t["video"]["hls"] else "file", "height": t["video"].get("height")}
                    if t.get("video") else None)
    return out
