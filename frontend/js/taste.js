/**
 * Local Spotify-style Taste Profile Engine (persisted in localStorage).
 * Learns implicitly from completions & early skips, plus explicit Likes,
 * "Less like this" dislikes, searches, queue adds, and starter artist seeds.
 */

const TASTE_STORAGE_KEY = "glass_taste_v1";
const HALF_LIFE_DAYS = 14;
const MS_PER_DAY = 86_400_000;

export const STARTER_ARTIST_SEEDS = [
  "The Weeknd",
  "SZA",
  "Kendrick Lamar",
  "Tame Impala",
  "Arijit Singh",
  "Fred again..",
  "Frank Ocean",
  "Arctic Monkeys",
  "Billie Eilish",
  "Daft Punk",
  "Lana Del Rey",
  "Drake",
];

function emptyProfile() {
  return {
    artists: {},
    tracks: {},
    recentPlays: [],
    starterSeeds: [],
  };
}

let profile = loadProfile();

function loadProfile() {
  try {
    const raw = localStorage.getItem(TASTE_STORAGE_KEY);
    if (!raw) return emptyProfile();
    const parsed = JSON.parse(raw);
    return {
      artists: parsed.artists && typeof parsed.artists === "object" ? parsed.artists : {},
      tracks: parsed.tracks && typeof parsed.tracks === "object" ? parsed.tracks : {},
      recentPlays: Array.isArray(parsed.recentPlays) ? parsed.recentPlays : [],
      starterSeeds: Array.isArray(parsed.starterSeeds) ? parsed.starterSeeds : [],
    };
  } catch {
    return emptyProfile();
  }
}

