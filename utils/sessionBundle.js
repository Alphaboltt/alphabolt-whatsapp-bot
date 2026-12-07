/**
 * Session bundle helpers, shared by the Alphabolt Pair backend and the bot.
 *
 * The pairing backend keeps a throwaway Baileys auth folder per pairing
 * attempt (the same files `useMultiFileAuthState` writes: creds.json plus
 * one file per signal key). Once WhatsApp confirms the link, this packs
 * that folder into one session string the visitor pastes into their own
 * bot deploy as SESSION_ID. The bot dashboard uses the same packer to
 * export its live session from MongoDB (buildSessionIdFromDocs).
 * Keep the copies in sync: pair-backend/lib/sessionBundle.js,
 * lyric-video-generator/pair-backend/lib/sessionBundle.js,
 * whatsapp-bot-multidevice/utils/sessionBundle.js.
 *
 * Format: `ALPHABOLT~<base64url of JSON { v: 1, creds, keys }>`
 *   - creds: the parsed contents of creds.json
 *   - keys:  { "<auth-state id>": <parsed file> } for every other .json
 *            file, e.g. "app-state-sync-key-abc123", "pre-key-1", ...
 *            (the ".json" suffix is stripped so the ids match the
 *            AuthState collection keys the bot already uses).
 *
 * Nothing here logs or keeps the bundle. Callers must delete the folder
 * right after building it.
 *
 * Validation (Stage 3): validateSessionBundle / isValidSessionIdString check
 * a decoded bundle before anything is written anywhere. The pair-backend
 * keeps a copy of the same two functions with the same names and
 * signatures (pair-backend/lib/sessionBundle.js); keep the checks simple
 * and deterministic so the copies can be unified later.
 */
import fs from "node:fs/promises";
import path from "node:path";

export async function buildSessionId(authDir) {
  const files = await fs.readdir(authDir);
  const bundle = { v: 1, creds: null, keys: {} };
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const raw = await fs.readFile(path.join(authDir, file), "utf8");
    const data = JSON.parse(raw);
    if (file === "creds.json") bundle.creds = data;
    else bundle.keys[file.replace(/\.json$/, "")] = data;
  }
  if (!bundle.creds) throw new Error("no creds file after linking");
  return encodeSessionBundle(bundle);
}

/** Encode an already-built bundle { v: 1, creds, keys } into an ALPHABOLT~ string. */
export function encodeSessionBundle(bundle) {
  if (bundle?.v !== 1 || typeof bundle.creds !== "object" || !bundle.creds) {
    throw new Error("bad session bundle");
  }
  const b64 = Buffer.from(JSON.stringify(bundle)).toString("base64url");
  return `ALPHABOLT~${b64}`;
}

/**
 * Build a session string from AuthState documents as stored in MongoDB:
 * docs are { _id, value } where value is the JSON string Baileys wrote.
 * The doc with _id "creds" becomes bundle.creds; every other doc becomes
 * bundle.keys[_id]. Same bundle shape as buildSessionId (folder version),
 * so a string built here imports exactly the same way.
 * Read-only: it never writes, never logs, and skips any record it cannot parse.
 */
export function buildSessionIdFromDocs(docs) {
  const bundle = { v: 1, creds: null, keys: {} };
  for (const doc of docs || []) {
    if (!doc || typeof doc._id !== "string" || typeof doc.value !== "string") continue;
    let data;
    try {
      data = JSON.parse(doc.value);
    } catch {
      continue;
    }
    if (doc._id === "creds") bundle.creds = data;
    else bundle.keys[doc._id] = data;
  }
  return encodeSessionBundle(bundle);
}

/** Decode a session string back into its bundle (used by tests). */
export function decodeSessionId(sessionId) {
  if (typeof sessionId !== "string" || !sessionId.startsWith("ALPHABOLT~")) {
    throw new Error("not an ALPHABOLT~ session id");
  }
  let bundle;
  try {
    bundle = JSON.parse(
      Buffer.from(sessionId.slice("ALPHABOLT~".length), "base64url").toString("utf8"),
    );
  } catch {
    throw new Error("session id is not valid base64 JSON");
  }
  return bundle;
}

const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Validate a decoded session bundle before it is written anywhere.
 * Never throws. Returns { ok: true } or { ok: false, error } with a
 * plain-English reason. Checks, in order:
 *   - bundle is a plain object with no unexpected top-level fields
 *   - v === 1
 *   - creds is an object for a registered Baileys session: registered is
 *     true, an account identity (me.id) is present and not empty, and the
 *     noise key and signed identity key are present
 *   - keys is an object (may be empty) with string keys and JSON-safe values
 * An unregistered bundle is refused: importing it would leave the bot still
 * needing a pairing, so the owner should pair normally instead.
 */
export function validateSessionBundle(bundle) {
  if (!isPlainObject(bundle)) {
    return { ok: false, error: "Session bundle is not an object." };
  }
  const allowed = new Set(["v", "creds", "keys"]);
  const unexpected = Object.keys(bundle).filter((k) => !allowed.has(k));
  if (unexpected.length > 0) {
    return { ok: false, error: `Session bundle has unexpected fields: ${unexpected.join(", ")}.` };
  }
  if (bundle.v !== 1) {
    return { ok: false, error: "Session bundle version is not 1." };
  }
  if (!isPlainObject(bundle.creds)) {
    return { ok: false, error: "Session bundle has no creds object." };
  }
  const creds = bundle.creds;
  if (creds.registered !== true) {
    return { ok: false, error: "Session creds are not registered. Pair the bot first." };
  }
  if (!isPlainObject(creds.me) || typeof creds.me.id !== "string" || !creds.me.id.trim()) {
    return { ok: false, error: "Session creds have no account identity." };
  }
  if (creds.noiseKey == null) {
    return { ok: false, error: "Session creds are missing the noise key." };
  }
  if (creds.signedIdentityKey == null) {
    return { ok: false, error: "Session creds are missing the signed identity key." };
  }
  if (!isPlainObject(bundle.keys)) {
    return { ok: false, error: "Session bundle has no keys object." };
  }
  for (const [key, value] of Object.entries(bundle.keys)) {
    if (!key) {
      return { ok: false, error: "Session bundle has an empty key name." };
    }
    if (value === undefined) {
      return { ok: false, error: `Session key ${key} has no value.` };
    }
    try {
      JSON.stringify(value);
    } catch {
      return { ok: false, error: `Session key ${key} cannot be stored.` };
    }
  }
  return { ok: true };
}

/**
 * True only when str is an ALPHABOLT~ string that decodes to a valid
 * session bundle. Never throws, so it is safe for input checks.
 */
export function isValidSessionIdString(str) {
  if (typeof str !== "string" || !str.startsWith("ALPHABOLT~")) return false;
  try {
    return validateSessionBundle(decodeSessionId(str)).ok;
  } catch {
    return false;
  }
}
