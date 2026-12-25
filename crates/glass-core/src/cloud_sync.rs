use crate::types::{DeviceInfo, PeerDevice, PlaybackSnapshot, RemoteCommand};
use reqwest::Client;
use sha2::{Digest, Sha256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn resolve_cloud_state_path() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("GLASS_CLOUD_STATE_PATH") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    if let Ok(connect_path) = std::env::var("GLASS_CONNECT_STATE_PATH") {
        let trimmed = connect_path.trim();
        if !trimmed.is_empty() {
            if let Some(parent) = Path::new(trimmed).parent() {
                return Some(parent.join("cloud_sync.json"));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return Some(
                PathBuf::from(home)
                    .join("Library")
                    .join("Application Support")
                    .join("Glass Flow")
                    .join("cloud_sync.json"),
            );
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return Some(
                PathBuf::from(appdata)
                    .join("Glass Flow")
                    .join("cloud_sync.json"),
            );
        }
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed).join("glass-flow").join("cloud_sync.json"));
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return Some(
                PathBuf::from(home)
                    .join(".local")
                    .join("share")
                    .join("glass-flow")
                    .join("cloud_sync.json"),
            );
        }
    }
    None
}

const DEFAULT_SUPABASE_URL: &str = "https://zhbtwmgzydqqhuvdosci.supabase.co";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY: &str = "sb_publishable_qUv04IQZQXZ5V9w_3EdEJg_YWQutO4S";

