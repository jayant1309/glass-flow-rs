/**
 * Glass Flow — Frosted Veil + Pure-GPU Hero Glide Transition
 *
 * Eliminates WKWebView view-switch jitter and dock geometry snaps:
 *  1. Single fixed artwork-tinted frosted veil (`#view-transition-veil`, z-index 150) smoothly pulls
 *     opacity 0 → 1 (Phase 1), holds 1 paint frame at peak frost while `#app-shell`, `.stage`, and
 *     `#player-dock` swap geometry instantly behind it (zero group-opacity flattening over nested
 *     live blurs, zero visible `860px/78px/24px` ↔ `760px/76px/9999px` dock snap), then clears
 *     1 → 0 (Phase 2).
 *  2. Strictly ONE `.np-hero-morph` cover (z-index 200) glides continuously above the frosted veil
 *     on a single uninterrupted GPU `transform` curve (zero mid-flight velocity drop or pause).
 *  3. Source and destination cover slots hide via `.is-hero-hidden`; destination paints for 1 rAF
 *     underneath before a 75ms linear release dissolve (zero alpha dip or empty-box flash).
 *  4. Rapid mid-flight reversals capture live morph coordinates + veil opacity so toggles never
 *     blink, and if the DOM already matches the target view before swap fired, skip the swap.
 *  5. Two distinct modes: horizontal square glide from `#np-cover-wrap` when the Now Playing rail
 *     is open, or circular bloom from the `#dock-vinyl` slot (`border-radius` circle ↔ rounded
 *     square) when the rail is closed. Never hides or stops the spinning `#dock-vinyl` / `#dock-art`.
 */

let activeCleanup = null;
let activeMorphEl = null;
let activeMorphSrc = "";
let cachedRailRect = null;
let cachedHomeVinylRect = null;

