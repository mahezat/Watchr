"""The home server: search, stream relay, library, and the app itself."""
from __future__ import annotations

import asyncio
import collections
import contextlib
import hashlib
import json
import os
import shutil
import sys
import time
from pathlib import Path

import httpx
import yt_dlp
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import extract, proxy
from .library import Library

DATA_DIR = Path(os.environ.get("DATA_DIR", "./data"))
WEB_DIR = Path(os.environ.get("WEB_DIR", Path(__file__).resolve().parents[2] / "web"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
(DATA_DIR / "thumbs").mkdir(exist_ok=True)

@contextlib.asynccontextmanager
async def lifespan(_app):
    yield
    await client.aclose()


app = FastAPI(title="Watchr", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

# The copy of the app hosted on Vercel calls this server from another origin.
# Only the origins listed in ALLOWED_ORIGINS may (comma-separated, exact match).
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
if ALLOWED_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["x-player", "content-type", "range"],
        expose_headers=["content-range", "content-length", "accept-ranges"],
        max_age=86400,
    )
lib = Library(str(DATA_DIR / "library.db"))
client = httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(20.0, read=60.0),
                           limits=httpx.Limits(max_connections=64))
errors: collections.deque = collections.deque(maxlen=25)
search_cache: dict[str, tuple[float, dict]] = {}


def log_error(where: str, msg: str) -> None:
    errors.appendleft({"at": time.strftime("%Y-%m-%d %H:%M:%S"), "where": where, "error": msg})


@app.exception_handler(extract.ExtractError)
async def on_extract_error(request: Request, e: extract.ExtractError):
    log_error(request.url.path, e.message)
    return JSONResponse({"error": e.message}, status_code=e.status)


def same_app(request: Request) -> None:
    """State-changing calls must come from the app itself (blocks drive-by POSTs from other sites)."""
    if request.headers.get("x-player") != "1":
        raise HTTPException(403, "Missing app header")


async def resolve(source: str, id: str) -> dict:
    return await run_in_threadpool(extract.resolve, source, id)


# ---------------------------------------------------------------- search

@app.get("/api/search")
async def search(q: str = Query(..., min_length=1, max_length=200), source: str = "all"):
    sources = list(extract.SEARCHERS) if source == "all" else [source]
    if any(s not in extract.SEARCHERS for s in sources):
        raise HTTPException(400, "Unknown source")
    key = f"{source}|{q.strip().lower()}"
    hit = search_cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]

    async def one(s):
        try:
            return s, await run_in_threadpool(extract.SEARCHERS[s], q.strip()), None
        except extract.ExtractError as e:
            log_error(f"search:{s}", e.message)
            return s, [], e.message

    done = await asyncio.gather(*(one(s) for s in sources))
    body = {"q": q, "results": {s: r for s, r, _ in done}, "errors": {s: e for s, _, e in done if e}}
    if not body["errors"]:
        search_cache[key] = (time.time() + 600, body)
        if len(search_cache) > 500:
            search_cache.pop(next(iter(search_cache)))
    return body


# ----------------------------------------------------------------- tracks

@app.get("/api/track/{source}/{id}")
async def track(source: str, id: str):
    return extract.public_track(await resolve(source, id))


@app.post("/api/prepare/{source}/{id}", status_code=202, dependencies=[Depends(same_app)])
async def prepare(source: str, id: str):
    """Look up the next track early so it starts instantly."""
    async def warm():
        try:
            await resolve(source, id)
        except Exception:  # noqa: BLE001
            pass
    asyncio.create_task(warm())
    return {"ok": True}


