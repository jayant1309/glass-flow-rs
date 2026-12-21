import { applyThumbWithFallback } from "./api.js";

// Slower, lusher, critically-damped fluid spring physics (~680ms smooth glide)
const STIFFNESS = 92;
const DAMPING = 19;
const SPLIT_STIFFNESS = 95;
const SPLIT_DAMPING = 20;
const PAUSE_STIFFNESS = 105;
const PAUSE_DAMPING = 20;
const VISIBLE_RADIUS = 4;

function trackIdentity(track) {
  return `${track.id || ""}|${track.spotifyId || ""}|${track.thumbnail || ""}`;
}

export class CoverFlowCarousel {
  constructor(stageEl, viewportEl, callbacks = {}) {
    this.stageEl = stageEl;
    this.viewportEl = viewportEl;
    this.callbacks = callbacks;

    this.tracks = [];
    // Virtualized card pool: strictly <= 9 DOM elements mounted even for 500+ infinite tracks
    this.mounted = new Map(); // trackIdx -> { el, artEl, dimEl, trackKey }
    this.freePool = [];

    this.position = 0;
    this.velocity = 0;
    this.targetIndex = 0;

    this.splitTarget = 0;
    this.splitProgress = 0;
    this.splitVelocity = 0;

    this.pauseTarget = 1;
    this.pauseProgress = 1;
    this.pauseVelocity = 0;

    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartPos = 0;
    this.lastDragX = 0;
    this.lastDragTime = 0;
    this.dragVelocity = 0;
    this.movedDistance = 0;

    this.rafId = null;
    this.lastFrameTime = 0;
    this.wheelSnapTimer = null;
    this.cachedCardWidth = 280;

    this._measure();
    this._bindInteractions();
    window.addEventListener("resize", () => {
      this._measure();
      this.renderFrame();
    });
  }

  _measure() {
    const w = this.stageEl.offsetWidth;
    if (w > 40) this.cachedCardWidth = w;
  }

  _createCardNode() {
    const card = document.createElement("article");
    card.className = "cf-card";

    const art = document.createElement("img");
    art.className = "cf-card-art";
    art.referrerPolicy = "no-referrer";
    art.draggable = false;

    const dim = document.createElement("div");
    dim.className = "cf-card-dim";

    card.appendChild(art);
    card.appendChild(dim);
    this.stageEl.appendChild(card);

    return { el: card, artEl: art, dimEl: dim, trackKey: "" };
  }

  _releaseAll() {
    for (const cardObj of this.mounted.values()) {
      cardObj.el.style.display = "none";
      this.freePool.push(cardObj);
    }
    this.mounted.clear();
  }

  setTracks(tracks, activeIndex = 0, immediate = false) {
    this.tracks = tracks.slice();
    const clamped = Math.max(0, Math.min(activeIndex, Math.max(0, this.tracks.length - 1)));
    this.targetIndex = clamped;
    if (immediate) {
      this.position = clamped;
      this.velocity = 0;
    }
    this._releaseAll();
    this._measure();
    this.renderFrame();
    this._ensureAnimating();
  }

  /**
   * Append or update tracks in place without disrupting active DOM nodes or spring motion.
   */
  syncTracksInPlace(tracks, activeIndex = this.targetIndex) {
    this.tracks = tracks.slice();
    const clamped = Math.max(0, Math.min(activeIndex, Math.max(0, this.tracks.length - 1)));
    this.targetIndex = clamped;

    // Refresh any mounted card whose underlying track identity changed
    for (const [idx, cardObj] of this.mounted.entries()) {
      const tr = this.tracks[idx];
      if (!tr) {
        cardObj.el.style.display = "none";
        this.freePool.push(cardObj);
        this.mounted.delete(idx);
        continue;
      }
      const key = trackIdentity(tr);
      if (cardObj.trackKey !== key) {
        this._bindCardTrack(cardObj, tr, idx);
      }
    }
    this.renderFrame();
    this._ensureAnimating();
  }

  setActiveIndex(index, immediate = false) {
    if (!this.tracks.length) return;
    const clamped = Math.max(0, Math.min(index, this.tracks.length - 1));
    this.targetIndex = clamped;
    if (immediate) {
      this.position = clamped;
      this.velocity = 0;
    }
    this._ensureAnimating();
  }

  setSplitLyrics(enabled) {
    this.splitTarget = enabled ? 1 : 0;
    this._ensureAnimating();
  }

  setPaused(paused, immediate = false) {
    this.pauseTarget = paused ? 1 : 0;
    if (immediate) {
      this.pauseProgress = this.pauseTarget;
      this.pauseVelocity = 0;
      this.renderFrame();
      return;
    }
    this._ensureAnimating();
  }

