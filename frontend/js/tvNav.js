/**
 * Platform detection, Fire TV / Android TV 10-foot D-pad spatial navigation,
 * hardware TV remote media keys, and Android phone touch adaptations.
 */

const FOCUSABLE_SELECTOR = [
  ".nav-tab",
  "#search-pill",
  ".spotify-pill",
  ".spotify-import-btn",
  ".taste-chip",
  "#btn-taste-done",
  "#btn-taste-toggle",
  "#btn-refresh-recs",
  ".playlist-card",
  ".home-track-row",
  ".search-result-row",
  ".queue-item",
  ".pd-btn-primary",
  ".pd-btn-secondary",
  ".back-pill",
  ".dock-btn",
  "#btn-devices",
  ".device-row",
  ".device-transfer-btn",
  ".devices-mini-btn",
  "#btn-remote-transfer-here",
  "#btn-remote-disconnect",
  "#btn-like",
  ".island-more-btn",
  ".popover-item",
  ".quality-seg",
  "#carousel-viewport",
  ".lyrics-edit-btn",
  ".lyrics-resync",
  ".queue-action-btn",
  ".icon-mini-btn",
  ".modal-submit-btn",
  ".crate-card",
  ".album-view-seg button",
  ".mono-seg",
  ".stage-icon-pill",
  ".np-rail-toggle-btn",
  ".am-back-btn",
  ".am-btn-primary",
  ".am-btn-glass",
  ".artist-circle-card",
  ".mono-album-card",
].join(", ");

const PLATFORM_STORAGE_KEY = "glass_platform_hint";
const DESKTOP_STORAGE_KEY = "glass_desktop_hint";

export function detectPlatform() {
  const url = new URL(window.location.href);
  let desktopParam = url.searchParams.get("desktop");
  let platformParam = url.searchParams.get("platform");
  let mutatedUrl = false;

  if (desktopParam) {
    try {
      sessionStorage.setItem(DESKTOP_STORAGE_KEY, desktopParam);
      if (desktopParam === "macos") sessionStorage.setItem("glass_desktop_macos", "1");
    } catch {
      // Ignore storage errors
    }
    url.searchParams.delete("desktop");
    mutatedUrl = true;
  } else {
    try {
      desktopParam =
        sessionStorage.getItem(DESKTOP_STORAGE_KEY) ||
        (sessionStorage.getItem("glass_desktop_macos") === "1" ? "macos" : null);
    } catch {
      desktopParam = null;
    }
  }

  if (platformParam) {
    try {
      sessionStorage.setItem(PLATFORM_STORAGE_KEY, platformParam);
    } catch {
      // Ignore storage errors
    }
    url.searchParams.delete("platform");
    mutatedUrl = true;
  } else {
    try {
      platformParam = sessionStorage.getItem(PLATFORM_STORAGE_KEY);
    } catch {
      platformParam = null;
    }
  }

  if (mutatedUrl) {
    window.history.replaceState({}, "", url.pathname + url.search);
  }

  const ua = navigator.userAgent || "";
  const navPlatform = navigator.platform || "";
  const inTauri = Boolean(window.__TAURI_INTERNALS__);

  const isAndroid =
    platformParam === "android" ||
    platformParam === "tv" ||
    /Android/i.test(ua);

  const isFireTvUa = /\bAFT[A-Z0-9]+\b|FireTV|Silk.*Android/i.test(ua);
  const isAndroidTvUa = /Android TV|GoogleTV|BRAVIA|SHIELD|SmartTV|CrKey|Leanback|\bTV\b/i.test(ua);
  const noFinePointer =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  const noPointerAtAll =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(any-pointer: none)").matches;

  const isTv =
    platformParam === "tv" ||
    isFireTvUa ||
    isAndroidTvUa ||
    (isAndroid && noPointerAtAll) ||
    (isAndroid && noFinePointer && window.innerWidth >= 900 && window.innerHeight >= 500 && !("ontouchstart" in window));

  const isMobile =
    !isTv &&
    (isAndroid || /iPhone|iPod/i.test(ua) || (platformParam === "mobile"));

  const isWindowsDesktop =
    desktopParam === "windows" ||
    (inTauri && !isAndroid && /Win/i.test(navPlatform || ua));

  const isMacDesktop =
    desktopParam === "macos" ||
    (inTauri && !isAndroid && !isWindowsDesktop && /Mac/i.test(navPlatform || ua));

  document.body.classList.toggle("is-macos-desktop", isMacDesktop);
  document.body.classList.toggle("is-windows-desktop", isWindowsDesktop);
  document.body.classList.toggle("is-tv", isTv);
  document.body.classList.toggle("is-mobile", isMobile);

  if (isWindowsDesktop) {
    document.querySelectorAll(".sidebar-kbd, #search-kbd, .shortcut-row kbd").forEach((el) => {
      if (el.textContent?.includes("⌘")) {
        el.textContent = el.textContent.replace(/⌘/g, "Ctrl+");
      }
    });
    document.querySelectorAll("[title*='⌘']").forEach((el) => {
      el.setAttribute("title", el.getAttribute("title").replace(/⌘/g, "Ctrl+"));
    });
  }

  return { isMacDesktop, isWindowsDesktop, isAndroid, isTv, isMobile };
}

