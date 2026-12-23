/**
 * Glass Flow — Dynamic Artwork Accent Color Extractor & Scroll-Linked Header Tint
 * Samples dominant saturated colors on a tiny 24x24 offscreen canvas with zero deps,
 * caches results by URL, clamps HSL for guaranteed contrast, and fails silently on CORS.
 */

const colorCache = new Map();
const pendingCache = new Map();

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

function relativeLuminance(r, g, b) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function tuneAccentForTheme(raw, isLightTheme) {
  if (!raw) return null;
  const [h, s, l] = rgbToHsl(raw.r, raw.g, raw.b);
  // Keep low-saturation grayscale art neutral by falling back to theme default
  const tunedS = s < 0.08 ? 0.08 : clamp(s * 1.12, 0.5, 0.82);
  const tunedL = isLightTheme
    ? clamp(l, 0.34, 0.46) // Deep rich tint for readable contrast on light glass
    : clamp(l, 0.56, 0.7); // Luminous vivid tint for dark glass
  const [r, g, b] = hslToRgb(h, tunedS, tunedL);
  const lum = relativeLuminance(r, g, b);
  const fg = lum > 0.42 ? "#09090d" : "#ffffff";
  return {
    r,
    g,
    b,
    rgb: `${r}, ${g}, ${b}`,
    fg,
    isNeutral: s < 0.08,
  };
}

function sampleImageUrl(loadUrl, allowCorsAttr) {
  return new Promise((resolve) => {
    const img = new Image();
    if (allowCorsAttr) {
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
    }

    let settled = false;
    const done = (val, retriable = false) => {
      if (settled) return;
      settled = true;
      resolve({ val, retriable });
    };

    const timer = setTimeout(() => done(null, true), 4500);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const size = 24;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return done(null, false);
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // Weighted hue bucket voting so dominant vibrant tone wins over murky mud
        const buckets = new Array(12).fill(null).map(() => ({
          weight: 0,
          rSum: 0,
          gSum: 0,
          bSum: 0,
        }));
        let totalSatWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const [h, s, l] = rgbToHsl(r, g, b);
          if (l < 0.1 || l > 0.92) continue;
          if (s < 0.14) continue;
          const lumScore = 1 - Math.abs(l - 0.52) * 1.45;
          const weight = s * s * Math.max(0.18, lumScore);
          const idx = Math.floor(h / 30) % 12;
          const bucket = buckets[idx];
          bucket.weight += weight;
          bucket.rSum += r * weight;
          bucket.gSum += g * weight;
          bucket.bSum += b * weight;
          totalSatWeight += weight;
        }

        if (totalSatWeight <= 0.01) {
          return done(null, false);
        }

        let best = buckets[0];
        for (let i = 1; i < buckets.length; i++) {
          if (buckets[i].weight > best.weight) best = buckets[i];
        }
        if (best.weight <= 0.001) return done(null, false);

        done(
          {
            r: Math.round(best.rSum / best.weight),
            g: Math.round(best.gSum / best.weight),
            b: Math.round(best.bSum / best.weight),
          },
          false
        );
      } catch {
        // SecurityError on tainted canvas or decode error: retry via same-origin proxy
        done(null, true);
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      done(null, true);
    };

    img.src = loadUrl;
  });
}

export function extractDominantColor(url) {
  if (!url || typeof url !== "string") return Promise.resolve(null);
  if (colorCache.has(url)) return Promise.resolve(colorCache.get(url));
  if (pendingCache.has(url)) return pendingCache.get(url);

  const promise = (async () => {
    const first = await sampleImageUrl(url, true);
    let result = first.val;
    if (!result && first.retriable && /^https:\/\//i.test(url)) {
      const proxyUrl = `/api/artwork/proxy?url=${encodeURIComponent(url)}`;
      const fallback = await sampleImageUrl(proxyUrl, false);
      result = fallback.val;
    }
    colorCache.set(url, result);
    pendingCache.delete(url);
    return result;
  })();

  pendingCache.set(url, promise);
  return promise;
}

let lastAppliedRaw = null;
let accentSeq = 0;

export function applyDynamicAccent(raw) {
  lastAppliedRaw = raw || null;
  const root = document.documentElement;
  const isLightTheme = root.dataset.theme === "paper";
  const tuned = tuneAccentForTheme(raw, isLightTheme);

  if (!tuned || tuned.isNeutral) {
    root.style.removeProperty("--accent-color");
    root.style.removeProperty("--accent-rgb");
    root.style.removeProperty("--accent-soft");
    root.style.removeProperty("--accent-border");
    root.style.removeProperty("--accent-fg");
    root.style.removeProperty("--accent-glow");
    document.body.classList.remove("has-artwork-accent");
    return;
  }

  root.style.setProperty("--accent-color", `rgb(${tuned.rgb})`);
  root.style.setProperty("--accent-rgb", tuned.rgb);
  root.style.setProperty("--accent-soft", `rgba(${tuned.rgb}, ${isLightTheme ? "0.16" : "0.22"})`);
  root.style.setProperty("--accent-border", `rgba(${tuned.rgb}, ${isLightTheme ? "0.34" : "0.46"})`);
  root.style.setProperty("--accent-fg", tuned.fg);
  root.style.setProperty("--accent-glow", `rgba(${tuned.rgb}, ${isLightTheme ? "0.32" : "0.52"})`);
  document.body.classList.add("has-artwork-accent");
}

