import { api, thumbUrl, keyOf, fmtTime, SOURCE_LABEL, BASE, ping, setServer, normalizeServer, loadFonts } from "./api.js";
import { player, settings, saveSettings } from "./player.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

// Build DOM safely (titles come from the internet; never innerHTML them)
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ic");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}
function setIcon(btn, name) { btn.querySelector("use").setAttribute("href", `#i-${name}`); }

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}
player.addEventListener("toast", (e) => toast(e.detail));

// ------------------------------------------------------------ library state

let savedKeys = new Set();
let lib = { saved: [], recent: [], most: [] };
async function refreshLibrary() {
  try {
    lib = await api.library();
    savedKeys = new Set(lib.saved.map(keyOf));
  } catch (e) {
    toast("Can't reach your server. Is the home box on?");
  }
}
async function toggleSave(t) {
  const k = keyOf(t);
  if (savedKeys.has(k)) { savedKeys.delete(k); await api.unsave(t); toast("Removed from Saved"); }
  else { savedKeys.add(k); await api.save(t); toast("Saved"); }
  renderSheet();
  refreshLibrary().then(() => current === "library" && renderLibrary());
}

// ------------------------------------------------------------------ rows

function meta(t, showSource) {
  return [t.artist, t.kind === "live" ? "Live" : fmtTime(t.duration), showSource && (SOURCE_LABEL[t.origin] || SOURCE_LABEL[t.source])]
    .filter(Boolean).join(" · ");
}
function isWide(t) { return t.source === "youtube" && t.origin !== "music"; }

function row(t, list, i, { showSource = false } = {}) {
  const playing = player.current && keyOf(player.current) === keyOf(t);
  return h("li", { class: `row${playing ? " playing" : ""}`, dataset: { key: keyOf(t) } },
    h("button", { type: "button", class: "row-main", onclick: () => player.playList(list, i) },
      h("img", { class: `thumb${isWide(t) ? " wide" : ""}`, src: thumbUrl(t.thumb), alt: "", loading: "lazy", decoding: "async", crossorigin: "anonymous" }),
      h("span", { class: "row-text" },
        h("span", { class: "row-title" }, t.title),
        h("span", { class: "row-meta" }, meta(t, showSource)))),
    h("button", { type: "button", class: "icon-btn", "aria-label": `More for ${t.title}`, onclick: () => openMenu(t) }, icon("more")));
}

function card(t, list, i) {
  return h("button", { type: "button", class: "card", onclick: () => player.playList(list, i) },
    h("img", { src: thumbUrl(t.thumb), alt: "", loading: "lazy", decoding: "async", crossorigin: "anonymous" }),
    h("span", { class: "row-title" }, t.title),
    h("span", { class: "row-meta" }, t.artist || ""));
}

function markPlaying() {
  const k = player.current ? keyOf(player.current) : "";
  for (const r of $$(".row")) r.classList.toggle("playing", r.dataset.key === k);
}

// ------------------------------------------------------------------ menu

async function openMenu(t) {
  const d = $("#menu");
  $("#menu-title").textContent = t.title;
  $("#menu-save").textContent = savedKeys.has(keyOf(t)) ? "Remove from Saved" : "Save";
  d.returnValue = "";
  d.showModal();
  d.addEventListener("close", function done() {
    d.removeEventListener("close", done);
    if (d.returnValue === "next") player.playNext(t);
    else if (d.returnValue === "queue") player.addToQueue(t);
    else if (d.returnValue === "save") toggleSave(t);
  });
}

// ------------------------------------------------------------------ tabs

let current = "home";
function show(view) {
  current = view;
  for (const v of $$(".view")) v.hidden = v.dataset.view !== view;
  for (const b of $$("#tabs button")) {
    if (b.dataset.tab === view) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  if (view === "home") renderHome();
  if (view === "library") renderLibrary();
  if (view === "search" && !$("#q").value) { renderRecentSearches(); }
  window.scrollTo(0, 0);
}
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  show(b.dataset.tab);
  if (b.dataset.tab === "search") $("#q").focus();
});

// ------------------------------------------------------------------ home

async function renderHome() {
  await refreshLibrary();
  const body = $("#home-body");
  body.replaceChildren();
  if (!lib.recent.length && !lib.saved.length) {
    body.append(h("p", { class: "empty" }, "Nothing played yet."),
      h("button", { type: "button", class: "wide-btn", onclick: () => { show("search"); $("#q").focus(); } }, "Search for something to play"));
    return;
  }
  if (lib.recent.length) {
    body.append(h("h2", { class: "section" }, "Jump back in"),
      h("div", { class: "shelf" }, lib.recent.slice(0, 12).map((t, i, l) => card(t, l, i))));
  }
  if (lib.most.length) {
    body.append(h("h2", { class: "section" }, "On repeat"),
      h("ol", { class: "list" }, lib.most.slice(0, 6).map((t, i, l) => row(t, l, i))));
  }
  if (lib.saved.length) {
    body.append(h("h2", { class: "section" }, "Saved"),
      h("ol", { class: "list" }, lib.saved.slice(0, 8).map((t, i) => row(t, lib.saved, i))));
    if (lib.saved.length > 8) body.append(h("button", { type: "button", class: "more", onclick: () => show("library") }, `All ${lib.saved.length} saved`));
  }
}

