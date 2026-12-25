use crate::types::{DeviceInfo, PlaybackSnapshot, RemoteCommand};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, RwLock};
use tokio_tungstenite::tungstenite::Message;

pub enum IncomingRealtimeEvent {
    Command {
        target_device_id: String,
        command: RemoteCommand,
    },
    State {
        info: DeviceInfo,
        snapshot: PlaybackSnapshot,
    },
}

pub struct RealtimeHub {
    connected: AtomicBool,
    next_ref: AtomicU64,
    topic: RwLock<String>,
    tx: RwLock<Option<mpsc::UnboundedSender<String>>>,
}

impl Default for RealtimeHub {
    fn default() -> Self {
        Self::new()
    }
}

impl RealtimeHub {
    pub fn new() -> Self {
        Self {
            connected: AtomicBool::new(false),
            next_ref: AtomicU64::new(1),
            topic: RwLock::new(String::new()),
            tx: RwLock::new(None),
        }
    }

    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Relaxed)
    }

    fn next_ref_str(&self) -> String {
        self.next_ref.fetch_add(1, Ordering::Relaxed).to_string()
    }

    pub async fn broadcast_command(
        &self,
        target_device_id: &str,
        sender_device_id: &str,
        cmd: &RemoteCommand,
    ) -> bool {
        if !self.is_connected() {
            return false;
        }
        let topic = self.topic.read().await.clone();
        let tx = self.tx.read().await.clone();
        let Some(tx) = tx else {
            return false;
        };
        if topic.is_empty() {
            return false;
        }
        let msg = json!({
            "topic": topic,
            "event": "broadcast",
            "payload": {
                "type": "broadcast",
                "event": "cmd",
                "payload": {
                    "targetDeviceId": target_device_id,
                    "senderDeviceId": sender_device_id,
                    "command": cmd,
                }
            },
            "ref": self.next_ref_str(),
        });
        tx.send(msg.to_string()).is_ok()
    }

    pub async fn broadcast_state(&self, info: &DeviceInfo, snap: &PlaybackSnapshot) -> bool {
        if !self.is_connected() {
            return false;
        }
        let topic = self.topic.read().await.clone();
        let tx = self.tx.read().await.clone();
        let Some(tx) = tx else {
            return false;
        };
        if topic.is_empty() {
            return false;
        }
        let msg = json!({
            "topic": topic,
            "event": "broadcast",
            "payload": {
                "type": "broadcast",
                "event": "state",
                "payload": {
                    "info": info,
                    "snapshot": snap,
                }
            },
            "ref": self.next_ref_str(),
        });
        tx.send(msg.to_string()).is_ok()
    }

    pub async fn clear(&self) {
        self.connected.store(false, Ordering::Relaxed);
        *self.tx.write().await = None;
        self.topic.write().await.clear();
    }

    async fn set_active(&self, topic: String, tx: mpsc::UnboundedSender<String>) {
        *self.topic.write().await = topic;
        *self.tx.write().await = Some(tx);
        self.connected.store(true, Ordering::Relaxed);
    }
}

pub fn build_realtime_ws_url(base_url: &str, anon_key: &str) -> Option<String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return None;
    };
    Some(format!(
        "{ws_base}/realtime/v1/websocket?apikey={anon_key}&vsn=1.0.0"
    ))
}

pub fn parse_incoming_broadcast(text: &str) -> Option<IncomingRealtimeEvent> {
    let val: Value = serde_json::from_str(text).ok()?;
    if val.get("event").and_then(Value::as_str) != Some("broadcast") {
        return None;
    }
    let payload = val.get("payload")?;
    let ev = payload.get("event").and_then(Value::as_str)?;
    let inner = payload.get("payload")?;
    match ev {
        "cmd" => {
            let target = inner.get("targetDeviceId").and_then(Value::as_str)?.trim();
            if target.is_empty() {
                return None;
            }
            let cmd: RemoteCommand = serde_json::from_value(inner.get("command")?.clone()).ok()?;
            Some(IncomingRealtimeEvent::Command {
                target_device_id: target.to_string(),
                command: cmd,
            })
        }
        "state" => {
            let info: DeviceInfo = serde_json::from_value(inner.get("info")?.clone()).ok()?;
            let snapshot: PlaybackSnapshot =
                serde_json::from_value(inner.get("snapshot")?.clone()).ok()?;
            if info.device_id.trim().is_empty() {
                return None;
            }
            Some(IncomingRealtimeEvent::State { info, snapshot })
        }
        _ => None,
    }
}

