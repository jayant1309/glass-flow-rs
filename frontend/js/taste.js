/**
 * Local Spotify-style Taste Profile Engine (persisted in localStorage).
 * Learns implicitly from completions & early skips, plus explicit Likes,
 * "Less like this" dislikes, searches, queue adds, and starter artist seeds.
 */

const TASTE_STORAGE_KEY = "glass_taste_v1";
const HALF_LIFE_DAYS = 14;
const MS_PER_DAY = 86_400_000;
const COOLDOWN_TTL_MS = 18 * 3_600_000;
const MIN_DAYPART_PLAYS = 5;
const MIN_PAIR_COUNT = 2;

let lastCompletedArtistKey = "";
let lastCompletedArtistMs = 0;
let lyricsLoggedTrackKey = "";

function currentDaypart(nowMs = Date.now()) {
  const h = new Date(nowMs).getHours();
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 17) return "afternoon";
  if (h >= 17 && h < 22) return "evening";
  return "night";
}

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
    dayparts: { morning: {}, afternoon: {}, evening: {}, night: {} },
    artistPairs: {},
    shownCooldown: {},
    discoveryStats: { emaCompletion: 0.5, samples: 0 },
  };
}

let profile = loadProfile();

function normalizeStoredTasteTrack(fallbackKey, raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || "").trim();
  const artist = String(raw.artist || "").trim();
  const key =
    typeof raw.key === "string" && raw.key.trim()
      ? raw.key.trim()
      : title
        ? normKey(title, artist)
        : String(fallbackKey || "").trim();
  if (!key) return null;
  return {
    ...raw,
    key,
    title,
    artist,
    id: raw.id || null,
    duration: Number.isFinite(Number(raw.duration)) ? Math.round(Number(raw.duration)) : 0,
    score: Number.isFinite(Number(raw.score)) ? Number(raw.score) : 0,
    plays: Number.isFinite(Number(raw.plays)) ? Number(raw.plays) : 0,
    completions: Number.isFinite(Number(raw.completions)) ? Number(raw.completions) : 0,
    skips: Number.isFinite(Number(raw.skips)) ? Number(raw.skips) : 0,
    liked: Boolean(raw.liked),
    disliked: Boolean(raw.disliked),
    lastPlayedMs: Number.isFinite(Number(raw.lastPlayedMs)) ? Number(raw.lastPlayedMs) : 0,
  };
}

