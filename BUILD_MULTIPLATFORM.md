# Glass Flow — Multi-Platform Build & Sideload Guide

This workspace builds **Glass Flow** for **4 platforms** from a single Rust + Tauri v2 codebase:

| Platform | Deliverable | Audio Extractor | Navigation |
| --- | --- | --- | --- |
| **macOS** | `Glass Flow.app` / `.dmg` | Local `yt-dlp` | Mouse + Keyboard + Trackpad |
| **Windows 10/11** | `.exe` (NSIS) & `.msi` installer | Bundled `yt-dlp.exe` sidecar (no console flash) | Mouse + Keyboard |
| **Android Phones / Tablets** | Universal `.apk` (`arm64-v8a` + `armeabi-v7a`) | Built-in Kotlin `NewPipeExtractor` (standalone) | Touch + Mobile Safe-Area UI |
| **Amazon Fire TV Stick & Android TV** | Same Universal `.apk` (`LEANBACK_LAUNCHER` + banner) | Built-in Kotlin `NewPipeExtractor` (standalone) | 10-Foot D-Pad Spatial Nav + Remote Media Keys |

---

## 1. Build Windows, Android/Fire TV, and macOS via GitHub Actions (Recommended)

Because cross-compiling Windows `.exe` installers and Android APKs requires the Windows SDK and Android SDK/NDK, the easiest way is to push this folder to a **private** GitHub repository and let `.github/workflows/build.yml` build everything automatically.

```bash
cd /Users/jayant/Projects/glass-player-rs

# Initialize git & commit locally
git init -b main
git add .
git commit -m "Multi-platform Glass Flow (macOS, Windows, Android, Fire TV)"

# Create a private GitHub repo and push (using GitHub CLI)
gh repo create glass-flow-rs --private --source=. --push

# Trigger the multi-platform build workflow
gh workflow run build.yml
```

Watch progress in your terminal (`gh run watch`) or on GitHub under **Actions**. When finished, download the artifacts:
- **`glass-flow-windows`** → `Glass Flow_0.1.0_x64-setup.exe` / `.msi`
- **`glass-flow-android-firetv-apk`** → `glass-flow-android-firetv-universal.apk`
- **`glass-flow-macos`** → `Glass Flow.dmg` / `Glass Flow.app`

---

## 2. Sideload onto Amazon Fire TV Stick

### Option A — ADB over Wi-Fi (Fastest from Mac/PC)
1. On your Fire TV Stick, go to **Settings → My Fire TV → About**, and click the Fire TV Stick name **7 times** to unlock **Developer Options**.
2. Go to **Settings → My Fire TV → Developer Options** and enable **ADB Debugging** and **Install unknown apps**.
3. Note your Fire TV Stick's IP address in **Settings → My Fire TV → About → Network**.
4. From your Mac or PC (with `adb` installed, e.g. `brew install android-platform-tools`):
   ```bash
   adb connect <FIRE_TV_IP>:5555
   # Accept the "Allow USB debugging?" prompt on your TV screen
   adb install -r glass-flow-android-firetv-universal.apk
   ```
5. **Glass Flow** will appear on your Fire TV Apps row with its native Leanback banner.

### Option B — Downloader App on Fire TV
1. Install **Downloader** from the Amazon Appstore on your Fire TV Stick.
2. Enable **Install unknown apps → Downloader: ON** under Developer Options.
3. Host the `.apk` on your local network from your Mac:
   ```bash
   cd /path/to/downloaded/apk
   python3 -m http.server 8080
   ```
4. Enter `http://<YOUR_MAC_IP>:8080/glass-flow-android-firetv-universal.apk` in Downloader and install.

### Fire TV Remote Controls
- **D-Pad Up / Down / Left / Right**: Navigate playlists, tracks, tabs, and player dock with high-visibility white focus rings.
- **Cover-Flow Carousel**: Focus the album carousel in **Now Playing**, then press **Left / Right** to flip covers smoothly, **Select (Center)** to Play/Pause, **Down** to jump to the dock, or **Up** to return to the top tabs.
- **Media Keys**: Hardware **Play/Pause**, **Fast Forward (+10s)**, **Rewind (-10s)**, and **Back** buttons all work natively.

---

## 3. Install on Android Phones & Tablets

1. Transfer `glass-flow-android-firetv-universal.apk` to your Android phone (or install via `adb install -r glass-flow-android-firetv-universal.apk`).
2. Tap the `.apk` file and allow **Install unknown apps** when prompted.
3. No Mac or PC server is required — audio extraction runs directly on-device via the embedded Kotlin `NewPipeExtractor` bridge.

---

## 4. Build Locally on a Windows PC (Optional)

If you want to build directly on Windows without GitHub Actions:
1. Install **Rust** (`rustup`), **Node.js 20+**, and **Visual Studio C++ Build Tools** (Desktop development with C++).
2. Download `yt-dlp.exe` into `src-tauri\binaries\yt-dlp-x86_64-pc-windows-msvc.exe`:
   ```powershell
   New-Item -ItemType Directory -Force -Path "src-tauri\binaries" | Out-Null
   Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile "src-tauri\binaries\yt-dlp-x86_64-pc-windows-msvc.exe"
   ```
3. Run:
   ```powershell
   npm install
   npx tauri build --config src-tauri/tauri.windows.conf.json
   ```
4. Installers are generated in `target\release\bundle\nsis\` (`.exe`) and `target\release\bundle\msi\` (`.msi`).
