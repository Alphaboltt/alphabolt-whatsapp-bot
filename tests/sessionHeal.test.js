// Session auto-heal trigger logic (retuned 2026-12-09). Pure decision
// function only: no database, no live bot session.
import { describe, test, expect } from "bun:test";
import { evaluateHeal, ownerAlertJid, HEAL_TUNING } from "../features/sessionHeal.js";

const BOOT = 1_000_000;
const base = {
  startedAt: BOOT,
  failureTimes: [],
  totalFailures: 0,
  lastSuccessAt: null,
  lastHealAt: 0,
  healHistory: [],
};
const burst = (n, at) => Array.from({ length: n }, () => at);

describe("evaluateHeal triggers", () => {
  test("window trigger: 8 failures in 120s heals", () => {
    const now = BOOT + 60_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(8, now - 1000), totalFailures: 8, lastSuccessAt: now });
    expect(d.action).toBe("heal");
  });

  test("window trigger: 7 failures with recent success does not heal", () => {
    const now = BOOT + 60_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(7, now - 1000), totalFailures: 7, lastSuccessAt: now });
    expect(d.action).toBe("none");
  });

  test("old failures outside the window do not count", () => {
    const now = BOOT + 600_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(10, now - 200_000), totalFailures: 10, lastSuccessAt: now });
    expect(d.action).toBe("none");
  });

  test("total trigger: 25 failures since boot heals even spread out", () => {
    const now = BOOT + 3_600_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(2, now - 1000), totalFailures: 25, lastSuccessAt: now });
    expect(d.action).toBe("heal");
    expect(d.reason).toContain("since boot");
  });

  test("no-success trigger: 5 failures and no inbound success in 3 minutes", () => {
    const now = BOOT + 600_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(5, now - 1000), totalFailures: 5, lastSuccessAt: now - 200_000 });
    expect(d.action).toBe("heal");
  });

  test("no-success trigger does not fire while inbound works", () => {
    const now = BOOT + 600_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(5, now - 1000), totalFailures: 5, lastSuccessAt: now - 10_000 });
    expect(d.action).toBe("none");
  });
});

describe("evaluateHeal grace, cooldown, cap", () => {
  test("boot burst during grace counts but waits, then heals after grace", () => {
    // 2026-12-09 regression: 80 failures in the first seconds.
    const failures = burst(80, BOOT + 2_000);
    const during = evaluateHeal({ ...base, now: BOOT + 5_000, failureTimes: failures, totalFailures: 80 });
    expect(during.action).toBe("wait-grace");
    const after = evaluateHeal({ ...base, now: BOOT + HEAL_TUNING.startupGraceMs + 1, failureTimes: failures, totalFailures: 80 });
    expect(after.action).toBe("heal");
  });

  test("cooldown blocks heal for 5 minutes after the last one", () => {
    const now = BOOT + 600_000;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(10, now - 1000), totalFailures: 10, lastHealAt: now - 60_000, healHistory: [now - 60_000] });
    expect(d.action).toBe("cooldown");
  });

  test("heal allowed again once cooldown passes", () => {
    const now = BOOT + 600_000;
    const last = now - HEAL_TUNING.cooldownMs - 1;
    const d = evaluateHeal({ ...base, now, failureTimes: burst(10, now - 1000), totalFailures: 10, lastHealAt: last, healHistory: [last] });
    expect(d.action).toBe("heal");
  });

  test("hourly cap blocks the fifth heal in an hour", () => {
    const now = BOOT + 7_200_000;
    const history = [now - 3_500_000, now - 2_500_000, now - 1_500_000, now - 400_000];
    const d = evaluateHeal({ ...base, now, failureTimes: burst(10, now - 1000), totalFailures: 10, lastHealAt: now - 400_000, healHistory: history });
    expect(d.action).toBe("cap");
  });

  test("heals older than an hour do not count toward the cap", () => {
    const now = BOOT + 7_200_000;
    const history = [now - 7_000_000, now - 6_000_000, now - 5_000_000, now - 4_000_000];
    const d = evaluateHeal({ ...base, now, failureTimes: burst(10, now - 1000), totalFailures: 10, lastHealAt: now - 4_000_000, healHistory: history });
    expect(d.action).toBe("heal");
  });
});

describe("ownerAlertJid", () => {
  test("prefers the second MY_NUMBER entry", () => {
    expect(ownerAlertJid("15519003377,2347065552478")).toBe("2347065552478@s.whatsapp.net");
  });
  test("falls back to the first, strips formatting, null when empty", () => {
    expect(ownerAlertJid("+1 551-900-3377")).toBe("15519003377@s.whatsapp.net");
    expect(ownerAlertJid("")).toBeNull();
  });
});