// ------------------------------------------------------------------ search

let source = "all";
let seq = 0;
let debounce;
const RECENT_Q = "player.recentSearches";

function recentSearches() { try { return JSON.parse(localStorage.getItem(RECENT_Q)) || []; } catch { return []; } }
function rememberSearch(q) {
  const l = [q, ...recentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  try { localStorage.setItem(RECENT_Q, JSON.stringify(l)); } catch {}
}
function renderRecentSearches() {
  const l = recentSearches();
  const body = $("#search-body");
  body.replaceChildren();
  if (!l.length) return;
  body.append(h("h2", { class: "section" }, "Recent searches"),
    h("div", { class: "recent-q" }, l.map((q) => h("button", { type: "button", onclick: () => { $("#q").value = q; runSearch(q); } }, q))));
}

const SECTION = [
  ["music", "Songs"],
  ["youtube", "Videos"],
  ["soundcloud", "SoundCloud"],
];

async function runSearch(q) {
  q = q.trim();
  if (!q) return renderRecentSearches();
  const my = ++seq;
  const body = $("#search-body");
  body.replaceChildren(...Array.from({ length: 6 }, () => h("div", { class: "skeleton" })));
  let res;
  try {
    res = await api.search(q, source);
  } catch (e) {
    if (my === seq) body.replaceChildren(h("p", { class: "err" }, e.message));
    return;
  }
  if (my !== seq) return;
  rememberSearch(q);
  body.replaceChildren();
  const err = res.errors || {};
  if (source === "all") {
    let any = false;
    for (const [src, title] of SECTION) {
      const list = res.results[src] || [];
      if (err[src]) body.append(h("h2", { class: "section" }, title), h("p", { class: "err" }, err[src]));
      if (!list.length) continue;
      any = true;
      body.append(h("h2", { class: "section" }, title),
        h("ol", { class: "list" }, list.slice(0, 5).map((t, i) => row(t, list, i))));
      if (list.length > 5) {
        body.append(h("button", { type: "button", class: "more", onclick: () => setSource(src) }, `More from ${SOURCE_LABEL[src]}`));
      }
    }
    if (!any && !Object.keys(err).length) body.append(h("p", { class: "empty" }, `No results for "${q}".`));
  } else {
    const list = res.results[source] || [];
    if (err[source]) body.append(h("p", { class: "err" }, err[source]));
    else if (!list.length) body.append(h("p", { class: "empty" }, `No results for "${q}".`));
    body.append(h("ol", { class: "list" }, list.map((t, i) => row(t, list, i))));
  }
}

function setSource(s) {
  source = s;
  for (const c of $$("#chips .chip")) c.setAttribute("aria-pressed", String(c.dataset.src === s));
  window.scrollTo(0, 0);
  runSearch($("#q").value);
}
$("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) setSource(c.dataset.src); });
$("#q").addEventListener("input", (e) => {
  clearTimeout(debounce);
  const q = e.target.value;
  if (!q.trim()) { seq++; return renderRecentSearches(); }
  if (q.trim().length >= 2) debounce = setTimeout(() => runSearch(q), 450);
});
$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(debounce);
  $("#q").blur();
  runSearch($("#q").value);
});

// ------------------------------------------------------------------ library

let libTab = "saved";
async function renderLibrary() {
  await refreshLibrary();
  const list = libTab === "saved" ? lib.saved : lib.recent;
  const body = $("#library-body");
  body.replaceChildren();
  if (!list.length) {
    body.append(h("p", { class: "empty" }, libTab === "saved" ? "Nothing saved yet. Use the heart in the player, or More on any song." : "Nothing played yet."));
    return;
  }
  if (libTab === "saved") {
    body.append(h("div", { class: "row-between", style: "justify-content:flex-start;gap:20px" },
      h("button", { type: "button", class: "more", onclick: () => player.playList(list, 0) }, "Play all"),
      h("button", { type: "button", class: "more", onclick: () => {
        const s = [...list];
        for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; }
        player.playList(s, 0);
      } }, "Shuffle")));
  }
  body.append(h("ol", { class: "list" }, list.map((t, i) => row(t, list, i, { showSource: true }))));
}
$("#lib-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-lib]");
  if (!b) return;
  libTab = b.dataset.lib;
  for (const x of $$("#lib-seg button")) x.setAttribute("aria-pressed", String(x === b));
  renderLibrary();
});

