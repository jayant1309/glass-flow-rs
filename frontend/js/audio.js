import { getStreamUrl } from "./api.js";
import { EQ_FREQUENCIES } from "./settings.js";

export class AudioEngine {
  constructor(audioEl, callbacks = {}) {
    this.el = audioEl;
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
    this._pendingFadeInMs = 0;

    this.currentTrack = null;
    this.currentQuality = "high";
    this.fallbackAttempted = false;
    this.pendingSeekTime = 0;

    this._installGestureUnlock();
    this._bindEvents();
  }

  _installGestureUnlock() {
    const unlock = () => {
      if (document.body.classList.contains("is-mobile")) return;
      this.userUnlocked = true;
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

  _bindEvents() {
    const emit = (name, payload) => {
      if (typeof this.callbacks[name] === "function") {
        this.callbacks[name](payload);
      }
    };

    this.el.addEventListener("loadedmetadata", () => {
      if (this.pendingSeekTime > 0) {
        const target = this.pendingSeekTime;
        this.pendingSeekTime = 0;
        this.seek(target);
      }
    });

    this.el.addEventListener("play", () => {
      if (this.userUnlocked) this.ensureAnalyser(true);
      emit("onPlayState", true);
      emit("onVisualWake");
    });
    this.el.addEventListener("pause", () => {
      emit("onPlayState", false);
      emit("onVisualWake");
    });
    this.el.addEventListener("ended", () => emit("onEnded"));
    this.el.addEventListener("waiting", () => emit("onLoading", true));
    this.el.addEventListener("loadstart", () => emit("onLoading", true));
    this.el.addEventListener("canplay", () => emit("onLoading", false));
    this.el.addEventListener("playing", () => {
      if (this.userUnlocked) this.ensureAnalyser(true);
      emit("onLoading", false);
      emit("onVisualWake");
    });
    this.el.addEventListener("timeupdate", () => emit("onTimeUpdate", this.getTimeInfo()));
    this.el.addEventListener("durationchange", () => emit("onTimeUpdate", this.getTimeInfo()));
    this.el.addEventListener("progress", () => emit("onProgress", this.getBufferedFraction()));
    this.el.addEventListener("error", () => {
      // Transparent WebKit fallback if high-tier Opus/WebM ever fails to decode
      if (this.currentQuality === "high" && !this.fallbackAttempted && this.currentTrack?.id) {
        this.fallbackAttempted = true;
        const resume = this.currentTime;
        this.loadAndPlay(this.currentTrack, true, "medium", resume);
        return;
      }
      emit("onLoading", false);
      emit("onError", "Could not stream this track. Skipping or retrying may help.");
    });
  }

  ensureAnalyser(force = false) {
    // Skip WebAudio routing on mobile: Android doesn't render the equalizer and direct <audio>
    // playback avoids suspended AudioContext silencing during background or remote control.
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
      if (this.audioCtx.state !== "running" && this.audioCtx.state !== "closed") {
        this.audioCtx.resume().catch(() => {});
      }
      const source = this.audioCtx.createMediaElementSource(this.el);

      this.preampNode = this.audioCtx.createGain();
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
      let tail = source;
      tail.connect(this.preampNode);
      tail = this.preampNode;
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
    try {
      this.el.preservesPitch = s.preservePitch !== false;
      if ("webkitPreservesPitch" in this.el) {
        this.el.webkitPreservesPitch = s.preservePitch !== false;
      }
      this.el.playbackRate = Math.max(0.5, Math.min(2.0, Number(s.playbackSpeed) || 1.0));
    } catch {
      // Ignore unsupported rate/pitch props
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
      this.el.volume = 1.0;
      const now = this.audioCtx.currentTime;
      try {
        this.outputNode.gain.cancelScheduledValues(now);
        this.outputNode.gain.setValueAtTime(g, now);
      } catch {
        this.outputNode.gain.value = g;
      }
    } else {
      this.el.volume = g;
    }
  }

  cancelFade() {
    if (this._fadeRaf !== null) {
      cancelAnimationFrame(this._fadeRaf);
      this._fadeRaf = null;
    }
    this._pendingFadeInMs = 0;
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
      return new Promise((resolve) => setTimeout(resolve, dur));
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

  loadAndPlay(track, autoplay = true, quality = "high", resumeTime = 0, { fadeInMs = 0 } = {}) {
    if (!track || !track.id) return;
    this.cancelFade();
    this.currentTrack = track;
    this.currentQuality = quality;
    if (quality === "high") {
      this.fallbackAttempted = false;
    }
    this.pendingSeekTime = resumeTime > 0 ? resumeTime : 0;

    this.el.src = getStreamUrl(track.id, quality);
    this.el.load();
    this.updateMediaSession(track);

    if (autoplay) {
      this.ensureAnalyser();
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
    this.el.pause();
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
      // Keep <audio> element at full gain so the pre-fader AnalyserNode sees crisp real audio peaks
      this.el.volume = 1.0;
      const now = this.audioCtx.currentTime;
      if (this.audioCtx.state === "running") {
        this.outputNode.gain.cancelScheduledValues(now);
        this.outputNode.gain.setTargetAtTime(effective, now, 0.015);
      } else {
        this.outputNode.gain.value = effective;
      }
    } else {
      this.el.volume = effective;
    }
    this.el.muted = clamped === 0;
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
