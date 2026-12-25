import {
  CURATED_SPOTIFY_IDS,
  applyThumbWithFallback,
  fetchArtistDetail,
  fetchLyrics,
  fetchPersonalizedHome,
  fetchSmartRadio,
  fetchSpotifyPlaylist,
  fetchSpotifyTrackArt,
  formatTime,
  hydrateStudioArtwork,
  needsStudioArt,
  prepareTrack,
  resolveYouTubeMatch,
  searchAll,
  searchTracks,
  translateLyrics,
} from "./api.js";
import { closeGlassDialog, isGlassDialogOpen, openPromptModal } from "./modal.js";
import { AudioEngine } from "./audio.js";
import { CoverFlowCarousel } from "./carousel.js";
import { bindCardKeyboard, primaryArtistName } from "./discover.js";
import { LyricsView } from "./lyrics.js";
import {
  disconnectSpotify,
  getSavedClientId,
  getSpotifyRedirectUri,
  getValidSpotifyToken,
  handleSpotifyCallback,
  isLocalhostHostname,
  startSpotifyLogin,
} from "./spotifyAuth.js";
import {
  STARTER_ARTIST_SEEDS,
  buildHomeTastePayload,
  buildRadioPayload,
  dislikeTrack,
  getStarterSeeds,
  hasTasteProfile,
  isTrackLiked,
  normKey,
  recordListenOutcome,
  recordLyricsOpen,
  recordQueueAdd,
  recordSearchPlay,
  recordShownTracks,
  recordTrackStart,
  toggleLikeTrack,
  toggleStarterSeed,
} from "./taste.js";
import { AudioVisualizer } from "./visualizer.js";
import { initMonochromeShell } from "./monochrome.js";
import { initNowPlayingRail } from "./nowPlayingRail.js";
import { initFluidScrolling } from "./smoothScroll.js";
import { renderCrateStack } from "./inspoFeatures.js";
import {
  cancelHeroTransition,
  canRunHeroTransition,
  captureRailCoverSource,
  getActiveMorphSnapshot,
  runVeilViewTransition,
} from "./heroTransition.js";
import {
  applyDetailHeaderTint,
  bindDetailHeaderScroll,
  clearDetailHeaderTint,
  closeDetailOverlay,
  openDetailOverlay,
  setDetailHeaderScrollProgress,
  updateArtworkAccentFromUrl,
} from "./artworkAccent.js";
import { getSettings, isAlbumSaved, toggleSaveAlbum, updateSettings } from "./settings.js";
import {
  addManualPeer,
  fetchPairingStatus,
  fetchPeers,
  fetchRemoteState,
  getSavedDeviceName,
  pushLocalState,
  saveDeviceName,
  savePeerPin,
  scanLanDevices,
  sendRemoteCommand,
  subscribeConnectEvents,
  transferPlaybackTo,
  updateDeviceIdentity,
  updatePairingConfig,
} from "./connect.js";
import { detectPlatform, initTvAndMobileNav } from "./tvNav.js";
import { initCloudSync } from "./cloudSync.js";

const STORAGE_KEY = "glass_player_v2";
const INFINITE_BUFFER_AHEAD = 14;
const IDLE_COVER_FOCUS_MS = 6000;

let coverIdleTimer = null;
let chromeIdleTimer = null;
let lastPointerWake = { x: -1, y: -1 };
const lastMediaKeyAt = { next: 0, prev: 0, toggle: 0 };
function runMediaKeyAction(kind, fn) {
  const now = performance.now();
  if (now - lastMediaKeyAt[kind] < 220) return;
  lastMediaKeyAt[kind] = now;
  fn();
}

function wakeCoverNeighbors() {
  carousel?.setIdleFocus?.(false);
  document.body.classList.remove("is-chrome-idle");
  clearTimeout(coverIdleTimer);
  clearTimeout(chromeIdleTimer);
  if (
    state.view !== "player" ||
    document.body.classList.contains("is-mobile") ||
    document.body.classList.contains("is-tv")
  ) {
    return;
  }
  chromeIdleTimer = setTimeout(() => {
    if (state.view === "player" && !carousel?.isInteracting) {
      document.body.classList.add("is-chrome-idle");
    }
  }, IDLE_COVER_FOCUS_MS);

  if (state.lyricsOpen || state.queueOpen) {
    return;
  }
  coverIdleTimer = setTimeout(() => {
    if (
      state.view === "player" &&
      !state.lyricsOpen &&
      !state.queueOpen &&
      !carousel?.isInteracting
    ) {
      carousel?.setIdleFocus?.(true);
    }
  }, IDLE_COVER_FOCUS_MS);
}

const QUALITY_HINTS = {
  low: "Data Saver (~64k)",
  medium: "Standard (~128k)",
  high: "Best Available",
};

const state = {
  view: "home", // "home" | "player"
  queue: [],
  activeIndex: -1,
  hasPlayedSession: false, // keeps theme pure black until user plays a track
  quality: "high", // low | medium | high
  shuffle: false,
  repeat: "off", // off | all | one
  volume: 0.85,
  lastNonZeroVolume: 0.85,
  lyricsOpen: false,
  queueOpen: false,
  moreOpen: false,
  volumeOpen: false,
  savedPlaylists: [],
  homeData: null,
  activePlaylistDetail: null,
  lastSearchResults: [],
  ambientSlot: 0,
  radioFetching: false,
  queueMode: "radio", // "radio" | "playlist"
  spotifyProfile: null,
  refreshSeed: 0,
  homeTasteDirty: false,
  homeListenChanges: 0,
  tasteTunerDismissed: false,
  devicesOpen: false,
  selfDevice: null,
  peers: [],
  remotePeer: null,
  remoteSnapshot: null,
  remoteSnapshotReceivedAt: 0,
  remoteLastTrackKey: "",
  remoteQueueSig: "",
};

const dom = {
  ambientA: document.getElementById("ambient-a"),
  ambientB: document.getElementById("ambient-b"),

  tabHome: document.getElementById("tab-home"),
  tabPlayer: document.getElementById("tab-player"),

  searchWrapper: document.getElementById("search-wrapper"),
  searchPill: document.getElementById("search-pill"),
  searchInput: document.getElementById("search-input"),
  searchClear: document.getElementById("search-clear"),
  searchResults: document.getElementById("search-results"),
  searchResultsInner: document.getElementById("search-results-inner"),

  btnSpotifyConnect: document.getElementById("btn-spotify-connect"),
  spotifyPillLabel: document.getElementById("spotify-pill-label"),
  spotifyModal: document.getElementById("spotify-modal"),
  btnSpotifyModalClose: document.getElementById("btn-spotify-modal-close"),
  spotifyConnectedBox: document.getElementById("spotify-connected-box"),
  spotifyConnectedName: document.getElementById("spotify-connected-name"),
  btnSpotifyDisconnect: document.getElementById("btn-spotify-disconnect"),
  spotifyOauthForm: document.getElementById("spotify-oauth-form"),
  spotifyRedirectUri: document.getElementById("spotify-redirect-uri"),
  btnSpotifyCopyUri: document.getElementById("btn-spotify-copy-uri"),
  spotifyLocalhostWarn: document.getElementById("spotify-localhost-warn"),
  spotifyClientIdInput: document.getElementById("spotify-client-id-input"),

  homeView: document.getElementById("home-view"),
  homeGreeting: document.getElementById("home-greeting"),
  spotifyImportForm: document.getElementById("spotify-import-form"),
  spotifyImportInput: document.getElementById("spotify-import-input"),
  tasteTuner: document.getElementById("taste-tuner"),
  tasteArtistSearch: document.getElementById("taste-artist-search"),
  tasteArtistClear: document.getElementById("taste-artist-clear"),
  tasteSearchResults: document.getElementById("taste-search-results"),
  tasteChips: document.getElementById("taste-chips"),
  tasteRelatedRow: document.getElementById("taste-related-row"),
  tasteRelatedLabel: document.getElementById("taste-related-label"),
  tasteRelatedChips: document.getElementById("taste-related-chips"),
  btnTasteDone: document.getElementById("btn-taste-done"),
  btnTasteToggle: document.getElementById("btn-taste-toggle"),
  btnRefreshRecs: document.getElementById("btn-refresh-recs"),
  homeMixesSection: document.getElementById("home-mixes-section"),
  homeMixesMeta: document.getElementById("home-mixes-meta"),
  homeMixesShelf: document.getElementById("home-mixes-shelf"),
  homeBecauseSection: document.getElementById("home-because-section"),
  homeBecauseTitle: document.getElementById("home-because-title"),
  homeBecauseSub: document.getElementById("home-because-sub"),
  homeBecauseGrid: document.getElementById("home-because-grid"),
  homePersonalSection: document.getElementById("home-personal-section"),
  personalPlaylistsCount: document.getElementById("personal-playlists-count"),
  homePersonalPlaylists: document.getElementById("home-personal-playlists"),
  homePersonalTracks: document.getElementById("home-personal-tracks"),
  homePlaylistsShelf: document.getElementById("home-playlists-shelf"),
  homeRecCount: document.getElementById("home-rec-count"),
  homeRecommendedGrid: document.getElementById("home-recommended-grid"),

  playlistDetail: document.getElementById("playlist-detail"),
  playlistDetailScroll: document.getElementById("playlist-detail-scroll"),
  pdHeroBackdrop: document.getElementById("pd-hero-backdrop"),
  btnPlaylistBack: document.getElementById("btn-playlist-back"),
  pdCover: document.getElementById("pd-cover"),
  pdTitle: document.getElementById("pd-title"),
  pdSubtitle: document.getElementById("pd-subtitle"),
  btnPdPlay: document.getElementById("btn-pd-play"),
  btnPdShuffle: document.getElementById("btn-pd-shuffle"),
  btnPdQueueAll: document.getElementById("btn-pd-queue-all"),
  btnPdSave: document.getElementById("btn-pd-save"),
  btnPdSaveAlbum: document.getElementById("btn-pd-save-album"),
  pdTracksHead: document.getElementById("pd-tracks-head"),
  pdSummaryFooter: document.getElementById("pd-summary-footer"),
  pdMoreSection: document.getElementById("pd-more-section"),
  pdTracks: document.getElementById("pd-tracks"),

  stage: document.getElementById("stage"),
  playerEmptyHint: document.getElementById("player-empty-hint"),
  btnEmptyGoHome: document.getElementById("btn-empty-go-home"),
  carouselViewport: document.getElementById("carousel-viewport"),
  carouselStage: document.getElementById("carousel-stage"),

  lyricsPanel: document.getElementById("lyrics-panel"),
  lyricsBadge: document.getElementById("lyrics-badge"),
  btnLyricsTranslate: document.getElementById("btn-lyrics-translate"),
  lyricsScroll: document.getElementById("lyrics-scroll"),
  lyricsResync: document.getElementById("lyrics-resync"),
  btnLyricsEdit: document.getElementById("btn-lyrics-edit"),
  btnLyricsClose: document.getElementById("btn-lyrics-close"),
  lyricsManualForm: document.getElementById("lyrics-manual-form"),
  lyricsManualTitle: document.getElementById("lyrics-manual-title"),
  lyricsManualArtist: document.getElementById("lyrics-manual-artist"),

  queueDrawer: document.getElementById("queue-drawer"),
  queueCount: document.getElementById("queue-count"),
  queueNowPlaying: document.getElementById("queue-now-playing"),
  queueList: document.getElementById("queue-list"),
  btnQueueRefresh: document.getElementById("btn-queue-refresh"),
  btnQueueShuffle: document.getElementById("btn-queue-shuffle"),
  btnQueueClear: document.getElementById("btn-queue-clear"),
  btnQueueClose: document.getElementById("btn-queue-close"),

  btnPrev: document.getElementById("btn-prev"),
  btnPlay: document.getElementById("btn-play"),
  btnNext: document.getElementById("btn-next"),

  islandOpenPlayer: document.getElementById("island-open-player"),
  dockArt: document.getElementById("dock-art"),
  dockArtPlaceholder: document.getElementById("dock-art-placeholder"),
  dockTitle: document.getElementById("dock-title"),
  dockArtist: document.getElementById("dock-artist"),
  dockQualityBadge: document.getElementById("dock-quality-badge"),
  dockVinyl: document.getElementById("dock-vinyl"),
  playerDock: document.getElementById("player-dock"),
  mobileSheetBackdrop: document.getElementById("mobile-sheet-backdrop"),
  stageSheetHandle: document.getElementById("stage-sheet-handle"),
  lyricsMiniHeader: document.getElementById("lyrics-mini-header"),
  lyricsMiniArtWrap: document.getElementById("lyrics-mini-art-wrap"),
  lyricsMiniArt: document.getElementById("lyrics-mini-art"),
  lyricsMiniTitle: document.getElementById("lyrics-mini-title"),
  lyricsMiniArtist: document.getElementById("lyrics-mini-artist"),

  scrubber: document.getElementById("scrubber"),
  scrubberBuffered: document.getElementById("scrubber-buffered"),
  scrubberFill: document.getElementById("scrubber-fill"),
  scrubberThumb: document.getElementById("scrubber-thumb"),
  scrubberTooltip: document.getElementById("scrubber-tooltip"),
  scrubberElapsed: document.getElementById("scrubber-elapsed"),
  scrubberTotal: document.getElementById("scrubber-total"),
  visualizerCanvas: document.getElementById("visualizer-canvas"),

  btnLike: document.getElementById("btn-like"),
  btnMore: document.getElementById("btn-more"),
  morePopover: document.getElementById("more-popover"),
  menuShuffle: document.getElementById("menu-shuffle"),
  menuShuffleState: document.getElementById("menu-shuffle-state"),
  menuRepeat: document.getElementById("menu-repeat"),
  menuRepeatState: document.getElementById("menu-repeat-state"),
  menuDislike: document.getElementById("menu-dislike"),
  menuQualityHint: document.getElementById("menu-quality-hint"),
  qualitySegmented: document.getElementById("quality-segmented"),
  menuRefetchLyrics: document.getElementById("menu-refetch-lyrics"),
  menuOpenYt: document.getElementById("menu-open-yt"),

  btnLyrics: document.getElementById("btn-lyrics"),
  btnQueue: document.getElementById("btn-queue"),

  remoteBanner: document.getElementById("remote-banner"),
  remoteBannerText: document.getElementById("remote-banner-text"),
  btnRemoteTransferHere: document.getElementById("btn-remote-transfer-here"),
  btnRemoteDisconnect: document.getElementById("btn-remote-disconnect"),

  devicesAnchor: document.getElementById("devices-anchor"),
  btnDevices: document.getElementById("btn-devices"),
  devicesPopover: document.getElementById("devices-popover"),
  devicesSelfIp: document.getElementById("devices-self-ip"),
  devicesSelfRow: document.getElementById("devices-self-row"),
  devicesSelfName: document.getElementById("devices-self-name"),
  devicesSelfStatus: document.getElementById("devices-self-status"),
  devicesSelfPill: document.getElementById("devices-self-pill"),
  btnDeviceScan: document.getElementById("btn-device-scan"),
  btnDeviceRename: document.getElementById("btn-device-rename"),
  devicesPeerList: document.getElementById("devices-peer-list"),
  devicesManualForm: document.getElementById("devices-manual-form"),
  devicesManualIp: document.getElementById("devices-manual-ip"),
  devicesPinLabel: document.getElementById("devices-pin-label"),
  btnDevicePinToggle: document.getElementById("btn-device-pin-toggle"),
  btnDevicePinRegen: document.getElementById("btn-device-pin-regen"),
  devicesGuestLabel: document.getElementById("devices-guest-label"),
  btnDeviceGuestToggle: document.getElementById("btn-device-guest-toggle"),

  volumeAnchor: document.getElementById("volume-anchor"),
  btnVolume: document.getElementById("btn-volume"),
  volumePopover: document.getElementById("volume-popover"),
  volumeSlider: document.getElementById("volume-slider"),
  volumeFill: document.getElementById("volume-fill"),
  volumeThumb: document.getElementById("volume-thumb"),
  volumePercent: document.getElementById("volume-percent"),

  toast: document.getElementById("toast"),
  toastText: document.getElementById("toast-text"),
  audioEl: document.getElementById("audio-el"),
};

let searchAbort = null;
let homeAbort = null;
let homeRequestSeq = 0;
let lyricsAbort = null;
let lyricsTranslateAbort = null;
let currentLyricsData = null;
let lyricsTranslateOn = false;
const lyricsTranslationCache = new Map();
let resolveAbort = null;
let radioAbort = null;
let radioRequestSeq = 0;
let searchTimer = null;
let tasteRefreshTimer = null;
let toastTimer = null;
let prefetchTimers = [];
let isScrubbing = false;
let scrubPreviewFrac = 0;
let visualRafId = null;
let playRequestSeq = 0;
const preparedKeys = new Set();
let remotePollTimer = null;
let remotePollFailures = 0;
let peerRefreshTimer = null;
let lastStatePushAt = 0;
let lastLanScanAt = 0;
let savedLocalQueueBeforeRemote = null;
let monochromeShell = null;
let nowPlayingRail = null;

function isDesktopHome() {
  return (
    state.view === "home" &&
    !document.body.classList.contains("is-mobile") &&
    !document.body.classList.contains("is-tv")
  );
}

// Implicit listen telemetry (counts actual played seconds, never paused time)
let activeListenTrack = null;
let activeListenSec = 0;
let activeListenDuration = 0;
let lastAudioTimeSec = 0;

function resetListenTelemetry(track) {
  activeListenTrack = track || null;
  activeListenSec = 0;
  activeListenDuration = track?.duration || 0;
  lastAudioTimeSec = 0;
}

function flushListenTelemetry(manualSkip = false) {
  if (!activeListenTrack) return;
  const changed = recordListenOutcome(
    activeListenTrack,
    activeListenSec,
    activeListenDuration,
    manualSkip
  );
  if (changed) {
    state.homeListenChanges += 1;
    if (state.homeListenChanges >= 2) {
      state.homeTasteDirty = true;
    }
  }
  activeListenTrack = null;
  activeListenSec = 0;
  activeListenDuration = 0;
  lastAudioTimeSec = 0;
}

const audio = new AudioEngine(dom.audioEl, {
  onPlayState: (playing) => {
    if (!state.remotePeer) {
      dom.btnPlay.classList.toggle("is-playing", playing);
      syncPlaybackVisualState(playing);
      publishLocalState(true);
    }
  },
  onVisualWake: () => ensureVisualLoop(),
  onLoading: (loading) => {
    if (!state.remotePeer) {
      dom.btnPlay.classList.toggle("is-loading", loading);
    }
  },
  onTimeUpdate: ({ currentTime, duration }) => {
    if (state.remotePeer) return;
    if (!audio.el.paused && activeListenTrack) {
      const delta = currentTime - lastAudioTimeSec;
      if (delta > 0 && delta < 3.0) {
        activeListenSec += delta;
      }
      if (duration && duration > activeListenDuration) {
        activeListenDuration = duration;
      }
    }
    lastAudioTimeSec = currentTime;

    if (!isScrubbing) {
      const effectiveDur = duration || getActiveTrack()?.duration || 0;
      const frac = effectiveDur > 0 ? Math.max(0, Math.min(1, currentTime / effectiveDur)) : 0;
      updateScrubberVisual(frac, currentTime, effectiveDur);
    }
    maybeTriggerCrossfade(currentTime, duration || getActiveTrack()?.duration || 0);
    lyricsView.syncTime(currentTime);
    if (isDesktopHome()) {
      nowPlayingRail?.syncLyricsTime(currentTime);
    }
    publishLocalState(false);
  },
  onProgress: (bufferedFrac) => {
    if (!state.remotePeer) {
      dom.scrubberBuffered.style.width = `${(bufferedFrac * 100).toFixed(2)}%`;
    }
  },
  onEnded: () => {
    if (state.remotePeer) return;
    flushListenTelemetry(false);
    handleTrackEnded();
  },
  onError: (msg) => showToast(msg),
});

const carousel = new CoverFlowCarousel(dom.carouselStage, dom.carouselViewport, {
  onSelectTrack: (idx) => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "playIndex", index: idx });
      return;
    }
    playTrackAt(idx, true);
  },
  onTogglePlay: () => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "toggle" });
      return;
    }
    if (!getActiveTrack()) return;
    if (!audio.el.src) {
      playTrackAt(state.activeIndex, true);
    } else {
      audio.togglePlay();
    }
  },
});

const lyricsView = new LyricsView(dom.lyricsScroll, dom.lyricsBadge, dom.lyricsResync, {
  onSeek: (sec) => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "seek", position: sec });
      return;
    }
    audio.seek(sec);
    if (audio.el.paused && getActiveTrack()) {
      audio.play();
    }
    publishLocalState(true);
  },
});

const visualizer = new AudioVisualizer(dom.visualizerCanvas, () => audio.getSpectrumBytes());

/* ==========================================================================
   Persistence, View Switching & Ambient Theme
   ========================================================================== */

function getActiveTrack() {
  if (state.activeIndex < 0 || state.activeIndex >= state.queue.length) return null;
  return state.queue[state.activeIndex];
}

function trackNormKey(track) {
  return normKey(track?.title, track?.artist);
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        queue: state.queue.slice(0, 80),
        activeIndex: Math.min(state.activeIndex, 79),
        quality: state.quality,
        volume: state.volume,
        shuffle: state.shuffle,
        repeat: state.repeat,
        queueMode: state.queueMode,
        savedPlaylists: state.savedPlaylists,
      })
    );
  } catch {
    // Ignore
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.queue)) state.queue = saved.queue;
    if (Number.isInteger(saved.activeIndex)) {
      state.activeIndex = Math.max(-1, Math.min(saved.activeIndex, state.queue.length - 1));
    }
    if (["low", "medium", "high"].includes(saved.quality)) state.quality = saved.quality;
    if (typeof saved.volume === "number") {
      state.volume = Math.max(0, Math.min(1, saved.volume));
      if (state.volume > 0) state.lastNonZeroVolume = state.volume;
    }
    if (typeof saved.shuffle === "boolean") state.shuffle = saved.shuffle;
    if (["off", "all", "one"].includes(saved.repeat)) state.repeat = saved.repeat;
    if (["radio", "playlist"].includes(saved.queueMode)) state.queueMode = saved.queueMode;
    if (Array.isArray(saved.savedPlaylists)) {
      state.savedPlaylists = saved.savedPlaylists.filter((id) => !CURATED_SPOTIFY_IDS.has(id));
    }
  } catch {
    // Ignore
  }
}

let crossfadeInFlightKey = "";
let plannedNextIndex = -1;
let plannedForKey = "";
let preloadedNextKey = "";

function pickNextQueueIndex(fromAutoEnd = true) {
  if (!state.queue.length) return -1;
  if (state.shuffle && state.queue.length > 1) {
    let nextIdx = state.activeIndex;
    while (nextIdx === state.activeIndex) {
      nextIdx = Math.floor(Math.random() * state.queue.length);
    }
    return nextIdx;
  }
  if (state.activeIndex < state.queue.length - 1) return state.activeIndex + 1;
  if (state.repeat === "all" || !fromAutoEnd) return 0;
  return -1;
}