function saveProfile() {
  try {
    // Keep storage lean
    const trackEntries = Object.entries(profile.tracks);
    if (trackEntries.length > 260) {
      trackEntries.sort((a, b) => {
        const keepA = a[1].liked || a[1].disliked ? 1 : 0;
        const keepB = b[1].liked || b[1].disliked ? 1 : 0;
        if (keepA !== keepB) return keepB - keepA;
        return (b[1].lastPlayedMs || 0) - (a[1].lastPlayedMs || 0);
      });
      profile.tracks = Object.fromEntries(trackEntries.slice(0, 220));
    }

    const artistEntries = Object.entries(profile.artists);
    if (artistEntries.length > 160) {
      artistEntries.sort((a, b) => (b[1].lastPlayedMs || 0) - (a[1].lastPlayedMs || 0));
      profile.artists = Object.fromEntries(artistEntries.slice(0, 140));
    }

    if (profile.recentPlays.length > 60) {
      profile.recentPlays = profile.recentPlays.slice(0, 60);
    }

    localStorage.setItem(TASTE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

export function normArtist(artist) {
  const first = String(artist || "")
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)[0] || "";
  return first
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function primaryArtistDisplay(artist) {
  const first = String(artist || "")
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)[0] || "";
  return first.trim() || String(artist || "").trim();
}

export function normKey(title, artist) {
  const stripped = String(title || "")
    .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${stripped}|${normArtist(artist)}`;
}

function decayFactor(lastMs, nowMs) {
  if (!lastMs) return 0.7;
  const ageDays = Math.max(0, (nowMs - lastMs) / MS_PER_DAY);
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

function ensureArtist(artistName, nowMs) {
  const key = normArtist(artistName);
  if (!key || key === "unknown artist") return null;
  if (!profile.artists[key]) {
    profile.artists[key] = {
      name: primaryArtistDisplay(artistName),
      score: 0,
      plays: 0,
      completions: 0,
      skips: 0,
      likes: 0,
      dislikes: 0,
      lastPlayedMs: nowMs,
    };
  } else {
    profile.artists[key].lastPlayedMs = nowMs;
  }
  return profile.artists[key];
}

function ensureTrack(track, nowMs) {
  const key = normKey(track.title, track.artist);
  if (key.startsWith("|")) return null;
  if (!profile.tracks[key]) {
    profile.tracks[key] = {
      key,
      id: track.id || null,
      title: track.title || "",
      artist: track.artist || "",
      duration: track.duration || 0,
      thumbnail: track.thumbnail || "",
      thumbnailFallback: track.thumbnailFallback || track.thumbnail || "",
      source: track.source || "youtube",
      score: 0,
      plays: 0,
      completions: 0,
      skips: 0,
      liked: false,
      disliked: false,
      lastPlayedMs: nowMs,
    };
  } else {
    const rec = profile.tracks[key];
    if (!rec.id && track.id) rec.id = track.id;
    if (!rec.duration && track.duration) rec.duration = track.duration;
    if (track.thumbnail) rec.thumbnail = track.thumbnail;
    if (track.thumbnailFallback) rec.thumbnailFallback = track.thumbnailFallback;
    rec.lastPlayedMs = nowMs;
  }
  return profile.tracks[key];
}

function pushRecentPlay(track, nowMs) {
  const key = normKey(track.title, track.artist);
  if (key.startsWith("|")) return;
  const existing = profile.recentPlays.find((r) => r.key === key);
  profile.recentPlays = profile.recentPlays.filter((r) => r.key !== key);
  profile.recentPlays.unshift({
    key,
    id: track.id || existing?.id || null,
    title: track.title || "",
    artist: track.artist || "",
    duration: track.duration || existing?.duration || 0,
    thumbnail: track.thumbnail || existing?.thumbnail || "",
    thumbnailFallback: track.thumbnailFallback || existing?.thumbnailFallback || track.thumbnail || "",
    source: track.source || existing?.source || "youtube",
    plays: (existing?.plays || 0) + 1,
    ts: nowMs,
  });
  if (profile.recentPlays.length > 60) {
    profile.recentPlays.length = 60;
  }
}

export function recordTrackStart(track) {
  if (!track || !track.title) return;
  const nowMs = Date.now();
  ensureTrack(track, nowMs);
  pushRecentPlay(track, nowMs);
  saveProfile();
}

export function recordListenOutcome(track, listenedSec, durationSec, manualSkip = false) {
  if (!track || !track.title) return false;
  if (listenedSec < 2 && !manualSkip) return false;

  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (!tr) return false;

  const dur = durationSec > 0 ? durationSec : track.duration || 0;
  const ratio = dur > 0 ? listenedSec / dur : 0;

  tr.plays += 1;
  if (art) art.plays += 1;
  pushRecentPlay(track, nowMs);

  let changedTaste = false;
  if (listenedSec >= 90 || (dur > 0 && ratio >= 0.65)) {
    tr.completions += 1;
    tr.score += 3.5;
    if (art) {
      art.completions += 1;
      art.score += 3.0;
    }
    changedTaste = true;
  } else if (listenedSec >= 25 || (dur > 0 && ratio >= 0.3)) {
    tr.score += 1.2;
    if (art) art.score += 1.2;
    changedTaste = true;
  } else if (manualSkip && listenedSec < 18 && (dur === 0 || ratio < 0.2)) {
    tr.skips += 1;
    tr.score -= 2.8;
    if (art) {
      art.skips += 1;
      art.score -= 0.8;
    }
    changedTaste = true;
  }

  saveProfile();
  return changedTaste;
}

export function recordSearchPlay(track) {
  if (!track || !track.title) return;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (tr) {
    tr.score += 2.5;
    tr.disliked = false;
  }
  if (art) art.score += 2.0;
  pushRecentPlay(track, nowMs);
  saveProfile();
}

export function recordQueueAdd(track) {
  if (!track || !track.title) return;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (tr) tr.score += 1.8;
  if (art) art.score += 1.4;
  saveProfile();
}

export function isTrackLiked(track) {
  if (!track || !track.title) return false;
  const key = normKey(track.title, track.artist);
  return Boolean(profile.tracks[key]?.liked);
}

export function toggleLikeTrack(track) {
  if (!track || !track.title) return false;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (!tr) return false;

  const nextLiked = !tr.liked;
  tr.liked = nextLiked;
  if (nextLiked) {
    tr.disliked = false;
    tr.score += 8.0;
    if (art) {
      art.likes += 1;
      art.score += 5.0;
    }
  } else {
    tr.score = Math.max(0, tr.score - 5.0);
    if (art) {
      art.likes = Math.max(0, art.likes - 1);
      art.score -= 2.5;
    }
  }
  saveProfile();
  return nextLiked;
}

export function dislikeTrack(track) {
  if (!track || !track.title) return;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (tr) {
    tr.disliked = true;
    tr.liked = false;
    tr.score = -20.0;
  }
  if (art) {
    art.dislikes += 1;
    art.score -= 3.5;
  }
  saveProfile();
}

export function getStarterSeeds() {
  return profile.starterSeeds.slice();
}

export function toggleStarterSeed(artistName) {
  const clean = String(artistName || "").trim();
  if (!clean) return false;
  const targetNorm = normArtist(clean);
  const exists = profile.starterSeeds.some((a) => normArtist(a) === targetNorm);
  if (exists) {
    profile.starterSeeds = profile.starterSeeds.filter((a) => normArtist(a) !== targetNorm);
  } else {
    profile.starterSeeds.push(clean);
  }
  saveProfile();
  return !exists;
}

export function hasTasteProfile() {
  if (profile.starterSeeds.length > 0) return true;
  if (Object.values(profile.tracks).some((t) => t.liked || t.completions > 0 || t.score >= 1.5)) {
    return true;
  }
  return Object.values(profile.artists).some((a) => a.score >= 1.2);
}

function collectTasteSeeds(nowMs) {
  const artistMap = new Map();

  for (const seed of profile.starterSeeds) {
    const key = normArtist(seed);
    if (!key) continue;
    artistMap.set(key, { name: seed, weight: 4.5 });
  }

  const dislikedArtists = [];
  for (const [key, rec] of Object.entries(profile.artists)) {
    const decayed = rec.score * decayFactor(rec.lastPlayedMs, nowMs);
    if (decayed < -1.5 || (rec.dislikes >= 2 && rec.likes === 0)) {
      dislikedArtists.push(rec.name);
      artistMap.delete(key);
      continue;
    }
    if (decayed > 0.4) {
      const prev = artistMap.get(key);
      artistMap.set(key, {
        name: rec.name,
        weight: (prev ? prev.weight : 0) + decayed,
      });
    }
  }

  const artistSeeds = Array.from(artistMap.values())
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 10);

  const dislikedKeys = [];
  const positiveTracks = [];
  for (const tr of Object.values(profile.tracks)) {
    if (tr.disliked || (tr.skips >= 2 && tr.completions === 0 && !tr.liked)) {
      dislikedKeys.push(tr.key);
      continue;
    }
    const decayed = tr.score * decayFactor(tr.lastPlayedMs, nowMs);
    if (tr.liked || decayed >= 2.0) {
      positiveTracks.push({
        id: tr.id || null,
        title: tr.title,
        artist: tr.artist,
        duration: tr.duration || 0,
        weight: decayed + (tr.liked ? 5.0 : 0),
      });
    }
  }

  positiveTracks.sort((a, b) => b.weight - a.weight);

  return {
    artistSeeds,
    trackSeeds: positiveTracks.slice(0, 6),
    dislikedKeys,
    dislikedArtists,
  };
}

export function buildHomeTastePayload(savedPlaylists = [], refreshSeed = 0) {
  const nowMs = Date.now();
  const { artistSeeds, trackSeeds, dislikedKeys, dislikedArtists } = collectTasteSeeds(nowMs);
  const recentKeys = profile.recentPlays.slice(0, 40).map((r) => r.key);

  return {
    artistSeeds,
    trackSeeds,
    recentKeys,
    dislikedKeys,
    dislikedArtists,
    savedPlaylists,
    refreshSeed,
  };
}

export function buildRadioPayload(currentTrack, excludeIds = [], excludeKeys = [], limit = 25) {
  const nowMs = Date.now();
  const { artistSeeds, dislikedKeys, dislikedArtists } = collectTasteSeeds(nowMs);

  const recentTracks = profile.recentPlays.slice(0, 5).map((r) => ({
    id: r.id || null,
    title: r.title,
    artist: r.artist,
    duration: r.duration || 0,
    weight: 1.0,
  }));

  return {
    currentTrack: {
      id: currentTrack.id || null,
      title: currentTrack.title || "",
      artist: currentTrack.artist || "",
      duration: currentTrack.duration || 0,
      weight: 2.0,
    },
    recentTracks,
    likedArtists: artistSeeds.slice(0, 8),
    dislikedKeys,
    dislikedArtists,
    excludeIds: excludeIds.slice(-80),
    excludeKeys: excludeKeys.slice(-80),
    limit,
  };
}

export function getLikedTracks() {
  return Object.values(profile.tracks)
    .filter((t) => t.liked && t.title)
    .sort((a, b) => (b.lastPlayedMs || 0) - (a.lastPlayedMs || 0))
    .map((t) => ({
      id: t.id || null,
      title: t.title,
      artist: t.artist,
      duration: t.duration || 0,
      thumbnail: t.thumbnail || (t.id ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : ""),
      thumbnailFallback:
        t.thumbnailFallback || t.thumbnail || (t.id ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : ""),
      artHydrated: Boolean(t.thumbnail),
      source: t.source || "youtube",
      lastPlayedMs: t.lastPlayedMs || 0,
    }));
}

export function getRecentPlays() {
  return profile.recentPlays
    .filter((r) => r && r.title)
    .map((r) => ({
      id: r.id || null,
      title: r.title,
      artist: r.artist,
      duration: r.duration || 0,
      thumbnail: r.thumbnail || (r.id ? `https://i.ytimg.com/vi/${r.id}/hqdefault.jpg` : ""),
      thumbnailFallback:
        r.thumbnailFallback || r.thumbnail || (r.id ? `https://i.ytimg.com/vi/${r.id}/hqdefault.jpg` : ""),
      artHydrated: Boolean(r.thumbnail),
      source: r.source || "youtube",
      plays: r.plays || 1,
      ts: r.ts || 0,
    }));
}

