const AUTH_STORAGE_KEY = "glass_spotify_auth_v1";
const PKCE_STATE_KEY = "glass_spotify_pkce_state_v2";
const PKCE_TTL_MS = 10 * 60 * 1000;
const SCOPES = [
  "user-read-private",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-top-read",
  "user-library-read",
].join(" ");

function getRedirectUri() {
  return `${window.location.origin}/`;
}

export function isLocalhostHostname() {
  return window.location.hostname === "localhost";
}

function loadAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveAuth(data) {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore
  }
}

function savePkceState(payload) {
  try {
    localStorage.setItem(PKCE_STATE_KEY, JSON.stringify(payload));
  } catch {
    // Fallback to sessionStorage if localStorage quota fails
    try {
      sessionStorage.setItem(PKCE_STATE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore
    }
  }
}

function loadAndClearPkceState() {
  let raw = null;
  try {
    raw = localStorage.getItem(PKCE_STATE_KEY);
    localStorage.removeItem(PKCE_STATE_KEY);
  } catch {
    // Ignore
  }
  if (!raw) {
    try {
      raw = sessionStorage.getItem(PKCE_STATE_KEY);
      sessionStorage.removeItem(PKCE_STATE_KEY);
    } catch {
      // Ignore
    }
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.ts && Date.now() - parsed.ts > PKCE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function cleanOauthParamsFromUrl(url) {
  url.searchParams.delete("code");
  url.searchParams.delete("state");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  const qs = url.searchParams.toString();
  window.history.replaceState({}, "", `${url.pathname}${qs ? `?${qs}` : ""}${url.hash || ""}`);
}

function randomString(len = 64) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function sha256Base64Url(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function getSavedClientId() {
  return loadAuth().clientId || "";
}

export function getSpotifyRedirectUri() {
  return getRedirectUri();
}

export async function startSpotifyLogin(clientId) {
  const cleanId = (clientId || "").trim();
  if (!cleanId) throw new Error("Please enter your Spotify Client ID.");
  if (!/^[a-fA-F0-9]{20,40}$/.test(cleanId)) {
    throw new Error("Invalid Spotify Client ID (expected the 32-character hex ID from your app dashboard).");
  }
  if (isLocalhostHostname()) {
    throw new Error("Spotify blocks 'localhost'. Open Glass Flow on http://127.0.0.1:" + (window.location.port || "17420") + "/ instead.");
  }
  if (window.location.port && window.location.port !== "17420") {
    throw new Error(`Expected port 17420 (currently ${window.location.port}). Quit other Glass Flow instances so Spotify Redirect URI matches http://127.0.0.1:17420/.`);
  }

  const verifier = randomString(64);
  const state = randomString(24);
  const challenge = await sha256Base64Url(verifier);
  const redirectUri = getRedirectUri();

  // Persist PKCE verifier & state in localStorage so WKWebView/WebView2 redirects never lose them
  savePkceState({
    verifier,
    state,
    clientId: cleanId,
    redirectUri,
    ts: Date.now(),
  });

  const auth = loadAuth();
  saveAuth({ ...auth, clientId: cleanId });

  const params = new URLSearchParams({
    client_id: cleanId,
    response_type: "code",
    redirect_uri: redirectUri,
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    scope: SCOPES,
  });

  window.location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export async function handleSpotifyCallback() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDesc = url.searchParams.get("error_description");

  if (error) {
    loadAndClearPkceState();
    cleanOauthParamsFromUrl(url);
    return { ok: false, error: errorDesc ? `${error}: ${errorDesc}` : error };
  }

  if (!code) return { ok: false, handled: false };

  const pkce = loadAndClearPkceState();
  const auth = loadAuth();
  const clientId = pkce?.clientId || auth.clientId;
  const verifier = pkce?.verifier || "";
  const redirectUri = pkce?.redirectUri || getRedirectUri();

  // Preserve non-OAuth query params (e.g., ?desktop=macos / ?desktop=windows)
  cleanOauthParamsFromUrl(url);

  if (!verifier || !clientId) {
    return { ok: false, error: "Login session expired — please click Authorize again." };
  }
  if (pkce?.state && returnedState && pkce.state !== returnedState) {
    return { ok: false, error: "OAuth state mismatch — please try connecting again." };
  }

  try {
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    const resp = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const tokenData = await resp.json().catch(() => ({}));
    if (!resp.ok || !tokenData.access_token) {
      const detail = tokenData.error_description || tokenData.error || `HTTP ${resp.status}`;
      return { ok: false, error: `Token exchange failed (${detail})` };
    }
    saveAuth({
      clientId,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || auth.refreshToken || "",
      expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000 - 60_000,
    });
    return { ok: true, handled: true };
  } catch (err) {
    return { ok: false, error: err?.message || "Network error exchanging Spotify token" };
  }
}

export async function getValidSpotifyToken() {
  const auth = loadAuth();
  if (!auth.accessToken) return null;

  if (auth.expiresAt && Date.now() < auth.expiresAt) {
    return auth.accessToken;
  }

  if (!auth.refreshToken || !auth.clientId) {
    return null;
  }

  try {
    const body = new URLSearchParams({
      client_id: auth.clientId,
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
    });
    const resp = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!resp.ok) return null;
    const tokenData = await resp.json();
    if (!tokenData.access_token) return null;
    saveAuth({
      ...auth,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || auth.refreshToken,
      expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000 - 60_000,
    });
    return tokenData.access_token;
  } catch {
    return null;
  }
}

export function disconnectSpotify() {
  const auth = loadAuth();
  saveAuth({ clientId: auth.clientId || "" });
}