function maybeTriggerCrossfade(currentTime, duration) {
  const cfSecs = Math.max(0, Number(getSettings().crossfadeSecs) || 0);
  if (cfSecs <= 0 || state.remotePeer || audio.el.paused || state.repeat === "one") return;
  if (!duration || duration < cfSecs + 4) return;
  const remaining = duration - currentTime;
  if (remaining <= 0) return;
  const active = getActiveTrack();
  if (!active) return;
  const key = trackNormKey(active);
  if (!key) return;

  const preloadWindow = Math.max(15, cfSecs + 4);
  if (remaining <= preloadWindow) {
    if (plannedForKey !== key || plannedNextIndex < 0 || plannedNextIndex >= state.queue.length) {
      plannedForKey = key;
      plannedNextIndex = pickNextQueueIndex(true);
    }
    const nextTrack = plannedNextIndex >= 0 ? state.queue[plannedNextIndex] : null;
    if (nextTrack?.id) {
      const preloadTag = `${key}->${nextTrack.id}|${state.quality}`;
      if (preloadedNextKey !== preloadTag) {
        preloadedNextKey = preloadTag;
        audio.preloadNext(nextTrack, state.quality);
      }
    }
  }

  if (remaining > cfSecs || crossfadeInFlightKey === key) return;
  const targetIdx = plannedForKey === key ? plannedNextIndex : pickNextQueueIndex(true);
  if (targetIdx < 0) return;

  crossfadeInFlightKey = key;
  const fadeMs = Math.round(Math.min(cfSecs, remaining) * 1000);
  playNext(true, { crossfadeMs: fadeMs, targetIndex: targetIdx });
}

function applyViewDom(targetView) {
  document.body.classList.toggle("view-home", targetView === "home");
  document.body.classList.toggle("view-player", targetView === "player");
  dom.tabHome.classList.toggle("is-active", targetView === "home");
  dom.tabHome.setAttribute("aria-pressed", String(targetView === "home"));
  dom.tabPlayer.classList.toggle("is-active", targetView === "player");
  dom.tabPlayer.setAttribute("aria-pressed", String(targetView === "player"));
  updatePlayerEmptyHint();
  monochromeShell?.onViewChanged?.(targetView);
  visualizer.setState({
    visible: targetView === "player",
    playing: document.body.classList.contains("is-playing"),
  });
}

function flushHomeTasteRefreshIfNeeded() {
  if (state.view === "home" && state.homeTasteDirty) {
    state.homeTasteDirty = false;
    state.homeListenChanges = 0;
    loadHomeFeed(true);
  }
}

function setView(view) {
  const prevView = state.view;
  const nextView = view === "player" ? "player" : "home";
  const changing = prevView !== nextView;
  closeSearch();

  if (!changing) {
    cancelHeroTransition();
    applyViewDom(nextView);
    carousel?.resetHeroState?.();
    if (nextView === "player") wakeCoverNeighbors();
    return;
  }

  // Capture source cover coordinates BEFORE updating DOM or closing drawers.
  // Two modes: horizontal square glide when Now Playing rail is open, or frosted veil focus-pull
  // + subtle center stage bloom when rail is closed. Never touches #dock-vinyl / #dock-art.
  const midFlight = getActiveMorphSnapshot();
  const activeThumb = getActiveTrack()?.thumbnail || "";
  const railSrc = nextView === "player" ? captureRailCoverSource({ allowCached: true }) : null;

  let fsFromRect = null;
  let fsActiveSrc = "";
  if (nextView === "home") {
    if (midFlight) {
      fsFromRect = midFlight.rect;
      fsActiveSrc = midFlight.src;
    } else {
      const activeCard = carousel?.getActiveCardEl?.();
      const liveRect = activeCard?.getBoundingClientRect?.();
      fsFromRect =
        liveRect && liveRect.width >= 60 ? liveRect : carousel?.getRestingActiveRect?.() || null;
      fsActiveSrc =
        activeCard?.querySelector(".cf-card-art")?.currentSrc || activeThumb || "";
    }
  }

  state.view = nextView;

  if (!canRunHeroTransition()) {
    cancelHeroTransition();
    if (nextView === "home") {
      clearTimeout(coverIdleTimer);
      carousel.setIdleFocus(false, true);
      if (state.lyricsOpen) setLyricsOpen(false);
      if (state.queueOpen) setQueueOpen(false);
    }
    applyViewDom(nextView);
    carousel?.resetHeroState?.();
    if (nextView === "player") wakeCoverNeighbors();
    else flushHomeTasteRefreshIfNeeded();
    return;
  }

  if (nextView === "player") {
    const fromRect = midFlight?.rect || railSrc?.rect || null;
    const heroSrc = midFlight?.src || railSrc?.src || "";
    const railWrapEl = railSrc?.wrapEl || null;
    const hasHero = Boolean(fromRect && heroSrc && state.queue.length > 0);
    let toRect = null;
    if (hasHero) {
      carousel.prepareHeroEntrance();
      toRect = carousel.getRestingActiveRect();
    }

    runVeilViewTransition({
      toPlayer: true,
      fromRect: hasHero ? fromRect : null,
      toRect: hasHero ? toRect : null,
      src: hasHero ? heroSrc : "",
      sourceEl: hasHero ? railWrapEl : null,
      getDestEl: hasHero ? () => carousel.getActiveCardEl() : null,
      onSwap: () => {
        applyViewDom("player");
        if (!hasHero) {
          carousel.resetHeroState();
        }
      },
      onRevealStart: () => {
        if (!hasHero) {
          carousel.playStageBloom();
        }
      },
      onRevealDest: () => {
        if (hasHero) carousel.setHeroHidden(false);
      },
      onDone: () => {
        if (hasHero) {
          carousel.setHeroHidden(false);
          carousel.scheduleFanReveal(160, 600);
        } else {
          carousel.resetHeroState();
        }
        // Defer neighbor image decode until transition settles so peak swap never hitches.
        wakeCoverNeighbors();
      },
    });
  } else {
    const railDst = fsFromRect && fsActiveSrc ? captureRailCoverSource({ allowCached: true }) : null;
    const hasHero = Boolean(fsFromRect && fsActiveSrc && railDst);
    if (hasHero && !document.body.classList.contains("view-home")) {
      carousel.prepareHeroExit(190);
    }

    runVeilViewTransition({
      toPlayer: false,
      fromRect: hasHero ? fsFromRect : null,
      toRect: hasHero ? railDst.rect : null,
      src: hasHero ? fsActiveSrc : "",
      sourceEl: null,
      destEl: hasHero ? railDst.wrapEl : null,
      onSwap: () => {
        clearTimeout(coverIdleTimer);
        carousel.setIdleFocus(false, true);
        // Close Fullscreen boxed drawers behind peak frost instead of slamming them pre-fade.
        if (state.lyricsOpen) setLyricsOpen(false);
        if (state.queueOpen) setQueueOpen(false);
        applyViewDom("home");
        carousel.resetHeroState();
      },
      onDone: () => {
        carousel.resetHeroState();
        flushHomeTasteRefreshIfNeeded();
      },
    });
  }
}

function updatePlayerEmptyHint() {
  dom.playerEmptyHint.hidden = state.queue.length > 0;
}

function syncPlaybackVisualState(isPlaying, immediate = false) {
  const playing = Boolean(isPlaying);
  document.body.classList.toggle("is-playing", playing);
  document.body.classList.toggle("is-paused", !playing);
  const pauseZoom = !playing && getSettings().pauseFade !== false;
  carousel.setPaused(pauseZoom, immediate);
  visualizer.setState({ visible: state.view === "player", playing });
  nowPlayingRail?.setPlayState(playing);
  syncPlayingTrackRows();
  if (playing) ensureVisualLoop();
}

function syncPlayingTrackRows() {
  const active = getActiveTrack();
  const activeKey = active ? trackNormKey(active) : "";
  const isPlaying = document.body.classList.contains("is-playing");
  document.querySelectorAll("[data-track-key]").forEach((el) => {
    const matched = Boolean(activeKey && el.dataset.trackKey === activeKey);
    el.classList.toggle("is-current-track", matched);
    el.classList.toggle("is-playing-track", matched && isPlaying);
  });
}

async function upgradeTracksArtworkInDom(tracks, containerEl = null, retriesLeft = 1) {
  if (!tracks || !tracks.length) return;
  const targets = [];
  for (const tr of tracks) {
    if (!tr || !tr.title) continue;
    if (!needsStudioArt(tr.thumbnail)) continue;
    targets.push({
      key: trackNormKey(tr),
      title: tr.title,
      artist: tr.artist || "",
      spotifyId: tr.spotifyId || null,
      thumbnail: tr.thumbnail || "",
      track: tr,
    });
  }
  if (!targets.length) return;

  const artMap = await hydrateStudioArtwork(targets);
  const unresolved = [];
  if (artMap && Object.keys(artMap).length) {
    const active = getActiveTrack();
    const activeKey = active ? trackNormKey(active) : "";
    let queueUpdated = false;

    for (const item of targets) {
      const pair = artMap[item.key];
      if (!pair || !pair.thumbnail) {
        unresolved.push(item.track);
        continue;
      }
      if (!item.track.thumbnailFallback) item.track.thumbnailFallback = item.track.thumbnail || "";
      item.track.thumbnail = pair.thumbnail;
      item.track.artHydrated = true;

      const root = containerEl || document;
      root.querySelectorAll(`[data-track-key="${CSS.escape(item.key)}"] img`).forEach((imgEl) => {
        applyThumbWithFallback(imgEl, pair.thumbnail, item.track.thumbnailFallback || pair.thumbnailFallback);
      });

      for (const qt of state.queue) {
        if (trackNormKey(qt) === item.key && needsStudioArt(qt.thumbnail)) {
          if (!qt.thumbnailFallback) qt.thumbnailFallback = qt.thumbnail || "";
          qt.thumbnail = pair.thumbnail;
          qt.artHydrated = true;
          queueUpdated = true;
        }
      }

      if (activeKey && activeKey === item.key && active) {
        active.thumbnail = pair.thumbnail;
        active.artHydrated = true;
        updateDockTrack(active);
        updateAmbientBackdrop(pair.thumbnail, active.thumbnailFallback || pair.thumbnailFallback);
        carousel.syncTracksInPlace(state.queue, state.activeIndex);
      }
    }

    if (queueUpdated) {
      saveState();
    }
  } else {
    for (const item of targets) unresolved.push(item.track);
  }

  if (unresolved.length && retriesLeft > 0) {
    setTimeout(() => {
      upgradeTracksArtworkInDom(unresolved, containerEl, retriesLeft - 1);
    }, 1800);
  }
}

function sanitizeTrackForRemote(t) {
  return {
    id: t?.id || null,
    spotifyId: t?.spotifyId || null,
    title: String(t?.title || ""),
    artist: String(t?.artist || ""),
    duration: Math.max(0, Math.round(Number(t?.duration) || 0)),
    thumbnail: String(t?.thumbnail || ""),
    thumbnailFallback: String(t?.thumbnailFallback || t?.thumbnail || ""),
    artHydrated: Boolean(t?.artHydrated),
    source: String(t?.source || "youtube"),
  };
}

function resetAmbientToBlack() {
  document.body.classList.remove("has-played-session");
  dom.ambientA.classList.remove("is-visible");
  dom.ambientB.classList.remove("is-visible");
  updateArtworkAccentFromUrl(null);
}

function updateAmbientBackdrop(thumbUrl, fallbackUrl) {
  if (!thumbUrl && !fallbackUrl) {
    updateArtworkAccentFromUrl(null);
    return;
  }
  if (state.hasPlayedSession) {
    document.body.classList.add("has-played-session");
  }

  const applyUrl = (url) => {
    state.ambientSlot = state.ambientSlot === 0 ? 1 : 0;
    const nextEl = state.ambientSlot === 0 ? dom.ambientA : dom.ambientB;
    const prevEl = state.ambientSlot === 0 ? dom.ambientB : dom.ambientA;
    nextEl.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
    nextEl.classList.add("is-visible");
    prevEl.classList.remove("is-visible");
    updateArtworkAccentFromUrl(url);
  };

  const preloader = new Image();
  preloader.referrerPolicy = "no-referrer";
  preloader.onload = () => {
    if (preloader.naturalWidth <= 120 && fallbackUrl && thumbUrl !== fallbackUrl) {
      applyUrl(fallbackUrl);
    } else {
      applyUrl(thumbUrl);
    }
  };
  preloader.onerror = () => {
    if (fallbackUrl) applyUrl(fallbackUrl);
  };
  preloader.src = thumbUrl || fallbackUrl;
}

function updateDockQualityBadge(track) {
  if (!track) {
    dom.dockQualityBadge.hidden = true;
    dom.dockQualityBadge.removeAttribute("data-tier");
    return;
  }
  const meta = track.streamMeta?.[state.quality];
  if (meta && meta.codec && meta.bitrateKbps) {
    const src = meta.source || (track.id?.startsWith("js:") ? "jiosaavn" : "youtube");
    const srcLabel =
      src === "jiosaavn" ? "JioSaavn" : src === "youtube" ? "YouTube" : "";
    dom.dockQualityBadge.textContent = srcLabel
      ? `${srcLabel} · ${meta.codec} ${meta.bitrateKbps}k`
      : `${meta.codec} ${meta.bitrateKbps}k`;
    const tier =
      src === "jiosaavn" && meta.bitrateKbps >= 256
        ? "hq"
        : src === "jiosaavn" && meta.bitrateKbps >= 128
          ? "mid"
          : "standard";
    dom.dockQualityBadge.dataset.tier = tier;
    dom.dockQualityBadge.hidden = false;
  } else {
    const label = track.id?.startsWith("js:")
      ? "JioSaavn"
      : state.quality === "low"
        ? "64k"
        : state.quality === "medium"
          ? "128k"
          : "HQ";
    dom.dockQualityBadge.textContent = label;
    dom.dockQualityBadge.dataset.tier = track.id?.startsWith("js:") ? "hq" : "standard";
    dom.dockQualityBadge.hidden = false;
  }
}

function updateLikeButton(track) {
  const liked = track ? isTrackLiked(track) : false;
  dom.btnLike.classList.toggle("is-liked", liked);
  dom.btnLike.setAttribute("aria-pressed", String(liked));
  dom.btnLike.disabled = !track;
  nowPlayingRail?.syncLike(liked);
}

function updateDockTrack(track) {
  if (!track) {
    dom.dockTitle.textContent = "Nothing Playing";
    dom.dockArtist.textContent = "Pick a track from Home";
    dom.dockArt.hidden = true;
    dom.dockArtPlaceholder.hidden = false;
    dom.dockQualityBadge.hidden = true;
    if (dom.lyricsMiniTitle) dom.lyricsMiniTitle.textContent = "Nothing Playing";
    if (dom.lyricsMiniArtist) dom.lyricsMiniArtist.textContent = "";
    if (dom.lyricsMiniArt) dom.lyricsMiniArt.removeAttribute("src");
    updateLikeButton(null);
    updateScrubberVisual(0, 0, 0);
    nowPlayingRail?.setTrack(null, false);
    return;
  }

  const prevMiniKey = dom.lyricsMiniHeader?.dataset.trackKey || "";
  const nextMiniKey = trackNormKey(track);

  dom.dockTitle.textContent = track.title || "Unknown Title";
  dom.dockArtist.textContent = track.artist || "Unknown Artist";
  dom.dockArt.hidden = false;
  dom.dockArtPlaceholder.hidden = true;
  applyThumbWithFallback(dom.dockArt, track.thumbnail, track.thumbnailFallback);
  if (dom.lyricsMiniTitle) dom.lyricsMiniTitle.textContent = track.title || "Unknown Title";
  if (dom.lyricsMiniArtist) dom.lyricsMiniArtist.textContent = track.artist || "Unknown Artist";
  if (dom.lyricsMiniArt) {
    applyThumbWithFallback(dom.lyricsMiniArt, track.thumbnail, track.thumbnailFallback);
  }
  if (dom.lyricsMiniHeader) {
    dom.lyricsMiniHeader.dataset.trackKey = nextMiniKey;
  }
  if (
    dom.lyricsMiniArtWrap &&
    prevMiniKey &&
    prevMiniKey !== nextMiniKey &&
    state.lyricsOpen &&
    document.body.classList.contains("is-mobile")
  ) {
    dom.lyricsMiniArtWrap.classList.remove("is-flipping");
    void dom.lyricsMiniArtWrap.offsetWidth;
    dom.lyricsMiniArtWrap.classList.add("is-flipping");
  }
  updateDockQualityBadge(track);
  updateLikeButton(track);
  updateScrubberVisual(0, 0, track.duration || 0);
  nowPlayingRail?.setTrack(track, document.body.classList.contains("is-playing"));
}

/* ==========================================================================
   Core Playback + Instant Skip Audio Head Prefetch + Quality Switching
   ========================================================================== */

async function playTrackAt(index, autoplay = true, resumeTime = 0, opts = {}) {
  if (index < 0 || index >= state.queue.length) return;
  const reqSeq = ++playRequestSeq;
  crossfadeInFlightKey = "";
  plannedNextIndex = -1;
  plannedForKey = "";
  preloadedNextKey = "";
  if (!opts?.crossfadeMs) {
    audio.cancelFade();
  }

  const track = state.queue[index];
  if (
    resumeTime <= 0 &&
    activeListenTrack &&
    trackNormKey(activeListenTrack) !== trackNormKey(track)
  ) {
    flushListenTelemetry(true);
  }

  state.activeIndex = index;
  if (autoplay) {
    state.hasPlayedSession = true;
    syncPlaybackVisualState(true);
    recordTrackStart(track);
    monochromeShell?.onTrackStarted?.();
    if (isDesktopHome()) nowPlayingRail?.onTrackStarted();
  }
  if (resumeTime <= 0) {
    resetListenTelemetry(track);
  }

  updatePlayerEmptyHint();
  const shouldReturnToIdle =
    Boolean(opts?.fromKeyboard) &&
    !state.lyricsOpen &&
    !state.queueOpen &&
    state.view === "player" &&
    !document.body.classList.contains("is-mobile") &&
    !document.body.classList.contains("is-tv") &&
    Boolean(carousel?.isIdleOrReturning?.());
  carousel.setActiveIndex(index, false, { returnToIdle: shouldReturnToIdle });
  if (shouldReturnToIdle) {
    clearTimeout(coverIdleTimer);
  } else {
    wakeCoverNeighbors();
  }
  updateDockTrack(track);
  updateAmbientBackdrop(track.thumbnail, track.thumbnailFallback);
  renderQueueDrawer();
  syncPlayingTrackRows();
  if (needsStudioArt(track.thumbnail)) {
    upgradeTracksArtworkInDom([track]);
  }
  saveState();
  publishLocalState(true);

  if (resumeTime <= 0) {
    loadLyricsForTrack(track);
  }

  // Resolve JioSaavn (preferred) or YouTube audio ID on-the-fly, and upgrade legacy YT-ID queue items
  const needsUpgrade = track.id && !track.id.startsWith("js:");
  if (!track.id || needsUpgrade) {
    if (!track.id) dom.btnPlay.classList.add("is-loading");
    if (resolveAbort) resolveAbort.abort();
    resolveAbort = new AbortController();
    try {
      const matched = await resolveYouTubeMatch(
        track.title,
        track.artist,
        track.duration || 0,
        resolveAbort.signal,
        needsUpgrade ? "jiosaavn" : ""
      );
      if (reqSeq !== playRequestSeq) return;
      if (matched?.videoId && (!needsUpgrade || matched.videoId.startsWith("js:"))) {
        track.id = matched.videoId;
        track.streamMeta = {};
        if (!track.duration && matched.duration) track.duration = matched.duration;
        if (matched.thumbnail && !track.thumbnail) {
          track.thumbnail = matched.thumbnail;
          track.thumbnailFallback = matched.thumbnailFallback || matched.thumbnail;
          updateDockTrack(track);
          updateAmbientBackdrop(track.thumbnail, track.thumbnailFallback);
          carousel.syncTracksInPlace(state.queue, state.activeIndex);
        }
        saveState();
      }
    } catch (err) {
      if (err.name === "AbortError" || reqSeq !== playRequestSeq) return;
      if (!track.id) {
        dom.btnPlay.classList.remove("is-loading");
        showToast(`Couldn't find audio for "${track.title}". Skipping...`);
        setTimeout(() => {
          if (reqSeq === playRequestSeq) playNext(true);
        }, 900);
        return;
      }
    }
  }

  if (reqSeq !== playRequestSeq) return;
  if (Number(opts?.crossfadeMs) > 0 && resumeTime <= 0) {
    audio.crossfadeTo(track, state.quality, Number(opts.crossfadeMs), autoplay);
  } else {
    audio.loadAndPlay(track, autoplay, state.quality, resumeTime, {
      fadeInMs: Number(opts?.fadeInMs) || 0,
    });
  }

  // Query live codec/bitrate metadata if not yet known on this track
  if (!track.streamMeta?.[state.quality]) {
    prepareTrack({ videoId: track.id, quality: state.quality })
      .then((res) => {
        track.streamMeta = track.streamMeta || {};
        track.streamMeta[state.quality] = {
          codec: res.codec,
          bitrateKbps: res.bitrateKbps,
          source: res.source || (track.id?.startsWith("js:") ? "jiosaavn" : "youtube"),
        };
        preparedKeys.add(`${track.id}|${state.quality}`);
        if (getActiveTrack() === track) {
          updateDockQualityBadge(track);
        }
      })
      .catch(() => {});
  }

  // Keep existing upcoming queue intact on skips; only append radio tracks when buffer runs low.
  // Queue is rebuilt only on explicit Refresh Up Next or Dislike.
  if (state.queueMode === "radio") {
    ensureInfiniteQueue(track);
  }
  scheduleNeighborPrefetch();
}

function clearPrefetchTimers() {
  prefetchTimers.forEach((t) => clearTimeout(t));
  prefetchTimers = [];
}

function scheduleNeighborPrefetch() {
  clearPrefetchTimers();
  const q = state.quality;
  const targets = [
    { offset: 1, delayMs: 0 },
    { offset: 2, delayMs: 450 },
    { offset: -1, delayMs: 1000 },
  ];

  targets.forEach(({ offset, delayMs }) => {
    const timer = setTimeout(async () => {
      const idx = state.activeIndex + offset;
      if (idx < 0 || idx >= state.queue.length) return;
      const tr = state.queue[idx];
      if (!tr) return;

      const cacheKey = `${tr.id || trackNormKey(tr)}|${q}`;
      if (offset === 1 && idx === state.activeIndex + 1 && state.quality === q && tr.id) {
        audio.preloadNext(tr, q);
      }
      if (preparedKeys.has(cacheKey)) return;

      try {
        const res = await prepareTrack({
          videoId: tr.id || "",
          title: tr.title || "",
          artist: tr.artist || "",
          duration: tr.duration || 0,
          quality: q,
        });
        if (!tr.id && res.videoId) tr.id = res.videoId;
        tr.streamMeta = tr.streamMeta || {};
        tr.streamMeta[q] = {
          codec: res.codec,
          bitrateKbps: res.bitrateKbps,
          source: res.source || (tr.id?.startsWith("js:") ? "jiosaavn" : "youtube"),
        };
        preparedKeys.add(`${tr.id}|${q}`);
        preparedKeys.add(cacheKey);
        if (offset === 1 && idx === state.activeIndex + 1 && state.quality === q && tr.id) {
          audio.preloadNext(tr, q);
        }
        saveState();
      } catch {
        // Non-fatal background prefetch miss
      }
    }, delayMs);
    prefetchTimers.push(timer);
  });
}

function setQuality(nextQuality) {
  if (!["low", "medium", "high"].includes(nextQuality)) return;
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "setQuality", quality: nextQuality });
    return;
  }
  if (state.quality === nextQuality) return;

  state.quality = nextQuality;
  updateQualityUI();
  monochromeShell?.onQualityChanged?.();
  saveState();
  publishLocalState(true);

  const active = getActiveTrack();
  if (active && audio.el.src) {
    const resume = audio.currentTime;
    const wasPlaying = !audio.el.paused;
    updateDockQualityBadge(active);
    playTrackAt(state.activeIndex, wasPlaying, resume);
    showToast(`Quality: ${QUALITY_HINTS[nextQuality]}`);
  } else {
    showToast(`Quality set to ${QUALITY_HINTS[nextQuality]}`);
  }
}

