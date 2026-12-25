export const CURATED_SPOTIFY_IDS = new Set([
  "37i9dQZF1DXcBWIGoYBM5M",
  "37i9dQZEVXbMDoHDwVN2tF",
  "37i9dQZF1DX4WYpdgoIcn6",
  "37i9dQZF1DX0XUsuxWHRQd",
  "37i9dQZF1DWWQRwui0ExPn",
  "37i9dQZF1DX4dyzvuaRJ0n",
  "37i9dQZF1DX4JAvHpjipBk",
  "37i9dQZF1DX4o1oenSJRJd",
]);

export async function searchTracks(query, limit = 20, signal = undefined) {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
  });
  const res = await fetch(`/api/search?${params.toString()}`, { signal });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(detail || `Search failed (${res.status})`);
  }
  const data = await res.json();
  return data.results || [];
}

const TZ_REGION_MAP = [
  ["Asia/Kolkata", "in"],
  ["Asia/Calcutta", "in"],
  ["Europe/London", "gb"],
  ["Asia/Tokyo", "jp"],
  ["Asia/Seoul", "kr"],
  ["Asia/Dubai", "ae"],
  ["Asia/Singapore", "sg"],
  ["Europe/Berlin", "de"],
  ["Europe/Paris", "fr"],
  ["Europe/Madrid", "es"],
  ["Europe/Rome", "it"],
  ["America/Toronto", "ca"],
  ["America/Vancouver", "ca"],
  ["America/Sao_Paulo", "br"],
  ["America/Mexico_City", "mx"],
  ["Australia/", "au"],
  ["Pacific/Auckland", "nz"],
];

export function detectUserRegion() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    for (const [prefix, code] of TZ_REGION_MAP) {
      if (tz === prefix || (prefix.endsWith("/") && tz.startsWith(prefix))) {
        return code;
      }
    }
    const locales = [
      Intl.DateTimeFormat().resolvedOptions().locale,
      ...(navigator.languages || []),
      navigator.language,
    ].filter(Boolean);
    for (const loc of locales) {
      const m = String(loc).match(/[-_]([A-Za-z]{2})\b/);
      if (m) return m[1].toLowerCase();
    }
  } catch {
    // Fallback below
  }
  return "us";
}

export async function fetchExplore(forceRefresh = false) {
  const params = new URLSearchParams();
  params.set("region", detectUserRegion());
  if (forceRefresh) params.set("refresh", "1");
  const res = await fetch(`/api/explore?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`Failed to load Hot & New (${res.status})`);
  }
  return res.json();
}

export async function searchAll(query, limit = 16, signal = undefined) {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
  });
  const res = await fetch(`/api/search/all?${params.toString()}`, { signal });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(detail || `Search failed (${res.status})`);
  }
  return res.json();
}

export async function fetchArtistDetail({ id = "", name = "" }, signal = undefined) {
  const params = new URLSearchParams();
  if (id) params.set("id", String(id));
  if (name) params.set("name", String(name));
  const res = await fetch(`/api/artist?${params.toString()}`, { signal });
  if (!res.ok) {
    let msg = `Failed to load artist (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export function formatFans(count) {
  const n = Number(count) || 0;
  if (n <= 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M fans`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K fans`;
  return `${n} fans`;
}

export async function fetchDeezerAlbum(albumId) {
  const params = new URLSearchParams({ id: String(albumId) });
  const res = await fetch(`/api/deezer/album?${params.toString()}`);
  if (!res.ok) {
    let msg = `Failed to load album (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export async function fetchHomeFeed(savedPlaylistIds = [], spotifyToken = null) {
  const params = new URLSearchParams();
  if (savedPlaylistIds.length) {
    params.set("saved_playlists", savedPlaylistIds.join(","));
  }
  const headers = {};
  if (spotifyToken) headers["X-Spotify-Token"] = spotifyToken;

  const qs = params.toString();
  const res = await fetch(`/api/home${qs ? `?${qs}` : ""}`, { headers });
  if (!res.ok) {
    throw new Error(`Failed to load Home (${res.status})`);
  }
  return res.json();
}

export async function fetchPersonalizedHome(payload, spotifyToken = null, signal = undefined) {
  const headers = { "Content-Type": "application/json" };
  if (spotifyToken) headers["X-Spotify-Token"] = spotifyToken;

  const res = await fetch("/api/recommend/home", {
    method: "POST",
    headers,
    body: JSON.stringify(payload || {}),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to load personalized Home (${res.status})`);
  }
  return res.json();
}

export async function fetchSmartRadio(payload, signal = undefined) {
  const res = await fetch("/api/recommend/radio", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload || {}),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Smart radio failed (${res.status})`);
  }
  const data = await res.json();
  return data.tracks || [];
}

export async function fetchSpotifyPlaylist(urlOrId, spotifyToken = null) {
  const params = new URLSearchParams({ url_or_id: urlOrId });
  const headers = {};
  if (spotifyToken) headers["X-Spotify-Token"] = spotifyToken;

  const res = await fetch(`/api/spotify/playlist?${params.toString()}`, { headers });
  if (!res.ok) {
    let msg = `Failed to load playlist (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export async function fetchSpotifyTrackArt(ids = []) {
  if (!ids.length) return {};
  const params = new URLSearchParams({ ids: ids.slice(0, 30).join(",") });
  const res = await fetch(`/api/spotify/track-art?${params.toString()}`);
  if (!res.ok) return {};
  const data = await res.json();
  return data.art || {};
}

const studioArtClientCache = new Map();

export function needsStudioArt(url) {
  if (!url) return true;
  const l = String(url).toLowerCase();
  return l.includes("i.ytimg.com") || l.includes("img.youtube.com") || l.includes("ytimg.com/vi");
}

export async function hydrateStudioArtwork(items = []) {
  const result = {};
  const pending = [];

  for (const item of items) {
    if (!item || !item.key || !item.title) continue;
    const cached = studioArtClientCache.get(item.key);
    if (cached) {
      result[item.key] = cached;
      continue;
    }
    if (!needsStudioArt(item.thumbnail)) continue;
    pending.push({
      key: item.key,
      title: item.title,
      artist: item.artist || "",
      spotifyId: item.spotifyId || null,
      thumbnail: item.thumbnail || "",
    });
  }

  for (let i = 0; i < pending.length; i += 20) {
    const batch = pending.slice(i, i + 20);
    try {
      const res = await fetch("/api/artwork/hydrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: batch }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const map = data.art || {};
      for (const [k, pair] of Object.entries(map)) {
        if (pair && pair.thumbnail) {
          studioArtClientCache.set(k, pair);
          result[k] = pair;
        }
      }
    } catch {
      // Non-fatal artwork upgrade miss
    }
  }
  return result;
}

export async function resolveYouTubeMatch(
  title,
  artist = "",
  duration = 0,
  signal = undefined,
  prefer = ""
) {
  const params = new URLSearchParams({ title });
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));
  if (prefer) params.set("prefer", prefer);

  const res = await fetch(`/api/resolve?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Could not resolve audio (${res.status})`);
  }
  return res.json();
}

export async function prepareTrack(
  { videoId = "", title = "", artist = "", duration = 0, quality = "high", refresh = false },
  signal = undefined
) {
  const params = new URLSearchParams({ quality });
  if (videoId) params.set("id", videoId);
  if (title) params.set("title", title);
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));
  if (refresh) params.set("refresh", "1");

  const res = await fetch(`/api/prepare?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Prepare failed (${res.status})`);
  }
  return res.json();
}

