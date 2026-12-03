const $ = (s) => document.querySelector(s);
const logEl = $("#log");
const t0 = Date.now();
let hidden = document.hidden;

function log(msg, strong) {
  const d = new Date();
  const time = d.toTimeString().slice(0, 8);
  const line = document.createElement("div");
  const state = document.hidden ? "screen off" : "screen on";
  if (strong) { const b = document.createElement("b"); b.textContent = `${time} · ${state} · ${msg}`; line.append(b); }
  else line.textContent = `${time} · ${state} · ${msg}`;
  logEl.prepend(line);
}
log(`Browser: ${/Brave/i.test(navigator.userAgent) || navigator.brave ? "Brave" : "not detected as Brave (fine on iPhone, Brave hides it)"}`);
document.addEventListener("visibilitychange", () => log(document.hidden ? "Screen locked / app hidden" : "Back on screen"));

// ---- queue
let queue = [], index = -1, player = null, ready = false, pending = null;

function show(t) {
  $("#now").textContent = t ? `${t.title} · ${t.artist}` : "";
  for (const li of document.querySelectorAll("#results li")) li.classList.toggle("playing", t && li.dataset.id === t.id);
  if ("mediaSession" in navigator && t) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, artwork: [{ src: t.thumb, sizes: "512x512" }] });
  }
}
function playAt(i) {
  if (i < 0 || i >= queue.length) return;
  index = i;
  const t = queue[i];
  show(t);
  if (!ready) { pending = t.id; return; }
  player.loadVideoById(t.id);
}
function next(auto) {
  if (index + 1 < queue.length) { log(auto ? `Song ended, starting #${index + 2}` : "Next tapped"); playAt(index + 1); }
  else { log("End of queue, fetching similar songs"); radio(); }
}
async function radio() {
  const cur = queue[index]; if (!cur) return;
  try {
    const r = await fetch(`/api/search?next=${encodeURIComponent(cur.id)}`).then((r) => r.json());
    const seen = new Set(queue.map((t) => t.id));
    const add = (r.tracks || []).filter((t) => !seen.has(t.id));
    if (!add.length) return log("No similar songs found");
    queue.push(...add); log(`Added ${add.length} similar songs`); playAt(index + 1);
  } catch (e) { log("Couldn't fetch similar songs: " + e.message); }
}

// ---- YouTube's official embedded player
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player("yt", {
    host: "https://www.youtube-nocookie.com",
    width: "100%", height: "100%",
    playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
    events: {
      onReady: () => { ready = true; log("Player ready"); if (pending) { player.loadVideoById(pending); pending = null; } },
      onStateChange: (e) => {
        const names = { "-1": "unstarted", 0: "ended", 1: "playing", 2: "paused", 3: "buffering", 5: "cued" };
        const t = queue[index];
        if (e.data === 1) log(`Playing #${index + 1}: ${t ? t.title : ""}`, true);
        else if (e.data === 2) log("Paused");
        else if (e.data === 0) next(true);
        else if (e.data === -1 && document.hidden) log("New song loaded but not started yet (waiting)");
      },
      onError: (e) => {
        const why = { 2: "bad video id", 5: "HTML5 error", 100: "video removed or private", 101: "owner blocks embedding", 150: "owner blocks embedding" }[e.data] || e.data;
        log(`Can't play this one (${why}), skipping`); next(true);
      },
      onAutoplayBlocked: () => log("Autoplay blocked by the browser, tap Play"),
    },
  });
};
const s = document.createElement("script");
s.src = "https://www.youtube.com/iframe_api";
s.onerror = () => log("Couldn't load YouTube's player script. Brave Shields may be blocking it: tap the lion and turn Shields down for this site.");
document.head.append(s);

if ("mediaSession" in navigator) {
  const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
  set("nexttrack", () => { log("Lock-screen Next pressed"); next(false); });
  set("previoustrack", () => { log("Lock-screen Prev pressed"); playAt(Math.max(0, index - 1)); });
  set("play", () => { log("Lock-screen Play pressed"); player && player.playVideo(); });
  set("pause", () => { log("Lock-screen Pause pressed"); player && player.pauseVideo(); });
}

// ---- controls
$("#next").onclick = () => next(false);
$("#prev").onclick = () => playAt(Math.max(0, index - 1));
$("#toggle").onclick = () => { if (!player) return; player.getPlayerState() === 1 ? player.pauseVideo() : player.playVideo(); };
$("#skip").onclick = () => {
  if (!player || !player.getDuration) return;
  const d = player.getDuration();
  if (d > 25) { player.seekTo(d - 20, true); log(`Jumped to the last 20s. Lock the phone now.`); }
};

// ---- search
$("#f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#q").value.trim(); if (!q) return;
  $("#q").blur();
  const list = $("#results");
  list.innerHTML = '<li class="m" style="color:var(--dust)">Searching...</li>';
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    const items = [...(d.results.music || []), ...(d.results.youtube || [])];
    list.replaceChildren();
    if (!items.length) { list.innerHTML = '<li class="m">No results.</li>'; return; }
    items.forEach((t, i) => {
      const li = document.createElement("li"); li.dataset.id = t.id;
      const b = document.createElement("button"); b.type = "button";
      const img = document.createElement("img"); img.src = t.thumb; img.alt = ""; img.loading = "lazy";
      const tx = document.createElement("span");
      const ti = document.createElement("span"); ti.className = "t"; ti.textContent = t.title;
      const m = document.createElement("span"); m.className = "m"; m.style.display = "block";
      const mins = t.duration ? `${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, "0")}` : "";
      m.textContent = [t.artist, mins, t.origin === "music" ? "Song" : "Video"].filter(Boolean).join(" · ");
      tx.append(ti, m); b.append(img, tx); li.append(b);
      b.onclick = () => { queue = items.slice(); playAt(i); log(`Tapped #${i + 1}`); };
      list.append(li);
    });
    if (Object.keys(d.errors || {}).length) log("Search warnings: " + JSON.stringify(d.errors));
  } catch (err) {
    list.innerHTML = ""; const li = document.createElement("li"); li.className = "err"; li.textContent = "Search failed: " + err.message; list.append(li);
  }
});
