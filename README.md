# Player

A personal Spotify-style app for YouTube, YouTube Music and SoundCloud. Search, play audio with the screen locked, switch to video when you want it. No ads, no tracking.

Setup: see [SETUP.md](SETUP.md).

## How it works

```
iPhone (home screen app)
   |  Tailscale (private, encrypted)
Home Linux box
   ├─ app: search, stream relay, library (FastAPI + yt-dlp)
   └─ pot: YouTube token helper (bgutil)
   |
YouTube / YouTube Music / SoundCloud
```

- YouTube blocks datacenter servers and locks each stream link to the IP that asked for it, so the server runs at home and passes the audio through.
- Your phone never talks to YouTube or SoundCloud. Thumbnails come through the server too. That's why there are no ads or trackers, without needing Brave.
- Sponsor reads, "like and subscribe" bits and non-music parts of music videos are skipped with SponsorBlock. The server asks for a 4-character hash prefix, so SponsorBlock never learns which video you watch.
- When your queue ends, it keeps going with YouTube Music's "similar songs".

## Security

- The server only listens on the box itself (`127.0.0.1`). Tailscale Serve puts it on your private network with HTTPS. Nothing is opened to the internet.
- The stream relay only forwards links the server itself looked up (random tokens). It can't be used as an open proxy.
- Thumbnails only load from an allowlist of YouTube, Google and SoundCloud image hosts.
- Saving and other changes need a custom header, so other websites can't trigger them from your browser.
- Titles from the internet are added to the page as text, never as HTML.

## Layout

- `server/app/extract.py`: search and stream lookup (yt-dlp, ytmusicapi)
- `server/app/proxy.py`: stream relay, HLS rewriting, thumbnail allowlist
- `server/app/library.py`: saved songs and history (SQLite in `data/`)
- `server/app/main.py`: the API
- `web/`: the app (no build step). `js/player.js` holds the playback logic.
- `server/tests/`: `cd server && pip install -r requirements.txt pytest && python -m pytest`

## Notes

- This breaks YouTube's terms of service. It's for personal use.
- The UI here is a stand-in until the Stitch designs are wired in.
- Fonts: Archivo (SIL Open Font License, `web/fonts/OFL.txt`). Video on desktop browsers: hls.js (Apache 2.0).