function normalizeStoredRecentPlay(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || "").trim();
  const artist = String(raw.artist || "").trim();
  const key =
    typeof raw.key === "string" && raw.key.trim()
      ? raw.key.trim()
      : title
        ? normKey(title, artist)
        : "";
  if (!key && !title) return null;
  return {
    ...raw,
    key,
    title,
    artist,
    id: raw.id || null,
    duration: Number.isFinite(Number(raw.duration)) ? Math.round(Number(raw.duration)) : 0,
    plays: Number.isFinite(Number(raw.plays)) ? Number(raw.plays) : 1,
    ts: Number.isFinite(Number(raw.ts)) ? Number(raw.ts) : 0,
  };
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(TASTE_STORAGE_KEY);
    if (!raw) return emptyProfile();
    const parsed = JSON.parse(raw);
    const dp = parsed.dayparts && typeof parsed.dayparts === "object" ? parsed.dayparts : {};
    const tracks = {};
    if (parsed.tracks && typeof parsed.tracks === "object") {
      for (const [k, v] of Object.entries(parsed.tracks)) {
        const clean = normalizeStoredTasteTrack(k, v);
        if (clean) tracks[clean.key] = clean;
      }
    }
    const recentPlays = Array.isArray(parsed.recentPlays)
      ? parsed.recentPlays.map(normalizeStoredRecentPlay).filter(Boolean)
      : [];
    return {
      artists: parsed.artists && typeof parsed.artists === "object" ? parsed.artists : {},
      tracks,
      recentPlays,
      starterSeeds: Array.isArray(parsed.starterSeeds) ? parsed.starterSeeds : [],
      dayparts: {
        morning: dp.morning && typeof dp.morning === "object" ? dp.morning : {},
        afternoon: dp.afternoon && typeof dp.afternoon === "object" ? dp.afternoon : {},
        evening: dp.evening && typeof dp.evening === "object" ? dp.evening : {},
        night: dp.night && typeof dp.night === "object" ? dp.night : {},
      },
      artistPairs: parsed.artistPairs && typeof parsed.artistPairs === "object" ? parsed.artistPairs : {},
      shownCooldown: parsed.shownCooldown && typeof parsed.shownCooldown === "object" ? parsed.shownCooldown : {},
      discoveryStats:
        parsed.discoveryStats && typeof parsed.discoveryStats === "object"
          ? {
              emaCompletion: Number.isFinite(parsed.discoveryStats.emaCompletion)
                ? parsed.discoveryStats.emaCompletion
                : 0.5,
              samples: Number(parsed.discoveryStats.samples) || 0,
            }
          : { emaCompletion: 0.5, samples: 0 },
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

    const pairEntries = Object.entries(profile.artistPairs);
    if (pairEntries.length > 140) {
      pairEntries.sort((a, b) => (b[1].count || 0) - (a[1].count || 0) || (b[1].lastMs || 0) - (a[1].lastMs || 0));
      profile.artistPairs = Object.fromEntries(pairEntries.slice(0, 120));
    }

    const nowMs = Date.now();
    const coolEntries = Object.entries(profile.shownCooldown).filter(
      ([, ts]) => nowMs - Number(ts) < COOLDOWN_TTL_MS
    );
    if (coolEntries.length > 100) {
      coolEntries.sort((a, b) => Number(b[1]) - Number(a[1]));
      profile.shownCooldown = Object.fromEntries(coolEntries.slice(0, 100));
    } else {
      profile.shownCooldown = Object.fromEntries(coolEntries);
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
  const prevPlayedMs = profile.tracks[normKey(track.title, track.artist)]?.lastPlayedMs || 0;
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  const artKey = normArtist(track.artist);
  if (!tr) return false;

  const dur = durationSec > 0 ? durationSec : track.duration || 0;
  const ratio = dur > 0 ? Math.max(0, Math.min(1, listenedSec / dur)) : listenedSec >= 90 ? 1 : listenedSec / 180;
  const isReplay24h = prevPlayedMs > 0 && nowMs - prevPlayedMs > 15_000 && nowMs - prevPlayedMs < MS_PER_DAY;
  const isCompleted = listenedSec >= 90 || (dur > 0 && ratio >= 0.65);
  const isEarlySkip = manualSkip && listenedSec < 18 && (dur === 0 || ratio < 0.2);

  tr.plays += 1;
  if (art) art.plays += 1;
  pushRecentPlay(track, nowMs);

  let changedTaste = false;
  if (isCompleted) {
    tr.completions += 1;
    const replayBonus = isReplay24h ? 1.2 : 0;
    const gain = 2.2 + ratio * 1.8 + replayBonus;
    tr.score += gain;
    if (art) {
      art.completions += 1;
      art.score += 1.8 + ratio * 1.5 + replayBonus * 0.6;
    }
    if (artKey && artKey !== "unknown artist") {
      const dp = currentDaypart(nowMs);
      profile.dayparts[dp][artKey] = (profile.dayparts[dp][artKey] || 0) + 1;
      // Record session co-listen edge only when two different artists complete within 45 min
      if (
        lastCompletedArtistKey &&
        lastCompletedArtistKey !== artKey &&
        nowMs - lastCompletedArtistMs < 45 * 60_000
      ) {
        const pairKey = `${lastCompletedArtistKey}|${artKey}`;
        const prev = profile.artistPairs[pairKey];
        profile.artistPairs[pairKey] = {
          count: (prev?.count || 0) + 1,
          lastMs: nowMs,
        };
      }
      lastCompletedArtistKey = artKey;
      lastCompletedArtistMs = nowMs;
    }
    changedTaste = true;
  } else if (listenedSec >= 25 || (dur > 0 && ratio >= 0.3)) {
    const partialGain = 0.6 + ratio * 1.4;
    tr.score += partialGain;
    if (art) art.score += partialGain * 0.85;
    changedTaste = true;
  } else if (isEarlySkip) {
    tr.skips += 1;
    // Context guard: one accidental skip stays gentle; repeated skips ramp down strongly
    const penalty = tr.skips >= 2 ? 2.8 : 0.9;
    tr.score -= penalty;
    if (art) {
      art.skips += 1;
      art.score -= tr.skips >= 2 ? 0.85 : 0.25;
    }
    changedTaste = true;
  }

  // Smooth bounded EMA for discovery completion rate (only drives ratio after >= 8 samples)
  const reason = String(track.reason || "");
  if (reason.startsWith("Similar to") || reason === "Matches your taste") {
    if (isCompleted || isEarlySkip) {
      const obs = isCompleted ? 1.0 : 0.0;
      const ds = profile.discoveryStats;
      ds.emaCompletion = ds.samples === 0 ? obs : ds.emaCompletion * 0.85 + obs * 0.15;
      ds.samples = Math.min(200, ds.samples + 1);
    }
  }

  saveProfile();
  return changedTaste;
}

export function recordLyricsOpen(track) {
  if (!track || !track.title) return;
  const key = normKey(track.title, track.artist);
  if (key.startsWith("|") || key === lyricsLoggedTrackKey) return;
  lyricsLoggedTrackKey = key;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (tr) tr.score += 0.8;
  if (art) art.score += 0.4;
  saveProfile();
}

export function recordPlaylistAdd(track) {
  if (!track || !track.title) return;
  const nowMs = Date.now();
  const tr = ensureTrack(track, nowMs);
  const art = ensureArtist(track.artist, nowMs);
  if (tr) tr.score += 2.2;
  if (art) art.score += 1.5;
  saveProfile();
}

export function recordShownTracks(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return;
  const nowMs = Date.now();
  for (const t of tracks.slice(0, 28)) {
    if (!t || !t.title) continue;
    const key = normKey(t.title, t.artist);
    if (!key.startsWith("|")) {
      profile.shownCooldown[key] = nowMs;
    }
  }
  saveProfile();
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
    if (!rec || typeof rec !== "object") continue;
    const score = Number.isFinite(Number(rec.score)) ? Number(rec.score) : 0;
    const decayed = score * decayFactor(rec.lastPlayedMs, nowMs);
    if (decayed < -1.5 || (rec.dislikes >= 2 && rec.likes === 0)) {
      if (rec.name) dislikedArtists.push(String(rec.name));
      artistMap.delete(key);
      continue;
    }
    if (decayed > 0.4 && rec.name) {
      const prev = artistMap.get(key);
      artistMap.set(key, {
        name: String(rec.name),
        weight: (prev ? prev.weight : 0) + decayed,
      });
    }
  }

  const artistSeeds = Array.from(artistMap.values())
    .filter((a) => a && typeof a.name === "string" && Number.isFinite(a.weight))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 10);

  const dislikedKeys = [];
  const positiveTracks = [];
  for (const tr of Object.values(profile.tracks)) {
    if (!tr || typeof tr !== "object") continue;
    const trKey =
      typeof tr.key === "string" && tr.key.trim()
        ? tr.key.trim()
        : tr.title
          ? normKey(tr.title, tr.artist)
          : "";
    if (!trKey) continue;
    if (tr.disliked || (tr.skips >= 2 && tr.completions === 0 && !tr.liked)) {
      dislikedKeys.push(trKey);
      continue;
    }
    const score = Number.isFinite(Number(tr.score)) ? Number(tr.score) : 0;
    const decayed = score * decayFactor(tr.lastPlayedMs, nowMs);
    if (tr.liked || decayed >= 2.0) {
      const weight = decayed + (tr.liked ? 5.0 : 0);
      positiveTracks.push({
        id: tr.id || null,
        title: String(tr.title || ""),
        artist: String(tr.artist || ""),
        duration: Number.isFinite(Number(tr.duration)) ? Math.round(Number(tr.duration)) : 0,
        weight: Number.isFinite(weight) ? weight : 1.0,
      });
    }
  }

  positiveTracks.sort((a, b) => b.weight - a.weight);

  // Pick best track for each top artistSeed first so YTM radio spans ALL of the user's top moods
  // (prevents one big playlist from crowding out other favorite artists).
  const bestByArtist = new Map();
  for (const pt of positiveTracks) {
    const ak = normArtist(pt.artist);
    if (ak && !bestByArtist.has(ak)) {
      bestByArtist.set(ak, pt);
    }
  }
  const diverseTrackSeeds = [];
  const seenSeedArtists = new Set();
  for (const aSeed of artistSeeds) {
    const ak = normArtist(aSeed.name);
    const match = ak ? bestByArtist.get(ak) : null;
    if (match && !seenSeedArtists.has(ak)) {
      seenSeedArtists.add(ak);
      diverseTrackSeeds.push(match);
      if (diverseTrackSeeds.length >= 8) break;
    }
  }
  if (diverseTrackSeeds.length < 8) {
    for (const pt of positiveTracks) {
      const ak = normArtist(pt.artist);
      if (ak && !seenSeedArtists.has(ak)) {
        seenSeedArtists.add(ak);
        diverseTrackSeeds.push(pt);
        if (diverseTrackSeeds.length >= 8) break;
      }
    }
  }

  return {
    artistSeeds,
    trackSeeds: diverseTrackSeeds,
    dislikedKeys,
    dislikedArtists,
  };
}