function updateQualityUI() {
  dom.menuQualityHint.textContent = QUALITY_HINTS[state.quality] || "Best Available";
  dom.qualitySegmented.querySelectorAll(".quality-seg").forEach((btn) => {
    const active = btn.dataset.quality === state.quality;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });
  updateDockQualityBadge(getActiveTrack());
}

function bindHoverPreResolve(rowEl, track) {
  if (!track || track.id) return;
  let hoverTimer = null;
  rowEl.addEventListener("pointerenter", () => {
    if (track.id) return;
    hoverTimer = setTimeout(() => {
      if (track.id) return;
      resolveYouTubeMatch(track.title, track.artist, track.duration || 0)
        .then((m) => {
          if (!track.id && m?.videoId) track.id = m.videoId;
        })
        .catch(() => {});
    }, 180);
  });
  rowEl.addEventListener("pointerleave", () => {
    clearTimeout(hoverTimer);
  });
}

async function fetchAndAppendRadioTracks(anchor, signal, reqSeq) {
  const existingIds = state.queue.map((t) => t.id).filter(Boolean);
  const existingKeys = new Set(state.queue.map(trackNormKey));

  const fresh = await fetchSmartRadio(
    buildRadioPayload(anchor, existingIds, Array.from(existingKeys), 25),
    signal
  );
  if (reqSeq !== radioRequestSeq) return;

  const toAppend = [];
  for (const tr of fresh) {
    const k = trackNormKey(tr);
    if (existingKeys.has(k)) continue;
    if (tr.id && existingIds.includes(tr.id)) continue;
    existingKeys.add(k);
    toAppend.push({ ...tr, _auto: true });
  }

  if (toAppend.length > 0) {
    state.queue.push(...toAppend);
    carousel.syncTracksInPlace(state.queue, state.activeIndex);
    saveState();
    scheduleNeighborPrefetch();
  }
}

async function rebuildRadioTail(seedTrack = null) {
  const anchor = seedTrack || getActiveTrack();
  if (!anchor) return;

  if (radioAbort) radioAbort.abort();
  radioAbort = new AbortController();
  const reqSeq = ++radioRequestSeq;

  // Drop unplayed auto-generated tracks while keeping manually added tracks
  const preservedHead = state.queue.slice(0, state.activeIndex + 1);
  const manualUpcoming = state.queue
    .slice(state.activeIndex + 1)
    .filter((t) => !t._auto);
  state.queue = [...preservedHead, ...manualUpcoming];
  carousel.syncTracksInPlace(state.queue, state.activeIndex);

  state.radioFetching = true;
  renderQueueDrawer();

  try {
    await fetchAndAppendRadioTracks(anchor, radioAbort.signal, reqSeq);
  } catch (err) {
    if (err?.name === "AbortError") return;
  } finally {
    if (reqSeq === radioRequestSeq) {
      state.radioFetching = false;
      renderQueueDrawer();
    }
  }
}

async function ensureInfiniteQueue(seedTrack = null) {
  const remainingAhead = state.queue.length - 1 - state.activeIndex;
  if (state.radioFetching || remainingAhead >= INFINITE_BUFFER_AHEAD) return;

  const anchor = seedTrack || getActiveTrack() || state.queue[state.queue.length - 1];
  if (!anchor) return;

  if (radioAbort) radioAbort.abort();
  radioAbort = new AbortController();
  const reqSeq = ++radioRequestSeq;

  state.radioFetching = true;
  renderQueueDrawer();
  try {
    await fetchAndAppendRadioTracks(anchor, radioAbort.signal, reqSeq);
  } catch (err) {
    if (err?.name === "AbortError") return;
  } finally {
    if (reqSeq === radioRequestSeq) {
      state.radioFetching = false;
      renderQueueDrawer();
    }
  }
}

function syncTranslateButtons(active, loading = false) {
  if (dom.btnLyricsTranslate) {
    dom.btnLyricsTranslate.classList.toggle("is-active", Boolean(active));
    dom.btnLyricsTranslate.classList.toggle("is-loading", Boolean(loading));
    dom.btnLyricsTranslate.setAttribute("aria-pressed", String(Boolean(active)));
  }
  nowPlayingRail?.setTranslateState?.(active, loading);
}

async function applyLyricsTranslation(track, data, notifySameLang = true) {
  if (lyricsTranslateAbort) lyricsTranslateAbort.abort();
  const lines =
    Array.isArray(data?.lines) && data.lines.length > 0
      ? data.lines.map((l) => l.text || "")
      : data?.plainLyrics
        ? data.plainLyrics.split("\n")
        : [];
  if (!lines.length) return;
  const cacheKey = `${trackNormKey(track)}|${data?.source || ""}|en`;
  const cached = lyricsTranslationCache.get(cacheKey);
  if (cached) {
    if (cached.detectedLang === "en" && notifySameLang) {
      showToast("Already in English");
    }
    lyricsView.setTranslations(cached.detectedLang === "en" ? null : cached.lines);
    nowPlayingRail?.setLyricsTranslations?.(cached.detectedLang === "en" ? null : cached.lines);
    syncTranslateButtons(lyricsTranslateOn, false);
    return;
  }
  lyricsTranslateAbort = new AbortController();
  syncTranslateButtons(lyricsTranslateOn, true);
  try {
    const res = await translateLyrics(lines, "en", lyricsTranslateAbort.signal);
    lyricsTranslationCache.set(cacheKey, res);
    if (currentLyricsData !== data) return;
    if (res.detectedLang === "en") {
      if (notifySameLang) showToast("Already in English");
      lyricsView.setTranslations(null);
      nowPlayingRail?.setLyricsTranslations?.(null);
    } else {
      lyricsView.setTranslations(res.lines);
      nowPlayingRail?.setLyricsTranslations?.(res.lines);
    }
  } catch (err) {
    if (err?.name !== "AbortError") {
      showToast("Could not translate lyrics");
    }
  } finally {
    syncTranslateButtons(lyricsTranslateOn, false);
  }
}

function toggleLyricsTranslate() {
  lyricsTranslateOn = !lyricsTranslateOn;
  if (!lyricsTranslateOn) {
    if (lyricsTranslateAbort) lyricsTranslateAbort.abort();
    lyricsView.setTranslations(null);
    nowPlayingRail?.setLyricsTranslations?.(null);
    syncTranslateButtons(false, false);
    return;
  }
  syncTranslateButtons(true, false);
  const track = getActiveTrack();
  if (track && currentLyricsData?.found) {
    applyLyricsTranslation(track, currentLyricsData, true);
  }
}

async function loadLyricsForTrack(track, overrideTitle = null, overrideArtist = null) {
  if (lyricsAbort) lyricsAbort.abort();
  lyricsAbort = new AbortController();

  const queryTitle = overrideTitle ?? track.title;
  const queryArtist = overrideArtist ?? track.artist;

  dom.lyricsManualTitle.value = queryTitle || "";
  dom.lyricsManualArtist.value = queryArtist || "";
  lyricsView.setLoading();
  nowPlayingRail?.setLyricsLoading();

  try {
    const data = await fetchLyrics(
      queryTitle,
      queryArtist,
      track.duration || 0,
      lyricsAbort.signal
    );
    currentLyricsData = data;
    lyricsView.setData(data);
    lyricsView.syncTime(audio.currentTime, true);
    nowPlayingRail?.setLyricsData(data);
    nowPlayingRail?.syncLyricsTime(audio.currentTime, true);
    if (lyricsTranslateOn) {
      applyLyricsTranslation(track, data, false);
    } else {
      lyricsView.setTranslations(null);
      nowPlayingRail?.setLyricsTranslations?.(null);
    }
    if ((state.lyricsOpen || (isDesktopHome() && nowPlayingRail?.isKaraokeActive())) && audio.isPlaying && (lyricsView.mode === "karaoke" || nowPlayingRail?.isKaraokeActive())) {
      ensureVisualLoop();
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    lyricsView.setData({ found: false });
    nowPlayingRail?.setLyricsData({ found: false });
  }
}

function handleTrackEnded() {
  if (monochromeShell?.onTrackEndedCheckSleep?.()) {
    return;
  }
  if (state.repeat === "one") {
    audio.seek(0);
    audio.play();
    return;
  }
  playNext(true);
}

function playNext(fromAutoEnd = false, opts = {}) {
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "next" });
    return;
  }
  if (!state.queue.length) return;

  if (
    Number.isInteger(opts?.targetIndex) &&
    opts.targetIndex >= 0 &&
    opts.targetIndex < state.queue.length
  ) {
    playTrackAt(opts.targetIndex, true, 0, opts);
    return;
  }

  const nextIdx = pickNextQueueIndex(fromAutoEnd);
  if (nextIdx >= 0) {
    playTrackAt(nextIdx, true, 0, opts);
  }
}

function playPrev(opts = {}) {
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "prev" });
    return;
  }
  if (!state.queue.length) return;
  if (audio.currentTime > 3.5) {
    audio.seek(0);
    return;
  }
  if (state.activeIndex > 0) {
    playTrackAt(state.activeIndex - 1, true, 0, opts);
  } else if (state.repeat === "all") {
    playTrackAt(state.queue.length - 1, true, 0, opts);
  } else {
    audio.seek(0);
  }
}

function startSmartQueueForTrack(clickedTrack, switchToPlayer = true) {
  if (!clickedTrack || !clickedTrack.title) return;
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "playTrack", track: sanitizeTrackForRemote(clickedTrack) });
    if (switchToPlayer) setView("player");
    closeSearch();
    return;
  }

  const clickedKey = trackNormKey(clickedTrack);
  const leftHistory = [];
  if (state.activeIndex >= 0 && state.queue.length > 0) {
    const recentSlice = state.queue.slice(
      Math.max(0, state.activeIndex - 1),
      state.activeIndex + 1
    );
    const seen = new Set([clickedKey]);
    for (const item of recentSlice) {
      const k = trackNormKey(item);
      if (!seen.has(k)) {
        seen.add(k);
        leftHistory.push({ ...item, _auto: false });
      }
    }
  }

  state.queueMode = "radio";
  state.queue = [...leftHistory, { ...clickedTrack, _auto: false }];
  state.activeIndex = leftHistory.length;

  carousel.setTracks(state.queue, state.activeIndex, true);
  if (switchToPlayer) setView("player");
  playTrackAt(state.activeIndex, true);
  closeSearch();
}

function startPlaylistPlayback(tracks, startIndex = 0, shuffleStart = false, switchToPlayer = false) {
  if (!tracks || !tracks.length) return;
  if (state.remotePeer) {
    dispatchRemoteCommand({
      action: "playPlaylist",
      tracks: tracks.slice(0, 60).map(sanitizeTrackForRemote),
      startIndex,
      shuffleStart,
    });
    if (switchToPlayer) setView("player");
    return;
  }
  let ordered = tracks.map((t) => ({ ...t, _auto: false }));
  let targetIdx = startIndex;

  if (shuffleStart) {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
    targetIdx = 0;
  }

  state.queueMode = "playlist";
  state.queue = ordered;
  state.activeIndex = targetIdx;
  carousel.setTracks(state.queue, state.activeIndex, true);
  if (switchToPlayer) setView("player");
  playTrackAt(state.activeIndex, true);
}

function addTrackToQueue(track) {
  if (!track || !track.title) return false;
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "addToQueue", track: sanitizeTrackForRemote(track) });
    showToast(`Added "${track.title}" to ${state.remotePeer.name}`);
    return true;
  }
  const k = trackNormKey(track);
  if (state.queue.some((t) => trackNormKey(t) === k)) {
    showToast("Already in queue");
    return false;
  }

  const wasEmpty = state.queue.length === 0;
  recordQueueAdd(track);
  state.queue.push({ ...track, _auto: false });
  updatePlayerEmptyHint();
  if (wasEmpty) {
    carousel.setTracks(state.queue, 0, true);
    playTrackAt(0, true);
  } else {
    carousel.syncTracksInPlace(state.queue, state.activeIndex);
    renderQueueDrawer();
    saveState();
    scheduleNeighborPrefetch();
    showToast(`Added "${track.title}" to queue`);
  }
  return true;
}

/* ==========================================================================
   HOME VIEW: Spotify Playlists, 28+ Recommendations & Playlist Detail
   ========================================================================== */

function updateGreeting() {
  if (!dom.homeGreeting) return;
  dom.homeGreeting.textContent = "Home";
}

function formatTotalRuntime(tracks = []) {
  const totalSec = tracks.reduce((s, t) => s + (Number(t?.duration) || 0), 0);
  if (totalSec < 60) return "";
  const mins = Math.round(totalSec / 60);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

function renderHomeSkeleton() {
  dom.homePlaylistsShelf.innerHTML = Array.from({ length: 6 })
    .map(
      () => `
      <div class="playlist-card" style="pointer-events:none">
        <div class="shimmer-box" style="width:100%;aspect-ratio:1/1;border-radius:14px"></div>
        <div class="shimmer-box" style="height:14px;width:78%;margin-top:12px"></div>
        <div class="shimmer-box" style="height:11px;width:52%;margin-top:6px"></div>
      </div>`
    )
    .join("");

  dom.homeRecommendedGrid.innerHTML = Array.from({ length: 12 })
    .map(
      () => `
      <div class="home-track-row" style="pointer-events:none">
        <div class="shimmer-box" style="width:48px;height:48px;flex-shrink:0"></div>
        <div style="flex:1">
          <div class="shimmer-box" style="height:14px;width:66%;margin-bottom:7px"></div>
          <div class="shimmer-box" style="height:11px;width:42%"></div>
        </div>
      </div>`
    )
    .join("");
}

function createPlaylistCard(pl) {
  const card = document.createElement("article");
  card.className = "playlist-card";
  card.tabIndex = 0;

  const artWrap = document.createElement("div");
  artWrap.className = "playlist-card-art-wrap";

  const img = document.createElement("img");
  img.className = "playlist-card-art";
  img.alt = pl.name;
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  applyThumbWithFallback(img, pl.cover, pl.cover);

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "playlist-card-play";
  playBtn.setAttribute("aria-label", `Play ${pl.name}`);
  playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
  playBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    showToast(`Loading ${pl.name}...`);
    try {
      const token = await getValidSpotifyToken();
      const full = await fetchSpotifyPlaylist(pl.id, token);
      startPlaylistPlayback(full.tracks, 0, false);
    } catch (err) {
      showToast(err.message || "Could not load playlist");
    }
  });

  artWrap.appendChild(img);
  artWrap.appendChild(playBtn);

  const title = document.createElement("div");
  title.className = "playlist-card-title";
  title.textContent = pl.name;

  const sub = document.createElement("div");
  sub.className = "playlist-card-sub";
  sub.textContent = `${pl.subtitle || "Spotify"}${pl.trackCount ? ` · ${pl.trackCount} tracks` : ""}`;

  card.appendChild(artWrap);
  card.appendChild(title);
  card.appendChild(sub);

  card.addEventListener("click", () => openPlaylistDetail(pl.id));
  bindCardKeyboard(card, () => openPlaylistDetail(pl.id));
  return card;
}

function createHomeTrackRow(track, collection, opts = {}) {
  const row = document.createElement("div");
  const key = trackNormKey(track);
  const hasRank = Number.isInteger(opts.rankIndex);
  const isCompact = Boolean(opts.compactGrid);
  row.className = `home-track-row is-editorial${hasRank ? " has-rank" : ""}${opts.hideArt ? " is-album-track" : ""}${isCompact ? " is-am-compact" : ""}`;
  row.dataset.trackKey = key;
  row.tabIndex = 0;
  const active = getActiveTrack();
  if (active && trackNormKey(active) === key) {
    row.classList.add("is-current-track");
    if (document.body.classList.contains("is-playing")) {
      row.classList.add("is-playing-track");
    }
  }

  if (hasRank) {
    const rankEl = document.createElement("span");
    rankEl.className = "row-rank-num";
    rankEl.textContent = opts.hideArt
      ? String(opts.rankIndex)
      : String(opts.rankIndex).padStart(2, "0");
    const playGlyph = document.createElement("span");
    playGlyph.className = "row-rank-play";
    playGlyph.setAttribute("aria-hidden", "true");
    playGlyph.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
    const rankWrap = document.createElement("span");
    rankWrap.className = "row-rank-cell";
    rankWrap.appendChild(rankEl);
    rankWrap.appendChild(playGlyph);
    row.appendChild(rankWrap);
  }

  if (!opts.hideArt) {
    const artWrap = document.createElement("div");
    artWrap.className = "am-row-art-wrap";
    const img = document.createElement("img");
    img.className = "home-track-art";
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, track.thumbnail, track.thumbnailFallback);
    artWrap.appendChild(img);
    if (isCompact) {
      const overlay = document.createElement("span");
      overlay.className = "am-row-play-overlay";
      overlay.setAttribute("aria-hidden", "true");
      overlay.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
      artWrap.appendChild(overlay);
    }
    row.appendChild(artWrap);
  }

  const meta = document.createElement("div");
  meta.className = "home-track-meta";
  const titleEl = document.createElement("div");
  titleEl.className = "home-track-title";
  titleEl.textContent = track.title;
  const artistEl = document.createElement("div");
  artistEl.className = "home-track-artist";
  const artistBtn = document.createElement("button");
  artistBtn.type = "button";
  artistBtn.className = "artist-link";
  artistBtn.textContent = track.artist || "Unknown Artist";
  artistBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    monochromeShell?.openArtistPage?.({
      name: primaryArtistName(track.artist),
      picture: track.thumbnail || "",
    });
  });
  artistEl.appendChild(artistBtn);
  if (track.reason && !opts.hideArt) {
    const reasonSpan = document.createElement("span");
    reasonSpan.textContent = ` · ${track.reason}`;
    artistEl.appendChild(reasonSpan);
  }
  meta.appendChild(titleEl);
  meta.appendChild(artistEl);

  const dur = document.createElement("span");
  dur.className = "home-track-dur";
  dur.textContent = formatTime(track.duration);

  const likeBtn = document.createElement("button");
  likeBtn.type = "button";
  likeBtn.className = `mono-row-icon-btn row-hover-action${isTrackLiked(track) ? " is-liked" : ""}`;
  likeBtn.title = "Like track";
  likeBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 20.4s-7.2-4.6-9.4-8.8C1.1 8.7 2.8 5 6.3 4.6c2-.2 3.7.8 4.7 2.2 1-1.4 2.7-2.4 4.7-2.2 3.5.4 5.2 4.1 3.7 7-2.2 4.2-9.4 8.8-9.4 8.8Z"/></svg>`;
  likeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const liked = toggleLikeTrack(track);
    likeBtn.classList.toggle("is-liked", liked);
    updateLikeButton(getActiveTrack());
    monochromeShell?.onLikeChanged?.();
  });

  const plBtn = document.createElement("button");
  plBtn.type = "button";
  plBtn.className = "mono-row-icon-btn row-hover-action";
  plBtn.title = "Add to playlist";
  plBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 6h12M4 12h12M4 18h8M19 15v6M16 18h6"/></svg>`;
  plBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    monochromeShell?.openPlaylistPicker?.(track);
  });

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "search-add-btn row-hover-action";
  addBtn.title = "Add to queue";
  addBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>`;
  addBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const added = addTrackToQueue(track);
    if (added) {
      addBtn.classList.add("is-added");
      addBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    }
  });

  const activate = () => {
    if (opts.playAsCollection && Array.isArray(collection) && collection.length > 1) {
      const startIdx = Number.isInteger(opts.startIndex)
        ? opts.startIndex
        : Math.max(0, collection.indexOf(track));
      startPlaylistPlayback(collection, startIdx, false, false);
    } else {
      startSmartQueueForTrack(track, false);
    }
  };

  bindHoverPreResolve(row, track);
  row.addEventListener("click", activate);
  bindCardKeyboard(row, activate);

  row.appendChild(meta);
  row.appendChild(dur);
  row.appendChild(likeBtn);
  row.appendChild(plBtn);
  row.appendChild(addBtn);
  return row;
}

function createMixCard(mix, idx) {
  const card = document.createElement("article");
  card.className = "playlist-card mix-card";
  card.tabIndex = 0;

  const artWrap = document.createElement("div");
  artWrap.className = "playlist-card-art-wrap";

  const img = document.createElement("img");
  img.className = "playlist-card-art";
  img.alt = mix.name;
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  applyThumbWithFallback(img, mix.cover, mix.cover);

  const badge = document.createElement("span");
  badge.className = `mix-badge ${mix.source === "discover-weekly" ? "is-discover" : `mix-accent-${(idx % 3) + 1}`}`;
  badge.textContent = mix.source === "discover-weekly" ? "DISCOVER" : `MIX 0${idx + 1}`;

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "playlist-card-play";
  playBtn.setAttribute("aria-label", `Play ${mix.name}`);
  playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
  playBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    startPlaylistPlayback(mix.tracks, 0, false);
  });

  artWrap.appendChild(img);
  artWrap.appendChild(badge);
  artWrap.appendChild(playBtn);

  const title = document.createElement("div");
  title.className = "playlist-card-title";
  title.textContent = mix.name;

  const sub = document.createElement("div");
  sub.className = "playlist-card-sub";
  sub.textContent = mix.subtitle || `${mix.tracks.length} tracks`;

  card.appendChild(artWrap);
  card.appendChild(title);
  card.appendChild(sub);

  card.addEventListener("click", () => openLocalPlaylistDetail(mix));
  bindCardKeyboard(card, () => openLocalPlaylistDetail(mix));
  return card;
}

const tasteRelatedCache = new Map();
let tasteSearchTimer = null;
let tasteSearchAbort = null;
let tasteRelatedSeq = 0;
let tasteLastSearchArtists = [];
let tasteLastRelated = { anchor: "", artists: [] };

function scheduleTasteHomeRefresh() {
  clearTimeout(tasteRefreshTimer);
  tasteRefreshTimer = setTimeout(() => {
    loadHomeFeed(true);
  }, 420);
}

function renderTasteRelatedRow(anchorName = "", relatedArtists = []) {
  if (!dom.tasteRelatedRow || !dom.tasteRelatedChips || !dom.tasteRelatedLabel) return;
  const selected = new Set(getStarterSeeds().map((s) => s.toLowerCase()));
  const shownChipNames = new Set(
    Array.from(dom.tasteChips?.querySelectorAll(".taste-chip") || []).map((el) =>
      (el.dataset.artistName || el.textContent || "").trim().toLowerCase()
    )
  );
  const picks = (relatedArtists || [])
    .filter((a) => {
      const n = String(a?.name || "").trim().toLowerCase();
      return n && !selected.has(n) && !shownChipNames.has(n);
    })
    .slice(0, 3);

  tasteLastRelated = { anchor: anchorName, artists: picks };
  if (!anchorName || !picks.length) {
    dom.tasteRelatedRow.hidden = true;
    dom.tasteRelatedChips.innerHTML = "";
    return;
  }

  dom.tasteRelatedLabel.textContent = `Because you picked ${anchorName}`;
  dom.tasteRelatedChips.innerHTML = "";
  const frag = document.createDocumentFragment();
  picks.forEach((artist) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "taste-chip is-related";
    btn.dataset.artistName = artist.name;
    btn.textContent = `+ ${artist.name}`;
    btn.addEventListener("click", () => {
      const on = toggleStarterSeed(artist.name);
      renderTasteChips();
      scheduleTasteHomeRefresh();
      if (on) {
        loadTasteRelatedSuggestions(artist);
      } else {
        renderTasteRelatedRow(tasteLastRelated.anchor, tasteLastRelated.artists);
      }
    });
    frag.appendChild(btn);
  });
  dom.tasteRelatedChips.appendChild(frag);
  dom.tasteRelatedRow.hidden = false;
}

async function loadTasteRelatedSuggestions(artist) {
  const name = String(artist?.name || "").trim();
  if (!name) return;
  const cacheKey = `${artist?.id || ""}|${name.toLowerCase()}`;
  const seq = ++tasteRelatedSeq;

  if (tasteRelatedCache.has(cacheKey)) {
    renderTasteRelatedRow(name, tasteRelatedCache.get(cacheKey));
    return;
  }
  try {
    const detail = await fetchArtistDetail({ id: artist?.id || "", name });
    if (seq !== tasteRelatedSeq) return;
    const list = Array.isArray(detail?.relatedArtists) ? detail.relatedArtists : [];
    tasteRelatedCache.set(cacheKey, list);
    renderTasteRelatedRow(name, list);
  } catch {
    if (seq === tasteRelatedSeq) {
      renderTasteRelatedRow("", []);
    }
  }
}

function handleTasteArtistToggle(artist, btnEl = null) {
  const name = String(artist?.name || "").trim();
  if (!name) return false;
  const on = toggleStarterSeed(name);
  if (btnEl) btnEl.classList.toggle("is-selected", on);
  renderTasteChips();
  scheduleTasteHomeRefresh();
  if (on) {
    loadTasteRelatedSuggestions(artist);
  } else if (tasteLastRelated.anchor.toLowerCase() === name.toLowerCase()) {
    renderTasteRelatedRow("", []);
  } else {
    renderTasteRelatedRow(tasteLastRelated.anchor, tasteLastRelated.artists);
  }
  return on;
}

function renderTasteChips() {
  if (!dom.tasteChips) return;
  const savedSeeds = getStarterSeeds();
  const selected = new Set(savedSeeds.map((s) => s.toLowerCase()));
  const ordered = [];
  const seen = new Set();

  // Show user-searched custom seeds first (so they remain visible and easy to toggle off)
  savedSeeds.forEach((name) => {
    const key = name.toLowerCase();
    if (key && !seen.has(key)) {
      seen.add(key);
      ordered.push(name);
    }
  });
  STARTER_ARTIST_SEEDS.forEach((name) => {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(name);
    }
  });

  dom.tasteChips.innerHTML = "";
  const frag = document.createDocumentFragment();
  ordered.forEach((artist) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.artistName = artist;
    btn.className = `taste-chip${selected.has(artist.toLowerCase()) ? " is-selected" : ""}`;
    btn.textContent = artist;
    btn.addEventListener("click", () => handleTasteArtistToggle({ name: artist }, btn));
    frag.appendChild(btn);
  });
  dom.tasteChips.appendChild(frag);
  dom.tasteSearchResults?.querySelectorAll(".taste-search-chip").forEach((el) => {
    const n = (el.dataset.artistName || el.textContent || "").trim().toLowerCase();
    el.classList.toggle("is-selected", selected.has(n));
  });
}

function renderTasteSearchResults(artists = [], query = "") {
  if (!dom.tasteSearchResults) return;
  tasteLastSearchArtists = artists;
  if (!query) {
    dom.tasteSearchResults.hidden = true;
    dom.tasteSearchResults.innerHTML = "";
    return;
  }
  const selected = new Set(getStarterSeeds().map((s) => s.toLowerCase()));
  dom.tasteSearchResults.innerHTML = "";
  if (!artists.length) {
    dom.tasteSearchResults.innerHTML = `<span class="taste-search-empty">No matching artists found for "${query.replace(/[<>&"]/g, "")}"</span>`;
    dom.tasteSearchResults.hidden = false;
    return;
  }
  const frag = document.createDocumentFragment();
  artists.slice(0, 6).forEach((artist) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.artistName = artist.name;
    const isSelected = selected.has(String(artist.name || "").toLowerCase());
    btn.className = `taste-search-chip${isSelected ? " is-selected" : ""}`;
    if (artist.picture) {
      const img = document.createElement("img");
      img.className = "taste-search-avatar";
      img.src = artist.picture;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.loading = "lazy";
      btn.appendChild(img);
    }
    const label = document.createElement("span");
    label.textContent = artist.name;
    btn.appendChild(label);
    btn.addEventListener("click", () => {
      handleTasteArtistToggle(artist, btn);
    });
    frag.appendChild(btn);
  });
  dom.tasteSearchResults.appendChild(frag);
  dom.tasteSearchResults.hidden = false;
}

