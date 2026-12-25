/**
 * Glass Flow — Monochrome-Inspired Settings, Themes, 10-Band EQ / AutoEQ Presets,
 * and Local Custom Playlists (with JSON & M3U8 Import/Export).
 */

import { reapplyArtworkAccentForTheme } from "./artworkAccent.js";

const SETTINGS_KEY = "glass_settings_v1";
const CUSTOM_PLAYLISTS_KEY = "glass_playlists_v1";
const SAVED_ALBUMS_KEY = "glass_saved_albums_v1";
const FOLLOWED_ARTISTS_KEY = "glass_followed_artists_v1";
const RECENT_SEARCHES_KEY = "glass_recent_searches_v1";

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LABELS = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"];

export const THEMES = [
  { id: "black", name: "Black", swatch: "#000000", ring: "#ffffff", desc: "Pure OLED black" },
  { id: "dark", name: "Dark", swatch: "#0a0a0a", ring: "#e5e5e5", desc: "Monochrome charcoal" },
  { id: "ocean", name: "Ocean", swatch: "#070e1a", ring: "#7dd3fc", desc: "Deep midnight slate" },
  { id: "purple", name: "Purple", swatch: "#0f0817", ring: "#d8b4fe", desc: "Velvet ultraviolet" },
  { id: "forest", name: "Forest", swatch: "#07120c", ring: "#86efac", desc: "Muted evergreen" },
  { id: "mocha", name: "Mocha", swatch: "#11111b", ring: "#cdd6f4", desc: "Catppuccin Mocha" },
  { id: "paper", name: "Paper", swatch: "#fafafa", ring: "#09090b", desc: "Crisp monochrome light" },
];

