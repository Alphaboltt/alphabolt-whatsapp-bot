// Self-healing for corrupted Signal session keys.
//
// Failure mode (hit 2026-12-03, again 2026-12-09): machine replacements
// restart the bot mid-write and scramble the session keys stored in
// MongoDB. The bot then looks connected but every incoming message fails
// decryption ("Bad MAC"), so no command ever runs. Clearing the session
// keys (creds kept, so no re-pairing) and restarting fixes it: fresh
// sessions are established automatically on the next messages.
//
// This watcher counts decryption failures. On a spike it clears the
// session + sender keys and exits; systemd (Restart=always) brings the
// bot back with clean sessions. A cooldown and an hourly cap stop heal
// loops when the problem is something else (e.g. bad creds).
//
// Retuned 2026-12-09 after a boot burst of 80 Bad MAC failures fell
// inside the old 90s startup grace, got discarded, and the heal never
// fired. Failures during grace now COUNT; grace only delays the heal
// action until 20s after boot, then re-evaluates.

import mdClient from "../db/client.js";

export const HEAL_TUNING = {
  windowMs: 120_000, // trigger (a): failures inside this window
  windowThreshold: 8,
  totalThreshold: 25, // trigger (b): failures since boot
  noSuccessThreshold: 5, // trigger (c): failures with no inbound success
  noSuccessMs: 180_000, // ...in this long
  cooldownMs: 5 * 60_000, // minimum gap between heals
  startupGraceMs: 20_000, // delay heal action until this long after boot
  maxHealsPerHour: 4,
  alertMaxAgeMs: 15 * 60_000, // pendingAlert older than this is dropped
};

// Pure decision logic, exported for tests. Returns
// { action: "heal" | "wait-grace" | "cooldown" | "cap" | "none", reason }.
export function evaluateHeal({
  now,
  startedAt,
  failureTimes = [],
  totalFailures = 0,
  lastSuccessAt = null,
  lastHealAt = 0,
  healHistory = [],
  tuning = HEAL_TUNING,
}) {
  const inWindow = failureTimes.filter((t) => now - t < tuning.windowMs).length;
  const recent = failureTimes.filter((t) => now - t < tuning.noSuccessMs).length;
  const noSuccess =
    lastSuccessAt == null || now - lastSuccessAt >= tuning.noSuccessMs;

  let reason = null;
  if (inWindow >= tuning.windowThreshold) {
    reason = `${inWindow} decrypt failures in ${tuning.windowMs / 1000}s`;
  } else if (totalFailures >= tuning.totalThreshold) {
    reason = `${totalFailures} decrypt failures since boot`;
  } else if (recent >= tuning.noSuccessThreshold && noSuccess) {
    reason = `${recent} decrypt failures with no successful inbound in ${tuning.noSuccessMs / 60_000} minutes`;
  }
  if (!reason) return { action: "none", reason: null };

  if (now - startedAt < tuning.startupGraceMs) {
    return { action: "wait-grace", reason };
  }
  if (lastHealAt && now - lastHealAt < tuning.cooldownMs) {
    return { action: "cooldown", reason };
  }
  const healsLastHour = healHistory.filter(
    (t) => now - t < 60 * 60_000,
  ).length;
  if (healsLastHour >= tuning.maxHealsPerHour) {
    return { action: "cap", reason };
  }
  return { action: "heal", reason };
}

// Owner alert target: second MY_NUMBER entry when present (the owner's
// other line, so the alert is not sent to the bot's own number), else
// the first. Returns a WhatsApp JID or null.
export function ownerAlertJid(myNumber = process.env.MY_NUMBER || "") {
  const numbers = String(myNumber)
    .split(",")
    .map((n) => n.replace(/\D/g, ""))
    .filter(Boolean);
  const target = numbers[1] || numbers[0];
  return target ? `${target}@s.whatsapp.net` : null;
}

const startedAt = Date.now();
let hits = [];
let totalFailures = 0;
let lastSuccessAt = null;
let healing = false;
let graceTimer = null;
let healState = null; // { lastHealAt, healHistory } loaded lazily from Mongo
let alertSentFor = null; // pendingAlert.at already alerted this process

async function loadHealState() {
  if (healState !== null) return healState;
  try {
    const doc = await mdClient
      .db("MyBotDataDB")
      .collection("BotSettings")
      .findOne({ _id: "sessionHeal" });
    healState = {
      lastHealAt: doc?.lastHealAt || 0,
      healHistory: Array.isArray(doc?.healHistory) ? doc.healHistory : [],
    };
  } catch {
    healState = { lastHealAt: 0, healHistory: [] };
  }
  return healState;
}

