package com.jayant.glassflow.nativeapp.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Repeat
import androidx.compose.material.icons.rounded.RepeatOne
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import com.jayant.glassflow.nativeapp.SpotifyAuth
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.AudioQuality
import com.jayant.glassflow.nativeapp.BuildConfig
import com.jayant.glassflow.nativeapp.CloudStatusResponse
import com.jayant.glassflow.nativeapp.CustomPlaylist
import com.jayant.glassflow.nativeapp.PlaybackUiState
import com.jayant.glassflow.nativeapp.PlaylistDetail
import com.jayant.glassflow.nativeapp.RepeatMode
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.UpdateInfo
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.GlassThemes
import com.jayant.glassflow.nativeapp.theme.contrastOn

@Composable
fun LyricsPanelCard(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    onSeek: (Long) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val track = playback.activeTrack
    val lyrics = playback.lyrics
    val density = LocalDensity.current
    val flipAnim = remember { Animatable(0f) }

    // 3D cover flip whenever track switches while Lyrics is open
    LaunchedEffect(track?.stableKey) {
        flipAnim.snapTo(0f)
        flipAnim.animateTo(360f, animationSpec = tween(durationMillis = 520))
    }

    val curSec = playback.positionMs / 1000.0
    val activeIdx = remember(lyrics, curSec) {
        if (lyrics == null || !lyrics.synced || lyrics.lines.isEmpty()) -1
        else {
            var idx = -1
            for (i in lyrics.lines.indices) {
                if (lyrics.lines[i].time <= curSec + 0.15) idx = i else break
            }
            idx
        }
    }

    val listState = rememberLazyListState()
    LaunchedEffect(activeIdx) {
        if (activeIdx >= 0) {
            listState.animateScrollToItem((activeIdx - 2).coerceAtLeast(0))
        }
    }

    val shape = RoundedCornerShape(28.dp)
    Column(
        modifier = modifier
            .fillMaxSize()
            .clip(shape)
            .background(palette.surfaceStrong)
            .border(1.dp, palette.border, shape)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        // Docked mini cover header (3D flip on track change)
        Row(
            modifier = Modifier.fillMaxWidth().clickable(onClick = onClose).padding(bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AsyncImage(
                model = track?.bestArtwork,
                contentDescription = track?.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(48.dp)
                    .graphicsLayer {
                        rotationY = flipAnim.value
                        cameraDistance = 12f * density.density
                    }
                    .clip(RoundedCornerShape(12.dp))
                    .background(palette.bgElevated),
            )
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    track?.title ?: "",
                    color = palette.textPrimary,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    track?.artist ?: "",
                    color = palette.textSecondary,
                    fontSize = 12.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(accent.copy(alpha = 0.16f))
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    when {
                        lyrics?.karaoke == true -> "KARAOKE"
                        lyrics?.synced == true -> "SYNCED"
                        lyrics?.instrumental == true -> "INSTRUMENTAL"
                        else -> "LYRICS"
                    },
                    color = accent,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.8.sp,
                )
            }
        }
        HorizontalDivider(color = palette.border)
        Spacer(Modifier.height(10.dp))

        when {
            playback.lyricsLoading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = accent, strokeWidth = 2.5.dp)
            }
            lyrics == null || !lyrics.found -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("No lyrics found for this track", color = palette.textSecondary, fontSize = 14.sp)
            }
            lyrics.instrumental -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("Instrumental", color = palette.textPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            }
            lyrics.lines.isNotEmpty() -> Box(modifier = Modifier.fillMaxSize()) {
                LazyColumn(
                    state = listState,
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    contentPadding = PaddingValues(top = 12.dp, bottom = 44.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                itemsIndexed(lyrics.lines) { idx, line ->
                    val isActive = idx == activeIdx
                    val dist = if (activeIdx >= 0) kotlin.math.abs(idx - activeIdx) else 1
                    val targetAlpha = when {
                        !lyrics.synced -> 0.88f
                        isActive -> 1f
                        dist == 1 -> 0.54f
                        dist == 2 -> 0.34f
                        else -> 0.22f
                    }
                    val styledText = if (isActive && lyrics.karaoke && line.words.isNotEmpty()) {
                        androidx.compose.ui.text.buildAnnotatedString {
                            line.words.forEach { w ->
                                val lit = curSec >= w.start
                                pushStyle(
                                    androidx.compose.ui.text.SpanStyle(
                                        color = if (lit) palette.textPrimary else palette.textPrimary.copy(alpha = 0.34f),
                                        fontWeight = if (lit) FontWeight.ExtraBold else FontWeight.SemiBold,
                                    )
                                )
                                append(w.text)
                                pop()
                                if (w.spaceAfter) append(" ")
                            }
                        }
                    } else {
                        androidx.compose.ui.text.AnnotatedString(line.text)
                    }
                    Text(
                        text = styledText,
                        color = if (isActive) palette.textPrimary else palette.textPrimary.copy(alpha = targetAlpha),
                        fontSize = if (isActive) 22.sp else 18.sp,
                        fontWeight = if (isActive) FontWeight.ExtraBold else FontWeight.SemiBold,
                        lineHeight = if (isActive) 28.sp else 24.sp,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(enabled = lyrics.synced) {
                                onSeek((line.time * 1000.0).toLong())
                            }
                            .padding(vertical = 2.dp),
                    )
                }
                }
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(38.dp)
                        .background(Brush.verticalGradient(listOf(Color.Transparent, palette.surfaceStrong))),
                )
            }
            else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                item {
                    Text(
                        lyrics.plainLyrics,
                        color = palette.textPrimary,
                        fontSize = 16.sp,
                        lineHeight = 26.sp,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QueueBottomSheet(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onJump: (Int) -> Unit,
    onRemove: (Int) -> Unit,
    onClearUpcoming: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).heightIn(max = 560.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Up Next", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Text("${playback.queue.size} tracks", fontSize = 12.5.sp, color = palette.textSecondary)
                }
                IconButton(onClick = onClearUpcoming) {
                    Icon(Icons.Rounded.DeleteSweep, contentDescription = "Clear", tint = palette.textSecondary)
                }
            }
            Spacer(Modifier.height(10.dp))
            val queueListState = rememberLazyListState()
            LaunchedEffect(playback.activeIndex, playback.queue.size) {
                if (playback.activeIndex >= 0 && playback.activeIndex < playback.queue.size) {
                    queueListState.scrollToItem((playback.activeIndex - 2).coerceAtLeast(0))
                }
            }
            LazyColumn(
                state = queueListState,
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 28.dp),
            ) {
                itemsIndexed(playback.queue) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = idx == playback.activeIndex,
                        isPlaying = playback.isPlaying,
                        onClick = { onJump(idx) },
                        trailing = if (idx != playback.activeIndex) {
                            {
                                IconButton(onClick = { onRemove(idx) }, modifier = Modifier.size(36.dp)) {
                                    Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = palette.textSecondary, modifier = Modifier.size(18.dp))
                                }
                            }
                        } else null,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MoreBottomSheet(
    playback: PlaybackUiState,
    palette: GlassPalette,
    accent: Color,
    isRemote: Boolean = false,
    remoteDeviceName: String? = null,
    isOfflineSaved: Boolean = false,
    downloadingOffline: Boolean = false,
    eqEnabled: Boolean = false,
    eqPreset: String = "Flat",
    sleepLabel: String? = null,
    onDismiss: () -> Unit,
    onToggleShuffle: () -> Unit,
    onCycleRepeat: () -> Unit,
    onSelectQuality: (AudioQuality) -> Unit,
    onAddToPlaylist: () -> Unit,
    onOpenArtist: () -> Unit = {},
    onToggleOffline: () -> Unit = {},
    onOpenEq: () -> Unit = {},
    onOpenSleepTimer: () -> Unit = {},
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 6.dp)) {
            SheetActionRow(
                label = if (playback.shuffle) "Shuffle: On" else "Shuffle: Off",
                icon = Icons.Rounded.Shuffle,
                palette = palette,
                accent = if (playback.shuffle) accent else palette.textPrimary,
                onClick = onToggleShuffle,
            )
            SheetActionRow(
                label = when (playback.repeat) {
                    RepeatMode.OFF -> "Repeat: Off"
                    RepeatMode.ALL -> "Repeat: All"
                    RepeatMode.ONE -> "Repeat: One"
                },
                icon = if (playback.repeat == RepeatMode.ONE) Icons.Rounded.RepeatOne else Icons.Rounded.Repeat,
                palette = palette,
                accent = if (playback.repeat != RepeatMode.OFF) accent else palette.textPrimary,
                onClick = onCycleRepeat,
            )
            SheetActionRow(
                label = "Add to Playlist",
                icon = Icons.Rounded.Add,
                palette = palette,
                accent = palette.textPrimary,
                onClick = { onDismiss(); onAddToPlaylist() },
            )
            if (!isRemote && playback.activeTrack != null) {
                SheetActionRow(
                    label = when {
                        downloadingOffline -> "Saving Offline…"
                        isOfflineSaved -> "Saved Offline (Tap to Remove)"
                        else -> "Save Offline"
                    },
                    icon = if (isOfflineSaved) Icons.Rounded.CloudDone else Icons.Rounded.Download,
                    palette = palette,
                    accent = if (isOfflineSaved) accent else palette.textPrimary,
                    onClick = { if (!downloadingOffline) { onDismiss(); onToggleOffline() } },
                )
            }
            if (!isRemote) {
                SheetActionRow(
                    label = if (eqEnabled) "Equalizer: $eqPreset" else "Equalizer: Off",
                    icon = Icons.Rounded.GraphicEq,
                    palette = palette,
                    accent = if (eqEnabled) accent else palette.textPrimary,
                    onClick = { onDismiss(); onOpenEq() },
                )
                SheetActionRow(
                    label = if (!sleepLabel.isNullOrBlank()) "Sleep Timer: $sleepLabel" else "Sleep Timer: Off",
                    icon = Icons.Rounded.Timer,
                    palette = palette,
                    accent = if (!sleepLabel.isNullOrBlank()) accent else palette.textPrimary,
                    onClick = { onDismiss(); onOpenSleepTimer() },
                )
            }
            if (!playback.activeTrack?.artist.isNullOrBlank()) {
                SheetActionRow(
                    label = "Go to Artist",
                    icon = Icons.Rounded.Person,
                    palette = palette,
                    accent = palette.textPrimary,
                    onClick = { onDismiss(); onOpenArtist() },
                )
            }
            Spacer(Modifier.height(10.dp))
            Text(
                if (isRemote && !remoteDeviceName.isNullOrBlank()) "Audio Quality ($remoteDeviceName)" else "Audio Quality",
                color = palette.textSecondary,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AudioQuality.entries.forEach { q ->
                    val selected = playback.quality == q
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (selected) accent else palette.surface)
                            .border(1.dp, if (selected) accent else palette.border, RoundedCornerShape(14.dp))
                            .clickable { haptics.tick(); onSelectQuality(q) }
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            q.label,
                            color = if (selected) contrastOn(accent) else palette.textPrimary,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.sp,
                        )
                    }
                }
            }
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddToPlaylistSheet(
    playlists: List<CustomPlaylist>,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onPick: (String) -> Unit,
    onCreateAndAdd: (String) -> Unit,
) {
    var newName by remember { mutableStateOf("") }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp),
        ) {
            Text("Add to Playlist", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
            Spacer(Modifier.height(12.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = newName,
                    onValueChange = { newName = it },
                    placeholder = { Text("New playlist name") },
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
                        .clip(RoundedCornerShape(14.dp))
                        .background(accent)
                        .clickable {
                            if (newName.isNotBlank()) {
                                onCreateAndAdd(newName.trim())
                                onDismiss()
                            }
                        }
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                ) {
                    Text("Create", color = contrastOn(accent), fontWeight = FontWeight.SemiBold)
                }
            }
            Spacer(Modifier.height(14.dp))
            playlists.forEach { pl ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .clickable { onPick(pl.id); onDismiss() }
                        .padding(vertical = 12.dp, horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(pl.name, color = palette.textPrimary, fontSize = 15.sp, modifier = Modifier.weight(1f))
                    Text("${pl.tracks.size} songs", color = palette.textSecondary, fontSize = 12.5.sp)
                }
            }
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsBottomSheet(
    currentThemeId: String,
    currentQuality: AudioQuality,
    spotifyConnected: Boolean,
    spotifyClientId: String,
    updateInfo: UpdateInfo?,
    checkingUpdate: Boolean,
    downloadingUpdate: Boolean,
    downloadProgress: Float,
    cloudStatus: CloudStatusResponse? = null,
    cloudSyncing: Boolean = false,
    cloudMessage: String? = null,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onSelectTheme: (String) -> Unit,
    onSelectQuality: (AudioQuality) -> Unit,
    onConnectSpotify: (String) -> Unit,
    onSyncSpotify: () -> Unit,
    onDisconnectSpotify: () -> Unit,
    onCopyRedirect: () -> Unit,
    onCheckUpdate: () -> Unit,
    onInstallUpdate: (UpdateInfo) -> Unit,
    onCloudSaveConfig: (String, String) -> Unit = { _, _ -> },
    onCloudLogin: (String, String) -> Unit = { _, _ -> },
    onCloudSignup: (String, String) -> Unit = { _, _ -> },
    onCloudSyncNow: () -> Unit = {},
    onCloudLogout: () -> Unit = {},
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()
    val clipboard = LocalClipboardManager.current
    var clientIdInput by remember(spotifyClientId) { mutableStateOf(spotifyClientId) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp),
        ) {
            Text("Settings", fontSize = 22.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
            Spacer(Modifier.height(14.dp))
            Text("Theme", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            GlassThemes.chunked(2).forEach { pair ->
                Row(modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    pair.forEach { th ->
                        val active = th.id == currentThemeId
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(14.dp))
                                .background(if (active) accent.copy(alpha = 0.2f) else palette.surface)
                                .border(1.dp, if (active) accent else palette.border, RoundedCornerShape(14.dp))
                                .clickable { haptics.tick(); onSelectTheme(th.id) }
                                .padding(horizontal = 12.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(16.dp)
                                    .clip(CircleShape)
                                    .background(th.bg)
                                    .border(1.dp, th.defaultAccent.copy(alpha = 0.5f), CircleShape),
                            )
                            Spacer(Modifier.width(10.dp))
                            Text(th.label, color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                            if (active) Icon(Icons.Rounded.Check, null, tint = accent, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Text("Streaming Quality", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AudioQuality.entries.forEach { q ->
                    val active = q == currentQuality
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (active) accent else palette.surface)
                            .border(1.dp, if (active) accent else palette.border, RoundedCornerShape(14.dp))
                            .clickable { haptics.tick(); onSelectQuality(q) }
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(q.label, color = if (active) contrastOn(accent) else palette.textPrimary, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            CloudSyncSettingsCard(
                status = cloudStatus,
                syncing = cloudSyncing,
                message = cloudMessage,
                palette = palette,
                accent = accent,
                onSaveConfig = onCloudSaveConfig,
                onLogin = onCloudLogin,
                onSignup = onCloudSignup,
                onSyncNow = onCloudSyncNow,
                onLogout = onCloudLogout,
            )
            Spacer(Modifier.height(16.dp))
            Text("Spotify Connect", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(palette.surface)
                    .border(0.8.dp, palette.border, RoundedCornerShape(16.dp))
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (spotifyConnected) {
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Connected", color = Color(0xFF1DB954), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            Text("Syncs playlists, likes, and Home mixes.", color = palette.textSecondary, fontSize = 11.5.sp)
                        }
                        Button(
                            onClick = onSyncSpotify,
                            colors = ButtonDefaults.buttonColors(containerColor = accent, contentColor = contrastOn(accent)),
                            shape = CircleShape,
                        ) {
                            Text("Sync", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Row(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(palette.bgElevated)
                            .border(0.8.dp, palette.border, CircleShape)
                            .clickable(onClick = onDisconnectSpotify)
                            .padding(horizontal = 14.dp, vertical = 7.dp),
                    ) {
                        Text("Disconnect Spotify", color = palette.textSecondary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                } else {
                    Text(
                        "Redirect URI: ${SpotifyAuth.REDIRECT_URI}",
                        color = palette.textSecondary,
                        fontSize = 11.5.sp,
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.bgElevated)
                            .clickable {
                                clipboard.setText(AnnotatedString(SpotifyAuth.REDIRECT_URI))
                                onCopyRedirect()
                            }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                    OutlinedTextField(
                        value = clientIdInput,
                        onValueChange = { clientIdInput = it },
                        placeholder = { Text("Spotify Client ID (32-char hex)") },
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
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Button(
                        onClick = { onConnectSpotify(clientIdInput.trim()) },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1DB954), contentColor = Color.Black),
                        shape = CircleShape,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Connect Spotify", fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Text("App Updates", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(palette.surface)
                    .border(0.8.dp, palette.border, RoundedCornerShape(16.dp))
                    .padding(14.dp),
            ) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = when {
                                downloadingUpdate -> "Downloading ${updateInfo?.latestVersion.orEmpty()}…"
                                checkingUpdate -> "Checking GitHub Releases…"
                                updateInfo?.updateAvailable == true -> "Update ready: ${updateInfo.latestVersion}"
                                updateInfo != null -> updateInfo.message
                                else -> "Current version: ${BuildConfig.VERSION_NAME}"
                            },
                            color = palette.textPrimary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        val notes = updateInfo?.notes?.takeIf { updateInfo.updateAvailable && it.isNotBlank() }
                        if (notes != null) {
                            Spacer(Modifier.height(3.dp))
                            Text(notes, color = palette.textSecondary, fontSize = 11.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    Spacer(Modifier.width(10.dp))
                    val canInstall = updateInfo?.updateAvailable == true && !downloadingUpdate
                    Button(
                        onClick = {
                            if (canInstall && updateInfo != null) onInstallUpdate(updateInfo)
                            else onCheckUpdate()
                        },
                        enabled = !checkingUpdate && !downloadingUpdate,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (canInstall) accent else palette.bgElevated,
                            contentColor = if (canInstall) contrastOn(accent) else palette.textPrimary,
                        ),
                        shape = CircleShape,
                    ) {
                        Text(
                            text = when {
                                downloadingUpdate -> "${(downloadProgress * 100).toInt()}%"
                                checkingUpdate -> "Checking…"
                                canInstall -> "Install"
                                else -> "Check"
                            },
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                if (downloadingUpdate) {
                    Spacer(Modifier.height(10.dp))
                    LinearProgressIndicator(
                        progress = { downloadProgress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(5.dp).clip(CircleShape),
                        color = accent,
                        trackColor = palette.border,
                    )
                }
            }
            Spacer(Modifier.height(14.dp))
            Text("Glass Flow Native · ${BuildConfig.VERSION_NAME} · Rust + Jetpack Compose + Media3", color = palette.textSecondary, fontSize = 11.5.sp)
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CollectionDetailSheet(
    detail: PlaylistDetail,
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    onDismiss: () -> Unit,
    onPlayTrack: (List<Track>, Int) -> Unit,
    onOpenArtist: (String, String?) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberGlassHaptics()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).heightIn(max = 600.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                AsyncImage(
                    model = detail.cover.ifBlank { detail.tracks.firstOrNull()?.bestArtwork },
                    contentDescription = detail.name,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(72.dp).clip(RoundedCornerShape(16.dp)).background(palette.bgElevated),
                )
                Spacer(Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(detail.name, color = palette.textPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(
                        detail.artist ?: detail.subtitle,
                        color = if (!detail.artist.isNullOrBlank()) accent else palette.textSecondary,
                        fontSize = 13.sp,
                        fontWeight = if (!detail.artist.isNullOrBlank()) FontWeight.Medium else FontWeight.Normal,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.clickable(enabled = !detail.artist.isNullOrBlank()) {
                            detail.artist?.let { name ->
                                onDismiss()
                                onOpenArtist(name, detail.artistId)
                            }
                        },
                    )
                    Spacer(Modifier.height(6.dp))
                    Row(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(accent)
                            .clickable { if (detail.tracks.isNotEmpty()) { onPlayTrack(detail.tracks, 0); onDismiss() } }
                            .padding(horizontal = 14.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.PlayArrow, null, tint = contrastOn(accent), modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Play", color = contrastOn(accent), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 28.dp),
            ) {
                itemsIndexed(detail.tracks) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = tr.stableKey == activeTrackKey,
                        isPlaying = isPlaying,
                        onClick = { onPlayTrack(detail.tracks, idx); onDismiss() },
                    )
                }
            }
        }
    }
}

@Composable
private fun SheetActionRow(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    palette: GlassPalette,
    accent: Color,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 13.dp, horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = accent, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(14.dp))
        Text(label, color = palette.textPrimary, fontSize = 15.5.sp, fontWeight = FontWeight.Medium)
    }
}
