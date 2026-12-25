package com.jayant.glassflow.nativeapp.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jayant.glassflow.nativeapp.CloudStatusResponse
import com.jayant.glassflow.nativeapp.theme.GlassPalette
import com.jayant.glassflow.nativeapp.theme.contrastOn
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun CloudSyncSettingsCard(
    status: CloudStatusResponse?,
    syncing: Boolean,
    message: String?,
    palette: GlassPalette,
    accent: Color,
    onSaveConfig: (url: String, anonKey: String) -> Unit,
    onLogin: (email: String, password: String) -> Unit,
    onSignup: (email: String, password: String) -> Unit,
    onSyncNow: () -> Unit,
    onLogout: () -> Unit,
) {
    var showConfig by remember(status?.configured) { mutableStateOf(status?.configured != true) }
    var urlInput by remember(status?.supabaseUrl) { mutableStateOf(status?.supabaseUrl.orEmpty()) }
    var keyInput by remember { mutableStateOf("") }
    var emailInput by remember { mutableStateOf(status?.email.orEmpty()) }
    var passwordInput by remember { mutableStateOf("") }
    val haptics = rememberGlassHaptics()

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = palette.textPrimary,
        unfocusedTextColor = palette.textPrimary,
        focusedPlaceholderColor = palette.textSecondary,
        unfocusedPlaceholderColor = palette.textSecondary,
        focusedBorderColor = accent,
        unfocusedBorderColor = palette.border,
        cursorColor = accent,
    )
    val primaryBtnColors = ButtonDefaults.buttonColors(
        containerColor = accent,
        contentColor = contrastOn(accent),
        disabledContainerColor = palette.textPrimary.copy(alpha = 0.14f),
        disabledContentColor = palette.textSecondary.copy(alpha = 0.8f),
    )
    val outlinedBtnColors = ButtonDefaults.outlinedButtonColors(
        contentColor = palette.textPrimary,
        disabledContentColor = palette.textSecondary.copy(alpha = 0.65f),
    )
    val connectedColor = if (palette.isLight) Color(0xFF059669) else Color(0xFF34D399)

    Text("Glass Account & Cloud Sync", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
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
        if (status?.signedIn == true) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.CloudDone, null, tint = connectedColor, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(status.email.ifBlank { "Signed in" }, color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    val tsLabel = if (status.lastSyncMs > 0L) {
                        val fmt = SimpleDateFormat("MMM d, HH:mm", Locale.getDefault())
                        "Last synced ${fmt.format(Date(status.lastSyncMs))}"
                    } else "Not synced yet"
                    Text(tsLabel, color = palette.textSecondary, fontSize = 11.5.sp)
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { haptics.tap(); onSyncNow() },
                    enabled = !syncing,
                    colors = primaryBtnColors,
                    modifier = Modifier.weight(1f),
                ) {
                    if (syncing) {
                        CircularProgressIndicator(strokeWidth = 2.dp, color = contrastOn(accent), modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(8.dp))
                    } else {
                        Icon(Icons.Rounded.CloudSync, null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(if (syncing) "Syncing…" else "Sync Now", fontWeight = FontWeight.SemiBold)
                }
                OutlinedButton(
                    onClick = { haptics.tick(); onLogout() },
                    border = BorderStroke(1.dp, palette.border),
                    colors = outlinedBtnColors,
                    modifier = Modifier.weight(0.75f),
                ) {
                    Text("Sign Out", fontWeight = FontWeight.SemiBold)
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth().clickable { showConfig = !showConfig },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (status?.configured == true) "Supabase connected" else "Setup Supabase server",
                    color = if (status?.configured == true) connectedColor else palette.textPrimary,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                Text(if (showConfig) "Hide" else "Configure", color = accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }

            if (showConfig) {
                OutlinedTextField(
                    value = urlInput,
                    onValueChange = { urlInput = it },
                    placeholder = { Text("https://<ref>.supabase.co") },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = keyInput,
                    onValueChange = { keyInput = it },
                    placeholder = { Text(if (status?.hasAnonKey == true) "Anon key saved (paste to replace)" else "Supabase anon public key") },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(
                    onClick = {
                        haptics.confirm()
                        onSaveConfig(urlInput.trim(), keyInput.trim())
                        keyInput = ""
                    },
                    enabled = urlInput.isNotBlank() && (keyInput.isNotBlank() || status?.hasAnonKey == true),
                    colors = primaryBtnColors,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Save Server Config", fontWeight = FontWeight.SemiBold)
                }
            }

            if (status?.configured == true) {
                OutlinedTextField(
                    value = emailInput,
                    onValueChange = { emailInput = it },
                    placeholder = { Text("Email") },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = passwordInput,
                    onValueChange = { passwordInput = it },
                    placeholder = { Text("Password (6+ chars)") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { haptics.tap(); onLogin(emailInput.trim(), passwordInput) },
                        enabled = !syncing && emailInput.isNotBlank() && passwordInput.isNotBlank(),
                        colors = primaryBtnColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Sign In", fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = { haptics.tap(); onSignup(emailInput.trim(), passwordInput) },
                        enabled = !syncing && emailInput.isNotBlank() && passwordInput.length >= 6,
                        border = BorderStroke(1.dp, palette.border),
                        colors = outlinedBtnColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Create Account", fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
            }
        }

        if (!message.isNullOrBlank()) {
            Text(message, color = palette.textSecondary, fontSize = 11.5.sp)
        }
    }
}
