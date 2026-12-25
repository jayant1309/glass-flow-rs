use jni::objects::{JClass, JString};
use jni::sys::jint;
use jni::JNIEnv;
use std::sync::OnceLock;
use std::thread;

static SERVER_PORT: OnceLock<u16> = OnceLock::new();

#[no_mangle]
pub extern "system" fn Java_com_jayant_glassflow_nativeapp_RustCore_nativeStartServer(
    mut env: JNIEnv,
    _class: JClass,
    requested_port: jint,
    data_dir: JString,
) -> jint {
    if let Some(&port) = SERVER_PORT.get() {
        return port as jint;
    }

    if let Ok(dir_str) = env.get_string(&data_dir) {
        let dir = dir_str.to_string_lossy().into_owned();
        if !dir.is_empty() {
            let state_path = format!("{dir}/glass_connect_state.json");
            let cloud_path = format!("{dir}/glass_cloud_sync.json");
            std::env::set_var("GLASS_CONNECT_STATE_PATH", state_path);
            std::env::set_var("GLASS_CLOUD_STATE_PATH", cloud_path);
            std::env::set_var("HOME", &dir);
        }
    }

    let port = if (1..=65535).contains(&requested_port) {
        requested_port as u16
    } else {
        17420
    };

    let (tx, rx) = std::sync::mpsc::channel::<Result<u16, String>>();
    thread::Builder::new()
        .name("glass-core-server".to_string())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .worker_threads(4)
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    let _ = tx.send(Err(format!("tokio runtime error: {e}")));
                    return;
                }
            };
            rt.block_on(async move {
                match glass_core::server::spawn_server(port).await {
                    Ok(addr) => {
                        let _ = tx.send(Ok(addr.port()));
                        std::future::pending::<()>().await;
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err.to_string()));
                    }
                }
            });
        })
        .ok();

    match rx.recv_timeout(std::time::Duration::from_secs(10)) {
        Ok(Ok(bound_port)) => {
            let _ = SERVER_PORT.set(bound_port);
            bound_port as jint
        }
        Ok(Err(err)) => {
            eprintln!("glass-android-ffi failed to start server: {err}");
            -1
        }
        Err(_) => {
            eprintln!("glass-android-ffi timed out waiting for server bind");
            -2
        }
    }
}
