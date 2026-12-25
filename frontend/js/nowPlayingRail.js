/**
 * Glass Flow — Flush Liquid Glass Right-Side Now Playing Rail (Ideas A + B + C)
 * Desktop Home / Browse ONLY — leaves Fullscreen Cover Flow (#lyrics-panel & #queue-drawer)
 * completely untouched!
 */

import { applyThumbWithFallback } from "./api.js";
import { primaryArtistName } from "./discover.js";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function initNowPlayingRail(ctx) {
  const ui = {
    rail: document.getElementById("now-playing-rail"),
    ambient: document.getElementById("np-rail-ambient"),
    toggleBtn: document.getElementById("btn-np-rail-toggle"),
    btnFullscreen: document.getElementById("btn-np-rail-fullscreen"),
    btnClose: document.getElementById("btn-np-rail-close"),

    stickyBar: document.getElementById("np-rail-sticky-bar"),
    stickyCover: document.getElementById("np-sticky-cover"),
    stickyTitle: document.getElementById("np-sticky-title"),
    stickyArtist: document.getElementById("np-sticky-artist"),
    titleLabel: document.getElementById("np-rail-title-label"),

    emptyState: document.getElementById("np-empty-state"),
    activeBody: document.getElementById("np-active-body"),
    scroll: document.getElementById("np-rail-scroll"),

    coverStage: document.getElementById("np-cover-stage"),
    coverBtn: document.getElementById("np-cover-wrap"),
    cover: document.getElementById("np-cover"),
    coverPlaceholder: document.getElementById("np-cover-placeholder"),
    title: document.getElementById("np-title"),
    artistBtn: document.getElementById("np-artist"),
    btnLike: document.getElementById("btn-np-like"),
    btnAddPl: document.getElementById("btn-np-add-pl"),

    lyricsSection: document.getElementById("np-lyrics-section"),
    lyricsBadge: document.getElementById("np-lyrics-badge"),
    btnLyricsTranslate: document.getElementById("btn-np-lyrics-translate"),
    btnLyricsEdit: document.getElementById("btn-np-lyrics-edit"),
    btnLyricsExpand: document.getElementById("btn-np-lyrics-expand"),
    lyricsEditForm: document.getElementById("np-lyrics-edit-form"),
    lyricsEditTitle: document.getElementById("np-lyrics-edit-title"),
    lyricsEditArtist: document.getElementById("np-lyrics-edit-artist"),
    lyricsPreview: document.getElementById("np-lyrics-preview"),
    lyricsFullWrap: document.getElementById("np-lyrics-full-wrap"),
    lyricsFullScroll: document.getElementById("np-lyrics-full-scroll"),
    lyricsResync: document.getElementById("np-lyrics-resync"),

    queueSection: document.getElementById("np-queue-section"),
    queueCount: document.getElementById("np-queue-count"),
    btnQRefresh: document.getElementById("btn-np-q-refresh"),
    btnQShuffle: document.getElementById("btn-np-q-shuffle"),
    btnQClear: document.getElementById("btn-np-q-clear"),
    queueList: document.getElementById("np-queue-list"),
  };

  if (!ui.rail) return null;

  let isOpen = false;
  let userClosed = false;
  let lyricsExpanded = false;
  let currentTrack = null;
  let dragFromIdx = null;
  let lastThumbUrl = "";

  // Lyrics mirror state (independent of Fullscreen LyricsView!)
  let lyricsMode = "idle"; // idle | loading | karaoke | synced | plain | instrumental | empty
  let lyricsLines = [];
  let fullLineEls = [];
  let fullWordGroups = [];
  let activeLineIdx = -1;
  let previewLineIdx = -999;
  let previewActiveWords = [];
  let manualScrollUntil = 0;
  let scrollRafId = null;
  let scrollTargetTop = 0;
  let scrollVel = 0;
  let lastScrollTime = 0;
  let collapseRafPending = false;

  function isDesktop() {
    return (
      !document.body.classList.contains("is-mobile") &&
      !document.body.classList.contains("is-tv")
    );
  }

  function applyOpenState() {
    const show = Boolean(isOpen && isDesktop());
    document.body.classList.toggle("np-rail-open", show);
    ui.rail.classList.toggle("is-open", show);
    ui.rail.setAttribute("aria-hidden", String(!show));
    if (ui.toggleBtn) {
      ui.toggleBtn.classList.toggle("is-active", show);
      ui.toggleBtn.setAttribute("aria-pressed", String(show));
    }
  }

  function setOpen(open, { userInitiated = false } = {}) {
    isOpen = Boolean(open);
    if (userInitiated && !isOpen) userClosed = true;
    if (userInitiated && isOpen) userClosed = false;
    if (isOpen && ctx.closeAlbumPeekIfOpen) ctx.closeAlbumPeekIfOpen();
    applyOpenState();
    if (isOpen && lyricsExpanded && (lyricsMode === "synced" || lyricsMode === "karaoke")) {
      requestAnimationFrame(() => scrollFullToActive(false));
    }
  }

  function onTrackStarted() {
    if (!isDesktop()) return;
    if (!userClosed && !isOpen) {
      setOpen(true);
    }
  }

  function setTrack(track, playing = false) {
    currentTrack = track || null;
    if (!currentTrack) {
      if (ui.emptyState) ui.emptyState.hidden = false;
      if (ui.activeBody) ui.activeBody.hidden = true;
      if (ui.ambient) ui.ambient.style.backgroundImage = "";
      if (ui.title) ui.title.textContent = "Nothing Playing";
      if (ui.artistBtn) ui.artistBtn.textContent = "";
      if (ui.stickyTitle) ui.stickyTitle.textContent = "Now Playing";
      if (ui.stickyArtist) ui.stickyArtist.textContent = "";
      if (ui.cover) ui.cover.hidden = true;
      if (ui.coverPlaceholder) ui.coverPlaceholder.hidden = false;
      if (ui.stickyCover) ui.stickyCover.hidden = true;
      lastThumbUrl = "";
      setPlayState(false);
      return;
    }

    if (ui.emptyState) ui.emptyState.hidden = true;
    if (ui.activeBody) ui.activeBody.hidden = false;

    const titleText = currentTrack.title || "Unknown Title";
    const artistText = currentTrack.artist || "Unknown Artist";
    if (ui.title) ui.title.textContent = titleText;
    if (ui.artistBtn) ui.artistBtn.textContent = artistText;
    if (ui.stickyTitle) ui.stickyTitle.textContent = titleText;
    if (ui.stickyArtist) ui.stickyArtist.textContent = artistText;

    if (ui.lyricsEditTitle) ui.lyricsEditTitle.value = titleText;
    if (ui.lyricsEditArtist) ui.lyricsEditArtist.value = artistText;

    const thumb = currentTrack.thumbnail || currentTrack.thumbnailFallback || "";
    const fallback = currentTrack.thumbnailFallback || thumb;
    if (thumb) {
      if (ui.cover) {
        ui.cover.hidden = false;
        if (thumb !== lastThumbUrl) {
          ui.cover.classList.add("is-switching");
          applyThumbWithFallback(ui.cover, thumb, fallback);
          requestAnimationFrame(() => ui.cover.classList.remove("is-switching"));
        } else {
          applyThumbWithFallback(ui.cover, thumb, fallback);
        }
      }
      if (ui.coverPlaceholder) ui.coverPlaceholder.hidden = true;
      if (ui.stickyCover) {
        ui.stickyCover.hidden = false;
        applyThumbWithFallback(ui.stickyCover, thumb, fallback);
      }
      if (ui.ambient) {
        const safe = thumb.replace(/"/g, '\\"');
        ui.ambient.style.backgroundImage = `url("${safe}")`;
      }
      lastThumbUrl = thumb;
    } else {
      if (ui.cover) ui.cover.hidden = true;
      if (ui.coverPlaceholder) ui.coverPlaceholder.hidden = false;
      if (ui.stickyCover) ui.stickyCover.hidden = true;
      if (ui.ambient) ui.ambient.style.backgroundImage = "";
      lastThumbUrl = "";
    }

    setPlayState(playing);
  }

  function setPlayState(playing) {
    ui.rail.classList.toggle("is-playing", Boolean(playing));
  }

  function syncLike(liked) {
    if (!ui.btnLike) return;
    ui.btnLike.classList.toggle("is-liked", Boolean(liked));
    ui.btnLike.setAttribute("aria-pressed", String(Boolean(liked)));
    ui.btnLike.disabled = !currentTrack;
  }

  /* ---- Idea B: Scroll-Reactive Collapsing Cover ---- */
  let lastCollapseP = -1;
  let lastCollapsed = false;

  function updateCollapse() {
    collapseRafPending = false;
    if (!ui.scroll || lyricsExpanded) {
      if (lastCollapseP !== 0) {
        lastCollapseP = 0;
        ui.rail.style.setProperty("--np-collapse", "0");
      }
      if (lastCollapsed) {
        lastCollapsed = false;
        ui.rail.classList.remove("is-cover-collapsed");
      }
      return;
    }
    const p = clamp(ui.scroll.scrollTop / 165, 0, 1);
    const rounded = Math.round(p * 1000) / 1000;
    if (rounded !== lastCollapseP) {
      lastCollapseP = rounded;
      ui.rail.style.setProperty("--np-collapse", rounded.toFixed(3));
    }
    const collapsed = p > 0.55;
    if (collapsed !== lastCollapsed) {
      lastCollapsed = collapsed;
      ui.rail.classList.toggle("is-cover-collapsed", collapsed);
    }
  }

  ui.scroll?.addEventListener(
    "scroll",
    () => {
      if (collapseRafPending) return;
      collapseRafPending = true;
      requestAnimationFrame(updateCollapse);
    },
    { passive: true }
  );

  /* ---- Lyrics Preview + In-Rail Expand ---- */
  function cancelFullScrollAnim() {
    if (scrollRafId !== null) {
      cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
    scrollVel = 0;
  }

  function setLyricsExpanded(expanded) {
    lyricsExpanded = Boolean(expanded);
    ui.rail.classList.toggle("is-lyrics-expanded", lyricsExpanded);
    if (ui.btnLyricsExpand) {
      ui.btnLyricsExpand.textContent = lyricsExpanded ? "Done" : "Expand";
      ui.btnLyricsExpand.setAttribute("aria-expanded", String(lyricsExpanded));
    }
    if (ui.lyricsPreview) ui.lyricsPreview.hidden = lyricsExpanded;
    if (ui.lyricsFullWrap) ui.lyricsFullWrap.hidden = !lyricsExpanded;
    if (lyricsExpanded) {
      lastCollapseP = 0;
      lastCollapsed = false;
      ui.rail.style.setProperty("--np-collapse", "0");
      ui.rail.classList.remove("is-cover-collapsed");
      manualScrollUntil = 0;
      if (ui.lyricsResync) ui.lyricsResync.hidden = true;
      requestAnimationFrame(() => scrollFullToActive(false));
    } else {
      cancelFullScrollAnim();
      if (ui.lyricsEditForm) ui.lyricsEditForm.hidden = true;
      requestAnimationFrame(updateCollapse);
    }
  }

  function setLyricsIdle() {
    cancelFullScrollAnim();
    lyricsMode = "idle";
    lyricsLines = [];
    fullLineEls = [];
    fullWordGroups = [];
    activeLineIdx = -1;
    previewLineIdx = -999;
    previewActiveWords = [];
    if (ui.lyricsBadge) {
      ui.lyricsBadge.textContent = "Lyrics";
      ui.lyricsBadge.classList.remove("is-karaoke");
    }
    if (ui.lyricsPreview) {
      ui.lyricsPreview.innerHTML = `<div class="np-lyric-state">Play a song for live lyrics</div>`;
    }
    if (ui.lyricsFullScroll) {
      ui.lyricsFullScroll.innerHTML = `<div class="np-lyric-state">Play a song to view synced lyrics.</div>`;
    }
    if (ui.lyricsResync) ui.lyricsResync.hidden = true;
  }

  function setLyricsLoading() {
    cancelFullScrollAnim();
    lyricsMode = "loading";
    lyricsLines = [];
    fullLineEls = [];
    fullWordGroups = [];
    activeLineIdx = -1;
    previewLineIdx = -999;
    previewActiveWords = [];
    if (ui.lyricsBadge) {
      ui.lyricsBadge.textContent = "Searching...";
      ui.lyricsBadge.classList.remove("is-karaoke");
    }
    const skel = `
      <div class="np-lyric-skel">
        <div class="shimmer-box" style="height:14px;width:72%"></div>
        <div class="shimmer-box" style="height:16px;width:88%"></div>
        <div class="shimmer-box" style="height:14px;width:62%"></div>
      </div>`;
    if (ui.lyricsPreview) ui.lyricsPreview.innerHTML = skel;
    if (ui.lyricsFullScroll) ui.lyricsFullScroll.innerHTML = skel;
    if (ui.lyricsResync) ui.lyricsResync.hidden = true;
  }

  function setLyricsData(data) {
    cancelFullScrollAnim();
    lyricsLines = [];
    fullLineEls = [];
    fullWordGroups = [];
    activeLineIdx = -1;
    previewLineIdx = -999;
    previewActiveWords = [];
    manualScrollUntil = 0;
    if (ui.lyricsResync) ui.lyricsResync.hidden = true;
    if (ui.lyricsBadge) {
      ui.lyricsBadge.textContent = "Lyrics";
      ui.lyricsBadge.classList.remove("is-karaoke");
    }

    if (!data || !data.found) {
      lyricsMode = "empty";
      const msg = `<div class="np-lyric-state">No lyrics found for this track.</div>`;
      if (ui.lyricsPreview) ui.lyricsPreview.innerHTML = msg;
      if (ui.lyricsFullScroll) {
        ui.lyricsFullScroll.innerHTML = `${msg}<div class="np-lyric-state-sub">Click "Edit" to fix the song title or artist.</div>`;
      }
      return;
    }

    if (data.instrumental) {
      lyricsMode = "instrumental";
      const msg = `<div class="np-lyric-state">Instrumental track</div>`;
      if (ui.lyricsPreview) ui.lyricsPreview.innerHTML = msg;
      if (ui.lyricsFullScroll) ui.lyricsFullScroll.innerHTML = msg;
      return;
    }

    const hasKaraoke =
      Boolean(data.karaoke) &&
      Array.isArray(data.lines) &&
      data.lines.some((l) => Array.isArray(l.words) && l.words.length > 0);

    if (hasKaraoke) {
      lyricsMode = "karaoke";
      lyricsLines = data.lines;
      renderFullTimedLines(true);
      renderMiniPreview(-1, 0);
      return;
    }

    if (data.synced && Array.isArray(data.lines) && data.lines.length > 0) {
      lyricsMode = "synced";
      lyricsLines = data.lines;
      renderFullTimedLines(false);
      renderMiniPreview(-1, 0);
      return;
    }

    if (data.plainLyrics) {
      lyricsMode = "plain";
      const firstLines = data.plainLyrics
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
      if (ui.lyricsPreview) {
        ui.lyricsPreview.innerHTML = firstLines
          .map((l, i) => `<div class="np-preview-line${i === 0 ? " is-active" : ""}">${escapeHtml(l)}</div>`)
          .join("");
      }
      if (ui.lyricsFullScroll) {
        const div = document.createElement("div");
        div.className = "np-lyrics-plain";
        div.textContent = data.plainLyrics;
        ui.lyricsFullScroll.innerHTML = "";
        ui.lyricsFullScroll.appendChild(div);
        ui.lyricsFullScroll.scrollTop = 0;
      }
      return;
    }

    lyricsMode = "empty";
    if (ui.lyricsBadge) ui.lyricsBadge.textContent = "Lyrics";
    if (ui.lyricsPreview) ui.lyricsPreview.innerHTML = `<div class="np-lyric-state">No lyrics available.</div>`;
    if (ui.lyricsFullScroll) ui.lyricsFullScroll.innerHTML = `<div class="np-lyric-state">No lyrics available.</div>`;
  }

  function renderFullTimedLines(isKaraoke) {
    if (!ui.lyricsFullScroll) return;
    ui.lyricsFullScroll.innerHTML = "";
    const frag = document.createDocumentFragment();
    fullWordGroups = [];

    fullLineEls = lyricsLines.map((line, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const lineHasWords = isKaraoke && Array.isArray(line.words) && line.words.length > 0;
      btn.className = `np-lyric-line dist-far${lineHasWords ? " is-karaoke-line" : ""}`;
      const wordGroup = [];
      if (lineHasWords) {
        line.words.forEach((w, wIdx) => {
          const span = document.createElement("span");
          span.className = "np-k-word";
          span.textContent = w.text;
          btn.appendChild(span);
          if (w.spaceAfter && wIdx + 1 < line.words.length) {
            btn.appendChild(document.createTextNode(" "));
          }
          wordGroup.push({ el: span, start: w.start, end: w.end });
        });
      } else {
        btn.textContent = line.text;
      }
      fullWordGroups.push(wordGroup);
      btn.addEventListener("click", () => {
        manualScrollUntil = 0;
        if (ui.lyricsResync) ui.lyricsResync.hidden = true;
        ctx.onSeek?.(line.time);
        syncLyricsTime(line.time, true);
      });
      frag.appendChild(btn);
      return btn;
    });

    ui.lyricsFullScroll.appendChild(frag);
    ui.lyricsFullScroll.scrollTop = 0;
    applyFullDepthStyles(-1);
  }

  function getPreviewStage() {
    if (!ui.lyricsPreview) return null;
    let stage = ui.lyricsPreview.querySelector(".np-preview-stage");
    if (!stage) {
      ui.lyricsPreview.innerHTML = "";
      stage = document.createElement("div");
      stage.className = "np-preview-stage";
      ui.lyricsPreview.appendChild(stage);
    }
    return stage;
  }

  function buildPreviewNode(line, idx, isKaraoke) {
    const div = document.createElement("div");
    div.className = "np-preview-line";
    div.dataset.lineIdx = String(idx);
    const words = [];
    if (!line) {
      div.innerHTML = "&nbsp;";
      return { el: div, words };
    }
    if (isKaraoke && Array.isArray(line.words) && line.words.length > 0) {
      div.classList.add("is-karaoke-line");
      line.words.forEach((w, wIdx) => {
        const sp = document.createElement("span");
        sp.className = "np-k-word";
        sp.textContent = w.text;
        div.appendChild(sp);
        if (w.spaceAfter && wIdx + 1 < line.words.length) {
          div.appendChild(document.createTextNode(" "));
        }
        words.push({ el: sp, start: w.start, end: w.end });
      });
    } else {
      div.textContent = line.text || "";
    }
    return { el: div, words };
  }

  function renderMiniPreview(activeIdx, t) {
    if (!ui.lyricsPreview || !lyricsLines.length) return;
    const stage = getPreviewStage();
    if (!stage) return;

    const prevIdx = previewLineIdx;
    previewLineIdx = activeIdx;
    const isKaraoke = lyricsMode === "karaoke";

    // Build reusable sliding slots keyed by lineIdx so CSS transitions smoothly glide!
    const existing = new Map();
    stage.querySelectorAll(".np-preview-line[data-line-idx]").forEach((el) => {
      existing.set(Number(el.dataset.lineIdx), el);
    });

    const centerIdx = activeIdx >= 0 ? activeIdx : 0;
    const desired = [
      { idx: centerIdx - 1, role: activeIdx >= 0 ? "is-prev" : "is-hidden-top" },
      { idx: centerIdx, role: activeIdx >= 0 ? "is-active" : "is-upcoming" },
      { idx: centerIdx + 1, role: "is-next" },
    ];

    const keptIndices = new Set();
    previewActiveWords = [];

    for (const slot of desired) {
      if (slot.idx < 0 || slot.idx >= lyricsLines.length) continue;
      keptIndices.add(slot.idx);
      let el = existing.get(slot.idx);
      let isNew = false;

      if (!el) {
        const built = buildPreviewNode(lyricsLines[slot.idx], slot.idx, isKaraoke);
        el = built.el;
        // Enter smoothly from below when advancing forward (or above when seeking back)
        const enterFrom = slot.idx < prevIdx ? "is-enter-top" : "is-enter-bottom";
        el.classList.add(enterFrom);
        stage.appendChild(el);
        el._npWords = built.words;
        isNew = true;
      }

      if (slot.idx === activeIdx && Array.isArray(el._npWords)) {
        previewActiveWords = el._npWords;
      }

      const applyRole = () => {
        el.classList.remove(
          "is-enter-top",
          "is-enter-bottom",
          "is-leave-top",
          "is-leave-bottom",
          "is-hidden-top",
          "is-prev",
          "is-active",
          "is-upcoming",
          "is-next"
        );
        el.classList.add(slot.role);
      };

      if (isNew && prevIdx !== -999) {
        void el.offsetHeight;
        requestAnimationFrame(applyRole);
      } else {
        applyRole();
      }
    }

    // Smoothly fade & glide out old lines instead of destroying immediately
    for (const [idx, el] of existing.entries()) {
      if (keptIndices.has(idx)) continue;
      el.classList.remove("is-prev", "is-active", "is-upcoming", "is-next");
      el.classList.add(idx < centerIdx ? "is-leave-top" : "is-leave-bottom");
      el.dataset.lineIdx = "-9999";
      setTimeout(() => el.remove(), 780);
    }

    if (isKaraoke && activeIdx >= 0) {
      updateKaraokeWords(previewActiveWords, t);
    }
  }

  function updateKaraokeWords(group, t) {
    for (let i = 0; i < group.length; i++) {
      const w = group[i];
      let frac = 0;
      if (t >= w.end) frac = 1;
      else if (t > w.start) {
        const dur = Math.max(0.05, w.end - w.start);
        frac = clamp((t - w.start) / dur, 0, 1);
      }
      const lift = frac > 0.02 && frac < 0.98 ? (-1.5 * Math.sin(frac * Math.PI)).toFixed(2) : "0";
      w.el.style.setProperty("--p", `${(frac * 100).toFixed(1)}%`);
      w.el.style.setProperty("--lift", `${lift}px`);
    }
  }

  function applyFullDepthStyles(activeIdx) {
    for (let i = 0; i < fullLineEls.length; i++) {
      const el = fullLineEls[i];
      el.classList.remove("is-active", "dist-1", "dist-2", "dist-far");
      if (activeIdx === -1) {
        el.classList.add(i <= 1 ? "dist-1" : "dist-far");
        continue;
      }
      const d = Math.abs(i - activeIdx);
      if (d === 0) el.classList.add("is-active");
      else if (d === 1) el.classList.add("dist-1");
      else if (d === 2) el.classList.add("dist-2");
      else el.classList.add("dist-far");
    }
  }

  function scrollFullToActive(smooth = true) {
    if (!ui.lyricsFullScroll || activeLineIdx < 0 || !fullLineEls[activeLineIdx]) return;
    const activeEl = fullLineEls[activeLineIdx];
    const scrollRect = ui.lyricsFullScroll.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    const elTopInScroll = elRect.top - scrollRect.top + ui.lyricsFullScroll.scrollTop;
    const maxScroll = Math.max(
      0,
      ui.lyricsFullScroll.scrollHeight - ui.lyricsFullScroll.clientHeight
    );
    const target = clamp(
      elTopInScroll - ui.lyricsFullScroll.clientHeight * 0.44 + elRect.height * 0.5,
      0,
      maxScroll
    );
    if (!smooth || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      cancelFullScrollAnim();
      ui.lyricsFullScroll.scrollTop = target;
      return;
    }
    scrollTargetTop = target;
    if (scrollRafId !== null) return;
    let pos = ui.lyricsFullScroll.scrollTop;
    lastScrollTime = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - lastScrollTime) / 1000));
      lastScrollTime = now;
      const disp = pos - scrollTargetTop;
      scrollVel += (-34 * disp - 11.8 * scrollVel) * dt;
      pos += scrollVel * dt;
      if (Math.abs(disp) < 0.45 && Math.abs(scrollVel) < 0.45) {
        ui.lyricsFullScroll.scrollTop = scrollTargetTop;
        scrollVel = 0;
        scrollRafId = null;
        return;
      }
      ui.lyricsFullScroll.scrollTop = pos;
      scrollRafId = requestAnimationFrame(tick);
    };
    scrollRafId = requestAnimationFrame(tick);
  }

  function syncLyricsTime(currentTime, forceScroll = false) {
    if ((lyricsMode !== "synced" && lyricsMode !== "karaoke") || !lyricsLines.length) return;
    const now = performance.now();
    let resyncedFromTimer = false;
    if (manualScrollUntil > 0 && now >= manualScrollUntil) {
      manualScrollUntil = 0;
      if (ui.lyricsResync) ui.lyricsResync.hidden = true;
      resyncedFromTimer = true;
    }

    const t = currentTime + (lyricsMode === "karaoke" ? 0.08 : 0.18);
    let lo = 0;
    let hi = lyricsLines.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lyricsLines[mid].time <= t) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (found !== previewLineIdx || forceScroll) {
      renderMiniPreview(found, t);
    } else if (lyricsMode === "karaoke" && found >= 0) {
      updateKaraokeWords(previewActiveWords, t);
    }

    if (found !== activeLineIdx || forceScroll || resyncedFromTimer) {
      const prev = activeLineIdx;
      activeLineIdx = found;
      applyFullDepthStyles(found);
      if (lyricsMode === "karaoke") {
        for (let i = 0; i < fullWordGroups.length; i++) {
          const g = fullWordGroups[i];
          if (!g.length) continue;
          if (i === found) updateKaraokeWords(g, t);
          else if (i < found) g.forEach((w) => { w.el.style.setProperty("--p", "100%"); w.el.style.setProperty("--lift", "0px"); });
          else if (i === prev || i > found) g.forEach((w) => { w.el.style.setProperty("--p", "0%"); w.el.style.setProperty("--lift", "0px"); });
        }
      }
      if (isOpen && lyricsExpanded && (forceScroll || resyncedFromTimer || now >= manualScrollUntil)) {
        scrollFullToActive(true);
      }
    } else if (lyricsExpanded && lyricsMode === "karaoke" && found >= 0 && fullWordGroups[found]) {
      updateKaraokeWords(fullWordGroups[found], t);
    }
  }

  /* ---- Zone 3: Open Hairline Up Next Queue ---- */
  function renderQueue(queue = [], activeIndex = -1, queueMode = "radio", radioFetching = false, shuffle = false) {
    if (!ui.queueList) return;
    if (ui.btnQShuffle) ui.btnQShuffle.classList.toggle("is-active", Boolean(shuffle));

    const upcomingCount = Math.max(0, queue.length - activeIndex - 1);
    if (ui.queueCount) {
      if (radioFetching) ui.queueCount.textContent = "Loading...";
      else if (!queue.length) ui.queueCount.textContent = "Empty";
      else if (upcomingCount > 0) ui.queueCount.textContent = `${upcomingCount} up next`;
      else ui.queueCount.textContent = queueMode === "playlist" ? "End of list" : "Autoplay";
    }

    ui.queueList.innerHTML = "";
    if (!queue.length) {
      ui.queueList.innerHTML = `<div class="np-queue-empty">Queue is empty. Play any track to begin.</div>`;
      return;
    }

    const start = Math.max(0, activeIndex + 1);
    const orderedIndices = [];
    for (let i = start; i < queue.length; i++) orderedIndices.push(i);
    if (!orderedIndices.length) {
      orderedIndices.push(activeIndex >= 0 ? activeIndex : 0);
    }

    const frag = document.createDocumentFragment();
    orderedIndices.slice(0, 30).forEach((idx) => {
      const tr = queue[idx];
      if (!tr) return;
      const isAct = idx === activeIndex;

      const row = document.createElement("div");
      row.className = `np-queue-row${isAct ? " is-active" : ""}`;
      row.draggable = true;
      row.tabIndex = 0;

      row.addEventListener("dragstart", (e) => {
        dragFromIdx = idx;
        row.classList.add("is-dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      row.addEventListener("dragend", () => {
        dragFromIdx = null;
        row.classList.remove("is-dragging");
        ui.queueList.querySelectorAll(".is-drag-over").forEach((el) => el.classList.remove("is-drag-over"));
      });
      row.addEventListener("dragover", (e) => {
        e.preventDefault();
        row.classList.add("is-drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("is-drag-over"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("is-drag-over");
        if (dragFromIdx === null || dragFromIdx === idx) return;
        ctx.onReorderQueue?.(dragFromIdx, idx);
      });

      const artWrap = document.createElement("div");
      artWrap.className = "np-queue-art-wrap";
      const img = document.createElement("img");
      img.className = "np-queue-art";
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      applyThumbWithFallback(img, tr.thumbnail, tr.thumbnailFallback);
      artWrap.appendChild(img);
      if (isAct) {
        const eq = document.createElement("span");
        eq.className = "mini-eq is-overlay";
        eq.setAttribute("aria-hidden", "true");
        eq.innerHTML = "<i></i><i></i><i></i>";
        artWrap.appendChild(eq);
      }

      const meta = document.createElement("div");
      meta.className = "np-queue-meta";
      const tEl = document.createElement("div");
      tEl.className = "np-queue-title";
      tEl.textContent = tr.title || "Unknown Title";
      const aEl = document.createElement("div");
      aEl.className = "np-queue-artist";
      aEl.textContent = tr.artist || "Unknown Artist";
      meta.appendChild(tEl);
      meta.appendChild(aEl);

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "np-queue-rm";
      rm.setAttribute("aria-label", `Remove ${tr.title}`);
      rm.textContent = "×";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        ctx.onRemoveQueue?.(idx);
      });

      row.appendChild(artWrap);
      row.appendChild(meta);
      row.appendChild(rm);
      row.addEventListener("click", () => ctx.onPlayIndex?.(idx));
      row.addEventListener("keydown", (e) => {
        if (e.target !== row) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          ctx.onPlayIndex?.(idx);
        }
      });
      frag.appendChild(row);
    });
    ui.queueList.appendChild(frag);
  }

  /* ---- Events ---- */
  ui.toggleBtn?.addEventListener("click", () => {
    if (document.body.classList.contains("peek-open")) {
      setOpen(true, { userInitiated: true });
    } else {
      setOpen(!isOpen, { userInitiated: true });
    }
  });
  ui.btnClose?.addEventListener("click", () => setOpen(false, { userInitiated: true }));
  ui.btnFullscreen?.addEventListener("click", () => ctx.onOpenPlayer?.());
  ui.coverBtn?.addEventListener("click", () => {
    if (currentTrack) ctx.onOpenPlayer?.();
  });
  ui.artistBtn?.addEventListener("click", () => {
    if (currentTrack?.artist) {
      ctx.onOpenArtist?.({
        name: primaryArtistName(currentTrack.artist),
        picture: currentTrack.thumbnail || "",
      });
    }
  });
  ui.btnLike?.addEventListener("click", () => ctx.onToggleLike?.());
  ui.btnAddPl?.addEventListener("click", () => {
    if (currentTrack) ctx.onAddToPlaylist?.(currentTrack);
  });

  ui.lyricsPreview?.addEventListener("click", () => setLyricsExpanded(true));
  ui.btnLyricsTranslate?.addEventListener("click", (e) => {
    e.stopPropagation();
    ctx.onToggleLyricsTranslate?.();
  });
  ui.btnLyricsExpand?.addEventListener("click", () => setLyricsExpanded(!lyricsExpanded));
  ui.btnLyricsEdit?.addEventListener("click", () => {
    if (!currentTrack) return;
    if (!lyricsExpanded) setLyricsExpanded(true);
    if (ui.lyricsEditForm) {
      ui.lyricsEditForm.hidden = !ui.lyricsEditForm.hidden;
      if (!ui.lyricsEditForm.hidden) ui.lyricsEditTitle?.focus();
    }
  });
  ui.lyricsEditForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!currentTrack) return;
    const t = ui.lyricsEditTitle?.value.trim();
    const a = ui.lyricsEditArtist?.value.trim() || "";
    if (!t) return;
    ui.lyricsEditForm.hidden = true;
    ctx.onRefetchLyrics?.(t, a);
  });

  const markManualScroll = () => {
    if ((lyricsMode !== "synced" && lyricsMode !== "karaoke") || !lyricsExpanded) return;
    cancelFullScrollAnim();
    manualScrollUntil = performance.now() + 4500;
    if (ui.lyricsResync) ui.lyricsResync.hidden = false;
  };
  ui.lyricsFullScroll?.addEventListener("wheel", markManualScroll, { passive: true });
  ui.lyricsFullScroll?.addEventListener("touchmove", markManualScroll, { passive: true });
  ui.lyricsFullScroll?.addEventListener("pointerdown", (e) => {
    if (e.target === ui.lyricsFullScroll) markManualScroll();
  });
  ui.lyricsResync?.addEventListener("click", () => {
    manualScrollUntil = 0;
    if (ui.lyricsResync) ui.lyricsResync.hidden = true;
    cancelFullScrollAnim();
    if (activeLineIdx >= 0) {
      scrollFullToActive(true);
    } else {
      ui.lyricsFullScroll?.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  ui.btnQRefresh?.addEventListener("click", () => ctx.onRefreshQueue?.());
  ui.btnQShuffle?.addEventListener("click", () => ctx.onToggleShuffle?.());
  ui.btnQClear?.addEventListener("click", () => ctx.onClearQueue?.());

  setLyricsIdle();
  applyOpenState();

  return {
    isOpen: () => isOpen,
    setOpen,
    onTrackStarted,
    setTrack,
    setPlayState,
    syncLike,
    setLyricsIdle,
    setLyricsLoading,
    setLyricsData,
    syncLyricsTime,
    setTranslateState: (active, loading = false) => {
      if (!ui.btnLyricsTranslate) return;
      ui.btnLyricsTranslate.classList.toggle("is-active", Boolean(active));
      ui.btnLyricsTranslate.classList.toggle("is-loading", Boolean(loading));
      ui.btnLyricsTranslate.setAttribute("aria-pressed", String(Boolean(active)));
    },
    setLyricsTranslations: (translatedLines) => {
      if (!ui.lyricsFullScroll) return;
      ui.lyricsFullScroll.querySelectorAll(".lyric-translation").forEach((el) => el.remove());
      if (!Array.isArray(translatedLines) || !translatedLines.length) return;
      if ((lyricsMode === "synced" || lyricsMode === "karaoke") && fullLineEls.length) {
        fullLineEls.forEach((btn, idx) => {
          const tr = (translatedLines[idx] || "").trim();
          const orig = (lyricsLines[idx]?.text || "").trim();
          if (!tr || tr.toLowerCase() === orig.toLowerCase()) return;
          const sub = document.createElement("span");
          sub.className = "lyric-translation";
          sub.textContent = tr;
          btn.appendChild(sub);
        });
        if (isOpen && lyricsExpanded && performance.now() >= manualScrollUntil) {
          requestAnimationFrame(() => scrollFullToActive(false));
        }
      } else if (lyricsMode === "plain") {
        const plainEl = ui.lyricsFullScroll.querySelector(".np-lyrics-plain");
        if (!plainEl) return;
        const origLines = plainEl.dataset.origLines
          ? JSON.parse(plainEl.dataset.origLines)
          : plainEl.textContent.split("\n");
        plainEl.dataset.origLines = JSON.stringify(origLines);
        plainEl.innerHTML = "";
        origLines.forEach((orig, idx) => {
          const o = orig.trim();
          if (!o) {
            plainEl.appendChild(document.createElement("br"));
            return;
          }
          const wrap = document.createElement("div");
          wrap.className = "lyrics-plain-pair";
          const origSpan = document.createElement("span");
          origSpan.className = "lyrics-plain-orig";
          origSpan.textContent = o;
          wrap.appendChild(origSpan);
          const tr = (translatedLines[idx] || "").trim();
          if (tr && tr.toLowerCase() !== o.toLowerCase()) {
            const trSpan = document.createElement("span");
            trSpan.className = "lyric-translation";
            trSpan.textContent = tr;
            wrap.appendChild(trSpan);
          }
          plainEl.appendChild(wrap);
        });
      }
    },
    renderQueue,
    isKaraokeActive: () => Boolean(isOpen && isDesktop() && lyricsMode === "karaoke"),
    focusLyrics: () => {
      if (!isOpen) {
        setOpen(true, { userInitiated: true });
        setLyricsExpanded(true);
      } else {
        setLyricsExpanded(!lyricsExpanded);
      }
    },
    focusQueue: () => {
      setOpen(true, { userInitiated: true });
      if (lyricsExpanded) setLyricsExpanded(false);
      requestAnimationFrame(() => {
        ui.queueSection?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    },
    openLyricsEdit: () => {
      setOpen(true, { userInitiated: true });
      setLyricsExpanded(true);
      if (ui.lyricsEditForm) {
        ui.lyricsEditForm.hidden = false;
        ui.lyricsEditTitle?.focus();
      }
    },
  };
}
