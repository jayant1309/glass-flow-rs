/**
 * Glass Flow — WKWebView-Native Zero-Jitter Hero Transition
 *
 * Key WKWebView optimizations vs. naive FLIP:
 *  - ZERO `left`/`width`/`border-radius` animation on `.player-dock` (dock fades smoothly while geometry snaps off-frame).
 *  - ZERO `transform` on `#app-shell` (only pure alpha fade — avoids re-blurring 3 `backdrop-filter` panels every frame!).
 *  - ZERO `box-shadow` repaint or `decoding="sync"` on the moving hero cover.
 *  - Double-rAF pre-warm uploads the hero texture to the GPU before frame 1 moves.
 *  - Uses exact math for the Fullscreen cover target rect & cached rail rect on exit.
 *  - Strictly ignores the rotating dock vinyl (`#dock-vinyl` / `#dock-art`).
 */

let activeCleanup = null;
let cachedRailRect = null;
let dockRevealTimer = null;

export function cancelHeroTransition() {
  if (dockRevealTimer) {
    clearTimeout(dockRevealTimer);
    dockRevealTimer = null;
  }
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export function canRunHeroTransition() {
  return (
    !document.body.classList.contains("is-mobile") &&
    !document.body.classList.contains("is-tv") &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

export function captureRailCoverSource({ allowCached = false } = {}) {
  const npCover = document.getElementById("np-cover");
  if (
    !npCover ||
    npCover.hidden ||
    !npCover.complete ||
    npCover.naturalWidth <= 0 ||
    !document.body.classList.contains("np-rail-open") ||
    document.body.classList.contains("peek-open")
  ) {
    return null;
  }
  const r = npCover.getBoundingClientRect();
  if (r.width >= 60 && r.height >= 60 && r.bottom >= 48 && r.top <= window.innerHeight - 48) {
    cachedRailRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    return {
      el: npCover,
      src: npCover.currentSrc || npCover.src || "",
      rect: { ...cachedRailRect },
    };
  }
  if (allowCached && cachedRailRect) {
    return {
      el: npCover,
      src: npCover.currentSrc || npCover.src || "",
      rect: { ...cachedRailRect },
    };
  }
  return null;
}

/**
 * Briefly hide dock during view geometry swap so WKWebView never animates `left`/`width`
 * on a blurred dock layer, then glide it gently upward once the new view settles.
 */
export function runDockFadeSwap(delayMs = 210) {
  const dock = document.getElementById("player-dock");
  if (!dock || !canRunHeroTransition()) return;
  if (dockRevealTimer) clearTimeout(dockRevealTimer);
  dock.classList.add("is-dock-swapping");
  dockRevealTimer = setTimeout(() => {
    dockRevealTimer = null;
    dock.classList.remove("is-dock-swapping");
  }, delayMs);
}

/**
 * Pure GPU `transform` + `opacity` hero glide with double-rAF GPU pre-upload.
 */
export function runHeroMorph({ fromRect, toRect, src, toPlayer, hideDestEl, onDone }) {
  cancelHeroTransition();
  if (!fromRect || !toRect || !src || !canRunHeroTransition()) {
    onDone?.();
    return;
  }

  const baseW = Math.max(fromRect.width, toRect.width);
  const baseH = Math.max(fromRect.height, toRect.height);
  if (baseW < 24 || baseH < 24) {
    onDone?.();
    return;
  }

  const fromSx = fromRect.width / baseW;
  const fromSy = fromRect.height / baseH;
  const toSx = toRect.width / baseW;
  const toSy = toRect.height / baseH;

  // Flat GPU-only layer (zero live box-shadow or border-radius animation!)
  const morph = document.createElement("div");
  morph.className = "np-hero-morph";
  morph.style.width = `${baseW}px`;
  morph.style.height = `${baseH}px`;
  morph.style.transform = `translate3d(${fromRect.left.toFixed(2)}px, ${fromRect.top.toFixed(2)}px, 0) scale(${fromSx.toFixed(4)}, ${fromSy.toFixed(4)})`;

  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  img.draggable = false;
  morph.appendChild(img);
  document.body.appendChild(morph);

  if (hideDestEl) {
    hideDestEl.style.transition = "none";
    hideDestEl.style.opacity = "0";
  }

  document.body.classList.add("is-stage-switching", "is-hero-morphing");
  runDockFadeSwap(toPlayer ? 250 : 220);

  const duration = toPlayer ? 540 : 480;
  let anim = null;
  let revealTimer = null;
  let safetyTimer = null;
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (revealTimer) clearTimeout(revealTimer);
    if (safetyTimer) clearTimeout(safetyTimer);
    if (anim) {
      try {
        anim.cancel();
      } catch {
        // Ignore
      }
    }
    morph.remove();
    if (hideDestEl) {
      hideDestEl.style.opacity = "";
      hideDestEl.style.transition = "";
    }
    document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    if (activeCleanup === cleanup) activeCleanup = null;
    onDone?.();
  };

  activeCleanup = cleanup;

  // Double-rAF guarantees WKWebView uploads the layer to the GPU before moving frame 1
  requestAnimationFrame(() => {
    if (finished) return;
    requestAnimationFrame(() => {
      if (finished) return;
      anim = morph.animate(
        [
          {
            transform: `translate3d(${fromRect.left.toFixed(2)}px, ${fromRect.top.toFixed(2)}px, 0) scale(${fromSx.toFixed(4)}, ${fromSy.toFixed(4)})`,
            opacity: 1,
          },
          {
            transform: `translate3d(${toRect.left.toFixed(2)}px, ${toRect.top.toFixed(2)}px, 0) scale(${toSx.toFixed(4)}, ${toSy.toFixed(4)})`,
            opacity: 1,
            offset: 0.84,
          },
          {
            transform: `translate3d(${toRect.left.toFixed(2)}px, ${toRect.top.toFixed(2)}px, 0) scale(${toSx.toFixed(4)}, ${toSy.toFixed(4)})`,
            opacity: 0,
          },
        ],
        {
          duration,
          easing: "cubic-bezier(0.19, 1, 0.22, 1)",
          fill: "forwards",
        }
      );

      revealTimer = setTimeout(() => {
        if (hideDestEl) {
          hideDestEl.style.transition = "opacity 140ms ease-out";
          hideDestEl.style.opacity = "1";
        }
      }, Math.round(duration * 0.72));

      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    });
  });

  safetyTimer = setTimeout(cleanup, duration + 260);
}
