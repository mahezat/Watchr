// The player: queue, audio/video, lock screen, auto-advance, sponsor skipping.
//
// iPhone rule that shapes this file: when the screen is locked, a new song only
// starts if src is set and play() is called in the same tick as the event that
// asked for it (a tap, a lock-screen button, or the song ending). So load() never
// awaits anything before play(); lookups for extras happen after.

import { api, streamUrl, thumbUrl, keyOf, hlsScriptUrl, SOURCE_LABEL } from "./api.js";

const audio = document.getElementById("audio");
const video = document.getElementById("video");
const nativeHls = !!document.createElement("video").canPlayType("application/vnd.apple.mpegurl");

const SETTINGS_KEY = "player.settings";
const STATE_KEY = "player.state";

export const settings = Object.assign(
  { skip: true, radio: true, handoff: true },
  safeJson(localStorage.getItem(SETTINGS_KEY)),
);
export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}

function safeJson(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }
const clone = (t) => ({
  source: t.source, id: String(t.id), title: t.title, artist: t.artist, duration: t.duration,
  thumb: t.thumb, origin: t.origin, kind: t.kind, radio: !!t.radio,
});

let hlsLib = null;
function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLib) return hlsLib;
  hlsLib = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = hlsScriptUrl();
    s.onload = () => res(window.Hls);
    s.onerror = rej;
    document.head.appendChild(s);
  });
  return hlsLib;
}

const SKIP_LABEL = { sponsor: "sponsor", selfpromo: "self-promo", interaction: "subscribe reminder", music_offtopic: "non-music part" };

class Player extends EventTarget {
  queue = [];
  index = -1;
  mode = "audio";
  info = null;        // /api/track result for the current track
  segments = [];
  hls = null;
  lastTime = 0;
  guardUntil = 0;     // ignore loop-wrap detection right after a seek
  logged = false;
  failures = 0;
  pendingAt = 0;      // restored position, used on the first play after reopening
  lastSave = 0;
  lastPos = 0;

