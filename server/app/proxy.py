"""Pass streams from YouTube/SoundCloud through to the phone.

Stream links only work from the IP that asked for them (the home box), so
the phone never fetches them directly. Only URLs that the server itself
resolved get a token; nothing else can be proxied.
"""
from __future__ import annotations

import hashlib
import re
import threading
import time
from urllib.parse import urljoin, urlparse

YT_CHUNK = 10 * 1024 * 1024  # googlevideo throttles bigger range requests

_tokens: dict[str, tuple[float, str, dict]] = {}
_tok_lock = threading.Lock()
TOKEN_TTL = 6 * 3600


def issue(url: str, headers: dict | None = None, ttl: float = TOKEN_TTL) -> str:
    tok = hashlib.sha256(url.encode()).hexdigest()[:32]
    with _tok_lock:
        _tokens[tok] = (time.time() + ttl, url, headers or {})
        if len(_tokens) > 20000:
            now = time.time()
            for k in [k for k, v in _tokens.items() if v[0] < now]:
                _tokens.pop(k, None)
    return tok


def lookup(tok: str) -> tuple[str, dict] | None:
    v = _tokens.get(tok)
    if not v or v[0] < time.time():
        return None
    return v[1], v[2]


_URI_ATTR = re.compile(r'URI="([^"]+)"')


def rewrite_playlist(text: str, base_url: str, headers: dict, prefix: str = "/api/hls") -> str:
    """Point every URI in an m3u8 at our own /api/hls (playlists) or /api/seg (media)."""
    is_master = "#EXT-X-STREAM-INF" in text or "#EXT-X-MEDIA:" in text

    def route(uri: str, playlist: bool) -> str:
        tok = issue(urljoin(base_url, uri), headers)
        return f"{prefix}/{tok}.m3u8" if playlist else f"/api/seg/{tok}"

    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            out.append(line)
        elif s.startswith("#"):
            if 'URI="' in s:
                # In a master: EXT-X-MEDIA points at playlists. Elsewhere (KEY, MAP): media.
                playlist = is_master and s.startswith("#EXT-X-MEDIA")
                s = _URI_ATTR.sub(lambda m: f'URI="{route(m.group(1), playlist)}"', s)
            out.append(s)
        else:
            out.append(route(s, is_master))
    return "\n".join(out) + "\n"


def clamp_range(range_header: str | None, is_youtube: bool) -> str | None:
    """Keep YouTube range requests under 10 MB. Browsers handle the short 206 fine."""
    if not range_header or not is_youtube:
        return range_header
    m = re.match(r"bytes=(\d+)-(\d*)$", range_header.strip())
    if not m:
        return range_header
    start = int(m.group(1))
    end = int(m.group(2)) if m.group(2) else None
    if end is None or end - start + 1 > YT_CHUNK:
        end = start + YT_CHUNK - 1
    return f"bytes={start}-{end}"


PASS_HEADERS = ("content-type", "content-length", "content-range", "accept-ranges", "last-modified")


def pass_headers(upstream_headers) -> dict:
    h = {k: upstream_headers[k] for k in PASS_HEADERS if k in upstream_headers}
    h["cache-control"] = "no-store"
    h.setdefault("accept-ranges", "bytes")
    return h


# Thumbnails: only these hosts, so /api/thumb can't be pointed anywhere else.
THUMB_HOSTS = (
    "i.ytimg.com", "i1.ytimg.com", "i2.ytimg.com", "i3.ytimg.com", "i4.ytimg.com", "i9.ytimg.com",
    "yt3.ggpht.com", "yt3.googleusercontent.com", "lh3.googleusercontent.com",
    "i1.sndcdn.com", "i2.sndcdn.com", "i3.sndcdn.com", "i4.sndcdn.com",
)


def thumb_allowed(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    return u.scheme == "https" and u.hostname in THUMB_HOSTS and not u.username and u.port in (None, 443)