function bindTasteArtistSearch() {
  if (!dom.tasteArtistSearch) return;
  const runSearch = async (raw) => {
    const q = String(raw || "").trim();
    if (dom.tasteArtistClear) dom.tasteArtistClear.hidden = !q;
    if (tasteSearchAbort) {
      tasteSearchAbort.abort();
      tasteSearchAbort = null;
    }
    if (q.length < 2) {
      renderTasteSearchResults([], "");
      return;
    }
    tasteSearchAbort = new AbortController();
    dom.tasteSearchResults.innerHTML = `<span class="taste-search-empty">Searching artists...</span>`;
    dom.tasteSearchResults.hidden = false;
    try {
      const data = await searchAll(q, 8, tasteSearchAbort.signal);
      const artists = Array.isArray(data?.artists) ? data.artists : [];
      renderTasteSearchResults(artists, q);
    } catch (err) {
      if (err?.name === "AbortError") return;
      renderTasteSearchResults([], q);
    }
  };

  dom.tasteArtistSearch.addEventListener("input", (e) => {
    clearTimeout(tasteSearchTimer);
    const val = e.target.value;
    if (dom.tasteArtistClear) dom.tasteArtistClear.hidden = !val.trim();
    tasteSearchTimer = setTimeout(() => runSearch(val), 220);
  });

  dom.tasteArtistSearch.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      dom.tasteArtistSearch.value = "";
      if (dom.tasteArtistClear) dom.tasteArtistClear.hidden = true;
      renderTasteSearchResults([], "");
      dom.tasteArtistSearch.blur();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (tasteLastSearchArtists.length > 0) {
        const top = tasteLastSearchArtists[0];
        handleTasteArtistToggle(top);
        dom.tasteArtistSearch.value = "";
        if (dom.tasteArtistClear) dom.tasteArtistClear.hidden = true;
        renderTasteSearchResults([], "");
      }
    }
  });

  dom.tasteArtistClear?.addEventListener("click", () => {
    dom.tasteArtistSearch.value = "";
    dom.tasteArtistClear.hidden = true;
    renderTasteSearchResults([], "");
    dom.tasteArtistSearch.focus();
  });
}

function openLocalPlaylistDetail(pl, opts = {}) {
  monochromeShell?.closeArtistDetail?.({ immediate: true });
  openDetailOverlay(dom.playlistDetail);
  bindDetailHeaderScroll(dom.playlistDetailScroll);
  if (dom.playlistDetailScroll) dom.playlistDetailScroll.scrollTop = 0;
  setDetailHeaderScrollProgress(0);
  state.activePlaylistDetail = pl;

  if (opts.recordHistory !== false && opts.albumMeta) {
    monochromeShell?.pushDetailHistory?.({ type: "album", ref: opts.albumMeta });
  }

  const kickerEl = document.getElementById("pd-kicker");
  if (kickerEl) {
    kickerEl.textContent = opts.kicker || "Made For You";
    kickerEl.classList.remove("is-spotify");
  }

  if (dom.pdHeroBackdrop) {
    dom.pdHeroBackdrop.style.backgroundImage = pl.cover ? `url("${pl.cover.replace(/"/g, '\\"')}")` : "";
  }
  applyDetailHeaderTint(pl.cover, dom.playlistDetail);
  if (dom.pdMoreSection) dom.pdMoreSection.hidden = true;
  if (dom.pdTracksHead) dom.pdTracksHead.hidden = !pl.tracks.length;
  if (dom.pdSummaryFooter) {
    if (pl.tracks.length) {
      const parts = [
        `${pl.tracks.length} song${pl.tracks.length === 1 ? "" : "s"}`,
        formatTotalRuntime(pl.tracks),
        opts.albumMeta?.year || "",
        opts.albumMeta?.artist ? `© ${opts.albumMeta.artist}` : "",
      ].filter(Boolean);
      dom.pdSummaryFooter.textContent = parts.join(" · ");
      dom.pdSummaryFooter.hidden = false;
    } else {
      dom.pdSummaryFooter.hidden = true;
    }
  }

  applyThumbWithFallback(dom.pdCover, pl.cover, pl.cover);
  dom.pdTitle.textContent = pl.name;
  dom.pdSubtitle.innerHTML = "";
  const countLabel = `${pl.tracks.length} song${pl.tracks.length === 1 ? "" : "s"}`;
  const runtime = formatTotalRuntime(pl.tracks);
  if (opts.albumMeta?.artist) {
    const aBtn = document.createElement("button");
    aBtn.type = "button";
    aBtn.className = "artist-link pd-artist-link";
    aBtn.textContent = opts.albumMeta.artist;
    aBtn.addEventListener("click", () => {
      monochromeShell?.openArtistPage?.({
        id: opts.albumMeta.artistId || "",
        name: opts.albumMeta.artist,
        picture: opts.albumMeta.cover || pl.cover || "",
      });
    });
    dom.pdSubtitle.appendChild(aBtn);
    const tail = [opts.albumMeta.year, countLabel, runtime].filter(Boolean).join(" · ");
    dom.pdSubtitle.appendChild(document.createTextNode(tail ? ` · ${tail}` : ""));
    monochromeShell?.renderMoreByArtist?.({
      id: opts.albumMeta.artistId || "",
      name: opts.albumMeta.artist,
      currentAlbumId: opts.albumMeta.id || pl.id,
    });
  } else {
    dom.pdSubtitle.textContent = [pl.subtitle || "Playlist", countLabel, runtime].filter(Boolean).join(" · ");
  }
  dom.btnPdSave.hidden = true;

  if (dom.btnPdSaveAlbum) {
    if (opts.albumMeta) {
      dom.btnPdSaveAlbum.hidden = false;
      const syncSave = () => {
        const saved = isAlbumSaved(opts.albumMeta.id);
        const sp = dom.btnPdSaveAlbum.querySelector("span") || dom.btnPdSaveAlbum;
        sp.textContent = saved ? "Saved" : "Save Album";
        dom.btnPdSaveAlbum.classList.toggle("is-following", saved);
      };
      syncSave();
      dom.btnPdSaveAlbum.onclick = () => {
        const saved = toggleSaveAlbum(opts.albumMeta);
        syncSave();
        monochromeShell?.onLibraryUpdated?.();
        showToast(saved ? `Saved "${opts.albumMeta.title}"` : "Removed album from library");
      };
    } else {
      dom.btnPdSaveAlbum.hidden = true;
      dom.btnPdSaveAlbum.onclick = null;
    }
  }

  const btnExport = document.getElementById("btn-pd-export-m3u");
  const btnRename = document.getElementById("btn-pd-rename");
  const btnDelete = document.getElementById("btn-pd-delete");
  if (btnExport) {
    btnExport.hidden = !opts.onExportM3u;
    btnExport.onclick = opts.onExportM3u || null;
  }
  if (btnRename) {
    btnRename.hidden = !opts.onRename;
    btnRename.onclick = opts.onRename || null;
  }
  if (btnDelete) {
    btnDelete.hidden = !opts.onDelete;
    btnDelete.onclick = opts.onDelete || null;
  }

  dom.pdTracks.innerHTML = "";
  if (!pl.tracks.length) {
    dom.pdTracks.innerHTML = `<div class="mono-empty-state"><h3>This playlist is empty</h3><p>Click the + playlist icon on any track to add songs here.</p></div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  const isAlbum = Boolean(opts.albumMeta);
  pl.tracks.forEach((tr, idx) => {
    const row = createHomeTrackRow(tr, pl.tracks, {
      playAsCollection: true,
      startIndex: idx,
      rankIndex: idx + 1,
      hideArt: isAlbum,
    });
    if (opts.onRemoveTrack) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "search-add-btn pd-remove-btn";
      rm.title = "Remove from playlist";
      rm.textContent = "×";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        opts.onRemoveTrack(idx);
      });
      row.appendChild(rm);
    }
    frag.appendChild(row);
  });
  dom.pdTracks.appendChild(frag);
  syncPlayingTrackRows();
}

async function loadHomeFeed(silent = false) {
  if (homeAbort) homeAbort.abort();
  homeAbort = new AbortController();
  const reqSeq = ++homeRequestSeq;
  if (!silent) renderHomeSkeleton();
  try {
    const token = await getValidSpotifyToken();
    if (reqSeq !== homeRequestSeq) return;
    const payload = buildHomeTastePayload(state.savedPlaylists, state.refreshSeed);
    const data = await fetchPersonalizedHome(payload, token, homeAbort.signal);
    if (reqSeq !== homeRequestSeq) return;
    state.homeData = data;
    try {
      const spList = [
        ...(data.personal?.playlists || []),
        ...(data.savedPlaylists || []).filter((p) => p && !CURATED_SPOTIFY_IDS.has(p.id)),
      ]
        .filter((p) => p && p.id && !CURATED_SPOTIFY_IDS.has(p.id))
        .filter((p, idx, arr) => arr.findIndex((x) => x.id === p.id) === idx);
      const prevRaw = localStorage.getItem("glass_spotify_playlists_v1") || "";
      const nextRaw = JSON.stringify(spList);
      localStorage.setItem("glass_spotify_playlists_v1", nextRaw);
      let changed = false;
      const cleanedSaved = state.savedPlaylists.filter((id) => !CURATED_SPOTIFY_IDS.has(id));
      if (cleanedSaved.length !== state.savedPlaylists.length) {
        state.savedPlaylists = cleanedSaved;
        changed = true;
      }
      for (const p of spList) {
        if (p.source === "spotify-personal") continue;
        if (!state.savedPlaylists.includes(p.id)) {
          state.savedPlaylists.push(p.id);
          changed = true;
        }
      }
      if (changed) saveState();
      if (prevRaw !== nextRaw) {
        window.dispatchEvent(new CustomEvent("glass:spotify-playlists-updated", { detail: spList }));
      }
    } catch {
      // Ignore storage errors
    }

    if (data.authError) {
      disconnectSpotify();
      updateSpotifyConnectUI(null);
    }

    // Show cold-start taste tuner automatically on desktop when user has no taste history yet;
    // keep it collapsed behind the header "Tune Taste" button on mobile so music stays above the fold.
    const isMobileShell =
      document.body.classList.contains("is-mobile") && !document.body.classList.contains("is-tv");
    if (!isMobileShell && !state.tasteTunerDismissed && !hasTasteProfile() && !data.personal) {
      renderTasteChips();
      dom.tasteTuner.hidden = false;
    }

    // Made For You: Daily Mixes & Discover Weekly
    const mixes = data.dailyMixes || [];
    if (mixes.length > 0) {
      dom.homeMixesSection.hidden = false;
      dom.homeMixesMeta.textContent = `${mixes.length} tailored mixes · Updates as you listen`;
      dom.homeMixesShelf.innerHTML = "";
      const mFrag = document.createDocumentFragment();
      mixes.forEach((mix, idx) => mFrag.appendChild(createMixCard(mix, idx)));
      dom.homeMixesShelf.appendChild(mFrag);
    } else {
      dom.homeMixesSection.hidden = true;
    }

    // Because You Listened To [Artist]
    const because = data.becauseYouListened;
    if (because && Array.isArray(because.tracks) && because.tracks.length > 0) {
      dom.homeBecauseSection.hidden = false;
      dom.homeBecauseTitle.textContent = `Because you listened to ${because.seedArtist}`;
      dom.homeBecauseSub.textContent = because.subtitle || "";
      dom.homeBecauseGrid.innerHTML = "";
      const bFrag = document.createDocumentFragment();
      because.tracks
        .slice(0, 8)
        .forEach((tr) =>
          bFrag.appendChild(createHomeTrackRow(tr, because.tracks, { compactGrid: true }))
        );
      dom.homeBecauseGrid.appendChild(bFrag);
    } else {
      dom.homeBecauseSection.hidden = true;
    }

    if (data.personal) {
      state.spotifyProfile = data.personal.profile;
      updateSpotifyConnectUI(data.personal.profile);
      dom.homePersonalSection.hidden = false;
      dom.personalPlaylistsCount.textContent = `${data.personal.playlists.length} playlists`;

      dom.homePersonalPlaylists.innerHTML = "";
      const pFrag = document.createDocumentFragment();
      data.personal.playlists.forEach((pl) => pFrag.appendChild(createPlaylistCard(pl)));
      dom.homePersonalPlaylists.appendChild(pFrag);

      dom.homePersonalTracks.innerHTML = "";
      const ptFrag = document.createDocumentFragment();
      data.personal.topTracks.forEach((tr) =>
        ptFrag.appendChild(createHomeTrackRow(tr, data.personal.topTracks))
      );
      dom.homePersonalTracks.appendChild(ptFrag);
    } else {
      dom.homePersonalSection.hidden = true;
      updateSpotifyConnectUI(null);
    }

    const allPlaylists = [...(data.savedPlaylists || []), ...(data.playlists || [])];
    const seenPl = new Set();
    dom.homePlaylistsShelf.innerHTML = "";
    const plFrag = document.createDocumentFragment();
    allPlaylists.forEach((pl) => {
      if (seenPl.has(pl.id)) return;
      seenPl.add(pl.id);
      plFrag.appendChild(createPlaylistCard(pl));
    });
    dom.homePlaylistsShelf.appendChild(plFrag);

    const rec = data.recommendedTracks || [];
    dom.homeRecCount.textContent =
      data.mode === "personalized"
        ? "Personalized from your listening"
        : "Play songs or tap Tune Taste";
    dom.homeRecommendedGrid.innerHTML = "";
    const rFrag = document.createDocumentFragment();
    rec.slice(0, 8).forEach((tr, idx) =>
      rFrag.appendChild(
        createHomeTrackRow(tr, rec, {
          playAsCollection: true,
          startIndex: idx,
          compactGrid: true,
        })
      )
    );
    dom.homeRecommendedGrid.appendChild(rFrag);
    recordShownTracks(rec);
    // Warm stream cache for the first visible track so cold first-tap starts near-instantly.
    const firstWarm = rec[0] || data.personal?.topTracks?.[0];
    if (firstWarm && !getActiveTrack()) {
      const q = state.quality;
      const warmKey = `${firstWarm.id || trackNormKey(firstWarm)}|${q}`;
      if (!preparedKeys.has(warmKey)) {
        prepareTrack({
          videoId: firstWarm.id || "",
          title: firstWarm.title || "",
          artist: firstWarm.artist || "",
          duration: firstWarm.duration || 0,
          quality: q,
        })
          .then((res) => {
            if (!firstWarm.id && res.videoId) firstWarm.id = res.videoId;
            if (firstWarm.id) preparedKeys.add(`${firstWarm.id}|${q}`);
            preparedKeys.add(warmKey);
          })
          .catch(() => {});
      }
    }
    monochromeShell?.applyHomeSectionVisibility?.();
    monochromeShell?.onHomeDataLoaded?.(data);
    syncPlayingTrackRows();
    upgradeTracksArtworkInDom(
      [
        ...(data.becauseYouListened?.tracks || []),
        ...(data.personal?.topTracks || []),
        ...rec,
      ],
      dom.homeView
    );
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== homeRequestSeq) return;
    if (!silent) {
      dom.homeRecCount.textContent = "Could not load recommendations";
      dom.homePlaylistsShelf.innerHTML = `<div class="search-status">Could not reach music services. You can still search above.</div>`;
      dom.homeRecommendedGrid.innerHTML = "";
    }
  }
}

async function openPlaylistDetail(urlOrId, opts = {}) {
  monochromeShell?.closeArtistDetail?.({ immediate: true });
  openDetailOverlay(dom.playlistDetail);
  bindDetailHeaderScroll(dom.playlistDetailScroll);
  if (dom.playlistDetailScroll) dom.playlistDetailScroll.scrollTop = 0;
  setDetailHeaderScrollProgress(0);
  clearDetailHeaderTint();
  dom.pdCover.removeAttribute("src");
  if (dom.pdHeroBackdrop) dom.pdHeroBackdrop.style.backgroundImage = "";
  if (dom.pdMoreSection) dom.pdMoreSection.hidden = true;
  if (dom.pdTracksHead) dom.pdTracksHead.hidden = true;
  if (dom.pdSummaryFooter) dom.pdSummaryFooter.hidden = true;
  dom.pdTitle.textContent = "Loading playlist...";
  dom.pdSubtitle.textContent = "";
  dom.btnPdSave.hidden = true;
  if (dom.btnPdSaveAlbum) dom.btnPdSaveAlbum.hidden = true;
  for (const id of ["btn-pd-export-m3u", "btn-pd-rename", "btn-pd-delete"]) {
    const b = document.getElementById(id);
    if (b) b.hidden = true;
  }
  const kickerElLoading = document.getElementById("pd-kicker");
  if (kickerElLoading) kickerElLoading.textContent = "Spotify Playlist";
  if (opts.recordHistory !== false) {
    monochromeShell?.pushDetailHistory?.({ type: "playlist", ref: urlOrId });
  }
  dom.pdTracks.innerHTML = Array.from({ length: 8 })
    .map(
      () => `
      <div class="home-track-row" style="pointer-events:none">
        <div class="shimmer-box" style="width:48px;height:48px;flex-shrink:0"></div>
        <div style="flex:1">
          <div class="shimmer-box" style="height:14px;width:54%;margin-bottom:7px"></div>
          <div class="shimmer-box" style="height:11px;width:36%"></div>
        </div>
      </div>`
    )
    .join("");

  try {
    const token = await getValidSpotifyToken();
    const pl = await fetchSpotifyPlaylist(urlOrId, token);
    state.activePlaylistDetail = pl;

    applyThumbWithFallback(dom.pdCover, pl.cover, pl.cover);
    if (dom.pdHeroBackdrop) {
      dom.pdHeroBackdrop.style.backgroundImage = pl.cover ? `url("${pl.cover.replace(/"/g, '\\"')}")` : "";
    }
    applyDetailHeaderTint(pl.cover, dom.playlistDetail);
    const kickerEl = document.getElementById("pd-kicker");
    if (kickerEl) {
      kickerEl.textContent = "Spotify Playlist";
      kickerEl.classList.add("is-spotify");
    }
    for (const id of ["btn-pd-export-m3u", "btn-pd-rename", "btn-pd-delete"]) {
      const b = document.getElementById(id);
      if (b) b.hidden = true;
    }
    dom.pdTitle.textContent = pl.name;
    const runtime = formatTotalRuntime(pl.tracks);
    dom.pdSubtitle.textContent = [pl.subtitle || "Spotify", `${pl.tracks.length} songs`, runtime]
      .filter(Boolean)
      .join(" · ");

    const isSaved = state.savedPlaylists.includes(pl.id);
    dom.btnPdSave.hidden = !isSaved;
    if (dom.pdTracksHead) dom.pdTracksHead.hidden = !pl.tracks.length;
    if (dom.pdSummaryFooter) {
      if (pl.tracks.length) {
        const parts = [
          `${pl.tracks.length} song${pl.tracks.length === 1 ? "" : "s"}`,
          runtime,
          pl.subtitle || "Spotify Playlist",
        ].filter(Boolean);
        dom.pdSummaryFooter.textContent = parts.join(" · ");
        dom.pdSummaryFooter.hidden = false;
      } else {
        dom.pdSummaryFooter.hidden = true;
      }
    }

    dom.pdTracks.innerHTML = "";
    const frag = document.createDocumentFragment();
    const imgBySpotifyId = new Map();

    pl.tracks.forEach((tr, idx) => {
      const row = createHomeTrackRow(tr, pl.tracks, {
        playAsCollection: true,
        startIndex: idx,
        rankIndex: idx + 1,
      });
      if (tr.spotifyId && !tr.artHydrated) {
        const imgEl = row.querySelector(".home-track-art");
        if (imgEl) imgBySpotifyId.set(tr.spotifyId, { imgEl, track: tr });
      }
      frag.appendChild(row);
    });
    dom.pdTracks.appendChild(frag);
    syncPlayingTrackRows();

    const unhydratedIds = Array.from(imgBySpotifyId.keys());
    if (unhydratedIds.length) {
      hydrateRemainingPlaylistArt(pl.id, unhydratedIds, imgBySpotifyId);
    }
  } catch (err) {
    closeDetailOverlay(dom.playlistDetail, { immediate: true });
    clearDetailHeaderTint();
    showToast(err.message || "Could not open Spotify playlist");
  }
}

