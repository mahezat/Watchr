import { api, library, fmtTime, SOURCE_LABEL } from "./api.js";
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
const setIcon = (btn, name) => btn.querySelector("use").setAttribute("href", `#i-${name}`);
const thumbOf = (t) => t.thumb || `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg`;

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}
player.addEventListener("toast", (e) => toast(e.detail));

// ------------------------------------------------------------------ rows

function meta(t, showKind) {
  return [t.artist, fmtTime(t.duration), showKind && SOURCE_LABEL[t.origin]].filter(Boolean).join(" · ");
}

function row(t, list, i, { showKind = false } = {}) {
  const playing = player.current && player.current.id === t.id;
  return h("li", { class: `row${playing ? " playing" : ""}`, dataset: { id: t.id } },
    h("button", { type: "button", class: "row-main", onclick: () => player.playList(list, i) },
      h("img", { class: `thumb${t.origin === "youtube" ? " wide" : ""}`, src: thumbOf(t), alt: "", loading: "lazy", decoding: "async" }),
      h("span", { class: "row-text" },
        h("span", { class: "row-title", dir: "auto" }, t.title),
        h("span", { class: "row-meta", dir: "auto" }, meta(t, showKind)))),
    h("button", { type: "button", class: "icon-btn", "aria-label": `More for ${t.title}`, onclick: () => openMenu(t) }, icon("more")));
}

function card(t, list, i) {
  return h("button", { type: "button", class: "card", onclick: () => player.playList(list, i) },
    h("img", { src: thumbOf(t), alt: "", loading: "lazy", decoding: "async" }),
    h("span", { class: "row-title", dir: "auto" }, t.title),
    h("span", { class: "row-meta", dir: "auto" }, t.artist || ""));
}

function markPlaying() {
  const id = player.current ? player.current.id : "";
  for (const r of $$(".row[data-id]")) r.classList.toggle("playing", r.dataset.id === id);
}

// ------------------------------------------------------------------ menu

function openMenu(t) {
  const d = $("#menu");
  $("#menu-title").textContent = t.title;
  $("#menu-save").textContent = library.isSaved(t.id) ? "Remove from Saved" : "Save";
  d.returnValue = "";
  d.showModal();
  d.addEventListener("close", () => {
    if (d.returnValue === "next") player.playNext(t);
    else if (d.returnValue === "queue") player.addToQueue(t);
    else if (d.returnValue === "save") toggleSave(t);
  }, { once: true });
}
function toggleSave(t) {
  if (library.isSaved(t.id)) { library.unsave(t.id); toast("Removed from Saved"); }
  else { library.save(t); toast("Saved"); }
  renderSheet();
  if (current !== "search") render(current);
}

// ------------------------------------------------------------------ tabs

let current = "home";
function render(view) {
  if (view === "home") renderHome();
  if (view === "library") renderLibrary();
  if (view === "search" && !$("#q").value.trim()) renderRecentSearches();
}
function show(view) {
  current = view;
  for (const v of $$(".view")) v.hidden = v.dataset.view !== view;
  for (const b of $$("#tabs button")) {
    if (b.dataset.tab === view) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  render(view);
  window.scrollTo(0, 0);
}
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  show(b.dataset.tab);
  if (b.dataset.tab === "search") $("#q").focus();
});

// ------------------------------------------------------------------ home

function renderHome() {
  const body = $("#home-body");
  body.replaceChildren();
  const recent = library.recent(), most = library.onRepeat(), saved = library.saved();
  if (!recent.length && !saved.length) {
    body.append(h("p", { class: "empty" }, "Nothing played yet."),
      h("button", { type: "button", class: "wide-btn", onclick: () => { show("search"); $("#q").focus(); } }, "Search for something to play"));
    return;
  }
  if (recent.length) {
    const l = recent.slice(0, 12);
    body.append(h("h2", { class: "section" }, "Jump back in"), h("div", { class: "shelf" }, l.map((t, i) => card(t, l, i))));
  }
  if (most.length) {
    body.append(h("h2", { class: "section" }, "On repeat"), h("ol", { class: "list" }, most.slice(0, 6).map((t, i, l) => row(t, l, i))));
  }
  if (saved.length) {
    body.append(h("h2", { class: "section" }, "Saved"), h("ol", { class: "list" }, saved.slice(0, 8).map((t, i) => row(t, saved, i))));
    if (saved.length > 8) body.append(h("button", { type: "button", class: "more", onclick: () => show("library") }, `All ${saved.length} saved`));
  }
}

// ------------------------------------------------------------------ search

let source = "all", seq = 0, debounce, lastRes = null;

function renderRecentSearches() {
  const l = library.searches();
  const body = $("#search-body");
  body.replaceChildren();
  if (!l.length) return;
  body.append(h("h2", { class: "section" }, "Recent searches"),
    h("div", { class: "recent-q" }, l.map((q) => h("button", { type: "button", dir: "auto", onclick: () => { $("#q").value = q; runSearch(q); } }, q))));
}