export async function updateArtworkAccentFromUrl(url) {
  const seq = ++accentSeq;
  if (!url) {
    applyDynamicAccent(null);
    return;
  }
  const raw = await extractDominantColor(url);
  if (seq !== accentSeq) return;
  applyDynamicAccent(raw);
}

export function reapplyArtworkAccentForTheme() {
  applyDynamicAccent(lastAppliedRaw);
}

/* ---- Detail Overlay (Album / Artist) Header Tint & Scroll Glow ---- */

let headerTintSeq = 0;
let lastDetailScrollP = -1;
let lastDetailScrolled = false;

export function setDetailHeaderScrollProgress(progress) {
  const p = clamp(Number(progress) || 0, 0, 1);
  const rounded = Math.round(p * 1000) / 1000;
  if (rounded !== lastDetailScrollP) {
    lastDetailScrollP = rounded;
    const topBar = document.getElementById("app-header");
    if (topBar) {
      topBar.style.setProperty("--detail-scroll-p", rounded.toFixed(3));
    }
  }
  const scrolled = p > 0.08;
  if (scrolled !== lastDetailScrolled) {
    lastDetailScrolled = scrolled;
    document.body.classList.toggle("detail-scrolled", scrolled);
  }
}

export function clearDetailHeaderTint() {
  headerTintSeq++;
  lastDetailScrollP = 0;
  lastDetailScrolled = false;
  const topBar = document.getElementById("app-header");
  if (topBar) {
    topBar.style.removeProperty("--detail-tint-rgb");
    topBar.style.setProperty("--detail-scroll-p", "0");
  }
  document.body.classList.remove("detail-tint-active", "detail-scrolled");
}

export async function applyDetailHeaderTint(url, overlayEl = null) {
  const seq = ++headerTintSeq;
  const topBar = document.getElementById("app-header");
  if (!url) {
    clearDetailHeaderTint();
    if (overlayEl) overlayEl.style.removeProperty("--detail-tint-rgb");
    return;
  }
  const raw = await extractDominantColor(url);
  if (seq !== headerTintSeq) return;
  const isLightTheme = document.documentElement.dataset.theme === "paper";
  const tuned = tuneAccentForTheme(raw, isLightTheme);
  if (!tuned || tuned.isNeutral) {
    if (topBar) topBar.style.removeProperty("--detail-tint-rgb");
    if (overlayEl) overlayEl.style.removeProperty("--detail-tint-rgb");
    document.body.classList.remove("detail-tint-active");
    return;
  }
  if (topBar) topBar.style.setProperty("--detail-tint-rgb", tuned.rgb);
  if (overlayEl) overlayEl.style.setProperty("--detail-tint-rgb", tuned.rgb);
  document.body.classList.add("detail-tint-active");
}

export function bindDetailHeaderScroll(scrollEl) {
  if (!scrollEl || scrollEl._gfHeaderScrollBound) return;
  scrollEl._gfHeaderScrollBound = true;
  let raf = false;
  scrollEl.addEventListener(
    "scroll",
    () => {
      if (raf) return;
      raf = true;
      requestAnimationFrame(() => {
        raf = false;
        const overlay = scrollEl.closest(".playlist-detail");
        if (!overlay || overlay.hidden || overlay.classList.contains("is-closing")) return;
        const p = clamp((scrollEl.scrollTop - 24) / 180, 0, 1);
        setDetailHeaderScrollProgress(p);
      });
    },
    { passive: true }
  );
}

/* ---- Smooth Scale-Fade Overlay Open / Close ---- */

const overlayCloseTimers = new WeakMap();

export function openDetailOverlay(el) {
  if (!el) return;
  const pending = overlayCloseTimers.get(el);
  if (pending) {
    clearTimeout(pending);
    overlayCloseTimers.delete(el);
  }
  el.classList.remove("is-closing");
  if (el.hidden) {
    el.hidden = false;
    el.classList.remove("is-open");
    // Force initial pre-open style so scale-fade reliably runs
    void el.offsetHeight;
    requestAnimationFrame(() => {
      el.classList.add("is-open");
    });
  } else {
    el.classList.add("is-open");
  }
}

export function closeDetailOverlay(el, { immediate = false, onClosed = null } = {}) {
  if (!el || el.hidden) return;
  const pending = overlayCloseTimers.get(el);
  if (pending) {
    clearTimeout(pending);
    overlayCloseTimers.delete(el);
  }

  const finish = () => {
    overlayCloseTimers.delete(el);
    el.hidden = true;
    el.classList.remove("is-open", "is-closing");
    if (onClosed) onClosed();
  };

  if (
    immediate ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    finish();
    return;
  }

  el.classList.remove("is-open");
  el.classList.add("is-closing");
  const timer = setTimeout(finish, 260);
  overlayCloseTimers.set(el, timer);
}