async function hydrateRemainingPlaylistArt(playlistId, ids, imgBySpotifyId) {
  for (let i = 0; i < ids.length; i += 25) {
    if (state.activePlaylistDetail?.id !== playlistId || dom.playlistDetail.hidden) return;
    const batch = ids.slice(i, i + 25);
    try {
      const artMap = await fetchSpotifyTrackArt(batch);
      for (const [sid, pair] of Object.entries(artMap)) {
        const target = imgBySpotifyId.get(sid);
        if (!target || !pair.thumbnail) continue;
        target.track.thumbnail = pair.thumbnail;
        target.track.thumbnailFallback = pair.thumbnailFallback || pair.thumbnail;
        target.track.artHydrated = true;
        applyThumbWithFallback(target.imgEl, pair.thumbnail, pair.thumbnailFallback);
      }
    } catch {
      return;
    }
  }
}

function updateSpotifyConnectUI(profile) {
  monochromeShell?.onSpotifyProfileChanged?.(profile);
  if (profile && profile.name) {
    dom.btnSpotifyConnect?.classList.add("is-connected");
    if (dom.spotifyPillLabel) dom.spotifyPillLabel.textContent = profile.name;
    if (dom.spotifyConnectedBox) dom.spotifyConnectedBox.hidden = false;
    if (dom.spotifyConnectedName) dom.spotifyConnectedName.textContent = profile.name;
    if (dom.spotifyOauthForm) dom.spotifyOauthForm.hidden = true;
  } else {
    dom.btnSpotifyConnect?.classList.remove("is-connected");
    if (dom.spotifyPillLabel) dom.spotifyPillLabel.textContent = "Connect Spotify";
    if (dom.spotifyConnectedBox) dom.spotifyConnectedBox.hidden = true;
    if (dom.spotifyOauthForm) dom.spotifyOauthForm.hidden = false;
  }
}

/* ==========================================================================
   Fast Search UI (20 Scrollable Results, 220ms Debounce)
   ========================================================================== */

function openSearch() {
  if (document.body.classList.contains("page-search") && !document.body.classList.contains("is-mobile")) {
    document.getElementById("search-page-input")?.focus();
    return;
  }
  dom.searchWrapper.classList.add("is-expanded");
  document.body.classList.add("is-search-open");
  if (window.innerWidth <= 680) {
    dom.searchInput.placeholder = "Search songs, artists...";
  }
  dom.searchInput.focus();
  if (dom.searchInput.value.trim() && state.lastSearchResults.length) {
    dom.searchResults.hidden = false;
  }
}

function closeSearch() {
  clearTimeout(searchTimer);
  if (searchAbort) {
    searchAbort.abort();
    searchAbort = null;
  }
  dom.searchResults.hidden = true;
  document.body.classList.remove("is-search-open");
  if (!dom.searchInput.value.trim()) {
    dom.searchWrapper.classList.remove("is-expanded");
    if (window.innerWidth <= 680) {
      dom.searchInput.placeholder = "Search";
    }
  }
  dom.searchInput.blur();
}

function renderSearchLoading() {
  dom.searchResults.hidden = false;
  dom.searchResultsInner.innerHTML = Array.from({ length: 6 })
    .map(
      () => `
      <div class="search-shimmer-row">
        <div class="shimmer-box" style="width:46px;height:46px;flex-shrink:0"></div>
        <div style="flex:1">
          <div class="shimmer-box" style="height:14px;width:68%;margin-bottom:7px"></div>
          <div class="shimmer-box" style="height:11px;width:42%"></div>
        </div>
      </div>`
    )
    .join("");
}

