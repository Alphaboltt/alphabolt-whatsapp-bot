// Per-player quiz difficulty (Alphabolt, 2026-12-11).
// Regression: 2347058929158 was getting easy questions and the owner's
// second number (07065552478) was getting hard ones — backwards.
// Owners get easy, 7058929158 (and 7060454849) get hard, in every game
// that supports difficulty. Pure checks + a stubbed trivia fetch; no DB,
// no live bot.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  playerDifficulty,
  EASY_NUMBERS,
  HARD_NUMBERS,
} from "../utils/playerDifficulty.js";
import { queueTiers, buildQueues } from "../features/footballQuiz.js";
import { startTrivia } from "../features/triviaGame.js";

describe("playerDifficulty", () => {
  test("hard number matches with country code", () => {
    expect(playerDifficulty("2347058929158")).toBe("hard");
  });
  test("hard number matches with +234 prefix", () => {
    expect(playerDifficulty("+2347058929158")).toBe("hard");
  });
  test("hard number matches bare 10 digits", () => {
    expect(playerDifficulty("7058929158")).toBe("hard");
  });
  test("previously hard-listed number stays hard", () => {
    expect(playerDifficulty("2347060454849")).toBe("hard");
    expect(HARD_NUMBERS).toContain("7058929158");
    expect(HARD_NUMBERS).toContain("7060454849");
  });
  test("owner main number is easy", () => {
    expect(playerDifficulty("15519003377")).toBe("easy");
    expect(playerDifficulty("+15519003377")).toBe("easy");
    expect(playerDifficulty("5519003377")).toBe("easy");
  });
  test("owner second number is easy with 0, 234 and +234 forms", () => {
    expect(playerDifficulty("07065552478")).toBe("easy");
    expect(playerDifficulty("2347065552478")).toBe("easy");
    expect(playerDifficulty("+2347065552478")).toBe("easy");
  });
  test("unknown number is neutral", () => {
    expect(playerDifficulty("2348031234567")).toBe("any");
  });
  test("empty / missing number is neutral", () => {
    expect(playerDifficulty("")).toBe("any");
    expect(playerDifficulty(null)).toBe("any");
    expect(playerDifficulty(undefined)).toBe("any");
  });
  test("lists hold the right numbers", () => {
    expect(EASY_NUMBERS).toEqual(["5519003377", "7065552478"]);
  });
});

describe("footballQuiz tier order", () => {
  test("hard-listed player draws hard first even when group admin", () => {
    expect(queueTiers({ num: "2347058929158", isAdmin: true })).toEqual(["hard", "normal"]);
  });
  test("hard-listed player draws hard first as non-admin too", () => {
    expect(queueTiers({ num: "7058929158", isAdmin: false })).toEqual(["hard", "normal"]);
  });
  test("owner draws easy first even when not recognised as admin", () => {
    expect(queueTiers({ num: "07065552478", isAdmin: false })).toEqual(["easy", "normal"]);
    expect(queueTiers({ num: "15519003377", isAdmin: false })).toEqual(["easy", "normal"]);
  });
  test("unknown admin still draws easy first, unknown non-admin hard first", () => {
    expect(queueTiers({ num: "2348031234567", isAdmin: true })).toEqual(["easy", "normal", "hard"]);
    expect(queueTiers({ num: "2348031234567", isAdmin: false })).toEqual(["hard", "normal", "easy"]);
  });
  test("buildQueues deals a full queue per player with no repeats", () => {
    const players = [
      { jid: "2347058929158@s.whatsapp.net", num: "2347058929158", name: "Rival", isAdmin: true, club: null },
      { jid: "2347065552478@s.whatsapp.net", num: "2347065552478", name: "Owner", isAdmin: false, club: null },
    ];
    buildQueues(players, new Set());
    for (const p of players) {
      expect(p.queue.length).toBe(20);
      expect(new Set(p.queue.map((q) => q.q)).size).toBe(20);
    }
    // No question dealt to both players in the same game.
    const all = players.flatMap((p) => p.queue.map((q) => q.q));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("trivia difficulty follows the starter", () => {
  const realFetch = globalThis.fetch;
  let lastUrl = "";
  const fakeSock = { sendMessage: async () => {} };

  beforeEach(() => {
    lastUrl = "";
    globalThis.fetch = async (url) => {
      lastUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              question: "What is 2 + 2?",
              correct_answer: "4",
              incorrect_answers: ["3", "5", "6"],
              difficulty: "easy",
              category: "General Knowledge",
            },
          ],
        }),
      };
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("owner starter asks OpenTDB for an easy question", async () => {
    await startTrivia(fakeSock, "g-owner@g.us", "07065552478");
    expect(lastUrl).toContain("difficulty=easy");
  });
  test("hard-listed starter asks OpenTDB for a hard question", async () => {
    await startTrivia(fakeSock, "g-hard@g.us", "2347058929158");
    expect(lastUrl).toContain("difficulty=hard");
  });
  test("unknown starter gets a random difficulty (no param)", async () => {
    await startTrivia(fakeSock, "g-any@g.us", "2348031234567");
    expect(lastUrl).not.toContain("difficulty=");
  });
});