export async function fetchRadioTracks(
  { videoId = "", title = "", artist = "", excludeIds = [], limit = 25 },
  signal = undefined
) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (videoId) params.set("id", videoId);
  if (title) params.set("title", title);
  if (artist) params.set("artist", artist);
  if (excludeIds.length) {
    params.set("exclude", excludeIds.slice(-80).join(","));
  }

  const res = await fetch(`/api/radio?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Radio fetch failed (${res.status})`);
  }
  const data = await res.json();
  return data.tracks || [];
}

export const LYRICS_SOURCES = [
  { id: "auto", label: "Auto" },
  { id: "karaoke-ttml", label: "BetterLyrics" },
  { id: "lyricsplus", label: "LyricsPlus" },
  { id: "lrclib", label: "LRCLIB" },
  { id: "netease", label: "NetEase" },
  { id: "kugou", label: "Kugou" },
  { id: "lyricsovh", label: "Lyrics.ovh" },
];

export function formatLyricsSourceLabel(sourceId) {
  const hit = LYRICS_SOURCES.find((s) => s.id === sourceId);
  return hit ? hit.label : "";
}

export async function fetchLyrics(title, artist = "", duration = 0, signal = undefined) {
  const params = new URLSearchParams({ title });
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));

  const res = await fetch(`/api/lyrics?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Lyrics lookup failed (${res.status})`);
  }
  return res.json();
}

export async function translateLyrics(lines, targetLang = "en", signal = undefined) {
  const res = await fetch("/api/lyrics/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines, targetLang }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Translation failed (${res.status})`);
  }
  return res.json();
}

export function getStreamUrl(videoId, quality = "high", refresh = false) {
  const base = `/api/stream?id=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`;
  return refresh ? `${base}&refresh=1&t=${Date.now()}` : base;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const s = String(secs).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${s}`;
  }
  return `${mins}:${s}`;
}

export function applyThumbWithFallback(imgEl, src, fallback) {
  if (!imgEl) return;
  const nextSrc = src || fallback || "";
  const curAttr = imgEl.getAttribute("src") || "";
  if (
    imgEl.dataset.requestedSrc === nextSrc &&
    (curAttr === nextSrc || (imgEl.dataset.fallbackUsed === "1" && curAttr === fallback))
  ) {
    return;
  }
  imgEl.dataset.requestedSrc = nextSrc;
  imgEl.dataset.fallbackUsed = "0";
  imgEl.onerror = () => {
    if (imgEl.dataset.fallbackUsed !== "1" && fallback && imgEl.getAttribute("src") !== fallback) {
      imgEl.dataset.fallbackUsed = "1";
      imgEl.src = fallback;
    }
  };
  imgEl.onload = () => {
    if (
      imgEl.naturalWidth <= 120 &&
      imgEl.dataset.fallbackUsed !== "1" &&
      fallback &&
      imgEl.getAttribute("src") !== fallback
    ) {
      imgEl.dataset.fallbackUsed = "1";
      imgEl.src = fallback;
    }
  };
  imgEl.src = nextSrc;
}