export const EQ_PRESETS = {
  flat: { name: "Flat", group: "Studio", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  bass: { name: "Bass Boost", group: "Studio", bands: [5.5, 4.5, 3.0, 1.0, 0, 0, 0.5, 1.0, 1.5, 1.0] },
  vocal: { name: "Vocal Clarity", group: "Studio", bands: [-1.5, -1.0, 0, 1.5, 3.0, 3.5, 2.5, 1.0, 0, -0.5] },
  studio: { name: "Studio Reference", group: "Studio", bands: [1.0, 0.5, 0, -0.5, 0, 0.5, 1.0, 1.5, 1.0, 0.5] },
  latenight: { name: "Late Night", group: "Studio", bands: [-2.0, -1.0, 1.0, 2.0, 2.5, 2.0, 1.0, 0, -1.5, -2.5] },
  electronic: { name: "Electronic", group: "Studio", bands: [4.5, 3.5, 1.5, 0, -1.0, 0.5, 2.0, 3.0, 3.5, 2.5] },
  acoustic: { name: "Acoustic", group: "Studio", bands: [1.5, 1.0, 0.5, 1.0, 2.0, 1.5, 2.0, 2.5, 2.0, 1.0] },
  airpods_pro2: {
    name: "AirPods Pro 2",
    group: "AutoEQ",
    bands: [1.5, 0.8, -1.2, -1.5, 0.2, 1.0, 1.8, 1.2, 2.2, 1.5],
  },
  sony_xm5: {
    name: "Sony WH-1000XM5",
    group: "AutoEQ",
    bands: [-2.5, -3.5, -3.0, -1.8, 0.5, 1.5, 2.2, 3.0, 2.0, 1.2],
  },
  hd600: {
    name: "Sennheiser HD 600",
    group: "AutoEQ",
    bands: [4.2, 2.8, 1.0, -0.5, 0, -0.5, -1.2, 0.5, 1.0, 1.8],
  },
};

export const DEFAULT_SETTINGS = {
  theme: "black",
  fontPreset: "inter",
  uiScale: 100,
  ambientBg: true,
  pauseFade: true,
  disableBlur: false,
  squareCover: false,
  cdSpin: false,
  visualizer: false,
  visualizerStyle: "aurora",

  eqEnabled: false,
  eqPreset: "flat",
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  playbackSpeed: 1.0,
  preservePitch: true,
  crossfadeSecs: 2.0,
  preampDb: 0,
  monoAudio: false,
  exponentialVolume: true,

  showQualityBadges: true,
  compactDensity: false,
  sidebarCollapsed: false,
  showRemainingTime: false,
  albumViewMode: "",
  showJumpBackIn: true,
  showMadeForYou: true,
  showBecause: true,
  showPlaylists: true,
  showRecommended: true,

  lyricsSource: "auto",
  autoCheckUpdates: true,
};

let currentSettings = loadSettings();

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    if (parsed.showRemainingTime === undefined) {
      const legacyRem = localStorage.getItem("glass_show_remaining");
      if (legacyRem !== null) merged.showRemainingTime = legacyRem === "1";
    }
    if (parsed.albumViewMode === undefined) {
      const legacyView = localStorage.getItem("glass_album_view_mode");
      if (legacyView === "grid" || legacyView === "crate") merged.albumViewMode = legacyView;
    }
    if (!["", "grid", "crate"].includes(merged.albumViewMode)) {
      merged.albumViewMode = "";
    }
    merged.showRemainingTime = Boolean(merged.showRemainingTime);
    if (!Array.isArray(merged.eqBands) || merged.eqBands.length !== 10) {
      merged.eqBands = [...DEFAULT_SETTINGS.eqBands];
    } else {
      merged.eqBands = merged.eqBands.map((v) => Math.max(-12, Math.min(12, Number(v) || 0)));
    }
    if (!THEMES.some((t) => t.id === merged.theme)) merged.theme = "black";
    if (merged.fontPreset === "system") merged.fontPreset = "rounded";
    if (!["inter", "rounded", "serif", "mono"].includes(merged.fontPreset)) {
      merged.fontPreset = "inter";
    }
    merged.uiScale = Math.max(85, Math.min(120, Math.round(Number(merged.uiScale) || 100)));
    merged.playbackSpeed = Math.max(0.5, Math.min(2.0, Number(merged.playbackSpeed) || 1.0));
    merged.crossfadeSecs = Math.max(0, Math.min(6, Math.round((Number(merged.crossfadeSecs) || 0) * 2) / 2));
    merged.preampDb = Math.max(-6, Math.min(6, Number(merged.preampDb) || 0));
    if (
      !["auto", "karaoke-ttml", "lyricsplus", "lrclib", "netease", "kugou", "lyricsovh"].includes(
        merged.lyricsSource
      )
    ) {
      merged.lyricsSource = "auto";
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS, eqBands: [...DEFAULT_SETTINGS.eqBands] };
  }
}

export function getSettings() {
  return currentSettings;
}

export function updateSettings(partial) {
  currentSettings = {
    ...currentSettings,
    ...partial,
  };
  if (partial.eqBands && Array.isArray(partial.eqBands) && partial.eqBands.length === 10) {
    currentSettings.eqBands = partial.eqBands.map((v) => Math.max(-12, Math.min(12, Number(v) || 0)));
  }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(currentSettings));
  } catch {
    // Ignore storage errors
  }
  applySettingsToDom(currentSettings);
  return currentSettings;
}

export function applySettingsToDom(s = currentSettings) {
  const root = document.documentElement;
  const scalePct = Math.max(85, Math.min(120, Number(s.uiScale) || 100));
  root.dataset.theme = s.theme || "black";
  root.dataset.font = s.fontPreset || "inter";
  root.style.setProperty("--ui-scale", `${scalePct}%`);
  root.style.setProperty("--ui-scale-factor", (scalePct / 100).toFixed(3));

  document.body.classList.toggle("opt-disable-blur", Boolean(s.disableBlur));
  document.body.classList.toggle("opt-no-ambient", !s.ambientBg);
  document.body.classList.toggle("opt-no-pause-fade", !s.pauseFade);
  document.body.classList.toggle("opt-square-cover", Boolean(s.squareCover));
  document.body.classList.toggle("opt-cd-spin", Boolean(s.cdSpin));
  document.body.classList.toggle("opt-visualizer", Boolean(s.visualizer));
  document.body.classList.toggle("opt-compact", Boolean(s.compactDensity));
  document.body.classList.toggle("opt-hide-quality", !s.showQualityBadges);
  document.body.classList.toggle("sidebar-collapsed", Boolean(s.sidebarCollapsed));
  reapplyArtworkAccentForTheme();
}