function renderResults(res) {
  const body = $("#search-body");
  body.replaceChildren();
  const err = res.errors || {};
  const sections = source === "all" ? [["music", "Songs"], ["youtube", "Videos"]] : [[source, null]];
  let any = false;
  for (const [src, title] of sections) {
    const list = res.results[src] || [];
    if (err[src] && !list.length) body.append(h("p", { class: "err" }, `${title || "Search"} didn't load. Try again.`));
    if (!list.length) continue;
    any = true;
    const shown = source === "all" ? list.slice(0, 5) : list;
    if (title) body.append(h("h2", { class: "section" }, title));
    body.append(h("ol", { class: "list" }, shown.map((t, i) => row(t, list, i))));
    if (source === "all" && list.length > 5) {
      body.append(h("button", { type: "button", class: "more", onclick: () => setSource(src) }, `More ${title.toLowerCase()}`));
    }
  }
  if (!any && !Object.keys(err).length) body.append(h("p", { class: "empty", dir: "auto" }, `No results for "${res.q}".`));
}

async function runSearch(q) {
  q = q.trim();
  if (!q) return renderRecentSearches();
  const my = ++seq;
  $("#search-body").replaceChildren(...Array.from({ length: 6 }, () => h("div", { class: "skeleton" })));
  try {
    const res = await api.search(q);
    if (my !== seq) return;
    lastRes = res;
    library.rememberSearch(q);
    renderResults(res);
  } catch (e) {
    if (my === seq) $("#search-body").replaceChildren(h("p", { class: "err" }, e.message));
  }
}
function setSource(s) {
  source = s;
  for (const c of $$("#chips .chip")) c.setAttribute("aria-pressed", String(c.dataset.src === s));
  window.scrollTo(0, 0);
  if (lastRes && lastRes.q === $("#q").value.trim()) renderResults(lastRes);
  else runSearch($("#q").value);
}
$("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) setSource(c.dataset.src); });
$("#q").addEventListener("input", (e) => {
  clearTimeout(debounce);
  const q = e.target.value;
  if (!q.trim()) { seq++; return renderRecentSearches(); }
  if (q.trim().length >= 2) debounce = setTimeout(() => runSearch(q), 500);
});
$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(debounce);
  $("#q").blur();
  runSearch($("#q").value);
});

// ------------------------------------------------------------------ library

let libTab = "saved";
function renderLibrary() {
  const list = libTab === "saved" ? library.saved() : library.recent(200);
  const body = $("#library-body");
  body.replaceChildren();
  if (!list.length) {
    body.append(h("p", { class: "empty" }, libTab === "saved" ? "Nothing saved yet. Tap the heart in the player, or ••• on any song." : "Nothing played yet."));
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
  body.append(h("ol", { class: "list" }, list.map((t, i) => row(t, list, i, { showKind: true }))));
}
$("#lib-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-lib]");
  if (!b) return;
  libTab = b.dataset.lib;
  for (const x of $$("#lib-seg button")) x.setAttribute("aria-pressed", String(x === b));
  renderLibrary();
});

// ------------------------------------------------------------------ the video box
// The YouTube iframe must never be moved in the page (that reloads it), so it
// stays put and is positioned over whichever slot is showing.

const box = $("#yt-box"), sheet = $("#sheet");
function placeBox() {
  const t = player.current;
  const open = !sheet.hidden;
  const slot = open ? $("#stage-slot") : $("#mini-slot");
  if (!t || (!open && $("#mini").hidden)) { box.classList.add("off"); return; }
  const r = slot.getBoundingClientRect();
  box.classList.remove("off");
  box.classList.toggle("full-pos", open);
  box.classList.toggle("mini-pos", !open);
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}
window.addEventListener("resize", placeBox);
window.addEventListener("orientationchange", () => setTimeout(placeBox, 300));
sheet.addEventListener("scroll", placeBox, { passive: true });

// ------------------------------------------------------------------ mini player

function renderMini() {
  const t = player.current;
  $("#mini").hidden = !t;
  if (t) {
    $("#mini-title").textContent = t.title;
    $("#mini-artist").textContent = t.artist || "";
  }
  placeBox();
}
function renderPlayState() {
  const playing = player.playing;
  for (const b of [$("#mini-toggle"), $("#toggle")]) {
    setIcon(b, playing ? "pause" : "play");
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
  }
}
$("#mini-toggle").addEventListener("click", () => player.toggle());
$("#mini-next").addEventListener("click", () => player.next());
$("#mini-open").addEventListener("click", () => openSheet());

// ------------------------------------------------------------------ player sheet

function openSheet() {
  if (!player.current) return;
  sheet.hidden = false;
  sheet.scrollTop = 0;
  document.body.style.overflow = "hidden";
  history.pushState({ sheet: true }, "");
  renderSheet();
  requestAnimationFrame(placeBox);
}
function closeSheet(fromPop = false) {
  if (sheet.hidden) return;
  sheet.hidden = true;
  document.body.style.overflow = "";
  placeBox();
  if (!fromPop && history.state && history.state.sheet) history.back();
}
$("#sheet-close").addEventListener("click", () => closeSheet());
window.addEventListener("popstate", () => closeSheet(true));
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea") || document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") closeSheet();
  if (e.key === " " && player.current) { e.preventDefault(); player.toggle(); }
});
$("#lock-help").addEventListener("click", () => $("#lock-dlg").showModal());

