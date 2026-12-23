/**
 * Optional Fullscreen Now Playing Ambient Audio Visualizer (Canvas 2D GPU-light).
 * Supports "aurora" (soft bass/mid/treble ambient waves) and "bars" (crisp monochrome horizon).
 */

export class AudioVisualizer {
  constructor(canvasEl, getSpectrumFn) {
    this.canvas = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext("2d") : null;
    this.getSpectrum = getSpectrumFn;
    this.enabled = false;
    this.style = "aurora";
    this.playing = false;
    this.visible = false;
    this.rafId = null;
    this.phase = 0;

    if (this.canvas) {
      this._resize();
      let resizeRaf = null;
      window.addEventListener("resize", () => {
        if (resizeRaf !== null) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          this._resize();
        });
      });
    }
  }

  _resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    this.canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  configure({ enabled, style }) {
    if (typeof enabled === "boolean") this.enabled = enabled;
    if (style) this.style = style;
    this._syncLoop();
  }

  setState({ visible, playing }) {
    if (typeof visible === "boolean") this.visible = visible;
    if (typeof playing === "boolean") this.playing = playing;
    this._syncLoop();
  }

  _reducedMotion() {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  _syncLoop() {
    const shouldRun = this.enabled && this.visible && this.playing && !this._reducedMotion();
    if (shouldRun && !this.rafId) {
      this._resize();
      const loop = () => {
        this._draw();
        if (this.enabled && this.visible && this.playing) {
          this.rafId = requestAnimationFrame(loop);
        } else {
          this.rafId = null;
          this._clear();
        }
      };
      this.rafId = requestAnimationFrame(loop);
    } else if (!shouldRun) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this._clear();
    }
  }

  _clear() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }

  _draw() {
    if (!this.ctx || !this.canvas) return;
    if (
      document.body.classList.contains("is-stage-switching") ||
      document.body.classList.contains("is-veil-active")
    ) {
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    this.phase += 0.018;
    const data = this.getSpectrum?.();

    let bass = 0.35;
    let mid = 0.28;
    let high = 0.22;
    if (data && data.length >= 48) {
      let b = 0, m = 0, hi = 0;
      for (let i = 1; i < 8; i++) b += data[i];
      for (let i = 8; i < 28; i++) m += data[i];
      for (let i = 28; i < 64; i++) hi += data[i];
      const rawBass = b / (7 * 255);
      const rawMid = m / (20 * 255);
      const rawHigh = hi / (36 * 255);
      if (rawBass + rawMid + rawHigh > 0.02) {
        bass = rawBass;
        mid = rawMid;
        high = rawHigh;
      } else {
        bass = 0.28 + 0.18 * Math.sin(this.phase * 1.4);
        mid = 0.22 + 0.14 * Math.cos(this.phase * 0.9);
        high = 0.16 + 0.1 * Math.sin(this.phase * 2.1);
      }
    } else {
      bass = 0.28 + 0.18 * Math.sin(this.phase * 1.4);
      mid = 0.22 + 0.14 * Math.cos(this.phase * 0.9);
      high = 0.16 + 0.1 * Math.sin(this.phase * 2.1);
    }

    if (this.style === "bars") {
      const count = w < 600 ? 32 : 64;
      const totalW = Math.min(w * (w < 600 ? 0.92 : 0.88), 1220);
      const startX = (w - totalW) / 2;
      const gap = totalW / count;
      const barW = Math.max(4, gap * 0.56);
      const baseY = h * 0.5;

      for (let i = 0; i < count; i++) {
        // Mirror symmetrically outward from center for an intentional cinematic halo behind the cover
        const symIdx = Math.abs(i - (count - 1) / 2) / ((count - 1) / 2);
        const freqIdx = Math.min(44, Math.floor(symIdx * 36) + 2);
        let energy = 0.16;
        if (data && data.length > freqIdx) {
          energy = data[freqIdx] / 255;
        }
        if (energy < 0.03) {
          const wave = 0.5 + 0.5 * Math.sin(this.phase * 2.1 - symIdx * 4.2);
          const arch = 1 - symIdx * 0.55;
          energy = 0.12 + wave * arch * 0.52;
        }
        const halfH = Math.max(10, energy * Math.min(h * 0.3, 210));
        const x = startX + i * gap;
        const alpha = (0.34 + energy * 0.38) * (1 - symIdx * 0.25);

        const grad = ctx.createLinearGradient(0, baseY - halfH, 0, baseY + halfH);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(255, 255, 255, ${(alpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(3)})`);
        ctx.fillStyle = grad;

        ctx.beginPath();
        ctx.roundRect(x, baseY - halfH, barW, halfH * 2, barW / 2);
        ctx.fill();
      }
      return;
    }

    // Prominent luminous Aurora halo pulsing cleanly behind the album artwork
    const orbs = [
      {
        x: w * (0.28 + 0.12 * Math.sin(this.phase * 0.7)),
        y: h * (0.44 + 0.08 * Math.cos(this.phase * 0.5)),
        r: Math.min(w, h) * (0.36 + bass * 0.28),
        a: 0.18 + bass * 0.24,
      },
      {
        x: w * (0.72 + 0.1 * Math.cos(this.phase * 0.6)),
        y: h * (0.52 + 0.09 * Math.sin(this.phase * 0.8)),
        r: Math.min(w, h) * (0.32 + mid * 0.24),
        a: 0.14 + mid * 0.2,
      },
      {
        x: w * (0.5 + 0.14 * Math.sin(this.phase * 1.05)),
        y: h * (0.4 + 0.07 * Math.cos(this.phase * 1.2)),
        r: Math.min(w, h) * (0.28 + high * 0.22),
        a: 0.14 + high * 0.18,
      },
    ];

    ctx.globalCompositeOperation = "lighter";
    for (const orb of orbs) {
      const grad = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
      grad.addColorStop(0, `rgba(255, 255, 255, ${orb.a.toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(255, 255, 255, ${(orb.a * 0.48).toFixed(3)})`);
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }
}
