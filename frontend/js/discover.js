/**
 * Glass Flow — Discover Module (Apple Music Liquid Glass — Pure Gallery Rhythm)
 * Handles:
 *  - "Top Picks for You" Apple Music Liquid Glass Feature Cards (artwork-tinted frosted footer)
 *  - Unified Top-Bar Live Search Dropdown (Artists + Albums + Songs)
 *  - Borderless Art-First Album Cards & Circular Artist Cards (keyboard accessible)
 *  - Dedicated Search Page (All | Songs | Albums | Artists + Top Result + Recent + Categories)
 *  - Clean Gallery Artist Profile (Circular portrait, Horizontal Latest Release card, 2-col Top Songs)
 *  - Album Footer "More by Artist" shelf
 *  - Contextual Right Glass "Album Peek" Drawer
 */

import {
  applyThumbWithFallback,
  fetchArtistDetail,
  fetchDeezerAlbum,
  formatTime,
  searchAll,
} from "./api.js";
import {
  applyDetailHeaderTint,
  bindDetailHeaderScroll,
  clearDetailHeaderTint,
  closeDetailOverlay,
  openDetailOverlay,
  setDetailHeaderScrollProgress,
} from "./artworkAccent.js";
import {
  clearRecentSearches,
  getRecentSearches,
  isAlbumSaved,
  isArtistFollowed,
  pushRecentSearch,
  removeRecentSearch,
  toggleFollowArtist,
  toggleSaveAlbum,
} from "./settings.js";

export const GENRE_PRESETS = [
  { label: "Hip-Hop", query: "hip hop", tint: "rgba(217, 155, 102, 0.24)" },
  { label: "R&B & Soul", query: "r&b soul", tint: "rgba(202, 118, 134, 0.24)" },
  { label: "Indie & Alt", query: "indie alternative", tint: "rgba(92, 168, 138, 0.24)" },
  { label: "Electronic", query: "electronic house", tint: "rgba(96, 156, 206, 0.24)" },
  { label: "Pop", query: "pop hits", tint: "rgba(170, 132, 204, 0.24)" },
  { label: "Rock", query: "rock classics", tint: "rgba(196, 112, 108, 0.22)" },
  { label: "Lo-Fi", query: "lofi chill beats", tint: "rgba(130, 146, 198, 0.22)" },
  { label: "Bollywood", query: "bollywood hits", tint: "rgba(204, 178, 102, 0.22)" },
  { label: "Late Night", query: "late night vibes", tint: "rgba(136, 148, 166, 0.24)" },
  { label: "Synthwave", query: "synthwave retrowave", tint: "rgba(186, 118, 196, 0.22)" },
];

export function bindCardKeyboard(el, handler) {
  if (!el || typeof handler !== "function") return;
  el.addEventListener("keydown", (e) => {
    if (e.target !== el) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handler(e);
    }
  });
}

export function primaryArtistName(artist) {
  const first = String(artist || "").split(
    /\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i
  )[0];
  return (first || String(artist || "")).trim();
}

export function formatAlbumMeta(alb) {
  return [alb?.year, alb?.artist].filter(Boolean).join(" · ");
}

export function createAlbumCard(
  alb,
  { onOpen = null, onPlay = null, onPeek = null, onArtistClick = null, extraAction = null } = {}
) {
  const card = document.createElement("article");
  card.className = "mono-album-card is-borderless";
  card.tabIndex = 0;

  const artWrap = document.createElement("div");
  artWrap.className = "mono-album-art-wrap";

  const img = document.createElement("img");
  img.className = "mono-album-art";
  img.alt = alb.title || "Album";
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  applyThumbWithFallback(img, alb.cover, alb.cover);
  artWrap.appendChild(img);

  if (onPeek) {
    const peekBtn = document.createElement("button");
    peekBtn.type = "button";
    peekBtn.className = "album-card-peek";
    peekBtn.title = "Quick peek tracklist";
    peekBtn.setAttribute("aria-label", `Quick peek ${alb.title}`);
    peekBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
    peekBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onPeek(alb);
    });
    artWrap.appendChild(peekBtn);
  }

  if (extraAction) {
    artWrap.appendChild(extraAction);
  }

  if (onPlay) {
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "playlist-card-play";
    playBtn.setAttribute("aria-label", `Play ${alb.title}`);
    playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onPlay(alb);
    });
    artWrap.appendChild(playBtn);
  }

  const title = document.createElement("div");
  title.className = "mono-album-title";
  title.textContent = alb.title || "Untitled Album";

  const sub = document.createElement("div");
  sub.className = "mono-album-sub";
  if (alb.year) {
    const yearSpan = document.createElement("span");
    yearSpan.textContent = `${alb.year} · `;
    sub.appendChild(yearSpan);
  }
  if (alb.artist) {
    if (onArtistClick) {
      const aBtn = document.createElement("button");
      aBtn.type = "button";
      aBtn.className = "artist-link";
      aBtn.textContent = alb.artist;
      aBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onArtistClick({ id: alb.artistId || "", name: alb.artist, picture: alb.cover || "" });
      });
      sub.appendChild(aBtn);
    } else {
      sub.appendChild(document.createTextNode(alb.artist));
    }
  }

  card.appendChild(artWrap);
  card.appendChild(title);
  card.appendChild(sub);

  if (onOpen) {
    card.addEventListener("click", () => onOpen(alb));
    bindCardKeyboard(card, () => onOpen(alb));
  }
  return card;
}

export function createArtistCircleCard(artist, { onOpen, subtitle = "" } = {}) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "artist-circle-card";

  const avatarWrap = document.createElement("div");
  avatarWrap.className = "artist-circle-wrap";

  if (artist.picture) {
    const img = document.createElement("img");
    img.className = "artist-circle-img";
    img.alt = artist.name || "Artist";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, artist.picture, artist.picture);
    avatarWrap.appendChild(img);
  } else {
    const initials = (artist.name || "A")
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase();
    const ph = document.createElement("span");
    ph.className = "artist-circle-initials";
    ph.textContent = initials || "A";
    avatarWrap.appendChild(ph);
  }

  const name = document.createElement("div");
  name.className = "artist-circle-name";
  name.textContent = artist.name || "Artist";

  const sub = document.createElement("div");
  sub.className = "artist-circle-sub";
  sub.textContent = subtitle || "Artist";

  card.appendChild(avatarWrap);
  card.appendChild(name);
  card.appendChild(sub);

  card.addEventListener("click", () => onOpen?.(artist));
  return card;
}

