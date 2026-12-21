/**
 * Glass Connect — Spotify Connect-style LAN multi-device discovery,
 * real-time two-way SSE command control, and seamless playback handoff.
 */

const DEVICE_NAME_KEY = "glass_device_name";

export function getSavedDeviceName() {
  try {
    return localStorage.getItem(DEVICE_NAME_KEY) || "";
  } catch {
    return "";
  }
}

export function saveDeviceName(name) {
  try {
    const clean = String(name || "").trim();
    if (clean) localStorage.setItem(DEVICE_NAME_KEY, clean);
    else localStorage.removeItem(DEVICE_NAME_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function updateDeviceIdentity({ name = undefined, deviceType = undefined } = {}) {
  try {
    const body = {};
    if (name !== undefined && String(name).trim()) body.name = String(name).trim();
    if (deviceType !== undefined) body.deviceType = deviceType;
    const res = await fetch("/api/connect/identity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export async function fetchPeers() {
  const res = await fetch("/api/connect/peers");
  if (!res.ok) throw new Error(`Peers fetch failed (${res.status})`);
  return res.json();
}

export async function scanLanDevices() {
  const res = await fetch("/api/connect/scan", { method: "POST" });
  if (!res.ok) throw new Error(`Wi-Fi scan failed (${res.status})`);
  return res.json();
}

export async function addManualPeer(host, port = 17420) {
  const res = await fetch("/api/connect/peers/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host, port }),
  });
  if (!res.ok) {
    let msg = `Could not connect (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export async function pushLocalState(snapshot) {
  try {
    await fetch("/api/connect/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
    });
  } catch {
    // Non-fatal background sync error
  }
}

export async function fetchRemoteState(peerId) {
  const res = await fetch(`/api/connect/remote/${encodeURIComponent(peerId)}/state`);
  if (!res.ok) throw new Error(`Remote state failed (${res.status})`);
  return res.json();
}

export async function sendRemoteCommand(peerId, command) {
  const res = await fetch(`/api/connect/remote/${encodeURIComponent(peerId)}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`Remote command failed (${res.status})`);
  return res.json();
}

export async function transferPlaybackTo(targetPeerId) {
  const res = await fetch("/api/connect/transfer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetPeerId }),
  });
  if (!res.ok) {
    let msg = `Transfer failed (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export function subscribeConnectEvents({ onCommand } = {}) {
  if (typeof EventSource === "undefined") return () => {};
  let es = null;
  let closed = false;
  let retryTimer = null;

  const open = () => {
    if (closed) return;
    try {
      es = new EventSource("/api/connect/events");
      es.addEventListener("command", (ev) => {
        try {
          const cmd = JSON.parse(ev.data);
          onCommand?.(cmd);
        } catch {
          // Ignore malformed event
        }
      });
      es.onerror = () => {
        if (es) {
          es.close();
          es = null;
        }
        if (!closed) {
          clearTimeout(retryTimer);
          retryTimer = setTimeout(open, 2500);
        }
      };
    } catch {
      if (!closed) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(open, 3000);
      }
    }
  };

  open();
  return () => {
    closed = true;
    clearTimeout(retryTimer);
    if (es) es.close();
  };
}
