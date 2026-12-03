// Search goes to the Vercel function. Your library lives in this browser.
const enc = encodeURIComponent;

async function get(path) {
  let r;
  try {
    r = await fetch(path);
  } catch {
    throw new Error("No connection. Check your internet.");
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Search failed (${r.status})`);
  return body;
}

export const api = {
  search: (q) => get(`/api/search?q=${enc(q)}`),
  upNext: (id) => get(`/api/search?next=${enc(id)}`),
  async skips(id) {
    // SponsorBlock, asked by a 4-character hash prefix so it never learns which video you watch
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
    const prefix = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 4);
    const cats = enc(JSON.stringify(["sponsor", "selfpromo", "interaction", "music_offtopic"]));
    const r = await fetch(`https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${cats}`);
    if (!r.ok) return [];
    const hit = (await r.json()).find((v) => v.videoID === id);
    return (hit ? hit.segments : [])
      .filter((s) => (s.actionType || "skip") === "skip")
      .map((s) => ({ start: s.segment[0], end: s.segment[1], category: s.category }));
  },
};

// ---------------------------------------------------------------- library

const K = { saved: "watchr.saved", plays: "watchr.plays", tracks: "watchr.tracks", searches: "watchr.searches" };

function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

export const slim = (t) => ({
  id: String(t.id), title: t.title || "Untitled", artist: t.artist || "",
  duration: t.duration || null, thumb: t.thumb || "", origin: t.origin || "youtube",
});

function remember(t) {
  const tracks = read(K.tracks, {});
  tracks[t.id] = slim(t);
  write(K.tracks, tracks);
}

export const library = {
  isSaved: (id) => read(K.saved, []).some((s) => s.id === id),
  save(t) {
    remember(t);
    write(K.saved, [{ id: t.id, at: Date.now() }, ...read(K.saved, []).filter((s) => s.id !== t.id)]);
  },
  unsave(id) { write(K.saved, read(K.saved, []).filter((s) => s.id !== id)); },
  played(t) {
    remember(t);
    write(K.plays, [{ id: t.id, at: Date.now() }, ...read(K.plays, [])].slice(0, 2000));
  },
  saved() {
    const tracks = read(K.tracks, {});
    return read(K.saved, []).map((s) => tracks[s.id]).filter(Boolean);
  },
  recent(n = 40) {
    const tracks = read(K.tracks, {}), seen = new Set(), out = [];
    for (const p of read(K.plays, [])) {
      if (seen.has(p.id) || !tracks[p.id]) continue;
      seen.add(p.id); out.push(tracks[p.id]);
      if (out.length >= n) break;
    }
    return out;
  },
  onRepeat(days = 30, n = 12) {
    const tracks = read(K.tracks, {}), since = Date.now() - days * 864e5, count = {};
    for (const p of read(K.plays, [])) if (p.at > since) count[p.id] = (count[p.id] || 0) + 1;
    return Object.entries(count).filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1])
      .map(([id]) => tracks[id]).filter(Boolean).slice(0, n);
  },
  searches: () => read(K.searches, []),
  rememberSearch(q) {
    write(K.searches, [q, ...read(K.searches, []).filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8));
  },
  backup() {
    return { app: "watchr", version: 1, at: new Date().toISOString(),
      saved: read(K.saved, []), plays: read(K.plays, []), tracks: read(K.tracks, {}), searches: read(K.searches, []) };
  },
  restore(data) {
    if (!data || data.app !== "watchr") throw new Error("That isn't a Watchr backup.");
    const ok = (a) => Array.isArray(a) ? a.filter((x) => x && typeof x.id === "string" && typeof x.at === "number") : [];
    const tracks = {};
    for (const [id, t] of Object.entries(data.tracks || {})) if (t && typeof t.id === "string") tracks[id] = slim(t);
    write(K.saved, ok(data.saved)); write(K.plays, ok(data.plays).slice(0, 2000)); write(K.tracks, tracks);
    write(K.searches, (Array.isArray(data.searches) ? data.searches : []).filter((s) => typeof s === "string").slice(0, 8));
  },
};

export function fmtTime(s) {
  if (s == null || !isFinite(s)) return "";
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const SOURCE_LABEL = { music: "Song", youtube: "Video" };
