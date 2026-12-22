import { getStreamUrl } from "./api.js";
import { EQ_FREQUENCIES } from "./settings.js";

const IDLE_BARS = [0.18, 0.26, 0.34, 0.34, 0.26, 0.18];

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

    this.dspSettings = {
      eqEnabled: false,
      eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      preampDb: 0,
      monoAudio: false,
      playbackSpeed: 1.0,
      preservePitch: true,
      exponentialVolume: true,
      spatialCrossfeed: false,
    };
    this.linearVolume = 0.85;

    this.currentTrack = null;
    this.currentQuality = "high";
    this.fallbackAttempted = false;
    this.pendingSeekTime = 0;

    this.smoothedBars = IDLE_BARS.slice();
    this._bindEvents();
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

  ensureAnalyser() {
    // Skip WebAudio routing on mobile: Android doesn't render the equalizer and direct <audio>
    // playback avoids suspended AudioContext silencing during background or remote control.
    if (document.body.classList.contains("is-mobile")) return;

    if (this.sourceConnected) {
      if (this.audioCtx && this.audioCtx.state === "suspended") {
        this.audioCtx.resume().catch(() => {});
      }
      return;
    }

    // Never attach createMediaElementSource outside an active user gesture: a suspended
    // AudioContext silences remote-triggered <audio> playback on macOS/Windows WebViews.
    if (navigator.userActivation && !navigator.userActivation.isActive) {
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === "suspended") {
        this.audioCtx.resume().catch(() => {});
      }
      const source = this.audioCtx.createMediaElementSource(this.el);

      this.preampNode = this.audioCtx.createGain();
      this.eqNodes = EQ_FREQUENCIES.map((freq) => {
        const f = this.audioCtx.createBiquadFilter();
        f.type = "peaking";
        f.frequency.value = freq;
        f.Q.value = 1.4;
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
    } catch {
      this.analyser = null;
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
    const db = Math.max(-6, Math.min(6, Number(s.preampDb) || 0));
    const gainLin = Math.pow(10, db / 20);
    if (this.preampNode) {
      this.preampNode.gain.setTargetAtTime(gainLin, now, 0.02);
    }
    if (this.eqNodes.length === 10) {
      for (let i = 0; i < 10; i++) {
        const g = s.eqEnabled ? Math.max(-12, Math.min(12, Number(s.eqBands?.[i]) || 0)) : 0;
        this.eqNodes[i].gain.setTargetAtTime(g, now, 0.025);
      }
    }
    if (this.outputNode) {
      try {
        this.outputNode.channelCountMode = s.monoAudio ? "explicit" : "max";
        this.outputNode.channelCount = s.monoAudio ? 1 : 2;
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
      spatialCrossfeed: Boolean(settings.spatialCrossfeed),
    };
    this.setVolume(this.linearVolume);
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

  needsVisualFrame() {
    if (!this.el.paused && !this.el.ended) return true;
    for (let i = 0; i < IDLE_BARS.length; i++) {
      if (Math.abs(this.smoothedBars[i] - IDLE_BARS[i]) > 0.004) return true;
    }
    return false;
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

  getEqualizerBars(nowMs) {
    const playing = !this.el.paused && !this.el.ended;
    const targets = IDLE_BARS.slice();

    if (playing) {
      let hasSignal = false;
      if (this.analyser && this.freqData) {
        this.analyser.getByteFrequencyData(this.freqData);
        const eOuter = (this.freqData[12] + this.freqData[14]) / 510;
        const eMid = (this.freqData[5] + this.freqData[7]) / 510;
        const eCenter = (this.freqData[1] + this.freqData[2] + this.freqData[3]) / 765;
        if (eOuter + eMid + eCenter > 0.03) {
          hasSignal = true;
          targets[0] = 0.22 + Math.min(0.62, eOuter * 0.95);
          targets[1] = 0.32 + Math.min(0.64, eMid * 0.98);
          targets[2] = 0.42 + Math.min(0.58, eCenter * 1.05);
          targets[3] = 0.42 + Math.min(0.58, eCenter * 0.9 + eMid * 0.15);
          targets[4] = 0.32 + Math.min(0.64, eMid * 0.92);
          targets[5] = 0.22 + Math.min(0.62, eOuter * 0.9);
        }
      }

      if (!hasSignal) {
        const t = nowMs * 0.0044;
        const weights = [0.46, 0.74, 0.98, 0.94, 0.72, 0.44];
        for (let i = 0; i < 6; i++) {
          const wave = 0.5 + 0.5 * Math.sin(t + i * 1.15) * Math.cos(t * 0.58 + i * 0.5);
          targets[i] = 0.2 + weights[i] * (0.28 + 0.52 * wave);
        }
      }
    }

    const lerp = playing ? 0.22 : 0.12;
    for (let i = 0; i < 6; i++) {
      this.smoothedBars[i] += (targets[i] - this.smoothedBars[i]) * lerp;
    }
    return this.smoothedBars;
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
