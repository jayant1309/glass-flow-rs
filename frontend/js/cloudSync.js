/**
 * Glass Flow — Desktop Supabase Account & Cloud Sync
 * Shares the exact same /api/cloud/* Rust backend & JSON merge format as Android Native.
 */

import { CURATED_SPOTIFY_IDS } from "./api.js";

const SETTINGS_KEY = "glass_settings_v1";
const PLAYLISTS_KEY = "glass_playlists_v1";
const SPOTIFY_PLAYLISTS_KEY = "glass_spotify_playlists_v1";
const PLAYER_STATE_KEY = "glass_player_v2";
const TASTE_KEY = "glass_taste_v1";
const CLOUD_TS_KEY = "glass_cloud_updated_at_ms";

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* ignore */
  }
}

function buildLocalPayload(getQuality) {
  const taste = readJson(TASTE_KEY, {});
  const settings = readJson(SETTINGS_KEY, {});
  const playlists = readJson(PLAYLISTS_KEY, []);
  const spotifyPlaylists = readJson(SPOTIFY_PLAYLISTS_KEY, []).filter(
    (p) => p && p.id && !CURATED_SPOTIFY_IDS.has(p.id)
  );
  const tracksMap = taste && typeof taste.tracks === "object" ? taste.tracks : {};
  const likedTracks = Object.values(tracksMap)
    .filter((t) => t && t.liked)
    .map((t) => ({
      id: t.id || "",
      title: t.title || "",
      artist: t.artist || "",
      duration: Number(t.duration) || 0,
      thumbnail: t.thumbnail || "",
      thumbnailFallback: t.thumbnailFallback || t.thumbnail || "",
      source: t.source || "ytmusic",
    }));
  const recentTracks = Array.isArray(taste.recentPlays)
    ? taste.recentPlays.slice(0, 40).map((t) => ({
        id: t.id || "",
        title: t.title || "",
        artist: t.artist || "",
        duration: Number(t.duration) || 0,
        thumbnail: t.thumbnail || "",
        thumbnailFallback: t.thumbnailFallback || t.thumbnail || "",
        source: t.source || "ytmusic",
      }))
    : [];
  const tasteArtists = Array.isArray(taste.starterSeeds) ? taste.starterSeeds : [];
  const updatedAtMs = Number(localStorage.getItem(CLOUD_TS_KEY) || "0") || Date.now();
  return {
    updatedAtMs,
    likedTracks,
    recentTracks,
    customPlaylists: Array.isArray(playlists) ? playlists : [],
    spotifyPlaylists: Array.isArray(spotifyPlaylists) ? spotifyPlaylists : [],
    tasteArtists,
    themeId: settings.theme || null,
    quality: getQuality ? getQuality() : null,
    eqEnabled: typeof settings.eqEnabled === "boolean" ? settings.eqEnabled : null,
    eqPreset: settings.eqPreset || null,
    eqBandsDb: Array.isArray(settings.eqBands) && settings.eqBands.length === 10 ? settings.eqBands : null,
  };
}

