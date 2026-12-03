# Setup

About 15 minutes, once.

## What you need

- The Linux box, plugged in and on your home internet. It has to stay on; it's the server.
- A free Tailscale account (tailscale.com). Sign in with the same account everywhere.
- The Tailscale app on your iPhone.

## 1. Put this folder on the box

```
git clone https://github.com/mahezat/<repo-name>.git player
cd player
```

(Or copy the folder over any way you like.)

## 2. Run the installer

```
bash install.sh
```

It will:
1. Install Docker if it's missing (asks first).
2. Install Tailscale and sign the box in (it prints a link; open it and approve).
3. Build and start the server and YouTube's token helper.
4. Share the server on your Tailscale network over HTTPS.
5. Add a nightly restart at 4:47 AM so yt-dlp stays up to date.

If it says to turn on HTTPS: open the link it prints (or Tailscale admin, DNS, HTTPS Certificates), turn it on, run `bash install.sh` again.

At the end it prints your link, something like `https://homebox.tail1234.ts.net`.

## 3. On your iPhone

1. Open the Tailscale app and turn it on.
2. Open the link in Safari.
3. Share, Add to Home Screen.

That's it. Tailscale has to be on for the app to reach the box, at home or out.

## If YouTube asks for a bot check

YouTube rarely does this on a home connection, but if the app says so:

1. In a desktop browser, sign into a spare Google account (not your main one; YouTube can flag accounts used this way).
2. Export its cookies as `cookies.txt` with an extension like "Get cookies.txt LOCALLY".
3. Put the file at `player/data/cookies.txt` on the box.
4. In `docker-compose.yml`, remove the `#` in front of `COOKIES_FILE: /data/cookies.txt`.
5. Run `docker compose up -d`.

## Keeping it working

- **yt-dlp updates itself** every night and on every restart.
- **Something broke?** In the app: Library, Settings. It shows whether each part is running and the last error. "Update yt-dlp and restart the server" fixes most YouTube breakages.
- **Logs:** `docker compose logs -f app`
- **Restart:** `docker compose restart`
- **New version of this app:** `git pull && docker compose up -d --build`

## Test these on your phone first

1. Play a song, lock the phone, let it end. The next one should start by itself.
2. Lock-screen buttons: pause, play, next, previous.
3. Switch to Video, then lock the phone: it should carry on as audio.