fn default_supabase_url() -> String {
    std::env::var("GLASS_SUPABASE_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| option_env!("GLASS_SUPABASE_URL").map(|s| s.to_string()))
        .unwrap_or_else(|| DEFAULT_SUPABASE_URL.to_string())
        .trim()
        .trim_end_matches('/')
        .to_string()
}

fn default_supabase_anon_key() -> String {
    std::env::var("GLASS_SUPABASE_ANON_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| option_env!("GLASS_SUPABASE_ANON_KEY").map(|s| s.to_string()))
        .unwrap_or_else(|| DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string())
        .trim()
        .to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedCloudState {
    #[serde(default)]
    supabase_url: String,
    #[serde(default)]
    anon_key: String,
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    refresh_token: String,
    #[serde(default)]
    expires_at_ms: i64,
    #[serde(default)]
    user_id: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    last_sync_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub configured: bool,
    pub supabase_url: String,
    pub has_anon_key: bool,
    pub signed_in: bool,
    pub email: String,
    pub user_id: String,
    pub last_sync_ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudConfigRequest {
    pub supabase_url: String,
    pub anon_key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAuthRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncLibraryPayload {
    #[serde(default)]
    pub updated_at_ms: i64,
    #[serde(default)]
    pub liked_tracks: Vec<Value>,
    #[serde(default)]
    pub recent_tracks: Vec<Value>,
    #[serde(default)]
    pub custom_playlists: Vec<Value>,
    #[serde(default)]
    pub spotify_playlists: Vec<Value>,
    #[serde(default)]
    pub taste_artists: Vec<String>,
    #[serde(default)]
    pub theme_id: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub eq_enabled: Option<bool>,
    #[serde(default)]
    pub eq_preset: Option<String>,
    #[serde(default)]
    pub eq_bands_db: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncRequest {
    pub local_state: SyncLibraryPayload,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncResponse {
    pub ok: bool,
    pub last_sync_ms: i64,
    pub state: SyncLibraryPayload,
}

pub struct CloudSyncService {
    inner: Arc<RwLock<PersistedCloudState>>,
    state_path: Option<PathBuf>,
}

impl CloudSyncService {
    pub fn new() -> Self {
        let path = resolve_cloud_state_path();
        let mut st = path
            .as_deref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<PersistedCloudState>(&raw).ok())
            .unwrap_or_default();
        if st.supabase_url.trim().is_empty() {
            st.supabase_url = default_supabase_url();
        }
        if st.anon_key.trim().is_empty() {
            st.anon_key = default_supabase_anon_key();
        }
        Self {
            inner: Arc::new(RwLock::new(st)),
            state_path: path,
        }
    }

    fn save_to_disk(&self, st: &PersistedCloudState) {
        let Some(ref path) = self.state_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(raw) = serde_json::to_string_pretty(st) {
            let _ = std::fs::write(path, raw);
        }
    }

    pub async fn status(&self) -> CloudStatus {
        let st = self.inner.read().await;
        let url = st.supabase_url.trim().to_string();
        let has_key = !st.anon_key.trim().is_empty();
        CloudStatus {
            configured: !url.is_empty() && has_key,
            supabase_url: url,
            has_anon_key: has_key,
            signed_in: !st.access_token.is_empty() && !st.user_id.is_empty(),
            email: st.email.clone(),
            user_id: st.user_id.clone(),
            last_sync_ms: st.last_sync_ms,
        }
    }

    pub async fn is_signed_in(&self) -> bool {
        let st = self.inner.read().await;
        !st.supabase_url.trim().is_empty()
            && !st.anon_key.trim().is_empty()
            && !st.access_token.is_empty()
            && !st.user_id.is_empty()
    }

    pub async fn account_hash(&self) -> String {
        let st = self.inner.read().await;
        account_hash_for_user(&st.user_id)
    }

    pub async fn session_credentials(
        &self,
        http: &Client,
    ) -> Result<(String, String, String, String), String> {
        self.ensure_valid_session(http).await
    }

    pub async fn update_config(&self, req: CloudConfigRequest) -> Result<CloudStatus, String> {
        let url = req.supabase_url.trim().trim_end_matches('/').to_string();
        if !url.is_empty() && !url.starts_with("https://") && !url.starts_with("http://") {
            return Err("Supabase URL must start with https://".to_string());
        }
        let key = req.anon_key.trim().to_string();
        {
            let mut st = self.inner.write().await;
            let url_changed = st.supabase_url != url;
            st.supabase_url = url;
            if !key.is_empty() {
                st.anon_key = key;
            }
            if url_changed {
                st.access_token.clear();
                st.refresh_token.clear();
                st.expires_at_ms = 0;
                st.user_id.clear();
                st.email.clear();
            }
            self.save_to_disk(&st);
        }
        Ok(self.status().await)
    }

    pub async fn signup(&self, http: &Client, req: CloudAuthRequest) -> Result<(CloudStatus, String), String> {
        let (base_url, anon_key) = self.require_config().await?;
        let email = req.email.trim().to_lowercase();
        if email.is_empty() || !email.contains('@') {
            return Err("Enter a valid email address".to_string());
        }
        if req.password.len() < 6 {
            return Err("Password must be at least 6 characters".to_string());
        }

        let resp = http
            .post(format!("{base_url}/auth/v1/signup"))
            .header("apikey", &anon_key)
            .header("Content-Type", "application/json")
            .json(&json!({ "email": email, "password": req.password }))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Network error: {e}"))?;

        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid auth response: {e}"))?;
        if !status.is_success() {
            return Err(extract_supabase_error(&body, status.as_u16()));
        }

        if let Some(access) = body.get("access_token").and_then(Value::as_str) {
            self.apply_session(&body, access, &email).await;
            return Ok((self.status().await, "Account created & signed in".to_string()));
        }
        Ok((
            self.status().await,
            "Account created — check your email to confirm, then sign in".to_string(),
        ))
    }

    pub async fn login(&self, http: &Client, req: CloudAuthRequest) -> Result<CloudStatus, String> {
        let (base_url, anon_key) = self.require_config().await?;
        let email = req.email.trim().to_lowercase();
        if email.is_empty() || req.password.is_empty() {
            return Err("Enter email and password".to_string());
        }

        let resp = http
            .post(format!("{base_url}/auth/v1/token?grant_type=password"))
            .header("apikey", &anon_key)
            .header("Content-Type", "application/json")
            .json(&json!({ "email": email, "password": req.password }))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Network error: {e}"))?;

        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid auth response: {e}"))?;
        if !status.is_success() {
            return Err(extract_supabase_error(&body, status.as_u16()));
        }

        let access = body
            .get("access_token")
            .and_then(Value::as_str)
            .ok_or_else(|| "Missing access token from Supabase".to_string())?;
        self.apply_session(&body, access, &email).await;
        Ok(self.status().await)
    }

    pub async fn logout(&self) -> CloudStatus {
        {
            let mut st = self.inner.write().await;
            st.access_token.clear();
            st.refresh_token.clear();
            st.expires_at_ms = 0;
            st.user_id.clear();
            st.email.clear();
            self.save_to_disk(&st);
        }
        self.status().await
    }

    pub async fn sync(
        &self,
        http: &Client,
        local_state: SyncLibraryPayload,
    ) -> Result<CloudSyncResponse, String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;

        // 1. Fetch remote row for this user (RLS limits to auth.uid() = user_id)
        let get_url = format!("{base_url}/rest/v1/user_library?user_id=eq.{user_id}&select=state,updated_at_ms");
        let get_resp = http
            .get(&get_url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Sync fetch failed: {e}"))?;
        if !get_resp.status().is_success() {
            let code = get_resp.status().as_u16();
            let txt = get_resp.text().await.unwrap_or_default();
            return Err(format!("Supabase read HTTP {code}: {}", txt.chars().take(180).collect::<String>()));
        }
        let rows: Vec<Value> = get_resp
            .json()
            .await
            .map_err(|e| format!("Invalid sync payload: {e}"))?;

        let remote_state: Option<SyncLibraryPayload> = rows.first().and_then(|row| {
            let mut parsed: SyncLibraryPayload = row
                .get("state")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            if let Some(ts) = row.get("updated_at_ms").and_then(Value::as_i64) {
                parsed.updated_at_ms = parsed.updated_at_ms.max(ts);
            }
            Some(parsed)
        });

        let now = now_unix_ms();
        let mut merged = match remote_state {
            Some(remote) => merge_library_states(local_state, remote),
            None => local_state,
        };
        merged.updated_at_ms = merged.updated_at_ms.max(now);

        // 2. Upsert merged row back to Supabase
        let upsert_url = format!("{base_url}/rest/v1/user_library");
        let payload = json!({
            "user_id": user_id,
            "state": serde_json::to_value(&merged).unwrap_or_else(|_| json!({})),
            "updated_at_ms": merged.updated_at_ms,
        });
        let post_resp = http
            .post(&upsert_url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .header("Content-Type", "application/json")
            .header("Prefer", "resolution=merge-duplicates,return=minimal")
            .json(&payload)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Sync upload failed: {e}"))?;
        if !post_resp.status().is_success() {
            let code = post_resp.status().as_u16();
            let txt = post_resp.text().await.unwrap_or_default();
            return Err(format!("Supabase write HTTP {code}: {}", txt.chars().take(180).collect::<String>()));
        }

        {
            let mut st = self.inner.write().await;
            st.last_sync_ms = now;
            self.save_to_disk(&st);
        }

        Ok(CloudSyncResponse {
            ok: true,
            last_sync_ms: now,
            state: merged,
        })
    }

    /// Upsert this device's live presence & playback snapshot for WAN Glass Connect.
    pub async fn upsert_connect_device(
        &self,
        http: &Client,
        info: &DeviceInfo,
        snap: &PlaybackSnapshot,
    ) -> Result<(), String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;
        let now = now_unix_ms().max(0);
        let url = format!("{base_url}/rest/v1/connect_devices?on_conflict=user_id,device_id");
        let payload = json!({
            "user_id": user_id,
            "device_id": info.device_id,
            "name": info.name,
            "device_type": info.device_type,
            "is_playing": snap.is_playing,
            "now_playing_title": info.now_playing_title,
            "now_playing_artist": info.now_playing_artist,
            "state": serde_json::to_value(snap).unwrap_or_else(|_| json!({})),
            "updated_at_ms": now,
        });
        let resp = http
            .post(&url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .header("Content-Type", "application/json")
            .header("Prefer", "resolution=merge-duplicates,return=minimal")
            .json(&payload)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cloud device upsert failed: {e}"))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format_table_error("connect_devices", code, &txt));
        }
        Ok(())
    }

    /// List other online devices under the same Supabase account within `max_age_ms`.
    pub async fn list_connect_devices(
        &self,
        http: &Client,
        self_device_id: &str,
        max_age_ms: i64,
    ) -> Result<Vec<PeerDevice>, String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;
        let cutoff = (now_unix_ms() - max_age_ms).max(0);
        let url = format!(
            "{base_url}/rest/v1/connect_devices?user_id=eq.{user_id}&updated_at_ms=gte.{cutoff}&select=device_id,name,device_type,is_playing,now_playing_title,now_playing_artist,updated_at_ms"
        );
        let resp = http
            .get(&url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cloud device list failed: {e}"))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format_table_error("connect_devices", code, &txt));
        }
        let rows: Vec<Value> = resp
            .json()
            .await
            .map_err(|e| format!("Invalid cloud devices payload: {e}"))?;
        Ok(rows
            .iter()
            .filter_map(|row| row_to_cloud_peer(row, self_device_id))
            .collect())
    }

    /// Read full PlaybackSnapshot for one remote device under the same Supabase account.
    pub async fn fetch_connect_device_state(
        &self,
        http: &Client,
        device_id: &str,
    ) -> Result<PlaybackSnapshot, String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;
        let encoded_id = urlencoding_component(device_id);
        let url = format!(
            "{base_url}/rest/v1/connect_devices?user_id=eq.{user_id}&device_id=eq.{encoded_id}&select=state,updated_at_ms&limit=1"
        );
        let resp = http
            .get(&url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cloud state fetch failed: {e}"))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format_table_error("connect_devices", code, &txt));
        }
        let rows: Vec<Value> = resp
            .json()
            .await
            .map_err(|e| format!("Invalid cloud state payload: {e}"))?;
        let Some(row) = rows.first() else {
            return Err("Device is no longer online in Cloud Connect".to_string());
        };
        let mut snap: PlaybackSnapshot = row
            .get("state")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        if let Some(ts) = row.get("updated_at_ms").and_then(Value::as_i64) {
            snap.updated_at_ms = snap.updated_at_ms.max(ts.max(0) as u64);
        }
        Ok(snap)
    }

    /// Queue a RemoteCommand for another signed-in device over the internet.
    pub async fn send_connect_command(
        &self,
        http: &Client,
        target_device_id: &str,
        sender_device_id: &str,
        cmd: &RemoteCommand,
    ) -> Result<(), String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;
        let url = format!("{base_url}/rest/v1/connect_commands");
        let payload = json!({
            "user_id": user_id,
            "target_device_id": target_device_id,
            "sender_device_id": sender_device_id,
            "command": serde_json::to_value(cmd).unwrap_or_else(|_| json!({})),
            "created_at_ms": now_unix_ms().max(0),
        });
        let resp = http
            .post(&url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(&payload)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cloud command send failed: {e}"))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format_table_error("connect_commands", code, &txt));
        }
        Ok(())
    }

    /// Poll and immediately delete pending RemoteCommands addressed to this device.
    pub async fn poll_connect_commands(
        &self,
        http: &Client,
        self_device_id: &str,
        max_age_ms: i64,
    ) -> Result<Vec<RemoteCommand>, String> {
        let (base_url, anon_key, access_token, user_id) = self.ensure_valid_session(http).await?;
        let encoded_id = urlencoding_component(self_device_id);
        let url = format!(
            "{base_url}/rest/v1/connect_commands?user_id=eq.{user_id}&target_device_id=eq.{encoded_id}&select=id,command,created_at_ms&order=id.asc&limit=20"
        );
        let resp = http
            .get(&url)
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cloud command poll failed: {e}"))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format_table_error("connect_commands", code, &txt));
        }
        let rows: Vec<Value> = resp
            .json()
            .await
            .map_err(|e| format!("Invalid cloud commands payload: {e}"))?;
        if rows.is_empty() {
            return Ok(Vec::new());
        }

        let cutoff = now_unix_ms() - max_age_ms;
        let mut ids = Vec::with_capacity(rows.len());
        let mut cmds = Vec::new();
        for row in &rows {
            if let Some(id) = row.get("id").and_then(Value::as_i64) {
                ids.push(id.to_string());
            }
            let created_ms = row.get("created_at_ms").and_then(Value::as_i64).unwrap_or(0);
            if created_ms > 0 && created_ms < cutoff {
                continue;
            }
            if let Some(cmd_val) = row.get("command") {
                if let Ok(cmd) = serde_json::from_value::<RemoteCommand>(cmd_val.clone()) {
                    cmds.push(cmd);
                }
            }
        }

        if !ids.is_empty() {
            let id_list = ids.join(",");
            let del_url = format!(
                "{base_url}/rest/v1/connect_commands?user_id=eq.{user_id}&id=in.({id_list})"
            );
            let _ = http
                .delete(&del_url)
                .header("apikey", &anon_key)
                .header("Authorization", format!("Bearer {access_token}"))
                .timeout(Duration::from_secs(8))
                .send()
                .await;
        }
        Ok(cmds)
    }

    async fn require_config(&self) -> Result<(String, String), String> {
        let st = self.inner.read().await;
        let url = st.supabase_url.trim().trim_end_matches('/').to_string();
        let key = st.anon_key.trim().to_string();
        if url.is_empty() || key.is_empty() {
            return Err("Configure Supabase URL and anon key first".to_string());
        }
        Ok((url, key))
    }

    async fn apply_session(&self, body: &Value, access_token: &str, fallback_email: &str) {
        let refresh = body
            .get("refresh_token")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let expires_in = body.get("expires_in").and_then(Value::as_i64).unwrap_or(3600);
        let user_id = body
            .pointer("/user/id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let email = body
            .pointer("/user/email")
            .and_then(Value::as_str)
            .unwrap_or(fallback_email)
            .to_string();

        let mut st = self.inner.write().await;
        st.access_token = access_token.to_string();
        if !refresh.is_empty() {
            st.refresh_token = refresh;
        }
        st.expires_at_ms = now_unix_ms() + expires_in * 1000;
        if !user_id.is_empty() {
            st.user_id = user_id;
        }
        if !email.is_empty() {
            st.email = email;
        }
        self.save_to_disk(&st);
    }

    async fn ensure_valid_session(&self, http: &Client) -> Result<(String, String, String, String), String> {
        let (base_url, anon_key, access, refresh, expires_at, user_id, email) = {
            let st = self.inner.read().await;
            (
                st.supabase_url.trim().trim_end_matches('/').to_string(),
                st.anon_key.trim().to_string(),
                st.access_token.clone(),
                st.refresh_token.clone(),
                st.expires_at_ms,
                st.user_id.clone(),
                st.email.clone(),
            )
        };
        if base_url.is_empty() || anon_key.is_empty() {
            return Err("Supabase is not configured".to_string());
        }
        if access.is_empty() || user_id.is_empty() {
            return Err("Not signed in".to_string());
        }
        // Refresh JWT if expiring in under 60s
        if expires_at <= now_unix_ms() + 60_000 && !refresh.is_empty() {
            let resp = http
                .post(format!("{base_url}/auth/v1/token?grant_type=refresh_token"))
                .header("apikey", &anon_key)
                .header("Content-Type", "application/json")
                .json(&json!({ "refresh_token": refresh }))
                .timeout(Duration::from_secs(12))
                .send()
                .await
                .map_err(|e| format!("Session refresh failed: {e}"))?;
            if resp.status().is_success() {
                if let Ok(body) = resp.json::<Value>().await {
                    if let Some(new_access) = body.get("access_token").and_then(Value::as_str) {
                        self.apply_session(&body, new_access, &email).await;
                        let st = self.inner.read().await;
                        return Ok((base_url, anon_key, st.access_token.clone(), st.user_id.clone()));
                    }
                }
            }
        }
        Ok((base_url, anon_key, access, user_id))
    }
}

fn extract_supabase_error(body: &Value, status_code: u16) -> String {
    body.get("msg")
        .or_else(|| body.get("error_description"))
        .or_else(|| body.get("message"))
        .or_else(|| body.get("error"))
        .and_then(Value::as_str)
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Auth failed (HTTP {status_code})"))
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let bytes = hasher.finalize();
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn account_hash_for_user(user_id: &str) -> String {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    sha256_hex(&format!("glass-acct-v1:{trimmed}"))[..16].to_string()
}

pub fn realtime_channel_for_user(user_id: &str) -> String {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    sha256_hex(&format!("glass-rt-v1:{trimmed}"))[..32].to_string()
}

pub fn is_missing_table_error(msg: &str) -> bool {
    msg.starts_with("MISSING_TABLE:")
}

fn format_table_error(table: &str, code: u16, body: &str) -> String {
    if code == 404 || body.contains("PGRST205") || body.contains("42P01") {
        return format!("MISSING_TABLE:Run updated supabase/schema.sql to create public.{table}");
    }
    format!(
        "Supabase {table} HTTP {code}: {}",
        body.chars().take(180).collect::<String>()
    )
}

fn urlencoding_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn row_to_cloud_peer(row: &Value, self_device_id: &str) -> Option<PeerDevice> {
    let device_id = row.get("device_id").and_then(Value::as_str)?.trim();
    if device_id.is_empty() || device_id == self_device_id {
        return None;
    }
    Some(PeerDevice {
        device_id: device_id.to_string(),
        name: row
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Glass Device")
            .to_string(),
        device_type: row
            .get("device_type")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        ip: "cloud".to_string(),
        port: 0,
        is_playing: row.get("is_playing").and_then(Value::as_bool).unwrap_or(false),
        now_playing_title: row
            .get("now_playing_title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        now_playing_artist: row
            .get("now_playing_artist")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        manual: false,
        last_seen_ms: row
            .get("updated_at_ms")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(0) as u64,
        pairing_required: false,
        paired: true,
        via_cloud: true,
        account_hash: String::new(),
    })
}

fn track_stable_key(v: &Value) -> String {
    if let Some(id) = v.get("id").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        return id.trim().to_string();
    }
    let title = v.get("title").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    let artist = v.get("artist").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    format!("{title}::{artist}")
}

fn union_tracks(primary: Vec<Value>, secondary: Vec<Value>, max_len: usize) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tr in primary.into_iter().chain(secondary.into_iter()) {
        let key = track_stable_key(&tr);
        if key == "::" || key.is_empty() {
            continue;
        }
        if seen.insert(key) {
            out.push(tr);
            if out.len() >= max_len {
                break;
            }
        }
    }
    out
}

fn merge_playlists(primary: Vec<Value>, secondary: Vec<Value>) -> Vec<Value> {
    let mut order = Vec::<String>::new();
    let mut map = std::collections::HashMap::<String, Value>::new();

    for pl in primary.into_iter().chain(secondary.into_iter()) {
        let id = pl
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| {
                pl.get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("playlist")
                    .trim()
                    .to_lowercase()
            });
        if let Some(existing) = map.get_mut(&id) {
            let ex_tracks = existing
                .get("tracks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let in_tracks = pl
                .get("tracks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let merged_tracks = union_tracks(ex_tracks, in_tracks, 1000);
            if let Some(obj) = existing.as_object_mut() {
                obj.insert("tracks".to_string(), Value::Array(merged_tracks));
                if obj.get("cover").and_then(Value::as_str).unwrap_or("").is_empty() {
                    if let Some(c) = pl.get("cover").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        obj.insert("cover".to_string(), Value::String(c.to_string()));
                    }
                }
            }
        } else {
            order.push(id.clone());
            map.insert(id, pl);
        }
    }
    order.into_iter().filter_map(|id| map.remove(&id)).collect()
}

fn is_curated_spotify_playlist(pl: &Value) -> bool {
    let Some(pid) = pl.get("id").and_then(Value::as_str).map(str::trim) else {
        return false;
    };
    crate::spotify::CURATED_PLAYLISTS
        .iter()
        .any(|(curated_id, _)| *curated_id == pid)
}

pub fn merge_library_states(local: SyncLibraryPayload, remote: SyncLibraryPayload) -> SyncLibraryPayload {
    let local_newer = local.updated_at_ms >= remote.updated_at_ms;
    let (primary, secondary) = if local_newer {
        (local, remote)
    } else {
        (remote, local)
    };

    let mut seen_artists = HashSet::new();
    let mut taste_artists = Vec::new();
    for a in primary.taste_artists.into_iter().chain(secondary.taste_artists.into_iter()) {
        let clean = a.trim().to_string();
        if !clean.is_empty() && seen_artists.insert(clean.to_lowercase()) {
            taste_artists.push(clean);
        }
    }

    let spotify_playlists = merge_playlists(primary.spotify_playlists, secondary.spotify_playlists)
        .into_iter()
        .filter(|pl| !is_curated_spotify_playlist(pl))
        .collect();

    SyncLibraryPayload {
        updated_at_ms: primary.updated_at_ms.max(secondary.updated_at_ms),
        liked_tracks: union_tracks(primary.liked_tracks, secondary.liked_tracks, 2000),
        recent_tracks: union_tracks(primary.recent_tracks, secondary.recent_tracks, 40),
        custom_playlists: merge_playlists(primary.custom_playlists, secondary.custom_playlists),
        spotify_playlists,
        taste_artists,
        theme_id: primary.theme_id.or(secondary.theme_id),
        quality: primary.quality.or(secondary.quality),
        eq_enabled: primary.eq_enabled.or(secondary.eq_enabled),
        eq_preset: primary.eq_preset.or(secondary.eq_preset),
        eq_bands_db: primary.eq_bands_db.or(secondary.eq_bands_db),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_likes_playlists_and_prefers_newer_prefs() {
        let local = SyncLibraryPayload {
            updated_at_ms: 200,
            liked_tracks: vec![json!({"id": "a", "title": "A", "artist": "X"})],
            recent_tracks: vec![json!({"id": "a", "title": "A", "artist": "X"})],
            custom_playlists: vec![json!({"id": "p1", "name": "Mix", "tracks": [{"id": "a"}]})],
            spotify_playlists: vec![json!({"id": "sp1", "name": "Chill", "cover": ""})],
            taste_artists: vec!["Weeknd".to_string()],
            theme_id: Some("ocean".to_string()),
            quality: Some("high".to_string()),
            ..Default::default()
        };
        let remote = SyncLibraryPayload {
            updated_at_ms: 100,
            liked_tracks: vec![
                json!({"id": "a", "title": "A", "artist": "X"}),
                json!({"id": "b", "title": "B", "artist": "Y"}),
            ],
            recent_tracks: vec![json!({"id": "c", "title": "C", "artist": "Z"})],
            custom_playlists: vec![
                json!({"id": "p1", "name": "Mix", "tracks": [{"id": "a"}, {"id": "b"}]}),
                json!({"id": "p2", "name": "Gym", "tracks": [{"id": "c"}]}),
            ],
            spotify_playlists: vec![
                json!({"id": "sp1", "name": "Chill", "cover": "https://img/1.jpg"}),
                json!({"id": "sp2", "name": "Focus", "cover": "https://img/2.jpg"}),
            ],
            taste_artists: vec!["weeknd".to_string(), "SZA".to_string()],
            theme_id: Some("black".to_string()),
            quality: Some("std".to_string()),
            ..Default::default()
        };

        let merged = merge_library_states(local, remote);
        assert_eq!(merged.updated_at_ms, 200);
        assert_eq!(merged.theme_id.as_deref(), Some("ocean"));
        assert_eq!(merged.quality.as_deref(), Some("high"));
        assert_eq!(merged.liked_tracks.len(), 2);
        assert_eq!(merged.recent_tracks.len(), 2);
        assert_eq!(merged.custom_playlists.len(), 2);
        assert_eq!(merged.spotify_playlists.len(), 2);
        assert_eq!(merged.spotify_playlists[0]["cover"].as_str(), Some("https://img/1.jpg"));
        assert_eq!(merged.taste_artists.len(), 2);
        let p1_tracks = merged.custom_playlists[0]["tracks"].as_array().unwrap();
        assert_eq!(p1_tracks.len(), 2);
    }

    #[test]
    fn strips_curated_editorial_playlists_during_merge() {
        let local = SyncLibraryPayload {
            updated_at_ms: 100,
            spotify_playlists: vec![
                json!({"id": "37i9dQZF1DX4dyzvuaRJ0n", "name": "mint"}),
                json!({"id": "user_pl_1", "name": "buzz", "source": "spotify-personal"}),
            ],
            ..Default::default()
        };
        let remote = SyncLibraryPayload {
            updated_at_ms: 50,
            spotify_playlists: vec![
                json!({"id": "37i9dQZF1DX4JAvHpjipBk", "name": "New Music Friday"}),
                json!({"id": "user_pl_2", "name": "yearning", "source": "spotify-personal"}),
            ],
            ..Default::default()
        };
        let merged = merge_library_states(local, remote);
        let ids: Vec<&str> = merged
            .spotify_playlists
            .iter()
            .filter_map(|p| p.get("id").and_then(Value::as_str))
            .collect();
        assert_eq!(ids, vec!["user_pl_1", "user_pl_2"]);
    }

    #[test]
    fn converts_cloud_device_row_and_skips_self() {
        let self_row = json!({
            "device_id": "gf-self",
            "name": "My Mac",
            "device_type": "macos",
            "is_playing": true,
            "now_playing_title": "Song",
            "now_playing_artist": "Artist",
            "updated_at_ms": 123456
        });
        assert!(row_to_cloud_peer(&self_row, "gf-self").is_none());

        let peer = row_to_cloud_peer(&self_row, "gf-other").expect("peer");
        assert_eq!(peer.device_id, "gf-self");
        assert_eq!(peer.ip, "cloud");
        assert!(peer.via_cloud);
        assert!(peer.paired);
        assert!(!peer.pairing_required);
        assert!(is_missing_table_error(&format_table_error("connect_devices", 404, "not found")));
        assert!(is_missing_table_error(&format_table_error("connect_devices", 400, "PGRST205")));
        assert!(!is_missing_table_error(&format_table_error("connect_devices", 401, "jwt expired")));
    }
}
