import os
import tempfile

os.environ["DATA_DIR"] = tempfile.mkdtemp()

import httpx
import pytest
from fastapi.testclient import TestClient

from app import extract, main, proxy

AUDIO = b"".join(bytes([i % 256]) for i in range(30000))
H = {"x-player": "1"}


def body(status, data, headers):
    # stream=, not content=, so the server can read it as a live stream
    return httpx.Response(status, stream=httpx.ByteStream(data), headers=headers)


def fake_upstream(request: httpx.Request) -> httpx.Response:
    url = str(request.url)
    if url.startswith("https://rr1.googlevideo.com/audio"):
        rng = request.headers.get("range")
        if "expired" in url:
            return httpx.Response(403)
        if rng:
            a, b = rng.split("=")[1].split("-")
            a, b = int(a), min(int(b), len(AUDIO) - 1)
            return body(206, AUDIO[a:b + 1], {
                "content-type": "audio/mp4", "content-range": f"bytes {a}-{b}/{len(AUDIO)}",
                "content-length": str(b - a + 1)})
        return body(200, AUDIO, {"content-type": "audio/mp4"})
    if url.startswith("https://manifest.googlevideo.com/master.m3u8"):
        return httpx.Response(200, text="#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nvariant/720.m3u8\n")
    if url.startswith("https://manifest.googlevideo.com/variant/720.m3u8"):
        return httpx.Response(200, text="#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:5,\nhttps://rr2.googlevideo.com/sq/1\n#EXT-X-ENDLIST\n")
    if url.startswith("https://rr2.googlevideo.com/sq/1"):
        return body(200, b"SEGMENT", {"content-type": "video/mp2t"})
    if url.startswith("https://i.ytimg.com/"):
        return httpx.Response(200, content=b"\xff\xd8jpeg", headers={"content-type": "image/jpeg"})
    if url.startswith("https://sponsor.ajay.app/"):
        return httpx.Response(200, json=[{"videoID": "abc", "segments": [
            {"segment": [10.0, 20.0], "category": "sponsor", "actionType": "skip"}]},
            {"videoID": "zzz", "segments": [{"segment": [1, 2], "category": "sponsor"}]}])
    return httpx.Response(404)


def track_with(audio_url, video=None):
    return {**extract.item("youtube", "abc", "Song", "Artist", 200, "https://i.ytimg.com/vi/abc/mqdefault.jpg"),
            "audio": {"format_id": "140", "url": audio_url, "hls": False, "ext": "m4a", "headers": {}, "height": None},
            "video": video, "live": False}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "client", httpx.AsyncClient(transport=httpx.MockTransport(fake_upstream)))
    extract._cache.clear()
    return TestClient(main.app)


def test_stream_range_is_relayed(client, monkeypatch):
    monkeypatch.setattr(extract, "resolve", lambda s, i: track_with("https://rr1.googlevideo.com/audio?expire=9999999999"))
    r = client.get("/api/stream/youtube/abc", headers={"range": "bytes=100-199"})
    assert r.status_code == 206
    assert r.content == AUDIO[100:200]
    assert r.headers["content-range"] == f"bytes 100-199/{len(AUDIO)}"
    assert r.headers["cache-control"] == "no-store"


def test_stream_retries_once_after_expired_link(client, monkeypatch):
    calls = []

    def resolve(s, i):
        calls.append(1)
        url = "https://rr1.googlevideo.com/audio?expired=1" if len(calls) == 1 else "https://rr1.googlevideo.com/audio?ok"
        return track_with(url)

    monkeypatch.setattr(extract, "resolve", resolve)
    r = client.get("/api/stream/youtube/abc", headers={"range": "bytes=0-9"})
    assert r.status_code == 206 and len(calls) == 2


def test_video_hls_is_rewritten_through_server(client, monkeypatch):
    video = {"format_id": "95", "url": "https://manifest.googlevideo.com/variant/720.m3u8",
             "manifest_url": "https://manifest.googlevideo.com/master.m3u8", "hls": True,
             "ext": "mp4", "headers": {}, "height": 720}
    monkeypatch.setattr(extract, "resolve", lambda s, i: track_with("https://rr1.googlevideo.com/audio", video))
    r = client.get("/api/stream/youtube/abc?kind=video", follow_redirects=False)
    assert r.status_code == 302
    master = client.get(r.headers["location"]).text
    assert "googlevideo" not in master
    variant_path = [l for l in master.splitlines() if l.startswith("/api/hls/")][0]
    variant = client.get(variant_path).text
    assert "googlevideo" not in variant
    seg_path = [l for l in variant.splitlines() if l.startswith("/api/seg/")][0]
    assert client.get(seg_path).content == b"SEGMENT"
    assert 'URI="/api/seg/' in variant  # the init segment is proxied too


def test_unknown_tokens_are_refused(client):
    assert client.get("/api/seg/deadbeef").status_code == 404
    assert client.get("/api/hls/deadbeef.m3u8").status_code == 404


