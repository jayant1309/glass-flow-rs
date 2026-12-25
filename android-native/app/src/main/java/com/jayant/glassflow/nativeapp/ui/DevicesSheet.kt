package com.jayant.glassflow.nativeapp.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.LaptopMac
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jayant.glassflow.nativeapp.ConnectDeviceInfo
import com.jayant.glassflow.nativeapp.ConnectPeerDevice
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DevicesBottomSheet(
    selfInfo: ConnectDeviceInfo?,
    peers: List<ConnectPeerDevice>,
    activeRemotePeerId: String?,
    scanning: Boolean,
    statusMessage: String?,
    palette: GlassPalette,
    accent: Color,
    onDismiss: () -> Unit,
    onScan: () -> Unit,
    onSelectLocal: () -> Unit,
    onControlPeer: (ConnectPeerDevice) -> Unit,
    onTransfer: (ConnectPeerDevice) -> Unit,
    onPullHere: (ConnectPeerDevice) -> Unit,
    onAddManualPeer: (host: String, port: Int?, pin: String?) -> Unit,
) {
    var hostInput by remember { mutableStateOf("") }
    var pinInput by remember { mutableStateOf("") }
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
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Devices, null, tint = accent, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Text(
                    "Glass Connect",
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.textPrimary,
                    modifier = Modifier.weight(1f),
                )
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(palette.surface)
                        .border(0.8.dp, palette.border, CircleShape)
                        .clickable(enabled = !scanning) {
                            haptics.tick()
                            onScan()
                        }
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (scanning) {
                        CircularProgressIndicator(strokeWidth = 2.dp, color = accent, modifier = Modifier.size(14.dp))
                    } else {
                        Icon(Icons.Rounded.Refresh, null, tint = palette.textPrimary, modifier = Modifier.size(15.dp))
                    }
                    Spacer(Modifier.width(6.dp))
                    Text(if (scanning) "Scanning…" else "Scan", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
                }
            }

            if (selfInfo != null) {
                val isLocalActive = activeRemotePeerId == null
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(if (isLocalActive) accent.copy(alpha = 0.14f) else palette.surface)
                        .border(1.dp, if (isLocalActive) accent.copy(alpha = 0.45f) else palette.border, RoundedCornerShape(18.dp))
                        .clickable(onClick = onSelectLocal)
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(deviceIcon(selfInfo.deviceType), null, tint = if (isLocalActive) accent else palette.textPrimary, modifier = Modifier.size(26.dp))
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(selfInfo.name.ifBlank { "This Phone" }, color = palette.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        Text(
                            "This device · ${selfInfo.ip}:${selfInfo.port}",
                            color = palette.textSecondary,
                            fontSize = 12.sp,
                        )
                    }
                    if (isLocalActive) {
                        Box(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(accent)
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text("ACTIVE", color = contrastOn(accent), fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.6.sp)
                        }
                    } else {
                        Text("Use Local", color = accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            if (!statusMessage.isNullOrBlank()) {
                Text(statusMessage, color = palette.textSecondary, fontSize = 12.5.sp)
            }

            Text("Devices on Wi-Fi (${peers.size})", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)

            if (peers.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(palette.surface)
                        .border(0.8.dp, palette.border, RoundedCornerShape(18.dp))
                        .padding(vertical = 22.dp, horizontal = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        "No other Glass Flow devices found yet.\nMake sure both are on the same Wi-Fi, or add an IP below.",
                        color = palette.textSecondary,
                        fontSize = 13.sp,
                    )
                }
            } else {
                peers.forEach { peer ->
                    val isControlling = peer.deviceId == activeRemotePeerId
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(18.dp))
                            .background(if (isControlling) accent.copy(alpha = 0.16f) else palette.surface)
                            .border(
                                if (isControlling) 1.dp else 0.8.dp,
                                if (isControlling) accent.copy(alpha = 0.5f) else palette.border,
                                RoundedCornerShape(18.dp),
                            )
                            .clickable { onControlPeer(peer) }
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(deviceIcon(peer.deviceType), null, tint = if (isControlling) accent else palette.textPrimary, modifier = Modifier.size(24.dp))
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(peer.name.ifBlank { peer.ip }, color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                val sub = if (peer.nowPlayingTitle.isNotBlank()) {
                                    "${peer.nowPlayingTitle} · ${peer.nowPlayingArtist}"
                                } else {
                                    "${peer.ip}:${peer.port} · Idle"
                                }
                                Text(sub, color = palette.textSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            if (isControlling) {
                                Box(
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(accent)
                                        .padding(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    Text("CONTROL", color = contrastOn(accent), fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.5.sp)
                                }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(CircleShape)
                                    .background(if (isControlling) accent else palette.bgElevated)
                                    .border(0.8.dp, if (isControlling) accent else palette.border, CircleShape)
                                    .clickable { onControlPeer(peer) }
                                    .padding(vertical = 8.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    if (isControlling) "Controlling" else "Control",
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (isControlling) contrastOn(accent) else palette.textPrimary,
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(CircleShape)
                                    .background(palette.bgElevated)
                                    .border(0.8.dp, palette.border, CircleShape)
                                    .clickable { onTransfer(peer) }
                                    .padding(vertical = 8.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("Send", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
                            }
                            if (peer.isPlaying || peer.nowPlayingTitle.isNotBlank()) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(CircleShape)
                                        .background(accent.copy(alpha = 0.22f))
                                        .border(0.8.dp, accent.copy(alpha = 0.45f), CircleShape)
                                        .clickable { onPullHere(peer) }
                                        .padding(vertical = 8.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text("Pull Here", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                                }
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(2.dp))
            Text("Add Device Manually", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = hostInput,
                    onValueChange = { hostInput = it },
                    placeholder = { Text("192.168.1.10:17420") },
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
                OutlinedTextField(
                    value = pinInput,
                    onValueChange = { pinInput = it.filter(Char::isDigit).take(4) },
                    placeholder = { Text("PIN") },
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
                    modifier = Modifier.width(84.dp),
                )
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(accent)
                        .clickable {
                            val raw = hostInput.trim()
                            if (raw.isNotEmpty()) {
                                val parts = raw.split(":")
                                val host = parts[0].trim()
                                val port = parts.getOrNull(1)?.toIntOrNull()
                                onAddManualPeer(host, port, pinInput.trim().takeIf { it.isNotEmpty() })
                                hostInput = ""
                                pinInput = ""
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Add, "Add device", tint = contrastOn(accent))
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

private fun deviceIcon(type: String) = when (type.lowercase()) {
    "desktop", "mac", "macos", "windows", "linux" -> Icons.Rounded.LaptopMac
    "tv", "firetv" -> Icons.Rounded.Tv
    else -> Icons.Rounded.PhoneAndroid
}