// ------------------------------------------------------------------ mini player

function renderMini() {
  const t = player.current;
  $("#mini").hidden = !t;
  if (!t) return;
  $("#mini-art").src = thumbUrl(t.thumb);
  $("#mini-title").textContent = t.title;
  $("#mini-artist").textContent = t.artist || "";
}
function renderPlayState() {
  const playing = player.playing;
  for (const b of [$("#mini-toggle"), $("#toggle")]) {
    setIcon(b, playing ? "pause" : "play");
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
  }
}
$("#mini-toggle").addEventListener("click", () => player.toggle());
$("#mini-open").addEventListener("click", () => openSheet());

// ------------------------------------------------------------------ player sheet

const sheet = $("#sheet");
function openSheet() {
  if (!player.current) return;
  sheet.hidden = false;
  document.body.style.overflow = "hidden";
  history.pushState({ sheet: true }, "");
  renderSheet();
}
function closeSheet(fromPop = false) {
  if (sheet.hidden) return;
  sheet.hidden = true;
  document.body.style.overflow = "";
  if (!fromPop && history.state && history.state.sheet) history.back();
}
$("#sheet-close").addEventListener("click", () => closeSheet());
window.addEventListener("popstate", () => closeSheet(true));
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea")) return;
  if (e.key === "Escape") closeSheet();
  if (e.key === " " && player.current) { e.preventDefault(); player.toggle(); }
});

let tintFor = "";
function tintFrom(img, key) {
  if (tintFor === key) return;
  const apply = () => {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 24;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 24, 24);
      const d = ctx.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0, w = 0;
      for (let i = 0; i < d.length; i += 4) {
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        const weight = 0.15 + (mx - mn) / 255; // favor colorful pixels over grey
        r += d[i] * weight; g += d[i + 1] * weight; b += d[i + 2] * weight; w += weight;
      }
      const [hh, ss, ll] = rgbToHsl(r / w, g / w, b / w);
      // keep it dark enough for light text
      document.documentElement.style.setProperty("--tint", `hsl(${hh} ${Math.min(ss, 55)}% ${Math.min(Math.max(ll, 18), 30)}%)`);
      tintFor = key;
    } catch {}
  };
  if (img.complete && img.naturalWidth) apply();
  else img.addEventListener("load", apply, { once: true });
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let hh = 0, s = 0;
  const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hh *= 60;
  }
  return [Math.round(hh), Math.round(s * 100), Math.round(l * 100)];
}

function renderSheet() {
  const t = player.current;
  if (!t) return;
  const art = $("#art");
  const src = thumbUrl(t.thumb);
  if (art.getAttribute("src") !== src) art.src = src;
  tintFrom(art, keyOf(t));
  $("#now-title").textContent = t.title;
  $("#now-artist").textContent = [t.artist, SOURCE_LABEL[t.origin] || SOURCE_LABEL[t.source]].filter(Boolean).join(" · ");
  const saved = savedKeys.has(keyOf(t));
  $("#save").classList.toggle("on", saved);
  setIcon($("#save"), saved ? "heart-on" : "heart");
  $("#save").setAttribute("aria-label", saved ? "Remove from Saved" : "Save");
  sheet.classList.toggle("video", player.mode === "video");
  const videoOk = t.source === "youtube" && !(player.info && !player.info.video);
  $('#mode [data-mode="video"]').disabled = !videoOk;
  for (const b of $$("#mode button")) b.setAttribute("aria-pressed", String(b.dataset.mode === player.mode));
  const up = player.queue.slice(player.index + 1, player.index + 31);
  $("#up-next").replaceChildren(...(up.length
    ? up.map((q, i) => h("li", { class: "row" },
        h("button", { type: "button", class: "row-main", onclick: () => player.jump(player.index + 1 + i) },
          h("img", { class: "thumb", src: thumbUrl(q.thumb), alt: "", loading: "lazy", crossorigin: "anonymous" }),
          h("span", { class: "row-text" },
            h("span", { class: "row-title" }, q.title),
            h("span", { class: "row-meta" }, [q.artist, q.radio && "Similar"].filter(Boolean).join(" · "))))))
    : [h("li", { class: "note" }, settings.radio && t.source === "youtube" ? "Finding similar songs..." : "Nothing queued.")]));
}
$("#toggle").addEventListener("click", () => player.toggle());
$("#next").addEventListener("click", () => player.next());
$("#prev").addEventListener("click", () => player.prev());
$("#save").addEventListener("click", () => player.current && toggleSave(player.current));
$("#mode").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (b && !b.disabled) player.setMode(b.dataset.mode);
});