def test_thumb_allowlist(client):
    assert client.get("/api/thumb", params={"u": "https://evil.example/x.jpg"}).status_code == 400
    assert client.get("/api/thumb", params={"u": "http://i.ytimg.com/x.jpg"}).status_code == 400
    assert client.get("/api/thumb", params={"u": "https://i.ytimg.com@evil.example/x"}).status_code == 400
    r = client.get("/api/thumb", params={"u": "https://i.ytimg.com/vi/abc/mqdefault.jpg"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"


def test_sponsorblock_only_returns_this_video(client):
    r = client.get("/api/skip/abc").json()
    assert r["segments"] == [{"start": 10.0, "end": 20.0, "category": "sponsor"}]


def test_search_merges_sources_and_reports_failures(client, monkeypatch):
    def boom(q):
        raise extract.ExtractError("SoundCloud is down")
    monkeypatch.setitem(extract.SEARCHERS, "youtube", lambda q: [extract.item("youtube", "a", "A", "x", 60, "")])
    monkeypatch.setitem(extract.SEARCHERS, "music", lambda q: [extract.item("youtube", "b", "B", "y", 60, "", origin="music")])
    monkeypatch.setitem(extract.SEARCHERS, "soundcloud", boom)
    r = client.get("/api/search", params={"q": "unique query 1"}).json()
    assert [t["id"] for t in r["results"]["youtube"]] == ["a"]
    assert r["results"]["music"][0]["origin"] == "music"
    assert r["errors"] == {"soundcloud": "SoundCloud is down"}


def test_library_needs_app_header_and_round_trips(client):
    t = extract.item("youtube", "abc", "Song", "Artist", 200, "")
    assert client.put("/api/saved", json=t).status_code == 403
    assert client.put("/api/saved", json=t, headers=H).status_code == 200
    assert client.post("/api/played", json=t, headers=H).status_code == 200
    lib = client.get("/api/library").json()
    assert lib["saved"][0]["key"] == "youtube:abc"
    assert lib["recent"][0]["title"] == "Song"
    assert client.delete("/api/saved/youtube/abc", headers=H).status_code == 200
    assert client.get("/api/library").json()["saved"] == []
    assert client.put("/api/saved", json={"source": "file", "id": "/etc/passwd"}, headers=H).status_code == 400


def test_extract_errors_are_friendly(client, monkeypatch):
    def resolve(s, i):
        raise extract.friendly(Exception("Sign in to confirm you're not a bot"))
    monkeypatch.setattr(extract, "resolve", resolve)
    r = client.get("/api/track/youtube/abc")
    assert r.status_code == 502 and "bot check" in r.json()["error"]


# ---- pure functions

def test_pick_audio_prefers_progressive_aac():
    fmts = [
        {"format_id": "251", "url": "u1", "vcodec": "none", "acodec": "opus", "ext": "webm", "abr": 160, "protocol": "https"},
        {"format_id": "140", "url": "u2", "vcodec": "none", "acodec": "mp4a.40.2", "ext": "m4a", "abr": 128, "protocol": "https"},
        {"format_id": "234", "url": "u3", "vcodec": "none", "acodec": "mp4a.40.2", "ext": "mp4", "abr": 192, "protocol": "m3u8_native"},
        {"format_id": "18", "url": "u4", "vcodec": "avc1", "acodec": "mp4a", "ext": "mp4", "protocol": "https"},
    ]
    assert extract.pick_audio(fmts)["format_id"] == "140"


def test_pick_audio_skips_soundcloud_previews():
    fmts = [{"format_id": "http_mp3_1_0_preview", "url": "u", "vcodec": "none", "acodec": "mp3", "protocol": "http"}]
    assert extract.pick_audio(fmts) is None


def test_pick_video_prefers_hls_with_sound_up_to_1080():
    fmts = [
        {"format_id": "18", "url": "a", "vcodec": "avc1", "acodec": "mp4a", "height": 360, "protocol": "https"},
        {"format_id": "95", "url": "b", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "protocol": "m3u8_native"},
        {"format_id": "96", "url": "c", "vcodec": "avc1", "acodec": "mp4a", "height": 1080, "protocol": "m3u8_native"},
        {"format_id": "x", "url": "d", "vcodec": "avc1", "acodec": "mp4a", "height": 2160, "protocol": "m3u8_native"},
    ]
    assert extract.pick_video(fmts)["format_id"] == "96"


def test_clamp_range():
    assert proxy.clamp_range("bytes=0-", True) == f"bytes=0-{proxy.YT_CHUNK - 1}"
    assert proxy.clamp_range("bytes=5-10", True) == "bytes=5-10"
    assert proxy.clamp_range("bytes=0-", False) == "bytes=0-"
    assert proxy.clamp_range(None, True) is None


def test_ttl_follows_youtube_expiry():
    import time
    f = {"url": f"https://rr1.googlevideo.com/x?expire={int(time.time()) + 3600}"}
    assert 2900 < extract.ttl_for("youtube", f) < 3100


def test_clock_to_seconds():
    assert extract.clock_to_seconds("4:12") == 252
    assert extract.clock_to_seconds("1:02:03") == 3723
    assert extract.clock_to_seconds(None) is None
    assert extract.clock_to_seconds("live") is None


def test_cors_only_for_allowed_origin(monkeypatch):
    import importlib
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://player.vercel.app")
    m = importlib.reload(main)
    c = TestClient(m.app)
    pre = c.options("/api/saved", headers={"origin": "https://player.vercel.app",
                                            "access-control-request-method": "PUT",
                                            "access-control-request-headers": "x-player,content-type"})
    assert pre.status_code == 200
    assert pre.headers["access-control-allow-origin"] == "https://player.vercel.app"
    bad = c.options("/api/saved", headers={"origin": "https://evil.vercel.app",
                                            "access-control-request-method": "PUT"})
    assert "access-control-allow-origin" not in bad.headers
    monkeypatch.delenv("ALLOWED_ORIGINS")
    importlib.reload(main)
