/**
 * Glass Flow — Native High-Refresh Scrolling
 * macOS trackpads, Magic Mouse, Windows precision touchpads, and Android WebViews
 * deliver hardware-accelerated 120Hz momentum natively. JS wheel hijacking fights
 * native inertia ticks and creates jitter, so horizontal shelves only translate
 * Shift + vertical mouse-wheel scrolling into horizontal movement cleanly.
 */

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

export function attachSpringVerticalScroll() {
  // Intentionally native for silky 120Hz OS inertia scrolling with zero jitter.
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
}
