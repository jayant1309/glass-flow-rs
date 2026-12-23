/**
 * Glass Flow — Seamless 120Hz Pure-GPU Hero & Dock Transition
 *
 * Fixes all WKWebView view-switch glitches:
 *  1. Keyframe-level cubic-bezier easing across 100% of flight (never WAAPI effect-level easing + offset,
 *     which compressed travel into ~115ms and faded the cover to black mid-transition).
 *  2. Zero opacity dip: `.np-hero-morph` stays 100% opaque until the destination cover is painted
 *     at 100% opacity directly underneath it for 1 rAF, then softly releases over 70ms.
 *  3. Hides BOTH source and destination slots via `.is-hero-hidden` so there is strictly ONE hero cover
 *     on screen at every instant (no ghost cover in fading rail/stage and no empty gray placeholder box).
 *  4. Mid-flight reversal: `getActiveMorphSnapshot()` captures live mid-air coordinates if interrupted.
 *  5. Continuous pure-GPU `transform` dock glide (`runDockGlide`) — zero `opacity: 0` dock blink,
 *     zero `left`/`width` blur reallocation, and rotating `#dock-vinyl` stays untouched.
 */

let activeCleanup = null;
let activeMorphEl = null;
let activeMorphSrc = "";
let cachedRailRect = null;
let activeDockAnim = null;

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

