/**
 * Glass Flow — Monochrome-Inspired Desktop Shell Controller
 * Handles:
 *  - Collapsible Sidebar + In-App Back/Forward History Stack (⌘[ / ⌘])
 *  - Home Sub-Tabs (Home | Hot & New | Editor's Picks) + Deezer Hot & New Album Grid
 *  - Library (Custom Playlists CRUD, Liked Tracks, Top Artists, Hidden Tracks, Live Filter)
 *  - Recent Listening History (Relative timestamps, Play All, Clear)
 *  - Settings (7 Themes, Typography, Effects, Fullscreen Player, 10-Band EQ & AutoEQ,
 *              Playback Speed/Pitch, PreAmp/Mono/ExpVol, Sleep Timer, Interface, Import/Export)
 *  - Power-User Command Palette (⌘K) & Add-to-Playlist Modal
 */

import {
  CURATED_SPOTIFY_IDS,
  applyThumbWithFallback,
  fetchDeezerAlbum,
  fetchExplore,
  fetchSpotifyPlaylist,
  formatTime,
} from "./api.js";
import { clearDetailHeaderTint, closeDetailOverlay } from "./artworkAccent.js";
import {
  bindCardKeyboard,
  createAlbumCard,
  createArtistCircleCard,
  initDiscoverModule,
  primaryArtistName,
} from "./discover.js";
import { openConfirmModal, openPromptModal } from "./modal.js";
import { renderCrateStack } from "./inspoFeatures.js";
import {
  EQ_LABELS,
  EQ_PRESETS,
  THEMES,
  addTrackToCustomPlaylist,
  applySettingsToDom,
  buildLibraryExportJson,
  buildPlaylistM3u,
  createCustomPlaylist,
  deleteCustomPlaylist,
  getCustomPlaylists,
  getFollowedArtists,
  getSavedAlbums,
  getSettings,
  importCustomPlaylistWithTracks,
  importLibraryOrPlaylistText,
  removeTrackFromCustomPlaylist,
  renameCustomPlaylist,
  toggleSaveAlbum,
  updateSettings,
} from "./settings.js";
import {
  clearRecentPlays,
  getDislikedTracks,
  getLikedTracks,
  getRecentPlays,
  getTasteStats,
  getTopArtists,
  isTrackLiked,
  recordPlaylistAdd,
  resetTasteProfile,
  toggleLikeTrack,
  undislikeTrack,
} from "./taste.js";

function relativeTime(tsMs) {
  if (!tsMs) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 7) return `${days}d ago`;
  return new Date(tsMs).toLocaleDateString();
}

function downloadTextFile(filename, text, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 150);
}

