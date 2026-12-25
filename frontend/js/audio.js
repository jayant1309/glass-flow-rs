import { getStreamUrl } from "./api.js";
import { EQ_FREQUENCIES } from "./settings.js";

export class AudioEngine {
  constructor(audioEl, callbacks = {}) {
    const spareEl = document.createElement("audio");
    spareEl.id = "audio-el-b";
    spareEl.preload = "none";
    spareEl.hidden = true;
    audioEl.parentNode?.insertBefore(spareEl, audioEl.nextSibling);

    this.decks = [audioEl, spareEl];
    this.activeDeck = 0;
    this.deckGains = [null, null];
    this.callbacks = callbacks;

    this.audioCtx = null;
    this.analyser = null;
    this.preampNode = null;
    this.eqNodes = [];
    this.outputNode = null;
    this.monoGains = null;
    this.freqData = null;
    this.sourceConnected = false;
    this.userUnlocked = false;
    this.mobileAnalyserAllowed = false;
    this._unlockCleanup = null;

    this.dspSettings = {
      eqEnabled: false,
      eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      preampDb: 0,
      monoAudio: false,
      playbackSpeed: 1.0,
      preservePitch: true,
      exponentialVolume: true,
    };
    this.linearVolume = 0.85;
    this._fadeRaf = null;
    this._crossfadeTimer = null;
    this._pendingFadeInMs = 0;

    this.currentTrack = null;
    this.currentQuality = "high";
    this.refreshAttempted = false;
    this.mediumFallbackAttempted = false;
    this.lowFallbackAttempted = false;
    this.pendingSeekTime = 0;
    this._preloadedKey = "";

    this._deviceChangeHandler = null;
    this._installGestureUnlock();
    this._bindDeviceChangeRecovery();
    this._bindEvents();
  }

  get el() {
    return this.decks[this.activeDeck];
  }

  get _spareDeckIndex() {
    return this.activeDeck === 0 ? 1 : 0;
  }

  get _spareEl() {
    return this.decks[this._spareDeckIndex];
  }

  _installGestureUnlock() {
    const unlock = () => {
      this.userUnlocked = true;
      // Always keep direct <audio> playback on Android WebView so AudioContext suspension
      // or CORS never silences playback.
      if (document.body.classList.contains("is-mobile")) return;
      const ready = this.ensureAnalyser(true);
      if (ready && this.audioCtx && this.audioCtx.state === "running") {
        this._unlockCleanup?.();
        this._unlockCleanup = null;
      }
    };
    window.addEventListener("pointerdown", unlock, { capture: true, passive: true });
    window.addEventListener("keydown", unlock, { capture: true, passive: true });
    this._unlockCleanup = () => {
      window.removeEventListener("pointerdown", unlock, { capture: true });
      window.removeEventListener("keydown", unlock, { capture: true });
    };
  }

  enableMobileAnalyser() {
    // Keep direct <audio> on mobile WebView for reliable playback; visualizer uses smooth fallback motion.
    return false;
  }

  _bindDeviceChangeRecovery() {
    if (document.body.classList.contains("is-mobile")) return;
    const recover = () => {
      if (!this.sourceConnected || !this.audioCtx || this.audioCtx.state === "closed") return;
      if (this.audioCtx.state !== "running") {
        this.audioCtx.resume().catch(() => {});
      }
      this._applyInstantGain(this._effectiveTargetGain());
      this._syncDspNodes();
    };
    this._deviceChangeHandler = recover;
    try {
      navigator.mediaDevices?.addEventListener?.("devicechange", recover);
    } catch {
      // Ignore unsupported mediaDevices
    }
  }

