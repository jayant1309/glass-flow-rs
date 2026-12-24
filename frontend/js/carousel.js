import { applyThumbWithFallback } from "./api.js";

// Critically-damped fluid spring physics (locked 60/120Hz, zero bounce, zero jitter)
const STIFFNESS = 240;
const DAMPING = 31;
const SPLIT_STIFFNESS = 96;
const SPLIT_DAMPING = 19.6;
const PAUSE_STIFFNESS = 98;
const PAUSE_DAMPING = 19.8;
const IDLE_STIFFNESS = 76;
const IDLE_DAMPING = 17.5;
const IDLE_WAKE_STIFFNESS = 290;
const IDLE_WAKE_DAMPING = 34.1;
const TUCK_SPLIT_STIFFNESS = 200;
const TUCK_SPLIT_DAMPING = 28.3;
const TUCK_IDLE_STIFFNESS = 82;
const TUCK_IDLE_DAMPING = 18.2;
const TUCK_WAKE_STIFFNESS = 360;
const TUCK_WAKE_DAMPING = 38;
const SPLIT_SLIDE_TUCK_THRESHOLD = 0.88;
const SPLIT_UNTUCK_SLIDE_THRESHOLD = 0.14;
const MAX_PHYSICS_STEP = 0.008;
const WHEEL_PX_PER_CARD = 120;
const WHEEL_COMMIT_PX = 52;
const WHEEL_END_SNAP_PX = 24;
const WHEEL_END_DELAY_MS = 85;
const WHEEL_INERTIA_GRACE_MS = 120;
const WHEEL_GAP_RESET_MS = 110;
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

    this.splitLyricsOpen = false;
    this.splitQueueOpen = false;
    this.splitTarget = 0;
    this.splitProgress = 0;
    this.splitVelocity = 0;

    this.pauseTarget = 1;
    this.pauseProgress = 1;
    this.pauseVelocity = 0;

    this.idleTarget = 0;
    this.idleProgress = 0;
    this.idleVelocity = 0;

    // Independent side-card tuck state (0 = fanned out, 1 = tucked behind active cover).
    // Decoupled from `idleProgress` so opening Lyrics/Queue while idle NEVER re-fans cards.
    this.tuckTarget = 0;
    this.tuckProgress = 0;
    this.tuckVelocity = 0;
    // Sequenced idle track switch: "zoomOut" -> "untuck" -> "slideBack" -> "holdBeforeIdle" -> re-hide
    this._idleSwitchPhase = null;
    this._pendingSlideIndex = null;
    this._holdTuckAt = 0;
    this._returnToIdleAfterSlide = false;
    this._idleHoldUntil = 0;
    this._stageRootEl = this.stageEl?.closest?.(".stage") || null;
    this._queueDrawerEl = document.getElementById("queue-drawer");
    this._splitSlidingActive = false;

    this.isDragging = false;
    this.pointerDownCard = null;
    this.dragStartX = 0;
    this.dragStartPos = 0;
    this.lastDragX = 0;
    this.lastDragTime = 0;
    this.dragVelocity = 0;
    this.movedDistance = 0;

    this.rafId = null;
    this.lastFrameTime = 0;
    this.isWheeling = false;
    this.wheelEndTimer = null;
    this.wheelAnchorIndex = 0;
    this.wheelAccum = 0;
    this.wheelEventCount = 0;
    this.wheelAxis = null; // "x" | "y" | null
    this.wheelLastTime = 0;
    this.wheelVelocity = 0; // cards/sec, EMA smoothed

    this.wheelLocked = false;
    this.wheelLockDir = 0;
    this.wheelLockTime = 0;
    this.wheelLockPeakAbs = 0;
    this.wheelLockMinAbs = 0;
    this.cachedCardWidth = 280;
    this._flipAnim = null;
    this._flipAnims = [];
    this._flipRig = null;
    this._flipHiddenIdx = -1;
    this._flipTimer = null;
    this._flipEl = null;
    this._flipGen = 0;
    this.heroHidden = false;
    this.fanProgress = 1;
    this._fanRaf = null;
    this._fanDelayTimer = null;

    this._measure();
    this._bindInteractions();
    let resizeRaf = null;
    window.addEventListener("resize", () => {
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        this._measure();
        this.renderFrame();
      });
    });
  }

  get isInteracting() {
    return this.isDragging || this.isWheeling;
  }

  isCardsHidden() {
    return Boolean(
      this.splitLyricsOpen ||
        this.splitQueueOpen ||
        this.splitTarget > 0.5 ||
        this.tuckProgress > 0.45
    );
  }

  isIdleOrReturning() {
    if (this.splitLyricsOpen || this.splitQueueOpen || this.splitTarget > 0.5) return false;
    return Boolean(
      this._returnToIdleAfterSlide ||
        this._idleSwitchPhase !== null ||
        this.idleTarget === 1 ||
        this.idleProgress > 0.05 ||
        this.tuckProgress > 0.05
    );
  }

  playStageBloom() {
    if (!this.stageEl || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    try {
      this.stageEl.animate(
        [
          { transform: "translate3d(0, 12px, 0) scale(0.93)", opacity: 0.72 },
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        ],
        {
          duration: 480,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "none",
        }
      );
    } catch {
      // Ignore WAAPI fallback
    }
  }

  getActiveCardEl() {
    return this.mounted.get(this.targetIndex)?.el || this.stageEl?.querySelector(".cf-card.is-active") || null;
  }

  cancelFan() {
    if (this._fanDelayTimer !== null) {
      clearTimeout(this._fanDelayTimer);
      this._fanDelayTimer = null;
    }
    if (this._fanRaf !== null) {
      cancelAnimationFrame(this._fanRaf);
      this._fanRaf = null;
    }
  }

  /**
   * Keeps neighboring cards tucked behind the hero cover for `delayMs`,
   * then gently eases them outward over `durationMs`.
   */
  scheduleFanReveal(delayMs = 160, durationMs = 600) {
    this.cancelFan();
    this.fanProgress = 0;
    this.renderFrame();
    this._fanDelayTimer = setTimeout(() => {
      this._fanDelayTimer = null;
      this.animateFan(1, durationMs);
    }, Math.max(0, delayMs));
  }

  wakeFanIfPending() {
    if (this._fanDelayTimer !== null) {
      this.animateFan(1, 320);
    }
  }

  snapToRest() {
    this._cancelFlip();
    this._resetWheelState(true);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.position = this.targetIndex;
    this.velocity = 0;
    this.pauseProgress = this.pauseTarget;
    this.pauseVelocity = 0;
    this.idleTarget = 0;
    this.idleProgress = 0;
    this.idleVelocity = 0;
    document.body.classList.remove("is-idle-focus");
    this.splitProgress = this.splitTarget;
    this.splitVelocity = 0;
    this.tuckTarget = this.splitTarget ? 1 : 0;
    this.tuckProgress = this.tuckTarget;
    this.tuckVelocity = 0;
    this._idleSwitchPhase = null;
    this._pendingSlideIndex = null;
    this._holdTuckAt = 0;
    this._returnToIdleAfterSlide = false;
    this._idleHoldUntil = 0;
    this._setSplitSliding(Boolean(this.splitTarget));
    this._measure();
  }

  _setSplitSliding(active) {
    const next = Boolean(active);
    if (next === this._splitSlidingActive) return;
    this._splitSlidingActive = next;
    this._stageRootEl?.classList.toggle("is-split-sliding", next);
    document.body.classList.toggle("is-split-panel-ready", next);
    this._queueDrawerEl?.classList.toggle("is-split-ready", next);
  }

  setHeroHidden(hidden) {
    this.heroHidden = Boolean(hidden);
    const active = this.getActiveCardEl();
    if (active) {
      active.classList.toggle("is-hero-hidden", this.heroHidden);
    }
    this.renderFrame();
  }

  animateFan(target = 1, durationMs = 380) {
    this.cancelFan();
    const from = this.fanProgress;
    const to = Math.max(0, Math.min(1, target));
    if (Math.abs(to - from) < 0.002 || durationMs <= 0) {
      this.fanProgress = to;
      this.renderFrame();
      return;
    }
    const expanding = to > from;
    const startAt = performance.now();
    const step = (now) => {
      const t = Math.min(1, Math.max(0, (now - startAt) / durationMs));
      // Soft ease-in-out when emerging after brief pause (responsive start, zero jerk);
      // crisp ease-out when tucking away on exit.
      const eased = expanding
        ? t < 0.5
          ? 2 * t * t
          : 1 - Math.pow(-2 * t + 2, 2) / 2
        : 1 - Math.pow(1 - t, 3);
      this.fanProgress = from + (to - from) * eased;
      this.renderFrame();
      if (t < 1) {
        this._fanRaf = requestAnimationFrame(step);
      } else {
        this._fanRaf = null;
        this.fanProgress = to;
        this.renderFrame();
      }
    };
    this._fanRaf = requestAnimationFrame(step);
  }

  prepareHeroEntrance() {
    this.cancelFan();
    this.snapToRest();
    this.heroHidden = true;
    this.fanProgress = 0;
    this.renderFrame();
  }

  prepareHeroExit(durationMs = 230) {
    this.cancelFan();
    this.heroHidden = true;
    this.renderFrame();
    this.animateFan(0, durationMs);
  }

  resetHeroState() {
    this.cancelFan();
    this.heroHidden = false;
    this.fanProgress = 1;
    this.renderFrame();
  }

  /**
   * Mathematically compute the exact resting viewport rect of the active center card
   * without relying on any mid-transition `.stage` transform.
   */
  getRestingActiveRect() {
    this._measure();
    const cardW = this.cachedCardWidth || 280;
    const stageTop = 48;
    const stageBottom = 108;
    const vpW = window.innerWidth;
    const vpH = window.innerHeight;
    const availH = Math.max(200, vpH - stageTop - stageBottom);

    const pp = Math.max(0, Math.min(1, this.pauseProgress));
    const sp = Math.max(0, Math.min(1, this.splitProgress));
    const ip = Math.max(0, Math.min(1, this.idleProgress)) * (1 - sp);

    const safeAvailH = Math.max(200, vpH - 196);
    const maxIdleBoost = Math.max(0.08, Math.min(0.32, safeAvailH / Math.max(120, cardW) - 1.0));
    const safeHalfW = Math.max(240, vpW * 0.44 - 36);
    const maxSplitBoost = Math.max(
      0.16,
      Math.min(0.36, Math.min(safeAvailH, safeHalfW) / Math.max(120, cardW) - 1.0)
    );

    let scale = 1 - 0.115 * pp;
    if (sp > 0.001) scale *= 1 + maxSplitBoost * sp;
    if (ip > 0.001) scale *= 1 + maxIdleBoost * ip;

    let shiftX = 0;
    if (this.splitLyricsOpen && sp > 0.001) {
      const splitTx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--split-cover-tx")) || 0;
      shiftX = splitTx * sp;
    } else if (this.splitQueueOpen && sp > 0.001) {
      shiftX = -196 * sp;
    }

    const size = cardW * scale;
    const cx = vpW / 2 + shiftX;
    const cy = stageTop + availH / 2;
    return {
      left: cx - size / 2,
      top: cy - size / 2,
      width: size,
      height: size,
    };
  }

  _resetWheelState(clearLock = true) {
    clearTimeout(this.wheelEndTimer);
    this.wheelEndTimer = null;
    this.isWheeling = false;
    this.wheelAccum = 0;
    this.wheelEventCount = 0;
    this.wheelVelocity = 0;
    if (clearLock) {
      this.wheelLocked = false;
      this.wheelLockDir = 0;
      this.wheelAxis = null;
    }
  }

  _commitWheelStep(nextIdx, now, absDelta, dir) {
    this.isWheeling = false;
    clearTimeout(this.wheelEndTimer);
    this.wheelEndTimer = null;

    const changed = nextIdx !== this.targetIndex;
    this.targetIndex = nextIdx;

    // Preserve smooth forward momentum into the critically-damped spring with zero overshoot
    // Critically-damped overshoot threshold is v0 > sqrt(STIFFNESS) * |disp|
    const disp = nextIdx - this.position;
    const maxSafeVel = Math.sqrt(STIFFNESS) * Math.abs(disp) * 0.72;
    const desiredVel = Math.abs(this.wheelVelocity) > 0.5 ? Math.abs(this.wheelVelocity) : 4.2;
    this.velocity = Math.sign(disp) * Math.min(desiredVel, maxSafeVel);

    this.wheelLocked = true;
    this.wheelLockDir = dir;
    this.wheelLockTime = now;
    this.wheelLockPeakAbs = absDelta;
    this.wheelLockMinAbs = absDelta;
    this.wheelAccum = 0;
    this.wheelEventCount = 0;

    if (changed) {
      this.callbacks.onSelectTrack?.(nextIdx);
    }
    this._ensureAnimating();
  }

  _measure() {
    const w = this.stageEl.offsetWidth;
    if (w > 40) this.cachedCardWidth = w;
    this._updateSplitLayoutVars();
  }

  _updateSplitLayoutVars() {
    if (window.innerWidth <= 760 || document.body.classList.contains("is-tv")) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardW = this.cachedCardWidth || 280;
    const safeAvailH = Math.max(200, vh - 196);
    const safeHalfW = Math.max(240, vw * 0.44 - 36);
    const maxSplitBoost = Math.max(
      0.16,
      Math.min(0.36, Math.min(safeAvailH, safeHalfW) / Math.max(120, cardW) - 1.0)
    );
    const renderedCoverW = cardW * (1 + maxSplitBoost);
    const targetLyricsW = Math.min(vw * 0.42, 580);
    // Equal horizontal margins: left screen->cover === cover->lyrics === lyrics->right screen
    const gap = Math.max(36, (vw - renderedCoverW - targetLyricsW) / 3);
    const lyricsW = Math.max(280, Math.min(targetLyricsW, vw - renderedCoverW - gap * 3));
    const coverCenterX = gap + renderedCoverW / 2;
    const coverTx = coverCenterX - vw / 2;
    const lyricsLeft = gap * 2 + renderedCoverW;

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--split-cover-tx", `${coverTx.toFixed(1)}px`);
    rootStyle.setProperty("--split-lyrics-left", `${lyricsLeft.toFixed(1)}px`);
    rootStyle.setProperty("--split-lyrics-w", `${lyricsW.toFixed(1)}px`);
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
    this._cancelFlip();
    this._idleSwitchPhase = null;
    this._pendingSlideIndex = null;
    this._holdTuckAt = 0;
    this._returnToIdleAfterSlide = false;
    this._idleHoldUntil = 0;
    this.tracks = tracks.slice();
    const clamped = Math.max(0, Math.min(activeIndex, Math.max(0, this.tracks.length - 1)));
    this.targetIndex = clamped;
    if (immediate) {
      this._resetWheelState(true);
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
    const maxIdx = Math.max(0, this.tracks.length - 1);
    const clamped = Math.max(0, Math.min(activeIndex, maxIdx));
    this.wheelAnchorIndex = Math.max(0, Math.min(this.wheelAnchorIndex, maxIdx));
    if (this.isDragging || this.isWheeling) {
      this.targetIndex = Math.max(0, Math.min(this.targetIndex, maxIdx));
    } else {
      this.targetIndex = clamped;
    }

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

  _cancelFlip() {
    this._flipGen++;
    if (this._flipTimer) {
      clearTimeout(this._flipTimer);
      this._flipTimer = null;
    }
    if (Array.isArray(this._flipAnims) && this._flipAnims.length) {
      for (const anim of this._flipAnims) {
        try {
          anim.cancel();
        } catch {
          // Ignore
        }
      }
      this._flipAnims = [];
    }
    if (this._flipAnim) {
      try {
        this._flipAnim.cancel();
      } catch {
        // Ignore
      }
      this._flipAnim = null;
    }
    if (this._flipRig) {
      this._flipRig.remove();
      this._flipRig = null;
    }
    this._flipHiddenIdx = -1;
    if (this._flipEl) {
      this._flipEl.classList.remove("is-flipping");
      this._flipEl.style.visibility = "";
      this._flipEl.style.filter = "";
      this._flipEl = null;
    }
    for (const obj of this.mounted.values()) {
      obj.el.classList.remove("is-flipping");
      obj.el.style.visibility = "";
      obj.el.style.filter = "";
    }
  }

  _buildFlipFace(className, track, preferredSrc = "") {
    const face = document.createElement("div");
    face.className = `cf-flip-face ${className}`;

    const img = document.createElement("img");
    img.className = "cf-flip-art";
    img.referrerPolicy = "no-referrer";
    img.draggable = false;
    img.decoding = "sync";
    img.alt = `${track?.title || "Track"} by ${track?.artist || "Artist"}`;
    const primary = preferredSrc || track?.thumbnail || track?.thumbnailFallback || "";
    const fallback = track?.thumbnailFallback || "";
    if (primary) {
      applyThumbWithFallback(img, primary, fallback);
    }

    const shade = document.createElement("div");
    shade.className = "cf-flip-shade";

    const sheen = document.createElement("div");
    sheen.className = "cf-flip-sheen";

    face.appendChild(img);
    face.appendChild(shade);
    face.appendChild(sheen);
    return { face, img, shade, sheen };
  }

  _triggerSplitCoverFlip(prevIdx, nextIdx) {
    const nextTrack = this.tracks[nextIdx];
    if (!nextTrack || !this.stageEl) return;

    this._cancelFlip();
    const gen = this._flipGen;
    const dir = nextIdx >= prevIdx ? 1 : -1;

    const oldCardObj = this.mounted.get(prevIdx) || null;
    const oldTrack = this.tracks[prevIdx] || null;
    if (!oldCardObj || !oldTrack || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      this.position = nextIdx;
      this.velocity = 0;
      this.targetIndex = nextIdx;
      this.renderFrame();
      return;
    }

    // Grab the exact currently displayed outgoing art URL before rebinding/moving cards
    const prevDisplayedSrc =
      oldCardObj.artEl?.currentSrc ||
      oldCardObj.artEl?.getAttribute("src") ||
      oldTrack.thumbnail ||
      oldTrack.thumbnailFallback ||
      "";
    if (oldCardObj.artEl) {
      oldCardObj.artEl.style.transform = "";
    }

    // Move carousel model to nextIdx right away while preserving idle-tuck if active
    const preserveIdleTuck = !this.splitLyricsOpen && !this.splitQueueOpen && this.tuckProgress > 0.45;
    this.position = nextIdx;
    this.velocity = 0;
    this.targetIndex = nextIdx;
    if (preserveIdleTuck) {
      this.idleTarget = 1;
      this.tuckTarget = 1;
      this.idleProgress = 1;
      this.tuckProgress = 1;
    }
    this.renderFrame();

    const nextCardObj = this.mounted.get(nextIdx);
    if (!nextCardObj || nextCardObj === oldCardObj) {
      return;
    }
    this._bindCardTrack(nextCardObj, nextTrack, nextIdx);

    const nextDisplayedSrc =
      nextCardObj.artEl?.complete && nextCardObj.artEl?.naturalWidth > 0
        ? nextCardObj.artEl.currentSrc || nextCardObj.artEl.getAttribute("src") || ""
        : "";
    const baseTransform = nextCardObj.el.style.transform || "translate3d(0px, 0px, 0px) scale(1)";

    // Build one double-sided 3D sleeve rig directly inside .carousel-stage (uses its single perspective)
    const rig = document.createElement("div");
    rig.className = "cf-flip-rig";
    rig.style.transform = baseTransform;

    const mover = document.createElement("div");
    mover.className = "cf-flip-mover";

    const front = this._buildFlipFace("is-front", oldTrack, prevDisplayedSrc);
    const back = this._buildFlipFace("is-back", nextTrack, nextDisplayedSrc);

    mover.appendChild(front.face);
    mover.appendChild(back.face);
    rig.appendChild(mover);

    // Hide underlying real cards cleanly so no duplicate shadow or bleed appears behind the turning sleeve
    oldCardObj.el.style.visibility = "hidden";
    oldCardObj.el.classList.add("is-flipping");
    nextCardObj.el.style.visibility = "hidden";
    nextCardObj.el.classList.add("is-flipping");
    this._flipEl = nextCardObj.el;
    this._flipHiddenIdx = prevIdx;
    this._flipRig = rig;
    this.stageEl.appendChild(rig);

    const allowBlur = !document.body.classList.contains("opt-disable-blur");
    const durationMs = 560;
    const easing = "cubic-bezier(0.36, 0.04, 0.16, 1)";

    const startFlipAnimation = () => {
      if (this._flipGen !== gen || !this._flipRig) return;

      // Single continuous 0° -> ±180° rotation: ZERO midpoint JS gap, ZERO velocity kink at 90°
      const moverAnim = mover.animate(
        [
          { transform: "translate3d(0px, 0px, 0px) rotateY(0deg) scale(1)", offset: 0 },
          { transform: `translate3d(0px, 0px, -44px) rotateY(${dir * 90}deg) scale(0.955)`, offset: 0.5 },
          { transform: `translate3d(0px, 0px, 0px) rotateY(${dir * 180}deg) scale(1)`, offset: 1 },
        ],
        { duration: durationMs, easing, fill: "forwards" }
      );

      // Keep blur strictly inside each face's <img> (NEVER on preserve-3d mover, which flattens 3D!)
      const anims = [moverAnim];
      if (allowBlur) {
        const blurFrames = [
          { filter: "blur(0px)", transform: "scale(1)", offset: 0 },
          { filter: "blur(3.2px)", transform: "scale(1.045)", offset: 0.48 },
          { filter: "blur(3.2px)", transform: "scale(1.045)", offset: 0.52 },
          { filter: "blur(0px)", transform: "scale(1)", offset: 1 },
        ];
        anims.push(front.img.animate(blurFrames, { duration: durationMs, easing, fill: "forwards" }));
        anims.push(back.img.animate(blurFrames, { duration: durationMs, easing, fill: "forwards" }));
      }

      // GPU-only studio lighting: front darkens into edge-on turn, back emerges from shadow to full brightness
      anims.push(
        front.shade.animate(
          [
            { opacity: 0, offset: 0 },
            { opacity: 0.42, offset: 0.5 },
            { opacity: 0.42, offset: 1 },
          ],
          { duration: durationMs, easing, fill: "forwards" }
        )
      );
      anims.push(
        back.shade.animate(
          [
            { opacity: 0.42, offset: 0 },
            { opacity: 0.42, offset: 0.5 },
            { opacity: 0, offset: 1 },
          ],
          { duration: durationMs, easing, fill: "forwards" }
        )
      );

      // Subtle glass specular sweep across turning sleeve
      const sheenShift = dir > 0 ? "-38%" : "38%";
      const sheenEnd = dir > 0 ? "38%" : "-38%";
      anims.push(
        front.sheen.animate(
          [
            { opacity: 0, transform: `translate3d(${sheenShift}, 0, 0)`, offset: 0 },
            { opacity: 0.24, transform: "translate3d(0%, 0, 0)", offset: 0.34 },
            { opacity: 0, transform: `translate3d(${sheenEnd}, 0, 0)`, offset: 0.55 },
            { opacity: 0, transform: `translate3d(${sheenEnd}, 0, 0)`, offset: 1 },
          ],
          { duration: durationMs, easing, fill: "forwards" }
        )
      );
      anims.push(
        back.sheen.animate(
          [
            { opacity: 0, transform: `translate3d(${sheenShift}, 0, 0)`, offset: 0 },
            { opacity: 0, transform: `translate3d(${sheenShift}, 0, 0)`, offset: 0.45 },
            { opacity: 0.22, transform: "translate3d(0%, 0, 0)", offset: 0.68 },
            { opacity: 0, transform: `translate3d(${sheenEnd}, 0, 0)`, offset: 1 },
          ],
          { duration: durationMs, easing, fill: "forwards" }
        )
      );

      // Lock all tracks to the exact same start clock so blur, shade, and rotation stay frame-locked
      for (const a of anims) {
        a.currentTime = 0;
      }

      this._flipAnim = moverAnim;
      this._flipAnims = anims;

      const finish = () => {
        if (this._flipGen !== gen) return;
        if (this._flipTimer) {
          clearTimeout(this._flipTimer);
          this._flipTimer = null;
        }
        // Reveal live card BEFORE removing rig so zero blank frame ever flashes
        const liveNext = this.mounted.get(nextIdx);
        if (liveNext) {
          liveNext.el.style.visibility = "";
          liveNext.el.classList.remove("is-flipping");
        }
        const liveOld = this.mounted.get(prevIdx);
        if (liveOld) {
          liveOld.el.style.visibility = "";
          liveOld.el.classList.remove("is-flipping");
        }
        for (const a of this._flipAnims) {
          try {
            a.cancel();
          } catch {
            // Ignore
          }
        }
        this._flipAnims = [];
        this._flipAnim = null;
        if (this._flipRig) {
          this._flipRig.remove();
          this._flipRig = null;
        }
        this._flipHiddenIdx = -1;
        this._flipEl = null;
        this.renderFrame();
      };

      moverAnim.onfinish = finish;
      this._flipTimer = setTimeout(finish, durationMs + 70);
    };

    // If incoming cover is already cached/decoded, flip immediately on frame 0; otherwise wait up to 90ms
    if (back.img.complete && back.img.naturalWidth > 0) {
      startFlipAnimation();
    } else if (typeof back.img.decode === "function") {
      let started = false;
      const launch = () => {
        if (started) return;
        started = true;
        startFlipAnimation();
      };
      back.img.decode().then(launch, launch);
      setTimeout(launch, 90);
    } else {
      startFlipAnimation();
    }
  }

  setActiveIndex(index, immediate = false, opts = {}) {
    if (!this.tracks.length) return;
    if (!immediate) this.wakeFanIfPending();
    const prevIdx = this.targetIndex;
    const clamped = Math.max(0, Math.min(index, this.tracks.length - 1));
    if (immediate || clamped !== this.targetIndex) {
      this._resetWheelState(immediate);
    }
    const shouldFlip =
      this.splitLyricsOpen ||
      this.splitQueueOpen ||
      this.splitTarget > 0.5;
    if (!immediate && shouldFlip && clamped !== prevIdx) {
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      this._triggerSplitCoverFlip(prevIdx, clamped);
      return;
    }
    if (immediate) {
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      this.targetIndex = clamped;
      this.position = clamped;
      this.velocity = 0;
      this._ensureAnimating();
      return;
    }
    // Continuous keyboard skip while already sliding or during the post-slide settle hold:
    // keep cards cleanly fanned out and slide straight to the new track (zero zoom/tuck flicker).
    if (
      !shouldFlip &&
      (this._idleSwitchPhase === "slideBack" || this._idleSwitchPhase === "holdBeforeIdle")
    ) {
      this.targetIndex = clamped;
      this.idleTarget = 0;
      this.tuckTarget = 0;
      this._idleHoldUntil = 0;
      this._returnToIdleAfterSlide = Boolean(opts?.returnToIdle);
      this._idleSwitchPhase = this._returnToIdleAfterSlide ? "slideBack" : null;
      this._ensureAnimating();
      return;
    }
    // 3-stage idle track switch (handles fully tucked, mid-animation, AND frame-0 re-hide):
    // 1) Zoom active card back to normal size (hold side cards right where they are — never yank inward)
    // 2) Fan out side cards smoothly
    // 3) Slide carousel cleanly to the next/prev card (if returnToIdle, brief settle hold then re-hide)
    const hidingActive =
      this.idleProgress > 0.05 ||
      this.tuckProgress > 0.05 ||
      this.idleTarget === 1 ||
      this.tuckTarget === 1;
    if (!shouldFlip && (this._idleSwitchPhase !== null || (clamped !== prevIdx && hidingActive))) {
      this._returnToIdleAfterSlide = Boolean(opts?.returnToIdle);
      // Frame-0 re-hide (still practically flat & fanned out): skip zoomOut/untuck and slide cleanly
      if (this._idleSwitchPhase === null && this.idleProgress <= 0.05 && this.tuckProgress <= 0.05) {
        document.body.classList.remove("is-idle-focus");
        this.idleTarget = 0;
        this.tuckTarget = 0;
        if (this.idleVelocity > 0) this.idleVelocity *= 0.2;
        if (this.tuckVelocity > 0) this.tuckVelocity *= 0.2;
        this.targetIndex = clamped;
        this._idleSwitchPhase = this._returnToIdleAfterSlide ? "slideBack" : null;
        this._idleHoldUntil = 0;
        this._ensureAnimating();
        return;
      }
      this._pendingSlideIndex = clamped;
      if (this._idleSwitchPhase === null) {
        this._idleSwitchPhase = this.idleProgress > 0.05 ? "zoomOut" : "untuck";
        document.body.classList.remove("is-idle-focus");
        this.idleTarget = 0;
        if (this.idleVelocity > 0) this.idleVelocity *= 0.2;
        if (this._idleSwitchPhase === "zoomOut") {
          this._holdTuckAt = Math.max(0, Math.min(1, this.tuckProgress));
          this.tuckTarget = this._holdTuckAt;
          if (this.tuckVelocity > 0) this.tuckVelocity *= 0.2;
        } else {
          this._holdTuckAt = 0;
          this.tuckTarget = 0;
          if (this.tuckVelocity > 0) this.tuckVelocity *= 0.2;
        }
      }
      this._ensureAnimating();
      return;
    }
    this.targetIndex = clamped;
    this._ensureAnimating();
  }

  setSplitLyrics(enabled) {
    this.splitLyricsOpen = Boolean(enabled);
    if (this.splitLyricsOpen) {
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      this._measure();
      if (this._fanDelayTimer !== null) {
        this.cancelFan();
        this.fanProgress = 1;
      }
    }
    this._updateSplitState();
  }

  setSplitQueue(enabled) {
    this.splitQueueOpen = Boolean(enabled);
    if (this.splitQueueOpen) {
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      if (this._fanDelayTimer !== null) {
        this.cancelFan();
        this.fanProgress = 1;
      }
    }
    this._updateSplitState();
  }

  _updateSplitState() {
    const nextTarget = this.splitLyricsOpen || this.splitQueueOpen ? 1 : 0;
    const isDesktop =
      !document.body.classList.contains("is-mobile") &&
      !document.body.classList.contains("is-tv") &&
      window.innerWidth > 760;

    if (nextTarget === 1) {
      // Always keep cards tucked when entering Lyrics or Queue (never re-fan if already idle-hidden).
      this.tuckTarget = 1;
      if (!isDesktop || this.tuckProgress >= SPLIT_SLIDE_TUCK_THRESHOLD) {
        this.splitTarget = 1;
        this._setSplitSliding(true);
      } else {
        this.splitTarget = 0;
        this._setSplitSliding(false);
      }
    } else {
      // Close panel and slide cover back to center FIRST; untuck waits until splitProgress <= threshold.
      this.splitTarget = 0;
      this._setSplitSliding(false);
      if (!isDesktop || this.splitProgress <= SPLIT_UNTUCK_SLIDE_THRESHOLD) {
        this.tuckTarget = this.idleTarget;
      } else {
        this.tuckTarget = 1;
      }
    }
    this._ensureAnimating();
  }

  setPaused(paused, immediate = false) {
    const nextTarget = paused ? 1 : 0;
    if (
      !immediate &&
      this.pauseTarget === nextTarget &&
      Math.abs(this.pauseProgress - nextTarget) <= 0.0006 &&
      Math.abs(this.pauseVelocity) <= 0.0006
    ) {
      return;
    }
    this.pauseTarget = nextTarget;
    if (immediate) {
      this.pauseProgress = this.pauseTarget;
      this.pauseVelocity = 0;
      this.renderFrame();
      return;
    }
    this._ensureAnimating();
  }

  setIdleFocus(enabled, immediate = false) {
    const nextTarget = enabled ? 1 : 0;
    if (enabled) {
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
    } else {
      // Explicit wake (pointer/click/wheel) cancels any pending keyboard re-hide
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      if (this._idleSwitchPhase === "slideBack" || this._idleSwitchPhase === "holdBeforeIdle") {
        this._idleSwitchPhase = null;
      }
    }
    document.body.classList.toggle("is-idle-focus", Boolean(enabled));
    const splitActive = this.splitLyricsOpen || this.splitQueueOpen;
    // Hold side cards at their current tuck position during Stage 1 ("zoomOut") so wakeCoverNeighbors()
    // neither collapses the sequence nor yanks partially-tucked cards inward.
    const holdTuckForZoomOut = !enabled && !immediate && !splitActive && this._idleSwitchPhase === "zoomOut";
    const nextTuckTarget = splitActive || nextTarget === 1
      ? 1
      : holdTuckForZoomOut
        ? this._holdTuckAt
        : this.splitProgress > SPLIT_UNTUCK_SLIDE_THRESHOLD
          ? 1
          : 0;
    if (
      !immediate &&
      this.idleTarget === nextTarget &&
      this.tuckTarget === nextTuckTarget &&
      Math.abs(this.idleProgress - nextTarget) <= 0.0006 &&
      Math.abs(this.idleVelocity) <= 0.0006 &&
      Math.abs(this.tuckProgress - nextTuckTarget) <= 0.0006 &&
      Math.abs(this.tuckVelocity) <= 0.0006
    ) {
      return;
    }
    this.idleTarget = nextTarget;
    this.tuckTarget = nextTuckTarget;
    if (immediate) {
      this.idleProgress = this.idleTarget;
      this.idleVelocity = 0;
      this.tuckProgress = this.tuckTarget;
      this.tuckVelocity = 0;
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
      this._idleSwitchPhase = null;
      this._pendingSlideIndex = null;
      this._holdTuckAt = 0;
      this._returnToIdleAfterSlide = false;
      this._idleHoldUntil = 0;
      this.wakeFanIfPending();
      this._resetWheelState(true);
      this._measure();
      this.isDragging = true;
      // Capture clicked card BEFORE setPointerCapture redirects pointerup's e.target to viewportEl!
      this.pointerDownCard = e.target.closest?.(".cf-card") || null;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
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
      const dy = e.clientY - (this.dragStartY || 0);
      if (
        document.body.classList.contains("is-mobile") &&
        this.movedDistance < 12 &&
        Math.abs(dy) > 14 &&
        Math.abs(dy) > Math.abs(dx) * 1.35
      ) {
        // Yield vertical pull-down gesture to Now Playing sheet dismiss and restore cover position
        this.isDragging = false;
        this.position = this.dragStartPos;
        this.renderFrame();
        this.stageEl.classList.remove("is-dragging");
        try {
          this.viewportEl.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
        return;
      }
      if (
        document.body.classList.contains("is-mobile") &&
        this.movedDistance < 10 &&
        Math.abs(dx) < 10
      ) {
        return;
      }
      this.movedDistance = Math.max(this.movedDistance, Math.abs(dx));

      const dragScale = this.cachedCardWidth * 0.78;
      let nextPos = this.dragStartPos - dx / dragScale;

      const maxIdx = Math.max(0, this.tracks.length - 1);
      if (nextPos < 0) nextPos *= 0.35;
      else if (nextPos > maxIdx) nextPos = maxIdx + (nextPos - maxIdx) * 0.35;

      const stepDx = e.clientX - this.lastDragX;
      const instVel = -(stepDx / dragScale) / dt;
      this.dragVelocity =
        this.movedDistance < 4 ? instVel : this.dragVelocity * 0.45 + instVel * 0.55;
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

      if (this.movedDistance < 10) {
        const cardEl =
          this.pointerDownCard ||
          e.target.closest?.(".cf-card") ||
          document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".cf-card");
        this.pointerDownCard = null;
        if (cardEl && !cardEl.classList.contains("is-split-hidden")) {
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
      this.pointerDownCard = null;
      if (performance.now() - this.lastDragTime > 80) {
        this.dragVelocity = 0;
      }
      const projected = this.position + Math.max(-1.8, Math.min(1.8, this.dragVelocity * 0.16));
      const snapped = Math.max(0, Math.min(maxIdx, Math.round(projected)));
      const changed = snapped !== this.targetIndex;
      this.targetIndex = snapped;
      const disp = snapped - this.position;
      const maxSafeVel = Math.sqrt(STIFFNESS) * Math.abs(disp) * 0.72;
      const rawVel = this.dragVelocity * 0.35;
      this.velocity =
        disp === 0 || Math.sign(disp) !== Math.sign(rawVel)
          ? 0
          : Math.sign(rawVel) * Math.min(Math.abs(rawVel), maxSafeVel);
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
        if (!this.tracks.length || this.splitTarget > 0.5 || this.isDragging) return;
        this._idleSwitchPhase = null;
        this._pendingSlideIndex = null;
        this._holdTuckAt = 0;
        this._returnToIdleAfterSlide = false;
        this._idleHoldUntil = 0;
        this.wakeFanIfPending();

        const now = performance.now();
        const dtMs = this.wheelLastTime ? now - this.wheelLastTime : 999;

        const absX = Math.abs(e.deltaX);
        const absY = Math.abs(e.deltaY);
        if (dtMs > 120) {
          this.wheelAxis = null;
        }
        if (!this.wheelAxis) {
          this.wheelAxis = absX > absY ? "x" : "y";
        } else if (this.wheelAxis === "x" && absY >= 8 && absY > absX * 2.5) {
          this.wheelAxis = "y";
        } else if (this.wheelAxis === "y" && absX >= 8 && absX > absY * 2.5) {
          this.wheelAxis = "x";
        }

        const rawDelta = this.wheelAxis === "x" ? e.deltaX : e.deltaY;
        const modeScale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1;
        const delta = rawDelta * modeScale;
        const absDelta = Math.abs(delta);

        if (absDelta < 0.5) {
          if (this.isWheeling || this.wheelLocked) {
            e.preventDefault();
          }
          return;
        }

        e.preventDefault();
        this.wheelLastTime = now;

        const maxIdx = Math.max(0, this.tracks.length - 1);

        if (this.wheelLocked) {
          const sinceLock = now - this.wheelLockTime;
          const sign = Math.sign(delta);
          const isNewGap = dtMs > WHEEL_GAP_RESET_MS;
          const isReversal = sign !== this.wheelLockDir;
          const isDiscreteTick = e.deltaMode !== 0 || (dtMs >= 45 && absDelta >= 12);
          const isAccelSpike =
            sinceLock >= WHEEL_INERTIA_GRACE_MS &&
            absDelta > this.wheelLockMinAbs * 1.55 + 4 &&
            absDelta >= 8;
          const isSustainedPush =
            sinceLock >= 220 &&
            absDelta >= this.wheelLockPeakAbs * 0.88 &&
            absDelta >= 10;

          if (isNewGap || isReversal || isDiscreteTick || isAccelSpike || isSustainedPush) {
            this.wheelLocked = false;
          } else {
            if (sinceLock < WHEEL_INERTIA_GRACE_MS) {
              this.wheelLockPeakAbs = Math.max(this.wheelLockPeakAbs, absDelta);
              this.wheelLockMinAbs = absDelta;
            } else {
              this.wheelLockMinAbs = Math.min(this.wheelLockMinAbs, absDelta);
            }
            return;
          }
        }

        if (!this.isWheeling) {
          this.isWheeling = true;
          this.wheelAnchorIndex = this.targetIndex;
          this.wheelAccum = 0;
          this.wheelEventCount = 0;
          this.wheelVelocity = 0;
        }

        this.wheelAccum += delta;
        this.wheelEventCount += 1;

        const stepCards = delta / WHEEL_PX_PER_CARD;
        const instVel =
          dtMs < 80
            ? stepCards / Math.max(0.008, dtMs / 1000)
            : Math.sign(delta) * 4.0;
        this.wheelVelocity =
          this.wheelEventCount === 1
            ? instVel
            : this.wheelVelocity * 0.5 + instVel * 0.5;

        // Cap per-event visual jump so discrete wheel clicks glide instead of teleporting
        const visualStep = Math.max(-0.26, Math.min(0.26, stepCards));
        let nextPos = this.position + visualStep;
        if (nextPos < 0) {
          nextPos = Math.max(
            -0.24,
            this.position < 0 ? this.position + visualStep * 0.3 : nextPos * 0.3
          );
        } else if (nextPos > maxIdx) {
          nextPos = Math.min(
            maxIdx + 0.24,
            this.position > maxIdx
              ? this.position + visualStep * 0.3
              : maxIdx + (nextPos - maxIdx) * 0.3
          );
        }
        nextPos = Math.max(
          this.wheelAnchorIndex - 0.65,
          Math.min(this.wheelAnchorIndex + 0.65, nextPos)
        );
        this.position = nextPos;
        this.velocity = 0;
        this.renderFrame();

        const dir = Math.sign(this.wheelAccum);
        const atEdge =
          (this.wheelAnchorIndex <= 0 && dir < 0) ||
          (this.wheelAnchorIndex >= maxIdx && dir > 0);
        if (!atEdge && Math.abs(this.wheelAccum) >= WHEEL_COMMIT_PX) {
          const nextIdx = Math.max(0, Math.min(maxIdx, this.wheelAnchorIndex + dir));
          this._commitWheelStep(nextIdx, now, absDelta, dir);
          return;
        }

        clearTimeout(this.wheelEndTimer);
        this.wheelEndTimer = setTimeout(() => {
          this.wheelEndTimer = null;
          if (!this.isWheeling) return;
          this.isWheeling = false;

          const endDir = Math.sign(this.wheelAccum);
          const dispFromAnchor = this.position - this.wheelAnchorIndex;
          const isIsolatedMouseTick =
            this.wheelEventCount <= 2 && Math.abs(this.wheelAccum) >= 14;
          const isGentleSwipe =
            Math.abs(this.wheelAccum) >= WHEEL_END_SNAP_PX &&
            Math.sign(dispFromAnchor) === endDir &&
            Math.abs(dispFromAnchor) >= 0.16;

          let snapped = this.wheelAnchorIndex;
          if (endDir !== 0 && (isIsolatedMouseTick || isGentleSwipe)) {
            snapped = Math.max(0, Math.min(maxIdx, this.wheelAnchorIndex + endDir));
          }

          const changed = snapped !== this.targetIndex;
          this.targetIndex = snapped;
          if (changed) {
            const disp = snapped - this.position;
            const maxSafeVel = Math.sqrt(STIFFNESS) * Math.abs(disp) * 0.72;
            const desiredVel =
              Math.abs(this.wheelVelocity) > 0.5 ? Math.abs(this.wheelVelocity) : 4.2;
            this.velocity = Math.sign(disp) * Math.min(desiredVel, maxSafeVel);
          }
          this.wheelAccum = 0;
          this.wheelEventCount = 0;
          this.wheelVelocity = 0;
          if (changed) {
            this.callbacks.onSelectTrack?.(snapped);
          }
          this._ensureAnimating();
        }, WHEEL_END_DELAY_MS);
      },
      { passive: false }
    );
  }

  _ensureAnimating() {
    if (this.rafId !== null) return;
    this.lastFrameTime = performance.now();
    const tick = (now) => {
      const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;
      const steps = Math.ceil(rawDt / MAX_PHYSICS_STEP);
      const dt = rawDt / steps;

      let keepRunning = this.isDragging || this.isWheeling;

      const splitActive = this.splitLyricsOpen || this.splitQueueOpen;
      const isDesktopSplit =
        !document.body.classList.contains("is-mobile") &&
        !document.body.classList.contains("is-tv") &&
        window.innerWidth > 760;

      for (let s = 0; s < steps; s++) {
        if (!this.isDragging && !this.isWheeling) {
          const disp = this.position - this.targetIndex;
          const force = -STIFFNESS * disp - DAMPING * this.velocity;
          this.velocity += force * dt;
          this.position += this.velocity * dt;

          if (Math.abs(disp) <= 0.0005 && Math.abs(this.velocity) <= 0.0005) {
            this.position = this.targetIndex;
            this.velocity = 0;
          }
        }

        // Update chained tuck ↔ slide targets on every substep
        if (splitActive) {
          this.tuckTarget = 1;
          if (!isDesktopSplit || this.tuckProgress >= SPLIT_SLIDE_TUCK_THRESHOLD) {
            this.splitTarget = 1;
          } else {
            this.splitTarget = 0;
          }
        } else if (this._idleSwitchPhase === "zoomOut") {
          this.splitTarget = 0;
          this.idleTarget = 0;
          this.tuckTarget = this._holdTuckAt;
          if (this.idleProgress <= 0.08) {
            this._idleSwitchPhase = "untuck";
            this._holdTuckAt = 0;
            this.tuckTarget = 0;
          }
        } else if (this._idleSwitchPhase === "untuck") {
          this.splitTarget = 0;
          this.idleTarget = 0;
          this.tuckTarget = 0;
          if (this.idleVelocity > 0) this.idleVelocity *= 0.2;
          if (this.tuckProgress <= 0.06) {
            const dest = this._pendingSlideIndex;
            this._idleSwitchPhase = null;
            this._pendingSlideIndex = null;
            this._holdTuckAt = 0;
            if (Number.isInteger(dest)) {
              this.targetIndex = dest;
            }
            if (this._returnToIdleAfterSlide) {
              this._idleSwitchPhase = "slideBack";
              this._idleHoldUntil = 0;
            }
          }
        } else if (this._idleSwitchPhase === "slideBack") {
          this.splitTarget = 0;
          this.idleTarget = 0;
          this.tuckTarget = 0;
          if (
            Math.abs(this.position - this.targetIndex) <= 0.04 &&
            Math.abs(this.velocity) <= 0.14
          ) {
            this._idleSwitchPhase = "holdBeforeIdle";
            this._idleHoldUntil = now + 550;
          }
        } else if (this._idleSwitchPhase === "holdBeforeIdle") {
          this.splitTarget = 0;
          this.idleTarget = 0;
          this.tuckTarget = 0;
          if (now >= this._idleHoldUntil) {
            this._idleSwitchPhase = null;
            this._returnToIdleAfterSlide = false;
            this._idleHoldUntil = 0;
            this.idleTarget = 1;
            this.tuckTarget = 1;
            document.body.classList.add("is-idle-focus");
          }
        } else {
          this.splitTarget = 0;
          this.tuckTarget =
            this.idleTarget === 1 || (isDesktopSplit && this.splitProgress > SPLIT_UNTUCK_SLIDE_THRESHOLD)
              ? 1
              : 0;
        }

        const tDisp = this.tuckProgress - this.tuckTarget;
        const tWakeOrHold = this.tuckTarget === 0 || this._idleSwitchPhase === "zoomOut";
        const tK = tWakeOrHold
          ? TUCK_WAKE_STIFFNESS
          : splitActive
            ? TUCK_SPLIT_STIFFNESS
            : TUCK_IDLE_STIFFNESS;
        const tD = tWakeOrHold
          ? TUCK_WAKE_DAMPING
          : splitActive
            ? TUCK_SPLIT_DAMPING
            : TUCK_IDLE_DAMPING;
        const tForce = -tK * tDisp - tD * this.tuckVelocity;
        this.tuckVelocity += tForce * dt;
        this.tuckProgress += this.tuckVelocity * dt;
        if (Math.abs(tDisp) <= 0.0006 && Math.abs(this.tuckVelocity) <= 0.0006) {
          this.tuckProgress = this.tuckTarget;
          this.tuckVelocity = 0;
        }

        const sDisp = this.splitProgress - this.splitTarget;
        const sForce = -SPLIT_STIFFNESS * sDisp - SPLIT_DAMPING * this.splitVelocity;
        this.splitVelocity += sForce * dt;
        this.splitProgress += this.splitVelocity * dt;
        if (Math.abs(sDisp) <= 0.0006 && Math.abs(this.splitVelocity) <= 0.0006) {
          this.splitProgress = this.splitTarget;
          this.splitVelocity = 0;
        }

        const pDisp = this.pauseProgress - this.pauseTarget;
        const pForce = -PAUSE_STIFFNESS * pDisp - PAUSE_DAMPING * this.pauseVelocity;
        this.pauseVelocity += pForce * dt;
        this.pauseProgress += this.pauseVelocity * dt;
        if (Math.abs(pDisp) <= 0.0006 && Math.abs(this.pauseVelocity) <= 0.0006) {
          this.pauseProgress = this.pauseTarget;
          this.pauseVelocity = 0;
        }

        const iDisp = this.idleProgress - this.idleTarget;
        const iK = this.idleTarget === 0 ? IDLE_WAKE_STIFFNESS : IDLE_STIFFNESS;
        const iD = this.idleTarget === 0 ? IDLE_WAKE_DAMPING : IDLE_DAMPING;
        const iForce = -iK * iDisp - iD * this.idleVelocity;
        this.idleVelocity += iForce * dt;
        this.idleProgress += this.idleVelocity * dt;
        if (Math.abs(iDisp) <= 0.0006 && Math.abs(this.idleVelocity) <= 0.0006) {
          this.idleProgress = this.idleTarget;
          this.idleVelocity = 0;
        }
      }

      // Sync CSS slide & panel reveal immediately when tuck threshold is crossed
      this._setSplitSliding(Boolean(this.splitTarget === 1));

      if (
        (!this.isDragging &&
          !this.isWheeling &&
          (Math.abs(this.position - this.targetIndex) > 0.0005 || Math.abs(this.velocity) > 0.0005)) ||
        Math.abs(this.splitProgress - this.splitTarget) > 0.0006 ||
        Math.abs(this.splitVelocity) > 0.0006 ||
        Math.abs(this.tuckProgress - this.tuckTarget) > 0.0006 ||
        Math.abs(this.tuckVelocity) > 0.0006 ||
        Math.abs(this.pauseProgress - this.pauseTarget) > 0.0006 ||
        Math.abs(this.pauseVelocity) > 0.0006 ||
        Math.abs(this.idleProgress - this.idleTarget) > 0.0006 ||
        Math.abs(this.idleVelocity) > 0.0006 ||
        this._idleSwitchPhase !== null ||
        (splitActive && this.splitTarget === 0) ||
        (!splitActive && this.idleTarget === 0 && this.tuckTarget === 1)
      ) {
        keepRunning = true;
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

    // Recycle out-of-window cards (keep active flip card alive until midpoint finishes)
    for (const [idx, cardObj] of this.mounted.entries()) {
      if (idx < minIdx || idx > maxIdx) {
        if (this._flipEl && cardObj.el === this._flipEl) continue;
        cardObj.el.style.display = "none";
        this.freePool.push(cardObj);
        this.mounted.delete(idx);
      }
    }

    const cardWidth = this.cachedCardWidth;
    const sp = Math.max(0, Math.min(1, this.splitProgress));
    const pp = Math.max(0, Math.min(1, this.pauseProgress));
    const ip = Math.max(0, Math.min(1, this.idleProgress)) * (1 - sp);
    const tk = Math.max(0, Math.min(1, this.tuckProgress));
    // Compute safe maximum zoom so enlarged cover fills generously without clipping bars or right panel
    const safeAvailH = Math.max(200, window.innerHeight - 196);
    const maxIdleBoost = Math.max(0.08, Math.min(0.32, safeAvailH / Math.max(120, cardWidth) - 1.0));
    const safeHalfW = Math.max(240, window.innerWidth * 0.44 - 36);
    const maxSplitBoost = Math.max(
      0.16,
      Math.min(0.36, Math.min(safeAvailH, safeHalfW) / Math.max(120, cardWidth) - 1.0)
    );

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

      // Strictly non-intersecting convex arc (prevents rotated planes slicing/ghosting in WebKit)
      let tx =
        sign *
        cardWidth *
        (0.76 * Math.min(abs, 1) +
          0.48 * Math.max(0, Math.min(abs - 1, 1)) +
          0.28 * Math.max(0, abs - 2));
      let tz = -135 * Math.pow(abs, 1.3);
      let rotY = sign * 14 * Math.tanh(abs * 1.1);
      let scale = Math.max(0.56, 1 - 0.15 * abs);
      let opacity = abs <= 2.15 ? 1 : Math.max(0, 1 - (abs - 2.15) / 0.85);
      const dimOpacity = Math.min(abs * 0.15 + pp * 0.1 * Math.min(abs, 1), 0.48);

      // Pure scale recession on pause (no negative Z push that could push center behind neighbors)
      if (pp > 0.001) {
        const centerWeight = Math.max(0, 1 - abs);
        scale *= 1 - 0.115 * pp * centerWeight;
      }

      const tBlend = Math.max(0, Math.min(1, abs / 0.75));
      const sideBlend = tBlend * tBlend * (3 - 2 * tBlend);
      const centerBlend = 1 - sideBlend;

      // Center cover scale: smoothly blends idle zoom → split zoom with zero pop
      if (sp > 0.001) {
        scale *= 1 + maxSplitBoost * centerBlend * sp;
      }
      if (ip > 0.001) {
        scale *= 1 + maxIdleBoost * centerBlend * ip;
      }

      // Unified side-card tuck (Lyrics, Queue, AND 6s Idle):
      // Slide & tuck prev/next covers neatly behind active album; never re-fan on idle→split!
      if (tk > 0.001) {
        scale *= 1 - 0.14 * sideBlend * tk;
        tx *= 1 - sideBlend * tk;
        rotY *= 1 - sideBlend * tk;
        tz -= 95 * sideBlend * tk;
        // Single continuous smoothstep fade curve of `tk` ONLY (zero opacity pop on target reversal)
        const fadeU = Math.max(0, Math.min(1, (tk - 0.74) / 0.26));
        opacity *= 1 - sideBlend * (fadeU * fadeU * (3 - 2 * fadeU));
      }

      const isFlipping = Boolean(this._flipEl && cardObj.el === this._flipEl);
      const isFlipHidden = Boolean(this._flipRig && (isFlipping || idx === this._flipHiddenIdx));
      const isActive = idx === this.targetIndex;
      if (!isFlipping && !isActive && this.fanProgress < 0.999) {
        const fp = Math.max(0, Math.min(1, this.fanProgress));
        tx *= 0.42 + 0.58 * fp;
        scale *= 0.92 + 0.08 * fp;
        opacity *= fp;
      }
      cardObj.el.classList.toggle("is-active", isActive);
      cardObj.el.classList.toggle("is-hero-hidden", Boolean(isActive && this.heroHidden));
      cardObj.el.classList.toggle(
        "is-split-hidden",
        !isFlipping && ((sp > 0.25 && abs >= 0.35) || (tk > 0.86 && abs >= 0.35))
      );
      if (isFlipHidden) {
        cardObj.el.style.visibility = "hidden";
      }
      if (isFlipping) continue;
      cardObj.el.style.zIndex = String(Math.round(1000 - abs * 100));
      cardObj.el.style.opacity = opacity.toFixed(3);
      cardObj.el.style.transform = `translate3d(${tx.toFixed(2)}px, 0px, ${tz.toFixed(2)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      cardObj.dimEl.style.opacity = dimOpacity.toFixed(3);
    }
  }
}