async function heal(reason) {
  healing = true;
  try {
    const now = Date.now();
    const col = mdClient.db("MyBotDataDB").collection("AuthState");
    const del = await col.deleteMany({
      _id: { $regex: "^(session-|sender-key-)" },
    });
    const state = await loadHealState();
    const healHistory = [...state.healHistory, now].filter(
      (t) => now - t < 24 * 60 * 60_000,
    );
    await mdClient
      .db("MyBotDataDB")
      .collection("BotSettings")
      .updateOne(
        { _id: "sessionHeal" },
        {
          $set: {
            lastHealAt: now,
            healHistory,
            pendingAlert: { at: now, deletedCount: del.deletedCount, reason },
          },
        },
        { upsert: true },
      );
    console.error(
      `[sessionHeal] Cleared ${del.deletedCount} corrupted session keys (${reason}). Restarting for fresh sessions (no re-pairing needed).`,
    );
  } catch (err) {
    console.error("[sessionHeal] Heal failed:", err.message);
    healing = false;
    return;
  }
  // systemd Restart=always brings the bot back; fresh socket, clean key cache.
  setTimeout(() => process.exit(1), 1000);
}

async function checkHeal() {
  if (healing) return;
  const now = Date.now();
  const state = await loadHealState();
  const decision = evaluateHeal({
    now,
    startedAt,
    failureTimes: hits,
    totalFailures,
    lastSuccessAt,
    lastHealAt: state.lastHealAt,
    healHistory: state.healHistory,
  });
  if (decision.action === "none") return;
  if (decision.action === "wait-grace") {
    // Failures already counted; re-evaluate once grace ends even if no
    // further failures arrive (the 2026-12-09 boot-burst case).
    if (!graceTimer) {
      const wait = Math.max(0, startedAt + HEAL_TUNING.startupGraceMs - now);
      graceTimer = setTimeout(() => {
        graceTimer = null;
        checkHeal().catch((err) =>
          console.error("[sessionHeal] error:", err.message),
        );
      }, wait);
    }
    return;
  }
  if (decision.action === "cooldown") {
    console.error(
      `[sessionHeal] Decryption failures spiking (${decision.reason}) but heal is on cooldown; not restarting.`,
    );
    return;
  }
  if (decision.action === "cap") {
    console.error(
      `[sessionHeal] Decryption failures spiking (${decision.reason}) but the cap of ${HEAL_TUNING.maxHealsPerHour} heals per hour is hit; not restarting. Manual check needed.`,
    );
    return;
  }
  console.error(
    `[sessionHeal] Corrupted session keys detected (${decision.reason}). Healing...`,
  );
  await heal(decision.reason);
}

export function noteDecryptFailure() {
  if (healing) return;
  const now = Date.now();
  totalFailures += 1;
  hits = hits.filter((t) => now - t < HEAL_TUNING.noSuccessMs);
  hits.push(now);
  checkHeal().catch((err) =>
    console.error("[sessionHeal] error:", err.message),
  );
}

// Called from core/events.js for every readable inbound message, so
// trigger (c) knows decryption is working. In-memory only, no DB writes.
export function noteMessageSuccess() {
  lastSuccessAt = Date.now();
}

// After a heal + restart, tell the owner on WhatsApp once. Fail-open:
// never throws into connection handling.
export async function maybeSendHealAlert(sock) {
  try {
    const settings = mdClient.db("MyBotDataDB").collection("BotSettings");
    const doc = await settings.findOne({ _id: "sessionHeal" });
    const alert = doc?.pendingAlert;
    if (!alert?.at || alertSentFor === alert.at) return false;
    const clear = () =>
      settings.updateOne(
        { _id: "sessionHeal" },
        { $unset: { pendingAlert: "" } },
      );
    if (Date.now() - alert.at > HEAL_TUNING.alertMaxAgeMs) {
      await clear();
      return false;
    }
    const jid = ownerAlertJid();
    if (!jid || !sock?.sendMessage) return false;
    alertSentFor = alert.at;
    await sock.sendMessage(jid, {
      text: `🩹 Bot auto-healed: cleared ${alert.deletedCount ?? 0} corrupted session keys and restarted. Inbound should work now.`,
    });
    await clear();
    return true;
  } catch (err) {
    console.error("[sessionHeal] owner alert failed:", err.message);
    return false;
  }
}
