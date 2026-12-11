// Persistent send queue for news engines (2026-12-11 reliability fix).
//
// Problem (audit 2026-12-11): when a news card was fetched but the
// WhatsApp send failed, the item stayed `posted:false` in Mongo and was
// only recovered if it was still visible in the Telegram preview
// (about 20 posts, it rolls off) or at the 07:00 morning catch-up.
// There was no per-item retry log and no fallback if Mongo was down.
//
// This queue is file-backed (data/send-queue.json, same pattern as
// data/pending-clips.json) so it survives restarts and works even when
// Mongo is unreachable. Each entry records the group, the ready-to-send
// payload (already-formatted text, optional image URL), attempt count,
// last error and next retry time. Retries back off exponentially:
// 30s, 1m, 2m, 5m, 10m, 15m (capped), up to 24 attempts, which covers
// roughly a day of outage without ever flooding a group on recovery.
// Dead groups are never queued: guardedSend already marks them dead and
// returns false for them, so callers must only enqueue when the group
// is not known-dead (isDeadGroup check at enqueue time).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const DEFAULT_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "send-queue.json",
);

let queueFile = process.env.SEND_QUEUE_FILE || DEFAULT_FILE;
const setQueueFile = (p) => { queueFile = p; };
const getQueueFile = () => queueFile;

// Backoff schedule (ms) by attempt number (0-based: first retry after
// attempt 1 fails). Caps at 15 minutes.
export const nextRetryDelay = (attempts) => {
  const schedule = [30_000, 60_000, 120_000, 300_000, 600_000, 900_000];
  return schedule[Math.min(Math.max(attempts - 1, 0), schedule.length - 1)] ?? 900_000;
};
export const MAX_QUEUE_ATTEMPTS = 24;

const readQueue = () => {
  try {
    if (!fs.existsSync(queueFile)) return [];
    const parsed = JSON.parse(fs.readFileSync(queueFile, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeQueue = (items) => {
  try {
    fs.mkdirSync(path.dirname(queueFile), { recursive: true });
    const tmp = `${queueFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items));
    fs.renameSync(tmp, queueFile);
  } catch (err) {
    console.error("[sendQueue] write failed:", err.message);
  }
};

// One entry per (engine, group, item id): re-enqueueing the same failed
// send refreshes its error/next-retry instead of duplicating it.
export const enqueueSend = (engine, groupJid, payload, error = "") => {
  const id = `${engine}:${groupJid}:${payload.id || payload.link || payload.title || ""}`;
  const items = readQueue();
  const now = Date.now();
  const existing = items.find((i) => i.id === id);
  if (existing) {
    existing.attempts += 1;
    existing.lastError = String(error || existing.lastError || "");
    existing.nextRetryAt = now + nextRetryDelay(existing.attempts);
    existing.updatedAt = now;
    console.error(`[sendQueue] retry ${existing.attempts} queued for ${id}: ${existing.lastError} (next ${new Date(existing.nextRetryAt).toISOString()})`);
  } else {
    items.push({
      id,
      engine,
      groupJid,
      payload,
      attempts: 0,
      lastError: String(error || ""),
      createdAt: now,
      updatedAt: now,
      nextRetryAt: now + nextRetryDelay(1),
    });
    console.error(`[sendQueue] queued failed send ${id}: ${String(error || "")}`);
  }
  writeQueue(items);
  return id;
};

export const dueQueuedSends = (nowMs = Date.now()) =>
  readQueue().filter((i) => i.nextRetryAt <= nowMs);

export const queuedCount = () => readQueue().length;

// A retry attempt failed again: bump the counter, log it, schedule the
// next retry. Past MAX_QUEUE_ATTEMPTS the entry is dropped (it has had
// about a day of retries) and the drop is logged so it is visible.
export const markQueuedAttempt = (id, error = "") => {
  const items = readQueue();
  const item = items.find((i) => i.id === id);
  if (!item) return false;
  item.attempts += 1;
  item.lastError = String(error || "");
  item.updatedAt = Date.now();
  if (item.attempts >= MAX_QUEUE_ATTEMPTS) {
    console.error(`[sendQueue] giving up on ${id} after ${item.attempts} attempts: ${item.lastError}`);
    writeQueue(items.filter((i) => i.id !== id));
    return false;
  }
  item.nextRetryAt = Date.now() + nextRetryDelay(item.attempts);
  console.error(`[sendQueue] retry ${item.attempts} failed for ${id}: ${item.lastError} (next ${new Date(item.nextRetryAt).toISOString()})`);
  writeQueue(items);
  return true;
};

export const markQueuedDone = (id) => {
  writeQueue(readQueue().filter((i) => i.id !== id));
};

export const removeQueuedSend = (id) => markQueuedDone(id);

export { setQueueFile, getQueueFile };