export function initMonochromeShell(ctx) {
  const settings = getSettings();
  applySettingsToDom(settings);
  if (settings.visualizer && ctx.audio) {
    ctx.audio.mobileAnalyserAllowed = true;
  }
  ctx.audio.applyDspSettings(settings);
  ctx.visualizer.configure({ enabled: settings.visualizer, style: settings.visualizerStyle });

  const ui = {
    sidebar: document.getElementById("sidebar"),
    btnCollapse: document.getElementById("btn-sidebar-collapse"),
    sidebarItems: Array.from(
      document.querySelectorAll(".sidebar-item[data-page], .sidebar-foot-item[data-page]")
    ),
    sidebarPlaylistsList: document.getElementById("sidebar-playlists-list"),
    btnSidebarNewPlaylist: document.getElementById("btn-sidebar-new-playlist"),
    btnCmdPalette: document.getElementById("btn-cmd-palette"),
    btnSidebarSleep: document.getElementById("btn-sidebar-sleep"),
    sidebarSleepLabel: document.getElementById("sidebar-sleep-label"),
    btnSidebarSpotify: document.getElementById("btn-sidebar-spotify"),
    sidebarSpotifyLabel: document.getElementById("sidebar-spotify-label"),

    btnNavBack: document.getElementById("btn-nav-back"),
    btnNavForward: document.getElementById("btn-nav-forward"),
    btnHeaderEq: document.getElementById("btn-header-eq"),
    btnHeaderSleep: document.getElementById("btn-header-sleep"),
    headerSleepText: document.getElementById("header-sleep-text"),

    mobileHeaderTitle: document.getElementById("mobile-header-title"),
    btnMobileSettings: document.getElementById("btn-mobile-settings"),
    btnMobileSpotify: document.getElementById("btn-mobile-spotify"),
    mobileTabBtns: Array.from(document.querySelectorAll("[data-mobile-tab]")),

    pages: {
      home: document.getElementById("page-home"),
      search: document.getElementById("page-search"),
      library: document.getElementById("page-library"),
      recent: document.getElementById("page-recent"),
      settings: document.getElementById("page-settings"),
    },

    homeSubtabs: Array.from(document.querySelectorAll("[data-home-tab]")),
    homeHeaderTabs: document.getElementById("home-header-tabs"),
    homePanels: {
      "for-you": document.getElementById("home-tab-for-you"),
      "hot-new": document.getElementById("home-tab-hot-new"),
      picks: document.getElementById("home-tab-picks"),
    },
    btnHeroCoverflow: document.getElementById("btn-hero-coverflow"),
    homeJumpbackSection: document.getElementById("home-jumpback-section"),
    homeJumpbackGrid: document.getElementById("home-jumpback-grid"),
    btnJumpbackAll: document.getElementById("btn-jumpback-all"),
    hotnewMeta: document.getElementById("hotnew-meta"),
    hotnewAlbumsGrid: document.getElementById("hotnew-albums-grid"),
    hotnewTracksGrid: document.getElementById("hotnew-tracks-grid"),
    btnHotnewRefresh: document.getElementById("btn-hotnew-refresh"),

    libPlaylistsGrid: document.getElementById("lib-playlists-grid"),
    btnLibNewPlaylist: document.getElementById("btn-lib-new-playlist"),
    btnLibImportFile: document.getElementById("btn-lib-import-file"),
    btnLibImportSpotify: document.getElementById("btn-lib-import-spotify"),
    btnSpotifyModalImportLink: document.getElementById("btn-spotify-modal-import-link"),
    libSubtabs: Array.from(document.querySelectorAll("[data-lib-tab]")),
    libFilterInput: document.getElementById("lib-filter-input"),
    libTabContent: document.getElementById("lib-tab-content"),

    recentSubtitle: document.getElementById("recent-subtitle"),
    recentTracksList: document.getElementById("recent-tracks-list"),
    btnRecentPlayAll: document.getElementById("btn-recent-play-all"),
    btnRecentClear: document.getElementById("btn-recent-clear"),

    settingsSearchInput: document.getElementById("settings-search-input"),
    settingsSubtabs: Array.from(document.querySelectorAll("[data-settings-tab]")),
    settingsPanels: {
      appearance: document.getElementById("settings-tab-appearance"),
      audio: document.getElementById("settings-tab-audio"),
      interface: document.getElementById("settings-tab-interface"),
      data: document.getElementById("settings-tab-data"),
    },
    themeGrid: document.getElementById("settings-theme-grid"),
    settingFontPreset: document.getElementById("setting-font-preset"),
    settingUiScale: document.getElementById("setting-ui-scale"),
    settingUiScaleVal: document.getElementById("setting-ui-scale-val"),
    settingAmbientBg: document.getElementById("setting-ambient-bg"),
    settingPauseFade: document.getElementById("setting-pause-fade"),
    settingDisableBlur: document.getElementById("setting-disable-blur"),
    settingSquareCover: document.getElementById("setting-square-cover"),
    settingCdSpin: document.getElementById("setting-cd-spin"),
    settingVisualizer: document.getElementById("setting-visualizer"),
    settingVisualizerStyle: document.getElementById("setting-visualizer-style"),

    settingsQualitySeg: document.getElementById("settings-quality-seg"),
    settingSpeed: document.getElementById("setting-speed"),
    settingSpeedVal: document.getElementById("setting-speed-val"),
    btnSpeedReset: document.getElementById("btn-speed-reset"),
    settingPreservePitch: document.getElementById("setting-preserve-pitch"),
    settingCrossfade: document.getElementById("setting-crossfade"),
    settingCrossfadeVal: document.getElementById("setting-crossfade-val"),
    settingEqEnabled: document.getElementById("setting-eq-enabled"),
    eqStudioBody: document.getElementById("eq-studio-body"),
    eqPresetsRow: document.getElementById("eq-presets-row"),
    eqSlidersGrid: document.getElementById("eq-sliders-grid"),
    settingPreamp: document.getElementById("setting-preamp"),
    settingPreampVal: document.getElementById("setting-preamp-val"),
    settingExpVolume: document.getElementById("setting-exp-volume"),
    settingMonoAudio: document.getElementById("setting-mono-audio"),
    sleepTimerStatus: document.getElementById("sleep-timer-status"),
    sleepTimerPills: document.getElementById("sleep-timer-pills"),

    settingShowQuality: document.getElementById("setting-show-quality"),
    settingCompactDensity: document.getElementById("setting-compact-density"),
    settingShowJumpback: document.getElementById("setting-show-jumpback"),
    settingShowMixes: document.getElementById("setting-show-mixes"),
    settingShowBecause: document.getElementById("setting-show-because"),
    settingAutoUpdate: document.getElementById("setting-auto-update"),

    updateCurrentVersion: document.getElementById("update-current-version"),
    updateStatusText: document.getElementById("update-status-text"),
    btnUpdateCheck: document.getElementById("btn-update-check"),
    btnUpdateInstall: document.getElementById("btn-update-install"),
    updateBanner: document.getElementById("update-banner"),
    updateBannerText: document.getElementById("update-banner-text"),
    btnUpdateBannerInstall: document.getElementById("btn-update-banner-install"),
    btnUpdateBannerDismiss: document.getElementById("btn-update-banner-dismiss"),

    settingsSpotifyStatus: document.getElementById("settings-spotify-status"),
    btnSettingsSpotify: document.getElementById("btn-settings-spotify"),
    btnExportLibrary: document.getElementById("btn-export-library"),
    btnImportLibrary: document.getElementById("btn-import-library"),
    settingsTasteStats: document.getElementById("settings-taste-stats"),
    btnResetTaste: document.getElementById("btn-reset-taste"),

    fileImportInput: document.getElementById("file-import-input"),

    btnStageExit: document.getElementById("btn-stage-exit"),
    btnStageCd: document.getElementById("btn-stage-cd"),
    btnStageViz: document.getElementById("btn-stage-viz"),
    btnExpandPlayer: document.getElementById("btn-expand-player"),
    btnDockAddPlaylist: document.getElementById("btn-dock-add-playlist"),
    menuAddPlaylist: document.getElementById("menu-add-playlist"),

    pdKicker: document.getElementById("pd-kicker"),
    btnPdExportM3u: document.getElementById("btn-pd-export-m3u"),
    btnPdRename: document.getElementById("btn-pd-rename"),
    btnPdDelete: document.getElementById("btn-pd-delete"),

    cmdPalette: document.getElementById("cmd-palette"),
    cmdInput: document.getElementById("cmd-input"),
    cmdList: document.getElementById("cmd-list"),

    pickerModal: document.getElementById("playlist-picker-modal"),
    btnPickerClose: document.getElementById("btn-picker-close"),
    pickerTrackLabel: document.getElementById("picker-track-label"),
    pickerPlaylistList: document.getElementById("picker-playlist-list"),
    pickerNewForm: document.getElementById("picker-new-form"),
    pickerNewInput: document.getElementById("picker-new-input"),
  };

  let activePage = "home";
  let activeHomeTab = "for-you";
  let activeLibTab = "liked";
  let activeSettingsTab = "appearance";
  const pageScrollTop = new Map();
  let exploreData = null;
  let exploreLoading = false;
  let pickerTargetTrack = null;
  let spotifyPersonal = null;

  // In-app Back/Forward navigation history stack (supports pages + album/playlist/artist details)
  const navHistory = [{ page: "home", homeTab: "for-you", detail: null }];
  let navPos = 0;
  let discover = null;

  // Sleep Timer state
  let sleepMode = "off"; // "off" | "timer" | "track"
  let sleepEndAtMs = 0;
  let sleepInterval = null;

  function updateHistoryButtons() {
    if (ui.btnNavBack) ui.btnNavBack.disabled = navPos <= 0;
    if (ui.btnNavForward) ui.btnNavForward.disabled = navPos >= navHistory.length - 1;
  }

  function pushNav(entry) {
    const cur = navHistory[navPos];
    const sameDetail = JSON.stringify(cur?.detail || null) === JSON.stringify(entry.detail || null);
    if (cur && cur.page === entry.page && cur.homeTab === entry.homeTab && sameDetail) return;
    navHistory.splice(navPos + 1);
    navHistory.push({ ...entry, detail: entry.detail || null });
    if (navHistory.length > 40) navHistory.shift();
    navPos = navHistory.length - 1;
    updateHistoryButtons();
  }

  function pushDetailHistory(detail) {
    pushNav({
      page: activePage,
      homeTab: activePage === "home" ? activeHomeTab : undefined,
      detail,
    });
  }

  function closeAllDetails({ immediate = false } = {}) {
    const pd = document.getElementById("playlist-detail");
    if (pd && !pd.hidden) closeDetailOverlay(pd, { immediate });
    discover?.closeArtistDetail?.({ immediate });
    clearDetailHeaderTint();
  }

  function restoreHistoryEntry(entry) {
    if (!entry) return;
    if (entry.detail?.type === "artist") {
      navigateTo(entry.page || "home", { recordHistory: false, homeTab: entry.homeTab });
      discover?.openArtistPage?.(entry.detail.ref, { recordHistory: false });
      return;
    }
    if (entry.detail?.type === "album") {
      navigateTo(entry.page || "home", { recordHistory: false, homeTab: entry.homeTab });
      discover?.openAlbumDetail?.(entry.detail.ref, { recordHistory: false });
      return;
    }
    if (entry.detail?.type === "playlist") {
      navigateTo(entry.page || "home", { recordHistory: false, homeTab: entry.homeTab });
      ctx.openPlaylistById?.(entry.detail.ref, { recordHistory: false });
      return;
    }
    navigateTo(entry.page || "home", { recordHistory: false, homeTab: entry.homeTab });
  }

  function applyHomeSectionVisibility() {
    const s = getSettings();
    if (ui.homeJumpbackSection) {
      const hasRecent = getRecentPlays().length > 0;
      ui.homeJumpbackSection.hidden = !s.showJumpBackIn || !hasRecent;
    }
    const mixesSec = document.getElementById("home-mixes-section");
    if (mixesSec) {
      mixesSec.hidden = !s.showMadeForYou || !ctx.hasMixesData?.();
    }
    const becauseSec = document.getElementById("home-because-section");
    if (becauseSec) {
      becauseSec.hidden = !s.showBecause || !ctx.hasBecauseData?.();
    }
  }

  function setHomeTab(tab, recordHistory = true) {
    activeHomeTab = tab;
    ui.homeSubtabs.forEach((btn) => {
      const on = btn.dataset.homeTab === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    });
    for (const [k, el] of Object.entries(ui.homePanels)) {
      if (el) el.hidden = k !== tab;
    }
    if (tab === "hot-new" && !exploreData && !exploreLoading) {
      loadExploreFeed();
    }
    updateSidebarActive(activePage);
    if (recordHistory) {
      pushNav({ page: "home", homeTab: tab });
    }
  }

  function currentScrollKey() {
    return activePage === "home" ? `home:${activeHomeTab}` : activePage;
  }

  function navigateTo(page, { recordHistory = true, homeTab = null } = {}) {
    if (page === "player") {
      activePage = "player";
      updateSidebarActive("player");
      ctx.setView("player");
      if (recordHistory) pushNav({ page: "player" });
      return;
    }

    const homeScroll = document.getElementById("home-scroll");
    if (homeScroll && activePage !== "player") {
      pageScrollTop.set(currentScrollKey(), homeScroll.scrollTop);
    }

    const validPage = ui.pages[page] ? page : "home";
    const nextHomeTab = homeTab || (validPage === "home" ? activeHomeTab : activeHomeTab);
    activePage = validPage;

    // Close detail overlays when switching top-level pages
    closeAllDetails();

    ctx.setView("home");
    for (const [k, el] of Object.entries(ui.pages)) {
      if (!el) continue;
      const isCur = k === validPage;
      el.hidden = !isCur;
      el.classList.toggle("is-active", isCur);
    }

    if (ui.homeHeaderTabs) {
      ui.homeHeaderTabs.hidden = validPage !== "home";
    }
    document.body.classList.toggle("page-search", validPage === "search");
    if (validPage === "home" && homeTab) {
      setHomeTab(homeTab, false);
    }
    updateSidebarActive(validPage);

    if (validPage === "home") {
      renderJumpBackIn();
      applyHomeSectionVisibility();
      if (!exploreData && !exploreLoading) loadExploreFeed(false);
    } else if (validPage === "search") {
      discover?.renderGenreSurfaces?.();
    } else if (validPage === "library") {
      renderLibrary();
    } else if (validPage === "recent") {
      renderRecent();
    } else if (validPage === "settings") {
      syncSettingsControls();
    }

    if (homeScroll) {
      const targetKey = validPage === "home" ? `home:${nextHomeTab}` : validPage;
      const savedTop = pageScrollTop.get(targetKey) || 0;
      if (document.body.classList.contains("is-mobile")) {
        requestAnimationFrame(() => {
          homeScroll.scrollTop = savedTop;
        });
      } else {
        homeScroll.scrollTop = 0;
      }
    }

    if (recordHistory) {
      pushNav({ page: validPage, homeTab: validPage === "home" ? activeHomeTab : undefined, detail: null });
    }
  }

  function updateSidebarActive(page) {
    ui.sidebarItems.forEach((btn) => {
      const dp = btn.dataset.page;
      const libShortcut = btn.dataset.libShortcut || "";
      let active = false;
      if (page === "home") {
        if (activeHomeTab === "hot-new" || activeHomeTab === "picks") {
          active = dp === "new";
        } else {
          active = dp === "home";
        }
      } else if (page === "library") {
        if (libShortcut) {
          if (libShortcut === "playlists") {
            active = activeLibTab === "playlists";
          } else {
            active = activeLibTab === libShortcut;
          }
        } else {
          active = dp === "library";
        }
      } else {
        active = dp === page;
      }
      btn.classList.toggle("is-active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });

    // Keep Mobile Bottom Tab Bar & Header Title in sync
    if (ui.mobileTabBtns.length) {
      const activeMobileTab =
        page === "home" && (activeHomeTab === "hot-new" || activeHomeTab === "picks")
          ? "new"
          : page === "recent"
            ? "library"
            : page;
      ui.mobileTabBtns.forEach((btn) => {
        const on = btn.dataset.mobileTab === activeMobileTab;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-selected", String(on));
      });
    }
    if (ui.mobileHeaderTitle) {
      const labels = {
        home: activeHomeTab === "hot-new" || activeHomeTab === "picks" ? "Explore" : "Glass Flow",
        library: "Library",
        search: "Search",
        recent: "Recently Played",
        settings: "Settings",
      };
      ui.mobileHeaderTitle.textContent = labels[page] || "Glass Flow";
    }
  }

  function goBackHistory() {
    if (navPos <= 0) {
      const pd = document.getElementById("playlist-detail");
      if (pd && !pd.hidden) {
        closeDetailOverlay(pd);
        clearDetailHeaderTint();
        return true;
      }
      if (discover?.isArtistDetailOpen?.()) {
        discover.closeArtistDetail();
        return true;
      }
      return false;
    }
    navPos -= 1;
    restoreHistoryEntry(navHistory[navPos]);
    updateHistoryButtons();
    return true;
  }

  function goForwardHistory() {
    if (navPos >= navHistory.length - 1) return false;
    navPos += 1;
    restoreHistoryEntry(navHistory[navPos]);
    updateHistoryButtons();
    return true;
  }

  /* ========================================================================
     Jump Back In & Hot & New (Deezer Charts + Album Detail)
     ======================================================================== */

  function renderJumpBackIn() {
    if (!ui.homeJumpbackSection || !ui.homeJumpbackGrid) return;
    const s = getSettings();
    const recent = getRecentPlays().slice(0, 12);
    if (!s.showJumpBackIn || !recent.length) {
      ui.homeJumpbackSection.hidden = true;
      return;
    }
    ui.homeJumpbackSection.hidden = false;
    ui.homeJumpbackGrid.innerHTML = "";
    const frag = document.createDocumentFragment();
    recent.forEach((tr) => {
      const card = document.createElement("article");
      card.className = "mono-album-card is-borderless am-recent-card";
      card.tabIndex = 0;
      if (ctx.trackNormKey) card.dataset.trackKey = ctx.trackNormKey(tr);

      const artWrap = document.createElement("div");
      artWrap.className = "mono-album-art-wrap";
      const img = document.createElement("img");
      img.className = "mono-album-art";
      img.alt = tr.title || "Track";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      applyThumbWithFallback(img, tr.thumbnail, tr.thumbnailFallback);

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "playlist-card-play";
      playBtn.setAttribute("aria-label", `Play ${tr.title}`);
      playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
      playBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        ctx.playTrackSmart(tr);
      });

      artWrap.appendChild(img);
      artWrap.appendChild(playBtn);

      const title = document.createElement("div");
      title.className = "mono-album-title";
      title.textContent = tr.title;

      const sub = document.createElement("div");
      sub.className = "mono-album-sub";
      const artistBtn = document.createElement("button");
      artistBtn.type = "button";
      artistBtn.className = "artist-link";
      artistBtn.textContent = tr.artist || "Unknown Artist";
      artistBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        discover?.openArtistPage?.({
          name: primaryArtistName(tr.artist),
          picture: tr.thumbnail || "",
        });
      });
      sub.appendChild(artistBtn);

      card.appendChild(artWrap);
      card.appendChild(title);
      card.appendChild(sub);
      card.addEventListener("click", () => ctx.playTrackSmart(tr));
      bindCardKeyboard(card, () => ctx.playTrackSmart(tr));
      frag.appendChild(card);
    });
    ui.homeJumpbackGrid.appendChild(frag);
    ctx.syncPlayingTrackRows?.();
    ctx.upgradeArtwork?.(recent, ui.homeJumpbackGrid);
  }

  async function loadExploreFeed(force = false) {
    if (exploreLoading) return;
    if (exploreData && !force) {
      renderExploreFeed();
      discover?.renderHomeExploreEnhancements?.(exploreData);
      return;
    }
    exploreLoading = true;
    if (ui.hotnewMeta) ui.hotnewMeta.textContent = "Loading fresh releases...";
    if (ui.hotnewAlbumsGrid && activeHomeTab === "hot-new") {
      ui.hotnewAlbumsGrid.innerHTML = Array.from({ length: 10 })
        .map(
          () => `
          <div class="mono-album-card" style="pointer-events:none">
            <div class="shimmer-box" style="width:100%;aspect-ratio:1/1;border-radius:10px"></div>
            <div class="shimmer-box" style="height:14px;width:76%;margin-top:10px"></div>
            <div class="shimmer-box" style="height:11px;width:54%;margin-top:6px"></div>
          </div>`
        )
        .join("");
    }
    try {
      exploreData = await fetchExplore(force);
      renderExploreFeed();
      discover?.renderHomeExploreEnhancements?.(exploreData);
    } catch {
      if (ui.hotnewMeta) ui.hotnewMeta.textContent = "Could not load Hot & New right now";
      if (ui.hotnewAlbumsGrid) {
        ui.hotnewAlbumsGrid.innerHTML = `<div class="mono-empty">Could not reach charts service. Try refreshing.</div>`;
      }
    } finally {
      exploreLoading = false;
    }
  }

  function renderExploreFeed() {
    if (!exploreData) return;
    const albums = exploreData.hotAlbums || [];
    const tracks = exploreData.hotTracks || [];
    if (ui.hotnewMeta) {
      ui.hotnewMeta.textContent = `${albums.length} trending albums · ${tracks.length} top tracks`;
    }

    if (ui.hotnewAlbumsGrid) {
      ui.hotnewAlbumsGrid.innerHTML = "";
      const frag = document.createDocumentFragment();
      albums.forEach((alb) => {
        frag.appendChild(
          createAlbumCard(alb, {
            onOpen: (a) => openDeezerAlbum(a),
            onPlay: (a) => discover?.playAlbum?.(a),
            onPeek: (a) => discover?.openAlbumPeek?.(a),
            onArtistClick: (art) => discover?.openArtistPage?.(art),
          })
        );
      });
      ui.hotnewAlbumsGrid.appendChild(frag);
    }

    if (ui.hotnewTracksGrid) {
      ui.hotnewTracksGrid.innerHTML = "";
      const frag = document.createDocumentFragment();
      tracks.forEach((tr, idx) =>
        frag.appendChild(
          ctx.createTrackRow(tr, tracks, {
            startIndex: idx,
            playAsCollection: true,
            compactGrid: true,
          })
        )
      );
      ui.hotnewTracksGrid.appendChild(frag);
      ctx.syncPlayingTrackRows?.();
    }
  }

  async function openDeezerAlbum(alb) {
    if (discover?.openAlbumDetail) {
      return discover.openAlbumDetail(alb);
    }
    ctx.showToast(`Opening ${alb.title}...`);
    try {
      const detail = await fetchDeezerAlbum(alb.id);
      ctx.openPlaylistDetailObject(detail, { kicker: "Album" });
    } catch (err) {
      ctx.showToast(err.message || "Could not open album");
    }
  }

  /* ========================================================================
     Library (Custom Playlists, Liked Tracks, Top Artists, Hidden Tracks)
     ======================================================================== */

  function getSpotifyPlaylistsForUi() {
    const live = Array.isArray(spotifyPersonal?.playlists) ? spotifyPersonal.playlists : [];
    let persisted = [];
    try {
      const raw = localStorage.getItem("glass_spotify_playlists_v1");
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) persisted = parsed;
    } catch {
      persisted = [];
    }
    const merged = [...live, ...persisted]
      .filter((p) => p && p.id && !CURATED_SPOTIFY_IDS.has(p.id))
      .filter((p, idx, arr) => arr.findIndex((x) => x.id === p.id) === idx);
    merged.sort((a, b) => {
      const ap = a.source === "spotify-personal" ? 0 : 1;
      const bp = b.source === "spotify-personal" ? 0 : 1;
      return ap - bp;
    });
    return merged;
  }

  function renderSidebarPlaylists() {
    if (!ui.sidebarPlaylistsList) return;
    const list = getCustomPlaylists();
    const spotifyList = getSpotifyPlaylistsForUi();
    ui.sidebarPlaylistsList.innerHTML = "";
    if (!list.length && !spotifyList.length) {
      ui.sidebarPlaylistsList.innerHTML = `<div class="sidebar-empty-hint">No custom playlists yet</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    list.slice(0, 12).forEach((pl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sidebar-pl-item";
      btn.title = `${pl.name} (${pl.tracks.length} tracks)`;
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 18V5l12-2v13"></path>
          <circle cx="6" cy="18" r="3"></circle>
          <circle cx="18" cy="16" r="3"></circle>
        </svg>
        <span class="sidebar-label">${escapeHtml(pl.name)}</span>
      `;
      btn.addEventListener("click", () => openCustomPlaylist(pl));
      frag.appendChild(btn);
    });
    spotifyList.slice(0, 20).forEach((pl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sidebar-pl-item";
      btn.title = `${pl.name} (Spotify · ${pl.trackCount || 0} tracks)`;
      btn.innerHTML = `
        <svg class="spotify-dot-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.58 14.42a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.55-1.15a.75.75 0 0 1-.33-1.46c4.58-1.05 8.5-.6 11.66 1.33a.75.75 0 0 1 .25 1.03Zm1.22-2.72a.94.94 0 0 1-1.29.31c-3.23-1.99-8.15-2.56-11.97-1.4a.94.94 0 1 1-.55-1.8c4.37-1.33 9.79-.68 13.5 1.6a.94.94 0 0 1 .31 1.29Zm.11-2.84C14.04 8.56 7.66 8.35 3.96 9.47a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.3-1.04 15.77 1.61a1.12 1.12 0 0 1-1.17 1.93Z"/>
        </svg>
        <span class="sidebar-label">${escapeHtml(pl.name)}</span>
      `;
      btn.addEventListener("click", () => {
        ctx.openPlaylistById?.(pl.id, { kicker: "Spotify Playlist" });
      });
      frag.appendChild(btn);
    });
    ui.sidebarPlaylistsList.appendChild(frag);
  }

  function openCustomPlaylist(pl) {
    navigateTo("library", { recordHistory: true });
    ctx.openPlaylistDetailObject(pl, {
      kicker: "Personal Playlist",
      isCustom: true,
      onRemoveTrack: (idx) => {
        removeTrackFromCustomPlaylist(pl.id, idx);
        renderSidebarPlaylists();
        renderLibrary();
        openCustomPlaylist(pl);
        ctx.showToast("Removed from playlist");
      },
      onRename: async () => {
        const next = await openPromptModal({
          title: "Rename playlist",
          defaultValue: pl.name,
          placeholder: "Playlist name",
          confirmText: "Rename",
        });
        if (next && next.trim()) {
          renameCustomPlaylist(pl.id, next.trim());
          renderSidebarPlaylists();
          renderLibrary();
          openCustomPlaylist(pl);
          ctx.showToast(`Renamed to "${next.trim()}"`);
        }
      },
      onDelete: async () => {
        const ok = await openConfirmModal({
          title: "Delete playlist?",
          message: `Remove "${pl.name}" from your library? This cannot be undone.`,
          confirmText: "Delete",
          danger: true,
        });
        if (!ok) return;
        deleteCustomPlaylist(pl.id);
        const pd = document.getElementById("playlist-detail");
        if (pd && !pd.hidden) closeDetailOverlay(pd);
        clearDetailHeaderTint();
        renderSidebarPlaylists();
        renderLibrary();
        ctx.showToast(`Deleted "${pl.name}"`);
      },
      onExportM3u: () => {
        const safe = (pl.name || "playlist").replace(/[^a-z0-9-_]+/gi, "_");
        downloadTextFile(`${safe}.m3u8`, buildPlaylistM3u(pl), "audio/x-mpegurl;charset=utf-8");
        ctx.showToast(`Exported ${safe}.m3u8`);
      },
    });
  }

  function renderLibrary() {
    renderSidebarPlaylists();
    if (ui.libPlaylistsGrid) {
      ui.libPlaylistsGrid.innerHTML = "";
      const frag = document.createDocumentFragment();

      // Monochrome signature dashed "+ Create playlist" card
      const createCard = document.createElement("button");
      createCard.type = "button";
      createCard.className = "mono-create-card";
      createCard.innerHTML = `
        <div class="mono-create-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </div>
        <span class="mono-album-title">Create playlist</span>
      `;
      createCard.addEventListener("click", promptNewPlaylist);
      frag.appendChild(createCard);

      const customs = getCustomPlaylists();
      customs.forEach((pl) => {
        const card = document.createElement("article");
        card.className = "mono-album-card";
        card.tabIndex = 0;

        const artWrap = document.createElement("div");
        artWrap.className = "mono-album-art-wrap";
        if (pl.cover) {
          const img = document.createElement("img");
          img.className = "mono-album-art";
          img.alt = pl.name;
          img.loading = "lazy";
          img.decoding = "async";
          img.referrerPolicy = "no-referrer";
          applyThumbWithFallback(img, pl.cover, pl.cover);
          artWrap.appendChild(img);
        } else {
          const ph = document.createElement("div");
          ph.className = "mono-album-placeholder";
          ph.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;
          artWrap.appendChild(ph);
        }

        const title = document.createElement("div");
        title.className = "mono-album-title";
        title.textContent = pl.name;

        const sub = document.createElement("div");
        sub.className = "mono-album-sub";
        sub.textContent = `${pl.tracks.length} track${pl.tracks.length === 1 ? "" : "s"}`;

        card.appendChild(artWrap);
        card.appendChild(title);
        card.appendChild(sub);
        card.addEventListener("click", () => openCustomPlaylist(pl));
        frag.appendChild(card);
      });

      const spotifyPls = getSpotifyPlaylistsForUi();
      spotifyPls.forEach((pl) => {
        const card = document.createElement("article");
        card.className = "mono-album-card";
        card.tabIndex = 0;

        const artWrap = document.createElement("div");
        artWrap.className = "mono-album-art-wrap";
        if (pl.cover) {
          const img = document.createElement("img");
          img.className = "mono-album-art";
          img.alt = pl.name;
          img.loading = "lazy";
          img.decoding = "async";
          img.referrerPolicy = "no-referrer";
          applyThumbWithFallback(img, pl.cover, pl.cover);
          artWrap.appendChild(img);
        } else {
          const ph = document.createElement("div");
          ph.className = "mono-album-placeholder";
          ph.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;
          artWrap.appendChild(ph);
        }

        const title = document.createElement("div");
        title.className = "mono-album-title";
        title.textContent = pl.name;

        const sub = document.createElement("div");
        sub.className = "mono-album-sub";
        const count = Number(pl.trackCount) || 0;
        sub.textContent = `Spotify · ${count} track${count === 1 ? "" : "s"}`;

        card.appendChild(artWrap);
        card.appendChild(title);
        card.appendChild(sub);
        card.addEventListener("click", () => {
          ctx.openPlaylistById?.(pl.id, { kicker: "Spotify Playlist" });
        });
        frag.appendChild(card);
      });

      ui.libPlaylistsGrid.appendChild(frag);
    }

    renderLibraryTabContent();
  }

  function renderLibraryTabContent() {
    if (!ui.libTabContent) return;
    const q = (ui.libFilterInput?.value || "").trim().toLowerCase();
    ui.libTabContent.innerHTML = "";

    if (activeLibTab === "liked") {
      const localLiked = getLikedTracks();
      const spotifyLikedRaw = Array.isArray(spotifyPersonal?.likedTracks)
        ? spotifyPersonal.likedTracks
        : [];
      const seenKeys = new Set(localLiked.map((t) => ctx.trackNormKey?.(t) || `${t.title}|${t.artist}`.toLowerCase()));
      const mergedLiked = [...localLiked];
      let spotifyAdded = 0;
      for (const tr of spotifyLikedRaw) {
        if (!tr || !tr.title) continue;
        const k = ctx.trackNormKey?.(tr) || `${tr.title}|${tr.artist}`.toLowerCase();
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        mergedLiked.push(tr);
        spotifyAdded += 1;
      }
      const liked = mergedLiked.filter(
        (t) => !q || (t.title || "").toLowerCase().includes(q) || (t.artist || "").toLowerCase().includes(q)
      );
      if (!liked.length) {
        ui.libTabContent.innerHTML = `
          <div class="mono-empty-state">
            <div class="mono-empty-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M12 20.4s-7.2-4.6-9.4-8.8C1.1 8.7 2.8 5 6.3 4.6c2-.2 3.7.8 4.7 2.2 1-1.4 2.7-2.4 4.7-2.2 3.5.4 5.2 4.1 3.7 7-2.2 4.2-9.4 8.8-9.4 8.8Z"/></svg>
            </div>
            <h3>${q ? "No matching liked tracks" : "No liked tracks yet"}</h3>
            <p>${q ? "Try a different filter query." : "Click the heart icon on any track or connect Spotify to sync liked songs here."}</p>
          </div>`;
        return;
      }

      const bar = document.createElement("div");
      bar.className = "lib-action-bar";
      const metaLabel = spotifyAdded > 0
        ? `${liked.length} liked track${liked.length === 1 ? "" : "s"} · synced with Spotify`
        : `${liked.length} liked track${liked.length === 1 ? "" : "s"}`;
      bar.innerHTML = `<span class="section-meta">${metaLabel}</span>`;
      const playAll = document.createElement("button");
      playAll.type = "button";
      playAll.className = "mono-btn-solid";
      playAll.textContent = "Play Liked";
      playAll.addEventListener("click", () => ctx.playPlaylist(liked, 0, false));
      bar.appendChild(playAll);
      ui.libTabContent.appendChild(bar);

      const list = document.createElement("div");
      list.className = "mono-track-list";
      liked.forEach((tr, idx) => {
        list.appendChild(createDenseTrackRow(tr, idx, { onPlay: () => ctx.playPlaylist(liked, idx, false) }));
      });
      ui.libTabContent.appendChild(list);
      ctx.syncPlayingTrackRows?.();
      return;
    }

    if (activeLibTab === "albums") {
      const albums = getSavedAlbums().filter(
        (a) => !q || a.title.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q)
      );
      if (!albums.length) {
        ui.libTabContent.innerHTML = `
          <div class="mono-empty-state">
            <div class="mono-empty-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/></svg>
            </div>
            <h3>${q ? "No matching saved albums" : "No saved albums yet"}</h3>
            <p>${q ? "Try a different filter query." : "Open any album or use Quick Peek and click Save Album to collect it here."}</p>
          </div>`;
        return;
      }

      // Inspo 2: Grid | Crate Stack view toggle (defaults to Crate on mobile for tactile vinyl deck)
      const storedMode = getSettings().albumViewMode;
      const viewMode =
        storedMode === "grid" || storedMode === "crate"
          ? storedMode
          : document.body.classList.contains("is-mobile")
            ? "crate"
            : "grid";
      const bar = document.createElement("div");
      bar.className = "lib-tab-action-bar";
      bar.innerHTML = `
        <span class="lib-tab-count">${albums.length} saved album${albums.length === 1 ? "" : "s"}</span>
        <div class="mono-seg-group album-view-seg" role="radiogroup" aria-label="Album layout">
          <button type="button" class="mono-seg${viewMode === "grid" ? " is-active" : ""}" data-view="grid">Grid</button>
          <button type="button" class="mono-seg${viewMode === "crate" ? " is-active" : ""}" data-view="crate">Crate</button>
        </div>
      `;
      bar.querySelectorAll("[data-view]").forEach((btn) => {
        btn.addEventListener("click", () => {
          updateSettings({ albumViewMode: btn.dataset.view });
          renderLibraryTabContent();
        });
      });
      ui.libTabContent.appendChild(bar);

      if (viewMode === "crate") {
        ui.libTabContent.appendChild(
          renderCrateStack(albums, {
            onOpen: (a) => openDeezerAlbum(a),
            onPlay: (a) => discover?.playAlbum?.(a),
            onArtistClick: (art) => discover?.openArtistPage?.(art),
            onRemove: (alb) => {
              toggleSaveAlbum(alb);
              renderLibraryTabContent();
              ctx.showToast(`Removed "${alb.title}"`);
            },
          })
        );
        return;
      }

      const grid = document.createElement("div");
      grid.className = "mono-album-grid";
      albums.forEach((alb) => {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "album-card-peek album-card-remove";
        rmBtn.title = "Remove saved album";
        rmBtn.textContent = "×";
        rmBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleSaveAlbum(alb);
          renderLibraryTabContent();
          ctx.showToast(`Removed "${alb.title}"`);
        });
        grid.appendChild(
          createAlbumCard(alb, {
            onOpen: (a) => openDeezerAlbum(a),
            onPlay: (a) => discover?.playAlbum?.(a),
            onPeek: (a) => discover?.openAlbumPeek?.(a),
            onArtistClick: (art) => discover?.openArtistPage?.(art),
            extraAction: rmBtn,
          })
        );
      });
      ui.libTabContent.appendChild(grid);
      return;
    }

    if (activeLibTab === "artists") {
      const followed = getFollowedArtists().map((a) => ({
        id: a.id,
        name: a.name,
        picture: a.picture || "",
        fans: a.fans || 0,
        subtitle: "Following",
      }));
      const seenNames = new Set(followed.map((a) => a.name.toLowerCase()));
      const top = getTopArtists()
        .filter((a) => !seenNames.has(a.name.toLowerCase()))
        .map((a) => ({
          id: "",
          name: a.name,
          picture: "",
          fans: 0,
          subtitle: `${a.plays} play${a.plays === 1 ? "" : "s"}${a.likes ? ` · ${a.likes} liked` : ""}`,
        }));
      const artists = [...followed, ...top].filter(
        (a) => !q || a.name.toLowerCase().includes(q)
      );
      if (!artists.length) {
        ui.libTabContent.innerHTML = `
          <div class="mono-empty-state">
            <div class="mono-empty-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="8" r="4"></circle><path d="M5 20a7 7 0 0 1 14 0"></path></svg>
            </div>
            <h3>No artists yet</h3>
            <p>Follow artists from their profile page or play songs to see your favorites here.</p>
          </div>`;
        return;
      }
      const grid = document.createElement("div");
      grid.className = "artists-circle-grid is-wide";
      artists.forEach((art) => {
        grid.appendChild(
          createArtistCircleCard(art, {
            subtitle: art.subtitle,
            onOpen: (a) => discover?.openArtistPage?.(a),
          })
        );
      });
      ui.libTabContent.appendChild(grid);
      return;
    }

    if (activeLibTab === "hidden") {
      const disliked = getDislikedTracks().filter(
        (t) => !q || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)
      );
      if (!disliked.length) {
        ui.libTabContent.innerHTML = `
          <div class="mono-empty-state">
            <h3>No hidden tracks</h3>
            <p>Tracks you mark as "Less like this" appear here so you can restore them anytime.</p>
          </div>`;
        return;
      }
      const list = document.createElement("div");
      list.className = "mono-track-list";
      disliked.forEach((tr) => {
        const row = document.createElement("div");
        row.className = "mono-track-row";
        row.innerHTML = `
          <div class="mono-track-info">
            <div class="mono-track-title">${escapeHtml(tr.title)}</div>
            <div class="mono-track-artist">${escapeHtml(tr.artist)}</div>
          </div>
        `;
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "mono-chip-btn";
        restore.textContent = "Restore";
        restore.addEventListener("click", () => {
          undislikeTrack(tr.key);
          renderLibraryTabContent();
          ctx.showToast(`Restored "${tr.title}"`);
        });
        row.appendChild(restore);
        list.appendChild(row);
      });
      ui.libTabContent.appendChild(list);
    }
  }

  /* ========================================================================
     Recent Listening History Page
     ======================================================================== */

  function renderRecent() {
    if (!ui.recentTracksList) return;
    const recent = getRecentPlays();
    if (ui.recentSubtitle) {
      ui.recentSubtitle.textContent = recent.length
        ? `${recent.length} recently played track${recent.length === 1 ? "" : "s"}`
        : "Your listening history appears here as you play music";
    }
    if (ui.btnRecentPlayAll) ui.btnRecentPlayAll.disabled = recent.length === 0;
    if (ui.btnRecentClear) ui.btnRecentClear.disabled = recent.length === 0;

    ui.recentTracksList.innerHTML = "";
    if (!recent.length) {
      ui.recentTracksList.innerHTML = `
        <div class="mono-empty-state">
          <div class="mono-empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15.5 14"></polyline></svg>
          </div>
          <h3>Nothing played yet</h3>
          <p>Start playing tracks from Home, Hot &amp; New, or Search and they will show up here.</p>
        </div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    recent.forEach((tr, idx) => {
      frag.appendChild(
        createDenseTrackRow(tr, idx, {
          extraMeta: relativeTime(tr.ts),
          onPlay: () => ctx.playTrackSmart(tr),
        })
      );
    });
    ui.recentTracksList.appendChild(frag);
    ctx.syncPlayingTrackRows?.();
  }

  function createDenseTrackRow(
    track,
    idx,
    { extraMeta = "", showAlbum = false, compact = false, onPlay = null } = {}
  ) {
    const row = document.createElement("div");
    row.className = `mono-track-row${compact ? " is-am-compact" : showAlbum ? " has-album-col" : ""}`;
    row.tabIndex = 0;
    if (ctx.trackNormKey) {
      row.dataset.trackKey = ctx.trackNormKey(track);
      const active = ctx.getActiveTrack?.();
      if (active && ctx.trackNormKey(active) === row.dataset.trackKey) {
        row.classList.add("is-current-track");
        if (document.body.classList.contains("is-playing")) {
          row.classList.add("is-playing-track");
        }
      }
    }

    const num = document.createElement("span");
    num.className = "mono-track-idx";
    num.textContent = String(idx + 1);

    const artWrap = document.createElement("div");
    artWrap.className = "am-row-art-wrap";
    const img = document.createElement("img");
    img.className = "mono-track-art";
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, track.thumbnail, track.thumbnailFallback);
    artWrap.appendChild(img);
    if (compact) {
      const overlay = document.createElement("span");
      overlay.className = "am-row-play-overlay";
      overlay.setAttribute("aria-hidden", "true");
      overlay.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
      artWrap.appendChild(overlay);
    }

    const info = document.createElement("div");
    info.className = "mono-track-info";
    const titleEl = document.createElement("div");
    titleEl.className = "mono-track-title";
    titleEl.textContent = track.title;
    const subWrap = document.createElement("div");
    subWrap.className = "am-track-sub";
    const artistEl = document.createElement("button");
    artistEl.type = "button";
    artistEl.className = "artist-link mono-track-artist";
    artistEl.textContent = compact && showAlbum && track.album ? track.album : track.artist;
    artistEl.addEventListener("click", (e) => {
      e.stopPropagation();
      discover?.openArtistPage?.({ name: primaryArtistName(track.artist), picture: track.thumbnail || "" });
    });
    subWrap.appendChild(artistEl);
    info.appendChild(titleEl);
    info.appendChild(subWrap);

    const extra = document.createElement("span");
    extra.className = "mono-track-extra";
    extra.textContent = showAlbum ? track.album || "" : extraMeta;

    const dur = document.createElement("span");
    dur.className = "mono-track-dur";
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
      ctx.syncActiveLikeButton();
      if (activePage === "library" && activeLibTab === "liked") renderLibraryTabContent();
    });

    const addPlBtn = document.createElement("button");
    addPlBtn.type = "button";
    addPlBtn.className = "mono-row-icon-btn row-hover-action";
    addPlBtn.title = "Add to playlist";
    addPlBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 6h12M4 12h12M4 18h8M19 15v6M16 18h6"/></svg>`;
    addPlBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPlaylistPicker(track);
    });

    const qBtn = document.createElement("button");
    qBtn.type = "button";
    qBtn.className = "mono-row-icon-btn row-hover-action";
    qBtn.title = "Add to queue";
    qBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
    qBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.addTrackToQueue(track);
    });

    if (!compact) row.appendChild(num);
    row.appendChild(artWrap);
    row.appendChild(info);
    if (!compact && (showAlbum || extraMeta)) row.appendChild(extra);
    row.appendChild(dur);
    row.appendChild(likeBtn);
    row.appendChild(addPlBtn);
    row.appendChild(qBtn);

    row.addEventListener("click", () => {
      if (onPlay) onPlay();
      else ctx.playTrackSmart(track);
    });
    bindCardKeyboard(row, () => {
      if (onPlay) onPlay();
      else ctx.playTrackSmart(track);
    });
    return row;
  }

  /* ========================================================================
     Settings Page (Theme Grid, 10-Band EQ Studio, AutoEQ, Sleep Timer)
     ======================================================================== */

  function buildThemeGrid() {
    if (!ui.themeGrid) return;
    const s = getSettings();
    ui.themeGrid.innerHTML = "";
    THEMES.forEach((t) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `theme-card${s.theme === t.id ? " is-active" : ""}`;
      btn.dataset.themeId = t.id;
      btn.innerHTML = `
        <span class="theme-swatch" style="background:${t.swatch};box-shadow:inset 0 0 0 1px ${t.ring}33"></span>
        <span class="theme-name">${t.name}</span>
      `;
      btn.addEventListener("click", () => {
        updateSettings({ theme: t.id });
        ui.themeGrid.querySelectorAll(".theme-card").forEach((c) => {
          c.classList.toggle("is-active", c.dataset.themeId === t.id);
        });
        ctx.showToast(`Theme: ${t.name}`);
      });
      ui.themeGrid.appendChild(btn);
    });
  }

  function buildEqStudio() {
    if (!ui.eqPresetsRow || !ui.eqSlidersGrid) return;
    const s = getSettings();

    ui.eqPresetsRow.innerHTML = "";
    for (const [key, preset] of Object.entries(EQ_PRESETS)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mono-chip-btn${s.eqPreset === key ? " is-active" : ""}`;
      btn.dataset.eqPreset = key;
      btn.textContent = preset.group === "AutoEQ" ? `AutoEQ · ${preset.name}` : preset.name;
      btn.addEventListener("click", () => {
        const next = updateSettings({
          eqEnabled: key !== "flat" ? true : getSettings().eqEnabled,
          eqPreset: key,
          eqBands: preset.bands.slice(),
        });
        ctx.audio.applyDspSettings(next);
        syncSettingsControls();
        ctx.showToast(`EQ: ${preset.name}`);
      });
      ui.eqPresetsRow.appendChild(btn);
    }

    ui.eqSlidersGrid.innerHTML = "";
    EQ_LABELS.forEach((label, i) => {
      const col = document.createElement("div");
      col.className = "eq-band-col";

      const dbLabel = document.createElement("span");
      dbLabel.className = "eq-band-db";
      dbLabel.id = `eq-db-${i}`;
      dbLabel.textContent = formatDb(s.eqBands[i]);

      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "-12";
      slider.max = "12";
      slider.step = "0.5";
      slider.value = String(s.eqBands[i]);
      slider.className = "eq-band-slider";
      slider.setAttribute("aria-label", `${label} Hz gain`);
      slider.addEventListener("input", () => {
        const val = parseFloat(slider.value);
        dbLabel.textContent = formatDb(val);
        const bands = getSettings().eqBands.slice();
        bands[i] = val;
        const next = updateSettings({ eqEnabled: true, eqPreset: "custom", eqBands: bands });
        ctx.audio.applyDspSettings(next);
        syncHeaderBadges();
        if (ui.settingEqEnabled) ui.settingEqEnabled.checked = true;
        ui.eqPresetsRow.querySelectorAll(".mono-chip-btn").forEach((b) => b.classList.remove("is-active"));
      });

      const freqLabel = document.createElement("span");
      freqLabel.className = "eq-band-freq";
      freqLabel.textContent = label;

      col.appendChild(dbLabel);
      col.appendChild(slider);
      col.appendChild(freqLabel);
      ui.eqSlidersGrid.appendChild(col);
    });
  }

  function formatDb(v) {
    const n = Number(v) || 0;
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
  }

  function syncHeaderBadges() {
    const s = getSettings();
    if (ui.btnHeaderEq) {
      ui.btnHeaderEq.hidden = !s.eqEnabled;
    }
    if (ui.btnStageCd) {
      ui.btnStageCd.classList.toggle("is-active", Boolean(s.cdSpin));
    }
    if (ui.btnStageViz) {
      ui.btnStageViz.classList.toggle("is-active", Boolean(s.visualizer));
    }
  }

  function syncSettingsControls() {
    const s = getSettings();
    buildThemeGrid();

    if (ui.settingFontPreset) ui.settingFontPreset.value = s.fontPreset;
    if (ui.settingUiScale) ui.settingUiScale.value = String(s.uiScale);
    if (ui.settingUiScaleVal) ui.settingUiScaleVal.textContent = `${s.uiScale}%`;
    if (ui.settingAmbientBg) ui.settingAmbientBg.checked = Boolean(s.ambientBg);
    if (ui.settingPauseFade) ui.settingPauseFade.checked = Boolean(s.pauseFade);
    if (ui.settingDisableBlur) ui.settingDisableBlur.checked = Boolean(s.disableBlur);
    if (ui.settingSquareCover) ui.settingSquareCover.checked = Boolean(s.squareCover);
    if (ui.settingCdSpin) ui.settingCdSpin.checked = Boolean(s.cdSpin);
    if (ui.settingVisualizer) ui.settingVisualizer.checked = Boolean(s.visualizer);
    if (ui.settingVisualizerStyle) ui.settingVisualizerStyle.value = s.visualizerStyle;

    if (ui.settingsQualitySeg) {
      const q = ctx.getQuality();
      ui.settingsQualitySeg.querySelectorAll(".mono-seg").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.quality === q);
      });
    }
    if (ui.settingSpeed) ui.settingSpeed.value = String(s.playbackSpeed);
    if (ui.settingSpeedVal) ui.settingSpeedVal.textContent = `${s.playbackSpeed.toFixed(2)}×`;
    if (ui.settingPreservePitch) ui.settingPreservePitch.checked = Boolean(s.preservePitch);
    if (ui.settingCrossfade) ui.settingCrossfade.value = String(s.crossfadeSecs ?? 2);
    if (ui.settingCrossfadeVal) {
      const cf = Number(s.crossfadeSecs) || 0;
      ui.settingCrossfadeVal.textContent = cf <= 0 ? "Off" : `${cf.toFixed(1)}s`;
    }
    if (ui.settingEqEnabled) ui.settingEqEnabled.checked = Boolean(s.eqEnabled);
    if (ui.eqStudioBody) ui.eqStudioBody.classList.toggle("is-disabled", !s.eqEnabled);
    buildEqStudio();

    if (ui.settingPreamp) ui.settingPreamp.value = String(s.preampDb);
    if (ui.settingPreampVal) ui.settingPreampVal.textContent = `${formatDb(s.preampDb)} dB`;
    if (ui.settingExpVolume) ui.settingExpVolume.checked = Boolean(s.exponentialVolume);
    if (ui.settingMonoAudio) ui.settingMonoAudio.checked = Boolean(s.monoAudio);

    if (ui.settingShowQuality) ui.settingShowQuality.checked = Boolean(s.showQualityBadges);
    if (ui.settingCompactDensity) ui.settingCompactDensity.checked = Boolean(s.compactDensity);
    if (ui.settingShowJumpback) ui.settingShowJumpback.checked = Boolean(s.showJumpBackIn);
    if (ui.settingShowMixes) ui.settingShowMixes.checked = Boolean(s.showMadeForYou);
    if (ui.settingShowBecause) ui.settingShowBecause.checked = Boolean(s.showBecause);
    if (ui.settingAutoUpdate) ui.settingAutoUpdate.checked = Boolean(s.autoCheckUpdates);

    const stats = getTasteStats();
    if (ui.settingsTasteStats) {
      ui.settingsTasteStats.textContent = `${stats.totalPlays} plays · ${stats.likedCount} liked · ${stats.artistCount} artists learned locally`;
    }
    syncHeaderBadges();
  }

  function setSettingsTab(tab) {
    activeSettingsTab = tab;
    ui.settingsSubtabs.forEach((b) => {
      const on = b.dataset.settingsTab === tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    for (const [k, el] of Object.entries(ui.settingsPanels)) {
      if (el) el.hidden = k !== tab;
    }
  }

  /* ========================================================================
     Sleep Timer
     ======================================================================== */

  function setSleepTimer(spec) {
    clearInterval(sleepInterval);
    sleepInterval = null;

    if (!spec || spec === "0" || spec === "off") {
      sleepMode = "off";
      sleepEndAtMs = 0;
      if (ui.sleepTimerStatus) ui.sleepTimerStatus.textContent = "Off — music plays continuously";
      if (ui.btnHeaderSleep) ui.btnHeaderSleep.hidden = true;
      if (ui.btnSidebarSleep) ui.btnSidebarSleep.hidden = true;
      syncSleepPills("0");
      return;
    }

    if (spec === "track") {
      sleepMode = "track";
      sleepEndAtMs = 0;
      if (ui.sleepTimerStatus) ui.sleepTimerStatus.textContent = "Will pause when the current track ends";
      if (ui.btnHeaderSleep) ui.btnHeaderSleep.hidden = false;
      if (ui.headerSleepText) ui.headerSleepText.textContent = "End of track";
      if (ui.btnSidebarSleep) ui.btnSidebarSleep.hidden = false;
      if (ui.sidebarSleepLabel) ui.sidebarSleepLabel.textContent = "Sleep: End of track";
      syncSleepPills("track");
      ctx.showToast("Sleep timer: pauses after this track");
      return;
    }

    const mins = parseInt(String(spec), 10);
    if (!mins || mins <= 0) return;
    sleepMode = "timer";
    sleepEndAtMs = Date.now() + mins * 60_000;
    syncSleepPills(String(mins));
    ctx.showToast(`Sleep timer set for ${mins} minutes`);

    const tick = () => {
      const remMs = sleepEndAtMs - Date.now();
      if (remMs <= 0) {
        setSleepTimer("0");
        ctx.pausePlayback();
        ctx.showToast("Sleep timer finished — playback paused");
        return;
      }
      const remSec = Math.ceil(remMs / 1000);
      const label = formatTime(remSec);
      if (ui.sleepTimerStatus) ui.sleepTimerStatus.textContent = `Pausing in ${label}`;
      if (ui.btnHeaderSleep) ui.btnHeaderSleep.hidden = false;
      if (ui.headerSleepText) ui.headerSleepText.textContent = label;
      if (ui.btnSidebarSleep) ui.btnSidebarSleep.hidden = false;
      if (ui.sidebarSleepLabel) ui.sidebarSleepLabel.textContent = `Sleep: ${label}`;
    };
    tick();
    sleepInterval = setInterval(tick, 1000);
  }

  function syncSleepPills(activeVal) {
    if (!ui.sleepTimerPills) return;
    ui.sleepTimerPills.querySelectorAll("[data-sleep]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.sleep === activeVal);
    });
  }

  function onTrackEndedCheckSleep() {
    if (sleepMode === "track") {
      setSleepTimer("0");
      ctx.pausePlayback();
      ctx.showToast("Sleep timer — paused at end of track");
      return true;
    }
    return false;
  }

  /* ========================================================================
     Add-to-Playlist Picker Modal
     ======================================================================== */

  async function promptNewPlaylist() {
    const name = await openPromptModal({
      title: "New playlist",
      message: "Give your playlist a name.",
      placeholder: "Late Night Drives",
      confirmText: "Create",
    });
    if (!name || !name.trim()) return null;
    const pl = createCustomPlaylist(name.trim());
    renderSidebarPlaylists();
    if (activePage === "library") renderLibrary();
    ctx.showToast(`Created playlist "${pl.name}"`);
    return pl;
  }

  async function promptImportSpotifyPlaylist() {
    const raw = await openPromptModal({
      title: "Import Spotify playlist",
      message: "Paste any public Spotify playlist link, URI, or ID (no login needed).",
      placeholder: "https://open.spotify.com/playlist/...",
      confirmText: "Import",
    });
    if (!raw || !raw.trim()) return null;
    ctx.showToast("Loading Spotify playlist...");
    try {
      const data = await fetchSpotifyPlaylist(raw.trim());
      const tracks = Array.isArray(data?.tracks) ? data.tracks : [];
      if (!tracks.length) {
        ctx.showToast("No tracks found in that playlist (is it public?)");
        return null;
      }
      const pl = importCustomPlaylistWithTracks(data.name || "Spotify Playlist", tracks, {
        cover: data.cover || "",
        subtitle: data.subtitle || "Imported from Spotify",
        spotifyUrl: data.url || raw.trim(),
        source: "spotify",
      });
      renderSidebarPlaylists();
      if (activePage === "library") renderLibrary();
      openCustomPlaylist(pl);
      ctx.showToast(`Imported "${pl.name}" (${pl.tracks.length} song${pl.tracks.length === 1 ? "" : "s"})`);
      return pl;
    } catch (err) {
      ctx.showToast(err?.message || "Could not import Spotify playlist");
      return null;
    }
  }

  function openPlaylistPicker(track) {
    if (!track || !track.title || !ui.pickerModal) {
      ctx.showToast("Play or select a track first");
      return;
    }
    pickerTargetTrack = track;
    if (ui.pickerTrackLabel) {
      ui.pickerTrackLabel.textContent = `${track.title} — ${track.artist || "Unknown Artist"}`;
    }
    renderPickerList();
    ui.pickerModal.hidden = false;
    if (ui.pickerNewInput) ui.pickerNewInput.value = "";
  }

  function closePlaylistPicker() {
    if (ui.pickerModal) ui.pickerModal.hidden = true;
    pickerTargetTrack = null;
  }

  function renderPickerList() {
    if (!ui.pickerPlaylistList) return;
    const pls = getCustomPlaylists();
    ui.pickerPlaylistList.innerHTML = "";
    if (!pls.length) {
      ui.pickerPlaylistList.innerHTML = `<div class="mono-empty-inline">No playlists yet — create one below.</div>`;
      return;
    }
    pls.forEach((pl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-pl-row";
      btn.innerHTML = `<span>${escapeHtml(pl.name)}</span><span class="section-meta">${pl.tracks.length} tracks</span>`;
      btn.addEventListener("click", () => {
        if (!pickerTargetTrack) return;
        const res = addTrackToCustomPlaylist(pl.id, pickerTargetTrack);
        if (res.ok) {
          recordPlaylistAdd(pickerTargetTrack);
          ctx.showToast(`Added to "${pl.name}"`);
          renderSidebarPlaylists();
          if (activePage === "library") renderLibrary();
          closePlaylistPicker();
        } else {
          ctx.showToast(res.reason || "Could not add track");
        }
      });
      ui.pickerPlaylistList.appendChild(btn);
    });
  }

  /* ========================================================================
     Power-User Command Palette (⌘K)
     ======================================================================== */

  let cmdIndex = 0;
  let cmdItems = [];

  function buildCommandCatalog(query) {
    const q = query.trim().toLowerCase();
    const s = getSettings();
    const base = [
      { group: "Navigate", label: "Go to Home", hint: "Browse", run: () => navigateTo("home", { homeTab: "for-you" }) },
      { group: "Navigate", label: "Go to Search", hint: "Songs, Albums, Artists", run: () => discover?.openSearchPage?.("") },
      { group: "Navigate", label: "Go to Hot & New", hint: "Trending Albums", run: () => navigateTo("home", { homeTab: "hot-new" }) },
      { group: "Navigate", label: "Go to Curated & Spotify Playlists", hint: "Playlists", run: () => navigateTo("home", { homeTab: "picks" }) },
      { group: "Navigate", label: "Open Fullscreen Cover Flow", hint: "F", run: () => navigateTo("player") },
      { group: "Navigate", label: "Go to Library: Playlists & Liked", hint: "Library", run: () => navigateTo("library") },
      { group: "Navigate", label: "Go to Library: Saved Albums", hint: "Albums", run: () => { navigateTo("library"); setLibTab("albums"); } },
      { group: "Navigate", label: "Go to Library: Artists", hint: "Artists", run: () => { navigateTo("library"); setLibTab("artists"); } },
      { group: "Navigate", label: "Go to Recent History", hint: "Recently Played", run: () => navigateTo("recent") },
      { group: "Navigate", label: "Open Settings", hint: "Appearance & Audio", run: () => navigateTo("settings") },
      { group: "Navigate", label: "Open EQ Studio (Audio Settings)", hint: "10-Band EQ", run: () => { navigateTo("settings"); setSettingsTab("audio"); } },

      { group: "Playback", label: "Play / Pause", hint: "Space", run: () => document.getElementById("btn-play")?.click() },
      { group: "Playback", label: "Next Track", hint: "→", run: () => document.getElementById("btn-next")?.click() },
      { group: "Playback", label: "Previous Track", hint: "←", run: () => document.getElementById("btn-prev")?.click() },
      { group: "Playback", label: "Toggle Synced Lyrics", hint: "L", run: () => document.getElementById("btn-lyrics")?.click() },
      { group: "Playback", label: "Toggle Up Next Queue", hint: "Q", run: () => document.getElementById("btn-queue")?.click() },
      { group: "Playback", label: "Connect to a Wi-Fi Device", hint: "Glass Connect", run: () => document.getElementById("btn-devices")?.click() },
      { group: "Playback", label: "Create New Playlist", hint: "Library", run: () => promptNewPlaylist() },
      { group: "Playback", label: "Import Public Spotify Playlist Link", hint: "Spotify", run: () => promptImportSpotifyPlaylist() },

      { group: "Sleep Timer", label: "Sleep Timer: 15 minutes", hint: "Timer", run: () => setSleepTimer("15") },
      { group: "Sleep Timer", label: "Sleep Timer: 30 minutes", hint: "Timer", run: () => setSleepTimer("30") },
      { group: "Sleep Timer", label: "Sleep Timer: End of current track", hint: "Timer", run: () => setSleepTimer("track") },
      { group: "Sleep Timer", label: "Sleep Timer: Turn Off", hint: "Cancel", run: () => setSleepTimer("0") },

      {
        group: "Fullscreen",
        label: s.cdSpin ? "Disable CD Spin Album Cover" : "Enable CD Spin Album Cover",
        hint: "Cover Flow",
        run: () => {
          updateSettings({ cdSpin: !getSettings().cdSpin });
          syncHeaderBadges();
          ctx.showToast(getSettings().cdSpin ? "CD Spin On" : "CD Spin Off");
        },
      },
      {
        group: "Fullscreen",
        label: s.visualizer ? "Disable Audio Visualizer" : "Enable Audio Visualizer",
        hint: "Canvas",
        run: () => {
          const next = updateSettings({ visualizer: !getSettings().visualizer });
          if (next.visualizer) {
            if (ctx.audio.enableMobileAnalyser) ctx.audio.enableMobileAnalyser();
            else ctx.audio.ensureAnalyser(true);
          }
          ctx.visualizer.configure({ enabled: next.visualizer, style: next.visualizerStyle });
          syncHeaderBadges();
          ctx.showToast(next.visualizer ? "Audio Visualizer On" : "Audio Visualizer Off");
        },
      },
    ];

    THEMES.forEach((t) => {
      base.push({
        group: "Theme",
        label: `Switch Theme: ${t.name}`,
        hint: t.desc,
        run: () => {
          updateSettings({ theme: t.id });
          if (activePage === "settings") syncSettingsControls();
          ctx.showToast(`Theme: ${t.name}`);
        },
      });
    });

    for (const [key, p] of Object.entries(EQ_PRESETS)) {
      base.push({
        group: "Equalizer",
        label: `EQ Preset: ${p.name}`,
        hint: p.group,
        run: () => {
          const next = updateSettings({
            eqEnabled: key !== "flat",
            eqPreset: key,
            eqBands: p.bands.slice(),
          });
          ctx.audio.applyDspSettings(next);
          syncHeaderBadges();
          if (activePage === "settings") syncSettingsControls();
          ctx.showToast(`EQ: ${p.name}`);
        },
      });
    }

    const filtered = q
      ? base.filter((c) => `${c.group} ${c.label} ${c.hint}`.toLowerCase().includes(q))
      : base.slice(0, 14);

    if (q.length >= 2) {
      filtered.unshift({
        group: "Search",
        label: `Search songs, albums & artists for "${query.trim()}"`,
        hint: "Enter",
        run: () => discover?.openSearchPage?.(query.trim()),
      });
    }
    return filtered;
  }

  function renderCmdList() {
    if (!ui.cmdList || !ui.cmdInput) return;
    cmdItems = buildCommandCatalog(ui.cmdInput.value);
    if (cmdIndex >= cmdItems.length) cmdIndex = 0;

    ui.cmdList.innerHTML = "";
    if (!cmdItems.length) {
      ui.cmdList.innerHTML = `<div class="mono-empty-inline">No matching commands</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    cmdItems.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cmd-item${idx === cmdIndex ? " is-selected" : ""}`;
      btn.innerHTML = `
        <span class="cmd-item-group">${escapeHtml(item.group)}</span>
        <span class="cmd-item-label">${escapeHtml(item.label)}</span>
        <span class="cmd-item-hint">${escapeHtml(item.hint)}</span>
      `;
      btn.addEventListener("mouseenter", () => {
        cmdIndex = idx;
        ui.cmdList.querySelectorAll(".cmd-item").forEach((el, i) => el.classList.toggle("is-selected", i === idx));
      });
      btn.addEventListener("click", () => {
        closeCommandPalette();
        item.run();
      });
      frag.appendChild(btn);
    });
    ui.cmdList.appendChild(frag);
  }

  function openCommandPalette() {
    if (!ui.cmdPalette || !ui.cmdInput) return;
    ui.cmdPalette.hidden = false;
    ui.cmdInput.value = "";
    cmdIndex = 0;
    renderCmdList();
    requestAnimationFrame(() => ui.cmdInput.focus());
  }

  function closeCommandPalette() {
    if (ui.cmdInput && document.activeElement === ui.cmdInput) {
      ui.cmdInput.blur();
    }
    if (ui.cmdPalette) ui.cmdPalette.hidden = true;
  }

  /* ========================================================================
     Event Wiring
     ======================================================================== */

  ui.btnCollapse?.addEventListener("click", () => {
    const next = updateSettings({ sidebarCollapsed: !getSettings().sidebarCollapsed });
    ui.btnCollapse.setAttribute("aria-label", next.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar");
  });

  ui.sidebarItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      const dp = btn.dataset.page;
      const libShortcut = btn.dataset.libShortcut || "";
      if (dp === "home") {
        navigateTo("home", { homeTab: "for-you" });
        return;
      }
      if (dp === "new") {
        navigateTo("home", { homeTab: "hot-new" });
        return;
      }
      if (dp === "library" && libShortcut) {
        if (libShortcut === "playlists") {
          activeLibTab = "playlists";
          navigateTo("library");
          updateSidebarActive("library");
        } else {
          setLibTab(libShortcut);
          navigateTo("library");
        }
        return;
      }
      navigateTo(dp);
    });
  });

  ui.btnSidebarNewPlaylist?.addEventListener("click", promptNewPlaylist);
  ui.btnCmdPalette?.addEventListener("click", openCommandPalette);
  ui.btnSidebarSleep?.addEventListener("click", () => {
    navigateTo("settings");
    setSettingsTab("audio");
  });
  ui.btnSidebarSpotify?.addEventListener("click", () => {
    ctx.openSpotifyModal?.();
  });

  // Mobile native top bar & bottom navigation bar
  ui.btnMobileSpotify?.addEventListener("click", () => {
    ctx.openSpotifyModal?.();
  });
  ui.btnMobileSettings?.addEventListener("click", () => {
    navigateTo("settings");
  });
  ui.mobileTabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      window.__glassHaptic?.("tick");
      const tab = btn.dataset.mobileTab;
      if (tab === "home") {
        navigateTo("home", { homeTab: "for-you" });
      } else if (tab === "new") {
        navigateTo("home", { homeTab: "hot-new" });
      } else if (tab === "library") {
        navigateTo("library");
      } else if (tab === "search") {
        navigateTo("search");
      }
    });
  });

  ui.btnNavBack?.addEventListener("click", goBackHistory);
  ui.btnNavForward?.addEventListener("click", goForwardHistory);
  ui.btnHeaderEq?.addEventListener("click", () => {
    navigateTo("settings");
    setSettingsTab("audio");
  });
  ui.btnHeaderSleep?.addEventListener("click", () => {
    navigateTo("settings");
    setSettingsTab("audio");
  });

  ui.homeSubtabs.forEach((btn) => {
    btn.addEventListener("click", () => setHomeTab(btn.dataset.homeTab));
  });
  ui.btnHeroCoverflow?.addEventListener("click", () => navigateTo("player"));
  ui.btnJumpbackAll?.addEventListener("click", () => navigateTo("recent"));
  ui.btnHotnewRefresh?.addEventListener("click", () => loadExploreFeed(true));

  ui.btnLibNewPlaylist?.addEventListener("click", promptNewPlaylist);
  ui.btnLibImportFile?.addEventListener("click", () => ui.fileImportInput?.click());
  ui.btnLibImportSpotify?.addEventListener("click", promptImportSpotifyPlaylist);
  ui.btnSpotifyModalImportLink?.addEventListener("click", () => {
    const modal = document.getElementById("spotify-modal");
    if (modal) modal.hidden = true;
    promptImportSpotifyPlaylist();
  });
  function setLibTab(tab) {
    activeLibTab = tab;
    ui.libSubtabs.forEach((b) => {
      const on = b.dataset.libTab === activeLibTab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    updateSidebarActive(activePage);
    renderLibraryTabContent();
  }

  ui.libSubtabs.forEach((btn) => {
    btn.addEventListener("click", () => setLibTab(btn.dataset.libTab));
  });
  ui.libFilterInput?.addEventListener("input", renderLibraryTabContent);

  ui.btnRecentPlayAll?.addEventListener("click", () => {
    const recent = getRecentPlays();
    if (recent.length) ctx.playPlaylist(recent, 0, false);
  });
  ui.btnRecentClear?.addEventListener("click", async () => {
    const ok = await openConfirmModal({
      title: "Clear listening history?",
      message: "Your recent plays list will be permanently cleared.",
      confirmText: "Clear",
      danger: true,
    });
    if (!ok) return;
    clearRecentPlays();
    renderRecent();
    renderJumpBackIn();
    ctx.showToast("Listening history cleared");
  });

  // Settings tab navigation & live search
  ui.settingsSubtabs.forEach((btn) => {
    btn.addEventListener("click", () => setSettingsTab(btn.dataset.settingsTab));
  });
  ui.settingsSearchInput?.addEventListener("input", () => {
    const q = ui.settingsSearchInput.value.trim().toLowerCase();
    const groups = document.querySelectorAll("#page-settings .settings-group");
    if (!q) {
      groups.forEach((g) => { g.hidden = false; });
      setSettingsTab(activeSettingsTab);
      return;
    }
    // Show all panels when searching settings so every matching group surfaces immediately
    for (const el of Object.values(ui.settingsPanels)) {
      if (el) el.hidden = false;
    }
    groups.forEach((g) => {
      const hay = `${g.dataset.search || ""} ${g.textContent || ""}`.toLowerCase();
      g.hidden = !hay.includes(q);
    });
  });

  // Appearance controls
  ui.settingFontPreset?.addEventListener("change", () => {
    updateSettings({ fontPreset: ui.settingFontPreset.value });
  });
  ui.settingUiScale?.addEventListener("input", () => {
    const val = parseInt(ui.settingUiScale.value, 10) || 100;
    if (ui.settingUiScaleVal) ui.settingUiScaleVal.textContent = `${val}%`;
    updateSettings({ uiScale: val });
  });
  ui.settingAmbientBg?.addEventListener("change", () => {
    updateSettings({ ambientBg: ui.settingAmbientBg.checked });
    ctx.syncAmbientBackdrop?.();
  });
  ui.settingPauseFade?.addEventListener("change", () => {
    updateSettings({ pauseFade: ui.settingPauseFade.checked });
    ctx.syncPlaybackVisual?.();
  });
  ui.settingDisableBlur?.addEventListener("change", () => {
    updateSettings({ disableBlur: ui.settingDisableBlur.checked });
  });
  ui.settingSquareCover?.addEventListener("change", () => {
    updateSettings({ squareCover: ui.settingSquareCover.checked });
  });
  ui.settingAutoUpdate?.addEventListener("change", () => {
    updateSettings({ autoCheckUpdates: ui.settingAutoUpdate.checked });
  });

  // Desktop Auto-Updater (macOS & Windows via GitHub Releases)
  const DISMISSED_UPDATE_KEY = "glass_dismissed_update_ver";
  let pendingUpdate = null;

  function showUpdateBanner(info) {
    if (!ui.updateBanner || !info?.latestVersion) return;
    if (ui.updateBannerText) {
      ui.updateBannerText.textContent = `Glass Flow v${info.latestVersion} available`;
    }
    ui.updateBanner.hidden = false;
  }

  function hideUpdateBanner() {
    if (ui.updateBanner) ui.updateBanner.hidden = true;
  }

  async function installPendingUpdate() {
    if (!pendingUpdate?.downloadUrl) return;
    const ok = await openConfirmModal({
      title: `Install Glass Flow v${pendingUpdate.latestVersion}?`,
      message: "Glass Flow will download the latest release, install it, and restart automatically.",
      confirmText: "Install & Restart",
    });
    if (!ok) return;
    if (ui.btnUpdateInstall) {
      ui.btnUpdateInstall.disabled = true;
      ui.btnUpdateInstall.textContent = "Downloading...";
    }
    if (ui.btnUpdateBannerInstall) {
      ui.btnUpdateBannerInstall.disabled = true;
      ui.btnUpdateBannerInstall.textContent = "Downloading...";
    }
    if (ui.updateStatusText) {
      ui.updateStatusText.textContent = `Downloading v${pendingUpdate.latestVersion}...`;
    }
    try {
      const res = await fetch("/api/update/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          downloadUrl: pendingUpdate.downloadUrl,
          assetName: pendingUpdate.assetName || "",
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || "Update install failed");
      }
      const msg = data.message || "Installing update & restarting...";
      if (ui.updateStatusText) ui.updateStatusText.textContent = msg;
      hideUpdateBanner();
      ctx.showToast(msg);
      if (msg.toLowerCase().includes("unknown apps")) {
        if (ui.btnUpdateInstall) {
          ui.btnUpdateInstall.disabled = false;
          ui.btnUpdateInstall.textContent = "Install Update";
        }
        if (ui.btnUpdateBannerInstall) {
          ui.btnUpdateBannerInstall.disabled = false;
          ui.btnUpdateBannerInstall.textContent = "Update";
        }
      }
    } catch (err) {
      if (ui.updateStatusText) ui.updateStatusText.textContent = err.message || "Update failed";
      ctx.showToast(err.message || "Update failed");
      if (ui.btnUpdateInstall) {
        ui.btnUpdateInstall.disabled = false;
        ui.btnUpdateInstall.textContent = "Install & Restart";
      }
      if (ui.btnUpdateBannerInstall) {
        ui.btnUpdateBannerInstall.disabled = false;
        ui.btnUpdateBannerInstall.textContent = "Update";
      }
    }
  }

  async function checkUpdates({ silent = false } = {}) {
    if (!silent && ui.btnUpdateCheck) {
      ui.btnUpdateCheck.disabled = true;
      ui.btnUpdateCheck.textContent = "Checking...";
    }
    try {
      const res = await fetch("/api/update/check");
      const info = await res.json();
      if (ui.updateCurrentVersion && info.currentVersion) {
        ui.updateCurrentVersion.textContent = `v${info.currentVersion}`;
      }
      if (ui.updateStatusText) {
        ui.updateStatusText.textContent = info.message || "Checked for updates.";
      }
      if (info.updateAvailable && info.downloadUrl) {
        pendingUpdate = info;
        if (ui.btnUpdateInstall) ui.btnUpdateInstall.hidden = false;
        const dismissedVer = (() => {
          try { return localStorage.getItem(DISMISSED_UPDATE_KEY) || ""; } catch { return ""; }
        })();
        if (!silent || dismissedVer !== info.latestVersion) {
          showUpdateBanner(info);
        }
      } else {
        pendingUpdate = null;
        if (ui.btnUpdateInstall) ui.btnUpdateInstall.hidden = true;
        hideUpdateBanner();
        if (!silent) ctx.showToast(info.message || "You're up to date");
      }
    } catch {
      if (ui.updateStatusText) {
        ui.updateStatusText.textContent = "Could not check for updates right now.";
      }
      if (!silent) ctx.showToast("Could not reach GitHub Releases");
    } finally {
      if (ui.btnUpdateCheck) {
        ui.btnUpdateCheck.disabled = false;
        ui.btnUpdateCheck.textContent = "Check for updates";
      }
    }
  }

  ui.btnUpdateCheck?.addEventListener("click", () => checkUpdates({ silent: false }));
  ui.btnUpdateInstall?.addEventListener("click", () => installPendingUpdate());
  ui.btnUpdateBannerInstall?.addEventListener("click", () => installPendingUpdate());
  ui.btnUpdateBannerDismiss?.addEventListener("click", () => {
    hideUpdateBanner();
    if (pendingUpdate?.latestVersion) {
      try { localStorage.setItem(DISMISSED_UPDATE_KEY, pendingUpdate.latestVersion); } catch { /* ignore */ }
    }
  });

  if (getSettings().autoCheckUpdates) {
    setTimeout(() => checkUpdates({ silent: true }), 4000);
  }
  ui.settingCdSpin?.addEventListener("change", () => {
    updateSettings({ cdSpin: ui.settingCdSpin.checked });
    syncHeaderBadges();
  });
  ui.settingVisualizer?.addEventListener("change", () => {
    const next = updateSettings({ visualizer: ui.settingVisualizer.checked });
    if (next.visualizer) {
      if (ctx.audio.enableMobileAnalyser) ctx.audio.enableMobileAnalyser();
      else ctx.audio.ensureAnalyser(true);
    }
    ctx.visualizer.configure({ enabled: next.visualizer, style: next.visualizerStyle });
    syncHeaderBadges();
  });
  ui.settingVisualizerStyle?.addEventListener("change", () => {
    const next = updateSettings({ visualizerStyle: ui.settingVisualizerStyle.value });
    ctx.visualizer.configure({ enabled: next.visualizer, style: next.visualizerStyle });
  });

  // Audio controls
  ui.settingsQualitySeg?.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".mono-seg");
    if (!btn || !btn.dataset.quality) return;
    ctx.setQuality(btn.dataset.quality);
    syncSettingsControls();
  });
  ui.settingSpeed?.addEventListener("input", () => {
    const speed = parseFloat(ui.settingSpeed.value) || 1.0;
    if (ui.settingSpeedVal) ui.settingSpeedVal.textContent = `${speed.toFixed(2)}×`;
    const next = updateSettings({ playbackSpeed: speed });
    ctx.audio.applyDspSettings(next);
  });
  ui.btnSpeedReset?.addEventListener("click", () => {
    const next = updateSettings({ playbackSpeed: 1.0 });
    ctx.audio.applyDspSettings(next);
    syncSettingsControls();
  });
  ui.settingPreservePitch?.addEventListener("change", () => {
    const next = updateSettings({ preservePitch: ui.settingPreservePitch.checked });
    ctx.audio.applyDspSettings(next);
  });
  ui.settingCrossfade?.addEventListener("input", () => {
    const val = parseFloat(ui.settingCrossfade.value);
    if (ui.settingCrossfadeVal) {
      ui.settingCrossfadeVal.textContent = val <= 0 ? "Off" : `${val.toFixed(1)}s`;
    }
    updateSettings({ crossfadeSecs: val });
  });
  ui.settingEqEnabled?.addEventListener("change", () => {
    const next = updateSettings({ eqEnabled: ui.settingEqEnabled.checked });
    ctx.audio.applyDspSettings(next);
    if (ui.eqStudioBody) ui.eqStudioBody.classList.toggle("is-disabled", !next.eqEnabled);
    syncHeaderBadges();
  });
  ui.settingPreamp?.addEventListener("input", () => {
    const db = parseFloat(ui.settingPreamp.value) || 0;
    if (ui.settingPreampVal) ui.settingPreampVal.textContent = `${formatDb(db)} dB`;
    const next = updateSettings({ preampDb: db });
    ctx.audio.applyDspSettings(next);
  });
  ui.settingExpVolume?.addEventListener("change", () => {
    const next = updateSettings({ exponentialVolume: ui.settingExpVolume.checked });
    ctx.audio.applyDspSettings(next);
  });
  ui.settingMonoAudio?.addEventListener("change", () => {
    const next = updateSettings({ monoAudio: ui.settingMonoAudio.checked });
    ctx.audio.applyDspSettings(next);
  });
  ui.sleepTimerPills?.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-sleep]");
    if (!btn) return;
    setSleepTimer(btn.dataset.sleep);
  });

  // Interface controls
  ui.settingShowQuality?.addEventListener("change", () => {
    updateSettings({ showQualityBadges: ui.settingShowQuality.checked });
  });
  ui.settingCompactDensity?.addEventListener("change", () => {
    updateSettings({ compactDensity: ui.settingCompactDensity.checked });
  });
  ui.settingShowJumpback?.addEventListener("change", () => {
    updateSettings({ showJumpBackIn: ui.settingShowJumpback.checked });
    renderJumpBackIn();
  });
  ui.settingShowMixes?.addEventListener("change", () => {
    updateSettings({ showMadeForYou: ui.settingShowMixes.checked });
    applyHomeSectionVisibility();
  });
  ui.settingShowBecause?.addEventListener("change", () => {
    updateSettings({ showBecause: ui.settingShowBecause.checked });
    applyHomeSectionVisibility();
  });

  // Data controls
  ui.btnSettingsSpotify?.addEventListener("click", () => {
    ctx.openSpotifyModal?.();
  });
  ui.btnExportLibrary?.addEventListener("click", () => {
    const json = buildLibraryExportJson(getLikedTracks(), ctx.getSavedSpotifyIds());
    downloadTextFile("glass-flow-library.json", json, "application/json;charset=utf-8");
    ctx.showToast("Exported glass-flow-library.json");
  });
  ui.btnImportLibrary?.addEventListener("click", () => ui.fileImportInput?.click());
  ui.fileImportInput?.addEventListener("change", async () => {
    const file = ui.fileImportInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = importLibraryOrPlaylistText(text, file.name);
      renderSidebarPlaylists();
      if (activePage === "library") renderLibrary();
      ctx.showToast(
        res.tracksAdded
          ? `Imported ${res.tracksAdded} tracks into a new playlist`
          : `Imported ${res.playlistsAdded} playlist${res.playlistsAdded === 1 ? "" : "s"}`
      );
    } catch (err) {
      ctx.showToast(err.message || "Could not import file");
    } finally {
      ui.fileImportInput.value = "";
    }
  });
  ui.btnResetTaste?.addEventListener("click", async () => {
    const ok = await openConfirmModal({
      title: "Reset taste profile?",
      message: "This clears your local taste profile and listening history.",
      confirmText: "Reset",
      danger: true,
    });
    if (!ok) return;
    resetTasteProfile();
    renderJumpBackIn();
    if (activePage === "library") renderLibrary();
    if (activePage === "recent") renderRecent();
    syncSettingsControls();
    ctx.refreshHomeFeedSilent();
    ctx.showToast("Taste profile reset");
  });

  // Fullscreen stage controls + Dock buttons
  ui.btnStageExit?.addEventListener("click", () => {
    if (!goBackHistory()) navigateTo("home");
  });
  ui.btnStageCd?.addEventListener("click", () => {
    const next = updateSettings({ cdSpin: !getSettings().cdSpin });
    syncHeaderBadges();
    ctx.showToast(next.cdSpin ? "CD Spin On" : "CD Spin Off");
  });
  ui.btnStageViz?.addEventListener("click", () => {
    const next = updateSettings({ visualizer: !getSettings().visualizer });
    if (next.visualizer) {
      if (ctx.audio.enableMobileAnalyser) ctx.audio.enableMobileAnalyser();
      else ctx.audio.ensureAnalyser(true);
    }
    ctx.visualizer.configure({ enabled: next.visualizer, style: next.visualizerStyle });
    syncHeaderBadges();
    ctx.showToast(next.visualizer ? "Audio Visualizer On" : "Audio Visualizer Off");
  });
  ui.btnExpandPlayer?.addEventListener("click", () => {
    if (ctx.getView() === "player") {
      if (!goBackHistory()) navigateTo("home");
    } else {
      navigateTo("player");
    }
  });
  ui.btnDockAddPlaylist?.addEventListener("click", (e) => {
    e.stopPropagation();
    openPlaylistPicker(ctx.getActiveTrack());
  });
  ui.menuAddPlaylist?.addEventListener("click", () => {
    ctx.closeMoreMenu();
    openPlaylistPicker(ctx.getActiveTrack());
  });

  // Picker modal events
  ui.btnPickerClose?.addEventListener("click", closePlaylistPicker);
  ui.pickerModal?.addEventListener("pointerdown", (e) => {
    if (e.target === ui.pickerModal) closePlaylistPicker();
  });
  ui.pickerNewForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = ui.pickerNewInput?.value.trim();
    if (!name || !pickerTargetTrack) return;
    const pl = createCustomPlaylist(name);
    addTrackToCustomPlaylist(pl.id, pickerTargetTrack);
    recordPlaylistAdd(pickerTargetTrack);
    renderSidebarPlaylists();
    if (activePage === "library") renderLibrary();
    ctx.showToast(`Created "${pl.name}" & added track`);
    closePlaylistPicker();
  });

  // Command Palette events
  ui.cmdPalette?.addEventListener("pointerdown", (e) => {
    if (e.target === ui.cmdPalette) closeCommandPalette();
  });
  ui.cmdInput?.addEventListener("input", () => {
    cmdIndex = 0;
    renderCmdList();
  });
  ui.cmdInput?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (cmdItems.length) {
        cmdIndex = (cmdIndex + 1) % cmdItems.length;
        renderCmdList();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (cmdItems.length) {
        cmdIndex = (cmdIndex - 1 + cmdItems.length) % cmdItems.length;
        renderCmdList();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = cmdItems[cmdIndex];
      if (picked) {
        closeCommandPalette();
        picked.run();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeCommandPalette();
    }
  });

  // Native macOS Titlebar / Status Bar Double-Click Fullscreen + Window Drag
  function isTitlebarDragSurface(e) {
    if (
      document.body.classList.contains("is-mobile") ||
      document.body.classList.contains("is-tv")
    ) {
      return false;
    }
    const t = e.target;
    if (!(t instanceof Element)) return false;
    if (
      t.closest(
        "button, input, select, textarea, a, label, [role='button'], [role='slider'], #search-wrapper, .popover-menu, .devices-popover, .volume-popover"
      )
    ) {
      return false;
    }
    if (
      t.closest(".macos-drag-region, #app-header, .sidebar-top, .stage-top-controls")
    ) {
      return true;
    }
    if (e.clientY <= 40) {
      return true;
    }
    return false;
  }

  async function sendWindowAction(action) {
    try {
      const res = await fetch("/api/window/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) return { ok: false, supported: false };
      return await res.json();
    } catch {
      return { ok: false, supported: false };
    }
  }

  async function syncNativeFullscreenState() {
    if (document.fullscreenElement) {
      document.body.classList.add("is-fullscreen");
      return;
    }
    const res = await sendWindowAction("is_fullscreen");
    if (res.ok && res.supported) {
      document.body.classList.toggle("is-fullscreen", Boolean(res.fullscreen));
    } else if (!document.fullscreenElement) {
      document.body.classList.remove("is-fullscreen");
    }
  }

  let fsResizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(fsResizeTimer);
    fsResizeTimer = setTimeout(syncNativeFullscreenState, 120);
  });
  document.addEventListener("fullscreenchange", syncNativeFullscreenState);
  syncNativeFullscreenState();

  document.addEventListener("dblclick", async (e) => {
    if (!isTitlebarDragSurface(e)) return;
    e.preventDefault();
    const res = await sendWindowAction("toggle_fullscreen");
    if (res.ok && res.supported) {
      document.body.classList.toggle("is-fullscreen", Boolean(res.fullscreen));
    } else if (!res.ok && res.supported === false) {
      // Browser fallback when opened outside Tauri native window
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    }
  });

  let titlebarDragStart = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.detail !== 1 || !isTitlebarDragSurface(e)) {
      titlebarDragStart = null;
      return;
    }
    titlebarDragStart = { x: e.clientX, y: e.clientY };
  });
  document.addEventListener("pointermove", (e) => {
    if (!titlebarDragStart) return;
    if ((e.buttons & 1) === 0) {
      titlebarDragStart = null;
      return;
    }
    const dx = e.clientX - titlebarDragStart.x;
    const dy = e.clientY - titlebarDragStart.y;
    if (Math.hypot(dx, dy) >= 5) {
      titlebarDragStart = null;
      sendWindowAction("start_drag");
    }
  });
  document.addEventListener("pointerup", () => {
    titlebarDragStart = null;
  });
  document.addEventListener("pointercancel", () => {
    titlebarDragStart = null;
  });

  // Initialize Discover module (Spotlight, Search Page, Artist Profile, Album Peek)
  discover = initDiscoverModule({
    navigateTo,
    setHomeTab,
    goBackHistory,
    pushDetailHistory,
    closePlaylistDetail: ({ immediate = false } = {}) => {
      const pd = document.getElementById("playlist-detail");
      if (pd && !pd.hidden) {
        closeDetailOverlay(pd, { immediate });
      }
      if (!discover?.isArtistDetailOpen?.()) {
        clearDetailHeaderTint();
      }
    },
    closeCompetingRightDrawers: () => ctx.closeLyricsAndQueue?.(),
    openLocalPlaylistDetail: (pl, opts) => ctx.openPlaylistDetailObject(pl, opts),
    openPlaylistDetailObject: (pl, opts) => ctx.openPlaylistDetailObject(pl, opts),
    playTrackSmart: (tr) => ctx.playTrackSmart(tr),
    playPlaylist: (tracks, startIdx, shuffleStart) => ctx.playPlaylist(tracks, startIdx, shuffleStart),
    createDenseTrackRow,
    recordSearchPlay: (tr) => ctx.recordSearchPlay?.(tr),
    trackNormKey: (tr) => ctx.trackNormKey(tr),
    syncPlayingTrackRows: () => ctx.syncPlayingTrackRows(),
    onLibraryUpdated: () => {
      renderSidebarPlaylists();
      if (activePage === "library") renderLibrary();
    },
    showToast: (msg) => ctx.showToast(msg),
  });

  // Initial sync
  renderSidebarPlaylists();
  renderJumpBackIn();
  syncSettingsControls();
  updateHistoryButtons();
  // Eagerly fetch Explore data so Home Spotlight, New Releases Albums & Featured Artists load immediately
  if (!document.body.classList.contains("is-tv")) {
    loadExploreFeed(false);
  }

  return {
    navigateTo,
    setHomeTab,
    goBackHistory,
    goForwardHistory,
    pushDetailHistory,
    openSearchPage: (q = "") => discover?.openSearchPage?.(q),
    renderUnifiedDropdownResults: (q, payload, containerEl, cbs) =>
      discover?.renderUnifiedDropdownResults?.(q, payload, containerEl, cbs),
    renderMoreByArtist: (args) => discover?.renderMoreByArtist?.(args),
    openArtistPage: (artist, opts) => discover?.openArtistPage?.(artist, opts),
    openAlbumDetail: (alb, opts) => discover?.openAlbumDetail?.(alb, opts),
    openAlbumPeek: (alb) => discover?.openAlbumPeek?.(alb),
    closeAlbumPeek: () => discover?.closeAlbumPeek?.(),
    isAlbumPeekOpen: () => Boolean(discover?.isAlbumPeekOpen?.()),
    closeArtistDetail: () => discover?.closeArtistDetail?.(),
    isArtistDetailOpen: () => Boolean(discover?.isArtistDetailOpen?.()),
    openCommandPalette,
    closeCommandPalette,
    isCommandPaletteOpen: () => Boolean(ui.cmdPalette && !ui.cmdPalette.hidden),
    openPlaylistPicker,
    closePlaylistPicker,
    isPlaylistPickerOpen: () => Boolean(ui.pickerModal && !ui.pickerModal.hidden),
    onHomeDataLoaded: (data) => {
      spotifyPersonal = data?.personal || null;
      renderSidebarPlaylists();
      if (activePage === "library") renderLibrary();
      discover?.updateSpotlight?.({
        pickAlbums: data?.pickAlbums || [],
        dailyMixes: data?.dailyMixes || [],
      });
    },
    onLibraryUpdated: () => {
      renderSidebarPlaylists();
      if (activePage === "library") renderLibrary();
    },
    onTrackStarted: () => {
      renderJumpBackIn();
      if (activePage === "recent") renderRecent();
    },
    onLikeChanged: () => {
      if (activePage === "library" && activeLibTab === "liked") renderLibraryTabContent();
    },
    onSpotifyProfileChanged: (profile) => {
      if (!profile) {
        spotifyPersonal = null;
        renderSidebarPlaylists();
        if (activePage === "library") renderLibrary();
      }
      if (ui.sidebarSpotifyLabel) {
        ui.sidebarSpotifyLabel.textContent = profile?.name || "Connect Spotify";
      }
      if (ui.settingsSpotifyStatus) {
        ui.settingsSpotifyStatus.textContent = profile?.name
          ? `Connected as ${profile.name}`
          : "Connect Spotify PKCE to sync your personal playlists and Top Tracks";
      }
    },
    onViewChanged: (view) => {
      updateSidebarActive(view === "player" ? "player" : activePage === "player" ? "home" : activePage);
    },
    onQualityChanged: () => {
      if (activePage === "settings") syncSettingsControls();
    },
    onTrackEndedCheckSleep,
    applyHomeSectionVisibility,
  };
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
