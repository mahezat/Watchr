# Watchr

A personal Spotify-style app for YouTube music and videos. Search, save songs, build a queue, and keep listening with your phone locked. Free, no server to run.

Live: https://watchr-one.vercel.app

## How it works

```
iPhone, in Brave
 ├─ Watchr page (Vercel)  ── search ──>  /api/search (Vercel function: YouTube Music + YouTube)
 ├─ YouTube's official embedded player (youtube-nocookie.com) plays the music
 └─ Library, history, queue: stored in the browser on the phone
```

- **Playback** uses YouTube's official embedded player, so it plays straight from YouTube to your phone. No stream extraction, no proxy, no home server.
- **Brave** blocks the ads. Use Watchr in a Brave tab, not from a home-screen icon (home-screen apps on iPhone run without Brave's blocking).
- **Screen off:** tap the video's full-screen button, swipe home (it becomes a floating player), then lock. It keeps playing and moves to the next song on its own. Tested on iPhone.
- **Similar songs** from YouTube Music keep playing when your queue ends.
- **SponsorBlock** skips sponsor reads and non-music parts. The phone asks SponsorBlock with a 4-character hash prefix, so it never learns which video you watch.
- **Backup:** Library, Settings has "Save a backup file" and "Restore". Clearing Brave's site data clears the library.

## Layout

- `web/index.html`, `web/styles.css`: the app (no build step). The UI is a stand-in until the Stitch designs are wired in.
- `web/js/player.js`: queue and playback on top of the YouTube IFrame Player API.
- `web/js/api.js`: search calls, SponsorBlock, library storage.
- `web/js/app.js`: screens.
- `web/api/search.py`: Vercel Python function for search and "similar songs" (yt-dlp search results, ytmusicapi).
- `web/vercel.json`: security headers. The page can only load scripts from itself and youtube.com, and only frame YouTube's player.

Vercel deploys `web/` on every push to `main`.

## Notes

- Some songs can't play outside YouTube because their owner turned off embedding. Watchr says so and skips to the next one.
- Search uses unofficial YouTube Music and YouTube search. If it breaks, update `yt-dlp` / `ytmusicapi` by redeploying (Vercel installs the latest versions).
- Fonts: Archivo (SIL Open Font License, `web/fonts/OFL.txt`).
