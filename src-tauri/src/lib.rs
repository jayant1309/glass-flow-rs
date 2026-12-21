use tauri::{WebviewUrl, WebviewWindowBuilder};

const PREFERRED_PORT: u16 = 17420;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let addr = tauri::async_runtime::block_on(async {
                glass_core::server::spawn_server(PREFERRED_PORT).await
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

            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Glass Flow application");
}
