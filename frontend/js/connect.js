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

export async function addManualPeer(host, port = 17420, pin = "") {
  const body = { host, port };
  if (pin && String(pin).trim()) body.pin = String(pin).trim();
  const res = await fetch("/api/connect/peers/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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

export async function fetchPairingStatus() {
  const res = await fetch("/api/connect/pairing", { cache: "no-store" });
  if (!res.ok) throw new Error(`Pairing fetch failed (${res.status})`);
  return res.json();
}

export async function updatePairingConfig({ enabled = undefined, regenerate = false, allowLanGuests = undefined } = {}) {
  const body = {};
  if (enabled !== undefined) body.enabled = Boolean(enabled);
  if (regenerate) body.regenerate = true;
  if (allowLanGuests !== undefined) body.allowLanGuests = Boolean(allowLanGuests);
  const res = await fetch("/api/connect/pairing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Pairing update failed (${res.status})`);
  return res.json();
}

export async function savePeerPin(peerId, pin) {
  const res = await fetch("/api/connect/peers/pin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ peerId, pin: String(pin || "").trim() }),
  });
  if (!res.ok) {
    let msg = `Could not save PIN (${res.status})`;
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
  if (!res.ok) {
    let msg = `Remote state failed (${res.status})`;
    let pairingRequired = res.status === 401;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
      if (err.pairingRequired) pairingRequired = true;
    } catch {
      // Ignore
    }
    const e = new Error(msg);
    e.pairingRequired = pairingRequired;
    throw e;
  }
  return res.json();
}

export async function sendRemoteCommand(peerId, command) {
  const res = await fetch(`/api/connect/remote/${encodeURIComponent(peerId)}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!res.ok) {
    let msg = `Remote command failed (${res.status})`;
    let pairingRequired = res.status === 401;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
      if (err.pairingRequired) pairingRequired = true;
    } catch {
      // Ignore
    }
    const e = new Error(msg);
    e.pairingRequired = pairingRequired;
    throw e;
  }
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
    let pairingRequired = res.status === 401;
    try {
      const err = await res.json();
      if (err.detail) msg = err.detail;
      if (err.pairingRequired) pairingRequired = true;
    } catch {
      // Ignore
    }
    const e = new Error(msg);
    e.pairingRequired = pairingRequired;
    throw e;
  }
  return res.json();
}

export function subscribeConnectEvents({ onCommand } = {}) {
  let es = null;
  let closed = false;
  let sseOpen = false;
  let retryTimer = null;
  let pollTimer = null;
  let pollInFlight = false;
  let initialized = false;
  let lastProcessedSeq = 0;

  const schedulePoll = () => {
    if (closed) return;
    clearTimeout(pollTimer);
    const hidden = document.visibilityState === "hidden";
    const delay = hidden ? 8000 : sseOpen ? 5000 : 450;
    pollTimer = setTimeout(async () => {
      if (closed) return;
      if (!hidden) await pollCommands(false);
      schedulePoll();
    }, delay);
  };

  const dispatchSequenced = (seq, cmd) => {
    if (!cmd || !cmd.action) return;
    if (typeof seq === "number" && seq > 0) {
      if (seq <= lastProcessedSeq) return;
      lastProcessedSeq = seq;
    }
    onCommand?.(cmd);
  };

  const pollCommands = async (initOnly = false) => {
    if (closed || pollInFlight) return;
    pollInFlight = true;
    try {
      const since = initOnly ? 0 : lastProcessedSeq;
      const res = await fetch(`/api/connect/commands?since=${since}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const latest = Number(data?.latestSeq) || 0;
      if (initOnly && !initialized) {
        lastProcessedSeq = Math.max(lastProcessedSeq, latest);
        initialized = true;
        return;
      }
      initialized = true;
      const list = Array.isArray(data?.commands) ? data.commands : [];
      for (const item of list) {
        if (item && typeof item.seq === "number" && item.command) {
          dispatchSequenced(item.seq, item.command);
        }
      }
      if (latest > lastProcessedSeq && !list.length) {
        lastProcessedSeq = latest;
      }
    } catch {
      // Transient local fetch error; next tick retries
    } finally {
      pollInFlight = false;
    }
  };

  const openSse = () => {
    if (closed || typeof EventSource === "undefined") return;
    try {
      es = new EventSource("/api/connect/events");
      es.onopen = () => {
        sseOpen = true;
        schedulePoll();
      };
      es.addEventListener("ready", (ev) => {
        sseOpen = true;
        try {
          const payload = JSON.parse(ev.data);
          if (!initialized && typeof payload?.latestSeq === "number") {
            lastProcessedSeq = Math.max(lastProcessedSeq, payload.latestSeq);
            initialized = true;
          }
        } catch {
          // Ignore
        }
      });
      es.addEventListener("command", (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          if (payload && typeof payload.seq === "number" && payload.command) {
            initialized = true;
            dispatchSequenced(payload.seq, payload.command);
          } else if (payload && payload.action) {
            onCommand?.(payload);
          }
        } catch {
          // Ignore malformed event
        }
      });
      es.onerror = () => {
        sseOpen = false;
        if (es) {
          es.close();
          es = null;
        }
        if (!closed) {
          schedulePoll();
          clearTimeout(retryTimer);
          retryTimer = setTimeout(openSse, 2500);
        }
      };
    } catch {
      sseOpen = false;
      if (!closed) {
        schedulePoll();
        clearTimeout(retryTimer);
        retryTimer = setTimeout(openSse, 3000);
      }
    }
  };

  const onWake = () => {
    if (!closed && document.visibilityState !== "hidden") {
      pollCommands(false);
      if (!es) openSse();
      schedulePoll();
    }
  };

  document.addEventListener("visibilitychange", onWake);
  window.addEventListener("focus", onWake);

  pollCommands(true).finally(() => {
    if (!closed) {
      openSse();
      schedulePoll();
    }
  });

  return () => {
    closed = true;
    clearTimeout(retryTimer);
    clearTimeout(pollTimer);
    document.removeEventListener("visibilitychange", onWake);
    window.removeEventListener("focus", onWake);
    if (es) es.close();
  };
}
