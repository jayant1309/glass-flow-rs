/**
 * Glass Flow — Native High-Refresh Scrolling + Stepped-Wheel Smoothing
 *
 * - Trackpads & Magic Mouse (`deltaMode === 0`) stay 100% native 120Hz OS momentum with zero
 *   JS wheel interception so inertia never fights or jitters.
 * - Discrete line/page mouse wheels (`deltaMode !== 0`) get gentle exponential easing.
 * - Toggles `body.is-scrolling` passively while scrolling to pause background aurora drift so
 *   WKWebView allocates full GPU headroom to fixed-chrome blurs.
 */

let scrollIdleTimer = null;

function markScrolling() {
  if (!document.body.classList.contains("is-scrolling")) {
    document.body.classList.add("is-scrolling");
  }
  if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
  scrollIdleTimer = setTimeout(() => {
    scrollIdleTimer = null;
    document.body.classList.remove("is-scrolling");
  }, 160);
}

export function attachSpringHorizontalScroll(el) {
  if (!el || el.dataset.springHBound === "1") return;
  el.dataset.springHBound = "1";

  el.addEventListener(
    "wheel",
    (e) => {
      if (!e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 1) return;
      e.preventDefault();
      el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + e.deltaY));
    },
    { passive: false }
  );
}

export function attachSpringVerticalScroll(el) {
  if (!el || el.dataset.springVBound === "1") return;
  el.dataset.springVBound = "1";

  el.addEventListener("scroll", markScrolling, { passive: true });

  // Only smooth discrete non-pixel wheel ticks (line/page); trackpads stay 100% native.
  let targetTop = el.scrollTop;
  let currentTop = el.scrollTop;
  let rafId = null;

  const step = () => {
    const diff = targetTop - currentTop;
    if (Math.abs(diff) <= 0.6) {
      el.scrollTop = targetTop;
      rafId = null;
      return;
    }
    currentTop += diff * 0.22;
    el.scrollTop = currentTop;
    rafId = requestAnimationFrame(step);
  };

  el.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.deltaMode === 0) {
        // Cancel any lingering stepped-wheel animation when switching to trackpad.
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        return;
      }
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll <= 1) return;
      const unit = e.deltaMode === 1 ? 32 : el.clientHeight * 0.85;
      e.preventDefault();
      if (rafId === null) {
        currentTop = el.scrollTop;
        targetTop = currentTop;
      }
      targetTop = Math.max(0, Math.min(maxScroll, targetTop + e.deltaY * unit));
      markScrolling();
      if (rafId === null) rafId = requestAnimationFrame(step);
    },
    { passive: false }
  );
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

  document
    .querySelectorAll("#home-scroll, #playlist-detail-scroll, #artist-detail-scroll, #np-rail-scroll")
    .forEach((el) => attachSpringVerticalScroll(el));
}
