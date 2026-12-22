/**
 * Glass Flow — Inspiration Features Module
 *  - Inspo 1: Deterministic Waveform Scrubber + Fullscreen "Up Next" Artwork Thumbnail Strip
 *  - Inspo 2: Vinyl Record Crate Stack (Color-tinted overlapping sleeve deck for Albums / Library)
 *  - Inspo 3: Remaining-time toggle (-1:21) + cohesive mobile/Android rounded glass metadata
 */

import { applyThumbWithFallback } from "./api.js";
import { extractDominantColor } from "./artworkAccent.js";

const CRATE_FALLBACK_PALETTES = [
  "74, 84, 118",
  "108, 72, 62",
  "54, 96, 84",
  "102, 68, 108",
  "118, 92, 46",
  "64, 86, 122",
  "112, 58, 66",
];

function hashSeed(str) {
  let h = 2166136261;
  const s = String(str || "glass-flow");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function buildWaveformPeaks(seedKey, count = 48) {
  let state = hashSeed(seedKey) || 1337;
  const peaks = [];
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const r = (state & 0xffff) / 0xffff;
    const env = Math.sin((i / Math.max(1, count - 1)) * Math.PI);
    const wave = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.42 + (state % 7)));
    const val = Math.max(0.18, Math.min(1, (0.28 + r * 0.62) * (0.45 + env * 0.55) * wave + 0.14));
    peaks.push(val);
  }
  return peaks;
}

let lastWaveformKey = "";

export function renderWaveformBars(containerEl, track, barCount = 48) {
  if (!containerEl) return;
  const key = track ? `${track.id || ""}|${track.title || ""}|${track.artist || ""}|${barCount}` : "";
  if (key === lastWaveformKey && containerEl.childElementCount === barCount) return;
  lastWaveformKey = key;

  const peaks = buildWaveformPeaks(key || "idle", barCount);
  containerEl.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (let i = 0; i < peaks.length; i++) {
    const bar = document.createElement("span");
    bar.className = "wf-bar";
    bar.style.setProperty("--h", peaks[i].toFixed(3));
    bar.dataset.pos = (i / Math.max(1, peaks.length - 1)).toFixed(4);
    frag.appendChild(bar);
  }
  containerEl.appendChild(frag);
}

export function syncWaveformProgress(containerEl, frac) {
  if (!containerEl) return;
  const p = Math.max(0, Math.min(1, Number(frac) || 0));
  containerEl.style.setProperty("--wf-p", `${(p * 100).toFixed(2)}%`);
  const bars = containerEl.children;
  for (let i = 0; i < bars.length; i++) {
    const pos = i / Math.max(1, bars.length - 1);
    bars[i].classList.toggle("is-played", pos <= p);
  }
}

/* ---- Inspo 2: Vinyl Record Crate Stack View ---- */

export function renderCrateStack(albums = [], { onOpen, onPlay, onRemove, onArtistClick } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "crate-stack";

  albums.forEach((alb, idx) => {
    const card = document.createElement("article");
    card.className = "crate-card";
    card.tabIndex = 0;
    const fallbackRgb = CRATE_FALLBACK_PALETTES[idx % CRATE_FALLBACK_PALETTES.length];
    card.style.setProperty("--crate-rgb", fallbackRgb);
    card.style.zIndex = String(10 + idx);

    const info = document.createElement("div");
    info.className = "crate-info";

    const title = document.createElement("h3");
    title.className = "crate-title";
    title.textContent = alb.title || "Untitled Album";

    const artistBtn = document.createElement("button");
    artistBtn.type = "button";
    artistBtn.className = "artist-link crate-artist";
    artistBtn.textContent = alb.artist || "Unknown Artist";
    artistBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onArtistClick?.({ id: alb.artistId || "", name: alb.artist, picture: alb.cover || "" });
    });

    const yearEl = document.createElement("div");
    yearEl.className = "crate-year";
    yearEl.textContent = alb.year ? String(alb.year) : "";

    const pills = document.createElement("div");
    pills.className = "crate-pills";
    const typePill = document.createElement("span");
    typePill.className = "crate-pill";
    typePill.textContent = String(alb.recordType || "ALBUM").toUpperCase();
    pills.appendChild(typePill);
    if (alb.trackCount) {
      const countPill = document.createElement("span");
      countPill.className = "crate-pill";
      countPill.textContent = `${alb.trackCount} TRK`;
      pills.appendChild(countPill);
    }

    info.appendChild(title);
    info.appendChild(artistBtn);
    if (alb.year) info.appendChild(yearEl);
    info.appendChild(pills);

    const artWrap = document.createElement("div");
    artWrap.className = "crate-art-wrap";
    const img = document.createElement("img");
    img.className = "crate-art";
    img.alt = alb.title || "Album";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, alb.cover, alb.cover);
    artWrap.appendChild(img);

    if (onPlay) {
      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "crate-play-btn";
      playBtn.setAttribute("aria-label", `Play ${alb.title}`);
      playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
      playBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onPlay(alb);
      });
      artWrap.appendChild(playBtn);
    }

    if (onRemove) {
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "crate-rm-btn";
      rmBtn.title = "Remove saved album";
      rmBtn.setAttribute("aria-label", `Remove ${alb.title}`);
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onRemove(alb);
      });
      card.appendChild(rmBtn);
    }

    card.appendChild(info);
    card.appendChild(artWrap);

    const open = () => onOpen?.(alb);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });

    // Tint each sleeve dynamically from its artwork palette
    if (alb.cover) {
      extractDominantColor(alb.cover).then((raw) => {
        if (!raw) return;
        const dr = Math.round(raw.r * 0.56);
        const dg = Math.round(raw.g * 0.56);
        const db = Math.round(raw.b * 0.56);
        card.style.setProperty("--crate-rgb", `${dr}, ${dg}, ${db}`);
      });
    }

    wrap.appendChild(card);
  });

  return wrap;
}