@app.get("/api/up-next/{id}")
async def up_next(id: str):
    """Songs YouTube Music would play after this one (a radio)."""
    def get():
        wp = extract._ytmusic().get_watch_playlist(videoId=id, limit=25)
        out = []
        for t in wp.get("tracks") or []:
            vid = t.get("videoId")
            if not vid or vid == id:
                continue
            artists = ", ".join(a["name"] for a in t.get("artists") or [] if a.get("name"))
            secs = extract.clock_to_seconds(t.get("length"))
            thumb = extract.ytm_thumb({"videoId": vid, "thumbnails": t.get("thumbnail") or []})
            out.append(extract.item("youtube", vid, t.get("title"), artists, secs, thumb, origin="music", kind="song"))
        return out
    try:
        return {"tracks": await run_in_threadpool(get)}
    except Exception as e:  # noqa: BLE001
        log_error("up-next", str(e)[:200])
        return {"tracks": []}


# ----------------------------------------------------------------- stream

async def open_upstream(url: str, headers: dict, range_header: str | None):
    h = {k: v for k, v in headers.items() if k.lower() not in ("range", "host")}
    if range_header:
        h["Range"] = range_header
    return await client.send(client.build_request("GET", url, headers=h), stream=True)


async def relay(url: str, headers: dict, request: Request, youtube: bool):
    rng = proxy.clamp_range(request.headers.get("range"), youtube)
    up = await open_upstream(url, headers, rng)
    return up


@app.get("/api/stream/{source}/{id}")
async def stream(source: str, id: str, request: Request, kind: str = "audio"):
    if kind not in ("audio", "video"):
        raise HTTPException(400, "kind must be audio or video")
    for attempt in (0, 1):
        t = await resolve(source, id)
        f = t.get(kind)
        if not f:
            raise HTTPException(404, f"No {kind} for this one")
        if f["hls"]:
            tok = proxy.issue(f.get("manifest_url") or f["url"], f["headers"])
            return RedirectResponse(f"/api/hls/{tok}.m3u8", status_code=302)
        up = await relay(f["url"], f["headers"], request, source == "youtube")
        if up.status_code in (403, 410) and attempt == 0:
            # link expired or got refused: look it up again once
            await up.aclose()
            extract.forget(source, id)
            continue
        if up.status_code >= 400:
            await up.aclose()
            log_error("stream", f"{source}:{id} upstream {up.status_code}")
            raise HTTPException(502, "The stream was refused. Try again.")
        return StreamingResponse(up.aiter_raw(), status_code=up.status_code,
                                 headers=proxy.pass_headers(up.headers), background=BackgroundTask(up.aclose))
    raise HTTPException(502, "The stream was refused. Try again.")


@app.get("/api/hls/{tok}.m3u8")
async def hls(tok: str):
    found = proxy.lookup(tok)
    if not found:
        raise HTTPException(404, "Expired")
    url, headers = found
    r = await client.get(url, headers=headers)
    if r.status_code >= 400:
        raise HTTPException(502, "Playlist refused")
    body = proxy.rewrite_playlist(r.text, str(r.url), headers)
    return Response(body, media_type="application/vnd.apple.mpegurl", headers={"cache-control": "no-store"})


@app.get("/api/seg/{tok}")
async def seg(tok: str, request: Request):
    found = proxy.lookup(tok)
    if not found:
        raise HTTPException(404, "Expired")
    url, headers = found
    up = await open_upstream(url, headers, request.headers.get("range"))
    if up.status_code >= 400:
        await up.aclose()
        raise HTTPException(502, "Segment refused")
    return StreamingResponse(up.aiter_raw(), status_code=up.status_code,
                             headers=proxy.pass_headers(up.headers), background=BackgroundTask(up.aclose))


# ------------------------------------------------------------- thumbnails

@app.get("/api/thumb")
async def thumb(u: str):
    if not proxy.thumb_allowed(u):
        raise HTTPException(400, "Host not allowed")
    name = hashlib.sha256(u.encode()).hexdigest()
    path = DATA_DIR / "thumbs" / name
    meta = path.with_suffix(".type")
    if not path.exists():
        r = await client.get(u)
        ctype = r.headers.get("content-type", "")
        if r.status_code != 200 or not ctype.startswith("image/") or len(r.content) > 5_000_000:
            raise HTTPException(404, "No image")
        path.write_bytes(r.content)
        meta.write_text(ctype)
    ctype = meta.read_text() if meta.exists() else "image/jpeg"
    return FileResponse(path, media_type=ctype, headers={"cache-control": "public, max-age=604800, immutable"})


