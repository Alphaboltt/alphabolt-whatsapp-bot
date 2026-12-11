// Morning catch-up for overnight football news (2026-12-11).
// Regression: quiet hours 23:00-07:00 WAT silently dropped overnight
// posts - recorded posted:false, then never re-seen (3h catch-up cap,
// 20-post feed roll-off). Pure helpers only: no DB, no live bot.
import { describe, test, expect } from "bun:test";
import {
  quietWindowFor,
  watDateString,
  selectMorningCatchup,
  CATCHUP_MAX_AGE_MS,
  CATCHUP_MAX_PER_RUN,
  MORNING_CATCHUP_CAP,
} from "../features/footballNews.js";

// 2026-12-11 07:30 WAT = 06:30 UTC
const MORNING = Date.UTC(2026, 11, 11, 6, 30, 0);
const doc = (iso, extra = {}) => ({
  _id: `telegram:x/${iso}`,
  title: `Story ${iso}`,
  titleKey: `story-${iso}`,
  clusterId: `c-${iso}`,
  time: new Date(iso),
  posted: false,
  ...extra,
});

describe("quietWindowFor", () => {
  test("07:30 WAT covers 23:00 previous day to 07:00 today", () => {
    const w = quietWindowFor(MORNING);
    expect(w.startMs).toBe(Date.UTC(2026, 11, 10, 22, 0, 0));
    expect(w.endMs).toBe(Date.UTC(2026, 11, 11, 6, 0, 0));
  });
  test("WAT date string is the Lagos calendar day", () => {
    expect(watDateString(MORNING)).toBe("2026-12-11");
    expect(watDateString(Date.UTC(2026, 11, 10, 23, 30, 0))).toBe("2026-12-11"); // 00:30 WAT
  });
});

describe("catch-up windows", () => {
  test("general catch-up window is 9h (was 3h)", () => {
    expect(CATCHUP_MAX_AGE_MS).toBe(9 * 60 * 60_000);
  });
  test("non-quiet per-run cap stays 5; morning cap is 10", () => {
    expect(CATCHUP_MAX_PER_RUN).toBe(5);
    expect(MORNING_CATCHUP_CAP).toBe(10);
  });
});

describe("selectMorningCatchup", () => {
  test("picks unposted quiet-hours items, newest first, capped at 10", () => {
    const docs = [];
    for (let i = 0; i < 12; i++) {
      docs.push(doc(`2026-12-11T0${i % 6}:0${i % 10}:00.000Z`));
    }
    const picked = selectMorningCatchup(docs, MORNING);
    expect(picked.length).toBe(10);
    const times = picked.map((d) => d.time.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  test("skips posted, baseline and legacy items", () => {
    const docs = [
      doc("2026-12-11T01:00:00.000Z"),
      doc("2026-12-11T02:00:00.000Z", { posted: true }),
      doc("2026-12-11T03:00:00.000Z", { baseline: true }),
      doc("2026-12-11T04:00:00.000Z", { legacy: true }),
    ];
    const picked = selectMorningCatchup(docs, MORNING);
    expect(picked.map((d) => d._id)).toEqual(["telegram:x/2026-12-11T01:00:00.000Z"]);
  });

  test("one item per story cluster (same story from two channels)", () => {
    const docs = [
      doc("2026-12-11T01:00:00.000Z", { clusterId: "same-story" }),
      doc("2026-12-11T01:05:00.000Z", { clusterId: "same-story" }),
      doc("2026-12-11T02:00:00.000Z", { clusterId: "other-story" }),
    ];
    const picked = selectMorningCatchup(docs, MORNING);
    expect(picked.length).toBe(2);
    expect(picked[0].time.getTime()).toBe(Date.parse("2026-12-11T02:00:00.000Z"));
  });

  test("items outside the quiet window are not morning catch-up", () => {
    const docs = [
      doc("2026-12-10T20:00:00.000Z"), // 21:00 WAT, before quiet hours
      doc("2026-12-11T01:00:00.000Z"), // inside
      doc("2026-12-11T08:00:00.000Z"), // after 07:00 WAT, daytime path
    ];
    const picked = selectMorningCatchup(docs, MORNING);
    expect(picked.map((d) => d._id)).toEqual(["telegram:x/2026-12-11T01:00:00.000Z"]);
  });

  test("the lost 23:39 and 01:03 posts are both recovered", () => {
    const docs = [
      doc("2026-12-10T23:39:17.000Z"),
      doc("2026-12-11T01:03:33.000Z"),
    ];
    const picked = selectMorningCatchup(docs, MORNING);
    expect(picked.length).toBe(2);
  });
});
