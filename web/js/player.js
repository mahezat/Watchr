// The player: one official YouTube embed, plus our own queue on top.
// Tested on iPhone in Brave: fullscreen, swipe home (picture-in-picture), lock,
// and it keeps playing and moves to the next song by itself.

import { api, library, slim } from "./api.js";

const SETTINGS_KEY = "watchr.settings";
const STATE_KEY = "watchr.state";
const ST = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
const SKIP_LABEL = { sponsor: "sponsor", selfpromo: "self-promo", interaction: "subscribe reminder", music_offtopic: "non-music part" };
const EMBED_ERRORS = { 2: "This link is broken.", 5: "This one can't play here.", 100: "This video was removed or is private.", 101: "The owner doesn't allow this to play outside YouTube.", 150: "The owner doesn't allow this to play outside YouTube.", 153: "YouTube refused to load the player." };

function readJson(key) { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } }

export const settings = Object.assign({ skip: true, radio: true }, readJson(SETTINGS_KEY));
export function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {} }

class Player extends EventTarget {
  yt = null;
  ready = false;
  state = ST.UNSTARTED;
  queue = [];
  index = -1;
  segments = [];
  logged = false;
  failures = 0;
  pendingStart = 0;   // resume point after reopening the app
  lastSave = 0;
  radioFor = "";
  guardUntil = 0;

  get current() { return this.queue[this.index] || null; }
  get hasNext() { return this.index < this.queue.length - 1; }
  get playing() { return this.state === ST.PLAYING || this.state === ST.BUFFERING; }
  time() { try { return this.yt.getCurrentTime() || 0; } catch { return 0; } }
  duration() { try { return this.yt.getDuration() || (this.current && this.current.duration) || 0; } catch { return 0; } }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  toast(msg) { this.emit("toast", msg); }

  // ---- setup