pub fn spawn_realtime_session_runner<F, Fut>(
    hub: Arc<RealtimeHub>,
    base_url: String,
    anon_key: String,
    access_token: String,
    channel_id: String,
    on_event: F,
) -> tokio::task::JoinHandle<()>
where
    F: Fn(IncomingRealtimeEvent) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    tokio::spawn(async move {
        let Some(ws_url) = build_realtime_ws_url(&base_url, &anon_key) else {
            return;
        };
        let topic = format!("realtime:glass-connect:{channel_id}");
        let mut backoff_secs = 2u64;

        loop {
            match tokio_tungstenite::connect_async(&ws_url).await {
                Ok((ws_stream, _)) => {
                    backoff_secs = 2;
                    let (mut write, mut read) = ws_stream.split();
                    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();

                    let join_msg = json!({
                        "topic": topic,
                        "event": "phx_join",
                        "payload": {
                            "config": {
                                "broadcast": {
                                    "self": false,
                                    "ack": false
                                }
                            },
                            "access_token": access_token,
                        },
                        "ref": hub.next_ref_str(),
                    });
                    if write.send(Message::Text(join_msg.to_string().into())).await.is_err() {
                        hub.clear().await;
                        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
                        continue;
                    }
                    hub.set_active(topic.clone(), out_tx).await;

                    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
                    heartbeat.tick().await;

                    loop {
                        tokio::select! {
                            _ = heartbeat.tick() => {
                                let hb = json!({
                                    "topic": "phoenix",
                                    "event": "heartbeat",
                                    "payload": {},
                                    "ref": hub.next_ref_str(),
                                });
                                if write.send(Message::Text(hb.to_string().into())).await.is_err() {
                                    break;
                                }
                            }
                            maybe_out = out_rx.recv() => {
                                let Some(txt) = maybe_out else { break; };
                                if write.send(Message::Text(txt.into())).await.is_err() {
                                    break;
                                }
                            }
                            maybe_in = read.next() => {
                                match maybe_in {
                                    Some(Ok(Message::Text(txt))) => {
                                        if let Some(ev) = parse_incoming_broadcast(txt.as_str()) {
                                            on_event(ev).await;
                                        }
                                    }
                                    Some(Ok(Message::Ping(p))) => {
                                        let _ = write.send(Message::Pong(p)).await;
                                    }
                                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                                    _ => {}
                                }
                            }
                        }
                    }
                    hub.clear().await;
                }
                Err(_) => {
                    hub.clear().await;
                }
            }
            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(12);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_ws_url_and_parses_broadcasts() {
        let url = build_realtime_ws_url("https://abc.supabase.co/", "pk_123").unwrap();
        assert_eq!(url, "wss://abc.supabase.co/realtime/v1/websocket?apikey=pk_123&vsn=1.0.0");

        let cmd_frame = json!({
            "topic": "realtime:glass-connect:xyz",
            "event": "broadcast",
            "payload": {
                "event": "cmd",
                "payload": {
                    "targetDeviceId": "gf-1",
                    "senderDeviceId": "gf-2",
                    "command": { "action": "togglePlay" }
                }
            }
        })
        .to_string();
        match parse_incoming_broadcast(&cmd_frame).unwrap() {
            IncomingRealtimeEvent::Command { target_device_id, command } => {
                assert_eq!(target_device_id, "gf-1");
                assert_eq!(command.action, "togglePlay");
            }
            _ => panic!("expected command"),
        }
    }
}