  get current() { return this.queue[this.index] || null; }
  get el() { return this.mode === "video" ? video : audio; }
  get hasNext() { return this.index < this.queue.length - 1; }
  get playing() { return !this.el.paused && !this.el.ended; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  toast(msg) { this.emit("toast", msg); }

  // ---- queue

  playList(list, i) {
    this.queue = list.map(clone);
    this.index = i;
    this.load({ autoplay: true });
  }
  playNext(t) {
    if (!this.current) return this.playList([t], 0);
    this.queue.splice(this.index + 1, 0, clone(t));
    this.queueChanged();
    this.toast("Plays next");
  }
  addToQueue(t) {
    if (!this.current) return this.playList([t], 0);
    this.queue.push(clone(t));
    this.queueChanged();
    this.toast("Added to queue");
  }
  jump(i) {
    if (i < 0 || i >= this.queue.length) return;
    this.index = i;
    this.load({ autoplay: true });
  }
  queueChanged() {
    this.updateLoop();
    this.prepareNext();
    this.persist(true);
    this.emit("change");
  }

  // ---- loading

  load({ autoplay = true, at = 0 } = {}) {
    const t = this.current;
    if (!t) return;
    // Video only for YouTube, and never while the screen is off
    if (this.mode === "video" && (t.source !== "youtube" || document.hidden)) this.mode = "audio";
    const other = this.mode === "video" ? audio : video;
    other.pause();
    this.destroyHls();
    const el = this.el;
    this.attach(el, t);
    if (at > 1) this.seekWhenReady(el, at);
    if (autoplay) el.play().catch((e) => this.onPlayBlocked(e));

    // everything below can wait
    this.info = null;
    this.segments = [];
    this.logged = false;
    this.lastTime = 0;
    this.pendingAt = 0;
    this.updateLoop();
    this.updateMeta();
    this.emit("change");
    const key = keyOf(t);
    api.track(t).then((info) => {
      if (keyOf(this.current || {}) !== key) return;
      this.info = info;
      Object.assign(t, { duration: t.duration || info.duration, thumb: t.thumb || info.thumb });
      this.emit("change");
    }).catch(() => {});
    if (t.source === "youtube" && settings.skip) {
      api.skips(t.id).then((r) => {
        if (keyOf(this.current || {}) === key) this.segments = r.segments || [];
      }).catch(() => {});
    }
    this.prepareNext();
    this.maybeRadio();
    this.persist(true);
  }

  attach(el, t) {
    const kind = el === video ? "video" : "audio";
    el.dataset.key = keyOf(t);
    if (kind === "video" && !nativeHls) {
      el.removeAttribute("src");
      loadHls().then((Hls) => {
        if (el.dataset.key !== keyOf(t)) return;
        this.destroyHls();
        this.hls = new Hls({ maxBufferLength: 30 });
        this.hls.loadSource(streamUrl(t, "video"));
        this.hls.attachMedia(el);
      }).catch(() => this.toast("Video can't play in this browser."));
      return;
    }
    el.src = streamUrl(t, kind);
  }

  destroyHls() {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
  }

  seekWhenReady(el, at) {
    if (el.readyState >= 1) el.currentTime = at;
    else el.addEventListener("loadedmetadata", () => { el.currentTime = at; }, { once: true });
  }

  prepareNext() {
    const n = this.queue[this.index + 1];
    if (n) api.prepare(n);
  }

  maybeRadio() {
    const t = this.current;
    if (!t || this.hasNext || !settings.radio || t.source !== "youtube" || this.radioFor === keyOf(t)) return;
    this.radioFor = keyOf(t);
    api.upNext(t.id).then((r) => {
      const have = new Set(this.queue.map(keyOf));
      const add = (r.tracks || []).filter((x) => !have.has(keyOf(x))).slice(0, 10).map((x) => ({ ...x, radio: true }));
      if (!add.length) return;
      this.queue.push(...add.map(clone));
      this.queueChanged();
    }).catch(() => {});
  }

  // On iPhone, `ended` may not fire with the screen off. Looping the current song when
  // something is queued means the audio session never stops, and the jump back to 0
  // is our cue to switch songs inside that same timeupdate event.
  updateLoop() {
    audio.loop = this.mode === "audio" && this.hasNext;
  }

  // ---- controls

  play() {
    const t = this.current;
    if (!t) return;
    if (this.el.dataset.key !== keyOf(t) || (!this.el.currentSrc && !this.hls)) {
      return this.load({ autoplay: true, at: this.pendingAt });
    }
    this.el.play().catch((e) => this.onPlayBlocked(e));
  }
  pause() { this.el.pause(); }
  toggle() { this.playing ? this.pause() : this.play(); }

  next({ auto = false } = {}) {
    if (!this.hasNext) {
      if (auto) { this.el.pause(); this.toast("That's the end of the queue."); }
      return;
    }
    this.index += 1;
    this.load({ autoplay: true });
  }
  prev() {
    if (this.el.currentTime > 3 || this.index === 0) return this.seek(0);
    this.index -= 1;
    this.load({ autoplay: true });
  }
  seek(s) {
    this.guardUntil = Date.now() + 1500;
    this.el.currentTime = s;
  }

  setMode(m) {
    if (m === this.mode) return;
    const t = this.current;
    if (m === "video" && (!t || t.source !== "youtube" || (this.info && !this.info.video))) {
      return this.toast("No video for this one.");
    }
    const from = this.el;
    const at = from.currentTime || this.pendingAt;
    const wasPlaying = !from.paused;
    from.pause();
    this.destroyHls();
    this.mode = m;
    const to = this.el;
    if (t) {
      this.attach(to, t);
      this.seekWhenReady(to, at);
      if (wasPlaying) to.play().catch((e) => this.onPlayBlocked(e));
    }
    this.updateLoop();
    this.persist(true);
    this.emit("change");
  }

  onPlayBlocked(e) {
    if (e && e.name === "NotAllowedError") this.toast("Tap play to start.");
  }

  // ---- events from the media elements

  onTime(el) {
    if (el !== this.el) return;
    const ct = el.currentTime, d = el.duration;
    // loop-wrap = the song finished while looping: go to the next one right now
    if (el === audio && audio.loop && this.lastTime > d - 2.5 && ct < 1 && Date.now() > this.guardUntil) {
      this.lastTime = 0;
      return this.next({ auto: true });
    }
    this.lastTime = ct;
    if (settings.skip && this.segments.length && Date.now() > this.guardUntil) {
      for (const s of this.segments) {
        if (ct >= s.start && ct < s.end - 0.5) {
          if (isFinite(d) && s.end >= d - 1) return this.next({ auto: true });
          this.seek(s.end);
          this.toast(`Skipped ${SKIP_LABEL[s.category] || "a segment"}`);
          break;
        }
      }
    }
    if (Date.now() - this.lastPos > 1000 && "mediaSession" in navigator && isFinite(d) && d > 0) {
      this.lastPos = Date.now();
      try { navigator.mediaSession.setPositionState({ duration: d, position: Math.min(ct, d), playbackRate: el.playbackRate || 1 }); } catch {}
    }
    this.persist();
    this.emit("time", { current: ct, duration: d });
  }

  onPlaying(el) {
    if (el !== this.el) return;
    this.failures = 0;
    if (!this.logged && this.current) { this.logged = true; api.played(this.current); }
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    this.emit("state");
  }

  onPause(el) {
    if (el !== this.el) return;
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    this.persist(true);
    this.emit("state");
  }

  async onError(el) {
    if (el !== this.el || !this.current) return;
    const t = this.current;
    // Desktop browsers without built-in HLS (SoundCloud streams): use hls.js
    if (el === audio && !nativeHls && !this.hls) {
      try {
        const info = this.info || await api.track(t);
        if (info.audio && info.audio.type === "hls") {
          const Hls = await loadHls();
          this.hls = new Hls();
          this.hls.loadSource(streamUrl(t, "audio"));
          this.hls.attachMedia(audio);
          audio.play().catch(() => {});
          return;
        }
      } catch {}
    }
    let msg = "Couldn't play this one.";
    try { await api.track(t); } catch (e) { msg = e.message; }
    this.toast(msg);
    this.failures += 1;
    if (this.hasNext && this.failures < 3) setTimeout(() => this.next({ auto: true }), 1200);
  }

  // ---- lock screen

  updateMeta() {
    const t = this.current;
    if (!("mediaSession" in navigator) || !t) return;
    const src = new URL(thumbUrl(t.thumb), location.href).href;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: SOURCE_LABEL[t.origin] || SOURCE_LABEL[t.source] || "",
      artwork: [{ src, sizes: "512x512", type: "image/jpeg" }],
    });
  }

  bindMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };
    set("play", () => this.play());
    set("pause", () => this.pause());
    set("previoustrack", () => this.prev());
    set("nexttrack", () => this.next());
    set("seekto", (d) => { if (d.seekTime != null) this.seek(d.seekTime); });
    set("stop", () => this.pause());
    // no seekforward/seekbackward, so iPhone shows skip-track buttons instead
  }

  // ---- remember where we were

  persist(now = false) {
    if (!now && Date.now() - this.lastSave < 5000) return;
    this.lastSave = Date.now();
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        queue: this.queue.slice(Math.max(0, this.index - 50), this.index + 100),
        index: Math.min(this.index, 50),
        at: this.el.currentTime || this.pendingAt || 0,
        mode: this.mode,
      }));
    } catch {}
  }

  restore() {
    const s = safeJson(localStorage.getItem(STATE_KEY));
    if (!Array.isArray(s.queue) || !s.queue.length) return;
    this.queue = s.queue.map(clone);
    this.index = Math.min(Math.max(0, s.index | 0), this.queue.length - 1);
    this.pendingAt = s.at || 0;
    this.mode = "audio";
    this.updateMeta();
    this.emit("change");
  }

  init() {
    for (const el of [audio, video]) {
      el.addEventListener("timeupdate", () => this.onTime(el));
      el.addEventListener("playing", () => this.onPlaying(el));
      el.addEventListener("pause", () => this.onPause(el));
      el.addEventListener("ended", () => { if (el === this.el) this.next({ auto: true }); });
      el.addEventListener("error", () => this.onError(el));
      el.addEventListener("waiting", () => el === this.el && this.emit("state"));
      el.addEventListener("loadedmetadata", () => el === this.el && this.emit("time", { current: el.currentTime, duration: el.duration }));
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.mode === "video" && !video.paused && settings.handoff) this.setMode("audio");
    });
    window.addEventListener("pagehide", () => this.persist(true));
    this.bindMediaSession();
    this.restore();
  }
}

export const player = new Player();