function isElementVisible(el) {
  if (!el || el.disabled) return false;
  if (el.closest("[hidden]")) return false;
  if (el.closest('[aria-hidden="true"]')) return false;

  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return false;

  // Exclude hidden view layers
  const inPlayerView = document.body.classList.contains("view-player");
  if (inPlayerView && el.closest("#home-view")) return false;
  if (!inPlayerView && el.closest("#stage")) return false;

  return true;
}

function getScopedCandidates() {
  const spotifyModal = document.getElementById("spotify-modal");
  if (spotifyModal && !spotifyModal.hidden) {
    return Array.from(spotifyModal.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  const morePopover = document.getElementById("more-popover");
  if (morePopover && !morePopover.hidden) {
    return Array.from(morePopover.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  const devicesPopover = document.getElementById("devices-popover");
  if (devicesPopover && !devicesPopover.hidden) {
    return Array.from(devicesPopover.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  const searchResults = document.getElementById("search-results");
  if (searchResults && !searchResults.hidden) {
    const searchWrap = document.getElementById("search-wrapper");
    return Array.from(searchWrap.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  const queueDrawer = document.getElementById("queue-drawer");
  if (queueDrawer && queueDrawer.classList.contains("is-open")) {
    return Array.from(queueDrawer.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  const inPlayerView = document.body.classList.contains("view-player");
  const playlistDetail = document.getElementById("playlist-detail");
  const roots = [
    document.querySelector(".top-bar"),
    document.getElementById("player-dock"),
  ];

  if (inPlayerView) {
    roots.push(document.getElementById("stage"));
  } else if (playlistDetail && !playlistDetail.hidden) {
    roots.push(playlistDetail);
  } else {
    roots.push(document.getElementById("home-scroll"));
  }

  const seen = new Set();
  const list = [];
  for (const root of roots) {
    if (!root) continue;
    for (const el of root.querySelectorAll(FOCUSABLE_SELECTOR)) {
      if (seen.has(el)) continue;
      if (isElementVisible(el)) {
        seen.add(el);
        list.push(el);
      }
    }
  }
  return list;
}

function findNextSpatialTarget(current, direction, candidates) {
  const cr = current.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;
    const dx = ex - cx;
    const dy = ey - cy;

    let primary = 0;
    let ortho = 0;
    let hasPerpOverlap = false;

    if (direction === "ArrowRight") {
      if (dx <= 6) continue;
      primary = dx;
      ortho = Math.abs(dy);
      hasPerpOverlap = Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top) > 0;
    } else if (direction === "ArrowLeft") {
      if (dx >= -6) continue;
      primary = -dx;
      ortho = Math.abs(dy);
      hasPerpOverlap = Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top) > 0;
    } else if (direction === "ArrowDown") {
      if (dy <= 6) continue;
      primary = dy;
      ortho = Math.abs(dx);
      hasPerpOverlap = Math.min(cr.right, r.right) - Math.max(cr.left, r.left) > 0;
    } else if (direction === "ArrowUp") {
      if (dy >= -6) continue;
      primary = -dy;
      ortho = Math.abs(dx);
      hasPerpOverlap = Math.min(cr.right, r.right) - Math.max(cr.left, r.left) > 0;
    }

    const orthoWeight = hasPerpOverlap ? 1.15 : 2.7;
    const score = primary + ortho * orthoWeight;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

export function initTvAndMobileNav(platform, callbacks) {
  let lastTvFocused = null;

  const setTvFocus = (el) => {
    if (!el) return;
    if (lastTvFocused && lastTvFocused !== el) {
      lastTvFocused.classList.remove("tv-focused");
    }
    lastTvFocused = el;
    el.classList.add("tv-focused");
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    try {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    } catch {
      // Ignore on older WebViews
    }
  };

  document.addEventListener("focusin", (e) => {
    if (!document.body.classList.contains("is-tv")) return;
    if (lastTvFocused && lastTvFocused !== e.target) {
      lastTvFocused.classList.remove("tv-focused");
    }
    if (e.target && e.target !== document.body) {
      lastTvFocused = e.target;
      e.target.classList.add("tv-focused");
    }
  });

  // Capture phase so TV D-pad & hardware remote keys take priority cleanly
  document.addEventListener(
    "keydown",
    (e) => {
      // Hardware TV remote & media keys work on all platforms
      if (e.key === "MediaPlayPause" || e.key === "MediaPlay" || e.key === "MediaPause") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onTogglePlay?.();
        return;
      }
      if (e.key === "MediaTrackNext") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onNext?.();
        return;
      }
      if (e.key === "MediaTrackPrevious") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onPrev?.();
        return;
      }
      if (e.key === "MediaFastForward") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onSeekDelta?.(10);
        return;
      }
      if (e.key === "MediaRewind") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onSeekDelta?.(-10);
        return;
      }
      if (e.key === "GoBack" || e.key === "BrowserBack") {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onBack?.();
        return;
      }

      const isArrow =
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight";

      // Auto-enable TV mode on Android devices if a D-pad remote is used
      if (isArrow && platform.isAndroid && !document.body.classList.contains("is-tv")) {
        document.body.classList.add("is-tv");
        document.body.classList.remove("is-mobile");
      }

      if (!document.body.classList.contains("is-tv")) return;

      const active = document.activeElement;
      const inInput = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA");

      if (inInput) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          const anchor = active.closest("#search-pill") || active;
          active.blur();
          const candidates = getScopedCandidates();
          const next = findNextSpatialTarget(anchor, e.key, candidates);
          if (next) setTvFocus(next);
        }
        return;
      }

      // Cover-Flow D-pad mode when carousel has focus in Now Playing
      const carouselEl = document.getElementById("carousel-viewport");
      if (callbacks.isPlayerView?.() && active === carouselEl) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          e.stopImmediatePropagation();
          callbacks.onPrev?.();
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          e.stopImmediatePropagation();
          callbacks.onNext?.();
          return;
        }
        if (e.key === "Enter" || e.key === "Select" || e.keyCode === 23) {
          e.preventDefault();
          e.stopImmediatePropagation();
          callbacks.onTogglePlay?.();
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopImmediatePropagation();
          const playBtn = document.getElementById("btn-play");
          if (playBtn) setTvFocus(playBtn);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          const tabPlayer = document.getElementById("tab-player");
          if (tabPlayer) setTvFocus(tabPlayer);
          return;
        }
      }

      if (isArrow) {
        e.preventDefault();
        e.stopImmediatePropagation();

        const candidates = getScopedCandidates();
        if (!candidates.length) return;

        if (!active || active === document.body || !candidates.includes(active)) {
          const preferred =
            (callbacks.isPlayerView?.() && isElementVisible(carouselEl) ? carouselEl : null) ||
            candidates[0];
          setTvFocus(preferred);
          return;
        }

        const next = findNextSpatialTarget(active, e.key, candidates);
        if (next) {
          setTvFocus(next);
        }
        return;
      }

      // Fire TV Select / D-pad center button (Enter or keyCode 23)
      if (e.key === "Enter" || e.key === "Select" || e.keyCode === 23) {
        if (!active || active === document.body) return;
        if (active.id === "search-pill") {
          e.preventDefault();
          e.stopImmediatePropagation();
          active.click();
          return;
        }
        if (active.tagName !== "BUTTON" && active.tagName !== "A") {
          e.preventDefault();
          e.stopImmediatePropagation();
          active.click();
        }
      }
    },
    true
  );

  // Set sensible initial focus on TV once home feed finishes painting
  if (platform.isTv) {
    setTimeout(() => {
      const firstCard =
        document.querySelector("#home-playlists-shelf .playlist-card") ||
        document.getElementById("tab-home");
      if (firstCard && document.activeElement === document.body) {
        setTvFocus(firstCard);
      }
    }, 350);
  }
}
