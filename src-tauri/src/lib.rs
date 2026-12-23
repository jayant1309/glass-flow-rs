use std::sync::{Arc, OnceLock};
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const PREFERRED_PORT: u16 = 17420;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let win_slot: Arc<OnceLock<WebviewWindow>> = Arc::new(OnceLock::new());

            #[cfg(desktop)]
            let window_ctl: Option<glass_core::server::WindowActionHandler> = {
                let slot = win_slot.clone();
                Some(Arc::new(move |action| {
                    let Some(win) = slot.get() else {
                        return Err("Window not ready".to_string());
                    };
                    match action {
                        glass_core::server::WindowAction::ToggleFullscreen => {
                            let is_fs = win.is_fullscreen().map_err(|e| e.to_string())?;
                            win.set_fullscreen(!is_fs).map_err(|e| e.to_string())?;
                            Ok(!is_fs)
                        }
                        glass_core::server::WindowAction::StartDrag => {
                            win.start_dragging().map_err(|e| e.to_string())?;
                            Ok(false)
                        }
                        glass_core::server::WindowAction::IsFullscreen => {
                            win.is_fullscreen().map_err(|e| e.to_string())
                        }
                    }
                }))
            };

            #[cfg(not(desktop))]
            let window_ctl: Option<glass_core::server::WindowActionHandler> = None;

            let addr = tauri::async_runtime::block_on(async {
                glass_core::server::spawn_server_with_window_ctl(PREFERRED_PORT, window_ctl).await
            })
            .expect("Failed to start embedded glass-core HTTP server");

            let query = if cfg!(target_os = "macos") {
                "?desktop=macos"
            } else if cfg!(target_os = "windows") {
                "?desktop=windows"
            } else if cfg!(target_os = "android") {
                "?platform=android"
            } else {
                ""
            };

            let url_str = format!("http://127.0.0.1:{}/{query}", addr.port());
            let parsed_url: url::Url = url_str.parse().expect("Invalid localhost URL");

            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url));

            #[cfg(desktop)]
            let builder = builder
                .title("Glass Flow")
                .inner_size(1280.0, 820.0)
                .min_inner_size(860.0, 620.0)
                .center();

            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);

            #[cfg(target_os = "windows")]
            let builder = builder.additional_browser_args(
                "--renderer-process-limit=1 \
                 --disk-cache-size=52428800 \
                 --media-cache-size=33554432 \
                 --disable-extensions \
                 --disable-component-update \
                 --disable-background-networking \
                 --disable-sync \
                 --disable-features=msSmartScreenProtection,Translate,AutofillServerCommunication,OptimizationHints,MediaRouter,CalculateNativeWinOcclusion \
                 --js-flags=--max-old-space-size=192",
            );

            let window = builder.build()?;
            let _ = win_slot.set(window);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Glass Flow application");
}