# ------------------------------------------------------------ sponsorblock

SB_CATEGORIES = ["sponsor", "selfpromo", "interaction", "music_offtopic"]
skip_cache: dict[str, tuple[float, list]] = {}


@app.get("/api/skip/{id}")
async def skips(id: str):
    """Segments to skip (sponsor reads, 'like and subscribe', talking in music videos).
    Asks SponsorBlock by a 4-character hash prefix, so it never learns which video."""
    hit = skip_cache.get(id)
    if hit and hit[0] > time.time():
        return {"segments": hit[1]}
    prefix = hashlib.sha256(id.encode()).hexdigest()[:4]
    segs: list = []
    try:
        r = await client.get(f"https://sponsor.ajay.app/api/skipSegments/{prefix}",
                             params={"categories": json.dumps(SB_CATEGORIES)}, timeout=6)
        if r.status_code == 200:
            for v in r.json():
                if v.get("videoID") == id:
                    segs = [{"start": s["segment"][0], "end": s["segment"][1], "category": s["category"]}
                            for s in v.get("segments", []) if s.get("actionType", "skip") == "skip"]
    except Exception as e:  # noqa: BLE001
        log_error("sponsorblock", str(e)[:200])
    skip_cache[id] = (time.time() + 6 * 3600, segs)
    return {"segments": segs}


# ---------------------------------------------------------------- library

@app.get("/api/library")
async def library():
    return {"saved": lib.saved(), "recent": lib.recent(), "most": lib.most_played()}


@app.put("/api/saved", dependencies=[Depends(same_app)])
async def save(track: dict):
    try:
        lib.save(track)
    except ValueError:
        raise HTTPException(400, "Bad track")
    return {"ok": True}


@app.delete("/api/saved/{source}/{id}", dependencies=[Depends(same_app)])
async def unsave(source: str, id: str):
    lib.unsave(f"{source}:{id}")
    return {"ok": True}


@app.post("/api/played", dependencies=[Depends(same_app)])
async def played(track: dict):
    try:
        lib.played(track)
    except ValueError:
        raise HTTPException(400, "Bad track")
    return {"ok": True}


# ----------------------------------------------------------------- status

@app.get("/api/status")
async def status():
    pot = "not reachable"
    try:
        r = await client.get(extract.POT_URL.rstrip("/") + "/ping", timeout=3)
        pot = "ok" if r.status_code == 200 else f"HTTP {r.status_code}"
    except Exception:  # noqa: BLE001
        pass
    return {
        "yt_dlp": yt_dlp.version.__version__,
        "js_runtime": shutil.which("deno") or shutil.which("node") or "missing",
        "po_token_provider": pot,
        "cookies": bool(extract.COOKIES_FILE and os.path.exists(extract.COOKIES_FILE)),
        "cached_tracks": len(extract._cache),
        "recent_errors": list(errors),
    }


@app.post("/api/update", dependencies=[Depends(same_app)])
async def update():
    """Update yt-dlp and friends, then restart (Docker brings the server back)."""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "pip", "install", "-q", "-U", "--root-user-action=ignore",
        "yt-dlp[default]", "bgutil-ytdlp-pot-provider", "ytmusicapi",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    out, _ = await proc.communicate()
    ok = proc.returncode == 0
    if ok:
        asyncio.get_running_loop().call_later(1.0, os._exit, 0)
    return {"ok": ok, "output": out.decode(errors="replace")[-1500:], "restarting": ok}


# --------------------------------------------------------------- the app

@app.get("/sw.js")
async def service_worker():
    return FileResponse(WEB_DIR / "sw.js", media_type="text/javascript",
                        headers={"cache-control": "no-cache", "service-worker-allowed": "/"})


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
