use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

const DEFAULT_REPO: &str = "jayant1309/glass-flow-rs";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResponse {
    pub supported: bool,
    pub platform: String,
    pub repo: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_name: Option<String>,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub html_url: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallRequest {
    pub download_url: String,
    #[serde(default)]
    pub asset_name: String,
}

fn update_repo() -> String {
    std::env::var("GLASS_UPDATE_REPO")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.contains('/'))
        .unwrap_or_else(|| DEFAULT_REPO.to_string())
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let core = cleaned.split(['-', '+']).next().unwrap_or(cleaned);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

pub fn is_allowed_download_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if parsed.port().is_some_and(|p| p != 443) {
        return false;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if host == "objects.githubusercontent.com" || host == "release-assets.githubusercontent.com" {
        return true;
    }
    if host == "github.com" {
        let repo = update_repo().to_ascii_lowercase();
        let expected_prefix = format!("/{repo}/releases/download/");
        return parsed.path().to_ascii_lowercase().starts_with(&expected_prefix);
    }
    false
}

fn pick_macos_asset(assets: &[Value]) -> Option<(String, String)> {
    let mut best: Option<(u8, String, String)> = None;
    for asset in assets {
        let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
        let url = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .unwrap_or("");
        if name.is_empty() || url.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        let is_dmg = lower.ends_with(".dmg");
        let is_mac_zip =
            lower.ends_with(".zip") && (lower.contains("mac") || lower.contains("darwin") || lower.contains("app"));
        if !is_dmg && !is_mac_zip {
            continue;
        }
        // Prefer arm64/universal zip or dmg cleanly
        let mut score: u8 = if is_dmg { 20 } else { 15 };
        if lower.contains("aarch64") || lower.contains("arm64") {
            score += 5;
        } else if lower.contains("x86_64") || lower.contains("intel") {
            score += if cfg!(target_arch = "x86_64") { 5 } else { 0 };
        }
        if best.as_ref().is_none_or(|b| score > b.0) {
            best = Some((score, name.to_string(), url.to_string()));
        }
    }
    best.map(|(_, n, u)| (n, u))
}

fn pick_windows_asset(assets: &[Value]) -> Option<(String, String)> {
    let mut best: Option<(u8, String, String)> = None;
    for asset in assets {
        let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
        let url = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .unwrap_or("");
        if name.is_empty() || url.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        let is_exe = lower.ends_with(".exe");
        let is_msi = lower.ends_with(".msi");
        if !is_exe && !is_msi {
            continue;
        }
        let mut score: u8 = if is_exe { 20 } else { 15 };
        if lower.contains("setup") {
            score += 5;
        }
        if best.as_ref().is_none_or(|b| score > b.0) {
            best = Some((score, name.to_string(), url.to_string()));
        }
    }
    best.map(|(_, n, u)| (n, u))
}

fn pick_android_asset(assets: &[Value]) -> Option<(String, String)> {
    let mut best: Option<(u8, String, String)> = None;
    for asset in assets {
        let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
        let url = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .unwrap_or("");
        if name.is_empty() || url.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        if !lower.ends_with(".apk") || lower.contains("native") {
            continue;
        }
        let mut score: u8 = 20;
        if lower.contains("universal") {
            score += 10;
        }
        if lower.contains("glass-flow") || lower.contains("glassflow") {
            score += 5;
        }
        if best.as_ref().is_none_or(|b| score > b.0) {
            best = Some((score, name.to_string(), url.to_string()));
        }
    }
    best.map(|(_, n, u)| (n, u))
}

fn parse_atom_tags(xml: &str) -> Vec<String> {
    let Ok(re) = regex::Regex::new(r#"releases/tag/([^"<&/\s]+)"#) else {
        return Vec::new();
    };
    let mut tags: Vec<String> = Vec::new();
    for cap in re.captures_iter(xml) {
        let tag = cap[1].trim().to_string();
        if tag.is_empty()
            || tag.to_ascii_lowercase().starts_with("native-")
            || parse_semver(&tag).is_none()
            || tags.contains(&tag)
        {
            continue;
        }
        tags.push(tag);
    }
    tags.sort_by_key(|t| std::cmp::Reverse(parse_semver(t).unwrap_or((0, 0, 0))));
    tags.truncate(10);
    tags
}

fn parse_expanded_assets(html: &str, repo: &str) -> Vec<Value> {
    let pattern = format!(
        r#"href="(/{}/releases/download/[^"]+)""#,
        regex::escape(repo)
    );
    let Ok(re) = regex::Regex::new(&pattern) else {
        return Vec::new();
    };
    let mut assets = Vec::new();
    for cap in re.captures_iter(html) {
        let path = &cap[1];
        let url = format!("https://github.com{path}");
        let name = path.rsplit('/').next().unwrap_or("");
        if name.is_empty() || !is_allowed_download_url(&url) {
            continue;
        }
        assets.push(serde_json::json!({
            "name": name,
            "browser_download_url": url,
        }));
    }
    assets
}

async fn check_via_web_feed(
    client: &Client,
    repo: &str,
    platform: &str,
    is_windows: bool,
    is_android: bool,
) -> Option<UpdateCheckResponse> {
    let atom_url = format!("https://github.com/{repo}/releases.atom");
    let xml = client
        .get(&atom_url)
        .header("User-Agent", format!("GlassFlow/{CURRENT_VERSION}"))
        .header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;
    let tags = parse_atom_tags(&xml);
    for tag in tags {
        let expanded_url = format!("https://github.com/{repo}/releases/expanded_assets/{tag}");
        let Ok(resp) = client
            .get(&expanded_url)
            .header("User-Agent", format!("GlassFlow/{CURRENT_VERSION}"))
            .header("Cache-Control", "no-cache")
            .timeout(Duration::from_secs(10))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(html) = resp.text().await else {
            continue;
        };
        let assets = parse_expanded_assets(&html, repo);
        let picked = if is_windows {
            pick_windows_asset(&assets)
        } else if is_android {
            pick_android_asset(&assets)
        } else {
            pick_macos_asset(&assets)
        };
        let Some((asset_name, download_url)) = picked else {
            continue;
        };
        let latest_version = tag.trim().trim_start_matches(['v', 'V']).to_string();
        let newer = !latest_version.is_empty() && is_newer_version(CURRENT_VERSION, &latest_version);
        let message = if newer {
            format!("Update v{latest_version} is ready to install.")
        } else {
            format!("Glass Flow is up to date (v{CURRENT_VERSION}).")
        };
        return Some(UpdateCheckResponse {
            supported: true,
            platform: platform.to_string(),
            repo: repo.to_string(),
            current_version: CURRENT_VERSION.to_string(),
            latest_version: Some(latest_version),
            update_available: newer,
            release_name: Some(tag.clone()),
            notes: None,
            published_at: None,
            asset_name: Some(asset_name),
            download_url: Some(download_url),
            html_url: Some(format!("https://github.com/{repo}/releases/tag/{tag}")),
            message,
        });
    }
    None
}

pub async fn check_for_update(client: &Client) -> UpdateCheckResponse {
    let repo = update_repo();
    let is_macos = cfg!(target_os = "macos");
    let is_windows = cfg!(target_os = "windows");
    let is_android = cfg!(target_os = "android");
    let supported = is_macos || is_windows || is_android;
    let platform = std::env::consts::OS.to_string();

    if !supported {
        return UpdateCheckResponse {
            supported: false,
            platform,
            repo,
            current_version: CURRENT_VERSION.to_string(),
            latest_version: None,
            update_available: false,
            release_name: None,
            notes: None,
            published_at: None,
            asset_name: None,
            download_url: None,
            html_url: None,
            message: "Auto-update checks are enabled for macOS, Windows, and Android builds."
                .to_string(),
        };
    }

    if let Some(res) = check_via_web_feed(client, &repo, &platform, is_windows, is_android).await {
        return res;
    }

    let api_url = format!("https://api.github.com/repos/{repo}/releases?per_page=50");
    let resp = match client
        .get(&api_url)
        .header("User-Agent", format!("GlassFlow/{CURRENT_VERSION}"))
        .header("Accept", "application/vnd.github+json")
        .header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return UpdateCheckResponse {
                supported: true,
                platform,
                repo,
                current_version: CURRENT_VERSION.to_string(),
                latest_version: None,
                update_available: false,
                release_name: None,
                notes: None,
                published_at: None,
                asset_name: None,
                download_url: None,
                html_url: None,
                message: format!("Could not reach GitHub Releases: {e}"),
            };
        }
    };

    if resp.status().as_u16() == 404 {
        return UpdateCheckResponse {
            supported: true,
            platform,
            repo: repo.clone(),
            current_version: CURRENT_VERSION.to_string(),
            latest_version: Some(CURRENT_VERSION.to_string()),
            update_available: false,
            release_name: None,
            notes: None,
            published_at: None,
            asset_name: None,
            download_url: None,
            html_url: Some(format!("https://github.com/{repo}/releases")),
            message: format!("You're on v{CURRENT_VERSION}. No published releases found yet."),
        };
    }

    if !resp.status().is_success() {
        return UpdateCheckResponse {
            supported: true,
            platform,
            repo,
            current_version: CURRENT_VERSION.to_string(),
            latest_version: None,
            update_available: false,
            release_name: None,
            notes: None,
            published_at: None,
            asset_name: None,
            download_url: None,
            html_url: None,
            message: format!("GitHub returned HTTP {}", resp.status().as_u16()),
        };
    }

    let parsed: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            return UpdateCheckResponse {
                supported: true,
                platform,
                repo,
                current_version: CURRENT_VERSION.to_string(),
                latest_version: None,
                update_available: false,
                release_name: None,
                notes: None,
                published_at: None,
                asset_name: None,
                download_url: None,
                html_url: None,
                message: format!("Invalid release metadata: {e}"),
            };
        }
    };

    let pick_for_platform = |rel: &Value| -> Option<(String, String)> {
        let assets = rel.get("assets").and_then(Value::as_array)?;
        if is_windows {
            pick_windows_asset(assets)
        } else if is_android {
            pick_android_asset(assets)
        } else {
            pick_macos_asset(assets)
        }
    };

    let val: Value = if let Some(list) = parsed.as_array() {
        let published: Vec<&Value> = list
            .iter()
            .filter(|r| {
                let tag = r.get("tag_name").and_then(Value::as_str).unwrap_or("");
                !r.get("draft").and_then(Value::as_bool).unwrap_or(false)
                    && !r.get("prerelease").and_then(Value::as_bool).unwrap_or(false)
                    && !tag.to_ascii_lowercase().starts_with("native-")
            })
            .collect();
        published
            .iter()
            .copied()
            .filter(|r| pick_for_platform(r).is_some())
            .max_by_key(|r| {
                let tag = r.get("tag_name").and_then(Value::as_str).unwrap_or("");
                parse_semver(tag).unwrap_or((0, 0, 0))
            })
            .or_else(|| {
                published.iter().copied().max_by_key(|r| {
                    let tag = r.get("tag_name").and_then(Value::as_str).unwrap_or("");
                    parse_semver(tag).unwrap_or((0, 0, 0))
                })
            })
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}))
    } else {
        parsed
    };

    let tag = val.get("tag_name").and_then(Value::as_str).unwrap_or("");
    let latest_version = tag.trim().trim_start_matches(['v', 'V']).to_string();
    let release_name = val.get("name").and_then(Value::as_str).map(ToString::to_string);
    let notes = val
        .get("body")
        .and_then(Value::as_str)
        .map(|s| s.chars().take(600).collect::<String>());
    let published_at = val
        .get("published_at")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let html_url = val
        .get("html_url")
        .and_then(Value::as_str)
        .map(ToString::to_string);

    let asset = pick_for_platform(&val);
    let (asset_name, download_url) = match asset {
        Some((n, u)) => (Some(n), Some(u)),
        None => (None, None),
    };

    let newer = !latest_version.is_empty() && is_newer_version(CURRENT_VERSION, &latest_version);
    let message = if newer {
        if download_url.is_some() {
            format!("Update v{latest_version} is ready to install.")
        } else {
            format!("Version v{latest_version} is out (no {platform} installer asset attached).")
        }
    } else {
        format!("Glass Flow is up to date (v{CURRENT_VERSION}).")
    };

    UpdateCheckResponse {
        supported,
        platform,
        repo,
        current_version: CURRENT_VERSION.to_string(),
        latest_version: if latest_version.is_empty() {
            None
        } else {
            Some(latest_version)
        },
        update_available: newer,
        release_name,
        notes,
        published_at,
        asset_name,
        download_url,
        html_url,
        message,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
async fn download_release_asset(
    client: &Client,
    url: &str,
    dest_path: &std::path::Path,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    if !is_allowed_download_url(url) {
        return Err("Update download URL must come from GitHub Releases".to_string());
    }

    let dl_client = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error("Too many redirects while downloading update");
            }
            if is_allowed_download_url(attempt.url().as_str()) {
                attempt.follow()
            } else {
                attempt.error("Update redirect pointed outside GitHub Releases")
            }
        }))
        .build()
        .unwrap_or_else(|_| client.clone());

    let resp = dl_client
        .get(url)
        .header("User-Agent", format!("GlassFlow/{CURRENT_VERSION}"))
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Download returned HTTP {}", resp.status().as_u16()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading update download: {e}"))?;
    if bytes.len() < 1024 * 100 {
        return Err("Downloaded update file is unexpectedly small.".to_string());
    }
    let mut file = tokio::fs::File::create(dest_path)
        .await
        .map_err(|e| format!("Failed to write update file: {e}"))?;
    file.write_all(&bytes)
        .await
        .map_err(|e| format!("Failed to save update file: {e}"))?;
    file.flush()
        .await
        .map_err(|e| format!("Failed to flush update file: {e}"))?;
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
fn detect_windows_installer_kind(asset_name: &str, download_url: &str) -> Result<bool, String> {
    let lower_name = asset_name.trim().to_ascii_lowercase();
    let lower_url = download_url
        .split('?')
        .next()
        .unwrap_or(download_url)
        .trim()
        .to_ascii_lowercase();
    if lower_name.ends_with(".msi") || lower_url.ends_with(".msi") {
        Ok(true)
    } else if lower_name.ends_with(".exe") || lower_url.ends_with(".exe") {
        Ok(false)
    } else {
        Err("Unsupported Windows installer format (expected .exe or .msi).".to_string())
    }
}