export function canRunHeroTransition() {
  return (
    !document.body.classList.contains("is-mobile") &&
    !document.body.classList.contains("is-tv") &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

export function getActiveMorphSnapshot() {
  if (!activeMorphEl || !activeMorphEl.isConnected) return null;
  const r = activeMorphEl.getBoundingClientRect();
  if (r.width < 24 || r.height < 24) return null;
  return {
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    src: activeMorphSrc,
  };
}

export function cancelHeroTransition({ keepStageClasses = false, keepVeil = false } = {}) {
  if (activeCleanup) {
    activeCleanup({ immediate: true, keepStageClasses, keepVeil });
    activeCleanup = null;
  } else if (!keepStageClasses) {
    document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    if (!keepVeil) {
      document.body.classList.remove("is-veil-active");
      const veil = document.getElementById("view-transition-veil");
      if (veil) {
        veil.style.opacity = "";
        delete veil.dataset.veilTone;
      }
    }
  }
}

export function captureRailCoverSource({ allowCached = false } = {}) {
  const npCover = document.getElementById("np-cover");
  const npCoverWrap = document.getElementById("np-cover-wrap");
  const rail = document.getElementById("now-playing-rail");
  if (
    !npCover ||
    !npCoverWrap ||
    npCover.hidden ||
    !npCover.complete ||
    npCover.naturalWidth <= 0 ||
    !document.body.classList.contains("np-rail-open") ||
    document.body.classList.contains("peek-open") ||
    rail?.classList.contains("is-cover-collapsed")
  ) {
    return null;
  }
  const src = npCover.currentSrc || npCover.src || "";
  const r = npCoverWrap.getBoundingClientRect();
  if (r.width >= 60 && r.height >= 60 && r.bottom >= 48 && r.top <= window.innerHeight - 48) {
    cachedRailRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    return {
      wrapEl: npCoverWrap,
      imgEl: npCover,
      src,
      rect: { ...cachedRailRect },
    };
  }
  if (allowCached && cachedRailRect) {
    return {
      wrapEl: npCoverWrap,
      imgEl: npCover,
      src,
      rect: { ...cachedRailRect },
    };
  }
  return null;
}

export function captureVinylSource({ allowCached = false, fallbackSrc = "" } = {}) {
  const dockVinyl = document.getElementById("dock-vinyl");
  const dockArt = document.getElementById("dock-art");
  if (!dockVinyl) return null;
  const imgSrc =
    dockArt && !dockArt.hidden && dockArt.complete && dockArt.naturalWidth > 0
      ? dockArt.currentSrc || dockArt.src || ""
      : "";
  const src = imgSrc || fallbackSrc || "";
  if (!src) return null;

  const r = dockVinyl.getBoundingClientRect();
  const hasLiveRect = r.width >= 20 && r.height >= 20 && r.bottom >= 24 && r.top <= window.innerHeight;
  if (document.body.classList.contains("view-home") && hasLiveRect) {
    cachedHomeVinylRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    return {
      rect: { ...cachedHomeVinylRect },
      src,
      mode: "vinyl",
    };
  }
  if (allowCached && cachedHomeVinylRect) {
    return {
      rect: { ...cachedHomeVinylRect },
      src,
      mode: "vinyl",
    };
  }
  if (hasLiveRect) {
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      src,
      mode: "vinyl",
    };
  }
  return null;
}

function makeCenterTransform(cx, cy, sx, sy, baseW, baseH) {
  const tx = cx - (baseW * sx) / 2;
  const ty = cy - (baseH * sy) / 2;
  return `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
}

function readVeilOpacity(veil) {
  if (!veil) return 0;
  const parsed = parseFloat(getComputedStyle(veil).opacity);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0;
}

function resolveVisualRadius(el, fallback) {
  if (!el) return fallback;
  const parsed = parseFloat(getComputedStyle(el).borderTopLeftRadius);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Runs the frosted veil swap with an optional pure-GPU hero cover glide above the veil.
 * If no cover rect/src is provided, performs the exact same frosted veil focus-pull swap.
 */
export function runVeilViewTransition({
  toPlayer,
  fromRect = null,
  toRect = null,
  src = "",
  sourceEl = null,
  destEl = null,
  getDestEl = null,
  startCircle = false,
  endCircle = false,
  onSwap = null,
  onRevealStart = null,
  onRevealDest = null,
  onDone = null,
}) {
  const veil = document.getElementById("view-transition-veil");
  const startVeilOpacity = readVeilOpacity(veil);

  // Cancel any in-flight transition while preserving current veil state for smooth reversal.
  cancelHeroTransition({ keepStageClasses: true, keepVeil: true });

  if (!canRunHeroTransition() || !veil) {
    onSwap?.();
    onRevealStart?.();
    onRevealDest?.();
    document.body.classList.remove("is-stage-switching", "is-hero-morphing", "is-veil-active");
    onDone?.();
    return;
  }

  const targetClass = toPlayer ? "view-player" : "view-home";
  const domAlreadyTarget = document.body.classList.contains(targetClass);
  const rootTheme = document.documentElement.dataset.theme;
  const veilTone = !toPlayer && rootTheme === "paper" ? "paper" : "dark";
  veil.dataset.veilTone = veilTone;
  veil.style.opacity = startVeilOpacity.toFixed(3);

  const hasCover =
    Boolean(fromRect && toRect && src) &&
    fromRect.width >= 24 &&
    fromRect.height >= 24 &&
    toRect.width >= 24 &&
    toRect.height >= 24;

  document.body.classList.add("is-stage-switching", "is-veil-active");

  let morph = null;
  let morphAnim = null;
  let releaseAnim = null;
  let veilAnim = null;
  let safetyTimer = null;
  let hiddenSourceEl = null;
  let hiddenDestEl = null;
  let finished = false;
  let swapped = domAlreadyTarget;
  let veilCleared = false;
  let flightDone = !hasCover;
  let destRevealed = false;
  let releasing = false;

  const currentDestEl = () => destEl || getDestEl?.() || null;

  const hideSource = () => {
    if (hasCover && sourceEl) {
      hiddenSourceEl = sourceEl;
      hiddenSourceEl.classList.add("is-hero-hidden");
    }
  };

  const hideDest = () => {
    if (!hasCover) return;
    const el = currentDestEl();
    if (el && el !== hiddenDestEl) {
      if (hiddenDestEl) hiddenDestEl.classList.remove("is-hero-hidden");
      hiddenDestEl = el;
      hiddenDestEl.classList.add("is-hero-hidden");
    }
  };

  const revealDestination = () => {
    if (destRevealed) return;
    destRevealed = true;
    if (hiddenDestEl) {
      hiddenDestEl.classList.remove("is-hero-hidden");
      hiddenDestEl = null;
    }
    const el = currentDestEl();
    if (el) el.classList.remove("is-hero-hidden");
    onRevealDest?.();
  };

  const stopAnimations = () => {
    for (const a of [morphAnim, releaseAnim, veilAnim]) {
      if (!a) continue;
      try {
        a.cancel();
      } catch {
        // Ignore cancelled/finished WAAPI errors
      }
    }
    morphAnim = null;
    releaseAnim = null;
    veilAnim = null;
  };

  const finalize = ({ keepStageClasses = false, keepVeil = false } = {}) => {
    if (finished) return;
    finished = true;
    if (safetyTimer) clearTimeout(safetyTimer);
    if (!keepVeil) stopAnimations();
    else {
      // Preserve live veil opacity inline so the interrupting transition continues seamlessly.
      const liveOp = readVeilOpacity(veil);
      stopAnimations();
      veil.style.opacity = liveOp.toFixed(3);
    }

    revealDestination();
    if (hiddenSourceEl) {
      hiddenSourceEl.classList.remove("is-hero-hidden");
      hiddenSourceEl = null;
    }
    if (morph) {
      morph.remove();
      if (activeMorphEl === morph) {
        activeMorphEl = null;
        activeMorphSrc = "";
      }
      morph = null;
    }
    if (!keepVeil) {
      veil.style.opacity = "";
      delete veil.dataset.veilTone;
      document.body.classList.remove("is-veil-active");
    }
    if (!keepStageClasses) {
      document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    }
    if (activeCleanup === cleanupHandler) activeCleanup = null;
    if (!keepStageClasses && !keepVeil) onDone?.();
  };

  const maybeComplete = () => {
    if (finished || releasing || !veilCleared || !flightDone) return;
    if (!morph) {
      finalize({ keepStageClasses: false, keepVeil: false });
      return;
    }
    releasing = true;
    // Paint destination cover at 100% opacity directly underneath morph for 1 rAF,
    // then linearly dissolve morph over 75ms (zero alpha dip or ghost).
    revealDestination();
    requestAnimationFrame(() => {
      if (finished) return;
      releaseAnim = morph.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 75,
        easing: "linear",
        fill: "forwards",
      });
      releaseAnim.onfinish = () => finalize({ keepStageClasses: false, keepVeil: false });
      releaseAnim.oncancel = () => {
        if (!finished) finalize({ keepStageClasses: false, keepVeil: false });
      };
    });
  };

  const cleanupHandler = ({ immediate = false, keepStageClasses = false, keepVeil = false } = {}) => {
    if (immediate) {
      finalize({ keepStageClasses, keepVeil });
    }
  };
  activeCleanup = cleanupHandler;

  const fadeInDuration = domAlreadyTarget
    ? 0
    : Math.max(85, Math.round((toPlayer ? 170 : 155) * (1 - startVeilOpacity)));
  const fadeOutDuration = domAlreadyTarget
    ? Math.max(160, Math.round(280 * Math.max(0.35, startVeilOpacity)))
    : toPlayer
      ? 310
      : 280;
  const flightDuration = domAlreadyTarget
    ? Math.max(260, fadeOutDuration + 40)
    : toPlayer
      ? 520
      : 470;

  if (hasCover) {
    const baseW = Math.max(fromRect.width, toRect.width);
    const baseH = Math.max(fromRect.height, toRect.height);
    const fromSx = fromRect.width / baseW;
    const fromSy = fromRect.height / baseH;
    const toSx = toRect.width / baseW;
    const toSy = toRect.height / baseH;

    const fromCx = fromRect.left + fromRect.width / 2;
    const fromCy = fromRect.top + fromRect.height / 2;
    const toCx = toRect.left + toRect.width / 2;
    const toCy = toRect.top + toRect.height / 2;

    const fallbackRadius = toPlayer ? 26 : 16;
    const targetVisualRadius = resolveVisualRadius(currentDestEl(), fallbackRadius);
    const squareRadiusPx = Math.max(14, Math.min(34, targetVisualRadius / Math.max(0.45, toSx)));
    const circleRadiusPx = baseW / 2;
    const fromRadiusPx = startCircle
      ? circleRadiusPx
      : toPlayer
        ? Math.max(14, Math.min(34, 14 / Math.max(0.45, fromSx)))
        : endCircle
          ? 26
          : squareRadiusPx;
    const toRadiusPx = endCircle ? circleRadiusPx : squareRadiusPx;
    const animateRadius = startCircle !== endCircle && Math.abs(fromRadiusPx - toRadiusPx) > 1;
    const restingRadiusPx = animateRadius ? toRadiusPx : squareRadiusPx;

    const fromTransform = makeCenterTransform(fromCx, fromCy, fromSx, fromSy, baseW, baseH);
    const toTransform = makeCenterTransform(toCx, toCy, toSx, toSy, baseW, baseH);

    morph = document.createElement("div");
    morph.className = "np-hero-morph";
    morph.style.width = `${baseW.toFixed(2)}px`;
    morph.style.height = `${baseH.toFixed(2)}px`;
    morph.style.borderRadius = `${(animateRadius ? fromRadiusPx : restingRadiusPx).toFixed(1)}px`;
    morph.style.transform = fromTransform;

    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.draggable = false;
    morph.appendChild(img);
    document.body.appendChild(morph);

    activeMorphEl = morph;
    activeMorphSrc = src;

    document.body.classList.add("is-hero-morphing");
    hideSource();
    hideDest();

    requestAnimationFrame(() => {
      if (finished || !morph) return;
      // Single continuous curve (no midpoint keyframe) so velocity never drops to zero mid-flight.
      const startFrame = {
        transform: fromTransform,
        easing: "cubic-bezier(0.28, 0.68, 0.2, 1)",
      };
      const endFrame = { transform: toTransform };
      if (animateRadius) {
        startFrame.borderRadius = `${fromRadiusPx.toFixed(1)}px`;
        endFrame.borderRadius = `${toRadiusPx.toFixed(1)}px`;
      }
      morphAnim = morph.animate([startFrame, endFrame], {
        duration: flightDuration,
        fill: "forwards",
      });
      morphAnim.onfinish = () => {
        flightDone = true;
        maybeComplete();
      };
      morphAnim.oncancel = () => {
        flightDone = true;
      };
    });
  }

  const runPhase2 = (fromOpacity) => {
    if (finished) return;
    onRevealStart?.();
    if (fromOpacity <= 0.01) {
      veil.style.opacity = "0";
      veilCleared = true;
      maybeComplete();
      return;
    }
    veil.style.opacity = fromOpacity.toFixed(3);
    veilAnim = veil.animate(
      [{ opacity: fromOpacity }, { opacity: 0 }],
      {
        duration: fadeOutDuration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      }
    );
    veilAnim.onfinish = () => {
      veil.style.opacity = "0";
      veilCleared = true;
      maybeComplete();
    };
    veilAnim.oncancel = () => {
      veilCleared = true;
    };
  };

  if (domAlreadyTarget) {
    // Interrupted before the DOM swapped: reverse straight back without touching view classes.
    runPhase2(startVeilOpacity);
  } else {
    // Phase 1: raise single frosted veil, swap DOM behind peak blur after 1 paint frame, then clear.
    veilAnim = veil.animate(
      [{ opacity: startVeilOpacity }, { opacity: 1 }],
      {
        duration: fadeInDuration,
        easing: "cubic-bezier(0.32, 0, 0.24, 1)",
        fill: "forwards",
      }
    );
    veilAnim.onfinish = () => {
      if (finished) return;
      veil.style.opacity = "1";
      requestAnimationFrame(() => {
        if (finished) return;
        if (!swapped) {
          swapped = true;
          onSwap?.();
          hideDest();
        }
        // Hold peak frost for 1 paint frame so the new view & dock geometry commit cleanly.
        requestAnimationFrame(() => {
          if (finished) return;
          runPhase2(1);
        });
      });
    };
    veilAnim.oncancel = () => {
      // Cancelled during rapid toggle; interrupting call owns cleanup.
    };
  }

  safetyTimer = setTimeout(
    () => finalize({ keepStageClasses: false, keepVeil: false }),
    Math.max(flightDuration, fadeInDuration + fadeOutDuration) + 320
  );
}
