import mdClient from "../db/client.js";
import { isLID, getPNFromLID } from "../utils/lid.js";

/**
 * Auto contact saver (DMs only).
 *
 * When someone new sends this number a direct message, their name and
 * number are saved to the owner's Google Contacts as "Name (TAG)"
 * (default tag: SPM, same format as the SPM product). People already in
 * Google Contacts, or already handled by this feature, are skipped.
 *
 * Google access uses a refresh token obtained once via
 * scripts/google-consent.mjs. Token and client credentials live in .env.
 * Everything here is fire-and-forget: a failure must never break message
 * handling, so handleDM catches its own errors.
 */

const savedCol = mdClient.db("MyBotDataDB").collection("SavedContacts");
const settingsCol = mdClient.db("MyBotDataDB").collection("Settings");

const TAG = (process.env.CONTACT_TAG || "SPM").trim() || "SPM";
const FETCH_TIMEOUT_MS = 15_000;

let accessTokenCache = { token: null, expiresAt: 0 };
let tokenDead = false;
let tokenDeadLogged = false;
const inFlight = new Set();

/** Same phone key as SPM: digits only, drop leading 00, last 10 digits. */
function phoneKey(phone) {
  let digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function phoneKeysOf(person) {
  const phones = Array.isArray(person?.phoneNumbers) ? person.phoneNumbers : [];
  return phones
    .map((p) => phoneKey(p?.canonicalForm || p?.value || ""))
    .filter((k) => k.length > 0);
}

async function getAccessToken() {
  if (tokenDead) return null;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
  if (!refreshToken || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return null;
  }
  if (accessTokenCache.token && Date.now() < accessTokenCache.expiresAt - 60_000) {
    return accessTokenCache.token;
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      grant_type: "refresh_token",
    }).toString(),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    if (body?.error === "invalid_grant") {
      tokenDead = true;
      if (!tokenDeadLogged) {
        tokenDeadLogged = true;
        console.error(
          "[contactSaver] Google refresh token expired or revoked. Re-run scripts/google-consent.mjs to reconnect."
        );
      }
      return null;
    }
    throw new Error(`Google token refresh failed (status ${res.status})`);
  }
  accessTokenCache = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in || 3600) * 1000,
  };
  return accessTokenCache.token;
}

/** Fast duplicate check via search (eventually consistent, so pair with list scan). */
async function searchByPhone(accessToken, digits, key) {
  const qs = new URLSearchParams({ query: digits, readMask: "names,phoneNumbers", pageSize: "30" });
  const res = await fetch(`https://people.googleapis.com/v1/people:searchContacts?${qs}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`People search failed (status ${res.status})`);
  const body = await res.json().catch(() => ({}));
  const results = Array.isArray(body.results) ? body.results : [];
  return results.some((r) => phoneKeysOf(r?.person).includes(key));
}

/** Reliable duplicate check: scan the connections list (search misses fresh contacts). */
async function listScanByPhone(accessToken, key) {
  let pageToken;
  do {
    const qs = new URLSearchParams({ personFields: "phoneNumbers", pageSize: "1000" });
    if (pageToken) qs.set("pageToken", pageToken);
    const res = await fetch(`https://people.googleapis.com/v1/people/me/connections?${qs}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`People list failed (status ${res.status})`);
    const body = await res.json().catch(() => ({}));
    const connections = Array.isArray(body.connections) ? body.connections : [];
    if (connections.some((p) => phoneKeysOf(p).includes(key))) return true;
    pageToken = body.nextPageToken || undefined;
  } while (pageToken);
  return false;
}

async function createContact(accessToken, displayName, digits) {
  const res = await fetch("https://people.googleapis.com/v1/people:createContact", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    // Name must go in givenName; displayName is output-only in the People API.
    body: JSON.stringify({
      names: [{ givenName: displayName }],
      phoneNumbers: [{ value: `+${digits}` }],
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.resourceName) {
    throw new Error(`People create failed (status ${res.status})`);
  }
  return body.resourceName;
}

export async function isContactSaverEnabled() {
  if ((process.env.CONTACT_SAVER_ENABLED || "true").toLowerCase() === "false") return false;
  try {
    const doc = await settingsCol.findOne({ _id: "contactSaver" });
    return doc ? doc.enabled !== false : true;
  } catch {
    return true;
  }
}

export async function setContactSaverEnabled(enabled) {
  await settingsCol.updateOne(
    { _id: "contactSaver" },
    { $set: { enabled: !!enabled, updatedAt: new Date() } },
    { upsert: true }
  );
}

export async function contactSaverStatus() {
  const [saved, existing, recent] = await Promise.all([
    savedCol.countDocuments({ status: "saved" }).catch(() => 0),
    savedCol.countDocuments({ status: "existing" }).catch(() => 0),
    savedCol
      .find({ status: "saved" })
      .sort({ at: -1 })
      .limit(5)
      .toArray()
      .catch(() => []),
  ]);
  return {
    enabled: await isContactSaverEnabled(),
    googleConfigured: !!process.env.GOOGLE_REFRESH_TOKEN,
    tokenDead,
    saved,
    existing,
    recent: recent.map((r) => ({ name: r.name, digits: r.digits })),
  };
}

/** Resolve the sender's real phone digits from a DM message key. */
async function resolveDigits(sock, msg) {
  const jid = msg.key?.remoteJid || "";
  if (jid.endsWith("@s.whatsapp.net")) return jid.split("@")[0].split(":")[0];
  const alt = msg.key?.remoteJidAlt || "";
  if (alt.endsWith("@s.whatsapp.net")) return alt.split("@")[0].split(":")[0];
  if (isLID(jid)) {
    try {
      const pn = await getPNFromLID(sock, jid);
      if (pn && pn.endsWith("@s.whatsapp.net")) return pn.split("@")[0].split(":")[0];
    } catch {
      /* fall through */
    }
  }
  return null;
}

/**
 * Entry point, called for every incoming message. Only acts on DMs from
 * other people. Never throws.
 */
export async function handleContactSaverDM(sock, msg) {
  try {
    const jid = msg?.key?.remoteJid || "";
    if (!jid || msg.key.fromMe) return;
    if (jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return;
    if (jid === "status@broadcast") return;

    const digits = await resolveDigits(sock, msg);
    if (!digits) return;
    const own = (process.env.BOT_NUMBER || "").replace(/\D/g, "");
    if (own && phoneKey(digits) === phoneKey(own)) return;

    const key = phoneKey(digits);
    if (!key || inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const seen = await savedCol.findOne({ _id: key });
      if (seen) return;
      if (!(await isContactSaverEnabled())) return;

      const accessToken = await getAccessToken();
      if (!accessToken) return; // not connected yet, or token dead (already logged)

      const name = (msg.pushName || "").trim() || digits;

      const alreadyThere =
        (await searchByPhone(accessToken, digits, key)) ||
        (await listScanByPhone(accessToken, key));
      if (alreadyThere) {
        await savedCol.updateOne(
          { _id: key },
          { $set: { digits, name, status: "existing", at: new Date() } },
          { upsert: true }
        );
        return;
      }

      const displayName = `${name} (${TAG})`;
      const resourceName = await createContact(accessToken, displayName, digits);
      await savedCol.updateOne(
        { _id: key },
        { $set: { digits, name: displayName, status: "saved", resourceName, at: new Date() } },
        { upsert: true }
      );
      console.log(`[contactSaver] saved +${digits} as "${displayName}"`);
    } finally {
      inFlight.delete(key);
    }
  } catch (err) {
    console.error("[contactSaver]", err.message);
  }
}
