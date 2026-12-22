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
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.8;

      let tail = source;
      tail.connect(this.preampNode);
      tail = this.preampNode;
      for (const node of this.eqNodes) {
        tail.connect(node);
        tail = node;
      }
      tail.connect(this.outputNode);
      this.outputNode.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);

      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.sourceConnected = true;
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
    if (this.outputNode) {
      try {
        this.outputNode.channelCountMode = s.monoAudio ? "explicit" : "max";
        this.outputNode.channelCount = s.monoAudio ? 1 : 2;
        this.outputNode.channelInterpretation = "speakers";
      } catch {
        // Ignore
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

  loadAndPlay(track, autoplay = true, quality = "high", resumeTime = 0) {
    if (!track || !track.id) return;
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
      const p = this.el.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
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
    const clamped = Math.max(0, Math.min(1, val));
    this.linearVolume = clamped;
    const effective = this.dspSettings.exponentialVolume
      ? Math.pow(clamped, 1.85)
      : clamped;
    this.el.volume = effective;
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