function renderSearchResults(results) {
  dom.searchResults.hidden = false;
  if (!results.length) {
    dom.searchResultsInner.innerHTML = `<div class="search-status">No matching songs found.</div>`;
    return;
  }

  dom.searchResultsInner.innerHTML = "";
  const frag = document.createDocumentFragment();

  results.forEach((track) => {
    const row = document.createElement("div");
    const key = trackNormKey(track);
    row.className = "search-result-row";
    row.dataset.trackKey = key;
    row.setAttribute("role", "option");
    row.tabIndex = 0;
    const active = getActiveTrack();
    if (active && trackNormKey(active) === key) {
      row.classList.add("is-current-track");
      if (document.body.classList.contains("is-playing")) {
        row.classList.add("is-playing-track");
      }
    }

    const img = document.createElement("img");
    img.className = "search-thumb";
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, track.thumbnail, track.thumbnailFallback);

    const info = document.createElement("div");
    info.className = "search-info";
    const titleEl = document.createElement("div");
    titleEl.className = "search-title";
    titleEl.textContent = track.title;
    const artistEl = document.createElement("div");
    artistEl.className = "search-artist";
    artistEl.textContent = track.artist;
    info.appendChild(titleEl);
    info.appendChild(artistEl);

    const dur = document.createElement("span");
    dur.className = "search-duration";
    dur.textContent = formatTime(track.duration);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "search-add-btn";
    addBtn.title = "Add to queue";
    addBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>`;

    addBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const added = addTrackToQueue(track);
      if (added) {
        addBtn.classList.add("is-added");
        addBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
      }
    });

    row.addEventListener("click", () => {
      recordSearchPlay(track);
      state.homeTasteDirty = true;
      startSmartQueueForTrack(track, false);
    });

    row.appendChild(img);
    row.appendChild(info);
    row.appendChild(dur);
    row.appendChild(addBtn);
    frag.appendChild(row);
  });

  const qFooter = dom.searchInput.value.trim();
  if (qFooter) {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "search-explore-all-btn";
    allBtn.textContent = `Explore all songs, albums & artists for "${qFooter}"`;
    allBtn.addEventListener("click", () => {
      closeSearch();
      monochromeShell?.openSearchPage?.(qFooter);
    });
    frag.appendChild(allBtn);
  }

  dom.searchResultsInner.appendChild(frag);
  upgradeTracksArtworkInDom(results, dom.searchResultsInner);
}

async function performSearch(query) {
  const trimmed = query.trim();
  if (!trimmed) {
    dom.searchResults.hidden = true;
    return;
  }

  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  renderSearchLoading();

  try {
    if (
      monochromeShell?.renderUnifiedDropdownResults &&
      !document.body.classList.contains("is-mobile") &&
      !document.body.classList.contains("is-tv")
    ) {
      const data = await searchAll(trimmed, 8, searchAbort.signal);
      if (
        dom.searchInput.value.trim() !== trimmed ||
        !document.body.classList.contains("is-search-open")
      ) {
        return;
      }
      state.lastSearchResults = data.tracks || [];
      dom.searchResults.hidden = false;
      monochromeShell.renderUnifiedDropdownResults(trimmed, data, dom.searchResultsInner, {
        onClose: () => closeSearch(),
        onAddToQueue: (tr) => addTrackToQueue(tr),
        onPlayTrack: (tr) => {
          recordSearchPlay(tr);
          state.homeTasteDirty = true;
          startSmartQueueForTrack(tr, false);
        },
      });
      return;
    }

    const results = await searchTracks(trimmed, 20, searchAbort.signal);
    if (
      dom.searchInput.value.trim() !== trimmed ||
      !document.body.classList.contains("is-search-open")
    ) {
      return;
    }
    state.lastSearchResults = results;
    renderSearchResults(results);
  } catch (err) {
    if (err.name === "AbortError") return;
    if (!document.body.classList.contains("is-search-open")) return;
    dom.searchResults.hidden = false;
    dom.searchResultsInner.innerHTML = `<div class="search-status">Search failed. Check your connection and try again.</div>`;
  }
}

/* ==========================================================================
   Queue / Up Next Drawer
   ========================================================================== */

let dragFromIdx = null;

function renderQueueDrawer() {
  const modeLabel = state.queueMode === "playlist" ? "Playlist + Autoplay" : "Smart Radio";
  dom.queueCount.textContent = state.radioFetching
    ? "Building smart queue..."
    : state.queue.length === 1
      ? `1 track · ${modeLabel}`
      : `${state.queue.length} tracks · ${modeLabel}`;
  dom.btnQueueShuffle.classList.toggle("is-active", state.shuffle);

  const active = getActiveTrack();
  if (active) {
    dom.queueNowPlaying.innerHTML = `<div class="queue-section-label">Now Playing</div>`;
    dom.queueNowPlaying.appendChild(createQueueRow(active, state.activeIndex, true, false));
  } else {
    dom.queueNowPlaying.innerHTML = "";
  }

  dom.queueList.innerHTML = "";
  if (!state.queue.length) {
    dom.queueList.innerHTML = `<div class="queue-empty">Your queue is empty.<br/>Pick a track from Home or Search.</div>`;
    nowPlayingRail?.renderQueue(state.queue, state.activeIndex, state.queueMode, state.radioFetching, state.shuffle);
    return;
  }

  const label = document.createElement("div");
  label.className = "queue-section-label";
  label.textContent = "Queue Order (Auto-expands on skip)";
  dom.queueList.appendChild(label);

  const frag = document.createDocumentFragment();
  state.queue.forEach((track, idx) => {
    frag.appendChild(createQueueRow(track, idx, idx === state.activeIndex, true));
  });
  dom.queueList.appendChild(frag);
  nowPlayingRail?.renderQueue(state.queue, state.activeIndex, state.queueMode, state.radioFetching, state.shuffle);
}

function createQueueRow(track, idx, isActive, draggable) {
  const row = document.createElement("div");
  row.className = `queue-item${isActive ? " is-active" : ""}`;
  row.dataset.trackKey = trackNormKey(track);
  row.setAttribute("role", "listitem");
  row.tabIndex = 0;

  if (draggable) {
    row.draggable = true;
    row.dataset.index = String(idx);

    const handle = document.createElement("span");
    handle.className = "queue-drag-handle";
    handle.textContent = "⋮⋮";
    handle.setAttribute("aria-hidden", "true");
    row.appendChild(handle);

    row.addEventListener("dragstart", (e) => {
      dragFromIdx = idx;
      row.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragend", () => {
      dragFromIdx = null;
      row.classList.remove("is-dragging");
      dom.queueList.querySelectorAll(".is-drag-over").forEach((el) => el.classList.remove("is-drag-over"));
    });
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      row.classList.add("is-drag-over");
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("is-drag-over");
    });
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      row.classList.remove("is-drag-over");
      if (dragFromIdx === null || dragFromIdx === idx) return;
      reorderQueue(dragFromIdx, idx);
    });
  }

  const artWrap = document.createElement("div");
  artWrap.className = "queue-item-art-wrap";
  const img = document.createElement("img");
  img.className = "queue-item-art";
  img.alt = "";
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  applyThumbWithFallback(img, track.thumbnail, track.thumbnailFallback);
  artWrap.appendChild(img);
  if (isActive) {
    const eq = document.createElement("span");
    eq.className = "mini-eq is-overlay";
    eq.setAttribute("aria-hidden", "true");
    eq.innerHTML = "<i></i><i></i><i></i>";
    artWrap.appendChild(eq);
  }

  const meta = document.createElement("div");
  meta.className = "queue-item-meta";
  const titleEl = document.createElement("div");
  titleEl.className = "queue-item-title";
  titleEl.textContent = track.title;
  const artistEl = document.createElement("div");
  artistEl.className = "queue-item-artist";
  artistEl.textContent = track.artist;
  meta.appendChild(titleEl);
  meta.appendChild(artistEl);

  row.appendChild(artWrap);
  row.appendChild(meta);

  if (draggable) {
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "queue-remove-btn";
    rmBtn.setAttribute("aria-label", `Remove ${track.title}`);
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeFromQueue(idx);
    });
    row.appendChild(rmBtn);
  }

  row.addEventListener("click", () => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "playIndex", index: idx });
      return;
    }
    if (idx !== state.activeIndex || audio.el.paused) {
      playTrackAt(idx, true);
    }
  });

  return row;
}

function reorderQueue(fromIdx, toIdx) {
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "reorderQueue", fromIndex: fromIdx, toIndex: toIdx });
    return;
  }
  const activeTrack = getActiveTrack();
  const [moved] = state.queue.splice(fromIdx, 1);
  state.queue.splice(toIdx, 0, moved);
  if (activeTrack) {
    state.activeIndex = state.queue.indexOf(activeTrack);
  }
  carousel.syncTracksInPlace(state.queue, state.activeIndex);
  renderQueueDrawer();
  saveState();
  publishLocalState(true);
  scheduleNeighborPrefetch();
}

function removeFromQueue(idx) {
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "removeFromQueue", index: idx });
    return;
  }
  const wasActive = idx === state.activeIndex;
  state.queue.splice(idx, 1);

  if (!state.queue.length) {
    clearAllQueue();
    return;
  }

  if (idx < state.activeIndex) {
    state.activeIndex -= 1;
  } else if (wasActive) {
    state.activeIndex = Math.min(idx, state.queue.length - 1);
  }

  carousel.syncTracksInPlace(state.queue, state.activeIndex);
  if (wasActive) {
    playTrackAt(state.activeIndex, true);
  } else {
    renderQueueDrawer();
    saveState();
    scheduleNeighborPrefetch();
  }
}

function clearAllQueue() {
  clearPrefetchTimers();
  state.queue = [];
  state.activeIndex = -1;
  state.hasPlayedSession = false;
  audio.pause();
  audio.el.removeAttribute("src");
  audio.el.load();
  updateDockTrack(null);
  syncPlaybackVisualState(false);
  resetAmbientToBlack();
  carousel.setTracks([], 0, true);
  updatePlayerEmptyHint();
  setLyricsOpen(false);
  renderQueueDrawer();
  saveState();
}

/* ==========================================================================
   Panels, Single Volume Icon & Mode Pills
   ========================================================================== */

function setLyricsOpen(open) {
  if (open && isDesktopHome() && nowPlayingRail) {
    nowPlayingRail.focusLyrics();
    return;
  }
  if (open) closeSearch();
  const isMobileLayout =
    document.body.classList.contains("is-mobile") || window.innerWidth <= 760;

  if (isMobileLayout) {
    if (open && !getActiveTrack()) {
      showToast("Play a song to view lyrics");
      return;
    }
    if (open && state.view !== "player") {
      setView("player");
    }
  }

  state.lyricsOpen = open;
  document.body.classList.toggle("lyrics-open", open);
  dom.stage.classList.toggle("split-lyrics", open);
  dom.lyricsPanel.setAttribute("aria-hidden", String(!open));
  dom.btnLyrics.classList.toggle("is-active", open);
  dom.btnLyrics.setAttribute("aria-pressed", String(open));
  carousel.setSplitLyrics(open);
  lyricsView.setVisible(open);
  if (open) {
    clearTimeout(coverIdleTimer);
    carousel.setIdleFocus(false);
  } else {
    wakeCoverNeighbors();
  }

  if (open) {
    monochromeShell?.closeAlbumPeek?.();
    const active = getActiveTrack();
    if (active) recordLyricsOpen(active);
    if (active && lyricsView.mode === "idle") {
      loadLyricsForTrack(active);
    } else if (!active) {
      lyricsView.setIdle();
    }
    if (audio.isPlaying && lyricsView.mode === "karaoke") {
      ensureVisualLoop();
    }
    if (state.queueOpen) {
      setQueueOpen(false);
    }
  }
}

function setQueueOpen(open) {
  if (open && isDesktopHome() && nowPlayingRail) {
    nowPlayingRail.focusQueue();
    return;
  }
  if (open) {
    monochromeShell?.closeAlbumPeek?.();
    closeSearch();
    setMoreOpen(false);
    setDevicesOpen(false);
    setVolumeOpen(false);
  }
  state.queueOpen = open;
  document.body.classList.toggle("queue-open", open);
  dom.stage.classList.toggle("split-queue", open);
  carousel.setSplitQueue(open);
  dom.queueDrawer.classList.toggle("is-open", open);
  dom.queueDrawer.setAttribute("aria-hidden", String(!open));
  dom.btnQueue.classList.toggle("is-active", open);
  dom.btnQueue.setAttribute("aria-pressed", String(open));

  if (open && state.lyricsOpen) {
    setLyricsOpen(false);
  }
  if (open) {
    clearTimeout(coverIdleTimer);
    carousel.setIdleFocus(false);
  } else {
    wakeCoverNeighbors();
  }
  if (open) {
    upgradeTracksArtworkInDom(state.queue, dom.queueDrawer);
  }
  syncMobileSheetBackdrop();
}

function syncMobileSheetBackdrop() {
  if (!dom.mobileSheetBackdrop) return;
  const isMobile = document.body.classList.contains("is-mobile") && !document.body.classList.contains("is-tv");
  const anySheet = isMobile && (state.queueOpen || state.moreOpen || state.volumeOpen || state.devicesOpen);
  dom.mobileSheetBackdrop.hidden = !anySheet;
  dom.mobileSheetBackdrop.classList.toggle("is-visible", anySheet);
}

function portalDockPopovers() {
  if (document.body.classList.contains("is-tv")) {
    return;
  }
  for (const el of [dom.morePopover, dom.volumePopover, dom.devicesPopover]) {
    if (el && el.parentElement !== document.body) {
      el.classList.add("is-portaled-popover");
      document.body.appendChild(el);
    }
  }
}

function positionDockPopover(popoverEl, triggerEl, align = "center") {
  if (document.body.classList.contains("is-mobile")) {
    if (popoverEl) {
      popoverEl.style.left = "";
      popoverEl.style.right = "";
      popoverEl.style.top = "";
      popoverEl.style.bottom = "";
    }
    return;
  }
  if (!popoverEl || !triggerEl || !popoverEl.classList.contains("is-portaled-popover")) return;
  const dockEl = document.getElementById("player-dock");
  const dockRect = dockEl ? dockEl.getBoundingClientRect() : triggerEl.getBoundingClientRect();
  const btnRect = triggerEl.getBoundingClientRect();
  const pw = popoverEl.offsetWidth || 214;
  const margin = 12;

  // Always sit cleanly 12px above the dock's actual top edge!
  const bottomPx = Math.max(margin, window.innerHeight - dockRect.top + 12);
  let leftPx =
    align === "center"
      ? btnRect.left + btnRect.width / 2 - pw / 2
      : btnRect.right - pw + 6;
  leftPx = Math.max(margin, Math.min(window.innerWidth - pw - margin, leftPx));

  popoverEl.style.bottom = `${Math.round(bottomPx)}px`;
  popoverEl.style.left = `${Math.round(leftPx)}px`;
  popoverEl.style.right = "auto";
}

function setMoreOpen(open) {
  if (open) closeSearch();
  state.moreOpen = open;
  dom.morePopover.hidden = !open;
  dom.btnMore.setAttribute("aria-expanded", String(open));
  dom.btnMore.classList.toggle("is-popover-open", open);
  document.body.classList.toggle("is-more-popover-open", open);
  if (open) {
    setVolumeOpen(false);
    setDevicesOpen(false);
    if (state.queueOpen) setQueueOpen(false);
    positionDockPopover(dom.morePopover, dom.btnMore, "center");
  }
  syncMobileSheetBackdrop();
}

function setVolumeOpen(open) {
  state.volumeOpen = open;
  dom.volumePopover.hidden = !open;
  dom.btnVolume.classList.toggle("is-popover-open", open);
  if (open) {
    setMoreOpen(false);
    setDevicesOpen(false);
    if (state.queueOpen) setQueueOpen(false);
    positionDockPopover(dom.volumePopover, dom.btnVolume, "center");
  }
  syncMobileSheetBackdrop();
}

function setDevicesOpen(open) {
  if (open) closeSearch();
  state.devicesOpen = open;
  dom.devicesPopover.hidden = !open;
  dom.btnDevices.setAttribute("aria-expanded", String(open));
  dom.btnDevices.classList.toggle("is-popover-open", open);
  if (open) {
    setMoreOpen(false);
    setVolumeOpen(false);
    if (state.queueOpen) setQueueOpen(false);
    positionDockPopover(dom.devicesPopover, dom.btnDevices, "right");
    refreshPeersList();
    refreshPairingStatus();
    if (performance.now() - lastLanScanAt > 10000) {
      triggerLanScan(false);
    }
  }
  syncMobileSheetBackdrop();
}

function updateModePills() {
  dom.menuShuffleState.textContent = state.shuffle ? "On" : "Off";
  dom.menuShuffleState.classList.toggle("is-on", state.shuffle);
  dom.btnQueueShuffle.classList.toggle("is-active", state.shuffle);

  const repeatLabel =
    state.repeat === "one" ? "One" : state.repeat === "all" ? "All" : "Off";
  dom.menuRepeatState.textContent = repeatLabel;
  dom.menuRepeatState.classList.toggle("is-on", state.repeat !== "off");
}

function updateVolumeVisual(vol) {
  const pct = Math.round(vol * 100);
  dom.volumeFill.style.height = `${pct}%`;
  dom.volumeThumb.style.bottom = `${pct}%`;
  dom.volumePercent.textContent = `${pct}%`;
  dom.volumeSlider.setAttribute("aria-valuenow", String(pct));

  dom.btnVolume.classList.remove("vol-high", "vol-low", "vol-mute");
  if (pct === 0) dom.btnVolume.classList.add("vol-mute");
  else if (pct <= 50) dom.btnVolume.classList.add("vol-low");
  else dom.btnVolume.classList.add("vol-high");
}

function setVolume(vol) {
  const clamped = Math.max(0, Math.min(1, vol));
  state.volume = clamped;
  if (clamped > 0.02) state.lastNonZeroVolume = clamped;
  updateVolumeVisual(clamped);
  if (state.remotePeer) {
    dispatchRemoteCommand({ action: "setVolume", volume: clamped });
    return;
  }
  audio.setVolume(clamped);
  saveState();
  publishLocalState(true);
}

/* ==========================================================================
   Scrubber, On-Demand 60fps Visual Loop (Equalizer + Karaoke Sweep)
   ========================================================================== */

let showRemainingTime = Boolean(getSettings().showRemainingTime);

function updateScrubberVisual(frac, currentSec, durationSec) {
  const pct = Math.max(0, Math.min(100, frac * 100));
  dom.scrubberFill.style.width = `${pct.toFixed(2)}%`;
  dom.scrubberThumb.style.left = `${pct.toFixed(2)}%`;
  dom.scrubber.setAttribute("aria-valuenow", String(Math.round(pct)));
  dom.scrubberTooltip.textContent = `${formatTime(currentSec)} / ${formatTime(durationSec)}`;
  if (dom.scrubberElapsed) dom.scrubberElapsed.textContent = formatTime(currentSec);
  if (dom.scrubberTotal) {
    if (showRemainingTime && durationSec > 0) {
      dom.scrubberTotal.textContent = `-${formatTime(Math.max(0, durationSec - currentSec))}`;
    } else {
      dom.scrubberTotal.textContent = formatTime(durationSec);
    }
  }
}

function bindScrubber() {
  const calcFrac = (clientX) => {
    const rect = dom.scrubber.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const updateTooltipHover = (clientX) => {
    const frac = calcFrac(clientX);
    const dur = audio.duration || getActiveTrack()?.duration || 0;
    dom.scrubberTooltip.style.left = `${Math.max(12, Math.min(88, frac * 100))}%`;
    dom.scrubberTooltip.textContent = `${formatTime(frac * dur)} / ${formatTime(dur)}`;
  };

  dom.scrubberTotal?.addEventListener("click", (e) => {
    e.stopPropagation();
    showRemainingTime = !showRemainingTime;
    updateSettings({ showRemainingTime });
    const dur = audio.duration || getActiveTrack()?.duration || 0;
    const cur = audio.currentTime || 0;
    const frac = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    updateScrubberVisual(frac, cur, dur);
  });

  dom.scrubber.addEventListener("pointermove", (e) => {
    updateTooltipHover(e.clientX);
    if (!isScrubbing) return;
    scrubPreviewFrac = calcFrac(e.clientX);
    const dur = audio.duration || getActiveTrack()?.duration || 0;
    updateScrubberVisual(scrubPreviewFrac, scrubPreviewFrac * dur, dur);
  });

  dom.scrubber.addEventListener("pointerdown", (e) => {
    if (!getActiveTrack()) return;
    isScrubbing = true;
    dom.scrubber.classList.add("is-scrubbing");
    try {
      dom.scrubber.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    scrubPreviewFrac = calcFrac(e.clientX);
    const dur = audio.duration || getActiveTrack()?.duration || 0;
    updateTooltipHover(e.clientX);
    updateScrubberVisual(scrubPreviewFrac, scrubPreviewFrac * dur, dur);
  });

  const endScrub = (e) => {
    if (!isScrubbing) return;
    isScrubbing = false;
    dom.scrubber.classList.remove("is-scrubbing");
    try {
      dom.scrubber.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    const dur =
      (state.remotePeer ? state.remoteSnapshot?.duration : audio.duration) ||
      getActiveTrack()?.duration ||
      0;
    if (dur > 0) {
      if (state.remotePeer) {
        dispatchRemoteCommand({ action: "seek", position: scrubPreviewFrac * dur });
      } else {
        audio.seek(scrubPreviewFrac * dur);
        lyricsView.syncTime(scrubPreviewFrac * dur, true);
        publishLocalState(true);
      }
    }
  };

  dom.scrubber.addEventListener("pointerup", endScrub);
  dom.scrubber.addEventListener("pointercancel", endScrub);
}

function bindVolumeSlider() {
  let draggingVol = false;

  const setFromY = (clientY) => {
    const rect = dom.volumeSlider.getBoundingClientRect();
    if (!rect.height) return;
    const frac = 1 - (clientY - rect.top) / rect.height;
    setVolume(frac);
  };

  dom.volumeSlider.addEventListener("pointerdown", (e) => {
    draggingVol = true;
    try {
      dom.volumeSlider.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    setFromY(e.clientY);
  });

  dom.volumeSlider.addEventListener("pointermove", (e) => {
    if (!draggingVol) return;
    setFromY(e.clientY);
  });

  const stopVol = (e) => {
    if (!draggingVol) return;
    draggingVol = false;
    try {
      dom.volumeSlider.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  dom.volumeSlider.addEventListener("pointerup", stopVol);
  dom.volumeSlider.addEventListener("pointercancel", stopVol);
}

let eqSmooth = [0.22, 0.22, 0.22];
let eqLastSampleAt = 0;
let eqLastDomScanAt = 0;
let eqCachedBars = [];
let lastBassPulseArtEl = null;

function refreshEqBarCache() {
  const groups = document.querySelectorAll(".mini-eq");
  eqCachedBars = [];
  for (const g of groups) {
    const bars = g.querySelectorAll("i");
    if (bars.length === 3) eqCachedBars.push(bars);
  }
}

function updateMiniEqBars(now) {
  // Pause direct DOM animation during view transitions so WKWebView has 100% GPU headroom
  if (
    document.body.classList.contains("is-stage-switching") ||
    document.body.classList.contains("is-veil-active")
  ) {
    return;
  }
  if (now - eqLastSampleAt < 42) return; // ~24fps lightweight compositor transform update
  eqLastSampleAt = now;

  if (now - eqLastDomScanAt > 600 || !eqCachedBars.length) {
    eqLastDomScanAt = now;
    refreshEqBarCache();
  }

  const data = audio.getSpectrumBytes?.();
  let t1 = 0.2;
  let t2 = 0.2;
  let t3 = 0.2;

  if (data && data.length >= 48) {
    let b = 0, m = 0, h = 0;
    for (let i = 1; i < 6; i++) b += data[i];
    for (let i = 8; i < 20; i++) m += data[i];
    for (let i = 24; i < 48; i++) h += data[i];
    const rb = b / (5 * 255);
    const rm = m / (12 * 255);
    const rh = h / (24 * 255);
    if (rb + rm + rh > 0.04) {
      t1 = Math.max(0.22, Math.min(1, rb * 1.18));
      t2 = Math.max(0.22, Math.min(1, rm * 1.48));
      t3 = Math.max(0.22, Math.min(1, rh * 1.85));
    } else {
      const s = now * 0.0052;
      t1 = 0.34 + 0.48 * Math.abs(Math.sin(s * 0.92));
      t2 = 0.36 + 0.56 * Math.abs(Math.sin(s * 1.27 + 1.1));
      t3 = 0.28 + 0.44 * Math.abs(Math.sin(s * 1.63 + 2.4));
    }
  } else {
    const s = now * 0.0052;
    t1 = 0.34 + 0.48 * Math.abs(Math.sin(s * 0.92));
    t2 = 0.36 + 0.56 * Math.abs(Math.sin(s * 1.27 + 1.1));
    t3 = 0.28 + 0.44 * Math.abs(Math.sin(s * 1.63 + 2.4));
  }

  const targets = [t1, t2, t3];
  for (let i = 0; i < 3; i++) {
    const rate = targets[i] > eqSmooth[i] ? 0.52 : 0.22;
    eqSmooth[i] += (targets[i] - eqSmooth[i]) * rate;
  }

  // Update ONLY the 3 `<i>` elements directly — zero `:root` style recalc across 1000+ nodes!
  const s1 = eqSmooth[0].toFixed(3);
  const s2 = eqSmooth[1].toFixed(3);
  const s3 = eqSmooth[2].toFixed(3);
  for (let g = 0; g < eqCachedBars.length; g++) {
    const bars = eqCachedBars[g];
    if (!bars[0].isConnected) continue;
    bars[0].style.transform = `scaleY(${s1})`;
    bars[1].style.transform = `scaleY(${s2})`;
    bars[2].style.transform = `scaleY(${s3})`;
  }

  // Update bass-pulse directly on active Fullscreen cover art (never on `:root`!)
  const shouldPulse =
    state.view === "player" &&
    !document.body.classList.contains("opt-cd-spin") &&
    !document.body.classList.contains("is-hero-morphing");
  const artEl = shouldPulse
    ? document.querySelector(".cf-card.is-active:not(.is-flipping) .cf-card-art")
    : null;
  if (lastBassPulseArtEl && lastBassPulseArtEl !== artEl) {
    lastBassPulseArtEl.style.transform = "";
    lastBassPulseArtEl = null;
  }
  if (artEl) {
    const pulse = 1 + Math.max(0, eqSmooth[0] - 0.28) * 0.024;
    artEl.style.transform = `scale(${pulse.toFixed(4)})`;
    lastBassPulseArtEl = artEl;
  }
}

function ensureVisualLoop() {
  if (visualRafId !== null) return;
  const tick = (now = performance.now()) => {
    const remotePlaying = Boolean(state.remotePeer && state.remoteSnapshot?.isPlaying);
    const localPlaying = Boolean(audio.isPlaying || document.body.classList.contains("is-playing"));
    const localKaraoke = Boolean(
      state.lyricsOpen && audio.isPlaying && lyricsView.mode === "karaoke"
    );
    const railKaraoke = Boolean(
      isDesktopHome() && audio.isPlaying && nowPlayingRail?.isKaraokeActive()
    );

    if (remotePlaying || localPlaying) {
      updateMiniEqBars(now);
    }

    if (remotePlaying) {
      const snap = state.remoteSnapshot;
      const elapsed = Math.max(0, (performance.now() - state.remoteSnapshotReceivedAt) / 1000);
      const dur = snap.duration || getActiveTrack()?.duration || 0;
      const t = dur > 0 ? Math.min(dur, (snap.currentTime || 0) + elapsed) : (snap.currentTime || 0) + elapsed;
      if (!isScrubbing) {
        const frac = dur > 0 ? Math.max(0, Math.min(1, t / dur)) : 0;
        updateScrubberVisual(frac, t, dur);
      }
      if (state.lyricsOpen) {
        lyricsView.syncTime(t);
      }
      if (isDesktopHome()) {
        nowPlayingRail?.syncLyricsTime(t);
      }
    } else {
      if (localKaraoke) lyricsView.syncTime(audio.currentTime);
      if (railKaraoke) nowPlayingRail?.syncLyricsTime(audio.currentTime);
    }

    if (remotePlaying || localPlaying || localKaraoke || railKaraoke) {
      visualRafId = requestAnimationFrame(tick);
    } else {
      for (let g = 0; g < eqCachedBars.length; g++) {
        const bars = eqCachedBars[g];
        if (!bars[0].isConnected) continue;
        bars[0].style.transform = "";
        bars[1].style.transform = "";
        bars[2].style.transform = "";
      }
      if (lastBassPulseArtEl) {
        lastBassPulseArtEl.style.transform = "";
        lastBassPulseArtEl = null;
      }
      visualRafId = null;
    }
  };
  visualRafId = requestAnimationFrame(tick);
}

/* ==========================================================================
   Glass Connect — Multi-Device Wi-Fi Remote Control & Handoff
   ========================================================================== */

function buildLocalSnapshot() {
  return {
    queue: state.queue.slice(0, 60).map(sanitizeTrackForRemote),
    activeIndex: state.activeIndex,
    isPlaying: !audio.el.paused && Boolean(audio.el.src),
    currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
    duration: Number.isFinite(audio.duration) ? audio.duration : getActiveTrack()?.duration || 0,
    volume: state.volume,
    shuffle: state.shuffle,
    repeat: state.repeat,
    quality: state.quality,
    queueMode: state.queueMode,
  };
}

function publishLocalState(force = false) {
  if (state.remotePeer) return;
  const now = performance.now();
  if (!force && now - lastStatePushAt < 1200) return;
  lastStatePushAt = now;
  pushLocalState(buildLocalSnapshot());
}

async function dispatchRemoteCommand(cmd) {
  if (!state.remotePeer) return;
  try {
    await sendRemoteCommand(state.remotePeer.deviceId, cmd);
    setTimeout(() => pollRemoteStateOnce(), 140);
    setTimeout(() => pollRemoteStateOnce(), 550);
  } catch (err) {
    showToast(err?.message || `Could not reach ${state.remotePeer.name}`);
  }
}

function applyRemoteSnapshot(snap) {
  if (!snap || !state.remotePeer) return;
  state.remoteSnapshot = snap;
  state.remoteSnapshotReceivedAt = performance.now();

  const newQueue = Array.isArray(snap.queue) ? snap.queue : [];
  const newIdx = Number.isInteger(snap.activeIndex) ? snap.activeIndex : -1;
  const sig = `${newIdx}|${newQueue.map((t) => `${t.id || ""}:${t.title || ""}`).join(",")}`;

  if (sig !== state.remoteQueueSig) {
    state.remoteQueueSig = sig;
    state.queue = newQueue;
    state.activeIndex = newIdx;
    state.queueMode = snap.queueMode || "radio";
    updatePlayerEmptyHint();
    carousel.setTracks(state.queue, Math.max(0, state.activeIndex), false);
    renderQueueDrawer();
  }

  const active = getActiveTrack();
  const trackKey = active ? trackNormKey(active) : "";
  if (trackKey !== state.remoteLastTrackKey) {
    state.remoteLastTrackKey = trackKey;
    if (active) {
      state.hasPlayedSession = true;
      updateDockTrack(active);
      updateAmbientBackdrop(active.thumbnail, active.thumbnailFallback);
      loadLyricsForTrack(active);
    } else {
      updateDockTrack(null);
    }
  }

  dom.btnPlay.classList.toggle("is-playing", Boolean(snap.isPlaying));
  dom.btnPlay.classList.remove("is-loading");
  syncPlaybackVisualState(Boolean(snap.isPlaying));

  if (typeof snap.volume === "number" && Math.abs(snap.volume - state.volume) > 0.01) {
    state.volume = snap.volume;
    updateVolumeVisual(state.volume);
  }
  if (typeof snap.shuffle === "boolean") state.shuffle = snap.shuffle;
  if (snap.repeat) state.repeat = snap.repeat;
  if (snap.quality) state.quality = snap.quality;
  updateModePills();
  updateQualityUI();

  const dur = snap.duration || active?.duration || 0;
  const t = snap.currentTime || 0;
  if (!isScrubbing) {
    const frac = dur > 0 ? Math.max(0, Math.min(1, t / dur)) : 0;
    updateScrubberVisual(frac, t, dur);
  }
  if (state.lyricsOpen) {
    lyricsView.syncTime(t);
  }
  if (isDesktopHome()) {
    nowPlayingRail?.syncLyricsTime(t);
  }
  if (snap.isPlaying) {
    ensureVisualLoop();
  }
}

async function promptForPeerPin(peer) {
  const entered = await openPromptModal({
    title: `Pair with ${peer.name}`,
    message: "Enter the 4-digit pairing PIN shown on that device.",
    defaultValue: "",
    placeholder: "1234",
    confirmText: "Pair",
  });
  const pin = String(entered || "").trim();
  if (!/^\d{4}$/.test(pin)) {
    if (pin) showToast("PIN must be 4 digits");
    return false;
  }
  await savePeerPin(peer.deviceId, pin);
  peer.paired = true;
  return true;
}

let pairingState = { enabled: false, pin: "", allowLanGuests: false };

function renderPairingStatus() {
  if (dom.devicesPinLabel && dom.btnDevicePinToggle) {
    if (pairingState.enabled) {
      dom.devicesPinLabel.textContent = `PIN Lock: ${pairingState.pin}`;
      dom.btnDevicePinToggle.textContent = "Disable";
      if (dom.btnDevicePinRegen) dom.btnDevicePinRegen.hidden = false;
    } else {
      dom.devicesPinLabel.textContent = "PIN Lock: Off";
      dom.btnDevicePinToggle.textContent = "Enable PIN";
      if (dom.btnDevicePinRegen) dom.btnDevicePinRegen.hidden = true;
    }
  }
  if (dom.devicesGuestLabel && dom.btnDeviceGuestToggle) {
    const allowed = Boolean(pairingState.allowLanGuests);
    dom.devicesGuestLabel.textContent = allowed ? "Wi-Fi Guests: On" : "Wi-Fi Guests: Off";
    dom.btnDeviceGuestToggle.textContent = allowed ? "Restrict" : "Allow";
  }
}

async function refreshPairingStatus() {
  try {
    pairingState = await fetchPairingStatus();
    renderPairingStatus();
  } catch {
    // Non-fatal
  }
}

async function pollRemoteStateOnce() {
  if (!state.remotePeer) return;
  try {
    const snap = await fetchRemoteState(state.remotePeer.deviceId);
    remotePollFailures = 0;
    applyRemoteSnapshot(snap);
  } catch (err) {
    if (err?.pairingRequired) {
      const peer = state.remotePeer;
      disconnectRemote(true);
      const paired = await promptForPeerPin(peer).catch(() => false);
      if (paired) connectToPeer(peer);
      return;
    }
    remotePollFailures += 1;
    if (remotePollFailures >= 4) {
      const name = state.remotePeer?.name || "device";
      disconnectRemote(false);
      showToast(`Disconnected from ${name}`);
    }
  }
}

function connectToPeer(peer) {
  if (!peer) return;
  if (!state.remotePeer) {
    savedLocalQueueBeforeRemote = {
      queue: state.queue.slice(),
      activeIndex: state.activeIndex,
      queueMode: state.queueMode,
    };
  }
  audio.cancelFade();
  audio.pause();
  state.remotePeer = peer;
  state.remoteSnapshot = null;
  state.remoteLastTrackKey = "";
  state.remoteQueueSig = "";
  remotePollFailures = 0;

  dom.remoteBanner.hidden = false;
  dom.remoteBannerText.textContent = `Controlling ${peer.name}`;
  dom.btnDevices.classList.add("is-remote-active");
  document.body.classList.add("is-remote-active");
  setDevicesOpen(false);
  renderDevicesList();

  clearInterval(remotePollTimer);
  pollRemoteStateOnce();
  remotePollTimer = setInterval(pollRemoteStateOnce, 650);
  showToast(`Controlling ${peer.name}`);
}

function disconnectRemote(restoreLocal = true) {
  if (!state.remotePeer) return;
  clearInterval(remotePollTimer);
  remotePollTimer = null;
  state.remotePeer = null;
  state.remoteSnapshot = null;
  state.remoteLastTrackKey = "";
  state.remoteQueueSig = "";

  dom.remoteBanner.hidden = true;
  dom.btnDevices.classList.remove("is-remote-active");
  document.body.classList.remove("is-remote-active");

  if (restoreLocal && savedLocalQueueBeforeRemote) {
    state.queue = savedLocalQueueBeforeRemote.queue;
    state.activeIndex = savedLocalQueueBeforeRemote.activeIndex;
    state.queueMode = savedLocalQueueBeforeRemote.queueMode;
    savedLocalQueueBeforeRemote = null;
    carousel.setTracks(state.queue, Math.max(0, state.activeIndex), true);
    updateDockTrack(getActiveTrack());
    renderQueueDrawer();
    dom.btnPlay.classList.toggle("is-playing", !audio.el.paused && Boolean(audio.el.src));
    syncPlaybackVisualState(!audio.el.paused && Boolean(audio.el.src));
  }
  renderDevicesList();
  publishLocalState(true);
}

async function transferPlaybackHere() {
  if (!state.remotePeer) return;
  const peer = state.remotePeer;
  // Unlock/resume AudioContext synchronously on the click gesture before any await
  audio.ensureAnalyser(true);
  try {
    const snap = await fetchRemoteState(peer.deviceId);
    await sendRemoteCommand(peer.deviceId, { action: "pause" }).catch(() => {});
    savedLocalQueueBeforeRemote = null;
    disconnectRemote(false);
    handleIncomingCommand({ action: "transferIn", snapshot: snap });
    showToast("Playing on this device");
  } catch {
    showToast(`Could not transfer from ${peer.name}`);
  }
}

async function transferPlaybackToPeer(peer, _retried = false) {
  if (!peer) return;
  try {
    if (state.remotePeer) {
      const snap = await fetchRemoteState(state.remotePeer.deviceId);
      await sendRemoteCommand(peer.deviceId, { action: "transferIn", snapshot: snap });
      await sendRemoteCommand(state.remotePeer.deviceId, { action: "pause" }).catch(() => {});
    } else {
      lastStatePushAt = performance.now();
      await pushLocalState(buildLocalSnapshot());
      await transferPlaybackTo(peer.deviceId);
    }
    connectToPeer(peer);
    showToast(`Transferred playback to ${peer.name}`);
  } catch (err) {
    if (err?.pairingRequired && !_retried) {
      const paired = await promptForPeerPin(peer).catch(() => false);
      if (paired) return transferPlaybackToPeer(peer, true);
      return;
    }
    showToast(err.message || `Transfer to ${peer.name} failed`);
  }
}

function handleIncomingCommand(cmd) {
  if (!cmd || !cmd.action) return;

  if (state.remotePeer) {
    savedLocalQueueBeforeRemote = null;
    disconnectRemote(false);
  }

  switch (cmd.action) {
    case "play":
      if (audio.el.src) audio.play();
      else if (state.queue.length > 0) playTrackAt(Math.max(0, state.activeIndex), true);
      break;
    case "pause":
      audio.pause();
      break;
    case "toggle":
    case "togglePlay":
      if (!audio.el.src && state.queue.length > 0) {
        playTrackAt(Math.max(0, state.activeIndex), true);
      } else {
        audio.togglePlay();
      }
      break;
    case "next":
      playNext(false);
      break;
    case "prev":
      playPrev();
      break;
    case "toggle_like": {
      const cur = getActiveTrack();
      if (cur && dom.btnLike) {
        dom.btnLike.click();
      }
      break;
    }
    case "seek":
      if (typeof cmd.position === "number") {
        audio.seek(Math.max(0, cmd.position));
        lyricsView.syncTime(Math.max(0, cmd.position), true);
      }
      break;
    case "setVolume":
      if (typeof cmd.volume === "number") setVolume(cmd.volume);
      break;
    case "playIndex":
      if (Number.isInteger(cmd.index)) playTrackAt(cmd.index, true);
      break;
    case "playTrack":
      if (cmd.track) startSmartQueueForTrack(cmd.track, true);
      break;
    case "playPlaylist":
      if (Array.isArray(cmd.tracks) && cmd.tracks.length) {
        startPlaylistPlayback(cmd.tracks, cmd.startIndex || 0, Boolean(cmd.shuffleStart));
      }
      break;
    case "addToQueue":
      if (cmd.track) addTrackToQueue(cmd.track);
      break;
    case "removeFromQueue":
      if (Number.isInteger(cmd.index)) removeFromQueue(cmd.index);
      break;
    case "reorderQueue":
      if (Number.isInteger(cmd.fromIndex) && Number.isInteger(cmd.toIndex)) {
        reorderQueue(cmd.fromIndex, cmd.toIndex);
      }
      break;
    case "setShuffle":
      state.shuffle = typeof cmd.shuffle === "boolean" ? cmd.shuffle : !state.shuffle;
      updateModePills();
      saveState();
      break;
    case "setRepeat":
      if (["off", "all", "one"].includes(cmd.repeat)) {
        state.repeat = cmd.repeat;
      } else {
        const order = ["off", "all", "one"];
        state.repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
      }
      updateModePills();
      saveState();
      break;
    case "setQuality":
      if (cmd.quality) setQuality(cmd.quality);
      break;
    case "toggleLike":
      dom.btnLike.click();
      break;
    case "dislike":
      dom.menuDislike.click();
      break;
    case "refreshRadio":
      if (getActiveTrack()) {
        state.queueMode = "radio";
        rebuildRadioTail(getActiveTrack());
      }
      break;
    case "transferIn": {
      const snap = cmd.snapshot;
      if (!snap || !Array.isArray(snap.queue) || !snap.queue.length) break;
      state.queue = snap.queue.map((t) => ({ ...t }));
      state.activeIndex = Math.max(0, Math.min(snap.activeIndex ?? 0, state.queue.length - 1));
      state.queueMode = snap.queueMode || "radio";
      if (typeof snap.shuffle === "boolean") state.shuffle = snap.shuffle;
      if (["off", "all", "one"].includes(snap.repeat)) state.repeat = snap.repeat;
      if (["low", "medium", "high"].includes(snap.quality)) state.quality = snap.quality;
      updateModePills();
      updateQualityUI();
      audio.setVolume(state.volume > 0 ? state.volume : state.lastNonZeroVolume || 0.85);
      audio.ensureAnalyser(true);
      carousel.setTracks(state.queue, state.activeIndex, true);
      setView("player");
      playTrackAt(state.activeIndex, snap.isPlaying !== false, Math.max(0, snap.currentTime || 0));
      break;
    }
    default:
      break;
  }
  publishLocalState(true);
}

function deviceTypeBadge(type) {
  switch (type) {
    case "tv":
      return "TV";
    case "mobile":
    case "android":
      return "Phone";
    case "windows":
      return "Windows";
    case "macos":
      return "Mac";
    default:
      return "Device";
  }
}

function renderDevicesList() {
  const selfInfo = state.selfDevice;
  if (selfInfo) {
    dom.devicesSelfName.textContent = selfInfo.name || "This Device";
    dom.devicesSelfIp.textContent = `Wi-Fi IP: ${selfInfo.ip}:${selfInfo.port}`;
  }

  const isLocalActive = !state.remotePeer;
  dom.devicesSelfRow.classList.toggle("is-active", isLocalActive);
  dom.devicesSelfStatus.textContent = isLocalActive
    ? "Playing locally"
    : "Tap to switch back to this device";
  dom.devicesSelfPill.textContent = isLocalActive ? "Active" : "Play Here";
  dom.devicesSelfPill.classList.toggle("is-active", isLocalActive);

  dom.btnDevices.classList.toggle("has-peers", state.peers.length > 0);
  dom.devicesPeerList.innerHTML = "";

  if (!state.peers.length) {
    dom.devicesPeerList.innerHTML = `<div class="devices-empty">No other Glass Flow devices found yet.<br/>Open Glass Flow on another device on the same Wi-Fi, or add its IP below.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  state.peers.forEach((peer) => {
    const isSelected = state.remotePeer?.deviceId === peer.deviceId;
    const row = document.createElement("div");
    row.className = `device-row${isSelected ? " is-active" : ""}`;
    row.tabIndex = 0;

    const meta = document.createElement("div");
    meta.className = "device-row-meta";
    const nameEl = document.createElement("div");
    nameEl.className = "device-row-name";
    nameEl.textContent = `${peer.name} (${deviceTypeBadge(peer.deviceType)})`;
    const subEl = document.createElement("div");
    subEl.className = "device-row-sub";
    const pinHint = peer.pairingRequired && !peer.paired ? " · PIN" : "";
    const kindHint = peer.viaCloud ? " · Cloud" : " · LAN";
    subEl.textContent = (peer.isPlaying && peer.nowPlayingTitle
      ? `Playing · ${peer.nowPlayingTitle}`
      : peer.viaCloud ? "Ready · Over Internet" : `Ready · ${peer.ip}`) + (peer.isPlaying ? kindHint : (peer.viaCloud ? "" : " · LAN")) + pinHint;
    meta.appendChild(nameEl);
    meta.appendChild(subEl);

    const actions = document.createElement("div");
    actions.className = "device-row-actions";

    if (isSelected) {
      const pill = document.createElement("span");
      pill.className = "device-pill is-active";
      pill.textContent = "Controlling";
      actions.appendChild(pill);
    } else {
      const transferBtn = document.createElement("button");
      transferBtn.type = "button";
      transferBtn.className = "device-transfer-btn";
      transferBtn.textContent = "Transfer";
      transferBtn.title = `Send current playback to ${peer.name}`;
      transferBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        transferPlaybackToPeer(peer);
      });
      actions.appendChild(transferBtn);
    }

    row.addEventListener("click", () => {
      if (isSelected) {
        setDevicesOpen(false);
      } else {
        connectToPeer(peer);
      }
    });

    row.appendChild(meta);
    row.appendChild(actions);
    frag.appendChild(row);
  });

  dom.devicesPeerList.appendChild(frag);
}