/* ==========================================================================
   Local Custom Playlists (CRUD + JSON & M3U8 Import/Export)
   ========================================================================== */

let customPlaylists = loadCustomPlaylists();

export function loadCustomPlaylists() {
  try {
    const raw = localStorage.getItem(CUSTOM_PLAYLISTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomPlaylists() {
  try {
    localStorage.setItem(CUSTOM_PLAYLISTS_KEY, JSON.stringify(customPlaylists));
  } catch {
    // Ignore storage errors
  }
}

export function getCustomPlaylists() {
  return customPlaylists;
}

export function createCustomPlaylist(name) {
  const clean = String(name || "").trim() || `Playlist #${customPlaylists.length + 1}`;
  const pl = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    subtitle: "Personal Playlist",
    cover: "",
    source: "local",
    createdAt: Date.now(),
    tracks: [],
  };
  customPlaylists.unshift(pl);
  saveCustomPlaylists();
  return pl;
}

export function importCustomPlaylistWithTracks(name, tracks = [], meta = {}) {
  const clean = String(name || "").trim() || `Playlist #${customPlaylists.length + 1}`;
  const seen = new Set();
  const normalized = [];
  for (const track of tracks || []) {
    if (!track || !track.title) continue;
    const artist = String(track.artist || "Unknown Artist").trim() || "Unknown Artist";
    const key = `${track.title.toLowerCase()}|${artist.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      id: track.id || null,
      spotifyId: track.spotifyId || null,
      title: String(track.title).trim(),
      artist,
      duration: Math.round(Number(track.duration) || 0),
      thumbnail: track.thumbnail || "",
      thumbnailFallback: track.thumbnailFallback || track.thumbnail || "",
      artHydrated: Boolean(track.thumbnail),
      source: track.source || meta.source || "spotify",
    });
  }
  const cover = meta.cover || normalized.find((t) => t.thumbnail)?.thumbnail || "";
  const pl = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    subtitle: meta.subtitle || "Imported from Spotify",
    cover,
    source: "local",
    spotifyUrl: meta.spotifyUrl || "",
    createdAt: Date.now(),
    tracks: normalized,
  };
  customPlaylists.unshift(pl);
  saveCustomPlaylists();
  return pl;
}

export function renameCustomPlaylist(id, nextName) {
  const clean = String(nextName || "").trim();
  if (!clean) return null;
  const pl = customPlaylists.find((p) => p.id === id);
  if (!pl) return null;
  pl.name = clean;
  saveCustomPlaylists();
  return pl;
}

export function deleteCustomPlaylist(id) {
  const before = customPlaylists.length;
  customPlaylists = customPlaylists.filter((p) => p.id !== id);
  if (customPlaylists.length !== before) {
    saveCustomPlaylists();
    return true;
  }
  return false;
}

export function addTrackToCustomPlaylist(playlistId, track) {
  const pl = customPlaylists.find((p) => p.id === playlistId);
  if (!pl || !track || !track.title) return { ok: false, reason: "Playlist not found" };
  const norm = `${track.title.toLowerCase()}|${(track.artist || "").toLowerCase()}`;
  const dup = pl.tracks.some(
    (t) => `${(t.title || "").toLowerCase()}|${(t.artist || "").toLowerCase()}` === norm
  );
  if (dup) return { ok: false, reason: "Already in playlist" };

  const copy = {
    id: track.id || null,
    spotifyId: track.spotifyId || null,
    title: track.title,
    artist: track.artist || "Unknown Artist",
    duration: Math.round(Number(track.duration) || 0),
    thumbnail: track.thumbnail || "",
    thumbnailFallback: track.thumbnailFallback || track.thumbnail || "",
    artHydrated: Boolean(track.thumbnail),
    source: track.source || "youtube",
  };
  pl.tracks.push(copy);
  if (!pl.cover && copy.thumbnail) pl.cover = copy.thumbnail;
  saveCustomPlaylists();
  return { ok: true, playlist: pl };
}

export function removeTrackFromCustomPlaylist(playlistId, trackIndex) {
  const pl = customPlaylists.find((p) => p.id === playlistId);
  if (!pl || trackIndex < 0 || trackIndex >= pl.tracks.length) return false;
  pl.tracks.splice(trackIndex, 1);
  if (!pl.tracks.length) pl.cover = "";
  else if (!pl.cover && pl.tracks[0]?.thumbnail) pl.cover = pl.tracks[0].thumbnail;
  saveCustomPlaylists();
  return true;
}

export function buildLibraryExportJson(likedTracks, savedSpotifyIds) {
  return JSON.stringify(
    {
      format: "glass-flow-library-v1",
      exportedAt: new Date().toISOString(),
      likedTracks: likedTracks || [],
      customPlaylists,
      savedSpotifyPlaylists: savedSpotifyIds || [],
      savedAlbums,
      followedArtists,
      preferences: {
        theme: currentSettings.theme,
        fontPreset: currentSettings.fontPreset,
        uiScale: currentSettings.uiScale,
        crossfadeSecs: currentSettings.crossfadeSecs,
        showRemainingTime: Boolean(currentSettings.showRemainingTime),
        albumViewMode: currentSettings.albumViewMode || "",
      },
    },
    null,
    2
  );
}

export function buildPlaylistM3u(playlist) {
  const lines = ["#EXTM3U", `#PLAYLIST:${playlist.name || "Glass Flow Playlist"}`];
  for (const tr of playlist.tracks || []) {
    const dur = Math.round(Number(tr.duration) || -1);
    const artist = tr.artist || "Unknown Artist";
    const title = tr.title || "Untitled";
    lines.push(`#EXTINF:${dur},${artist} - ${title}`);
    lines.push(tr.id ? `https://www.youtube.com/watch?v=${tr.id}` : `#track:${artist} - ${title}`);
  }
  return lines.join("\n") + "\n";
}

export function importLibraryOrPlaylistText(text, filename = "Imported Playlist") {
  const trimmed = String(text || "").trim();
  if (!trimmed) throw new Error("File is empty");

  // JSON format (Glass Flow backup or generic playlist JSON)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const data = JSON.parse(trimmed);
    let importedCount = 0;

    if (Array.isArray(data.customPlaylists)) {
      for (const pl of data.customPlaylists) {
        if (!pl || !pl.name || !Array.isArray(pl.tracks)) continue;
        const created = createCustomPlaylist(pl.name);
        for (const tr of pl.tracks) {
          addTrackToCustomPlaylist(created.id, tr);
        }
        importedCount += 1;
      }
      if (Array.isArray(data.savedAlbums)) {
        for (const alb of data.savedAlbums) {
          if (alb && alb.id && alb.title && !isAlbumSaved(alb.id)) {
            savedAlbums.push(alb);
          }
        }
        saveSavedAlbums();
      }
      if (Array.isArray(data.followedArtists)) {
        for (const art of data.followedArtists) {
          if (art && art.name && !isArtistFollowed(art.id || art.name)) {
            followedArtists.push(art);
          }
        }
        saveFollowedArtists();
      }
      if (data.preferences && typeof data.preferences === "object") {
        const prefPatch = {};
        if (typeof data.preferences.showRemainingTime === "boolean") {
          prefPatch.showRemainingTime = data.preferences.showRemainingTime;
        }
        if (["", "grid", "crate"].includes(data.preferences.albumViewMode)) {
          prefPatch.albumViewMode = data.preferences.albumViewMode;
        }
        if (Object.keys(prefPatch).length) updateSettings(prefPatch);
      }
      return { playlistsAdded: importedCount, tracksAdded: 0 };
    }

    const trackList = Array.isArray(data) ? data : Array.isArray(data.tracks) ? data.tracks : [];
    if (trackList.length) {
      const baseName = filename.replace(/\.[^.]+$/, "") || "Imported Playlist";
      const created = createCustomPlaylist(data.name || baseName);
      for (const tr of trackList) {
        if (tr && tr.title) addTrackToCustomPlaylist(created.id, tr);
      }
      return { playlistsAdded: 1, tracksAdded: created.tracks.length };
    }
    throw new Error("No tracks found in JSON file");
  }

  // M3U / M3U8 format
  if (trimmed.includes("#EXTM3U") || trimmed.includes("#EXTINF")) {
    const lines = trimmed.split(/\r?\n/);
    let plName = filename.replace(/\.[^.]+$/, "") || "Imported M3U";
    const tracks = [];
    let pendingMeta = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("#PLAYLIST:")) {
        plName = line.slice(10).trim() || plName;
      } else if (line.startsWith("#EXTINF:")) {
        const comma = line.indexOf(",");
        const durPart = line.slice(8, comma > 0 ? comma : undefined).split(" ")[0];
        const dur = Math.max(0, parseInt(durPart, 10) || 0);
        const label = comma > 0 ? line.slice(comma + 1).trim() : "";
        const sep = label.indexOf(" - ");
        const artist = sep > 0 ? label.slice(0, sep).trim() : "Unknown Artist";
        const title = sep > 0 ? label.slice(sep + 3).trim() : label;
        pendingMeta = { title, artist, duration: dur };
      } else if (!line.startsWith("#") && pendingMeta) {
        const ytMatch = line.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
        tracks.push({
          id: ytMatch ? ytMatch[1] : null,
          title: pendingMeta.title,
          artist: pendingMeta.artist,
          duration: pendingMeta.duration,
          thumbnail: ytMatch ? `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg` : "",
          thumbnailFallback: ytMatch ? `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg` : "",
          source: "import",
        });
        pendingMeta = null;
      } else if (line.startsWith("#track:") && pendingMeta) {
        tracks.push({
          id: null,
          title: pendingMeta.title,
          artist: pendingMeta.artist,
          duration: pendingMeta.duration,
          thumbnail: "",
          thumbnailFallback: "",
          source: "import",
        });
        pendingMeta = null;
      }
    }
    if (pendingMeta && pendingMeta.title) {
      tracks.push({
        id: null,
        title: pendingMeta.title,
        artist: pendingMeta.artist,
        duration: pendingMeta.duration,
        thumbnail: "",
        thumbnailFallback: "",
        source: "import",
      });
    }
    if (!tracks.length) throw new Error("No tracks parsed from M3U playlist");
    const created = createCustomPlaylist(plName);
    for (const tr of tracks) addTrackToCustomPlaylist(created.id, tr);
    return { playlistsAdded: 1, tracksAdded: created.tracks.length };
  }

  throw new Error("Unsupported file format (use .json or .m3u/.m3u8)");
}

