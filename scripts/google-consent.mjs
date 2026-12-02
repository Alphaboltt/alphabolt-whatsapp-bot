/**
 * One-time Google consent for the auto contact saver.
 *
 * Prints an auth URL. The owner opens it, signs in, approves. Google then
 * redirects to http://localhost:4200/api/google/callback with ?code=...
 * If that redirect reaches this machine, the listener below captures it.
 * If the owner consents on their phone, the redirect fails to load there;
 * they paste the address-bar URL back and the code is dropped into
 * scripts/.google-code, which this script also watches for.
 *
 * On success the refresh token is written to .env as GOOGLE_REFRESH_TOKEN
 * and the connected account email is printed. Run with: bun scripts/google-consent.mjs
 */
import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
dotenv.config({ path: path.join(root, ".env") });

const REDIRECT_URI = "http://localhost:4200/api/google/callback";
const SCOPES = "openid email https://www.googleapis.com/auth/contacts";
const CODE_FILE = path.join(__dirname, ".google-code");
const ENV_FILE = path.join(root, ".env");

const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing in .env");
  process.exit(1);
}

const state = crypto.randomBytes(16).toString("hex");
const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();

console.log("AUTH_URL:", authUrl);
console.log("Waiting for the authorization code (listener on :4200, or drop it in scripts/.google-code)...");

function saveCode(code) {
  fs.writeFileSync(CODE_FILE, code.trim(), { mode: 0o600 });
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, "http://localhost:4200");
    if (url.pathname === "/api/google/callback") {
      const code = url.searchParams.get("code");
      const gotState = url.searchParams.get("state");
      if (code && gotState === state) {
        saveCode(code);
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<h2>Connected. You can close this tab.</h2>");
        return;
      }
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Missing code or state mismatch.");
      return;
    }
    res.writeHead(404).end();
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(4200, "127.0.0.1");

async function exchange(code) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
    }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token) {
    console.error("EXCHANGE_FAILED:", res.status, body.error || "no refresh token returned");
    process.exit(2);
  }
  let env = fs.readFileSync(ENV_FILE, "utf8");
  if (/^GOOGLE_REFRESH_TOKEN=/m.test(env)) {
    env = env.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, `GOOGLE_REFRESH_TOKEN=${body.refresh_token}`);
  } else {
    env += `\nGOOGLE_REFRESH_TOKEN=${body.refresh_token}\n`;
  }
  fs.writeFileSync(ENV_FILE, env, { mode: 0o600 });

  const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${body.access_token}` },
  }).then((r) => r.json()).catch(() => ({}));
  console.log("CONNECTED:", info.email || "(email unavailable)");
  try { fs.unlinkSync(CODE_FILE); } catch {}
  server.close();
  process.exit(0);
}

const started = Date.now();
const timer = setInterval(async () => {
  if (Date.now() - started > 30 * 60 * 1000) {
    console.error("TIMEOUT: no code received in 30 minutes.");
    clearInterval(timer);
    server.close();
    process.exit(3);
  }
  if (fs.existsSync(CODE_FILE)) {
    clearInterval(timer);
    const code = fs.readFileSync(CODE_FILE, "utf8").trim();
    if (code) await exchange(code);
  }
}, 1000);