#[cfg(any(target_os = "windows", test))]
fn build_windows_update_script(is_msi: bool) -> &'static str {
    if is_msi {
        r#"param(
  [int]$OldPid,
  [string]$Installer,
  [string]$TargetExe,
  [string]$WorkDir
)
$log = Join-Path $env:TEMP 'glass-flow-update.log'
function Log([string]$m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 's'), $m) -ErrorAction SilentlyContinue }
Log "Starting MSI update oldPid=$OldPid installer=$Installer target=$TargetExe"
try {
  Wait-Process -Id $OldPid -Timeout 30 -ErrorAction SilentlyContinue
} catch {}
Start-Sleep -Milliseconds 600
try {
  $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$Installer`"", '/passive', '/norestart') -Wait -PassThru
  Log "msiexec exit=$($p.ExitCode)"
} catch {
  Log "msiexec error: $_"
}
Start-Sleep -Milliseconds 800
$dir = Split-Path -Parent $TargetExe
if (Test-Path -LiteralPath $TargetExe) {
  Log "Launching $TargetExe"
  Start-Process -FilePath $TargetExe -WorkingDirectory $dir
} else {
  Log "Target exe missing after install: $TargetExe"
}
Start-Sleep -Milliseconds 800
Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
"#
    } else {
        r#"param(
  [int]$OldPid,
  [string]$Installer,
  [string]$TargetExe,
  [string]$WorkDir
)
$log = Join-Path $env:TEMP 'glass-flow-update.log'
function Log([string]$m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 's'), $m) -ErrorAction SilentlyContinue }
Log "Starting NSIS update oldPid=$OldPid installer=$Installer target=$TargetExe"
try {
  Wait-Process -Id $OldPid -Timeout 30 -ErrorAction SilentlyContinue
} catch {}
Start-Sleep -Milliseconds 600
$installDir = Split-Path -Parent $TargetExe
$writable = $false
try {
  $probe = Join-Path $installDir ('.gf-write-probe-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType File -Path $probe -Force -ErrorAction Stop | Out-Null
  Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
  $writable = $true
} catch {
  $writable = $false
}
Log "installDir=$installDir writable=$writable"
try {
  if ($writable) {
    $p = Start-Process -FilePath $Installer -ArgumentList @('/S', '/currentuser') -Wait -PassThru
  } else {
    $p = Start-Process -FilePath $Installer -ArgumentList @('/S', '/allusers') -Verb RunAs -Wait -PassThru
  }
  Log "installer exit=$($p.ExitCode)"
} catch {
  Log "installer launch error: $_"
}
Start-Sleep -Milliseconds 900
$candidates = @(
  $TargetExe,
  (Join-Path $installDir 'Glass Flow.exe'),
  (Join-Path $installDir 'glass-desktop.exe'),
  (Join-Path $env:LOCALAPPDATA 'Glass Flow\glass-desktop.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Glass Flow\Glass Flow.exe'),
  (Join-Path $env:ProgramFiles 'Glass Flow\glass-desktop.exe')
)
$launched = $false
foreach ($cand in $candidates) {
  if ($cand -and (Test-Path -LiteralPath $cand)) {
    Log "Launching $cand"
    try {
      Start-Process -FilePath $cand -WorkingDirectory (Split-Path -Parent $cand)
      $launched = $true
      break
    } catch {
      Log "launch error for ${cand}: $_"
    }
  }
}
if (-not $launched) { Log "No installed executable found to relaunch" }
Start-Sleep -Milliseconds 900
Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
"#
    }
}

#[cfg(target_os = "macos")]
pub async fn install_desktop_update(
    client: &Client,
    req: &UpdateInstallRequest,
) -> Result<String, String> {
    use std::path::PathBuf;
    use std::process::Command;

    if !is_allowed_download_url(&req.download_url) {
        return Err("Update download URL must come from GitHub Releases".to_string());
    }

    // Locate the currently running .app bundle
    let exe_path = std::env::current_exe().map_err(|e| format!("Cannot locate running binary: {e}"))?;
    let mut app_bundle: Option<PathBuf> = None;
    for ancestor in exe_path.ancestors() {
        if ancestor.extension().and_then(|s| s.to_str()) == Some("app") {
            app_bundle = Some(ancestor.to_path_buf());
            break;
        }
    }
    let target_app = app_bundle.ok_or_else(|| {
        "Auto-install requires running from Glass Flow.app bundle (not cargo run).".to_string()
    })?;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let work_dir = std::env::temp_dir().join(format!("glass-flow-update-{}-{stamp}", std::process::id()));
    if work_dir.exists() {
        let _ = std::fs::remove_dir_all(&work_dir);
    }
    std::fs::create_dir(&work_dir)
        .map_err(|e| format!("Failed to create temp update dir: {e}"))?;
    let extract_dir = work_dir.join("extracted");
    let mnt_dir = work_dir.join("mnt");
    std::fs::create_dir_all(&extract_dir)
        .map_err(|e| format!("Failed to create temp update dir: {e}"))?;

    let lower_name = req.asset_name.to_lowercase();
    let is_dmg = lower_name.ends_with(".dmg") || req.download_url.to_lowercase().ends_with(".dmg");
    let archive_path = work_dir.join(if is_dmg { "update.dmg" } else { "update.zip" });

    download_release_asset(client, &req.download_url, &archive_path).await?;

    let staged_app = work_dir.join("Glass Flow.app");
    if is_dmg {
        std::fs::create_dir_all(&mnt_dir)
            .map_err(|e| format!("Failed to create mount dir: {e}"))?;
        let attach = Command::new("hdiutil")
            .args([
                "attach",
                "-nobrowse",
                "-readonly",
                "-mountpoint",
                mnt_dir.to_str().unwrap_or(""),
                archive_path.to_str().unwrap_or(""),
            ])
            .output()
            .map_err(|e| format!("Failed to mount DMG: {e}"))?;
        if !attach.status.success() {
            return Err(format!(
                "hdiutil attach failed: {}",
                String::from_utf8_lossy(&attach.stderr).trim()
            ));
        }
        let found = find_app_bundle(&mnt_dir);
        let copy_res = match found {
            Some(src) => Command::new("ditto")
                .args([src.to_str().unwrap_or(""), staged_app.to_str().unwrap_or("")])
                .status()
                .map(|s| s.success())
                .unwrap_or(false),
            None => false,
        };
        let _ = Command::new("hdiutil")
            .args(["detach", "-force", mnt_dir.to_str().unwrap_or("")])
            .status();
        if !copy_res {
            return Err("Could not locate Glass Flow.app inside the downloaded DMG.".to_string());
        }
    } else {
        let unzip = Command::new("ditto")
            .args([
                "-x",
                "-k",
                archive_path.to_str().unwrap_or(""),
                extract_dir.to_str().unwrap_or(""),
            ])
            .output()
            .map_err(|e| format!("Failed to unzip update: {e}"))?;
        if !unzip.status.success() {
            return Err(format!(
                "Unzip failed: {}",
                String::from_utf8_lossy(&unzip.stderr).trim()
            ));
        }
        let found = find_app_bundle(&extract_dir)
            .ok_or_else(|| "Could not locate Glass Flow.app inside the downloaded archive.".to_string())?;
        let copied = Command::new("ditto")
            .args([found.to_str().unwrap_or(""), staged_app.to_str().unwrap_or("")])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !copied {
            return Err("Failed to stage updated app bundle.".to_string());
        }
    }

    // Preserve existing bundled yt-dlp if the new release archive omitted it, and re-sign
    // so macOS preserves Info.plist binding and Local Network privacy entitlements.
    let old_ytdlp = target_app.join("Contents/MacOS/yt-dlp");
    let new_ytdlp = staged_app.join("Contents/MacOS/yt-dlp");
    if old_ytdlp.exists() && !new_ytdlp.exists() {
        let _ = std::fs::copy(&old_ytdlp, &new_ytdlp);
        let _ = Command::new("chmod").args(["+x", new_ytdlp.to_str().unwrap_or("")]).status();
        let _ = Command::new("codesign")
            .args(["--force", "--sign", "-", new_ytdlp.to_str().unwrap_or("")])
            .status();
        let _ = Command::new("codesign")
            .args(["--force", "--deep", "--sign", "-", staged_app.to_str().unwrap_or("")])
            .status();
    }

    let pid = std::process::id();
    let script_path = work_dir.join("apply-update.sh");
    let script = r#"#!/bin/sh
set -e
PID="$1"
TARGET="$2"
STAGED="$3"
WORK="$4"
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
rm -rf "$TARGET"
ditto "$STAGED" "$TARGET"
open -n "$TARGET"
rm -rf "$WORK"
"#;
    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to create updater helper script: {e}"))?;
    let _ = Command::new("chmod")
        .args(["+x", script_path.to_str().unwrap_or("")])
        .status();

    // Launch detached helper script with positional args (safe against quotes/spaces in paths)
    Command::new("/bin/sh")
        .arg(&script_path)
        .arg(pid.to_string())
        .arg(&target_app)
        .arg(&staged_app)
        .arg(&work_dir)
        .spawn()
        .map_err(|e| format!("Failed to launch updater script: {e}"))?;

    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(650)).await;
        std::process::exit(0);
    });

    Ok(format!("Installing update into {} and restarting...", target_app.display()))
}

#[cfg(target_os = "macos")]
fn find_app_bundle(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() && p.extension().and_then(|s| s.to_str()) == Some("app") {
            return Some(p);
        }
    }
    None
}

#[cfg(target_os = "windows")]
pub async fn install_desktop_update(
    client: &Client,
    req: &UpdateInstallRequest,
) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    // Use CREATE_NO_WINDOW only (combining with DETACHED_PROCESS can prevent hidden
    // helper scripts from launching GUI installers/processes cleanly on Windows).
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let is_msi = detect_windows_installer_kind(&req.asset_name, &req.download_url)?;
    let exe_path = std::env::current_exe().map_err(|e| format!("Cannot locate running binary: {e}"))?;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let work_dir = std::env::temp_dir().join(format!("glass-flow-update-{}-{stamp}", std::process::id()));
    if work_dir.exists() {
        let _ = std::fs::remove_dir_all(&work_dir);
    }
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed to create temp update dir: {e}"))?;

    let installer_path = work_dir.join(if is_msi { "update.msi" } else { "update.exe" });
    download_release_asset(client, &req.download_url, &installer_path).await?;

    let script_path = work_dir.join("apply-update.ps1");
    std::fs::write(&script_path, build_windows_update_script(is_msi))
        .map_err(|e| format!("Failed to create updater script: {e}"))?;

    Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script_path)
        .arg("-OldPid")
        .arg(std::process::id().to_string())
        .arg("-Installer")
        .arg(&installer_path)
        .arg("-TargetExe")
        .arg(&exe_path)
        .arg("-WorkDir")
        .arg(&work_dir)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to launch updater script: {e}"))?;

    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(650)).await;
        std::process::exit(0);
    });

    Ok("Installing update and restarting Glass Flow...".to_string())
}

#[cfg(target_os = "android")]
pub async fn install_desktop_update(
    client: &Client,
    req: &UpdateInstallRequest,
) -> Result<String, String> {
    let lower_name = req.asset_name.to_lowercase();
    let lower_url = req.download_url.to_lowercase();
    if !lower_name.ends_with(".apk") && !lower_url.ends_with(".apk") {
        return Err("Android update asset must be an .apk file.".to_string());
    }

    let data_dir_resp = client
        .get("http://127.0.0.1:17429/data-dir")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map_err(|e| format!("Could not reach Android bridge: {e}"))?;
    let data_dir_json: Value = data_dir_resp
        .json()
        .await
        .map_err(|e| format!("Invalid Android data-dir response: {e}"))?;
    let base_dir = data_dir_json
        .get("dir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);

    let updates_dir = base_dir.join("updates");
    std::fs::create_dir_all(&updates_dir)
        .map_err(|e| format!("Failed to create Android updates dir: {e}"))?;
    let apk_path = updates_dir.join("glass-flow-update.apk");
    download_release_asset(client, &req.download_url, &apk_path).await?;

    let install_resp = client
        .post("http://127.0.0.1:17429/install-apk")
        .json(&serde_json::json!({ "path": apk_path.to_string_lossy() }))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Failed to launch Android installer: {e}"))?;

    let status = install_resp.status();
    let body: Value = install_resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
    if body.get("needsPermission").and_then(Value::as_bool) == Some(true) {
        return Ok(
            "Allow 'Install unknown apps' for Glass Flow, then tap Update again.".to_string(),
        );
    }
    if !status.is_success() || body.get("ok").and_then(Value::as_bool) != Some(true) {
        let err = body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Android rejected APK install intent");
        return Err(err.to_string());
    }

    Ok("Opening Android installer...".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
pub async fn install_desktop_update(
    _client: &Client,
    _req: &UpdateInstallRequest,
) -> Result<String, String> {
    Err("Auto-update install is supported on macOS, Windows, and Android.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions() {
        assert!(is_newer_version("0.1.0", "0.1.1"));
        assert!(is_newer_version("0.1.0", "v0.2.0"));
        assert!(is_newer_version("0.9.9", "1.0.0"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.2.0", "v0.1.9"));
    }

    #[test]
    fn validates_github_download_urls() {
        assert!(is_allowed_download_url("https://github.com/jayant1309/glass-flow-rs/releases/download/v0.2.0/Glass.dmg"));
        assert!(is_allowed_download_url("https://objects.githubusercontent.com/some/asset.zip"));
        assert!(is_allowed_download_url("https://release-assets.githubusercontent.com/some/asset.zip"));
        assert!(!is_allowed_download_url("https://github.com/evil/repo/releases/download/v1/bad.dmg"));
        assert!(!is_allowed_download_url("https://evil.example.com/update.dmg"));
        assert!(!is_allowed_download_url("http://objects.githubusercontent.com/some/asset.zip"));
    }

    #[test]
    fn picks_android_universal_apk() {
        let assets = vec![
            serde_json::json!({ "name": "Glass-Flow-macOS.dmg", "browser_download_url": "https://example.com/mac.dmg" }),
            serde_json::json!({ "name": "app-arm64.apk", "browser_download_url": "https://example.com/arm64.apk" }),
            serde_json::json!({ "name": "glass-flow-android-firetv-universal.apk", "browser_download_url": "https://example.com/universal.apk" }),
        ];
        assert_eq!(
            pick_android_asset(&assets),
            Some((
                "glass-flow-android-firetv-universal.apk".to_string(),
                "https://example.com/universal.apk".to_string()
            ))
        );
    }

    #[test]
    fn picks_windows_setup_installer_over_msi() {
        let assets = vec![
            serde_json::json!({ "name": "Glass-Flow-macOS.dmg", "browser_download_url": "https://example.com/mac.dmg" }),
            serde_json::json!({ "name": "Glass-Flow-Windows-x64.msi", "browser_download_url": "https://example.com/win.msi" }),
            serde_json::json!({ "name": "Glass-Flow-Windows-x64-Setup.exe", "browser_download_url": "https://example.com/setup.exe" }),
        ];
        assert_eq!(
            pick_windows_asset(&assets),
            Some((
                "Glass-Flow-Windows-x64-Setup.exe".to_string(),
                "https://example.com/setup.exe".to_string()
            ))
        );
    }

    #[test]
    fn validates_windows_installer_kind_and_builds_scripts() {
        assert_eq!(
            detect_windows_installer_kind(
                "Glass-Flow-Windows-x64-Setup.exe",
                "https://github.com/jayant1309/glass-flow-rs/releases/download/v0.2.0/Setup.exe"
            ),
            Ok(false)
        );
        assert_eq!(
            detect_windows_installer_kind(
                "Glass-Flow-Windows-x64.msi",
                "https://github.com/jayant1309/glass-flow-rs/releases/download/v0.2.0/App.msi"
            ),
            Ok(true)
        );
        assert!(detect_windows_installer_kind("update.zip", "https://github.com/a/b/update.zip").is_err());
        let nsis = build_windows_update_script(false);
        assert!(nsis.contains("Wait-Process -Id $OldPid"));
        assert!(nsis.contains("'/S', '/currentuser'"));
        assert!(nsis.contains("'/S', '/allusers'"));
        assert!(nsis.contains("Start-Process -FilePath $cand"));
        assert!(!nsis.contains("$cand:"));
        let msi = build_windows_update_script(true);
        assert!(msi.contains("'msiexec.exe'"));
        assert!(msi.contains("'/passive', '/norestart'"));
    }

    #[test]
    fn parses_atom_tags_and_expanded_assets() {
        let xml = r#"
            <feed>
              <entry><link href="https://github.com/jayant1309/glass-flow-rs/releases/tag/v0.5.5"/></entry>
              <entry><link href="https://github.com/jayant1309/glass-flow-rs/releases/tag/native-v0.5.0"/></entry>
              <entry><link href="https://github.com/jayant1309/glass-flow-rs/releases/tag/v0.5.6"/></entry>
              <entry><link href="https://github.com/jayant1309/glass-flow-rs/releases/tag/v0.5.6"/></entry>
            </feed>
        "#;
        assert_eq!(parse_atom_tags(xml), vec!["v0.5.6", "v0.5.5"]);

        let html = r#"
            <a href="/jayant1309/glass-flow-rs/releases/download/v0.5.6/Glass-Flow-macOS.dmg">dmg</a>
            <a href="/jayant1309/glass-flow-rs/releases/download/v0.5.6/glass-flow-native-android.apk">apk</a>
            <a href="/evil/repo/releases/download/v9.9.9/malware.dmg">bad</a>
        "#;
        let assets = parse_expanded_assets(html, "jayant1309/glass-flow-rs");
        assert_eq!(assets.len(), 2);
        assert_eq!(
            pick_macos_asset(&assets).map(|(n, _)| n),
            Some("Glass-Flow-macOS.dmg".to_string())
        );
    }
}