export function initDiscoverModule(ctx) {
  const ui = {
    homePicksSection: document.getElementById("home-picks-section"),
    homePicksShelf: document.getElementById("home-picks-shelf"),

    homeAlbumsSection: document.getElementById("home-albums-section"),
    homeAlbumsShelf: document.getElementById("home-albums-shelf"),
    btnHomeAlbumsAll: document.getElementById("btn-home-albums-all"),
    homeArtistsSection: document.getElementById("home-artists-section"),
    homeArtistsGrid: document.getElementById("home-artists-grid"),
    btnHomeArtistsSearch: document.getElementById("btn-home-artists-search"),

    searchPageInput: document.getElementById("search-page-input"),
    searchPageClear: document.getElementById("search-page-clear"),
    searchPageTabs: document.getElementById("search-page-tabs"),
    searchIdleView: document.getElementById("search-idle-view"),
    searchRecentSection: document.getElementById("search-recent-section"),
    searchRecentChips: document.getElementById("search-recent-chips"),
    btnSearchRecentClear: document.getElementById("btn-search-recent-clear"),
    searchGenresGrid: document.getElementById("search-genres-grid"),
    searchResultsView: document.getElementById("search-results-view"),
    searchPageLoading: document.getElementById("search-page-loading"),
    searchTopGrid: document.getElementById("search-top-grid"),
    searchTopResultSection: document.getElementById("search-top-result-section"),
    searchTopResult: document.getElementById("search-top-result"),
    searchSongsSection: document.getElementById("search-songs-section"),
    searchSongsCount: document.getElementById("search-songs-count"),
    searchSongsList: document.getElementById("search-songs-list"),
    searchArtistsSection: document.getElementById("search-artists-section"),
    searchArtistsCount: document.getElementById("search-artists-count"),
    searchArtistsGrid: document.getElementById("search-artists-grid"),
    searchAlbumsSection: document.getElementById("search-albums-section"),
    searchAlbumsCount: document.getElementById("search-albums-count"),
    searchAlbumsGrid: document.getElementById("search-albums-grid"),
    searchPageEmpty: document.getElementById("search-page-empty"),

    pdMoreSection: document.getElementById("pd-more-section"),
    pdMoreTitle: document.getElementById("pd-more-title"),
    pdMoreGrid: document.getElementById("pd-more-grid"),
    btnPdMoreArtist: document.getElementById("btn-pd-more-artist"),

    artistDetail: document.getElementById("artist-detail"),
    artistDetailScroll: document.getElementById("artist-detail-scroll"),
    btnArtistBack: document.getElementById("btn-artist-back"),
    artistHeroBackdrop: document.getElementById("artist-hero-backdrop"),
    artistHeroPortrait: document.getElementById("artist-hero-portrait"),
    artistHeroInitials: document.getElementById("artist-hero-initials"),
    artistName: document.getElementById("artist-name"),
    artistStats: document.getElementById("artist-stats"),
    btnArtistPlay: document.getElementById("btn-artist-play"),
    btnArtistRadio: document.getElementById("btn-artist-radio"),
    btnArtistFollow: document.getElementById("btn-artist-follow"),
    artistPopularSection: document.getElementById("artist-popular-section"),
    btnArtistPopularToggle: document.getElementById("btn-artist-popular-toggle"),
    artistPopularList: document.getElementById("artist-popular-list"),
    artistDiscogTabs: document.getElementById("artist-discog-tabs"),
    artistDiscogGrid: document.getElementById("artist-discog-grid"),
    artistRelatedSection: document.getElementById("artist-related-section"),
    artistRelatedGrid: document.getElementById("artist-related-grid"),
    artistFeaturedPanel: document.getElementById("artist-featured-album"),
    artistFeatCover: document.getElementById("artist-feat-cover"),
    artistFeatTitle: document.getElementById("artist-feat-title"),
    artistFeatMeta: document.getElementById("artist-feat-meta"),
    btnArtistFeatPlay: document.getElementById("btn-artist-feat-play"),
    btnArtistFeatOpen: document.getElementById("btn-artist-feat-open"),
    btnArtistFeatSave: document.getElementById("btn-artist-feat-save"),

    peekDrawer: document.getElementById("album-peek-drawer"),
    peekHeaderTitle: document.getElementById("peek-header-title"),
    btnPeekExpand: document.getElementById("btn-peek-expand"),
    btnPeekClose: document.getElementById("btn-peek-close"),
    peekCover: document.getElementById("peek-cover"),
    peekTitle: document.getElementById("peek-title"),
    peekArtistBtn: document.getElementById("peek-artist-btn"),
    peekStats: document.getElementById("peek-stats"),
    btnPeekPlay: document.getElementById("btn-peek-play"),
    btnPeekShuffle: document.getElementById("btn-peek-shuffle"),
    btnPeekSave: document.getElementById("btn-peek-save"),
    peekTracksList: document.getElementById("peek-tracks-list"),
  };

  /* ========================================================================
     1. Apple Music Liquid Glass "Top Picks for You" Feature Cards
     ======================================================================== */

  let lastHotAlbums = [];
  let lastPickAlbums = [];
  let lastDailyMixes = [];

  function updateTopPicks({ hotAlbums = null, pickAlbums = null, dailyMixes = null } = {}) {
    if (Array.isArray(hotAlbums)) lastHotAlbums = hotAlbums;
    if (Array.isArray(pickAlbums)) lastPickAlbums = pickAlbums;
    if (Array.isArray(dailyMixes)) lastDailyMixes = dailyMixes;
    if (!ui.homePicksSection || !ui.homePicksShelf) return;

    const merged = [];
    const seenTitles = new Set();
    const hasPersonal = lastPickAlbums.length > 0 || lastDailyMixes.length > 0;
    const albumSource = hasPersonal ? lastPickAlbums : lastHotAlbums;
    const maxAlbums = lastDailyMixes.length > 0 ? 4 : 6;

    for (const alb of albumSource.slice(0, maxAlbums)) {
      if (!alb || !alb.title || !alb.cover) continue;
      const key = `${alb.title.toLowerCase()}|${(alb.artist || "").toLowerCase()}`;
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      let kicker = alb.year ? `Featured Album · ${alb.year}` : "Featured Album";
      if (alb.recordType === "new_release") {
        kicker = alb.year ? `New Release · ${alb.year}` : "New Release";
      } else if (alb.recordType === "favorite_album") {
        kicker = alb.year ? `From Your Taste · ${alb.year}` : "From Your Taste";
      }
      merged.push({
        type: "album",
        id: alb.id,
        kicker,
        title: alb.title,
        artist: alb.artist || "",
        artistId: alb.artistId || "",
        sub: alb.trackCount ? `${alb.trackCount} tracks` : "",
        cover: alb.cover,
        raw: alb,
      });
    }

    for (const mix of lastDailyMixes.slice(0, 2)) {
      if (!mix || !mix.name || !mix.cover) continue;
      const key = mix.name.toLowerCase();
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      merged.push({
        type: "mix",
        id: mix.id,
        kicker: mix.source === "discover-weekly" ? "Discover Weekly" : "Made For You",
        title: mix.name,
        artist: "",
        artistId: "",
        sub: mix.subtitle || `${mix.tracks?.length || 0} tracks`,
        cover: mix.cover,
        raw: mix,
      });
    }

    ui.homePicksSection.hidden = merged.length === 0;
    ui.homePicksShelf.innerHTML = "";
    const frag = document.createDocumentFragment();

    merged.slice(0, 6).forEach((item) => {
      const card = document.createElement("article");
      card.className = "am-pick-card";
      card.tabIndex = 0;

      const artWrap = document.createElement("div");
      artWrap.className = "am-pick-art-wrap";

      const img = document.createElement("img");
      img.className = "am-pick-art";
      img.alt = item.title;
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      applyThumbWithFallback(img, item.cover, item.cover);
      artWrap.appendChild(img);

      if (item.type === "album") {
        const peekBtn = document.createElement("button");
        peekBtn.type = "button";
        peekBtn.className = "album-card-peek am-pick-peek";
        peekBtn.title = "Quick peek tracklist";
        peekBtn.setAttribute("aria-label", `Quick peek ${item.title}`);
        peekBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
        peekBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openAlbumPeek(item.raw);
        });
        artWrap.appendChild(peekBtn);
      }

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "playlist-card-play am-pick-play";
      playBtn.setAttribute("aria-label", `Play ${item.title}`);
      playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
      playBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        playTopPickItem(item);
      });
      artWrap.appendChild(playBtn);

      const footer = document.createElement("div");
      footer.className = "am-pick-footer";

      const footerBg = document.createElement("div");
      footerBg.className = "am-pick-footer-bg";
      footerBg.setAttribute("aria-hidden", "true");
      footerBg.style.backgroundImage = `url("${item.cover.replace(/"/g, '\\"')}")`;

      const footerContent = document.createElement("div");
      footerContent.className = "am-pick-footer-content";

      const kickerEl = document.createElement("span");
      kickerEl.className = "am-pick-kicker";
      kickerEl.textContent = item.kicker;

      const titleEl = document.createElement("div");
      titleEl.className = "am-pick-title";
      titleEl.textContent = item.title;

      const subEl = document.createElement("div");
      subEl.className = "am-pick-sub";
      if (item.artist) {
        const artistBtn = document.createElement("button");
        artistBtn.type = "button";
        artistBtn.className = "artist-link am-pick-artist";
        artistBtn.textContent = item.artist;
        artistBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openArtistPage({ id: item.artistId || "", name: item.artist, picture: item.cover || "" });
        });
        subEl.appendChild(artistBtn);
      } else {
        subEl.textContent = item.sub || "";
      }

      footerContent.appendChild(kickerEl);
      footerContent.appendChild(titleEl);
      footerContent.appendChild(subEl);
      footer.appendChild(footerBg);
      footer.appendChild(footerContent);

      card.appendChild(artWrap);
      card.appendChild(footer);

      const openCard = () => {
        if (item.type === "mix") ctx.openLocalPlaylistDetail(item.raw, { kicker: item.kicker });
        else openAlbumDetail(item.raw);
      };
      card.addEventListener("click", openCard);
      bindCardKeyboard(card, openCard);
      frag.appendChild(card);
    });

    ui.homePicksShelf.appendChild(frag);
  }

  async function playTopPickItem(item) {
    if (!item) return;
    if (item.type === "mix") {
      if (item.raw?.tracks?.length) ctx.playPlaylist(item.raw.tracks, 0, false);
      return;
    }
    await playAlbum(item.raw);
  }

  /* ========================================================================
     2. Home Shelves: New Releases, Artists for You & Search Categories
     ======================================================================== */

  async function openAlbumDetail(alb, { recordHistory = true } = {}) {
    if (!alb || !alb.id) return;
    closeArtistDetail({ immediate: true });
    ctx.showToast(`Opening ${alb.title || "album"}...`);
    try {
      const detail = await fetchDeezerAlbum(alb.id);
      const artistName = detail.artist || alb.artist || detail.subtitle?.split(" · ")[0] || "";
      const artistId = detail.artistId || alb.artistId || "";
      const year = detail.year || alb.year || "";
      ctx.openPlaylistDetailObject(detail, {
        kicker: "Album",
        albumMeta: {
          id: alb.id,
          title: detail.name || alb.title,
          artist: artistName,
          artistId,
          cover: detail.cover || alb.cover || "",
          year,
          trackCount: detail.tracks?.length || alb.trackCount || 0,
          recordType: alb.recordType || "album",
        },
        recordHistory,
      });
    } catch (err) {
      ctx.showToast(err.message || "Could not open album");
    }
  }

  async function playAlbum(alb) {
    if (!alb || !alb.id) return;
    ctx.showToast(`Loading ${alb.title || "album"}...`);
    try {
      const detail = await fetchDeezerAlbum(alb.id);
      ctx.playPlaylist(detail.tracks, 0, false);
    } catch (err) {
      ctx.showToast(err.message || "Could not load album");
    }
  }

  function renderGenreSurfaces() {
    if (!ui.searchGenresGrid) return;
    ui.searchGenresGrid.innerHTML = "";
    const frag = document.createDocumentFragment();
    GENRE_PRESETS.forEach((g) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "search-genre-card";
      card.style.setProperty("--genre-tint", g.tint);
      card.innerHTML = `<span class="search-genre-label">${escapeHtml(g.label)}</span>`;
      card.addEventListener("click", () => openSearchPage(g.query));
      frag.appendChild(card);
    });
    ui.searchGenresGrid.appendChild(frag);
  }

  function renderHomeExploreEnhancements(exploreData) {
    if (!exploreData) return;
    const albums = exploreData.hotAlbums || [];
    const artists = exploreData.hotArtists || [];

    if (ui.homeAlbumsSection && ui.homeAlbumsShelf) {
      ui.homeAlbumsSection.hidden = albums.length === 0;
      ui.homeAlbumsShelf.innerHTML = "";
      const frag = document.createDocumentFragment();
      albums.slice(0, 14).forEach((alb) => {
        frag.appendChild(
          createAlbumCard(alb, {
            onOpen: (a) => openAlbumDetail(a),
            onPlay: (a) => playAlbum(a),
            onPeek: (a) => openAlbumPeek(a),
            onArtistClick: (art) => openArtistPage(art),
          })
        );
      });
      ui.homeAlbumsShelf.appendChild(frag);
    }

    if (ui.homeArtistsSection && ui.homeArtistsGrid) {
      ui.homeArtistsSection.hidden = artists.length === 0;
      ui.homeArtistsGrid.innerHTML = "";
      const frag = document.createDocumentFragment();
      artists.slice(0, 12).forEach((art) => {
        frag.appendChild(
          createArtistCircleCard(art, {
            onOpen: (a) => openArtistPage(a),
          })
        );
      });
      ui.homeArtistsGrid.appendChild(frag);
    }

    updateTopPicks({ hotAlbums: albums });
  }

  ui.btnHomeAlbumsAll?.addEventListener("click", () => ctx.setHomeTab("hot-new"));
  ui.btnHomeArtistsSearch?.addEventListener("click", () => openSearchPage(""));

  /* ========================================================================
     3. Unified Top-Bar Live Search Dropdown (Artists + Albums + Songs)
     ======================================================================== */

  function renderUnifiedDropdownResults(query, payload, containerEl, cbs = {}) {
    if (!containerEl) return;
    const { tracks = [], albums = [], artists = [] } = payload || {};
    if (!tracks.length && !albums.length && !artists.length) {
      containerEl.innerHTML = `<div class="search-status">No matching songs, artists, or albums found.</div>`;
      return;
    }
    containerEl.innerHTML = "";
    const frag = document.createDocumentFragment();

    const makeGroupHead = (label) => {
      const h = document.createElement("div");
      h.className = "search-dropdown-group";
      h.textContent = label;
      return h;
    };

    if (artists.length) {
      frag.appendChild(makeGroupHead("Artists"));
      artists.slice(0, 3).forEach((art) => {
        const row = document.createElement("div");
        row.className = "search-result-row is-artist-row";
        row.tabIndex = 0;

        if (art.picture) {
          const img = document.createElement("img");
          img.className = "search-thumb is-round";
          img.alt = art.name;
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          applyThumbWithFallback(img, art.picture, art.picture);
          row.appendChild(img);
        } else {
          const ph = document.createElement("span");
          ph.className = "search-thumb is-round is-initials";
          ph.textContent = (art.name || "A").slice(0, 2).toUpperCase();
          row.appendChild(ph);
        }

        const info = document.createElement("div");
        info.className = "search-info";
        info.innerHTML = `<div class="search-title">${escapeHtml(art.name)}</div><div class="search-artist">Artist</div>`;
        row.appendChild(info);

        const badge = document.createElement("span");
        badge.className = "search-type-badge";
        badge.textContent = "Artist";
        row.appendChild(badge);

        const go = () => {
          pushRecentSearch(query);
          cbs.onClose?.();
          openArtistPage(art);
        };
        row.addEventListener("click", go);
        bindCardKeyboard(row, go);
        frag.appendChild(row);
      });
    }

    if (albums.length) {
      frag.appendChild(makeGroupHead("Albums"));
      albums.slice(0, 3).forEach((alb) => {
        const row = document.createElement("div");
        row.className = "search-result-row";
        row.tabIndex = 0;

        const img = document.createElement("img");
        img.className = "search-thumb";
        img.alt = alb.title;
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        applyThumbWithFallback(img, alb.cover, alb.cover);
        row.appendChild(img);

        const info = document.createElement("div");
        info.className = "search-info";
        info.innerHTML = `<div class="search-title">${escapeHtml(alb.title)}</div><div class="search-artist">${escapeHtml(formatAlbumMeta(alb))}</div>`;
        row.appendChild(info);

        const peek = document.createElement("button");
        peek.type = "button";
        peek.className = "search-add-btn";
        peek.title = "Quick peek album";
        peek.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
        peek.addEventListener("click", (e) => {
          e.stopPropagation();
          cbs.onClose?.();
          openAlbumPeek(alb);
        });
        row.appendChild(peek);

        const go = () => {
          pushRecentSearch(query);
          cbs.onClose?.();
          openAlbumDetail(alb);
        };
        row.addEventListener("click", go);
        bindCardKeyboard(row, go);
        frag.appendChild(row);
      });
    }

    if (tracks.length) {
      frag.appendChild(makeGroupHead("Songs"));
      tracks.slice(0, 6).forEach((track) => {
        const row = document.createElement("div");
        row.className = "search-result-row";
        row.dataset.trackKey = ctx.trackNormKey?.(track) || "";
        row.tabIndex = 0;

        const img = document.createElement("img");
        img.className = "search-thumb";
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        applyThumbWithFallback(img, track.thumbnail, track.thumbnailFallback);

        const info = document.createElement("div");
        info.className = "search-info";
        info.innerHTML = `<div class="search-title">${escapeHtml(track.title)}</div><div class="search-artist">${escapeHtml(track.artist)}</div>`;

        const dur = document.createElement("span");
        dur.className = "search-duration";
        dur.textContent = formatTime(track.duration);

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "search-add-btn";
        addBtn.title = "Add to queue";
        addBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
        addBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (cbs.onAddToQueue?.(track)) {
            addBtn.classList.add("is-added");
            addBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
          }
        });

        const go = () => {
          pushRecentSearch(query);
          cbs.onPlayTrack?.(track);
        };
        row.appendChild(img);
        row.appendChild(info);
        row.appendChild(dur);
        row.appendChild(addBtn);
        row.addEventListener("click", go);
        bindCardKeyboard(row, go);
        frag.appendChild(row);
      });
    }

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "search-explore-all-btn";
    allBtn.textContent = `See all songs, albums & artists for "${query}"`;
    allBtn.addEventListener("click", () => {
      cbs.onClose?.();
      openSearchPage(query);
    });
    frag.appendChild(allBtn);

    containerEl.appendChild(frag);
    ctx.syncPlayingTrackRows?.();
  }

  /* ========================================================================
     4. Dedicated Search Page (All | Songs | Albums | Artists)
     ======================================================================== */

  let activeSearchTab = "all";
  let searchPageAbort = null;
  let searchPageSeq = 0;
  let searchPageTimer = null;
  let lastSearchPayload = null;

  function renderRecentSearchChips() {
    if (!ui.searchRecentSection || !ui.searchRecentChips) return;
    const list = getRecentSearches();
    ui.searchRecentSection.hidden = list.length === 0;
    ui.searchRecentChips.innerHTML = "";
    const frag = document.createDocumentFragment();
    list.forEach((q) => {
      const chip = document.createElement("div");
      chip.className = "recent-search-chip";
      const main = document.createElement("button");
      main.type = "button";
      main.className = "recent-search-main";
      main.textContent = q;
      main.addEventListener("click", () => runSearchPageQuery(q, true));

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "recent-search-rm";
      rm.setAttribute("aria-label", `Remove ${q}`);
      rm.textContent = "×";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        removeRecentSearch(q);
        renderRecentSearchChips();
      });

      chip.appendChild(main);
      chip.appendChild(rm);
      frag.appendChild(chip);
    });
    ui.searchRecentChips.appendChild(frag);
  }

  function applySearchFilterTabs() {
    if (!ui.searchPageTabs) return;
    ui.searchPageTabs.querySelectorAll("[data-search-tab]").forEach((b) => {
      const on = b.dataset.searchTab === activeSearchTab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    if (!lastSearchPayload) return;
    const { tracks = [], albums = [], artists = [] } = lastSearchPayload;
    const showAll = activeSearchTab === "all";
    if (ui.searchTopResultSection) {
      ui.searchTopResultSection.hidden = !showAll || (!tracks.length && !albums.length && !artists.length);
    }
    if (ui.searchSongsSection) {
      ui.searchSongsSection.hidden = !(showAll || activeSearchTab === "songs") || !tracks.length;
    }
    if (ui.searchArtistsSection) {
      ui.searchArtistsSection.hidden = !(showAll || activeSearchTab === "artists") || !artists.length;
    }
    if (ui.searchAlbumsSection) {
      ui.searchAlbumsSection.hidden = !(showAll || activeSearchTab === "albums") || !albums.length;
    }
    if (ui.searchTopGrid) {
      ui.searchTopGrid.classList.toggle("is-songs-only", activeSearchTab === "songs");
    }
    if (ui.searchArtistsGrid) {
      ui.searchArtistsGrid.classList.toggle("is-grid", activeSearchTab === "artists");
    }
    if (ui.searchAlbumsGrid) {
      ui.searchAlbumsGrid.classList.toggle("is-grid", activeSearchTab === "albums");
    }
  }

  function renderTopSearchResult(query, payload) {
    if (!ui.searchTopResult) return;
    ui.searchTopResult.innerHTML = "";
    const qNorm = query.trim().toLowerCase();
    const { tracks = [], albums = [], artists = [] } = payload;

    const exactArtist =
      artists.find((a) => a.name.toLowerCase() === qNorm) ||
      (qNorm.length >= 3 && artists[0]?.name.toLowerCase().includes(qNorm) ? artists[0] : null);
    const exactAlbum = albums.find((a) => a.title.toLowerCase() === qNorm);

    const card = document.createElement("div");
    card.className = "search-top-card";
    card.tabIndex = 0;

    let art = "";
    let kicker = "Song";
    let title = "";
    let sub = "";
    let isRound = false;
    let onOpen = null;
    let onPlay = null;

    if (exactArtist) {
      art = exactArtist.picture;
      kicker = "Artist";
      title = exactArtist.name;
      sub = "Artist";
      isRound = true;
      onOpen = () => openArtistPage(exactArtist);
      onPlay = async () => {
        try {
          const d = await fetchArtistDetail({ id: exactArtist.id, name: exactArtist.name });
          if (d.topTracks?.length) ctx.playPlaylist(d.topTracks, 0, false);
        } catch {
          ctx.showToast("Could not play artist");
        }
      };
    } else if (exactAlbum) {
      art = exactAlbum.cover;
      kicker = "Album";
      title = exactAlbum.title;
      sub = formatAlbumMeta(exactAlbum);
      onOpen = () => openAlbumDetail(exactAlbum);
      onPlay = () => playAlbum(exactAlbum);
    } else if (tracks[0]) {
      const tr = tracks[0];
      art = tr.thumbnail || tr.thumbnailFallback || "";
      kicker = "Top Song";
      title = tr.title;
      sub = tr.artist;
      onOpen = () => ctx.playTrackSmart(tr);
      onPlay = () => ctx.playTrackSmart(tr);
    } else {
      return;
    }

    const img = document.createElement("img");
    img.className = `search-top-art${isRound ? " is-round" : ""}`;
    img.alt = title;
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    applyThumbWithFallback(img, art, art);

    const kEl = document.createElement("span");
    kEl.className = "search-top-kicker";
    kEl.textContent = kicker;
    const tEl = document.createElement("div");
    tEl.className = "search-top-title";
    tEl.textContent = title;
    const sEl = document.createElement("div");
    sEl.className = "search-top-sub";
    sEl.textContent = sub;

    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = "playlist-card-play search-top-play";
    pBtn.setAttribute("aria-label", `Play ${title}`);
    pBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 4.85c0-1.18 1.28-1.91 2.3-1.31l10.6 6.15c1.01.59 1.01 2.03 0 2.62L9.8 18.46c-1.02.6-2.3-.13-2.3-1.31V4.85Z"/></svg>`;
    pBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onPlay?.();
    });

    card.appendChild(img);
    card.appendChild(kEl);
    card.appendChild(tEl);
    card.appendChild(sEl);
    card.appendChild(pBtn);
    card.addEventListener("click", () => onOpen?.());
    bindCardKeyboard(card, () => onOpen?.());
    ui.searchTopResult.appendChild(card);
  }

  function renderSearchPageResults(query, payload) {
    lastSearchPayload = payload;
    const { tracks = [], albums = [], artists = [] } = payload;
    const hasAny = tracks.length > 0 || albums.length > 0 || artists.length > 0;
    if (ui.searchPageLoading) ui.searchPageLoading.hidden = true;
    if (ui.searchPageEmpty) ui.searchPageEmpty.hidden = hasAny;
    if (ui.searchPageTabs) ui.searchPageTabs.hidden = !hasAny;

    renderTopSearchResult(query, payload);

    if (ui.searchSongsCount) ui.searchSongsCount.textContent = `${tracks.length} tracks`;
    if (ui.searchSongsList) {
      ui.searchSongsList.innerHTML = "";
      const frag = document.createDocumentFragment();
      const limit = activeSearchTab === "all" ? 8 : tracks.length;
      tracks.slice(0, limit).forEach((tr, idx) => {
        frag.appendChild(
          ctx.createDenseTrackRow(tr, idx, {
            compact: true,
            onPlay: () => {
              pushRecentSearch(query);
              ctx.recordSearchPlay?.(tr);
              ctx.playTrackSmart(tr);
            },
          })
        );
      });
      ui.searchSongsList.appendChild(frag);
      ctx.syncPlayingTrackRows?.();
    }

    if (ui.searchArtistsCount) ui.searchArtistsCount.textContent = `${artists.length} artists`;
    if (ui.searchArtistsGrid) {
      ui.searchArtistsGrid.innerHTML = "";
      const frag = document.createDocumentFragment();
      artists.forEach((art) => {
        frag.appendChild(
          createArtistCircleCard(art, {
            onOpen: (a) => {
              pushRecentSearch(query);
              openArtistPage(a);
            },
          })
        );
      });
      ui.searchArtistsGrid.appendChild(frag);
    }

    if (ui.searchAlbumsCount) ui.searchAlbumsCount.textContent = `${albums.length} albums`;
    if (ui.searchAlbumsGrid) {
      ui.searchAlbumsGrid.innerHTML = "";
      const frag = document.createDocumentFragment();
      albums.forEach((alb) => {
        frag.appendChild(
          createAlbumCard(alb, {
            onOpen: (a) => {
              pushRecentSearch(query);
              openAlbumDetail(a);
            },
            onPlay: (a) => playAlbum(a),
            onPeek: (a) => openAlbumPeek(a),
            onArtistClick: (art) => openArtistPage(art),
          })
        );
      });
      ui.searchAlbumsGrid.appendChild(frag);
    }

    applySearchFilterTabs();
  }

  async function runSearchPageQuery(query, saveHistory = false) {
    const clean = String(query || "").trim();
    if (ui.searchPageInput && ui.searchPageInput.value !== clean) {
      ui.searchPageInput.value = clean;
    }
    if (ui.searchPageClear) ui.searchPageClear.hidden = !clean;

    if (!clean) {
      if (searchPageAbort) searchPageAbort.abort();
      lastSearchPayload = null;
      if (ui.searchIdleView) ui.searchIdleView.hidden = false;
      if (ui.searchResultsView) ui.searchResultsView.hidden = true;
      if (ui.searchPageTabs) ui.searchPageTabs.hidden = true;
      renderRecentSearchChips();
      return;
    }

    if (saveHistory) pushRecentSearch(clean);
    if (ui.searchIdleView) ui.searchIdleView.hidden = true;
    if (ui.searchResultsView) ui.searchResultsView.hidden = false;
    if (ui.searchPageEmpty) ui.searchPageEmpty.hidden = true;
    if (ui.searchPageLoading) {
      ui.searchPageLoading.hidden = false;
      ui.searchPageLoading.innerHTML = Array.from({ length: 5 })
        .map(
          () => `<div class="search-shimmer-row"><div class="shimmer-box" style="width:46px;height:46px;flex-shrink:0"></div><div style="flex:1"><div class="shimmer-box" style="height:14px;width:60%;margin-bottom:7px"></div><div class="shimmer-box" style="height:11px;width:36%"></div></div></div>`
        )
        .join("");
    }
    for (const sec of [
      ui.searchTopResultSection,
      ui.searchSongsSection,
      ui.searchArtistsSection,
      ui.searchAlbumsSection,
    ]) {
      if (sec) sec.hidden = true;
    }

    if (searchPageAbort) searchPageAbort.abort();
    searchPageAbort = new AbortController();
    const seq = ++searchPageSeq;

    try {
      const data = await searchAll(clean, 18, searchPageAbort.signal);
      if (seq !== searchPageSeq) return;
      renderSearchPageResults(clean, data);
    } catch (err) {
      if (err?.name === "AbortError" || seq !== searchPageSeq) return;
      if (ui.searchPageLoading) ui.searchPageLoading.hidden = true;
      if (ui.searchPageEmpty) ui.searchPageEmpty.hidden = false;
    }
  }

  function openSearchPage(initialQuery = "", { recordHistory = true } = {}) {
    ctx.navigateTo("search", { recordHistory });
    renderGenreSurfaces();
    renderRecentSearchChips();
    const q = String(initialQuery || "").trim();
    if (q) {
      runSearchPageQuery(q, true);
    } else {
      requestAnimationFrame(() => ui.searchPageInput?.focus());
    }
  }

  ui.searchPageInput?.addEventListener("input", () => {
    const val = ui.searchPageInput.value;
    if (ui.searchPageClear) ui.searchPageClear.hidden = !val;
    clearTimeout(searchPageTimer);
    if (!val.trim()) {
      runSearchPageQuery("", false);
      return;
    }
    searchPageTimer = setTimeout(() => runSearchPageQuery(val, false), 260);
  });
  ui.searchPageInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(searchPageTimer);
      runSearchPageQuery(ui.searchPageInput.value, true);
    }
  });
  ui.searchPageClear?.addEventListener("click", () => {
    clearTimeout(searchPageTimer);
    runSearchPageQuery("", false);
    ui.searchPageInput?.focus();
  });
  ui.btnSearchRecentClear?.addEventListener("click", () => {
    clearRecentSearches();
    renderRecentSearchChips();
  });
  ui.searchPageTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-search-tab]");
    if (!btn) return;
    activeSearchTab = btn.dataset.searchTab;
    if (lastSearchPayload) {
      renderSearchPageResults(ui.searchPageInput?.value || "", lastSearchPayload);
    } else {
      applySearchFilterTabs();
    }
  });

  /* ========================================================================
     5. Clean Gallery Artist Profile (Apple Music Liquid Glass)
     ======================================================================== */

  let artistAbort = null;
  let artistSeq = 0;
  let currentArtist = null;
  let featuredAlbumSummary = null;
  let showAllPopular = false;
  let activeDiscogTab = "all";

  function syncArtistPortrait(url, fallbackName = "") {
    if (!ui.artistHeroPortrait) return;
    if (url) {
      ui.artistHeroPortrait.hidden = false;
      applyThumbWithFallback(ui.artistHeroPortrait, url, url);
      if (ui.artistHeroInitials) ui.artistHeroInitials.hidden = true;
    } else {
      ui.artistHeroPortrait.hidden = true;
      ui.artistHeroPortrait.removeAttribute("src");
      if (ui.artistHeroInitials) {
        const initials = (fallbackName || "A")
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => w[0] || "")
          .join("")
          .toUpperCase();
        ui.artistHeroInitials.textContent = initials || "A";
        ui.artistHeroInitials.hidden = false;
      }
    }
  }

  function syncArtistFollowBtn() {
    if (!ui.btnArtistFollow || !currentArtist) return;
    const followed = isArtistFollowed(currentArtist.id, currentArtist.name);
    ui.btnArtistFollow.classList.toggle("is-following", followed);
    const span = ui.btnArtistFollow.querySelector("span") || ui.btnArtistFollow;
    span.textContent = followed ? "Following" : "Follow";
  }

  function syncArtistFeatSaveBtn() {
    if (!ui.btnArtistFeatSave || !featuredAlbumSummary) return;
    const saved = isAlbumSaved(featuredAlbumSummary.id);
    ui.btnArtistFeatSave.textContent = saved ? "Saved" : "Save";
    ui.btnArtistFeatSave.classList.toggle("is-following", saved);
  }

  function renderArtistPopular() {
    if (!ui.artistPopularList || !currentArtist) return;
    const tracks = currentArtist.topTracks || [];
    if (ui.artistPopularSection) ui.artistPopularSection.hidden = tracks.length === 0;
    const limit = showAllPopular ? tracks.length : Math.min(8, tracks.length);
    ui.artistPopularList.innerHTML = "";
    const frag = document.createDocumentFragment();
    tracks.slice(0, limit).forEach((tr, idx) => {
      frag.appendChild(
        ctx.createDenseTrackRow(tr, idx, {
          compact: true,
          showAlbum: true,
          onPlay: () => ctx.playPlaylist(tracks, idx, false),
        })
      );
    });
    ui.artistPopularList.appendChild(frag);
    if (ui.btnArtistPopularToggle) {
      ui.btnArtistPopularToggle.hidden = tracks.length <= 8;
      ui.btnArtistPopularToggle.textContent = showAllPopular ? "Show Less" : `See All (${tracks.length}) ›`;
    }
    ctx.syncPlayingTrackRows?.();
  }

  function renderArtistDiscography() {
    if (!ui.artistDiscogGrid || !currentArtist) return;
    const all = currentArtist.albums || [];
    const filtered = all.filter((a) => {
      const rt = (a.recordType || "album").toLowerCase();
      if (activeDiscogTab === "album") return rt === "album";
      if (activeDiscogTab === "single") return rt === "single" || rt === "ep";
      return true;
    });
    ui.artistDiscogGrid.innerHTML = "";
    if (!filtered.length) {
      ui.artistDiscogGrid.innerHTML = `<div class="mono-empty-inline">No releases in this category.</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    filtered.forEach((alb) => {
      frag.appendChild(
        createAlbumCard(alb, {
          onOpen: (a) => openAlbumDetail(a),
          onPlay: (a) => playAlbum(a),
          onPeek: (a) => openAlbumPeek(a),
        })
      );
    });
    ui.artistDiscogGrid.appendChild(frag);
  }

  function renderArtistFeaturedAlbum(alb) {
    featuredAlbumSummary = alb || null;
    if (!ui.artistFeaturedPanel) return;
    if (!alb || !alb.id) {
      ui.artistFeaturedPanel.hidden = true;
      return;
    }
    ui.artistFeaturedPanel.hidden = false;
    if (ui.artistFeatCover && alb.cover) {
      applyThumbWithFallback(ui.artistFeatCover, alb.cover, alb.cover);
    }
    if (ui.artistFeatTitle) ui.artistFeatTitle.textContent = alb.title;
    if (ui.artistFeatMeta) {
      const typeLabel = alb.recordType ? alb.recordType.charAt(0).toUpperCase() + alb.recordType.slice(1) : "Release";
      ui.artistFeatMeta.textContent = [
        alb.year,
        typeLabel,
        alb.trackCount ? `${alb.trackCount} songs` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    syncArtistFeatSaveBtn();
  }

  async function openArtistPage({ id = "", name = "", picture = "" } = {}, { recordHistory = true } = {}) {
    const cleanName = primaryArtistName(name);
    if (!id && !cleanName) return;
    if (artistAbort) artistAbort.abort();
    artistAbort = new AbortController();
    const seq = ++artistSeq;

    ctx.closePlaylistDetail({ immediate: true });
    if (ui.artistDetail) {
      openDetailOverlay(ui.artistDetail);
      bindDetailHeaderScroll(ui.artistDetailScroll);
    }
    if (ui.artistDetailScroll) ui.artistDetailScroll.scrollTop = 0;
    setDetailHeaderScrollProgress(0);
    applyDetailHeaderTint(picture, ui.artistDetail);

    if (recordHistory) {
      ctx.pushDetailHistory({ type: "artist", ref: { id, name: cleanName, picture } });
    }

    currentArtist = null;
    featuredAlbumSummary = null;
    showAllPopular = false;
    activeDiscogTab = "all";
    ui.artistDiscogTabs?.querySelectorAll("[data-discog-tab]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.discogTab === "all");
    });

    if (ui.artistName) ui.artistName.textContent = cleanName || "Loading artist...";
    if (ui.artistStats) ui.artistStats.textContent = "Loading profile...";
    syncArtistPortrait(picture, cleanName);
    if (ui.artistHeroBackdrop) {
      ui.artistHeroBackdrop.style.backgroundImage = picture ? `url("${picture.replace(/"/g, '\\"')}")` : "";
    }
    if (ui.artistFeaturedPanel) ui.artistFeaturedPanel.hidden = true;
    if (ui.artistPopularList) {
      ui.artistPopularList.innerHTML = Array.from({ length: 6 })
        .map(
          () => `<div class="search-shimmer-row"><div class="shimmer-box" style="width:44px;height:44px;flex-shrink:0"></div><div style="flex:1"><div class="shimmer-box" style="height:14px;width:54%;margin-bottom:6px"></div><div class="shimmer-box" style="height:11px;width:32%"></div></div></div>`
        )
        .join("");
    }
    if (ui.artistDiscogGrid) ui.artistDiscogGrid.innerHTML = "";
    if (ui.artistRelatedSection) ui.artistRelatedSection.hidden = true;

    try {
      const detail = await fetchArtistDetail({ id, name: cleanName }, artistAbort.signal);
      if (seq !== artistSeq) return;
      currentArtist = detail;
      if (ui.artistName) ui.artistName.textContent = detail.name;
      const parts = [];
      if (detail.albumCount) parts.push(`${detail.albumCount} releases`);
      if (ui.artistStats) ui.artistStats.textContent = parts.join(" · ") || "Artist";

      const heroImg = detail.picture || detail.banner || picture;
      syncArtistPortrait(heroImg, detail.name);
      if (ui.artistHeroBackdrop && (detail.banner || heroImg)) {
        const bg = (detail.banner || heroImg).replace(/"/g, '\\"');
        ui.artistHeroBackdrop.style.backgroundImage = `url("${bg}")`;
      }
      applyDetailHeaderTint(detail.banner || heroImg, ui.artistDetail);

      syncArtistFollowBtn();
      renderArtistPopular();
      renderArtistDiscography();

      const topAlb = (detail.albums || []).find((a) => (a.recordType || "album") === "album") || detail.albums?.[0];
      renderArtistFeaturedAlbum(topAlb);

      const rel = detail.relatedArtists || [];
      if (ui.artistRelatedSection && ui.artistRelatedGrid) {
        ui.artistRelatedSection.hidden = rel.length === 0;
        ui.artistRelatedGrid.innerHTML = "";
        const frag = document.createDocumentFragment();
        rel.forEach((a) => frag.appendChild(createArtistCircleCard(a, { onOpen: (r) => openArtistPage(r) })));
        ui.artistRelatedGrid.appendChild(frag);
      }
    } catch (err) {
      if (err?.name === "AbortError" || seq !== artistSeq) return;
      if (ui.artistStats) ui.artistStats.textContent = err.message || "Could not load artist";
      if (ui.artistPopularList) ui.artistPopularList.innerHTML = "";
    }
  }

  function closeArtistDetail({ immediate = false } = {}) {
    if (artistAbort) {
      artistAbort.abort();
      artistAbort = null;
    }
    if (ui.artistDetail && !ui.artistDetail.hidden) {
      closeDetailOverlay(ui.artistDetail, { immediate });
      const pd = document.getElementById("playlist-detail");
      if (!pd || pd.hidden || pd.classList.contains("is-closing")) {
        clearDetailHeaderTint();
      }
    }
  }

  ui.btnArtistBack?.addEventListener("click", () => {
    if (!ctx.goBackHistory()) closeArtistDetail();
  });
  ui.btnArtistPlay?.addEventListener("click", () => {
    if (currentArtist?.topTracks?.length) ctx.playPlaylist(currentArtist.topTracks, 0, false);
  });
  ui.btnArtistRadio?.addEventListener("click", () => {
    if (currentArtist?.topTracks?.[0]) ctx.playTrackSmart(currentArtist.topTracks[0]);
  });
  ui.btnArtistFollow?.addEventListener("click", () => {
    if (!currentArtist) return;
    const followed = toggleFollowArtist(currentArtist);
    syncArtistFollowBtn();
    ctx.onLibraryUpdated?.();
    ctx.showToast(followed ? `Following ${currentArtist.name}` : `Unfollowed ${currentArtist.name}`);
  });
  ui.btnArtistPopularToggle?.addEventListener("click", () => {
    showAllPopular = !showAllPopular;
    renderArtistPopular();
  });
  ui.artistDiscogTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-discog-tab]");
    if (!btn) return;
    activeDiscogTab = btn.dataset.discogTab;
    ui.artistDiscogTabs.querySelectorAll("[data-discog-tab]").forEach((b) => {
      const on = b.dataset.discogTab === activeDiscogTab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    renderArtistDiscography();
  });
  ui.btnArtistFeatPlay?.addEventListener("click", () => {
    if (featuredAlbumSummary) playAlbum(featuredAlbumSummary);
  });
  ui.btnArtistFeatOpen?.addEventListener("click", () => {
    if (featuredAlbumSummary) openAlbumDetail(featuredAlbumSummary);
  });
  ui.btnArtistFeatSave?.addEventListener("click", () => {
    if (!featuredAlbumSummary) return;
    const saved = toggleSaveAlbum(featuredAlbumSummary);
    syncArtistFeatSaveBtn();
    ctx.onLibraryUpdated?.();
    ctx.showToast(saved ? `Saved "${featuredAlbumSummary.title}"` : "Removed album from library");
  });

  /* ========================================================================
     6. Album Footer: "More by [Artist]" Shelf
     ======================================================================== */

  let moreArtistSeq = 0;

  async function renderMoreByArtist({ id = "", name = "", currentAlbumId = "" } = {}) {
    if (!ui.pdMoreSection || !ui.pdMoreGrid) return;
    const seq = ++moreArtistSeq;
    ui.pdMoreSection.hidden = true;
    ui.pdMoreGrid.innerHTML = "";
    const cleanName = primaryArtistName(name);
    if (!id && !cleanName) return;

    try {
      const detail = await fetchArtistDetail({ id, name: cleanName });
      if (seq !== moreArtistSeq) return;
      const normCur = String(currentAlbumId || "").replace(/^dz-album-/, "").replace(/^it-album-/, "it-");
      const others = (detail.albums || []).filter((a) => a.id !== normCur).slice(0, 8);
      if (!others.length) return;
      if (ui.pdMoreTitle) ui.pdMoreTitle.textContent = `More by ${detail.name}`;
      if (ui.btnPdMoreArtist) {
        ui.btnPdMoreArtist.onclick = () => openArtistPage(detail);
      }
      const frag = document.createDocumentFragment();
      others.forEach((alb) => {
        frag.appendChild(
          createAlbumCard(alb, {
            onOpen: (a) => openAlbumDetail(a),
            onPlay: (a) => playAlbum(a),
            onPeek: (a) => openAlbumPeek(a),
          })
        );
      });
      ui.pdMoreGrid.appendChild(frag);
      ui.pdMoreSection.hidden = false;
    } catch {
      // Non-fatal
    }
  }

  /* ========================================================================
     7. Contextual Right Glass "Album Peek" Drawer
     ======================================================================== */

  let peekSeq = 0;
  let peekAlbum = null;
  let peekDetail = null;

  function syncPeekSaveBtn() {
    if (!ui.btnPeekSave || !peekAlbum) return;
    const saved = isAlbumSaved(peekAlbum.id);
    ui.btnPeekSave.textContent = saved ? "Saved" : "Save";
    ui.btnPeekSave.classList.toggle("is-active", saved);
  }

  async function openAlbumPeek(alb) {
    if (!alb || !alb.id || !ui.peekDrawer) return;
    ctx.closeCompetingRightDrawers?.();

    peekAlbum = alb;
    peekDetail = null;
    const seq = ++peekSeq;

    ui.peekDrawer.classList.add("is-open");
    ui.peekDrawer.setAttribute("aria-hidden", "false");
    document.body.classList.add("peek-open");

    if (ui.peekHeaderTitle) ui.peekHeaderTitle.textContent = alb.title || "Album";
    if (ui.peekTitle) ui.peekTitle.textContent = alb.title || "";
    if (ui.peekArtistBtn) ui.peekArtistBtn.textContent = alb.artist || "";
    if (ui.peekStats) ui.peekStats.textContent = "Loading tracks...";
    if (ui.peekCover && alb.cover) applyThumbWithFallback(ui.peekCover, alb.cover, alb.cover);
    if (ui.peekTracksList) {
      ui.peekTracksList.innerHTML = Array.from({ length: 6 })
        .map(() => `<div class="search-shimmer-row"><div class="shimmer-box" style="height:14px;width:72%"></div></div>`)
        .join("");
    }
    syncPeekSaveBtn();

    try {
      const detail = await fetchDeezerAlbum(alb.id);
      if (seq !== peekSeq) return;
      peekDetail = detail;
      const totalSec = (detail.tracks || []).reduce((s, t) => s + (Number(t.duration) || 0), 0);
      const mins = Math.round(totalSec / 60);
      if (ui.peekStats) {
        const bits = [`${detail.tracks.length} tracks`];
        if (detail.year || alb.year) bits.push(detail.year || alb.year);
        if (mins > 0) bits.push(`${mins} min`);
        ui.peekStats.textContent = bits.join(" · ");
      }
      if (ui.peekCover && detail.cover) applyThumbWithFallback(ui.peekCover, detail.cover, detail.cover);
      if (ui.peekTracksList) {
        ui.peekTracksList.innerHTML = "";
        const frag = document.createDocumentFragment();
        detail.tracks.forEach((tr, idx) => {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "peek-track-row";
          row.dataset.trackKey = ctx.trackNormKey?.(tr) || "";
          row.innerHTML = `
            <span class="peek-track-num">${idx + 1}</span>
            <span class="peek-track-title">${escapeHtml(tr.title)}</span>
            <span class="peek-track-dur">${formatTime(tr.duration)}</span>
          `;
          row.addEventListener("click", () => ctx.playPlaylist(detail.tracks, idx, false));
          frag.appendChild(row);
        });
        ui.peekTracksList.appendChild(frag);
        ctx.syncPlayingTrackRows?.();
      }
    } catch (err) {
      if (seq !== peekSeq) return;
      if (ui.peekStats) ui.peekStats.textContent = err.message || "Could not load album";
      if (ui.peekTracksList) ui.peekTracksList.innerHTML = "";
    }
  }

  function closeAlbumPeek() {
    peekSeq += 1;
    if (ui.peekDrawer) {
      ui.peekDrawer.classList.remove("is-open");
      ui.peekDrawer.setAttribute("aria-hidden", "true");
    }
    document.body.classList.remove("peek-open");
  }

  ui.btnPeekClose?.addEventListener("click", closeAlbumPeek);
  ui.btnPeekExpand?.addEventListener("click", () => {
    const target = peekAlbum;
    closeAlbumPeek();
    if (target) openAlbumDetail(target);
  });
  ui.peekArtistBtn?.addEventListener("click", () => {
    if (!peekAlbum?.artist) return;
    closeAlbumPeek();
    openArtistPage({ id: peekAlbum.artistId || "", name: peekAlbum.artist, picture: peekAlbum.cover || "" });
  });
  ui.btnPeekPlay?.addEventListener("click", () => {
    if (peekDetail?.tracks?.length) ctx.playPlaylist(peekDetail.tracks, 0, false);
  });
  ui.btnPeekShuffle?.addEventListener("click", () => {
    if (peekDetail?.tracks?.length) ctx.playPlaylist(peekDetail.tracks, 0, true);
  });
  ui.btnPeekSave?.addEventListener("click", () => {
    if (!peekAlbum) return;
    const saved = toggleSaveAlbum(peekAlbum);
    syncPeekSaveBtn();
    ctx.onLibraryUpdated?.();
    ctx.showToast(saved ? `Saved "${peekAlbum.title}"` : "Removed album from library");
  });

  renderGenreSurfaces();

  return {
    updateSpotlight: updateTopPicks,
    updateTopPicks,
    renderHomeExploreEnhancements,
    renderGenreSurfaces,
    renderUnifiedDropdownResults,
    renderMoreByArtist,
    openSearchPage,
    openAlbumDetail,
    playAlbum,
    openArtistPage,
    closeArtistDetail,
    isArtistDetailOpen: () => Boolean(ui.artistDetail && !ui.artistDetail.hidden),
    openAlbumPeek,
    closeAlbumPeek,
    isAlbumPeekOpen: () => Boolean(ui.peekDrawer && ui.peekDrawer.classList.contains("is-open")),
    createAlbumCard,
    createArtistCircleCard,
  };
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
