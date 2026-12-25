package com.jayant.glassflow.nativeapp.ui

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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.jayant.glassflow.nativeapp.ArtistDetail
import com.jayant.glassflow.nativeapp.ArtistSummary
import com.jayant.glassflow.nativeapp.ExploreAlbum
import com.jayant.glassflow.nativeapp.Track
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArtistDetailSheet(
    artist: ArtistDetail,
    palette: GlassPalette,
    accent: Color,
    activeTrackKey: String?,
    isPlaying: Boolean,
    onDismiss: () -> Unit,
    onPlayTracks: (List<Track>, Int) -> Unit,
    onOpenAlbum: (ExploreAlbum) -> Unit,
    onOpenArtist: (String, String?) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.surfaceStrong,
        contentColor = palette.textPrimary,
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxWidth().heightIn(max = 680.dp),
            contentPadding = PaddingValues(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(196.dp)
                        .padding(horizontal = 16.dp)
                        .clip(RoundedCornerShape(24.dp))
                        .background(palette.bgElevated),
                ) {
                    val heroImg = artist.banner.ifBlank { artist.picture }
                    if (heroImg.isNotBlank()) {
                        AsyncImage(
                            model = heroImg,
                            contentDescription = artist.name,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    listOf(
                                        Color.Black.copy(alpha = 0.10f),
                                        Color.Black.copy(alpha = 0.78f),
                                    )
                                )
                            ),
                    )
                    Row(
                        modifier = Modifier.align(Alignment.BottomStart).padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (artist.picture.isNotBlank()) {
                            AsyncImage(
                                model = artist.picture,
                                contentDescription = artist.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(58.dp)
                                    .clip(CircleShape)
                                    .border(1.5.dp, Color.White.copy(alpha = 0.55f), CircleShape),
                            )
                            Spacer(Modifier.width(12.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = artist.name,
                                color = Color.White,
                                fontSize = 24.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val stats = buildList {
                                if (artist.fans > 0) add("${formatFans(artist.fans)} fans")
                                if (artist.albumCount > 0) add("${artist.albumCount} releases")
                            }.joinToString(" · ")
                            if (stats.isNotEmpty()) {
                                Text(stats, color = Color.White.copy(alpha = 0.78f), fontSize = 12.5.sp)
                            }
                        }
                    }
                }
            }

            if (artist.topTracks.isNotEmpty()) {
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .clip(CircleShape)
                                .background(accent)
                                .clickable { onPlayTracks(artist.topTracks, 0) }
                                .padding(vertical = 12.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.PlayArrow, null, tint = contrastOn(accent), modifier = Modifier.size(20.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Play Top Songs", color = contrastOn(accent), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                        }
                        Row(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(palette.surface)
                                .border(0.8.dp, palette.border, CircleShape)
                                .clickable { onPlayTracks(artist.topTracks.shuffled(), 0) }
                                .padding(horizontal = 18.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.Shuffle, null, tint = palette.textPrimary, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Shuffle", color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        }
                    }
                }

                item {
                    Text(
                        "Top Tracks",
                        color = palette.textPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
                itemsIndexed(artist.topTracks.take(10)) { idx, tr ->
                    TrackRowCard(
                        track = tr,
                        palette = palette,
                        accent = accent,
                        isCurrent = tr.stableKey == activeTrackKey,
                        isPlaying = isPlaying,
                        onClick = { onPlayTracks(artist.topTracks, idx) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }

            if (artist.albums.isNotEmpty()) {
                item {
                    Text(
                        "Albums & Singles",
                        color = palette.textPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                    Spacer(Modifier.height(10.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        items(artist.albums) { alb ->
                            AlbumSquareCard(
                                album = alb,
                                palette = palette,
                                width = 144.dp,
                                onClick = { onOpenAlbum(alb) },
                            )
                        }
                    }
                }
            }

            if (artist.relatedArtists.isNotEmpty()) {
                item {
                    Text(
                        "Fans Also Like",
                        color = palette.textPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                    Spacer(Modifier.height(10.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        items(artist.relatedArtists) { rel ->
                            ArtistAvatarCard(
                                artist = rel,
                                palette = palette,
                                onClick = { onOpenArtist(rel.name, rel.id.takeIf { it.isNotBlank() }) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ArtistAvatarCard(
    artist: ArtistSummary,
    palette: GlassPalette,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.width(92.dp).clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AsyncImage(
            model = artist.picture,
            contentDescription = artist.name,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(82.dp)
                .clip(CircleShape)
                .background(palette.bgElevated)
                .border(0.8.dp, palette.border, CircleShape),
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = artist.name,
            color = palette.textPrimary,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

private fun formatFans(fans: Long): String = when {
    fans >= 1_000_000L -> String.format("%.1fM", fans / 1_000_000.0)
    fans >= 1_000L -> String.format("%.1fK", fans / 1_000.0)
    else -> fans.toString()
}
