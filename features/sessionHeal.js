// Self-healing for corrupted Signal session keys.
//
// Failure mode (hit 2026-12-03): machine replacements restart the bot
// mid-write and scramble the session keys stored in MongoDB. The bot then
// looks connected but every incoming message fails decryption ("Bad MAC"),
// so no command ever runs. Clearing the session keys (creds kept, so no
// re-pairing) and restarting fixes it: fresh sessions are established
// automatically on the next messages.
//
// This watcher counts decryption failures. On a spike it clears the
// session + sender keys and exits; systemd (Restart=always) brings the
// bot back with clean sessions. A persistent cooldown stops heal loops
// when the problem is something else (e.g. bad creds).

import mdClient from "../db/client.js";

const WINDOW_MS = 120_000; // count failures inside this window
const THRESHOLD = 5; // failures inside the window that trigger a heal
const COOLDOWN_MS = 30 * 60_000; // minimum gap between heals
const STARTUP_GRACE_MS = 90_000; // ignore failures right after boot (queued-message noise)

const startedAt = Date.now();
let hits = [];
let healing = false;
let lastHealAt = null; // loaded lazily from Mongo

async function loadLastHealAt() {
  if (lastHealAt !== null) return lastHealAt;
  try {
    const doc = await mdClient
      .db("MyBotDataDB")
      .collection("BotSettings")
      .findOne({ _id: "sessionHeal" });
    lastHealAt = doc?.lastHealAt || 0;
  } catch {
    lastHealAt = 0;
  }
  return lastHealAt;
}

async function heal() {
  healing = true;
  try {
    const col = mdClient.db("MyBotDataDB").collection("AuthState");
    const del = await col.deleteMany({
      _id: { $regex: "^(session-|sender-key-)" },
    });
    await mdClient
      .db("MyBotDataDB")
      .collection("BotSettings")
      .updateOne(
        { _id: "sessionHeal" },
        { $set: { lastHealAt: Date.now() } },
        { upsert: true },
      );
    console.error(
      `[sessionHeal] Cleared ${del.deletedCount} corrupted session keys. Restarting for fresh sessions (no re-pairing needed).`,
    );
  } catch (err) {
    console.error("[sessionHeal] Heal failed:", err.message);
    healing = false;
    return;
  }
  // systemd Restart=always brings the bot back; fresh socket, clean key cache.
  setTimeout(() => process.exit(1), 1000);
}

export function noteDecryptFailure() {
  if (healing) return;
  if (Date.now() - startedAt < STARTUP_GRACE_MS) return;
  const now = Date.now();
  hits = hits.filter((t) => now - t < WINDOW_MS);
  hits.push(now);
  if (hits.length < THRESHOLD) return;
  hits = [];
  loadLastHealAt()
    .then((last) => {
      if (Date.now() - last < COOLDOWN_MS) {
        console.error(
          "[sessionHeal] Decryption failures spiking but heal is on cooldown; not restarting.",
        );
        return;
      }
      console.error(
        "[sessionHeal] Decryption failure spike detected (corrupted session keys). Healing...",
      );
      return heal();
    })
    .catch((err) => console.error("[sessionHeal] error:", err.message));
}