// Tint the player from the artwork (loaded separately so a missing CORS header can't break the picture)
let tintFor = "";
function tint(t) {
  if (tintFor === t.id) return;
  tintFor = t.id;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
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
      const [hh, ss, ll] = hsl(r / w, g / w, b / w);
      document.documentElement.style.setProperty("--tint", `hsl(${hh} ${Math.min(ss, 55)}% ${Math.min(Math.max(ll, 18), 30)}%)`);
    } catch {}
  };
  img.src = thumbOf(t);
}
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  let hh = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    hh = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  }
  return [Math.round(hh), Math.round(s * 100), Math.round(l * 100)];
}

function renderSheet() {
  const t = player.current;
  if (!t) return;
  tint(t);
  $("#now-title").textContent = t.title;
  $("#now-artist").textContent = [t.artist, SOURCE_LABEL[t.origin]].filter(Boolean).join(" · ");
  const saved = library.isSaved(t.id);
  $("#save").classList.toggle("on", saved);
  setIcon($("#save"), saved ? "heart-on" : "heart");
  $("#save").setAttribute("aria-label", saved ? "Remove from Saved" : "Save");
  if (sheet.hidden) return;
  const up = player.queue.slice(player.index + 1, player.index + 31);
  $("#up-next").replaceChildren(...(up.length
    ? up.map((q, i) => h("li", { class: "row" },
        h("button", { type: "button", class: "row-main", onclick: () => player.jump(player.index + 1 + i) },
          h("img", { class: "thumb", src: thumbOf(q), alt: "", loading: "lazy" }),
          h("span", { class: "row-text" },
            h("span", { class: "row-title", dir: "auto" }, q.title),
            h("span", { class: "row-meta", dir: "auto" }, [q.artist, q.radio && "Similar"].filter(Boolean).join(" · "))))))
    : [h("li", { class: "note" }, settings.radio ? "Finding similar songs..." : "Nothing queued.")]));
}
$("#toggle").addEventListener("click", () => player.toggle());
$("#next").addEventListener("click", () => player.next());
$("#prev").addEventListener("click", () => player.prev());
$("#save").addEventListener("click", () => player.current && toggleSave(player.current));

let seeking = false;
const seekEl = $("#seek");
seekEl.addEventListener("input", () => {
  seeking = true;
  const d = player.duration();
  if (d) $("#t-now").textContent = fmtTime((seekEl.value / 1000) * d);
  seekEl.style.setProperty("--p", `${seekEl.value / 10}%`);
});
seekEl.addEventListener("change", () => {
  const d = player.duration();
  if (d) player.seek((seekEl.value / 1000) * d);
  seeking = false;
});

player.addEventListener("time", (e) => {
  const { current: ct, duration: d } = e.detail;
  const p = d > 0 ? Math.min(1, ct / d) : 0;
  $("#mini-bar").style.width = `${p * 100}%`;
  if (sheet.hidden || seeking) return;
  seekEl.value = Math.round(p * 1000);
  seekEl.style.setProperty("--p", `${p * 100}%`);
  $("#t-now").textContent = fmtTime(ct);
  $("#t-left").textContent = d ? `-${fmtTime(d - ct)}` : "";
});
player.addEventListener("change", () => { renderMini(); renderPlayState(); markPlaying(); renderSheet(); });
player.addEventListener("state", renderPlayState);

// ------------------------------------------------------------------ settings

$("#open-settings").addEventListener("click", () => {
  $("#set-skip").checked = settings.skip;
  $("#set-radio").checked = settings.radio;
  $("#settings").showModal();
});
for (const [id, k] of [["set-skip", "skip"], ["set-radio", "radio"]]) {
  $(`#${id}`).addEventListener("change", (e) => { settings[k] = e.target.checked; saveSettings(); });
}
$("#export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(library.backup(), null, 1)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `watchr-backup-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});
$("#import").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    library.restore(JSON.parse(await f.text()));
    toast("Library restored");
    $("#settings").close();
    show("library");
  } catch (err) {
    toast(err.message || "That file couldn't be read.");
  }
  e.target.value = "";
});

// ------------------------------------------------------------------ start

player.init($("#yt"));
renderMini();
renderPlayState();
show("home");

// First visit: show how to keep it playing with the screen off
try {
  if (!localStorage.getItem("watchr.seenLockHelp")) {
    localStorage.setItem("watchr.seenLockHelp", "1");
    player.addEventListener("state", function once() {
      if (!player.playing) return;
      player.removeEventListener("state", once);
      setTimeout(() => toast("Tip: tap Screen off in the player to keep music going with your phone locked."), 1500);
    });
  }
} catch {}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
