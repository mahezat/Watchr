"""Search for the Vercel version: YouTube Music songs and YouTube videos.

Search only. Playback happens on the phone through YouTube's official
embedded player, so no stream links are fetched here.
"""
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, quote_plus, urlparse
import json

import yt_dlp

_ytm = None


def ytmusic():
    global _ytm
    if _ytm is None:
        from ytmusicapi import YTMusic
        _ytm = YTMusic()
    return _ytm


def clock(s):
    if not isinstance(s, str) or not s.replace(":", "").isdigit():
        return None
    total = 0
    for part in s.split(":"):
        total = total * 60 + int(part)
    return total


def item(id, title, artist, duration, thumb, origin):
    return {"id": id, "title": title or "Untitled", "artist": artist or "",
            "duration": int(duration) if duration else None,
            "thumb": thumb or f"https://i.ytimg.com/vi/{id}/mqdefault.jpg", "origin": origin}


def songs(q, n=15):
    rs = ytmusic().search(q, filter="songs", limit=n) or []
    if not rs:
        rs = [r for r in ytmusic().search(q, limit=n * 2) or [] if r.get("resultType") in ("song", "video")]
    out = []
    for r in rs:
        if not r.get("videoId"):
            continue
        artists = ", ".join(a["name"] for a in r.get("artists") or [] if a.get("name"))
        thumbs = r.get("thumbnails") or []
        thumb = thumbs[-1]["url"] if thumbs else None
        if thumb and "googleusercontent.com" in thumb and "=w" in thumb:
            thumb = thumb.split("=w")[0] + "=w544-h544-l90-rj"
        out.append(item(r["videoId"], r.get("title"), artists,
                        r.get("duration_seconds") or clock(r.get("duration")), thumb, "music"))
    return out[:n]


def videos(q, n=15):
    url = f"https://www.youtube.com/results?search_query={quote_plus(q)}&sp=EgIQAQ%253D%253D"
    opts = {"quiet": True, "no_warnings": True, "skip_download": True,
            "extract_flat": "in_playlist", "playlistend": n}
    with yt_dlp.YoutubeDL(opts) as y:
        info = y.extract_info(url, download=False)
    out = []
    for e in info.get("entries") or []:
        if not e or not e.get("id") or e.get("live_status") in ("is_upcoming",):
            continue
        out.append(item(e["id"], e.get("title"), e.get("channel") or e.get("uploader"),
                        e.get("duration"), f"https://i.ytimg.com/vi/{e['id']}/mqdefault.jpg", "youtube"))
    return out


def up_next(video_id, n=20):
    wp = ytmusic().get_watch_playlist(videoId=video_id, limit=n + 5)
    out = []
    for t in wp.get("tracks") or []:
        vid = t.get("videoId")
        if not vid or vid == video_id:
            continue
        artists = ", ".join(a["name"] for a in t.get("artists") or [] if a.get("name"))
        thumbs = t.get("thumbnail") or []
        out.append(item(vid, t.get("title"), artists, clock(t.get("length")),
                        thumbs[-1]["url"] if thumbs else None, "music"))
    return out[:n]


class handler(BaseHTTPRequestHandler):
    def send(self, code, body, cache=0):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("cache-control", f"public, s-maxage={cache}" if cache else "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        qs = parse_qs(urlparse(self.path).query)
        q = (qs.get("q") or [""])[0].strip()[:200]
        after = (qs.get("next") or [""])[0].strip()[:20]
        try:
            if after:
                return self.send(200, {"tracks": up_next(after)}, cache=3600)
            if not q:
                return self.send(400, {"error": "Type something to search."})
            res, errs = {}, {}
            for name, fn in (("music", songs), ("youtube", videos)):
                try:
                    res[name] = fn(q)
                except Exception as e:  # noqa: BLE001
                    res[name], errs[name] = [], str(e)[:160]
            return self.send(200, {"q": q, "results": res, "errors": errs}, cache=600 if not errs else 0)
        except Exception as e:  # noqa: BLE001
            return self.send(500, {"error": str(e)[:200]})
