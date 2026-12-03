const HEADERS = { "x-player": "1", "content-type": "application/json" };
const enc = encodeURIComponent;

async function get(url) {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || body.detail || `Request failed (${r.status})`);
  return body;
}

function send(method, url, data) {
  return fetch(url, { method, headers: HEADERS, body: data ? JSON.stringify(data) : undefined })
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

export const streamUrl = (t, kind = "audio") => `/api/stream/${t.source}/${enc(t.id)}?kind=${kind}`;
export const thumbUrl = (u) => (u ? `/api/thumb?u=${enc(u)}` : "/icons/blank.svg");
export const keyOf = (t) => `${t.source}:${t.id}`;

export function fmtTime(s) {
  if (s == null || !isFinite(s)) return "";
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const SOURCE_LABEL = { youtube: "YouTube", music: "YouTube Music", soundcloud: "SoundCloud" };