export function cancelHeroTransition({ keepStageClasses = false } = {}) {
  if (activeCleanup) {
    activeCleanup({ immediate: true, keepStageClasses });
    activeCleanup = null;
  } else if (!keepStageClasses) {
    document.body.classList.remove("is-stage-switching", "is-hero-morphing");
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

export function captureDockRect() {
  const dock = document.getElementById("player-dock");
  if (!dock || !canRunHeroTransition()) return null;
  const r = dock.getBoundingClientRect();
  if (r.width < 40 || r.height < 20) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom };
}

/**
 * Smoothly glides `#player-dock` between its Browse position and centered Fullscreen pill position
 * using ONLY GPU `transform` (zero `left`/`width` animation, zero `opacity: 0` blink).
 */
export function runDockGlide(prevRect, durationMs = 480) {
  const dock = document.getElementById("player-dock");
  if (activeDockAnim) {
    try {
      activeDockAnim.cancel();
    } catch {
      // Ignore
    }
    activeDockAnim = null;
  }
  if (!dock || !prevRect || !canRunHeroTransition()) return;

  const nextRect = dock.getBoundingClientRect();
  if (nextRect.width < 40 || nextRect.height < 20) return;

  const dx = prevRect.left + prevRect.width / 2 - (nextRect.left + nextRect.width / 2);
  const dy = prevRect.bottom - nextRect.bottom;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

  const rawScale =
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale-factor")) || 1;
  const scaleStr = rawScale.toFixed(3);

  const anim = dock.animate(
    [
      {
        transform: `translate3d(calc(-50% + ${dx.toFixed(2)}px), ${dy.toFixed(2)}px, 0) scale(${scaleStr})`,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      {
        transform: `translate3d(-50%, 0px, 0) scale(${scaleStr})`,
      },
    ],
    {
      duration: durationMs,
      fill: "none",
    }
  );
  activeDockAnim = anim;
  const clear = () => {
    if (activeDockAnim === anim) activeDockAnim = null;
  };
  anim.onfinish = clear;
  anim.oncancel = clear;
}

/**
 * Seamless pure-GPU `transform` hero cover flight with zero opacity dip.
 */
export function runHeroMorph({
  fromRect,
  toRect,
  src,
  toPlayer,
  sourceEl = null,
  destEl = null,
  midwayMs = 0,
  onMidway = null,
  onRevealDest = null,
  onDone = null,
}) {
  cancelHeroTransition({ keepStageClasses: true });
  if (!fromRect || !toRect || !src || !canRunHeroTransition()) {
    document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    onRevealDest?.();
    onDone?.();
    return;
  }

  const baseW = Math.max(fromRect.width, toRect.width);
  const baseH = Math.max(fromRect.height, toRect.height);
  if (baseW < 24 || baseH < 24) {
    document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    onRevealDest?.();
    onDone?.();
    return;
  }

  const fromSx = fromRect.width / baseW;
  const fromSy = fromRect.height / baseH;
  const toSx = toRect.width / baseW;
  const toSy = toRect.height / baseH;
  const targetVisualRadius = toPlayer ? 26 : 22;
  const baseRadius = Math.max(18, Math.min(34, targetVisualRadius / Math.max(0.5, toSx)));

  const fromTransform = `translate3d(${fromRect.left.toFixed(2)}px, ${fromRect.top.toFixed(2)}px, 0) scale(${fromSx.toFixed(4)}, ${fromSy.toFixed(4)})`;
  const toTransform = `translate3d(${toRect.left.toFixed(2)}px, ${toRect.top.toFixed(2)}px, 0) scale(${toSx.toFixed(4)}, ${toSy.toFixed(4)})`;

  const morph = document.createElement("div");
  morph.className = "np-hero-morph";
  morph.style.width = `${baseW.toFixed(2)}px`;
  morph.style.height = `${baseH.toFixed(2)}px`;
  morph.style.borderRadius = `${baseRadius.toFixed(1)}px`;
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

  if (sourceEl) sourceEl.classList.add("is-hero-hidden");
  if (destEl) destEl.classList.add("is-hero-hidden");

  document.body.classList.add("is-stage-switching", "is-hero-morphing");

  const duration = toPlayer ? 540 : 480;
  let anim = null;
  let releaseAnim = null;
  let midwayTimer = null;
  let safetyTimer = null;
  let finished = false;
  let destRevealed = false;

  const revealDestination = () => {
    if (destRevealed) return;
    destRevealed = true;
    if (destEl) destEl.classList.remove("is-hero-hidden");
    onRevealDest?.();
  };

  const finalize = ({ keepStageClasses = false } = {}) => {
    if (finished) return;
    finished = true;
    if (midwayTimer) clearTimeout(midwayTimer);
    if (safetyTimer) clearTimeout(safetyTimer);
    if (anim) {
      try {
        anim.cancel();
      } catch {
        // Ignore
      }
    }
    if (releaseAnim) {
      try {
        releaseAnim.cancel();
      } catch {
        // Ignore
      }
    }
    revealDestination();
    if (sourceEl) sourceEl.classList.remove("is-hero-hidden");
    morph.remove();
    if (activeMorphEl === morph) {
      activeMorphEl = null;
      activeMorphSrc = "";
    }
    if (!keepStageClasses) {
      document.body.classList.remove("is-stage-switching", "is-hero-morphing");
    }
    if (activeCleanup === cleanupHandler) activeCleanup = null;
    onDone?.();
  };

  const cleanupHandler = ({ immediate = false, keepStageClasses = false } = {}) => {
    if (immediate) {
      finalize({ keepStageClasses });
      return;
    }
    // Reveal destination cover at 100% opacity directly underneath morph FIRST,
    // wait 1 rAF so WKWebView composites it, then dissolve morph cleanly with zero alpha dip.
    revealDestination();
    requestAnimationFrame(() => {
      if (finished) return;
      releaseAnim = morph.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 75,
        easing: "linear",
        fill: "forwards",
      });
      releaseAnim.onfinish = () => finalize({ keepStageClasses: false });
      releaseAnim.oncancel = () => finalize({ keepStageClasses: false });
    });
  };

  activeCleanup = cleanupHandler;

  if (onMidway && midwayMs > 0) {
    midwayTimer = setTimeout(() => {
      midwayTimer = null;
      if (!finished) onMidway();
    }, midwayMs);
  }

  requestAnimationFrame(() => {
    if (finished) return;
    anim = morph.animate(
      [
        {
          transform: fromTransform,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        },
        {
          transform: toTransform,
        },
      ],
      {
        duration,
        fill: "forwards",
      }
    );
    anim.onfinish = () => cleanupHandler({ immediate: false });
    anim.oncancel = () => finalize({ keepStageClasses: false });
  });

  safetyTimer = setTimeout(() => finalize({ keepStageClasses: false }), duration + 260);
}