let seeking = false;
const seekEl = $("#seek");
seekEl.addEventListener("input", () => {
  seeking = true;
  const d = player.el.duration;
  if (isFinite(d)) $("#t-now").textContent = fmtTime((seekEl.value / 1000) * d);
  seekEl.style.setProperty("--p", `${seekEl.value / 10}%`);
});
seekEl.addEventListener("change", () => {
  const d = player.el.duration;
  if (isFinite(d)) player.seek((seekEl.value / 1000) * d);
  seeking = false;
});

player.addEventListener("time", (e) => {
  const { current: ct, duration: d } = e.detail;
  const p = isFinite(d) && d > 0 ? ct / d : 0;
  $("#mini-bar").style.width = `${p * 100}%`;
  if (sheet.hidden || seeking) return;
  seekEl.value = Math.round(p * 1000);
  seekEl.style.setProperty("--p", `${p * 100}%`);
  $("#t-now").textContent = fmtTime(ct);
  $("#t-left").textContent = isFinite(d) ? `-${fmtTime(d - ct)}` : "Live";
});
player.addEventListener("change", () => { renderMini(); renderPlayState(); markPlaying(); if (!sheet.hidden) renderSheet(); });
player.addEventListener("state", renderPlayState);

// ------------------------------------------------------------------ settings

const settingsDlg = $("#settings");
$("#open-settings").addEventListener("click", async () => {
  $("#set-skip").checked = settings.skip;
  $("#set-radio").checked = settings.radio;
  $("#set-handoff").checked = settings.handoff;
  settingsDlg.showModal();
  renderStatus();
});
for (const [id, k] of [["set-skip", "skip"], ["set-radio", "radio"], ["set-handoff", "handoff"]]) {
  $(`#${id}`).addEventListener("change", (e) => { settings[k] = e.target.checked; saveSettings(); });
}
async function renderStatus() {
  const dl = $("#status");
  dl.replaceChildren(h("dt", {}, "Checking"), h("dd", {}, "..."));
  try {
    const s = await api.status();
    const good = (ok) => h("span", { class: "sq", style: `background:${ok ? "#6FAE8A" : "#C2553A"}` });
    const rows = [
      ["yt-dlp", [s.yt_dlp]],
      ["Token helper", [good(s.po_token_provider === "ok"), s.po_token_provider === "ok" ? "Running" : "Not running"]],
      ["JavaScript", [good(s.js_runtime !== "missing"), s.js_runtime === "missing" ? "Missing" : "Found"]],
      ["Cookies", [s.cookies ? "Loaded" : "None (fine unless YouTube asks for a bot check)"]],
    ];
    if (s.recent_errors.length) rows.push(["Last error", [`${s.recent_errors[0].at}: ${s.recent_errors[0].error}`]]);
    dl.replaceChildren(...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, ...v)]));
  } catch {
    dl.replaceChildren(h("dt", {}, "Server"), h("dd", {}, "Not reachable"));
  }
}
$("#update").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  b.textContent = "Updating...";
  const r = await api.update().catch(() => ({ ok: false }));
  b.textContent = r.ok ? "Updated. Server is restarting." : "Update failed. Check the server.";
  setTimeout(() => { b.disabled = false; b.textContent = "Update yt-dlp and restart the server"; renderStatus(); }, 8000);
});

// ------------------------------------------------------------------ server link

function showConnect(message) {
  for (const v of $$(".view")) v.hidden = true;
  $("#tabs").hidden = true;
  $("#mini").hidden = true;
  $("#connect").hidden = false;
  const err = $("#connect-err");
  err.hidden = !message;
  err.textContent = message || "";
  $("#server").value = BASE;
}
$("#connect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#connect-btn"), err = $("#connect-err");
  let origin;
  try { origin = normalizeServer($("#server").value); } catch { origin = ""; }
  if (!origin) { err.hidden = false; err.textContent = "That doesn't look like a link."; return; }
  btn.disabled = true;
  btn.textContent = "Checking...";
  const ok = await ping(origin);
  btn.disabled = false;
  btn.textContent = "Connect";
  if (!ok) {
    err.hidden = false;
    err.textContent = `No server answered at ${origin}. Check that Tailscale is on and the box is running.`;
    return;
  }
  setServer(origin);
  location.reload();
});
$("#change-server").addEventListener("click", () => {
  settingsDlg.close();
  player.pause();
  showConnect();
});

// ------------------------------------------------------------------ start

function start() {
  loadFonts();
  $("#connect").hidden = true;
  $("#tabs").hidden = false;
  $("#change-server").hidden = !BASE;
  player.init();
  renderMini();
  renderPlayState();
  show("home");
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
(async () => {
  // Served by the home server itself, or a server link saved earlier: go straight in.
  // On Vercel with no link yet: ask for it.
  if (BASE || (await ping(""))) start();
  else showConnect();
})();