function collectSoftBoostArtists(nowMs, dislikedSet) {
  const boosts = new Map();

  // 1) Time-of-day soft affinity (active only after >= MIN_DAYPART_PLAYS in current bucket)
  const dp = currentDaypart(nowMs);
  const bucket = profile.dayparts[dp] || {};
  const totalBucketPlays = Object.values(bucket).reduce((sum, n) => sum + (Number(n) || 0), 0);
  if (totalBucketPlays >= MIN_DAYPART_PLAYS) {
    for (const [artKey, count] of Object.entries(bucket)) {
      if (dislikedSet.has(artKey) || !profile.artists[artKey]) continue;
      const frac = Number(count) / totalBucketPlays;
      if (frac >= 0.12) {
        boosts.set(artKey, Math.min(2.2, 0.8 + frac * 3.0));
      }
    }
  }

  // 2) Session co-listen transitions (only strong pairs with count >= MIN_PAIR_COUNT)
  const anchor = lastCompletedArtistKey || normArtist(profile.recentPlays[0]?.artist || "");
  if (anchor) {
    for (const [pairKey, rec] of Object.entries(profile.artistPairs)) {
      if (!pairKey.startsWith(`${anchor}|`)) continue;
      const cnt = Number(rec?.count) || 0;
      if (cnt < MIN_PAIR_COUNT) continue;
      const targetKey = pairKey.slice(anchor.length + 1);
      if (!targetKey || dislikedSet.has(targetKey)) continue;
      const prev = boosts.get(targetKey) || 0;
      boosts.set(targetKey, Math.min(3.8, prev + Math.min(2.5, 0.9 + cnt * 0.45)));
    }
  }

  return Array.from(boosts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([key, weight]) => ({
      name: profile.artists[key]?.name || key,
      weight: Number(weight.toFixed(2)),
    }));
}

