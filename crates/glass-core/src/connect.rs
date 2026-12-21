use crate::types::{
    DeviceIdentityUpdate, DeviceInfo, PeerDevice, PlaybackSnapshot, RemoteCommand,
};
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::UdpSocket;
use tokio::sync::{broadcast, RwLock};

pub const DISCOVERY_PORT: u16 = 17421;
pub const MULTICAST_ADDR: Ipv4Addr = Ipv4Addr::new(239, 255, 74, 20);
pub const BEACON_MAGIC: &str = "glass-connect-v1";
const PEER_TTL: Duration = Duration::from_secs(12);

#[derive(Debug, Clone)]
pub enum ConnectEvent {
    Command(RemoteCommand),
    State(PlaybackSnapshot),
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_device_id() -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "glass".to_string());
    let mut h: u64 = 14695981039346656037 ^ ((ts as u64).wrapping_mul(1099511628211));
    for b in host.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    h ^= (pid as u64).wrapping_mul(0x9e3779b97f4a7c15);
    format!("gf-{h:016x}")
}

pub fn detect_local_ipv4() -> String {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(local) = sock.local_addr() {
                let ip = local.ip();
                if !ip.is_unspecified() && !ip.is_loopback() {
                    return ip.to_string();
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

pub fn is_private_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private() || v4.is_loopback() || v4.is_link_local()
        }
        IpAddr::V6(v6) => {
            let seg0 = v6.segments()[0];
            v6.is_loopback() || (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

fn default_device_type() -> String {
    if cfg!(target_os = "macos") {
        "macos".to_string()
    } else if cfg!(target_os = "windows") {
        "windows".to_string()
    } else if cfg!(target_os = "android") {
        "android".to_string()
    } else {
        "desktop".to_string()
    }
}

fn default_device_name() -> String {
    if let Ok(custom) = std::env::var("GLASS_DEVICE_NAME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(host) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        let short = host.split('.').next().unwrap_or(&host).trim();
        if !short.is_empty() && short != "localhost" {
            return short.to_string();
        }
    }
    if cfg!(target_os = "macos") {
        "Mac".to_string()
    } else if cfg!(target_os = "windows") {
        "Windows PC".to_string()
    } else if cfg!(target_os = "android") {
        "Android Device".to_string()
    } else {
        "Glass Flow".to_string()
    }
}

fn subnet_broadcast_addr(ip_str: &str) -> Option<SocketAddr> {
    let v4: Ipv4Addr = ip_str.parse().ok()?;
    if v4.is_loopback() || v4.is_unspecified() {
        return None;
    }
    let [a, b, c, _] = v4.octets();
    Some(SocketAddr::V4(SocketAddrV4::new(
        Ipv4Addr::new(a, b, c, 255),
        DISCOVERY_PORT,
    )))
}

pub fn parse_beacon_packet(bytes: &[u8], src_ip: IpAddr, self_id: &str) -> Option<PeerDevice> {
    if !is_private_lan_ip(src_ip) {
        return None;
    }
    let val: Value = serde_json::from_slice(bytes).ok()?;
    if val.get("magic").and_then(Value::as_str) != Some(BEACON_MAGIC) {
        return None;
    }
    if val.get("kind").and_then(Value::as_str) != Some("beacon") {
        return None;
    }
    let device_id = val.get("deviceId").and_then(Value::as_str)?.trim();
    if device_id.is_empty() || device_id == self_id {
        return None;
    }
    let port = val.get("port").and_then(Value::as_u64)? as u16;
    if port == 0 {
        return None;
    }
    let name = val
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Glass Flow")
        .trim()
        .to_string();
    let device_type = val
        .get("deviceType")
        .and_then(Value::as_str)
        .unwrap_or("desktop")
        .trim()
        .to_string();
    let is_playing = val
        .get("isPlaying")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let now_playing_title = val
        .get("nowPlayingTitle")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let now_playing_artist = val
        .get("nowPlayingArtist")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Some(PeerDevice {
        device_id: device_id.to_string(),
        name,
        device_type,
        ip: src_ip.to_string(),
        port,
        is_playing,
        now_playing_title,
        now_playing_artist,
        manual: false,
        last_seen_ms: now_unix_ms(),
    })
}

pub fn interpolate_snapshot(
    mut snap: PlaybackSnapshot,
    elapsed_secs: f64,
) -> PlaybackSnapshot {
    if snap.is_playing && elapsed_secs > 0.0 {
        let advanced = snap.current_time + elapsed_secs;
        snap.current_time = if snap.duration > 0.0 {
            advanced.min(snap.duration)
        } else {
            advanced
        };
    }
    snap
}

pub struct ConnectService {
    self_info: RwLock<DeviceInfo>,
    local_state: RwLock<PlaybackSnapshot>,
    last_state_instant: RwLock<Option<Instant>>,
    peers: RwLock<HashMap<String, (Instant, PeerDevice)>>,
    event_tx: broadcast::Sender<ConnectEvent>,
}

impl Default for ConnectService {
    fn default() -> Self {
        Self::new()
    }
}

impl ConnectService {
    pub fn new() -> Self {
        let (event_tx, _) = broadcast::channel(64);
        let info = DeviceInfo {
            device_id: generate_device_id(),
            name: default_device_name(),
            device_type: default_device_type(),
            ip: detect_local_ipv4(),
            port: 17420,
            is_playing: false,
            now_playing_title: String::new(),
            now_playing_artist: String::new(),
        };
        Self {
            self_info: RwLock::new(info),
            local_state: RwLock::new(PlaybackSnapshot::default()),
            last_state_instant: RwLock::new(None),
            peers: RwLock::new(HashMap::new()),
            event_tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ConnectEvent> {
        self.event_tx.subscribe()
    }

    pub async fn get_self_info(&self) -> DeviceInfo {
        self.self_info.read().await.clone()
    }

    pub async fn update_identity(&self, update: DeviceIdentityUpdate) -> DeviceInfo {
        let mut info = self.self_info.write().await;
        if let Some(name) = update.name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                info.name = trimmed.chars().take(48).collect();
            }
        }
        if let Some(dtype) = update.device_type {
            let trimmed = dtype.trim().to_lowercase();
            if matches!(
                trimmed.as_str(),
                "macos" | "windows" | "tv" | "mobile" | "android" | "desktop"
            ) {
                info.device_type = trimmed;
            }
        }
        info.clone()
    }

    pub async fn update_local_state(&self, mut snap: PlaybackSnapshot) {
        snap.updated_at_ms = now_unix_ms();

        let (title, artist) = if snap.active_index >= 0
            && (snap.active_index as usize) < snap.queue.len()
        {
            let tr = &snap.queue[snap.active_index as usize];
            (tr.title.clone(), tr.artist.clone())
        } else {
            (String::new(), String::new())
        };

        {
            let mut info = self.self_info.write().await;
            info.is_playing = snap.is_playing;
            info.now_playing_title = title;
            info.now_playing_artist = artist;
        }
        {
            *self.local_state.write().await = snap.clone();
            *self.last_state_instant.write().await = Some(Instant::now());
        }
        let _ = self.event_tx.send(ConnectEvent::State(snap));
    }

    pub async fn get_interpolated_state(&self) -> PlaybackSnapshot {
        let snap = self.local_state.read().await.clone();
        let elapsed = self
            .last_state_instant
            .read()
            .await
            .map(|t| t.elapsed().as_secs_f64())
            .unwrap_or(0.0);
        interpolate_snapshot(snap, elapsed)
    }

    pub fn emit_local_command(&self, cmd: RemoteCommand) {
        let _ = self.event_tx.send(ConnectEvent::Command(cmd));
    }

    pub async fn list_peers(&self) -> (DeviceInfo, Vec<PeerDevice>) {
        let self_info = self.get_self_info().await;
        let mut guard = self.peers.write().await;
        guard.retain(|_, (ts, p)| p.manual || ts.elapsed() < PEER_TTL);
        let mut list: Vec<PeerDevice> = guard.values().map(|(_, p)| p.clone()).collect();
        list.sort_by(|a, b| {
            b.is_playing
                .cmp(&a.is_playing)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        (self_info, list)
    }

    pub async fn add_manual_peer(
        &self,
        http: &Client,
        host: &str,
        port: u16,
    ) -> Result<PeerDevice, String> {
        let raw = host.trim();
        if raw.is_empty() {
            return Err("Host or IP address is required".to_string());
        }

        // Allow "192.168.1.42:17420" or plain "192.168.1.42"
        let (clean_host, effective_port) = if let Some((h, p_str)) = raw.rsplit_once(':') {
            if let Ok(parsed_p) = p_str.parse::<u16>() {
                (h.trim(), parsed_p)
            } else {
                (raw, port)
            }
        } else {
            (raw, port)
        };

        let resolved_ip: IpAddr = match clean_host.parse::<IpAddr>() {
            Ok(ip) => ip,
            Err(_) => {
                let mut addrs = tokio::net::lookup_host((clean_host, effective_port))
                    .await
                    .map_err(|_| format!("Could not resolve host '{clean_host}'"))?;
                addrs
                    .next()
                    .map(|sa| sa.ip())
                    .ok_or_else(|| format!("No IP address found for '{clean_host}'"))?
            }
        };

        if !is_private_lan_ip(resolved_ip) {
            return Err("Only private local Wi-Fi (LAN) addresses are allowed".to_string());
        }

        let probe_url = format!("http://{resolved_ip}:{effective_port}/api/connect/info");
        let resp = http
            .get(&probe_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .map_err(|e| format!("Could not reach Glass Flow at {resolved_ip}:{effective_port} ({e})"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Device at {resolved_ip}:{effective_port} returned HTTP {}",
                resp.status().as_u16()
            ));
        }

        let info: DeviceInfo = resp
            .json()
            .await
            .map_err(|_| "Target is not a Glass Flow instance".to_string())?;

        let self_id = self.self_info.read().await.device_id.clone();
        if info.device_id == self_id {
            return Err("That address belongs to this device".to_string());
        }

        let peer = PeerDevice {
            device_id: info.device_id.clone(),
            name: info.name,
            device_type: info.device_type,
            ip: resolved_ip.to_string(),
            port: effective_port,
            is_playing: info.is_playing,
            now_playing_title: info.now_playing_title,
            now_playing_artist: info.now_playing_artist,
            manual: true,
            last_seen_ms: now_unix_ms(),
        };

        self.peers
            .write()
            .await
            .insert(peer.device_id.clone(), (Instant::now(), peer.clone()));
        Ok(peer)
    }

    async fn get_peer(&self, peer_id: &str) -> Result<PeerDevice, String> {
        let guard = self.peers.read().await;
        guard
            .get(peer_id)
            .map(|(_, p)| p.clone())
            .ok_or_else(|| "Device is no longer available on Wi-Fi".to_string())
    }

    pub async fn fetch_remote_state(
        &self,
        http: &Client,
        peer_id: &str,
    ) -> Result<PlaybackSnapshot, String> {
        let peer = self.get_peer(peer_id).await?;
        let url = format!("http://{}:{}/api/connect/state", peer.ip, peer.port);
        let resp = http
            .get(&url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .map_err(|e| format!("Lost connection to {}: {e}", peer.name))?;

        if !resp.status().is_success() {
            return Err(format!("{} returned HTTP {}", peer.name, resp.status().as_u16()));
        }
        let snap: PlaybackSnapshot = resp
            .json()
            .await
            .map_err(|e| format!("Invalid playback state from {}: {e}", peer.name))?;

        // Refresh peer metadata from latest state
        let mut guard = self.peers.write().await;
        if let Some((ts, stored)) = guard.get_mut(peer_id) {
            *ts = Instant::now();
            stored.is_playing = snap.is_playing;
            if snap.active_index >= 0 && (snap.active_index as usize) < snap.queue.len() {
                let tr = &snap.queue[snap.active_index as usize];
                stored.now_playing_title = tr.title.clone();
                stored.now_playing_artist = tr.artist.clone();
            }
            stored.last_seen_ms = now_unix_ms();
        }
        Ok(snap)
    }

    pub async fn send_remote_command(
        &self,
        http: &Client,
        peer_id: &str,
        cmd: &RemoteCommand,
    ) -> Result<(), String> {
        let peer = self.get_peer(peer_id).await?;
        let url = format!("http://{}:{}/api/connect/command", peer.ip, peer.port);
        let resp = http
            .post(&url)
            .json(cmd)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| format!("Could not send command to {}: {e}", peer.name))?;

        if !resp.status().is_success() {
            return Err(format!("{} rejected command (HTTP {})", peer.name, resp.status().as_u16()));
        }
        Ok(())
    }

    pub async fn transfer_to_peer(
        &self,
        http: &Client,
        target_peer_id: &str,
    ) -> Result<(), String> {
        let snap = self.get_interpolated_state().await;
        let cmd = RemoteCommand {
            action: "transferIn".to_string(),
            snapshot: Some(snap),
            ..Default::default()
        };
        self.send_remote_command(http, target_peer_id, &cmd).await?;
        self.emit_local_command(RemoteCommand {
            action: "pause".to_string(),
            ..Default::default()
        });
        Ok(())
    }

    pub fn start_discovery(self: Arc<Self>, http_port: u16) {
        tokio::spawn(async move {
            {
                let mut info = self.self_info.write().await;
                info.port = http_port;
                info.ip = detect_local_ipv4();
            }

            let socket = match UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT)).await {
                Ok(s) => s,
                Err(_) => match UdpSocket::bind(("0.0.0.0", 0)).await {
                    Ok(s) => s,
                    Err(_) => return,
                },
            };

            let _ = socket.set_broadcast(true);
            let _ = socket.join_multicast_v4(MULTICAST_ADDR, Ipv4Addr::UNSPECIFIED);

            let sock = Arc::new(socket);

            // Immediate discovery ping so peers reply in <200ms
            let ping = json!({
                "magic": BEACON_MAGIC,
                "kind": "discover",
            })
            .to_string();
            send_lan_packet(&sock, ping.as_bytes(), &self.get_self_info().await.ip).await;

            // Periodic beacon announcer task
            let self_ann = self.clone();
            let sock_ann = sock.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(2500));
                loop {
                    ticker.tick().await;
                    let info = self_ann.get_self_info().await;
                    let payload = build_beacon_json(&info);
                    send_lan_packet(&sock_ann, payload.as_bytes(), &info.ip).await;
                }
            });

            // Incoming UDP packet listener loop
            let mut buf = [0u8; 2048];
            loop {
                let Ok((len, src)) = sock.recv_from(&mut buf).await else {
                    continue;
                };
                let slice = &buf[..len];
                if let Ok(val) = serde_json::from_slice::<Value>(slice) {
                    if val.get("magic").and_then(Value::as_str) != Some(BEACON_MAGIC) {
                        continue;
                    }
                    let kind = val.get("kind").and_then(Value::as_str).unwrap_or("");
                    if kind == "discover" && is_private_lan_ip(src.ip()) {
                        let info = self.get_self_info().await;
                        let payload = build_beacon_json(&info);
                        let _ = sock.send_to(payload.as_bytes(), src).await;
                        continue;
                    }
                }

                let self_id = self.self_info.read().await.device_id.clone();
                if let Some(peer) = parse_beacon_packet(slice, src.ip(), &self_id) {
                    let mut guard = self.peers.write().await;
                    let manual = guard.get(&peer.device_id).is_some_and(|(_, p)| p.manual);
                    let mut updated = peer;
                    updated.manual = manual;
                    guard.insert(updated.device_id.clone(), (Instant::now(), updated));
                    guard.retain(|_, (ts, p)| p.manual || ts.elapsed() < PEER_TTL);
                }
            }
        });
    }
}

fn build_beacon_json(info: &DeviceInfo) -> String {
    json!({
        "magic": BEACON_MAGIC,
        "kind": "beacon",
        "deviceId": info.device_id,
        "name": info.name,
        "deviceType": info.device_type,
        "port": info.port,
        "isPlaying": info.is_playing,
        "nowPlayingTitle": info.now_playing_title,
        "nowPlayingArtist": info.now_playing_artist,
    })
    .to_string()
}

async fn send_lan_packet(sock: &UdpSocket, bytes: &[u8], local_ip: &str) {
    let mut targets = vec![
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::BROADCAST, DISCOVERY_PORT)),
        SocketAddr::V4(SocketAddrV4::new(MULTICAST_ADDR, DISCOVERY_PORT)),
    ];
    if let Some(sub) = subnet_broadcast_addr(local_ip) {
        targets.push(sub);
    }
    for addr in targets {
        let _ = sock.send_to(bytes, addr).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_private_lan_ips() {
        assert!(is_private_lan_ip("192.168.1.42".parse().unwrap()));
        assert!(is_private_lan_ip("10.0.0.15".parse().unwrap()));
        assert!(is_private_lan_ip("172.16.4.9".parse().unwrap()));
        assert!(is_private_lan_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_private_lan_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_private_lan_ip("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn interpolates_playing_timestamp_and_clamps_to_duration() {
        let playing = PlaybackSnapshot {
            is_playing: true,
            current_time: 195.0,
            duration: 200.0,
            ..Default::default()
        };
        let adv = interpolate_snapshot(playing, 12.0);
        assert_eq!(adv.current_time, 200.0);

        let paused = PlaybackSnapshot {
            is_playing: false,
            current_time: 42.0,
            duration: 200.0,
            ..Default::default()
        };
        let still = interpolate_snapshot(paused, 10.0);
        assert_eq!(still.current_time, 42.0);
    }

    #[test]
    fn parses_beacon_and_ignores_self_id() {
        let payload = json!({
            "magic": BEACON_MAGIC,
            "kind": "beacon",
            "deviceId": "gf-peer-1",
            "name": "Living Room Fire TV",
            "deviceType": "tv",
            "port": 17420,
            "isPlaying": true,
            "nowPlayingTitle": "Blinding Lights",
            "nowPlayingArtist": "The Weeknd"
        })
        .to_string();

        let src_ip: IpAddr = "192.168.1.77".parse().unwrap();
        let peer = parse_beacon_packet(payload.as_bytes(), src_ip, "gf-self").unwrap();
        assert_eq!(peer.name, "Living Room Fire TV");
        assert_eq!(peer.device_type, "tv");
        assert_eq!(peer.ip, "192.168.1.77");
        assert!(peer.is_playing);

        // Self beacon must be ignored
        assert!(parse_beacon_packet(payload.as_bytes(), src_ip, "gf-peer-1").is_none());
        // Public IP must be rejected
        assert!(parse_beacon_packet(payload.as_bytes(), "8.8.8.8".parse().unwrap(), "gf-self").is_none());
    }
}