let peersRefreshInFlight = false;

async function refreshPeersList() {
  if (peersRefreshInFlight) return;
  if (document.visibilityState === "hidden" && !state.devicesOpen) return;
  peersRefreshInFlight = true;
  try {
    const data = await fetchPeers();
    state.selfDevice = data.self || state.selfDevice;
    state.peers = Array.isArray(data.peers) ? data.peers : [];
    renderDevicesList();
  } catch {
    // Silent background retry
  } finally {
    peersRefreshInFlight = false;
  }
}

async function triggerLanScan(showFeedback = false) {
  lastLanScanAt = performance.now();
  if (dom.btnDeviceScan) {
    dom.btnDeviceScan.disabled = true;
    dom.btnDeviceScan.textContent = "Scanning...";
  }
  try {
    const data = await scanLanDevices();
    state.selfDevice = data.self || state.selfDevice;
    state.peers = Array.isArray(data.peers) ? data.peers : [];
    renderDevicesList();
    if (showFeedback) {
      const n = state.peers.length;
      showToast(n ? `Found ${n} device${n === 1 ? "" : "s"} on Wi-Fi` : "No other devices found on Wi-Fi");
    }
  } catch {
    if (showFeedback) showToast("Wi-Fi scan failed");
  } finally {
    if (dom.btnDeviceScan) {
      dom.btnDeviceScan.disabled = false;
      dom.btnDeviceScan.textContent = "Scan";
    }
  }
}

function bindLiquidGlassSheen() {
  let pendingEvent = null;
  let sheenRaf = null;
  let cachedGlass = null;
  let cachedRect = null;
  let cachedAt = 0;

  document.addEventListener(
    "pointermove",
    (e) => {
      if (
        document.body.classList.contains("is-scrolling") ||
        document.body.classList.contains("is-stage-switching") ||
        document.body.classList.contains("is-veil-active")
      ) {
        return;
      }
      pendingEvent = e;
      if (sheenRaf !== null) return;
      sheenRaf = requestAnimationFrame(() => {
        sheenRaf = null;
        if (!pendingEvent) return;
        const glass = pendingEvent.target.closest?.(".liquid-glass");
        if (!glass) {
          cachedGlass = null;
          cachedRect = null;
          return;
        }
        const now = performance.now();
        if (glass !== cachedGlass || !cachedRect || now - cachedAt > 250) {
          cachedGlass = glass;
          cachedRect = glass.getBoundingClientRect();
          cachedAt = now;
        }
        glass.style.setProperty("--mx", `${(pendingEvent.clientX - cachedRect.left).toFixed(1)}px`);
        glass.style.setProperty("--my", `${(pendingEvent.clientY - cachedRect.top).toFixed(1)}px`);
      });
    },
    { passive: true }
  );
}

function showToast(message) {
  dom.toastText.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2600);
}

/* ==========================================================================
   Event Wiring & Keyboard Shortcuts
   ========================================================================== */