function normTrackKey(title, artist) {
  const stripped = String(title || "")
    .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const firstArtist =
    String(artist || "").split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)[0] || "";
  const na = firstArtist
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${stripped}|${na}`;
}

function applyMergedPayload(merged, hooks) {
  if (!merged || typeof merged !== "object") return;
  const taste = readJson(TASTE_KEY, { artists: {}, tracks: {}, recentPlays: [], starterSeeds: [] });
  if (!taste.tracks || typeof taste.tracks !== "object") taste.tracks = {};
  if (Array.isArray(merged.likedTracks)) {
    for (const tr of merged.likedTracks) {
      if (!tr || !tr.title) continue;
      const key = normTrackKey(tr.title, tr.artist);
      if (!key || key === "|") continue;
      const existing = taste.tracks[key] || {};
      taste.tracks[key] = {
        ...existing,
        ...tr,
        key,
        id: tr.id || existing.id || null,
        duration: Number.isFinite(Number(tr.duration)) ? Math.round(Number(tr.duration)) : (existing.duration || 0),
        score: Number.isFinite(Number(existing.score)) ? Number(existing.score) : 0,
        plays: Number.isFinite(Number(existing.plays)) ? Number(existing.plays) : 0,
        completions: Number.isFinite(Number(existing.completions)) ? Number(existing.completions) : 0,
        skips: Number.isFinite(Number(existing.skips)) ? Number(existing.skips) : 0,
        disliked: Boolean(existing.disliked),
        liked: true,
        lastPlayedMs: existing.lastPlayedMs || Date.now(),
      };
    }
  }
  if (Array.isArray(merged.recentTracks) && merged.recentTracks.length > 0) {
    taste.recentPlays = merged.recentTracks
      .slice(0, 40)
      .filter((tr) => tr && tr.title)
      .map((tr) => ({
        ...tr,
        key: normTrackKey(tr.title, tr.artist),
        id: tr.id || null,
        duration: Number.isFinite(Number(tr.duration)) ? Math.round(Number(tr.duration)) : 0,
        plays: Number.isFinite(Number(tr.plays)) ? Number(tr.plays) : 1,
        ts: Number.isFinite(Number(tr.ts)) ? Number(tr.ts) : Date.now(),
      }));
  }
  if (Array.isArray(merged.tasteArtists)) {
    taste.starterSeeds = Array.from(new Set([...(taste.starterSeeds || []), ...merged.tasteArtists]));
  }
  writeJson(TASTE_KEY, taste);

  if (Array.isArray(merged.customPlaylists)) {
    writeJson(PLAYLISTS_KEY, merged.customPlaylists);
  }
  if (Array.isArray(merged.spotifyPlaylists)) {
    const cleanedSpotify = merged.spotifyPlaylists.filter(
      (p) => p && p.id && !CURATED_SPOTIFY_IDS.has(p.id)
    );
    writeJson(SPOTIFY_PLAYLISTS_KEY, cleanedSpotify);
    const ps = readJson(PLAYER_STATE_KEY, {});
    const existingIds = (Array.isArray(ps.savedPlaylists) ? ps.savedPlaylists : []).filter(
      (id) => !CURATED_SPOTIFY_IDS.has(id)
    );
    const mergedIds = Array.from(
      new Set([...existingIds, ...cleanedSpotify.map((p) => p.id)])
    );
    ps.savedPlaylists = mergedIds;
    writeJson(PLAYER_STATE_KEY, ps);
  }

  const settings = readJson(SETTINGS_KEY, {});
  let settingsChanged = false;
  if (merged.themeId && merged.themeId !== settings.theme) {
    settings.theme = merged.themeId;
    settingsChanged = true;
  }
  if (typeof merged.eqEnabled === "boolean") {
    settings.eqEnabled = merged.eqEnabled;
    settingsChanged = true;
  }
  if (merged.eqPreset) {
    settings.eqPreset = merged.eqPreset;
    settingsChanged = true;
  }
  if (Array.isArray(merged.eqBandsDb) && merged.eqBandsDb.length === 10) {
    settings.eqBands = merged.eqBandsDb;
    settingsChanged = true;
  }
  if (settingsChanged) {
    writeJson(SETTINGS_KEY, settings);
    if (merged.themeId) document.documentElement.dataset.theme = merged.themeId;
  }
  if (merged.quality && hooks?.setQuality) {
    hooks.setQuality(merged.quality);
  }
  if (merged.updatedAtMs) {
    try {
      localStorage.setItem(CLOUD_TS_KEY, String(merged.updatedAtMs));
    } catch {
      /* ignore */
    }
  }
}

async function apiJson(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);
  return body;
}

export function initCloudSync({ getQuality, setQuality, showToast }) {
  const statusEl = document.getElementById("settings-cloud-status");
  const configWrap = document.getElementById("cloud-config-wrap");
  const authWrap = document.getElementById("cloud-auth-wrap");
  const signedWrap = document.getElementById("cloud-signed-wrap");
  const btnToggleCfg = document.getElementById("btn-cloud-toggle-cfg");
  const urlInput = document.getElementById("cloud-supabase-url");
  const keyInput = document.getElementById("cloud-anon-key");
  const btnSaveCfg = document.getElementById("btn-cloud-save-cfg");
  const emailInput = document.getElementById("cloud-email");
  const passInput = document.getElementById("cloud-password");
  const btnLogin = document.getElementById("btn-cloud-login");
  const btnSignup = document.getElementById("btn-cloud-signup");
  const btnSync = document.getElementById("btn-cloud-sync");
  const btnLogout = document.getElementById("btn-cloud-logout");
  if (!statusEl) return;

  let current = null;
  let syncing = false;

  function render(st, msg) {
    current = st;
    if (st?.signedIn) {
      const ts = st.lastSyncMs ? new Date(st.lastSyncMs).toLocaleString() : "not synced yet";
      statusEl.textContent = msg || `Signed in as ${st.email} · Last sync: ${ts}`;
      if (signedWrap) signedWrap.hidden = false;
      if (authWrap) authWrap.hidden = true;
      if (configWrap) configWrap.hidden = true;
    } else if (st?.configured) {
      statusEl.textContent = msg || "Supabase configured — sign in to sync across Mac, Windows, and Android";
      if (signedWrap) signedWrap.hidden = true;
      if (authWrap) authWrap.hidden = false;
      if (urlInput && st.supabaseUrl && !urlInput.value) urlInput.value = st.supabaseUrl;
    } else {
      statusEl.textContent = msg || "Enter your Supabase Project URL and anon key to enable Cloud Sync";
      if (signedWrap) signedWrap.hidden = true;
      if (authWrap) authWrap.hidden = true;
      if (configWrap) configWrap.hidden = false;
    }
  }

  async function doSync(silent = false) {
    if (syncing || !current?.signedIn) return;
    syncing = true;
    if (btnSync) btnSync.textContent = "Syncing…";
    try {
      const res = await apiJson("/api/cloud/sync", {
        method: "POST",
        body: JSON.stringify({ localState: buildLocalPayload(getQuality) }),
      });
      applyMergedPayload(res.state, { setQuality });
      try {
        window.dispatchEvent(new CustomEvent("glass:cloud-synced", { detail: res.state }));
      } catch {
        /* ignore */
      }
      render({ ...current, lastSyncMs: res.lastSyncMs });
      if (!silent && showToast) showToast("Cloud library synced");
    } catch (err) {
      render(current, err.message || "Sync failed");
      if (!silent && showToast) showToast(`Sync failed: ${err.message}`);
    } finally {
      syncing = false;
      if (btnSync) btnSync.textContent = "Sync Now";
    }
  }

  btnToggleCfg?.addEventListener("click", () => {
    if (configWrap) configWrap.hidden = !configWrap.hidden;
  });

  btnSaveCfg?.addEventListener("click", async () => {
    try {
      const st = await apiJson("/api/cloud/config", {
        method: "POST",
        body: JSON.stringify({
          supabaseUrl: urlInput?.value.trim() || "",
          anonKey: keyInput?.value.trim() || "",
        }),
      });
      if (keyInput) keyInput.value = "";
      if (configWrap) configWrap.hidden = true;
      render(st, "Server config saved");
    } catch (err) {
      render(current, err.message || "Invalid config");
    }
  });

  btnLogin?.addEventListener("click", async () => {
    try {
      const res = await apiJson("/api/cloud/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: emailInput?.value.trim() || "",
          password: passInput?.value || "",
        }),
      });
      render(res.status, "Signed in — syncing…");
      await doSync(false);
    } catch (err) {
      render(current, err.message || "Sign in failed");
    }
  });

  btnSignup?.addEventListener("click", async () => {
    try {
      const res = await apiJson("/api/cloud/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          email: emailInput?.value.trim() || "",
          password: passInput?.value || "",
        }),
      });
      render(res.status, res.message || "Account created");
      if (res.status?.signedIn) await doSync(false);
    } catch (err) {
      render(current, err.message || "Sign up failed");
    }
  });

  btnSync?.addEventListener("click", () => doSync(false));

  btnLogout?.addEventListener("click", async () => {
    try {
      const res = await apiJson("/api/cloud/auth/logout", { method: "POST" });
      render(res.status, "Signed out");
    } catch (err) {
      render(current, err.message || "Could not sign out");
    }
  });

  apiJson("/api/cloud/status")
    .then((st) => {
      render(st);
      if (st?.signedIn) doSync(true);
    })
    .catch(() => {});

  window.addEventListener("glass:spotify-playlists-updated", () => {
    if (current?.signedIn && !syncing) doSync(true);
  });

  setInterval(() => {
    if (current?.signedIn && !syncing) doSync(true);
  }, 60_000);
}
