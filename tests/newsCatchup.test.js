// Catch-up rules for goal videos and United news (2026-12-11).
// Same no-skip rule as football news: nothing fresh gets silently dropped.
// Pure/constants checks only: no DB, no live bot.
import { describe, test, expect } from "bun:test";
import { WINDOW_AFTER_MS, BASELINE_AGE_MS } from "../features/telegramGoals.js";
import { CLIP_MAX_TRIES, CLIP_HUNT_WINDOW_MS } from "../features/liveScores.js";
import { selectMorningCatchup, CATCHUP_MAX_AGE_MS } from "../features/footballNews.js";

describe("goal video hunt windows", () => {
  test("a goal video posted up to 2h after the goal still matches", () => {
    expect(WINDOW_AFTER_MS).toBe(120 * 60_000);
  });
  test("baseline keeps in step with the hunt window", () => {
    expect(BASELINE_AGE_MS).toBe(120 * 60_000);
  });
  test("hunt retries cover ~2h (60 tries x 2 min), not ~48 min", () => {
    expect(CLIP_MAX_TRIES).toBe(60);
    expect(CLIP_MAX_TRIES * 2 * 60_000).toBeGreaterThanOrEqual(110 * 60_000);
  });
  test("pending hunts survive restarts for 2h, not 70 min", () => {
    expect(CLIP_HUNT_WINDOW_MS).toBe(120 * 60_000);
  });
});

describe("united news catch-up", () => {
  test("shared catch-up window is 9h", () => {
    expect(CATCHUP_MAX_AGE_MS).toBe(9 * 60 * 60_000);
  });
  test("morning catch-up selection works for United DB docs too", () => {
    // 07:30 WAT Dec 11; an unposted United item from 02:00 UTC is picked.
    const now = Date.UTC(2026, 11, 11, 6, 30, 0);
    const docs = [
      { _id: "united:a", title: "United win", time: new Date("2026-12-11T02:00:00.000Z"), posted: false },
      { _id: "united:b", title: "United win again", time: new Date("2026-12-11T03:00:00.000Z"), posted: true },
    ];
    const picked = selectMorningCatchup(docs, now, 10);
    expect(picked.map((d) => d._id)).toEqual(["united:a"]);
  });
});