  _bindCardTrack(cardObj, track, idx) {
    cardObj.trackKey = trackIdentity(track);
    cardObj.el.dataset.index = String(idx);
    cardObj.artEl.alt = `${track.title || "Track"} by ${track.artist || "Artist"}`;
    applyThumbWithFallback(cardObj.artEl, track.thumbnail, track.thumbnailFallback);
  }

  _bindInteractions() {
    this.viewportEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.tracks.length || this.splitTarget > 0.5) return;
      this._measure();
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartPos = this.position;
      this.lastDragX = e.clientX;
      this.lastDragTime = performance.now();
      this.dragVelocity = 0;
      this.movedDistance = 0;
      this.stageEl.classList.add("is-dragging");
      try {
        this.viewportEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      this._ensureAnimating();
    });

    this.viewportEl.addEventListener("pointermove", (e) => {
      if (!this.isDragging) return;
      const now = performance.now();
      const dt = Math.max(1, now - this.lastDragTime) / 1000;
      const dx = e.clientX - this.dragStartX;
      this.movedDistance = Math.max(this.movedDistance, Math.abs(dx));

      const dragScale = this.cachedCardWidth * 0.78;
      let nextPos = this.dragStartPos - dx / dragScale;

      const maxIdx = Math.max(0, this.tracks.length - 1);
      if (nextPos < 0) nextPos *= 0.35;
      else if (nextPos > maxIdx) nextPos = maxIdx + (nextPos - maxIdx) * 0.35;

      const stepDx = e.clientX - this.lastDragX;
      this.dragVelocity = -(stepDx / dragScale) / dt;
      this.lastDragX = e.clientX;
      this.lastDragTime = now;

      this.position = nextPos;
      this.renderFrame();
    });

    const finishDrag = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.stageEl.classList.remove("is-dragging");
      try {
        this.viewportEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (this.movedDistance < 8) {
        const cardEl = e.target.closest?.(".cf-card");
        if (cardEl) {
          const clickedIdx = Number(cardEl.dataset.index);
          if (Number.isInteger(clickedIdx)) {
            if (clickedIdx === this.targetIndex) {
              this.callbacks.onTogglePlay?.();
            } else {
              this.setActiveIndex(clickedIdx);
              this.callbacks.onSelectTrack?.(clickedIdx);
            }
          }
        }
        this._ensureAnimating();
        return;
      }

      const maxIdx = Math.max(0, this.tracks.length - 1);
      const projected = this.position + Math.max(-1.8, Math.min(1.8, this.dragVelocity * 0.16));
      const snapped = Math.max(0, Math.min(maxIdx, Math.round(projected)));
      const changed = snapped !== this.targetIndex;
      this.targetIndex = snapped;
      this.velocity = this.dragVelocity * 0.38;
      if (changed) {
        this.callbacks.onSelectTrack?.(snapped);
      }
      this._ensureAnimating();
    };

    this.viewportEl.addEventListener("pointerup", finishDrag);
    this.viewportEl.addEventListener("pointercancel", finishDrag);

    this.viewportEl.addEventListener("click", (e) => {
      if (this.splitTarget <= 0.5) return;
      const cardEl = e.target.closest?.(".cf-card.is-active");
      if (cardEl) {
        this.callbacks.onTogglePlay?.();
      }
    });

    this.viewportEl.addEventListener(
      "wheel",
      (e) => {
        if (!this.tracks.length || this.splitTarget > 0.5) return;
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(delta) < 1) return;
        e.preventDefault();

        const maxIdx = Math.max(0, this.tracks.length - 1);
        this.position = Math.max(
          -0.35,
          Math.min(maxIdx + 0.35, this.position + delta * 0.0021)
        );
        this.velocity = 0;
        this.renderFrame();

        clearTimeout(this.wheelSnapTimer);
        this.wheelSnapTimer = setTimeout(() => {
          const snapped = Math.max(0, Math.min(maxIdx, Math.round(this.position)));
          const changed = snapped !== this.targetIndex;
          this.targetIndex = snapped;
          if (changed) {
            this.callbacks.onSelectTrack?.(snapped);
          }
          this._ensureAnimating();
        }, 140);
      },
      { passive: false }
    );
  }

  _ensureAnimating() {
    if (this.rafId !== null) return;
    this.lastFrameTime = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;

      let keepRunning = false;

      if (!this.isDragging) {
        const disp = this.position - this.targetIndex;
        const force = -STIFFNESS * disp - DAMPING * this.velocity;
        this.velocity += force * dt;
        this.position += this.velocity * dt;

        if (Math.abs(disp) > 0.0005 || Math.abs(this.velocity) > 0.0005) {
          keepRunning = true;
        } else {
          this.position = this.targetIndex;
          this.velocity = 0;
        }
      } else {
        keepRunning = true;
      }

      const sDisp = this.splitProgress - this.splitTarget;
      const sForce = -SPLIT_STIFFNESS * sDisp - SPLIT_DAMPING * this.splitVelocity;
      this.splitVelocity += sForce * dt;
      this.splitProgress += this.splitVelocity * dt;
      if (Math.abs(sDisp) > 0.0006 || Math.abs(this.splitVelocity) > 0.0006) {
        keepRunning = true;
      } else {
        this.splitProgress = this.splitTarget;
        this.splitVelocity = 0;
      }

      const pDisp = this.pauseProgress - this.pauseTarget;
      const pForce = -PAUSE_STIFFNESS * pDisp - PAUSE_DAMPING * this.pauseVelocity;
      this.pauseVelocity += pForce * dt;
      this.pauseProgress += this.pauseVelocity * dt;
      if (Math.abs(pDisp) > 0.0006 || Math.abs(this.pauseVelocity) > 0.0006) {
        keepRunning = true;
      } else {
        this.pauseProgress = this.pauseTarget;
        this.pauseVelocity = 0;
      }

      this.renderFrame();

      if (keepRunning) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  renderFrame() {
    const total = this.tracks.length;
    if (!total) {
      this._releaseAll();
      return;
    }

    const center = Math.round(this.position);
    const minIdx = Math.max(0, center - VISIBLE_RADIUS);
    const maxIdx = Math.min(total - 1, center + VISIBLE_RADIUS);

    // Recycle out-of-window cards
    for (const [idx, cardObj] of this.mounted.entries()) {
      if (idx < minIdx || idx > maxIdx) {
        cardObj.el.style.display = "none";
        this.freePool.push(cardObj);
        this.mounted.delete(idx);
      }
    }

    const cardWidth = this.cachedCardWidth;
    const sp = Math.max(0, Math.min(1, this.splitProgress));
    const pp = Math.max(0, Math.min(1, this.pauseProgress));

    for (let idx = minIdx; idx <= maxIdx; idx++) {
      let cardObj = this.mounted.get(idx);
      const track = this.tracks[idx];
      if (!cardObj) {
        cardObj = this.freePool.pop() || this._createCardNode();
        this._bindCardTrack(cardObj, track, idx);
        this.mounted.set(idx, cardObj);
      }

      const offset = idx - this.position;
      const abs = Math.abs(offset);
      const sign = Math.sign(offset);

      if (abs > 3.25) {
        cardObj.el.style.display = "none";
        continue;
      }
      cardObj.el.style.display = "";

      // Convex 5-card pure-square fan (compositor-only transform + opacity)
      let tx =
        sign *
        cardWidth *
        (0.64 * Math.min(abs, 1) +
          0.44 * Math.max(0, Math.min(abs - 1, 1)) +
          0.28 * Math.max(0, abs - 2));
      let tz = -96 * Math.pow(abs, 1.15);
      const rotY =
        sign * (20 * Math.min(abs, 1) + 14 * Math.max(0, Math.min(abs - 1, 1.5)));
      let scale = Math.max(0.54, 1 - 0.145 * abs);
      let opacity = abs <= 2.15 ? 1 : Math.max(0, 1 - (abs - 2.15) / 0.85);
      const dimOpacity = Math.min(abs * 0.13 + pp * 0.12 * Math.min(abs, 1), 0.46);

      // Apple Music-style pause zoom-out & gentle depth recession on active album cover
      if (pp > 0.001) {
        const centerWeight = Math.max(0, 1 - abs);
        scale *= 1 - 0.135 * pp * centerWeight;
        tz -= 42 * pp * centerWeight;
      }

      if (sp > 0.001) {
        const isCenter = abs < 0.35;
        if (isCenter) {
          scale = scale * (1 + 0.025 * sp);
        } else {
          tx += sign * 58 * sp;
          tz -= 84 * sp;
          scale *= 1 - 0.08 * sp;
          opacity *= Math.max(0, 1 - sp * 1.3);
        }
      }

      const isActive = idx === this.targetIndex;
      cardObj.el.classList.toggle("is-active", isActive);
      cardObj.el.classList.toggle("is-split-hidden", sp > 0.4 && abs >= 0.35);
      cardObj.el.style.zIndex = String(100 - Math.round(abs * 10));
      cardObj.el.style.opacity = opacity.toFixed(3);
      cardObj.el.style.transform = `translate3d(${tx.toFixed(1)}px, 0px, ${tz.toFixed(1)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      cardObj.dimEl.style.opacity = dimOpacity.toFixed(3);
    }
  }
}
