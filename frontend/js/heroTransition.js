/**
 * Glass Flow — 120Hz GPU Hero Transition (Now Playing Rail Cover <-> Fullscreen Cover)
 *
 * Design principles (zero jitter in macOS WKWebView):
 *  - Animates ONLY `transform` and `opacity` (never `border-radius` or `box-shadow` per frame).
 *  - Measures destination cover mathematically (immune to mid-transition `.stage` scale).
 *  - Strictly ignores the rotating dock vinyl (`#dock-vinyl` / `#dock-art`).
 *  - Uses a two-stage overlap handoff so the real destination cover never pops or flashes.
 */

let activeCleanup = null;
let cachedRailRect = null;

export function cancelHeroTransition() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export function getCachedRailCoverRect() {
  return cachedRailRect;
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

export function canRunHeroTransition() {
  return (
    !document.body.classList.contains("is-mobile") &&
    !document.body.classList.contains("is-tv") &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Compute pure compositor translation/scale mapping `from` onto `to`.
 * Element is laid out at `destSize` (the larger rect when entering or smaller when leaving)
 * so the bitmap stays razor-sharp throughout the entire glide without upscaling blur!
 */
export function runHeroMorph({ fromRect, toRect, src, toPlayer, hideDestEl, onDone }) {
  cancelHeroTransition();
  if (!fromRect || !toRect || !src || !canRunHeroTransition()) {
    onDone?.();
    return;
  }

  // Lay out morph layer at the LARGER square size so image sampling stays razor crisp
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

  const morph = document.createElement("div");
  morph.className = `np-hero-morph${toPlayer ? " is-to-player" : " is-to-home"}`;
  morph.style.left = "0px";
  morph.style.top = "0px";
  morph.style.width = `${baseW}px`;
  morph.style.height = `${baseH}px`;
  morph.style.transform = `translate3d(${fromRect.left}px, ${fromRect.top}px, 0) scale(${fromSx}, ${fromSy})`;

  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  img.decoding = "sync";
  morph.appendChild(img);
  document.body.appendChild(morph);

  if (hideDestEl) {
    hideDestEl.style.transition = "none";
    hideDestEl.style.opacity = "0";
  }

  document.body.classList.add("is-hero-morphing");

  const duration = toPlayer ? 660 : 580;
  const anim = morph.animate(
    [
      {
        transform: `translate3d(${fromRect.left.toFixed(2)}px, ${fromRect.top.toFixed(2)}px, 0) scale(${fromSx.toFixed(4)}, ${fromSy.toFixed(4)})`,
        opacity: 1,
      },
      {
        transform: `translate3d(${toRect.left.toFixed(2)}px, ${toRect.top.toFixed(2)}px, 0) scale(${toSx.toFixed(4)}, ${toSy.toFixed(4)})`,
        opacity: 1,
        offset: 0.82,
      },
      {
        transform: `translate3d(${toRect.left.toFixed(2)}px, ${toRect.top.toFixed(2)}px, 0) scale(${toSx.toFixed(4)}, ${toSy.toFixed(4)})`,
        opacity: 0,
      },
    ],
    {
      duration,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    }
  );

  // Smoothly crossfade real destination cover underneath right before morph vanishes
  const revealTimer = setTimeout(() => {
    if (hideDestEl) {
      hideDestEl.style.transition = "opacity 160ms ease-out";
      hideDestEl.style.opacity = "1";
    }
  }, Math.round(duration * 0.68));

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(revealTimer);
    try {
      anim.cancel();
    } catch {
      // Ignore
    }
    morph.remove();
    if (hideDestEl) {
      hideDestEl.style.opacity = "";
      hideDestEl.style.transition = "";
    }
    document.body.classList.remove("is-hero-morphing");
    if (activeCleanup === cleanup) activeCleanup = null;
    onDone?.();
  };

  activeCleanup = cleanup;
  anim.onfinish = cleanup;
  anim.oncancel = cleanup;
  setTimeout(cleanup, duration + 220);
}
