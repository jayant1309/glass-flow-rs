package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bedtime
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.ElectricBolt
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.MicExternalOn
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.CustomPlaylist
import com.jayant.glassflow.nativeapp.ExploreAlbum
import com.jayant.glassflow.nativeapp.ExploreResponse
import com.jayant.glassflow.nativeapp.GlassApi
import com.jayant.glassflow.nativeapp.PersonalizedHomeResponse
import com.jayant.glassflow.nativeapp.PlaylistDetail
import com.jayant.glassflow.nativeapp.PlaylistSummary
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.UnifiedSearchResponse
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn
import kotlinx.coroutines.delay

private val SEED_ARTISTS = listOf(
    "The Weeknd", "SZA", "Kendrick Lamar", "Tame Impala",
    "Arijit Singh", "Fred again..", "Frank Ocean", "Arctic Monkeys",
    "Billie Eilish", "Daft Punk", "Lana Del Rey", "Drake",
)

private data class GenreCardSpec(
    val title: String,
    val start: Color,
    val end: Color,
    val icon: ImageVector,
    val accentGlow: Color,
)

private val GENRE_CARDS = listOf(
    GenreCardSpec("Hip-Hop", Color(0xFF7C2D12), Color(0xFF3E1C14), Icons.Rounded.MicExternalOn, Color(0xFFFB923C)),
    GenreCardSpec("R&B & Soul", Color(0xFF831843), Color(0xFF3B152A), Icons.Rounded.Favorite, Color(0xFFF472B6)),
    GenreCardSpec("Indie & Alt", Color(0xFF065F46), Color(0xFF102A22), Icons.Rounded.Album, Color(0xFF34D399)),
    GenreCardSpec("Electronic", Color(0xFF1E3A8A), Color(0xFF122338), Icons.Rounded.ElectricBolt, Color(0xFF60A5FA)),
    GenreCardSpec("Pop", Color(0xFF581C87), Color(0xFF28133A), Icons.Rounded.AutoAwesome, Color(0xFFC084FC)),
    GenreCardSpec("Rock", Color(0xFF7F1D1D), Color(0xFF321316), Icons.Rounded.GraphicEq, Color(0xFFF87171)),
    GenreCardSpec("Lo-Fi", Color(0xFF312E81), Color(0xFF181C2E), Icons.Rounded.Headphones, Color(0xFF818CF8)),
    GenreCardSpec("Bollywood", Color(0xFF78350F), Color(0xFF2E2212), Icons.Rounded.Movie, Color(0xFFFBBF24)),
    GenreCardSpec("Late Night", Color(0xFF1E293B), Color(0xFF0F141E), Icons.Rounded.Bedtime, Color(0xFF94A3B8)),
    GenreCardSpec("Synthwave", Color(0xFF701A75), Color(0xFF261233), Icons.Rounded.MusicNote, Color(0xFFE879F9)),
)

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    home: PersonalizedHomeResponse?,
    likedKeys: Set<String>,
    tasteArtists: List<String>,
    loading: Boolean,
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    contentBottomPad: androidx.compose.ui.unit.Dp,
    onRefresh: () -> Unit,
    onOpenDevices: () -> Unit,
    onOpenSettings: () -> Unit,
    onToggleTasteArtist: (String) -> Unit,
    onPlayTracks: (List<Track>, Int) -> Unit,
    onPlayAndExpand: (List<Track>, Int) -> Unit,
    onTogglePlayPause: () -> Unit,
    onToggleLike: (Track) -> Unit,
    onOpenAlbum: (ExploreAlbum) -> Unit,
    onOpenMix: (PlaylistDetail) -> Unit,
    onOpenArtist: (String, String?) -> Unit,
) {
    var tunerOpen by remember { mutableStateOf(false) }

    PullToRefreshBox(
        isRefreshing = loading && home != null,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 10.dp, bottom = contentBottomPad, start = 14.dp, end = 14.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            item {
                Column {
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "Home",
                            color = palette.textPrimary,
                            fontSize = 32.sp,
                            fontWeight = FontWeight.ExtraBold,
                            modifier = Modifier.weight(1f),
                        )
                        CircleHeaderButton(
                            icon = Icons.Rounded.Devices,
                            contentDescription = "Glass Connect",
                            active = false,
                            palette = palette,
                            accent = accent,
                            onClick = onOpenDevices,
                        )
                        Spacer(Modifier.width(8.dp))
                        CircleHeaderButton(
                            icon = Icons.Rounded.Tune,
                            contentDescription = "Tune Taste",
                            active = tunerOpen,
                            palette = palette,
                            accent = accent,
                            onClick = { tunerOpen = !tunerOpen },
                        )
                        Spacer(Modifier.width(8.dp))
                        CircleHeaderButton(
                            icon = Icons.Rounded.Settings,
                            contentDescription = "Settings",
                            active = false,
                            palette = palette,
                            accent = accent,
                            onClick = onOpenSettings,
                        )
                    }
                AnimatedVisibility(visible = tunerOpen, enter = fadeIn(), exit = fadeOut()) {
                    Column(
                        modifier = Modifier
                            .padding(top = 12.dp)
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(22.dp))
                            .background(palette.surfaceStrong)
                            .border(1.dp, palette.border, RoundedCornerShape(22.dp))
                            .padding(14.dp),
                    ) {
                        Text("Tune Your Recommendations", color = palette.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text("Tap artists you love for better mixes.", color = palette.textSecondary, fontSize = 12.5.sp)
                        Spacer(Modifier.height(10.dp))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SEED_ARTISTS.forEach { name ->
                                val selected = tasteArtists.any { it.equals(name, ignoreCase = true) }
                                Box(
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(if (selected) accent else palette.surface)
                                        .border(1.dp, if (selected) accent else palette.border, CircleShape)
                                        .clickable { onToggleTasteArtist(name) }
                                        .padding(horizontal = 14.dp, vertical = 9.dp),
                                ) {
                                    Text(name, color = if (selected) contrastOn(accent) else palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                }
                            }
                        }
                    }
                }
            }
        }

        val recTracks = home?.recommendedTracks.orEmpty()
        if (recTracks.isNotEmpty()) {
            item {
                QuickPicksStack(
                    tracks = recTracks,
                    likedKeys = likedKeys,
                    activeTrackKey = activeTrackKey,
                    isPlaying = isPlaying,
                    palette = palette,
                    accent = accent,
                    onPlayOnly = onPlayTracks,
                    onPlayAndExpand = onPlayAndExpand,
                    onTogglePlayPause = onTogglePlayPause,
                    onToggleLike = onToggleLike,
                )
            }
        } else if (loading) {
            item {
                Box(Modifier.fillMaxWidth().height(200.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = accent)
                }
            }
        }

        val because = home?.becauseYouListened
        if (because != null && because.tracks.isNotEmpty()) {
            item {
                val heading = if (because.seedArtist.isNotBlank()) {
                    "Because You Listened to ${because.seedArtist}"
                } else {
                    "Because You Listened"
                }
                Text(
                    heading,
                    color = palette.textPrimary,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.3).sp,
                    modifier = Modifier.clickable(enabled = because.seedArtist.isNotBlank()) {
                        onOpenArtist(because.seedArtist, null)
                    },
                )
                if (because.subtitle.isNotBlank()) {
                    Text(
                        because.subtitle,
                        color = palette.textSecondary,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.height(10.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    itemsIndexed(because.tracks) { idx, tr ->
                        Column(
                            modifier = Modifier
                                .width(146.dp)
                                .clickable { onPlayTracks(because.tracks, idx) },
                        ) {
                            AsyncImage(
                                model = tr.bestArtwork,
                                contentDescription = tr.title,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(146.dp)
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(palette.bgElevated)
                                    .border(0.8.dp, palette.border, RoundedCornerShape(18.dp)),
                            )
                            Spacer(Modifier.height(6.dp))
                            Text(
                                tr.title,
                                color = palette.textPrimary,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 2.dp),
                            )
                            Text(
                                tr.artist,
                                color = palette.textSecondary,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 2.dp),
                            )
                        }
                    }
                }
            }
        }

        val picks = home?.pickAlbums.orEmpty()
        if (picks.isNotEmpty()) {
            item {
                SectionHeader("Top Picks for You", palette)
                Spacer(Modifier.height(10.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(picks) { alb ->
                        AlbumSquareCard(album = alb, palette = palette, width = 204.dp, onClick = { onOpenAlbum(alb) })
                    }
                }
            }
        }

        val mixes = home?.dailyMixes.orEmpty()
        if (mixes.isNotEmpty()) {
            item {
                SectionHeader("Made For You", palette)
                Spacer(Modifier.height(10.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(mixes) { mix ->
                        Column(
                            modifier = Modifier.width(156.dp).clickable { onOpenMix(mix) },
                        ) {
                            AsyncImage(
                                model = mix.cover.ifBlank { mix.tracks.firstOrNull()?.bestArtwork },
                                contentDescription = mix.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(156.dp)
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(palette.bgElevated)
                                    .border(0.8.dp, palette.border, RoundedCornerShape(18.dp)),
                            )
                            Spacer(Modifier.height(6.dp))
                            Text(mix.name, color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(mix.subtitle, color = palette.textSecondary, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ExploreScreen(
    explore: ExploreResponse?,
    loading: Boolean,
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    contentBottomPad: androidx.compose.ui.unit.Dp,
    onRefresh: () -> Unit,
    onOpenDevices: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenAlbum: (ExploreAlbum) -> Unit,
    onPlayTracks: (List<Track>, Int) -> Unit,
) {
    var mode by remember { mutableStateOf(0) } // 0 = Albums, 1 = Trending Tracks
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(10.dp))
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Explore", color = palette.textPrimary, fontSize = 32.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
            CircleHeaderButton(Icons.Rounded.Devices, "Glass Connect", false, palette, accent, onOpenDevices)
            Spacer(Modifier.width(8.dp))
            CircleHeaderButton(Icons.Rounded.Settings, "Settings", false, palette, accent, onOpenSettings)
        }
        Spacer(Modifier.height(10.dp))
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(palette.surface)
                .border(1.dp, palette.border, CircleShape)
                .padding(4.dp),
        ) {
            listOf("New Releases", "Trending Tracks").forEachIndexed { i, label ->
                val active = mode == i
                Box(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(if (active) accent else Color.Transparent)
                        .clickable { mode = i }
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    Text(label, color = if (active) contrastOn(accent) else palette.textSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
        Spacer(Modifier.height(14.dp))

        PullToRefreshBox(
            isRefreshing = loading && explore != null,
            onRefresh = onRefresh,
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            if (loading && explore == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = accent) }
            } else if (mode == 0) {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                    contentPadding = PaddingValues(bottom = contentBottomPad),
                ) {
                    items(explore?.hotAlbums.orEmpty()) { alb ->
                        AlbumSquareCard(album = alb, palette = palette, width = null, onClick = { onOpenAlbum(alb) })
                    }
                }
            } else {
                val tracks = explore?.hotTracks.orEmpty()
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = contentBottomPad),
                ) {
                    itemsIndexed(tracks) { idx, tr ->
                        TrackRowCard(
                            track = tr,
                            palette = palette,
                            accent = accent,
                            isCurrent = tr.stableKey == activeTrackKey,
                            isPlaying = isPlaying,
                            onClick = { onPlayTracks(tracks, idx) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun LibraryScreen(
    likedTracks: List<Track>,
    recentTracks: List<Track>,
    offlineTracks: List<Track> = emptyList(),
    offlineSizeMb: String = "0.0 MB",
    playlists: List<CustomPlaylist>,
    spotifyPlaylists: List<PlaylistSummary>,
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    contentBottomPad: androidx.compose.ui.unit.Dp,
    onOpenSettings: () -> Unit,
    onPlayTracks: (List<Track>, Int) -> Unit,
    onOpenPlaylist: (CustomPlaylist) -> Unit,
    onOpenSpotifyPlaylist: (PlaylistSummary) -> Unit,
    onCreatePlaylist: (String) -> Unit,
    onImportSpotifyUrl: (String) -> Unit,
    onClearRecent: () -> Unit,
    onRemoveOffline: (Track) -> Unit = {},
    onClearOffline: () -> Unit = {},
) {
    var mode by remember { mutableStateOf(0) } // 0 = Playlists, 1 = Liked, 2 = History, 3 = Offline
    val haptics = rememberGlassHaptics()
    var showCreate by remember { mutableStateOf(false) }
    var showImport by remember { mutableStateOf(false) }
    var inputText by remember { mutableStateOf("") }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(top = 10.dp, bottom = contentBottomPad, start = 14.dp, end = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Library", color = palette.textPrimary, fontSize = 32.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                CircleHeaderButton(Icons.Rounded.Settings, "Settings", false, palette, accent, onOpenSettings)
            }
        }
        item {
            LazyRow(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(palette.surface)
                    .border(1.dp, palette.border, CircleShape)
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val tabs = listOf("Playlists", "Liked", "History", "Offline")
                itemsIndexed(tabs) { i, label ->
                    val active = mode == i
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (active) accent else Color.Transparent)
                            .clickable {
                                if (mode != i) haptics.tick()
                                mode = i
                            }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                    ) {
                        Text(
                            label,
                            color = if (active) contrastOn(accent) else palette.textSecondary,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        if (mode == 0) {
            item {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PillButton("New Playlist", Icons.Rounded.Add, palette, accentStyle = true, accent = accent) {
                        inputText = ""; showCreate = true; showImport = false
                    }
                    PillButton("Import Spotify", Icons.Rounded.Link, palette) {
                        inputText = ""; showImport = true; showCreate = false
                    }
                }
            }

            if (showCreate || showImport) {
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(18.dp))
                            .background(palette.surfaceStrong)
                            .border(1.dp, palette.border, RoundedCornerShape(18.dp))
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = inputText,
                            onValueChange = { inputText = it },
                            placeholder = { Text(if (showCreate) "Playlist name" else "Paste Spotify playlist URL") },
                            singleLine = true,
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedTextColor = palette.textPrimary,
                                unfocusedTextColor = palette.textPrimary,
                                focusedPlaceholderColor = palette.textSecondary,
                                unfocusedPlaceholderColor = palette.textSecondary,
                                focusedBorderColor = accent,
                                unfocusedBorderColor = palette.border,
                                cursorColor = accent,
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(accent)
                                .clickable {
                                    val v = inputText.trim()
                                    if (v.isNotEmpty()) {
                                        if (showCreate) onCreatePlaylist(v) else onImportSpotifyUrl(v)
                                        showCreate = false; showImport = false; inputText = ""
                                    }
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                        ) {
                            Text(if (showCreate) "Add" else "Import", color = contrastOn(accent), fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            if (playlists.isEmpty() && spotifyPlaylists.isEmpty()) {
                item {
                    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        Text("Create a playlist or import one from Spotify.", color = palette.textSecondary, fontSize = 14.sp)
                    }
                }
            } else {
                items(playlists) { pl ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(18.dp))
                            .background(palette.surface)
                            .border(0.8.dp, palette.border, RoundedCornerShape(18.dp))
                            .clickable { onOpenPlaylist(pl) }
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AsyncImage(
                            model = pl.cover.ifBlank { pl.tracks.firstOrNull()?.bestArtwork },
                            contentDescription = pl.name,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.size(50.dp).clip(RoundedCornerShape(12.dp)).background(palette.bgElevated),
                        )
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(pl.name, color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${pl.tracks.size} songs", color = palette.textSecondary, fontSize = 12.5.sp)
                        }
                    }
                }
                if (spotifyPlaylists.isNotEmpty()) {
                    item {
                        Spacer(Modifier.height(6.dp))
                        SectionHeader("Spotify Playlists", palette)
                    }
                    items(spotifyPlaylists) { sp ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(18.dp))
                                .background(palette.surface)
                                .border(0.8.dp, palette.border, RoundedCornerShape(18.dp))
                                .clickable { onOpenSpotifyPlaylist(sp) }
                                .padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            AsyncImage(
                                model = sp.cover,
                                contentDescription = sp.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(50.dp).clip(RoundedCornerShape(12.dp)).background(palette.bgElevated),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(sp.name, color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(if (sp.trackCount > 0) "${sp.trackCount} songs" else sp.subtitle.ifBlank { "Spotify" }, color = palette.textSecondary, fontSize = 12.5.sp)
                            }
                        }
                    }
                }
            }
        } else if (mode == 1) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Favorite, null, tint = Color(0xFFFB7185), modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    SectionHeader("Liked Songs (${likedTracks.size})", palette)
                }
            }

            if (likedTracks.isEmpty()) {
                item {
                    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        Text("Tap the heart on any song to save it here.", color = palette.textSecondary, fontSize = 14.sp)
                    }
                }
            } else {
                itemsIndexed(likedTracks) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = tr.stableKey == activeTrackKey,
                        isPlaying = isPlaying,
                        onClick = { onPlayTracks(likedTracks, idx) },
                    )
                }
            }
        } else if (mode == 2) {
            item {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.History, null, tint = palette.textSecondary, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "History (${recentTracks.size})",
                        color = palette.textPrimary,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                    )
                    if (recentTracks.isNotEmpty()) {
                        PillButton("Clear", Icons.Rounded.DeleteOutline, palette, onClick = onClearRecent)
                    }
                }
            }

            if (recentTracks.isEmpty()) {
                item {
                    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        Text("Songs you play will appear here.", color = palette.textSecondary, fontSize = 14.sp)
                    }
                }
            } else {
                itemsIndexed(recentTracks) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = tr.stableKey == activeTrackKey,
                        isPlaying = isPlaying,
                        onClick = { onPlayTracks(recentTracks, idx) },
                    )
                }
            }
        } else {
            item {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.CloudDone, null, tint = accent, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "Offline (${offlineTracks.size})",
                            color = palette.textPrimary,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(offlineSizeMb, color = palette.textSecondary, fontSize = 12.sp)
                    }
                    if (offlineTracks.isNotEmpty()) {
                        PillButton("Clear", Icons.Rounded.DeleteOutline, palette, onClick = onClearOffline)
                    }
                }
            }

            if (offlineTracks.isEmpty()) {
                item {
                    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        Text("Tap More (•••) → Save Offline on any song.", color = palette.textSecondary, fontSize = 14.sp)
                    }
                }
            } else {
                itemsIndexed(offlineTracks) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = tr.stableKey == activeTrackKey,
                        isPlaying = isPlaying,
                        onClick = { onPlayTracks(offlineTracks, idx) },
                        trailing = {
                            IconButton(onClick = { onRemoveOffline(tr) }, modifier = Modifier.size(36.dp)) {
                                Icon(Icons.Rounded.DeleteOutline, contentDescription = "Remove offline", tint = palette.textSecondary, modifier = Modifier.size(18.dp))
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
fun SearchScreen(
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    contentBottomPad: androidx.compose.ui.unit.Dp,
    onOpenSettings: () -> Unit,
    onPlayTracks: (List<Track>, Int) -> Unit,
    onOpenAlbum: (ExploreAlbum) -> Unit,
    onOpenArtist: (String, String?) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var searching by remember { mutableStateOf(false) }
    var results by remember { mutableStateOf<UnifiedSearchResponse?>(null) }

    LaunchedEffect(query) {
        val q = query.trim()
        if (q.length < 2) {
            results = null
            searching = false
            return@LaunchedEffect
        }
        delay(280L)
        searching = true
        results = try { GlassApi.searchAll(q) } catch (_: Throwable) { null }
        searching = false
    }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(10.dp))
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Search", color = palette.textPrimary, fontSize = 32.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
            CircleHeaderButton(Icons.Rounded.Settings, "Settings", false, palette, accent, onOpenSettings)
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            leadingIcon = { Icon(Icons.Rounded.Search, null, tint = palette.textSecondary) },
            placeholder = { Text("Artists, albums, songs, and more") },
            singleLine = true,
            shape = CircleShape,
            colors = OutlinedTextFieldDefaults.colors(
                focusedTextColor = palette.textPrimary,
                unfocusedTextColor = palette.textPrimary,
                focusedPlaceholderColor = palette.textSecondary,
                unfocusedPlaceholderColor = palette.textSecondary,
                focusedBorderColor = accent,
                unfocusedBorderColor = palette.border,
                cursorColor = accent,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(16.dp))

        if (query.trim().length < 2) {
            SectionHeader("Browse Categories", palette)
            Spacer(Modifier.height(10.dp))
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                contentPadding = PaddingValues(bottom = contentBottomPad),
            ) {
                items(GENRE_CARDS) { card ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(96.dp)
                            .clip(RoundedCornerShape(22.dp))
                            .background(Brush.linearGradient(listOf(card.start, card.end)))
                            .border(0.8.dp, card.accentGlow.copy(alpha = 0.28f), RoundedCornerShape(22.dp))
                            .clickable { query = card.title },
                    ) {
                        // Subtle radial glow halo
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .size(86.dp)
                                .clip(CircleShape)
                                .background(
                                    Brush.radialGradient(
                                        listOf(card.accentGlow.copy(alpha = 0.28f), Color.Transparent)
                                    )
                                ),
                        )
                        // Angled glass badge icon on right
                        Box(
                            modifier = Modifier
                                .align(Alignment.CenterEnd)
                                .padding(end = 10.dp, bottom = 6.dp)
                                .size(48.dp)
                                .rotate(-12f)
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.White.copy(alpha = 0.14f))
                                .border(0.8.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(14.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(card.icon, null, tint = Color.White.copy(alpha = 0.92f), modifier = Modifier.size(26.dp))
                        }
                        Text(
                            card.title,
                            color = Color.White,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.align(Alignment.BottomStart).padding(14.dp),
                        )
                    }
                }
            }
        } else if (searching && results == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = accent) }
        } else {
            val res = results
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(bottom = contentBottomPad),
            ) {
                val uniqueArtists = res?.artists.orEmpty().distinctBy { it.name.trim().lowercase() }
                if (uniqueArtists.isNotEmpty()) {
                    item {
                        SectionHeader("Artists", palette)
                        Spacer(Modifier.height(8.dp))
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            items(uniqueArtists) { ar ->
                                ArtistAvatarCard(
                                    artist = ar,
                                    palette = palette,
                                    onClick = { onOpenArtist(ar.name, ar.id.takeIf { it.isNotBlank() }) },
                                )
                            }
                        }
                    }
                }
                if (!res?.albums.isNullOrEmpty()) {
                    item {
                        SectionHeader("Albums", palette)
                        Spacer(Modifier.height(8.dp))
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            items(res!!.albums) { alb ->
                                AlbumSquareCard(album = alb, palette = palette, width = 140.dp, onClick = { onOpenAlbum(alb) })
                            }
                        }
                    }
                }
                if (!res?.tracks.isNullOrEmpty()) {
                    item { SectionHeader("Songs", palette) }
                    itemsIndexed(res!!.tracks) { idx, tr ->
                        TrackRowCard(
                            track = tr,
                            palette = palette,
                            accent = accent,
                            isCurrent = tr.stableKey == activeTrackKey,
                            isPlaying = isPlaying,
                            onClick = { onPlayTracks(res.tracks, idx) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionHeader(title: String, palette: GlassPalette) {
    Text(title, color = palette.textPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp)
}

@Composable
private fun CircleHeaderButton(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDescription: String,
    active: Boolean,
    palette: GlassPalette,
    accent: Color,
    onClick: () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(if (active) accent else palette.surface)
            .border(0.8.dp, if (active) accent else palette.border, CircleShape),
    ) {
        Icon(
            icon,
            contentDescription = contentDescription,
            tint = if (active) contrastOn(accent) else palette.textPrimary,
            modifier = Modifier.size(19.dp),
        )
    }
}

@Composable
private fun PillButton(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    palette: GlassPalette,
    accentStyle: Boolean = false,
    accent: Color = palette.defaultAccent,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(if (accentStyle) accent else palette.surface)
            .border(1.dp, if (accentStyle) accent else palette.border, CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = if (accentStyle) contrastOn(accent) else palette.textPrimary, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(label, color = if (accentStyle) contrastOn(accent) else palette.textPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
    }
}
