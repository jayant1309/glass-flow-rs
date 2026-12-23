# Glass Flow Mobile — Design System Master (`MASTER.md`)

> Source of truth for Glass Flow Android & mobile-web Liquid Glass UI, including future account-sync screens. Keep desktop (`body:not(.is-mobile):not(.is-tv)`) and Fire TV (`body.is-tv`) untouched.

## 1. Visual Direction
- **Style**: Spatial OLED Dark Mode + iOS 26-inspired Liquid Glass surfaces.
- **Hierarchy**: Deep black canvas (`#030306`), translucent frosted pills (`backdrop-filter: blur(26px) saturate(170%)`), luminous hairline borders, subtle top inner highlight (`inset 0 1px 0 rgba(255,255,255,0.18..0.24)`).
- **Dynamic Accent**: Extracted dominant saturated color from active artwork (`--accent-color`, `--accent-rgb`, `--accent-fg`) tints play pill, scrubber fill/thumb, active bottom tab, and brand mark.
- **Ambient Backdrop**: Drifting 3-blob aurora mesh when paused/idle (`opacity: 0.82`); crossfades to blurred album art Wash when playing (`opacity: 0.44`).
- **Light Theme (`data-theme="paper"`)**: Crisp translucent white glass (`rgba(255,255,255,0.84)`) with dark ink (`#09090d`), maintaining `>= 4.5:1` contrast.

## 2. Core Tokens
| Token | Value | Usage |
| --- | --- | --- |
| `--bg` | `#030306` | OLED base background |
| `--fg` | `#f8fafc` | Primary text (`>= 4.5:1`) |
| `--fg-secondary` | `#b4b6c4` | Artist / metadata |
| `--glass-border` | `rgba(255, 255, 255, 0.14)` | Card / pill border |
| `--glass-border-strong` | `rgba(255, 255, 255, 0.22)` | Focused / modal / sheet border |
| `--mobile-nav-h` | `62px` | Floating 4-tab bottom nav height |
| `--mobile-mini-h` | `62px` | Floating mini-player pill height |
| `--card-radius` | `26px` | Now Playing cover art radius |
| Grid Card Radius | `18px–22px` | Explore / Library / Search cards |
| Sheet Radius | `28px` | Bottom sheets (`Queue`, `More`, `Devices`, `Volume`) |
| Pill Radius | `9999px` | Bottom nav, buttons, search bar |

## 3. Navigation & Layout Shell
- **Top Bar**: `height: calc(var(--safe-top) + 56px)`. Left: brand dot + active view title (`Glass Flow`, `Explore`, `Library`, `Search`, `Settings`). Right: Spotify Connect icon + Settings/Account icon (`44×44px`, future account avatar slot).
- **Bottom Nav (`#mobile-bottom-nav`)**: Floating pill with 4 tabs: **Home · Explore · Library · Search**. Each tab `>= 48dp` (`52px` tall). Hidden on Fullscreen Now Playing.
- **Mini-Player (`#player-dock` on `view-home`)**: Floating pill positioned `8px` above bottom nav (`bottom: calc(var(--safe-bottom) + 80px)`), slim `3px` progress bar along bottom edge, rotating vinyl art, title/artist, Like, Play/Pause, Next. Tap or swipe up opens Fullscreen.
- **Grids**: 2-column compact grids on Explore, Library Playlists, Search Categories, and Artist Discography (`gap: 12px`).
- **Safe Areas**: Always consume `--safe-top` and `--safe-bottom` (injected natively by Android `MainActivity`). Bottom content padding: `calc(var(--safe-bottom) + 158px)`.
- **State Preservation**: Retain per-tab scroll position (`home:for-you`, `home:hot-new`, `library`, `search`, `recent`, `settings`).

## 4. Touch Targets, Gestures & Sheets
- **Minimum Touch Target**: `>= 48dp` primary nav/controls (`52px` tabs, `48px` sheet rows, `44–64px` transport/header icons).
- **Vertical Sheet Gestures**:
  - Swipe up on mini-player → open Fullscreen Now Playing.
  - Swipe down on `#stage-sheet-handle` → dismiss Fullscreen Now Playing.
  - Swipe down on top of `Queue`, `More`, `Devices`, `Volume` sheets → dismiss sheet.
  - Tap `#mobile-sheet-backdrop` scrim → dismiss active sheet.
- **Avoid Conflicts**: Keep horizontal carousel swipes inside central viewport away from Android system edge-back zones.
- **Back Button**: Close overlays/sheets/details/Now Playing in stack order via `window.__glassHandleBack()` before minimizing app.

## 5. Now Playing, Lyrics & Visualizer
- **Fullscreen Controls**: `#btn-stage-exit`, `#btn-stage-cd`, `#btn-stage-viz`, and `#btn-dock-add-playlist` live strictly inside `body.view-player` (never on Home).
- **Visualizer**: Mobile WebAudio `AnalyserNode` attaches strictly after user enables Visualizer (keeps background/remote playback safe from suspended `AudioContext`). `bars` style uses `32` bars under `600px` width.
- **Lyrics Mode**: Docked `#lyrics-mini-header` with live 3D `rotateY` cover flip on track change; keep `>= 16px` breathing gap above `#player-dock`.

## 6. Motion & Accessibility
- **Easing**: `var(--ease-fluid)` / `cubic-bezier(0.22, 1, 0.36, 1)`, durations `220–340ms` for sheets/tabs, `460ms` for mini-cover flip.
- **Reduced Motion**: Honor `@media (prefers-reduced-motion: reduce)` by disabling sheet rise, flip, popover entrance, and aurora mesh animations.
- **Contrast**: Verify primary & secondary text `>= 4.5:1` over artwork tint washes and `paper` light theme.

## 7. Future Account & Sync Slot
- Place Account / Cloud Sync entry inside top-bar right cluster (adjacent to Settings gear) and Settings header card so playlist sync across macOS, Windows, and Android drops in without shifting bottom tabs.