  init(el) {
    window.onYouTubeIframeAPIReady = () => {
      this.yt = new YT.Player(el, {
        host: "https://www.youtube-nocookie.com",
        width: "100%", height: "100%",
        playerVars: { playsinline: 1, rel: 0, iv_load_policy: 3, origin: location.origin },
        events: {
          onReady: () => {
            this.ready = true;
            this.emit("ready");
            const t = this.current;
            if (t) this.yt.cueVideoById({ videoId: t.id, startSeconds: this.pendingStart || 0 });
          },
          onStateChange: (e) => this.onState(e.data),
          onError: (e) => this.onError(e.data),
        },
      });
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => this.toast("Couldn't load YouTube's player. If Brave Shields is on Aggressive, set it to Standard for this site.");
    document.head.append(s);

    setInterval(() => this.tick(), 500);
    window.addEventListener("pagehide", () => this.persist(true));
    this.bindMediaSession();
    this.restore();
  }

  // ---- queue

  playList(list, i) {
    this.queue = list.map(slim);
    this.radioFor = "";
    this.jump(i);
  }
  playNext(t) {
    if (!this.current) return this.playList([t], 0);
    this.queue.splice(this.index + 1, 0, slim(t));
    this.changed();
    this.toast("Plays next");
  }
  addToQueue(t) {
    if (!this.current) return this.playList([t], 0);
    this.queue.push(slim(t));
    this.changed();
    this.toast("Added to queue");
  }
  jump(i) {
    if (i < 0 || i >= this.queue.length) return;
    this.index = i;
    this.start();
  }
  changed() {
    this.persist(true);
    this.emit("change");
  }

  start(at = 0) {
    const t = this.current;
    if (!t) return;
    this.segments = [];
    this.logged = false;
    this.pendingStart = 0;
    if (this.ready) this.yt.loadVideoById({ videoId: t.id, startSeconds: at });
    this.updateMeta();
    this.changed();
    if (settings.skip) {
      const id = t.id;
      api.skips(id).then((s) => { if (this.current && this.current.id === id) this.segments = s; }).catch(() => {});
    }
    this.maybeRadio();
  }

  // Fetch similar songs as soon as the last one in the queue starts, so the
  // next song is ready the moment this one ends (even with the screen off).
  maybeRadio() {
    const t = this.current;
    if (!t || this.hasNext || !settings.radio || this.radioFor === t.id) return;
    this.radioFor = t.id;
    api.upNext(t.id).then((r) => {
      const have = new Set(this.queue.map((x) => x.id));
      const add = (r.tracks || []).filter((x) => !have.has(x.id)).slice(0, 15).map((x) => ({ ...slim(x), radio: true }));
      if (!add.length) return;
      this.queue.push(...add);
      this.changed();
    }).catch(() => {});
  }

  // ---- controls

  play() {
    if (!this.current || !this.ready) return;
    if (this.state === ST.UNSTARTED || this.state === ST.CUED || this.state === ST.ENDED) {
      // first tap after reopening: start where we left off
      if (this.state === ST.CUED) return this.yt.playVideo();
      return this.start(this.pendingStart);
    }
    this.yt.playVideo();
  }
  pause() { if (this.ready) this.yt.pauseVideo(); }
  toggle() { this.playing ? this.pause() : this.play(); }
  next({ auto = false } = {}) {
    if (!this.hasNext) {
      if (auto) this.toast("That's the end of the queue.");
      return;
    }
    this.index += 1;
    this.start();
  }
  prev() {
    if (this.time() > 3 || this.index === 0) return this.seek(0);
    this.index -= 1;
    this.start();
  }
  seek(s) {
    if (!this.ready) return;
    this.guardUntil = Date.now() + 1500;
    this.yt.seekTo(s, true);
  }

  // ---- events

  onState(s) {
    this.state = s;
    if (s === ST.PLAYING) {
      this.failures = 0;
      if (!this.logged && this.current) { this.logged = true; library.played(this.current); }
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    }
    if (s === ST.PAUSED && "mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    if (s === ST.ENDED) this.next({ auto: true });
    this.persist(true);
    this.emit("state");
  }

  onError(code) {
    this.toast(EMBED_ERRORS[code] || "Couldn't play this one.");
    this.failures += 1;
    if (this.hasNext && this.failures < 5) setTimeout(() => this.next({ auto: true }), 900);
  }

  tick() {
    if (!this.ready || !this.current) return;
    const ct = this.time(), d = this.duration();
    if (this.state === ST.PLAYING && settings.skip && this.segments.length && Date.now() > this.guardUntil) {
      for (const s of this.segments) {
        if (ct >= s.start && ct < s.end - 0.5) {
          if (d && s.end >= d - 1) return this.next({ auto: true });
          this.seek(s.end);
          this.toast(`Skipped ${SKIP_LABEL[s.category] || "a segment"}`);
          break;
        }
      }
    }
    if (this.state === ST.PLAYING) this.persist();
    this.emit("time", { current: ct, duration: d });
  }

  // ---- lock screen

  updateMeta() {
    const t = this.current;
    if (!("mediaSession" in navigator) || !t) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: "Watchr",
      artwork: t.thumb ? [{ src: t.thumb, sizes: "512x512" }] : [],
    });
  }
  bindMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
    set("play", () => this.play());
    set("pause", () => this.pause());
    set("nexttrack", () => this.next());
    set("previoustrack", () => this.prev());
  }

  // ---- remember where we were

  persist(now = false) {
    if (!now && Date.now() - this.lastSave < 5000) return;
    this.lastSave = Date.now();
    try {
      const from = Math.max(0, this.index - 50);
      localStorage.setItem(STATE_KEY, JSON.stringify({
        queue: this.queue.slice(from, this.index + 100),
        index: this.index - from,
        at: this.ready ? this.time() : this.pendingStart,
      }));
    } catch {}
  }
  restore() {
    const s = readJson(STATE_KEY);
    if (!Array.isArray(s.queue) || !s.queue.length) return;
    this.queue = s.queue.filter((t) => t && typeof t.id === "string").map(slim);
    if (!this.queue.length) return;
    this.index = Math.min(Math.max(0, s.index | 0), this.queue.length - 1);
    this.pendingStart = Math.max(0, +s.at || 0);
    this.updateMeta();
    this.emit("change");
  }
}

export const player = new Player();
