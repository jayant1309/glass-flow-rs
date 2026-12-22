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
      window.addEventListener("resize", () => this._resize());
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
      const count = 48;
      const totalW = Math.min(w * 0.68, 740);
      const startX = (w - totalW) / 2;
      const gap = totalW / count;
      const barW = Math.max(3, gap * 0.45);
      const baseY = h - 118;

      ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
      for (let i = 0; i < count; i++) {
        let energy = 0.14;
        if (data && data.length > i + 2) {
          energy = data[i + 2] / 255;
        }
        if (energy < 0.02) {
          const wave = 0.5 + 0.5 * Math.sin(this.phase * 2.2 + i * 0.35);
          const arch = Math.sin((i / (count - 1)) * Math.PI);
          energy = 0.08 + wave * arch * 0.48;
        }
        const bh = Math.max(4, energy * 92);
        const x = startX + i * gap;
        ctx.beginPath();
        ctx.roundRect(x, baseY - bh, barW, bh, barW / 2);
        ctx.fill();
      }
      return;
    }

    // Aurora ambient luminous waves
    const orbs = [
      {
        x: w * (0.32 + 0.12 * Math.sin(this.phase * 0.7)),
        y: h * (0.44 + 0.08 * Math.cos(this.phase * 0.5)),
        r: Math.min(w, h) * (0.28 + bass * 0.22),
        a: 0.09 + bass * 0.12,
      },
      {
        x: w * (0.68 + 0.1 * Math.cos(this.phase * 0.6)),
        y: h * (0.52 + 0.09 * Math.sin(this.phase * 0.8)),
        r: Math.min(w, h) * (0.24 + mid * 0.18),
        a: 0.07 + mid * 0.1,
      },
      {
        x: w * (0.5 + 0.14 * Math.sin(this.phase * 1.1)),
        y: h * (0.36 + 0.06 * Math.cos(this.phase * 1.2)),
        r: Math.min(w, h) * (0.2 + high * 0.16),
        a: 0.06 + high * 0.09,
      },
    ];

    ctx.globalCompositeOperation = "lighter";
    for (const orb of orbs) {
      const grad = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
      grad.addColorStop(0, `rgba(255, 255, 255, ${orb.a.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(255, 255, 255, ${(orb.a * 0.32).toFixed(3)})`);
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }
}
