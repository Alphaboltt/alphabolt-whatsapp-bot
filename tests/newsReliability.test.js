// Reliability fixes (2026-12-11): yellow cards removed, exact-only
// news dedupe, persistent send queue with per-item retries.
// Pure/offline checks only: no DB, no live bot, no network.
import { describe, test, expect, afterAll } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { parseIncidents, diffMatch } from "../features/liveScores.js";
import { storySimilarity } from "../features/footballNews.js";
import { headlineTokens } from "../features/newsClassify.js";
import {
  nextRetryDelay,
  MAX_QUEUE_ATTEMPTS,
  enqueueSend,
  dueQueuedSends,
  markQueuedAttempt,
  markQueuedDone,
  setQueueFile,
  getQueueFile,
} from "../features/sendQueue.js";

const tmpQueue = path.join(os.tmpdir(), `send-queue-test-${Date.now()}.json`);
const realQueueFile = getQueueFile();
setQueueFile(tmpQueue);
afterAll(() => {
  setQueueFile(realQueueFile);
  try { fs.unlinkSync(tmpQueue); } catch {}
});

describe("yellow cards removed (owner 2026-12-11: reds only)", () => {
  // Flashscore incident feed: IE 1 yellow, IE 2 red (second yellow),
  // IE 3 goal. Fields split by ¬, key÷value, records split by ~.
  const feed = [
    "IE÷1¬IF÷Smith J.¬IB÷23'¬IA÷1",
    "IE÷2¬IF÷Jones K.¬IB÷64'¬IA÷2",
    "IE÷3¬IF÷Salah¬IB÷17'¬IA÷1¬INX÷1¬IOX÷0",
  ].join("~");

  test("parseIncidents drops yellows entirely, keeps goal and red", () => {
    const r = parseIncidents(feed);
    expect(r).not.toHaveProperty("yellows");
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0].player).toBe("Salah");
    expect(r.reds).toHaveLength(1);
    expect(r.reds[0].player).toBe("Jones K.");
  });

  const base = {
    id: "fs:1",
    league: { flag: "🏴󠁧󠁢󠁥󠁮󠁧󠁿", name: "Premier League" },
    home: "Arsenal", away: "Chelsea",
    homeFull: "Arsenal", awayFull: "Chelsea",
    homeId: "home", awayId: "away",
    homeScore: 1, awayScore: 0,
    state: "in", detail: "", clock: "65'",
    goals: [{ teamId: "home", player: "Salah", minute: "17'" }],
    reds: [], missedPens: [],
  };

  test("diffMatch posts a red card (including a second yellow as red)", () => {
    const prev = { ...base, reds: [] };
    const cur = { ...base, reds: [{ teamId: "away", player: "Jones K.", minute: "64'" }] };
    const msgs = diffMatch(prev, cur);
    expect(msgs.some((m) => m.includes("Red card") && m.includes("Jones"))).toBe(true);
    expect(msgs.some((m) => m.includes("Yellow"))).toBe(false);
  });

  test("diffMatch never posts a yellow, even for a legacy match carrying yellows", () => {
    const prev = { ...base, reds: [] };
    const cur = {
      ...base,
      reds: [],
      yellows: [{ teamId: "home", player: "Smith J.", minute: "23'" }],
    };
    const msgs = diffMatch(prev, cur);
    expect(msgs.some((m) => m.includes("Yellow") || m.includes("🟨"))).toBe(false);
  });
});

describe("news dedupe is exact-only (2026-12-11)", () => {
  test("distinct posts that merely read alike are NOT duplicates", () => {
    const sim = storySimilarity(
      headlineTokens("Manchester United agree deal to sign Sesko"),
      headlineTokens("Manchester United agree deal to sign Mbeumo"),
    );
    expect(sim).toBeLessThan(0.98);
  });

  test("identical headlines still dedupe", () => {
    const sim = storySimilarity(
      headlineTokens("Bruno Fernandes scores late winner for Manchester United"),
      headlineTokens("Bruno Fernandes scores late winner for Manchester United"),
    );
    expect(sim).toBeGreaterThanOrEqual(0.98);
  });
});

describe("persistent send queue (2026-12-11)", () => {
  test("retry backoff grows then caps at 15 minutes", () => {
    expect(nextRetryDelay(1)).toBe(30_000);
    expect(nextRetryDelay(2)).toBe(60_000);
    expect(nextRetryDelay(3)).toBe(120_000);
    expect(nextRetryDelay(4)).toBe(300_000);
    expect(nextRetryDelay(5)).toBe(600_000);
    expect(nextRetryDelay(99)).toBe(900_000);
    expect(MAX_QUEUE_ATTEMPTS).toBe(24);
  });

  test("enqueue, due, retry, done roundtrip with per-item logging", () => {
    const payload = { id: "telegram:x/1", text: "test card", title: "Test", source: "@FabrizioRomanoTG", link: "https://t.me/x/1", time: Date.now() };
    const id = enqueueSend("footballNews", "123@g.us", payload, "send failed");
    expect(id).toContain("footballNews:123@g.us:telegram:x/1");
    // Not due yet (first retry is 30s out).
    expect(dueQueuedSends()).toHaveLength(0);
    // Re-enqueueing the same failed send refreshes it, never duplicates.
    enqueueSend("footballNews", "123@g.us", payload, "send failed again");
    expect(dueQueuedSends(Date.now() + 60_000)).toHaveLength(1);
    expect(dueQueuedSends(Date.now() + 60_000)[0].attempts).toBe(1);
    expect(dueQueuedSends(Date.now() + 60_000)[0].lastError).toBe("send failed again");
    // A failed retry bumps the counter and reschedules (next retry is
    // 60s out, so it is not due at +30s but is due at +10m).
    expect(markQueuedAttempt(id, "still failing")).toBe(true);
    expect(dueQueuedSends(Date.now() + 30_000)).toHaveLength(0);
    expect(dueQueuedSends(Date.now() + 10 * 60_000)).toHaveLength(1);
    // Success clears it so the drain never resends it.
    markQueuedDone(id);
    expect(dueQueuedSends(Date.now() + 24 * 60 * 60_000)).toHaveLength(0);
  });

  test("entries past max attempts are dropped, not retried forever", () => {
    const payload = { id: "telegram:x/2", text: "old card", title: "Old", source: "@David_Ornstein", link: "https://t.me/x/2", time: Date.now() };
    const id = enqueueSend("unitedNews", "456@g.us", payload, "boom");
    for (let i = 0; i < MAX_QUEUE_ATTEMPTS; i++) markQueuedAttempt(id, "boom");
    expect(dueQueuedSends(Date.now() + 24 * 60 * 60_000)).toHaveLength(0);
  });
});
