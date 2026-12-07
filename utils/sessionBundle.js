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
  const bundle = JSON.parse(
    Buffer.from(sessionId.slice("ALPHABOLT~".length), "base64url").toString("utf8"),
  );
  if (bundle?.v !== 1 || typeof bundle.creds !== "object" || !bundle.creds) {
    throw new Error("bad session bundle");
  }
  return bundle;
}