  _bindEvents() {
    const emit = (name, payload) => {
      if (typeof this.callbacks[name] === "function") {
        this.callbacks[name](payload);
      }
    };

    this.decks.forEach((deck, deckIdx) => {
      deck.addEventListener("loadedmetadata", () => {
        if (deckIdx !== this.activeDeck) return;
        if (this.pendingSeekTime > 0) {
          const target = this.pendingSeekTime;
          this.pendingSeekTime = 0;
          this.seek(target);
        }
      });

      deck.addEventListener("play", () => {
        if (deckIdx !== this.activeDeck) return;
        if (this.userUnlocked) this.ensureAnalyser(true);
        emit("onPlayState", true);
        emit("onVisualWake");
      });
      deck.addEventListener("pause", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onPlayState", false);
        emit("onVisualWake");
      });
      deck.addEventListener("ended", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onEnded");
      });
      deck.addEventListener("waiting", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onLoading", true);
      });
      deck.addEventListener("loadstart", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onLoading", true);
      });
      deck.addEventListener("canplay", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onLoading", false);
      });
      deck.addEventListener("playing", () => {
        if (deckIdx !== this.activeDeck) return;
        if (this.userUnlocked) this.ensureAnalyser(true);
        emit("onLoading", false);
        emit("onVisualWake");
      });
      deck.addEventListener("timeupdate", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onTimeUpdate", this.getTimeInfo());
      });
      deck.addEventListener("durationchange", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onTimeUpdate", this.getTimeInfo());
      });
      deck.addEventListener("progress", () => {
        if (deckIdx !== this.activeDeck) return;
        emit("onProgress", this.getBufferedFraction());
      });
      deck.addEventListener("error", () => {
        if (deckIdx !== this.activeDeck) return;
        if (!deck.getAttribute("src")) return;
        const track = this.currentTrack;
        if (track?.id) {
          const resume = this.currentTime;
          if (!this.refreshAttempted) {
            this.refreshAttempted = true;
            this.loadAndPlay(track, true, this.currentQuality, resume, { refresh: true, preserveRetryState: true });
            return;
          }
          if (this.currentQuality === "high" && !this.mediumFallbackAttempted) {
            this.mediumFallbackAttempted = true;
            this.loadAndPlay(track, true, "medium", resume, { refresh: true, preserveRetryState: true });
            return;
          }
          if (this.currentQuality === "medium" && !this.lowFallbackAttempted) {
            this.lowFallbackAttempted = true;
            this.loadAndPlay(track, true, "low", resume, { refresh: true, preserveRetryState: true });
            return;
          }
        }
        emit("onLoading", false);
        const failSrc = deck.getAttribute("src") || "";
        if (failSrc && failSrc.startsWith("/api/stream")) {
          fetch(failSrc, { headers: { Range: "bytes=0-0" } })
            .then(async (r) => {
              if (!r.ok) {
                const data = await r.json().catch(() => null);
                if (data?.detail) {
                  emit("onError", data.detail);
                  return;
                }
              }
              emit("onError", "Could not stream this track. Skipping or retrying may help.");
            })
            .catch(() => {
              emit("onError", "Could not stream this track. Skipping or retrying may help.");
            });
        } else {
          emit("onError", "Could not stream this track. Skipping or retrying may help.");
        }
      });
    });
  }

  ensureAnalyser(force = false) {
    // Always keep direct <audio> playback on Android WebView so AudioContext suspension
    // never silences playback during backgrounding, visualizer toggles, or remote control.
    if (document.body.classList.contains("is-mobile")) return false;

    if (this.sourceConnected) {
      if (this.audioCtx && this.audioCtx.state !== "running" && this.audioCtx.state !== "closed") {
        this.audioCtx.resume().catch(() => {});
      }
      this._syncDspNodes();
      return true;
    }

    // Wait for a real user gesture before calling createMediaElementSource so un-interacted
    // remote-triggered playback is never silenced by a suspended AudioContext.
    const ua = navigator.userActivation;
    const canActivate =
      force || this.userUnlocked || !ua || ua.isActive || ua.hasBeenActive;
    if (!canActivate) {
      return false;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      this.audioCtx = new AudioCtx();
      this.audioCtx.addEventListener("statechange", () => {
        if (!this.audioCtx || this.audioCtx.state === "closed") return;
        if (this.audioCtx.state === "running") {
          this._applyInstantGain(this._effectiveTargetGain());
          this._syncDspNodes();
        } else if (!this.el.paused && this.el.getAttribute("src")) {
          // Recover from macOS WKWebView "interrupted"/"suspended" transitions on output device switch
          this.audioCtx.resume().catch(() => {});
        }
      });
      if (this.audioCtx.state !== "running" && this.audioCtx.state !== "closed") {
        this.audioCtx.resume().catch(() => {});
      }

      this.preampNode = this.audioCtx.createGain();
      this.deckGains = this.decks.map((deck, idx) => {
        const source = this.audioCtx.createMediaElementSource(deck);
        const gain = this.audioCtx.createGain();
        gain.gain.value = idx === this.activeDeck ? 1.0 : 0.0;
        source.connect(gain);
        gain.connect(this.preampNode);
        return gain;
      });

      this.eqNodes = EQ_FREQUENCIES.map((freq, idx) => {
        const f = this.audioCtx.createBiquadFilter();
        if (idx === 0) {
          f.type = "lowshelf";
        } else if (idx === EQ_FREQUENCIES.length - 1) {
          f.type = "highshelf";
        } else {
          f.type = "peaking";
          f.Q.value = 1.35;
        }
        f.frequency.value = freq;
        f.gain.value = 0;
        return f;
      });
      this.outputNode = this.audioCtx.createGain();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.56;
      this.analyser.minDecibels = -78;
      this.analyser.maxDecibels = -18;

      // WebKit-safe mono/stereo matrix (avoids mutating channelCount="explicit" on a live GainNode,
      // which silences audio in macOS WKWebView).
      const splitter = this.audioCtx.createChannelSplitter(2);
      const merger = this.audioCtx.createChannelMerger(2);
      const gLL = this.audioCtx.createGain();
      const gRL = this.audioCtx.createGain();
      const gLR = this.audioCtx.createGain();
      const gRR = this.audioCtx.createGain();
      this.monoGains = { gLL, gRL, gLR, gRR };

      splitter.connect(gLL, 0);
      splitter.connect(gRL, 1);
      splitter.connect(gLR, 0);
      splitter.connect(gRR, 1);
      gLL.connect(merger, 0, 0);
      gRL.connect(merger, 0, 0);
      gLR.connect(merger, 0, 1);
      gRR.connect(merger, 0, 1);

      // Tap analyser BEFORE outputNode volume gain so FFT stays full-strength at any listening volume
      let tail = this.preampNode;
      for (const node of this.eqNodes) {
        tail.connect(node);
        tail = node;
      }
      tail.connect(splitter);
      merger.connect(this.analyser);
      merger.connect(this.outputNode);
      this.outputNode.connect(this.audioCtx.destination);

      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.sourceConnected = true;
      this.setVolume(this.linearVolume);
      this._syncDspNodes();
      return true;
    } catch {
      this.analyser = null;
      return false;
    }
  }

  _syncDspNodes() {
    const s = this.dspSettings;
    const rate = Math.max(0.5, Math.min(2.0, Number(s.playbackSpeed) || 1.0));
    const preserve = s.preservePitch !== false;
    for (const deck of this.decks) {
      try {
        deck.preservesPitch = preserve;
        if ("webkitPreservesPitch" in deck) {
          deck.webkitPreservesPitch = preserve;
        }
        deck.playbackRate = rate;
      } catch {
        // Ignore unsupported rate/pitch props
      }
    }

    if (!this.sourceConnected || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    const isRunning = this.audioCtx.state === "running";
    const db = Math.max(-6, Math.min(6, Number(s.preampDb) || 0));
    const gainLin = Math.pow(10, db / 20);
    if (this.preampNode) {
      if (isRunning) this.preampNode.gain.setTargetAtTime(gainLin, now, 0.02);
      else this.preampNode.gain.value = gainLin;
    }
    if (this.eqNodes.length === EQ_FREQUENCIES.length) {
      for (let i = 0; i < this.eqNodes.length; i++) {
        const g = s.eqEnabled ? Math.max(-12, Math.min(12, Number(s.eqBands?.[i]) || 0)) : 0;
        if (isRunning) this.eqNodes[i].gain.setTargetAtTime(g, now, 0.025);
        else this.eqNodes[i].gain.value = g;
      }
    }
    if (this.monoGains) {
      const { gLL, gRL, gLR, gRR } = this.monoGains;
      const mono = Boolean(s.monoAudio);
      const keep = mono ? 0.5 : 1.0;
      const cross = mono ? 0.5 : 0.0;
      if (isRunning) {
        gLL.gain.setTargetAtTime(keep, now, 0.015);
        gRR.gain.setTargetAtTime(keep, now, 0.015);
        gRL.gain.setTargetAtTime(cross, now, 0.015);
        gLR.gain.setTargetAtTime(cross, now, 0.015);
      } else {
        gLL.gain.value = keep;
        gRR.gain.value = keep;
        gRL.gain.value = cross;
        gLR.gain.value = cross;
      }
    }
  }

  applyDspSettings(settings) {
    if (!settings) return;
    this.dspSettings = {
      ...this.dspSettings,
      eqEnabled: Boolean(settings.eqEnabled),
      eqBands: Array.isArray(settings.eqBands) ? settings.eqBands.slice(0, 10) : this.dspSettings.eqBands,
      preampDb: Number(settings.preampDb) || 0,
      monoAudio: Boolean(settings.monoAudio),
      playbackSpeed: Number(settings.playbackSpeed) || 1.0,
      preservePitch: settings.preservePitch !== false,
      exponentialVolume: settings.exponentialVolume !== false,
    };
    this.setVolume(this.linearVolume);
    if (
      this.userUnlocked ||
      this.dspSettings.eqEnabled ||
      this.dspSettings.preampDb !== 0 ||
      this.dspSettings.monoAudio ||
      !this.el.paused
    ) {
      this.ensureAnalyser(true);
    }
    this._syncDspNodes();
  }

  getSpectrumBytes() {
    if (this.analyser && this.freqData) {
      this.analyser.getByteFrequencyData(this.freqData);
      return this.freqData;
    }
    return null;
  }

  _effectiveTargetGain() {
    const clamped = Math.max(0, Math.min(1, this.linearVolume));
    if (clamped === 0) return 0;
    return this.dspSettings.exponentialVolume ? Math.pow(clamped, 1.85) : clamped;
  }

  _applyInstantGain(gainVal) {
    const g = Math.max(0, Math.min(1, gainVal));
    if (this.sourceConnected && this.outputNode && this.audioCtx) {
      this.decks.forEach((d) => {
        d.volume = 1.0;
        d.muted = this.linearVolume === 0;
      });
      const isRunning = this.audioCtx.state === "running";
      const now = this.audioCtx.currentTime;
      if (isRunning) {
        try {
          this.outputNode.gain.cancelScheduledValues(now);
          this.outputNode.gain.setValueAtTime(g, now);
        } catch {
          this.outputNode.gain.value = g;
        }
      } else {
        this.outputNode.gain.value = g;
      }
      this.deckGains.forEach((dg, idx) => {
        if (!dg) return;
        const dv = idx === this.activeDeck ? 1.0 : 0.0;
        if (isRunning) {
          try {
            dg.gain.cancelScheduledValues(now);
            dg.gain.setValueAtTime(dv, now);
          } catch {
            dg.gain.value = dv;
          }
        } else {
          dg.gain.value = dv;
        }
      });
    } else {
      this.el.volume = g;
      this.el.muted = this.linearVolume === 0;
    }
  }

  _resetDeck(deck) {
    try {
      deck.pause();
      deck.removeAttribute("src");
      deck.load();
    } catch {
      // Ignore cleanup errors
    }
  }

  cancelFade() {
    if (this._fadeRaf !== null) {
      cancelAnimationFrame(this._fadeRaf);
      this._fadeRaf = null;
    }
    const wasCrossfading = this._crossfadeTimer !== null;
    if (this._crossfadeTimer !== null) {
      clearTimeout(this._crossfadeTimer);
      this._crossfadeTimer = null;
    }
    this._pendingFadeInMs = 0;
    const spare = this._spareEl;
    if (spare && (!spare.paused || wasCrossfading)) {
      this._resetDeck(spare);
      this._preloadedKey = "";
    }
    if (this.sourceConnected && this.audioCtx && this.deckGains?.length) {
      const now = this.audioCtx.currentTime;
      this.deckGains.forEach((dg, idx) => {
        if (!dg) return;
        const val = idx === this.activeDeck ? 1.0 : 0.0;
        try {
          dg.gain.cancelScheduledValues(now);
          dg.gain.setValueAtTime(val, now);
        } catch {
          dg.gain.value = val;
        }
      });
    }
  }

  fadeTo(targetGain, durationMs = 1000) {
    this.cancelFade();
    const dur = Math.max(50, Number(durationMs) || 50);
    const to = Math.max(0, Math.min(1, targetGain));
    if (this.sourceConnected && this.outputNode && this.audioCtx && this.audioCtx.state === "running") {
      const now = this.audioCtx.currentTime;
      const from = Math.max(0, Math.min(1, this.outputNode.gain.value));
      try {
        this.outputNode.gain.cancelScheduledValues(now);
        this.outputNode.gain.setValueAtTime(from, now);
        this.outputNode.gain.linearRampToValueAtTime(to, now + dur / 1000);
      } catch {
        this.outputNode.gain.value = to;
      }
      return new Promise((resolve) => {
        this._crossfadeTimer = setTimeout(() => {
          this._crossfadeTimer = null;
          resolve();
        }, dur);
      });
    }

    // Fallback smooth rAF volume ramp when WebAudio context isn't unlocked yet
    const startVol = this.el.volume;
    const startAt = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const p = Math.min(1, (now - startAt) / dur);
        const eased = p * (2 - p);
        this.el.volume = Math.max(0, Math.min(1, startVol + (to - startVol) * eased));
        if (p < 1) {
          this._fadeRaf = requestAnimationFrame(step);
        } else {
          this._fadeRaf = null;
          resolve();
        }
      };
      this._fadeRaf = requestAnimationFrame(step);
    });
  }

  fadeOut(durationMs = 1200) {
    return this.fadeTo(0, durationMs);
  }

  fadeIn(durationMs = 1200) {
    const target = this._effectiveTargetGain();
    this._applyInstantGain(0.001);
    return this.fadeTo(target, durationMs);
  }

  preloadNext(track, quality = "high") {
    if (!track || !track.id) return;
    const key = `${track.id}|${quality}`;
    if (this._preloadedKey === key) return;
    const spare = this._spareEl;
    if (!spare.paused) return;
    this._preloadedKey = key;
    spare.preload = "auto";
    spare.src = getStreamUrl(track.id, quality);
    spare.load();
  }

  crossfadeTo(nextTrack, quality = "high", fadeMs = 2000, autoplay = true) {
    if (!nextTrack || !nextTrack.id) return;
    if (!autoplay || fadeMs <= 0 || this.el.paused || !this.el.getAttribute("src")) {
      this.loadAndPlay(nextTrack, autoplay, quality, 0);
      return;
    }

    this.cancelFade();
    const outIdx = this.activeDeck;
    const inIdx = this._spareDeckIndex;
    const outDeck = this.decks[outIdx];
    const inDeck = this.decks[inIdx];
    const key = `${nextTrack.id}|${quality}`;

    this.activeDeck = inIdx;
    this.currentTrack = nextTrack;
    this.currentQuality = quality;
    this.refreshAttempted = false;
    this.mediumFallbackAttempted = false;
    this.lowFallbackAttempted = false;
    this.pendingSeekTime = 0;

    if (this._preloadedKey !== key || !inDeck.getAttribute("src")) {
      inDeck.src = getStreamUrl(nextTrack.id, quality);
      inDeck.load();
    }
    this._preloadedKey = "";
    this.updateMediaSession(nextTrack);
    this.ensureAnalyser();

    const dur = Math.max(120, Number(fadeMs) || 1200);
    const useWebAudio =
      this.sourceConnected &&
      this.audioCtx &&
      this.audioCtx.state === "running" &&
      this.deckGains[inIdx] &&
      this.deckGains[outIdx];

    if (useWebAudio) {
      const now = this.audioCtx.currentTime;
      const inGain = this.deckGains[inIdx].gain;
      const outGain = this.deckGains[outIdx].gain;
      const targetMaster = this._effectiveTargetGain();
      this.outputNode.gain.cancelScheduledValues(now);
      this.outputNode.gain.setValueAtTime(targetMaster, now);
      inDeck.volume = 1.0;
      outDeck.volume = 1.0;
      inGain.cancelScheduledValues(now);
      outGain.cancelScheduledValues(now);
      inGain.setValueAtTime(0.001, now);
      outGain.setValueAtTime(Math.max(0.001, outGain.value), now);
      inGain.linearRampToValueAtTime(1.0, now + dur / 1000);
      outGain.linearRampToValueAtTime(0.0, now + dur / 1000);
    } else {
      inDeck.volume = 0.01;
    }

    const p = inDeck.play();
    if (p && typeof p.then === "function") {
      p.catch(() => {
        if (this.activeDeck !== inIdx) return;
        if (this._crossfadeTimer !== null) {
          clearTimeout(this._crossfadeTimer);
          this._crossfadeTimer = null;
        }
        if (this._fadeRaf !== null) {
          cancelAnimationFrame(this._fadeRaf);
          this._fadeRaf = null;
        }
        this._resetDeck(outDeck);
        if (useWebAudio) {
          this._applyInstantGain(this._effectiveTargetGain());
        } else {
          inDeck.volume = this._effectiveTargetGain();
        }
        if (typeof this.callbacks.onPlayState === "function") {
          this.callbacks.onPlayState(false);
        }
      });
    }

    if (useWebAudio) {
      this._crossfadeTimer = setTimeout(() => {
        this._crossfadeTimer = null;
        this._resetDeck(outDeck);
      }, dur + 80);
    } else {
      const startOutVol = outDeck.volume;
      const targetVol = this._effectiveTargetGain();
      const startAt = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - startAt) / dur);
        const ease = t * (2 - t);
        inDeck.volume = Math.max(0, Math.min(1, targetVol * ease));
        outDeck.volume = Math.max(0, Math.min(1, startOutVol * (1 - ease)));
        if (t < 1) {
          this._fadeRaf = requestAnimationFrame(step);
        } else {
          this._fadeRaf = null;
          this._resetDeck(outDeck);
          inDeck.volume = targetVol;
        }
      };
      this._fadeRaf = requestAnimationFrame(step);
    }
  }

  loadAndPlay(
    track,
    autoplay = true,
    quality = "high",
    resumeTime = 0,
    { fadeInMs = 0, refresh = false, preserveRetryState = false } = {}
  ) {
    if (!track || !track.id) return;
    this.cancelFade();
    const key = `${track.id}|${quality}`;
    const spare = this._spareEl;
    const canPromoteSpare =
      !refresh &&
      resumeTime <= 0 &&
      this._preloadedKey === key &&
      spare &&
      Boolean(spare.getAttribute("src"));

    this.currentTrack = track;
    this.currentQuality = quality;
    if (!preserveRetryState) {
      this.refreshAttempted = false;
      this.mediumFallbackAttempted = quality === "medium" || quality === "low";
      this.lowFallbackAttempted = quality === "low";
    }
    this.pendingSeekTime = resumeTime > 0 ? resumeTime : 0;

    if (canPromoteSpare) {
      // Promote already-buffered spare deck directly for near-instant skip startup.
      const outIdx = this.activeDeck;
      const inIdx = this._spareDeckIndex;
      const outDeck = this.decks[outIdx];
      this.activeDeck = inIdx;
      this._preloadedKey = "";
      this._resetDeck(outDeck);
      if (this.audioCtx && this.deckGains[inIdx]) {
        const now = this.audioCtx.currentTime;
        this.deckGains[inIdx].gain.cancelScheduledValues(now);
        this.deckGains[inIdx].gain.setValueAtTime(1.0, now);
      }
      if (this.el.readyState > 0) {
        try {
          this.el.currentTime = 0;
        } catch {}
      }
    } else {
      if (spare && spare.getAttribute("src") && this._preloadedKey !== key) {
        this._resetDeck(spare);
        this._preloadedKey = "";
      }
      this.el.preload = "auto";
      this.el.src = getStreamUrl(track.id, quality, refresh);
      if (!autoplay) {
        this.el.load();
      }
    }
    this.updateMediaSession(track);

    if (autoplay) {
      this.ensureAnalyser();
      if (this.audioCtx && this.audioCtx.state !== "running" && this.audioCtx.state !== "closed") {
        this.audioCtx.resume().catch(() => {});
      }
      if (fadeInMs > 0) {
        this._pendingFadeInMs = fadeInMs;
        this._applyInstantGain(0.001);
      } else {
        this._applyInstantGain(this._effectiveTargetGain());
      }
      const p = this.el.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          if (this._pendingFadeInMs > 0) {
            const ms = this._pendingFadeInMs;
            this._pendingFadeInMs = 0;
            this.fadeIn(ms);
          }
        }).catch(() => {
          this.cancelFade();
          this._applyInstantGain(this._effectiveTargetGain());
          if (typeof this.callbacks.onPlayState === "function") {
            this.callbacks.onPlayState(false);
          }
        });
      }
    }
  }

  togglePlay() {
    if (!this.el.src) return false;
    this.ensureAnalyser();
    if (this.el.paused) {
      this.el.play().catch(() => {});
      return true;
    } else {
      this.el.pause();
      return false;
    }
  }

  play() {
    if (!this.el.src) return;
    this.ensureAnalyser();
    this.el.play().catch(() => {});
  }

  pause() {
    this.decks.forEach((d) => d.pause());
  }

  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    const dur = this.el.duration;
    if (Number.isFinite(dur) && dur > 0) {
      this.el.currentTime = Math.max(0, Math.min(seconds, dur));
    } else {
      this.el.currentTime = Math.max(0, seconds);
    }
  }

  setVolume(val) {
    this.cancelFade();
    const clamped = Math.max(0, Math.min(1, val));
    this.linearVolume = clamped;
    const effective = this._effectiveTargetGain();
    if (this.sourceConnected && this.outputNode && this.audioCtx) {
      // Keep <audio> elements at full gain so the pre-fader AnalyserNode sees crisp real audio peaks
      this.decks.forEach((d) => {
        d.volume = 1.0;
        d.muted = clamped === 0;
      });
      const now = this.audioCtx.currentTime;
      if (this.audioCtx.state === "running") {
        this.outputNode.gain.cancelScheduledValues(now);
        this.outputNode.gain.setTargetAtTime(effective, now, 0.015);
      } else {
        this.outputNode.gain.value = effective;
        if (!this.el.paused && this.audioCtx.state !== "closed") {
          this.audioCtx.resume().catch(() => {});
        }
      }
    } else {
      this.el.volume = effective;
      this.el.muted = clamped === 0;
    }
  }

  get currentTime() {
    return this.el.currentTime || 0;
  }

  get duration() {
    return Number.isFinite(this.el.duration) ? this.el.duration : 0;
  }

  get isPlaying() {
    return !this.el.paused && !this.el.ended && this.el.readyState > 1;
  }

  getTimeInfo() {
    return {
      currentTime: this.currentTime,
      duration: this.duration,
    };
  }

  getBufferedFraction() {
    const dur = this.duration;
    if (!dur || !this.el.buffered || this.el.buffered.length === 0) return 0;
    try {
      const end = this.el.buffered.end(this.el.buffered.length - 1);
      return Math.max(0, Math.min(1, end / dur));
    } catch {
      return 0;
    }
  }

  updateMediaSession(track) {
    if (!("mediaSession" in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || "Unknown Title",
        artist: track.artist || "Unknown Artist",
        artwork: track.thumbnail
          ? [{ src: track.thumbnail, sizes: "512x512", type: "image/jpeg" }]
          : [],
      });
    } catch {
      // Ignore
    }
  }

  bindMediaSessionHandlers({ onPrev, onNext, onPlay, onPause, onSeek }) {
    if (!("mediaSession" in navigator)) return;
    const safeSet = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Unsupported action
      }
    };
    safeSet("play", onPlay);
    safeSet("pause", onPause);
    safeSet("previoustrack", onPrev);
    safeSet("nexttrack", onNext);
    safeSet("seekto", (details) => {
      if (details && Number.isFinite(details.seekTime)) {
        onSeek(details.seekTime);
      }
    });
  }
}