export function buildHomeTastePayload(savedPlaylists = [], refreshSeed = 0) {
  const nowMs = Date.now();
  const { artistSeeds, trackSeeds, dislikedKeys, dislikedArtists } = collectTasteSeeds(nowMs);
  const recentKeys = profile.recentPlays
    .slice(0, 40)
    .map((r) => (r && typeof r.key === "string" && r.key.trim() ? r.key.trim() : r?.title ? normKey(r.title, r.artist) : ""))
    .filter(Boolean);
  const likedKeys = Object.values(profile.tracks)
    .filter((t) => t && t.liked)
    .map((t) => (typeof t.key === "string" && t.key.trim() ? t.key.trim() : t.title ? normKey(t.title, t.artist) : ""))
    .filter(Boolean)
    .slice(0, 260);
  const dislikedArtistSet = new Set(dislikedArtists.map((a) => normArtist(a)));
  const boostArtists = collectSoftBoostArtists(nowMs, dislikedArtistSet);
  const cooldownKeys = Object.entries(profile.shownCooldown)
    .filter(([, ts]) => nowMs - Number(ts) < COOLDOWN_TTL_MS)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 80)
    .map(([key]) => key);

  // Bounded smooth discovery ratio (0.22–0.42), stays at 0.35 until >= 8 discovery observations
  const ds = profile.discoveryStats;
  const discoveryRatio =
    ds && ds.samples >= 8
      ? Number(Math.max(0.22, Math.min(0.42, 0.22 + ds.emaCompletion * 0.2)).toFixed(2))
      : 0.35;

  return {
    artistSeeds,
    trackSeeds,
    recentKeys,
    likedKeys,
    cooldownKeys,
    boostArtists,
    discoveryRatio,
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
