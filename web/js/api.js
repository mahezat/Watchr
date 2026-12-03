// Where the home server is. Empty = this page is served by the server itself.
// On Vercel, it's the Tailscale link saved on first open (player.server).
const SERVER_KEY = "player.server";
export let BASE = "";
try { BASE = localStorage.getItem(SERVER_KEY) || ""; } catch {}

export function normalizeServer(input) {
  let s = (input || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  const u = new URL(s);
  return u.origin;
}
export function setServer(origin) {
  BASE = origin;
  try {
    if (origin) localStorage.setItem(SERVER_KEY, origin);
    else localStorage.removeItem(SERVER_KEY);
  } catch {}
}

/** Is a server answering at `base` ("" = this page's own origin)? */
export async function ping(base = BASE, ms = 6000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${base}/api/status`, { signal: ctl.signal });
    return r.ok && !!(await r.json()).yt_dlp;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

const HEADERS = { "x-player": "1", "content-type": "application/json" };
const enc = encodeURIComponent;

async function get(path) {
  let r;
  try {
    r = await fetch(BASE + path);
  } catch {
    throw new Error("Can't reach your server. Is the home box on, and Tailscale on?");
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || body.detail || `Request failed (${r.status})`);
  return body;
}

function send(method, path, data) {
  return fetch(BASE + path, { method, headers: HEADERS, body: data ? JSON.stringify(data) : undefined })
    .then((r) => r.json().catch(() => ({})));
}

const slim = (t) => ({
  source: t.source, id: t.id, title: t.title, artist: t.artist,
  duration: t.duration, thumb: t.thumb, origin: t.origin, kind: t.kind,
});

export const api = {
  search: (q, source = "all") => get(`/api/search?q=${enc(q)}&source=${source}`),
  track: (t) => get(`/api/track/${t.source}/${enc(t.id)}`),
  prepare: (t) => send("POST", `/api/prepare/${t.source}/${enc(t.id)}`).catch(() => {}),
  upNext: (id) => get(`/api/up-next/${enc(id)}`),
  skips: (id) => get(`/api/skip/${enc(id)}`),
  library: () => get("/api/library"),
  save: (t) => send("PUT", "/api/saved", slim(t)),
  unsave: (t) => send("DELETE", `/api/saved/${t.source}/${enc(t.id)}`),
  played: (t) => send("POST", "/api/played", slim(t)).catch(() => {}),
  status: () => get("/api/status"),
  update: () => send("POST", "/api/update"),
};

export const streamUrl = (t, kind = "audio") => `${BASE}/api/stream/${t.source}/${enc(t.id)}?kind=${kind}`;
export const thumbUrl = (u) => (u ? `${BASE}/api/thumb?u=${enc(u)}` : "/icons/blank.svg");
export const keyOf = (t) => `${t.source}:${t.id}`;

// Fonts and the desktop video library live on the home server, so the Vercel copy stays tiny
export function loadFonts() {
  if (!("fonts" in document) || typeof FontFace === "undefined") return;
  const faces = [
    ["archivo-latin-wdth-normal.woff2", "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],
    ["archivo-latin-ext-wdth-normal.woff2", "U+0100-02AF, U+0304, U+0308, U+0329, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF"],
  ];
  for (const [file, range] of faces) {
    const f = new FontFace("Archivo", `url(${BASE}/fonts/${file}) format("woff2")`,
      { weight: "100 900", stretch: "62% 125%", display: "swap", unicodeRange: range });
    document.fonts.add(f);
    f.load().catch(() => {});
  }
}
export const hlsScriptUrl = () => `${BASE}/js/hls.light.min.js`;

export function fmtTime(s) {
  if (s == null || !isFinite(s)) return "";
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const SOURCE_LABEL = { youtube: "YouTube", music: "YouTube Music", soundcloud: "SoundCloud" };
