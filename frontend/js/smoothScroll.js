/**
 * Glass Flow — Fluid Spring Scrolling (Idea C)
 * Uses critically-damped spring interpolation matching carousel.js feel:
 *  - Horizontal shelves (.am-picks-shelf, .am-cover-shelf, .am-artist-shelf):
 *    smooths horizontal wheel & Shift+wheel without fighting touch/trackpad drags.
 *  - Vertical containers (#home-scroll, #np-rail-scroll):
 *    smooths discrete mouse wheel steps while passing fine trackpad pixel scrolls
 *    through natively so Apple trackpad momentum never feels double-damped.
 */

const REDUCED_MOTION = () =>
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

const H_STIFFNESS = 190;
const H_DAMPING = 28;
const V_STIFFNESS = 175;
const V_DAMPING = 26.5;
const MAX_STEP = 0.008;

function stepSpring(state, target, stiffness, damping, dt) {
  let remaining = Math.min(0.05, Math.max(0.001, dt));
  while (remaining > 0) {
    const h = Math.min(MAX_STEP, remaining);
    const disp = state.pos - target;
    const accel = -stiffness * disp - damping * state.vel;
    state.vel += accel * h;
    state.pos += state.vel * h;
    remaining -= h;
  }
}

function normalizeWheelPixels(e, pageSize) {
  let dx = e.deltaX || 0;
  let dy = e.deltaY || 0;
  if (e.deltaMode === 1) {
    dx *= 32;
    dy *= 32;
  } else if (e.deltaMode === 2) {
    dx *= pageSize;
    dy *= pageSize;
  }
  return { dx, dy };
}

export function attachSpringHorizontalScroll(el) {
  if (!el || el.dataset.springHBound === "1") return;
  el.dataset.springHBound = "1";

  const state = { pos: el.scrollLeft, target: el.scrollLeft, vel: 0, raf: null, lastTs: 0 };

  const stop = () => {
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf);
      state.raf = null;
    }
    state.vel = 0;
  };

  const tick = (now) => {
    const dt = (now - state.lastTs) / 1000;
    state.lastTs = now;
    stepSpring(state, state.target, H_STIFFNESS, H_DAMPING, dt);
    if (Math.abs(state.pos - state.target) < 0.4 && Math.abs(state.vel) < 0.4) {
      el.scrollLeft = state.target;
      state.pos = state.target;
      stop();
      return;
    }
    el.scrollLeft = state.pos;
    state.raf = requestAnimationFrame(tick);
  };

  el.addEventListener(
    "wheel",
    (e) => {
      if (REDUCED_MOTION()) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 1) return;

      const { dx, dy } = normalizeWheelPixels(e, el.clientWidth);
      const isShiftVert = e.shiftKey && Math.abs(dy) > 0;
      const isHoriz = Math.abs(dx) > Math.abs(dy) * 1.15 && Math.abs(dx) > 1;
      if (!isHoriz && !isShiftVert) return;

      const delta = isShiftVert ? dy : dx;
      const base = state.raf !== null ? state.target : el.scrollLeft;
      const next = Math.max(0, Math.min(maxScroll, base + delta));

      // Let outer container scroll naturally if already pinned at an edge
      if (Math.abs(next - base) < 0.25 && state.raf === null) return;

      e.preventDefault();
      if (state.raf === null) {
        state.pos = el.scrollLeft;
        state.lastTs = performance.now();
        state.raf = requestAnimationFrame(tick);
      }
      state.target = next;
    },
    { passive: false }
  );

  el.addEventListener("pointerdown", stop, { passive: true });
  el.addEventListener("touchstart", stop, { passive: true });
}

export function attachSpringVerticalScroll(el) {
  if (!el || el.dataset.springVBound === "1") return;
  el.dataset.springVBound = "1";

  const state = { pos: el.scrollTop, target: el.scrollTop, vel: 0, raf: null, lastTs: 0 };

  const stop = () => {
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf);
      state.raf = null;
    }
    state.vel = 0;
  };

  const tick = (now) => {
    const dt = (now - state.lastTs) / 1000;
    state.lastTs = now;
    stepSpring(state, state.target, V_STIFFNESS, V_DAMPING, dt);
    if (Math.abs(state.pos - state.target) < 0.4 && Math.abs(state.vel) < 0.4) {
      el.scrollTop = state.target;
      state.pos = state.target;
      stop();
      return;
    }
    el.scrollTop = state.pos;
    state.raf = requestAnimationFrame(tick);
  };

  el.addEventListener(
    "wheel",
    (e) => {
      if (REDUCED_MOTION()) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll <= 1) return;

      const { dx, dy } = normalizeWheelPixels(e, el.clientHeight);
      if (Math.abs(dx) > Math.abs(dy)) return;

      // Pass fine macOS trackpad pixel scrolls through natively for zero lag.
      // Only spring-glide discrete mouse wheel notches (deltaMode !== 0 or large round ticks).
      const isDiscreteWheel =
        e.deltaMode !== 0 || (Math.abs(dy) >= 48 && Math.abs(dy % 1) === 0);
      if (!isDiscreteWheel) {
        stop();
        return;
      }

      const base = state.raf !== null ? state.target : el.scrollTop;
      const next = Math.max(0, Math.min(maxScroll, base + dy * 1.12));
      if (Math.abs(next - base) < 0.25 && state.raf === null) return;

      e.preventDefault();
      if (state.raf === null) {
        state.pos = el.scrollTop;
        state.lastTs = performance.now();
        state.raf = requestAnimationFrame(tick);
      }
      state.target = next;
    },
    { passive: false }
  );

  el.addEventListener("pointerdown", stop, { passive: true });
  el.addEventListener("touchstart", stop, { passive: true });
}

export function initFluidScrolling() {
  if (
    document.body.classList.contains("is-mobile") ||
    document.body.classList.contains("is-tv")
  ) {
    return;
  }

  document
    .querySelectorAll(".am-picks-shelf, .am-cover-shelf, .am-artist-shelf")
    .forEach((el) => attachSpringHorizontalScroll(el));

  const homeScroll = document.getElementById("home-scroll");
  if (homeScroll) attachSpringVerticalScroll(homeScroll);

  const railScroll = document.getElementById("np-rail-scroll");
  if (railScroll) attachSpringVerticalScroll(railScroll);
}