/* ==========================================================================
   Saved Albums, Followed Artists & Recent Searches
   ========================================================================== */

let savedAlbums = loadJsonArray(SAVED_ALBUMS_KEY);
let followedArtists = loadJsonArray(FOLLOWED_ARTISTS_KEY);
let recentSearches = loadJsonArray(RECENT_SEARCHES_KEY);

function loadJsonArray(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSavedAlbums() {
  try {
    localStorage.setItem(SAVED_ALBUMS_KEY, JSON.stringify(savedAlbums));
  } catch {
    // Ignore storage errors
  }
}

function saveFollowedArtists() {
  try {
    localStorage.setItem(FOLLOWED_ARTISTS_KEY, JSON.stringify(followedArtists));
  } catch {
    // Ignore storage errors
  }
}

function saveRecentSearches() {
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(recentSearches));
  } catch {
    // Ignore storage errors
  }
}

function normAlbumId(albumId) {
  return String(albumId || "")
    .replace(/^dz-album-/, "")
    .replace(/^it-album-/, "it-")
    .trim();
}

export function getSavedAlbums() {
  return savedAlbums.slice();
}

export function isAlbumSaved(albumId) {
  const clean = normAlbumId(albumId);
  if (!clean) return false;
  return savedAlbums.some((a) => normAlbumId(a.id) === clean);
}