function bindUIEvents() {
  dom.tabHome.addEventListener("click", () => setView("home"));
  dom.tabPlayer.addEventListener("click", () => setView("player"));
  dom.btnEmptyGoHome.addEventListener("click", () => setView("home"));

  dom.dockArtist.addEventListener("click", (e) => {
    const active = getActiveTrack();
    if (
      active &&
      active.artist &&
      state.view === "home" &&
      !document.body.classList.contains("is-mobile") &&
      !document.body.classList.contains("is-tv")
    ) {
      e.stopPropagation();
      monochromeShell?.openArtistPage?.({
        name: primaryArtistName(active.artist),
        picture: active.thumbnail || "",
      });
    }
  });

  dom.islandOpenPlayer.addEventListener("click", (e) => {
    const isMobileShell =
      document.body.classList.contains("is-mobile") && !document.body.classList.contains("is-tv");
    if (
      e.target.closest?.(".more-anchor") ||
      e.target.closest?.("#btn-like") ||
      e.target.closest?.("#btn-dock-add-playlist") ||
      (!isMobileShell && e.target.closest?.("#dock-artist"))
    ) {
      return;
    }
    if (state.view === "home" && state.queue.length > 0) {
      monochromeShell ? monochromeShell.navigateTo("player") : setView("player");
    }
  });

  // Mobile native gestures: backdrop dismiss, swipe-up mini-player, swipe-down Now Playing & sheets
  dom.mobileSheetBackdrop?.addEventListener("click", () => {
    if (state.queueOpen) setQueueOpen(false);
    if (state.moreOpen) setMoreOpen(false);
    if (state.volumeOpen) setVolumeOpen(false);
    if (state.devicesOpen) setDevicesOpen(false);
  });

  dom.lyricsMiniHeader?.addEventListener("click", () => {
    if (document.body.classList.contains("is-mobile") && state.lyricsOpen) {
      setLyricsOpen(false);
    }
  });

  function bindVerticalSwipe(targetEl, { direction, threshold = 48, canStart, onTrigger, applyDrag }) {
    if (!targetEl) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let dragged = false;

    targetEl.addEventListener(
      "touchstart",
      (e) => {
        if (!document.body.classList.contains("is-mobile") || document.body.classList.contains("is-tv")) return;
        if (e.touches.length !== 1) return;
        if (canStart && !canStart(e)) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        tracking = true;
        dragged = false;
      },
      { passive: true }
    );

    targetEl.addEventListener(
      "touchmove",
      (e) => {
        if (!tracking || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (!dragged && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          tracking = false;
          applyDrag?.(0, true);
          return;
        }
        const match = direction === "up" ? dy < -10 : dy > 10;
        const axisClear = Math.abs(dy) > Math.abs(dx) * 1.3;
        if (match && axisClear && applyDrag) {
          dragged = true;
          applyDrag(dy, false);
        }
      },
      { passive: true }
    );

    const end = (e) => {
      if (!tracking) return;
      tracking = false;
      const touch = e.changedTouches?.[0];
      const dy = touch ? touch.clientY - startY : 0;
      const triggered = direction === "up" ? dy <= -threshold : dy >= threshold;
      if (applyDrag) applyDrag(0, true);
      if (triggered) {
        onTrigger();
      } else if (dragged && applyDrag) {
        applyDrag(0, true);
      }
      dragged = false;
    };
    targetEl.addEventListener("touchend", end, { passive: true });
    targetEl.addEventListener("touchcancel", end, { passive: true });
  }

  bindVerticalSwipe(dom.playerDock, {
    direction: "up",
    threshold: 26,
    canStart: () => state.view === "home" && state.queue.length > 0,
    onTrigger: () => {
      monochromeShell ? monochromeShell.navigateTo("player") : setView("player");
    },
  });

  const dismissNowPlayingDrag = (dy, reset) => {
    if (!dom.stage) return;
    if (reset) {
      dom.stage.style.transition = "";
      dom.stage.style.transform = "";
    } else {
      dom.stage.style.transition = "none";
      dom.stage.style.transform = `translate3d(0, ${Math.max(0, dy).toFixed(0)}px, 0)`;
    }
  };
  const dismissNowPlaying = () => {
    if (!monochromeShell?.goBackHistory?.()) setView("home");
  };

  for (const el of [dom.stageSheetHandle, dom.carouselViewport, dom.playerDock]) {
    bindVerticalSwipe(el, {
      direction: "down",
      threshold: 52,
      canStart: (e) => {
        if (state.view !== "player") return false;
        if (el === dom.playerDock && e.target.closest?.(".scrubber, button, input")) return false;
        return true;
      },
      applyDrag: dismissNowPlayingDrag,
      onTrigger: dismissNowPlaying,
    });
  }

  bindVerticalSwipe(dom.queueDrawer, {
    direction: "down",
    threshold: 42,
    canStart: () => {
      const list = dom.queueList;
      return state.queueOpen && (!list || list.scrollTop <= 2);
    },
    applyDrag: (dy, reset) => {
      if (!dom.queueDrawer) return;
      if (reset) {
        dom.queueDrawer.style.transition = "";
        dom.queueDrawer.style.transform = "";
      } else {
        dom.queueDrawer.style.transition = "none";
        dom.queueDrawer.style.transform = `translate3d(0, ${Math.max(0, dy).toFixed(0)}px, 0)`;
      }
    },
    onTrigger: () => setQueueOpen(false),
  });

  for (const [el, closeFn, isOpenFn] of [
    [dom.morePopover, () => setMoreOpen(false), () => state.moreOpen],
    [dom.devicesPopover, () => setDevicesOpen(false), () => state.devicesOpen],
    [dom.volumePopover, () => setVolumeOpen(false), () => state.volumeOpen],
  ]) {
    bindVerticalSwipe(el, {
      direction: "down",
      threshold: 42,
      canStart: () => isOpenFn() && (!el || el.scrollTop <= 2),
      applyDrag: (dy, reset) => {
        if (!el) return;
        if (reset) {
          el.style.transition = "";
          el.style.transform = "";
        } else {
          el.style.transition = "none";
          el.style.transform = `translate3d(0, ${Math.max(0, dy).toFixed(0)}px, 0)`;
        }
      },
      onTrigger: closeFn,
    });
  }

  // Taste Tuner & Refresh Mix controls
  bindTasteArtistSearch();
  dom.btnTasteToggle.addEventListener("click", () => {
    const opening = dom.tasteTuner.hidden;
    if (opening) renderTasteChips();
    dom.tasteTuner.hidden = !opening;
    if (!opening) state.tasteTunerDismissed = true;
  });

  dom.btnTasteDone.addEventListener("click", () => {
    dom.tasteTuner.hidden = true;
    state.tasteTunerDismissed = true;
    if (hasTasteProfile()) {
      loadHomeFeed(true);
    }
  });

  dom.btnRefreshRecs.addEventListener("click", () => {
    state.refreshSeed += 1;
    showToast("Refreshing your mix...");
    loadHomeFeed(true);
  });

  // Explicit Like & "Less like this" Taste Feedback
  dom.btnLike.addEventListener("click", (e) => {
    e.stopPropagation();
    const active = getActiveTrack();
    if (!active) return;
    const liked = toggleLikeTrack(active);
    updateLikeButton(active);
    monochromeShell?.onLikeChanged?.();
    state.homeTasteDirty = true;
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "toggleLike" });
    }
    showToast(liked ? `Liked "${active.title}"` : "Removed like");
  });

  dom.menuDislike.addEventListener("click", () => {
    setMoreOpen(false);
    const active = getActiveTrack();
    if (!active) return;
    if (state.remotePeer) {
      dislikeTrack(active);
      dispatchRemoteCommand({ action: "dislike" });
      showToast("Got it — playing less like this");
      return;
    }
    const dislikedKey = trackNormKey(active);
    dislikeTrack(active);
    resetListenTelemetry(null);
    state.homeTasteDirty = true;
    showToast("Got it — we'll play less like this");

    // Trim any duplicate upcoming occurrence of this track
    for (let i = state.queue.length - 1; i > state.activeIndex; i--) {
      if (trackNormKey(state.queue[i]) === dislikedKey) {
        state.queue.splice(i, 1);
      }
    }
    carousel.syncTracksInPlace(state.queue, state.activeIndex);
    renderQueueDrawer();
    playNext(false);
    if (state.queueMode === "radio") {
      rebuildRadioTail(getActiveTrack());
    }
  });

  // Fast Search pill (220ms debounce)
  if (window.innerWidth <= 680) {
    dom.searchInput.placeholder = "Search";
  }
  dom.searchPill.addEventListener("click", () => openSearch());
  dom.searchInput.addEventListener("focus", () => {
    dom.searchWrapper.classList.add("is-expanded");
    document.body.classList.add("is-search-open");
    if (window.innerWidth <= 680) {
      dom.searchInput.placeholder = "Search songs, artists...";
    }
  });

  dom.searchInput.addEventListener("input", () => {
    const val = dom.searchInput.value;
    dom.searchClear.hidden = !val;
    clearTimeout(searchTimer);
    if (!val.trim()) {
      dom.searchResults.hidden = true;
      return;
    }
    searchTimer = setTimeout(() => performSearch(val), 220);
  });

  dom.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(searchTimer);
      const q = dom.searchInput.value.trim();
      if (q && monochromeShell?.openSearchPage && !document.body.classList.contains("is-tv")) {
        closeSearch();
        monochromeShell.openSearchPage(q);
      } else {
        performSearch(q);
      }
    } else if (e.key === "Escape") {
      closeSearch();
    }
  });

  dom.searchClear.addEventListener("click", (e) => {
    e.stopPropagation();
    clearTimeout(searchTimer);
    if (searchAbort) {
      searchAbort.abort();
      searchAbort = null;
    }
    dom.searchInput.value = "";
    dom.searchClear.hidden = true;
    dom.searchResults.hidden = true;
    state.lastSearchResults = [];
    dom.searchInput.focus();
  });

  // Paste Spotify Playlist URL import
  dom.spotifyImportForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = dom.spotifyImportInput.value.trim();
    if (!raw) return;
    showToast("Importing Spotify playlist...");
    try {
      const token = await getValidSpotifyToken();
      const pl = await fetchSpotifyPlaylist(raw, token);
      if (!state.savedPlaylists.includes(pl.id)) {
        state.savedPlaylists.unshift(pl.id);
        saveState();
      }
      dom.spotifyImportInput.value = "";
      openPlaylistDetail(pl.id);
      loadHomeFeed();
    } catch (err) {
      showToast(err.message || "Invalid Spotify playlist link");
    }
  });

  // Playlist Detail controls
  dom.btnPlaylistBack.addEventListener("click", () => {
    if (!monochromeShell?.goBackHistory?.()) {
      closeDetailOverlay(dom.playlistDetail);
      clearDetailHeaderTint();
    }
  });
  dom.btnPdPlay.addEventListener("click", () => {
    const pl = state.activePlaylistDetail;
    if (pl && pl.tracks.length) {
      startPlaylistPlayback(pl.tracks, 0, false);
    }
  });
  dom.btnPdShuffle.addEventListener("click", () => {
    const pl = state.activePlaylistDetail;
    if (pl && pl.tracks.length) {
      startPlaylistPlayback(pl.tracks, 0, true);
    }
  });
  dom.btnPdQueueAll?.addEventListener("click", () => {
    const pl = state.activePlaylistDetail;
    if (!pl || !pl.tracks.length) return;
    let added = 0;
    const existing = new Set(state.queue.map(trackNormKey));
    for (const tr of pl.tracks) {
      const k = trackNormKey(tr);
      if (existing.has(k)) continue;
      existing.add(k);
      state.queue.push({ ...tr, _auto: false });
      added += 1;
    }
    if (added > 0) {
      carousel.syncTracksInPlace(state.queue, Math.max(0, state.activeIndex));
      renderQueueDrawer();
      saveState();
      showToast(`Added ${added} song${added === 1 ? "" : "s"} to queue`);
    } else {
      showToast("All songs already in queue");
    }
  });
  dom.btnPdSave.addEventListener("click", () => {
    const pl = state.activePlaylistDetail;
    if (!pl) return;
    state.savedPlaylists = state.savedPlaylists.filter((id) => id !== pl.id);
    saveState();
    dom.btnPdSave.hidden = true;
    showToast("Removed from saved playlists");
    loadHomeFeed();
  });

  // Spotify Connect PKCE Modal
  const syncSpotifyModalMeta = () => {
    if (dom.spotifyRedirectUri) {
      dom.spotifyRedirectUri.textContent = getSpotifyRedirectUri();
    }
    if (dom.spotifyLocalhostWarn) {
      dom.spotifyLocalhostWarn.hidden = !isLocalhostHostname();
    }
  };
  syncSpotifyModalMeta();
  dom.spotifyClientIdInput.value = getSavedClientId();

  dom.btnSpotifyCopyUri?.addEventListener("click", async () => {
    const uri = getSpotifyRedirectUri();
    try {
      await navigator.clipboard.writeText(uri);
      showToast(`Copied ${uri}`);
    } catch {
      showToast(`Redirect URI: ${uri}`);
    }
  });
  dom.btnSpotifyConnect?.addEventListener("click", () => {
    syncSpotifyModalMeta();
    dom.spotifyModal.hidden = false;
  });
  dom.btnSpotifyModalClose.addEventListener("click", () => {
    dom.spotifyModal.hidden = true;
  });
  dom.spotifyModal.addEventListener("pointerdown", (e) => {
    if (e.target === dom.spotifyModal) dom.spotifyModal.hidden = true;
  });
  dom.spotifyOauthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await startSpotifyLogin(dom.spotifyClientIdInput.value);
    } catch (err) {
      showToast(err.message || "Enter a valid Spotify Client ID");
    }
  });
  dom.btnSpotifyDisconnect.addEventListener("click", () => {
    disconnectSpotify();
    state.spotifyProfile = null;
    updateSpotifyConnectUI(null);
    dom.spotifyModal.hidden = true;
    showToast("Disconnected from Spotify");
    loadHomeFeed();
  });

  // Transport controls
  dom.btnPlay.addEventListener("click", () => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "toggle" });
      return;
    }
    if (!getActiveTrack()) {
      openSearch();
      return;
    }
    if (!audio.el.src) {
      playTrackAt(state.activeIndex, true);
    } else {
      state.hasPlayedSession = true;
      updateAmbientBackdrop(getActiveTrack()?.thumbnail, getActiveTrack()?.thumbnailFallback);
      audio.togglePlay();
    }
  });
  dom.btnPrev.addEventListener("click", () => playPrev());
  dom.btnNext.addEventListener("click", () => playNext(false));

  // Glass Connect Devices UI
  dom.btnDevices.addEventListener("click", (e) => {
    e.stopPropagation();
    setDevicesOpen(!state.devicesOpen);
  });

  dom.devicesSelfRow.addEventListener("click", () => {
    if (state.remotePeer) {
      transferPlaybackHere();
    }
    setDevicesOpen(false);
  });

  dom.btnDeviceScan.addEventListener("click", (e) => {
    e.stopPropagation();
    triggerLanScan(true);
  });

  dom.btnDeviceRename.addEventListener("click", async (e) => {
    e.stopPropagation();
    const current = state.selfDevice?.name || getSavedDeviceName() || "My Device";
    const next = await openPromptModal({
      title: "Rename device",
      message: "Name this device on Wi-Fi.",
      defaultValue: current,
      placeholder: "MacBook Pro",
      confirmText: "Rename",
    });
    if (next && next.trim()) {
      saveDeviceName(next.trim());
      const updated = await updateDeviceIdentity({ name: next.trim() });
      if (updated) state.selfDevice = updated;
      renderDevicesList();
      showToast(`Device renamed to "${next.trim()}"`);
    }
  });

  dom.devicesManualForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const host = dom.devicesManualIp.value.trim();
    if (!host) return;
    showToast(`Connecting to ${host}...`);
    try {
      const peer = await addManualPeer(host);
      dom.devicesManualIp.value = "";
      await refreshPeersList();
      if (peer.pairingRequired && !peer.paired) {
        const paired = await promptForPeerPin(peer).catch(() => false);
        if (!paired) return;
      }
      connectToPeer(peer);
    } catch (err) {
      showToast(err.message || "Could not connect to that IP");
    }
  });

  dom.btnDevicePinToggle?.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      pairingState = await updatePairingConfig({ enabled: !pairingState.enabled });
      renderPairingStatus();
      showToast(pairingState.enabled ? `PIN lock enabled (${pairingState.pin})` : "PIN lock disabled");
    } catch {
      showToast("Could not update PIN lock");
    }
  });

  dom.btnDevicePinRegen?.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      pairingState = await updatePairingConfig({ regenerate: true });
      renderPairingStatus();
      showToast(`New pairing PIN: ${pairingState.pin}`);
    } catch {
      showToast("Could not regenerate PIN");
    }
  });

  dom.btnDeviceGuestToggle?.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      pairingState = await updatePairingConfig({ allowLanGuests: !pairingState.allowLanGuests });
      renderPairingStatus();
      showToast(
        pairingState.allowLanGuests
          ? "Anyone on this Wi-Fi can now see & control"
          : "Only devices on your account can connect"
      );
      refreshPeers();
    } catch {
      showToast("Could not update Wi-Fi guest setting");
    }
  });

  dom.btnRemoteTransferHere.addEventListener("click", () => transferPlaybackHere());
  dom.btnRemoteDisconnect.addEventListener("click", () => {
    disconnectRemote(true);
    showToast("Switched back to this device");
  });

  // Utility buttons
  dom.btnLyrics.addEventListener("click", () => setLyricsOpen(!state.lyricsOpen));
  dom.btnLyricsClose?.addEventListener("click", () => setLyricsOpen(false));
  dom.btnQueue.addEventListener("click", () => setQueueOpen(!state.queueOpen));
  dom.btnQueueClose.addEventListener("click", () => setQueueOpen(false));

  dom.btnQueueRefresh.addEventListener("click", () => {
    const active = getActiveTrack();
    if (!active) return;
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "refreshRadio" });
      showToast(`Refreshing Up Next on ${state.remotePeer.name}...`);
      return;
    }
    state.queueMode = "radio";
    showToast(`Refreshing Up Next for "${active.title}"...`);
    rebuildRadioTail(active);
  });

  dom.btnQueueShuffle.addEventListener("click", () => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "setShuffle", shuffle: !state.shuffle });
      return;
    }
    state.shuffle = !state.shuffle;
    updateModePills();
    saveState();
    publishLocalState(true);
    showToast(state.shuffle ? "Shuffle On" : "Shuffle Off");
  });

  dom.btnQueueClear.addEventListener("click", () => {
    if (state.queue.length) clearAllQueue();
  });

  // More popover + Quality Switcher
  dom.btnMore.addEventListener("click", (e) => {
    e.stopPropagation();
    setMoreOpen(!state.moreOpen);
  });
  dom.menuShuffle.addEventListener("click", () => {
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "setShuffle", shuffle: !state.shuffle });
      return;
    }
    state.shuffle = !state.shuffle;
    updateModePills();
    saveState();
    publishLocalState(true);
  });
  dom.menuRepeat.addEventListener("click", () => {
    const order = ["off", "all", "one"];
    const nextRep = order[(order.indexOf(state.repeat) + 1) % order.length];
    if (state.remotePeer) {
      dispatchRemoteCommand({ action: "setRepeat", repeat: nextRep });
      return;
    }
    state.repeat = nextRep;
    updateModePills();
    saveState();
    publishLocalState(true);
  });
  dom.qualitySegmented.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".quality-seg");
    if (!btn || !btn.dataset.quality) return;
    setQuality(btn.dataset.quality);
  });
  dom.menuRefetchLyrics.addEventListener("click", () => {
    setMoreOpen(false);
    if (!getActiveTrack()) return;
    if (isDesktopHome() && nowPlayingRail) {
      nowPlayingRail.openLyricsEdit();
      return;
    }
    setLyricsOpen(true);
    dom.lyricsManualForm.hidden = false;
    dom.lyricsManualTitle.focus();
  });
  dom.menuOpenYt.addEventListener("click", () => {
    setMoreOpen(false);
    const track = getActiveTrack();
    if (!track || !track.id) {
      showToast("Play this track first to open its YouTube stream");
      return;
    }
    window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(track.id)}`, "_blank", "noopener");
  });

  // Translate lyrics toggle (wired right below)
  dom.btnLyricsTranslate?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleLyricsTranslate();
  });

  // Manual lyrics edit form
  dom.btnLyricsEdit.addEventListener("click", () => {
    dom.lyricsManualForm.hidden = !dom.lyricsManualForm.hidden;
    if (!dom.lyricsManualForm.hidden) dom.lyricsManualTitle.focus();
  });
  dom.lyricsManualForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const track = getActiveTrack();
    if (!track) return;
    const t = dom.lyricsManualTitle.value.trim();
    const a = dom.lyricsManualArtist.value.trim();
    if (!t) return;
    dom.lyricsManualForm.hidden = true;
    loadLyricsForTrack(track, t, a);
  });

  // Volume button + hover/click popover
  let volHoverTimer = null;
  dom.volumeAnchor.addEventListener("pointerenter", () => {
    clearTimeout(volHoverTimer);
    setVolumeOpen(true);
  });
  dom.volumeAnchor.addEventListener("pointerleave", () => {
    volHoverTimer = setTimeout(() => setVolumeOpen(false), 260);
  });
  dom.btnVolume.addEventListener("click", (e) => {
    e.stopPropagation();
    if (document.body.classList.contains("is-mobile")) {
      setVolumeOpen(!state.volumeOpen);
      return;
    }
    if (state.volume > 0) setVolume(0);
    else setVolume(state.lastNonZeroVolume || 0.8);
  });

  // Dismiss popovers/search on outside click
  document.addEventListener("pointerdown", (e) => {
    if (!dom.searchWrapper.contains(e.target)) closeSearch();
    if (state.moreOpen && !dom.morePopover.contains(e.target) && !dom.btnMore.contains(e.target)) {
      setMoreOpen(false);
    }
    if (state.volumeOpen && !dom.volumeAnchor.contains(e.target) && !dom.volumePopover.contains(e.target)) {
      setVolumeOpen(false);
    }
    if (state.devicesOpen && !dom.devicesAnchor.contains(e.target) && !dom.devicesPopover.contains(e.target)) {
      setDevicesOpen(false);
    }
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    const inInput = tag === "INPUT" || tag === "TEXTAREA";

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (monochromeShell) {
        if (monochromeShell.isCommandPaletteOpen()) monochromeShell.closeCommandPalette();
        else monochromeShell.openCommandPalette();
      } else {
        openSearch();
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key === "[") {
      e.preventDefault();
      monochromeShell?.goBackHistory?.();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key === "]") {
      e.preventDefault();
      monochromeShell?.goForwardHistory?.();
      return;
    }

    if (e.key === "Escape") {
      if (isGlassDialogOpen()) {
        closeGlassDialog();
        return;
      }
      if (monochromeShell?.isCommandPaletteOpen?.()) {
        monochromeShell.closeCommandPalette();
        return;
      }
      if (monochromeShell?.isPlaylistPickerOpen?.()) {
        monochromeShell.closePlaylistPicker();
        return;
      }
      closeSearch();
      setMoreOpen(false);
      setVolumeOpen(false);
      setDevicesOpen(false);
      if (!dom.spotifyModal.hidden) dom.spotifyModal.hidden = true;
      else if (monochromeShell?.isAlbumPeekOpen?.()) monochromeShell.closeAlbumPeek();
      else if (!dom.playlistDetail.hidden) {
        if (!monochromeShell?.goBackHistory?.()) {
          closeDetailOverlay(dom.playlistDetail);
          clearDetailHeaderTint();
        }
      } else if (monochromeShell?.isArtistDetailOpen?.()) {
        if (!monochromeShell?.goBackHistory?.()) monochromeShell.closeArtistDetail();
      } else if (state.queueOpen) setQueueOpen(false);
      else if (state.lyricsOpen) setLyricsOpen(false);
      else if (state.view === "player") {
        if (!monochromeShell?.goBackHistory?.()) setView("home");
      }
      return;
    }

    if (inInput) return;

    if (e.key === "/") {
      e.preventDefault();
      openSearch();
    } else if (e.key.toLowerCase() === "f") {
      e.preventDefault();
      if (state.view === "player") {
        if (!monochromeShell?.goBackHistory?.()) setView("home");
      } else {
        monochromeShell ? monochromeShell.navigateTo("player") : setView("player");
      }
    } else if (e.code === "Space") {
      e.preventDefault();
      dom.btnPlay.click();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (e.shiftKey) {
        wakeCoverNeighbors();
        audio.seek(audio.currentTime + 10);
      } else {
        playNext(false, { fromKeyboard: true });
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (e.shiftKey) {
        wakeCoverNeighbors();
        audio.seek(audio.currentTime - 10);
      } else {
        playPrev({ fromKeyboard: true });
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setVolume(state.volume + 0.08);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setVolume(state.volume - 0.08);
    } else if (e.key.toLowerCase() === "l") {
      e.preventDefault();
      if (isDesktopHome() && nowPlayingRail) {
        nowPlayingRail.focusLyrics();
      } else {
        const next = !state.lyricsOpen;
        setLyricsOpen(next);
        showToast(next ? "Lyrics On (L)" : "Lyrics Off");
      }
    } else if (e.key.toLowerCase() === "q") {
      e.preventDefault();
      if (isDesktopHome() && nowPlayingRail) {
        nowPlayingRail.focusQueue();
      } else {
        const next = !state.queueOpen;
        setQueueOpen(next);
        showToast(next ? "Up Next Open (Q)" : "Up Next Closed");
      }
    } else if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      if (state.volume > 0) {
        setVolume(0);
        showToast("Muted (M)");
      } else {
        setVolume(state.lastNonZeroVolume || 0.8);
        showToast("Unmuted (M)");
      }
    } else if (e.key.toLowerCase() === "h") {
      e.preventDefault();
      dom.btnLike.click();
    }
  });

  audio.bindMediaSessionHandlers({
    onPlay: () => audio.play(),
    onPause: () => audio.pause(),
    onPrev: () => runMediaKeyAction("prev", () => playPrev({ fromKeyboard: true })),
    onNext: () => runMediaKeyAction("next", () => playNext(false, { fromKeyboard: true })),
    onSeek: (sec) => audio.seek(sec),
  });
}

/* ==========================================================================
   Boot
   ========================================================================== */

function handleBackAction() {
  if (monochromeShell?.isCommandPaletteOpen?.()) {
    monochromeShell.closeCommandPalette();
    return true;
  }
  if (monochromeShell?.isPlaylistPickerOpen?.()) {
    monochromeShell.closePlaylistPicker();
    return true;
  }
  if (!dom.spotifyModal.hidden) {
    dom.spotifyModal.hidden = true;
    return true;
  }
  if (document.body.classList.contains("is-search-open") || !dom.searchResults.hidden) {
    dom.searchInput.value = "";
    dom.searchClear.hidden = true;
    closeSearch();
    return true;
  }
  if (state.devicesOpen) {
    setDevicesOpen(false);
    return true;
  }
  if (state.moreOpen) {
    setMoreOpen(false);
    return true;
  }
  if (state.volumeOpen) {
    setVolumeOpen(false);
    return true;
  }
  if (state.queueOpen) {
    setQueueOpen(false);
    return true;
  }
  if (monochromeShell?.isAlbumPeekOpen?.()) {
    monochromeShell.closeAlbumPeek();
    return true;
  }
  if (!dom.lyricsManualForm.hidden) {
    dom.lyricsManualForm.hidden = true;
    return true;
  }
  if (state.lyricsOpen) {
    setLyricsOpen(false);
    return true;
  }
  if (!dom.playlistDetail.hidden) {
    if (!monochromeShell?.goBackHistory?.()) {
      closeDetailOverlay(dom.playlistDetail);
      clearDetailHeaderTint();
    }
    return true;
  }
  if (monochromeShell?.isArtistDetailOpen?.()) {
    if (!monochromeShell?.goBackHistory?.()) monochromeShell.closeArtistDetail();
    return true;
  }
  if (!dom.tasteTuner.hidden) {
    dom.tasteTuner.hidden = true;
    state.tasteTunerDismissed = true;
    return true;
  }
  if (state.view === "player") {
    setView("home");
    return true;
  }
  return false;
}

function triggerHaptic(kind = "tick") {
  if (
    !document.body.classList.contains("is-mobile") ||
    document.body.classList.contains("is-tv")
  ) {
    return;
  }
  if (typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(kind === "confirm" ? 16 : 8);
    } catch {
      // Ignore unsupported vibrate
    }
  }
  fetch("/api/platform/haptic", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind }),
    keepalive: true,
  }).catch(() => {});
}

window.__glassHaptic = triggerHaptic;
window.__glassHandleBack = () => handleBackAction();

document.addEventListener(
  "click",
  (e) => {
    if (!document.body.classList.contains("is-mobile")) return;
    const btn = e.target.closest?.("#btn-play, #btn-like, #btn-next, #btn-prev, #btn-stage-viz, #btn-stage-cd");
    if (!btn) return;
    const kind = btn.id === "btn-like" || btn.id === "btn-play" ? "confirm" : "tick";
    triggerHaptic(kind);
  },
  { passive: true }
);

async function syncAndroidSafeInsets() {
  try {
    const res = await fetch("/api/platform/insets", { cache: "no-store" });
    if (!res.ok) return false;
    const data = await res.json();
    const top = Number(data?.top) || 0;
    const bottom = Number(data?.bottom) || 0;
    if (top > 0) {
      document.documentElement.style.setProperty("--safe-top", `${top}px`);
    }
    if (bottom >= 0 && (top > 0 || bottom > 0)) {
      document.documentElement.style.setProperty("--safe-bottom", `${bottom}px`);
    }
    return top > 0;
  } catch {
    return false;
  }
}

async function init() {
  const platform = detectPlatform();
  if (platform.isMobile && !platform.isTv) {
    if (!document.documentElement.style.getPropertyValue("--safe-top")) {
      document.documentElement.style.setProperty("--safe-top", "36px");
    }
    if (!document.documentElement.style.getPropertyValue("--safe-bottom")) {
      document.documentElement.style.setProperty("--safe-bottom", "20px");
    }
    if (platform.isAndroid) {
      syncAndroidSafeInsets().then((ok) => {
        if (!ok) setTimeout(() => syncAndroidSafeInsets(), 600);
      });
    }
  }
  updateGreeting();
  loadState();
  audio.setVolume(state.volume);
  updateVolumeVisual(state.volume);
  updateModePills();
  updateQualityUI();

  bindScrubber();
  bindVolumeSlider();
  bindLiquidGlassSheen();
  bindUIEvents();
  portalDockPopovers();
  let popoverResizeRaf = null;
  window.addEventListener("resize", () => {
    if (popoverResizeRaf !== null) return;
    popoverResizeRaf = requestAnimationFrame(() => {
      popoverResizeRaf = null;
      if (state.moreOpen) positionDockPopover(dom.morePopover, dom.btnMore, "center");
      if (state.volumeOpen) positionDockPopover(dom.volumePopover, dom.btnVolume, "center");
      if (state.devicesOpen) positionDockPopover(dom.devicesPopover, dom.btnDevices, "right");
    });
  });

  // Wake Cover-Flow neighbor covers on cursor movement, wheel, or pointer interaction; hide after 6s idle
  let lastWakeAt = 0;
  dom.stage?.addEventListener(
    "pointermove",
    (e) => {
      if (Math.hypot(e.clientX - lastPointerWake.x, e.clientY - lastPointerWake.y) < 3) return;
      lastPointerWake = { x: e.clientX, y: e.clientY };
      const now = performance.now();
      const isHidden =
        carousel?.isCardsHidden?.() || document.body.classList.contains("is-chrome-idle");
      if (!isHidden && now - lastWakeAt < 220) return;
      lastWakeAt = now;
      wakeCoverNeighbors();
    },
    { passive: true }
  );
  dom.stage?.addEventListener("pointerdown", () => wakeCoverNeighbors());
  dom.stage?.addEventListener("wheel", () => wakeCoverNeighbors(), { passive: true });

  monochromeShell = initMonochromeShell({
    audio,
    visualizer,
    setView: (v) => setView(v),
    getView: () => state.view,
    getActiveTrack: () => getActiveTrack(),
    getQuality: () => state.quality,
    setQuality: (q) => setQuality(q),
    getSavedSpotifyIds: () => state.savedPlaylists.slice(),
    playTrackSmart: (tr) => startSmartQueueForTrack(tr, false),
    playPlaylist: (tracks, startIdx, shuffleStart) =>
      startPlaylistPlayback(tracks, startIdx, shuffleStart, false),
    addTrackToQueue: (tr) => addTrackToQueue(tr),
    trackNormKey: (tr) => trackNormKey(tr),
    syncPlayingTrackRows: () => syncPlayingTrackRows(),
    createTrackRow: (tr, collection, opts) => createHomeTrackRow(tr, collection || [tr], opts),
    openPlaylistDetailObject: (pl, opts) => openLocalPlaylistDetail(pl, opts),
    openPlaylistById: (urlOrId, opts) => openPlaylistDetail(urlOrId, opts),
    openSpotifyModal: () => {
      if (dom.spotifyRedirectUri) {
        dom.spotifyRedirectUri.textContent = getSpotifyRedirectUri();
      }
      if (dom.spotifyLocalhostWarn) {
        dom.spotifyLocalhostWarn.hidden = !isLocalhostHostname();
      }
      if (dom.spotifyModal) dom.spotifyModal.hidden = false;
    },
    upgradeArtwork: (tracks, containerEl) => upgradeTracksArtworkInDom(tracks, containerEl),
    recordSearchPlay: (tr) => recordSearchPlay(tr),
    closeLyricsAndQueue: () => {
      if (state.lyricsOpen) setLyricsOpen(false);
      if (state.queueOpen) setQueueOpen(false);
    },
    syncActiveLikeButton: () => updateLikeButton(getActiveTrack()),
    syncPlaybackVisual: () => {
      const playing = state.remotePeer
        ? Boolean(state.remoteSnapshot?.isPlaying)
        : !audio.el.paused && Boolean(audio.el.src);
      syncPlaybackVisualState(playing);
    },
    syncAmbientBackdrop: () => {
      const active = getActiveTrack();
      if (active) {
        document.body.classList.add("has-played-session");
        updateAmbientBackdrop(active.thumbnail, active.thumbnailFallback);
      } else {
        resetAmbientToBlack();
      }
    },
    hasMixesData: () => Boolean(state.homeData?.dailyMixes?.length),
    hasBecauseData: () => Boolean(state.homeData?.becauseYouListened?.tracks?.length),
    closeMoreMenu: () => setMoreOpen(false),
    pausePlayback: () => {
      if (state.remotePeer) dispatchRemoteCommand({ action: "pause" });
      else audio.pause();
    },
    refreshHomeFeedSilent: () => loadHomeFeed(true),
    triggerSearchQuery: (q) => {
      openSearch();
      dom.searchInput.value = q;
      dom.searchClear.hidden = !q;
      performSearch(q);
    },
    showToast: (msg) => showToast(msg),
  });

  initCloudSync({
    getQuality: () => state.quality,
    setQuality: (q) => setQuality(q),
    showToast: (msg) => showToast(msg),
  });
  window.addEventListener("glass:cloud-synced", (ev) => {
    const merged = ev.detail;
    if (!merged || !Array.isArray(merged.spotifyPlaylists) || merged.spotifyPlaylists.length === 0) {
      return;
    }
    let added = false;
    for (const p of merged.spotifyPlaylists) {
      if (!p || !p.id || CURATED_SPOTIFY_IDS.has(p.id) || p.source === "spotify-personal") continue;
      if (!state.savedPlaylists.includes(p.id)) {
        state.savedPlaylists.push(p.id);
        added = true;
      }
    }
    monochromeShell?.onLibraryUpdated?.();
    if (added) {
      saveState();
      loadHomeFeed(true);
    }
  });

  initTvAndMobileNav(platform, {
    onPrev: () => runMediaKeyAction("prev", () => playPrev({ fromKeyboard: true })),
    onNext: () => runMediaKeyAction("next", () => playNext(false, { fromKeyboard: true })),
    onTogglePlay: () => runMediaKeyAction("toggle", () => dom.btnPlay.click()),
    onSeekDelta: (delta) => audio.seek(Math.max(0, audio.currentTime + delta)),
    onBack: () => handleBackAction(),
    isPlayerView: () => state.view === "player",
  });

  // Initialize Flush Right-Side Liquid Glass Now Playing Rail (Desktop Home/Browse ONLY)
  nowPlayingRail = initNowPlayingRail({
    onOpenPlayer: () =>
      monochromeShell ? monochromeShell.navigateTo("player") : setView("player"),
    onOpenArtist: (artist) => monochromeShell?.openArtistPage?.(artist),
    onToggleLike: () => dom.btnLike.click(),
    onAddToPlaylist: (tr) => monochromeShell?.openPlaylistPicker?.(tr),
    onSeek: (sec) => {
      if (state.remotePeer) {
        dispatchRemoteCommand({ action: "seek", position: sec });
      } else {
        audio.seek(sec);
        if (audio.el.paused && getActiveTrack()) audio.play();
        publishLocalState(true);
      }
    },
    onRefetchLyrics: (t, a) => {
      const tr = getActiveTrack();
      if (tr) loadLyricsForTrack(tr, t, a);
    },
    onToggleLyricsTranslate: () => toggleLyricsTranslate(),
    onPlayIndex: (idx) => {
      if (state.remotePeer) dispatchRemoteCommand({ action: "playIndex", index: idx });
      else if (idx !== state.activeIndex || audio.el.paused) playTrackAt(idx, true);
    },
    onRemoveQueue: (idx) => removeFromQueue(idx),
    onReorderQueue: (fromIdx, toIdx) => reorderQueue(fromIdx, toIdx),
    onRefreshQueue: () => {
      const active = getActiveTrack();
      if (!active) return;
      if (state.remotePeer) dispatchRemoteCommand({ action: "refreshRadio" });
      else {
        state.queueMode = "radio";
        rebuildRadioTail(active);
      }
    },
    onToggleShuffle: () => dom.menuShuffle.click(),
    onClearQueue: () => clearAllQueue(),
    closeAlbumPeekIfOpen: () => {
      if (monochromeShell?.isAlbumPeekOpen?.()) monochromeShell.closeAlbumPeek();
    },
  });

  // Fluid critically-damped spring scrolling across shelves & workspace
  initFluidScrolling();

  // Start on Home with pure obsidian black backdrop until user plays a song
  setView("home");
  syncPlaybackVisualState(false, true);
  resetAmbientToBlack();

  if (state.queue.length > 0) {
    if (state.activeIndex < 0) state.activeIndex = 0;
    const active = getActiveTrack();
    carousel.setTracks(state.queue, state.activeIndex, true);
    updateDockTrack(active);
  }
  renderQueueDrawer();

  // Initialize Glass Connect LAN multi-device discovery & two-way command stream
  const deviceType = platform.isTv
    ? "tv"
    : platform.isMobile
      ? "mobile"
      : platform.isWindowsDesktop
        ? "windows"
        : platform.isMacDesktop
          ? "macos"
          : "desktop";
  const savedName = getSavedDeviceName();
  const defaultFriendlyName =
    savedName || (platform.isTv ? "Fire TV Stick" : platform.isMobile ? "Android Phone" : undefined);
  updateDeviceIdentity({ name: defaultFriendlyName, deviceType }).then((info) => {
    if (info) state.selfDevice = info;
  });
  subscribeConnectEvents({
    onCommand: (cmd) => handleIncomingCommand(cmd),
  });
  publishLocalState(true);
  refreshPeersList();
  refreshPairingStatus();
  clearInterval(peerRefreshTimer);
  peerRefreshTimer = setInterval(refreshPeersList, 6000);

  const cb = await handleSpotifyCallback();
  if (cb.ok) {
    showToast("Connected to Spotify!");
  } else if (cb.error) {
    showToast(`Spotify connect: ${cb.error}`);
  }

  window.__glassApp = {
    audio,
    state,
    visualizer,
    lyricsView,
    setView,
    setLyricsOpen,
    updateDockTrack,
    getActiveTrack,
  };

  await loadHomeFeed();
}

init();
