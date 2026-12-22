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

export async function fetchExplore() {
  const res = await fetch("/api/explore");
  if (!res.ok) {
    throw new Error(`Failed to load Hot & New (${res.status})`);
  }
  return res.json();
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

export async function fetchPersonalizedHome(payload, spotifyToken = null) {
  const headers = { "Content-Type": "application/json" };
  if (spotifyToken) headers["X-Spotify-Token"] = spotifyToken;

  const res = await fetch("/api/recommend/home", {
    method: "POST",
    headers,
    body: JSON.stringify(payload || {}),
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

export async function resolveYouTubeMatch(title, artist = "", duration = 0, signal = undefined) {
  const params = new URLSearchParams({ title });
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));

  const res = await fetch(`/api/resolve?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Could not resolve audio (${res.status})`);
  }
  return res.json();
}

export async function prepareTrack(
  { videoId = "", title = "", artist = "", duration = 0, quality = "high" },
  signal = undefined
) {
  const params = new URLSearchParams({ quality });
  if (videoId) params.set("id", videoId);
  if (title) params.set("title", title);
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));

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

export function getStreamUrl(videoId, quality = "high") {
  return `/api/stream?id=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`;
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
  if (imgEl.dataset.requestedSrc === nextSrc && imgEl.src) return;
  imgEl.dataset.requestedSrc = nextSrc;
  imgEl.dataset.fallbackUsed = "0";
  imgEl.onerror = () => {
    if (imgEl.dataset.fallbackUsed !== "1" && fallback && imgEl.src !== fallback) {
      imgEl.dataset.fallbackUsed = "1";
      imgEl.src = fallback;
    }
  };
  imgEl.onload = () => {
    if (
      imgEl.naturalWidth <= 120 &&
      imgEl.dataset.fallbackUsed !== "1" &&
      fallback &&
      imgEl.src !== fallback
    ) {
      imgEl.dataset.fallbackUsed = "1";
      imgEl.src = fallback;
    }
  };
  imgEl.src = nextSrc;
}
