#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8000);

    match glass_core::server::spawn_server(port).await {
        Ok(addr) => {
            println!("Glass Flow (Rust) listening at http://{addr}");
            if let Err(err) = tokio::signal::ctrl_c().await {
                eprintln!("Signal error: {err}");
            }
        }
        Err(err) => {
            eprintln!("Failed to start Glass Flow server: {err}");
            std::process::exit(1);
        }
    }
}