export function getTopArtists() {
  return Object.values(profile.artists)
    .filter((a) => a && a.name && (a.plays > 0 || a.likes > 0 || a.score > 0))
    .sort((a, b) => (b.score || 0) - (a.score || 0) || (b.plays || 0) - (a.plays || 0))
    .slice(0, 40)
    .map((a) => ({
      name: a.name,
      plays: a.plays || 0,
      likes: a.likes || 0,
      score: a.score || 0,
    }));
}

export function getDislikedTracks() {
  return Object.values(profile.tracks)
    .filter((t) => t.disliked && t.title)
    .sort((a, b) => (b.lastPlayedMs || 0) - (a.lastPlayedMs || 0))
    .map((t) => ({
      key: t.key,
      title: t.title,
      artist: t.artist,
      thumbnail: t.thumbnail || (t.id ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : ""),
    }));
}

export function undislikeTrack(key) {
  if (!key || !profile.tracks[key]) return false;
  profile.tracks[key].disliked = false;
  profile.tracks[key].score = Math.max(0, profile.tracks[key].score);
  saveProfile();
  return true;
}

export function clearRecentPlays() {
  profile.recentPlays = [];
  saveProfile();
}

export function resetTasteProfile() {
  profile = emptyProfile();
  saveProfile();
}

export function getTasteStats() {
  const tracks = Object.values(profile.tracks);
  const artists = Object.values(profile.artists);
  return {
    likedCount: tracks.filter((t) => t.liked).length,
    dislikedCount: tracks.filter((t) => t.disliked).length,
    recentCount: profile.recentPlays.length,
    artistCount: artists.filter((a) => a.plays > 0 || a.likes > 0).length,
    totalPlays: tracks.reduce((sum, t) => sum + (t.plays || 0), 0),
  };
}
