const AUTH_STORAGE_KEY = "glass_spotify_auth_v1";
const VERIFIER_KEY = "glass_spotify_pkce_verifier";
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

  const verifier = randomString(64);
  const challenge = await sha256Base64Url(verifier);
  sessionStorage.setItem(VERIFIER_KEY, verifier);

  const auth = loadAuth();
  saveAuth({ ...auth, clientId: cleanId });

  const params = new URLSearchParams({
    client_id: cleanId,
    response_type: "code",
    redirect_uri: getRedirectUri(),
    code_challenge_method: "S256",
    code_challenge: challenge,
    scope: SCOPES,
  });

  window.location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export async function handleSpotifyCallback() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");

  if (error) {
    url.searchParams.delete("error");
    window.history.replaceState({}, "", url.pathname);
    return { ok: false, error };
  }

  if (!code) return { ok: false, handled: false };

  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  const auth = loadAuth();
  const clientId = auth.clientId;

  url.searchParams.delete("code");
  url.searchParams.delete("state");
  window.history.replaceState({}, "", url.pathname);

  if (!verifier || !clientId) {
    return { ok: false, error: "Missing PKCE verifier" };
  }

  try {
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: getRedirectUri(),
      code_verifier: verifier,
    });
    const resp = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!resp.ok) {
      return { ok: false, error: "Spotify token exchange failed" };
    }
    const tokenData = await resp.json();
    sessionStorage.removeItem(VERIFIER_KEY);
    saveAuth({
      clientId,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || auth.refreshToken || "",
      expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000 - 60_000,
    });
    return { ok: true, handled: true };
  } catch {
    return { ok: false, error: "Network error exchanging Spotify token" };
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