export function toggleSaveAlbum(album) {
  if (!album || !album.title) return false;
  const clean = normAlbumId(album.id);
  if (!clean) return false;
  const idx = savedAlbums.findIndex((a) => normAlbumId(a.id) === clean);
  if (idx >= 0) {
    savedAlbums.splice(idx, 1);
    saveSavedAlbums();
    return false;
  }
  savedAlbums.unshift({
    id: clean,
    title: album.title,
    artist: album.artist || "Unknown Artist",
    artistId: album.artistId || null,
    cover: album.cover || "",
    year: album.year || "",
    trackCount: Number(album.trackCount) || 0,
    recordType: album.recordType || "album",
    savedAt: Date.now(),
  });
  if (savedAlbums.length > 100) savedAlbums.length = 100;
  saveSavedAlbums();
  return true;
}

function normArtistRef(idOrName) {
  return String(idOrName || "").trim().toLowerCase();
}

export function getFollowedArtists() {
  return followedArtists.slice();
}

export function isArtistFollowed(id, name = "") {
  const idKey = normArtistRef(id);
  const nameKey = normArtistRef(name);
  return followedArtists.some((a) => {
    if (idKey && normArtistRef(a.id) === idKey) return true;
    if (nameKey && normArtistRef(a.name) === nameKey) return true;
    if (idKey && normArtistRef(a.name) === idKey) return true;
    return false;
  });
}

export function toggleFollowArtist(artist) {
  if (!artist || !artist.name) return false;
  const idKey = normArtistRef(artist.id);
  const nameKey = normArtistRef(artist.name);
  const idx = followedArtists.findIndex(
    (a) =>
      (idKey && normArtistRef(a.id) === idKey) ||
      (nameKey && normArtistRef(a.name) === nameKey)
  );
  if (idx >= 0) {
    followedArtists.splice(idx, 1);
    saveFollowedArtists();
    return false;
  }
  followedArtists.unshift({
    id: String(artist.id || `name:${artist.name}`),
    name: artist.name,
    picture: artist.picture || "",
    fans: Number(artist.fans) || 0,
    source: artist.source || "deezer",
    followedAt: Date.now(),
  });
  if (followedArtists.length > 100) followedArtists.length = 100;
  saveFollowedArtists();
  return true;
}

export function getRecentSearches() {
  return recentSearches.slice();
}

export function pushRecentSearch(query) {
  const clean = String(query || "").trim();
  if (clean.length < 2) return;
  const lower = clean.toLowerCase();
  recentSearches = recentSearches.filter((q) => String(q).toLowerCase() !== lower);
  recentSearches.unshift(clean);
  if (recentSearches.length > 10) recentSearches.length = 10;
  saveRecentSearches();
}

export function removeRecentSearch(query) {
  const lower = String(query || "").trim().toLowerCase();
  recentSearches = recentSearches.filter((q) => String(q).toLowerCase() !== lower);
  saveRecentSearches();
}

export function clearRecentSearches() {
  recentSearches = [];
  saveRecentSearches();
}

// Live-sync settings and library arrays if updated externally or in another window.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    if (!e || !e.key) return;
    if (e.key === SETTINGS_KEY || e.key === "glass_show_remaining" || e.key === "glass_album_view_mode") {
      currentSettings = loadSettings();
      applySettingsToDom(currentSettings);
    } else if (e.key === CUSTOM_PLAYLISTS_KEY) {
      customPlaylists = loadCustomPlaylists();
    } else if (e.key === SAVED_ALBUMS_KEY) {
      savedAlbums = loadJsonArray(SAVED_ALBUMS_KEY);
    } else if (e.key === FOLLOWED_ARTISTS_KEY) {
      followedArtists = loadJsonArray(FOLLOWED_ARTISTS_KEY);
    } else if (e.key === RECENT_SEARCHES_KEY) {
      recentSearches = loadJsonArray(RECENT_SEARCHES_KEY);
    }
  });
}
