// Football quiz hard-mode fixes (Alphabolt, 2026-12-11).
// Regression: 07058929158 (2347058929158) kept getting EASY questions even
// after the per-player difficulty fix, because (a) his number arrived as a
// LID with no participantAlt, so playerDifficulty() saw LID digits and
// returned "any" and the admin tier gave him easy first, and (b) the hard
// supply was thin (22 hard in a 132-question mixed pool, true/false all
// "normal"), so hard players fell through to easy-feeling normal questions.
// Covers: hard draws from every queue, easy draws never hard, dynamic
// escalation when the hard player leads the owner, LID resolution, the
// 2026 knowledge updates, and no repeats until the bank is exhausted.
// Pure checks; no DB, no live bot.
import { describe, test, expect } from "bun:test";
import QUESTIONS from "../features/quizQuestions.js";
import CLUBS from "../features/clubQuestions.js";
import {
  buildQueues,
  difficultyOf,
  maybeEscalate,
  resolvePlayerNum,
  isHardListed,
  isOwnerPlayer,
} from "../features/footballQuiz.js";

const HARD_NUM = "2347058929158";
const OWNER_NUM = "2347065552478";
const OWNER_MAIN = "15519003377";

const hardPlayer = (club = null) => ({
  jid: `${HARD_NUM}@s.whatsapp.net`,
  num: HARD_NUM,
  name: "Rival",
  isAdmin: true,
  club,
  queue: [],
  qIndex: 0,
  points: 0,
  correct: 0,
});
const ownerPlayer = () => ({
  jid: `${OWNER_NUM}@s.whatsapp.net`,
  num: OWNER_NUM,
  name: "Owner",
  isAdmin: false,
  club: null,
  queue: [],
  qIndex: 0,
  points: 0,
  correct: 0,
});

describe("hard bank", () => {
  test("at least 40 hard-flagged questions, all with answers", () => {
    const hard = QUESTIONS.filter((q) => q.hard);
    expect(hard.length).toBeGreaterThanOrEqual(40);
    for (const q of hard) {
      expect(q.a.length).toBeGreaterThan(0);
      expect(q.q.length).toBeGreaterThan(10);
      expect(difficultyOf(q)).toBe("hard");
    }
  });
  test("bank grew by at least 60 questions", () => {
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(272);
  });
  test("owner's named questions exist with the right answers", () => {
    const find = (part) => QUESTIONS.find((q) => q.q.toLowerCase().includes(part));
    const ballon2 = find("second ballon d'or");
    expect(ballon2).toBeDefined();
    expect(ballon2.a).toContain("alfredo di stefano");
    const ref2008 = find("refereed the 2008 champions league final");
    expect(ref2008).toBeDefined();
    expect(ref2008.a).toContain("lubos michel");
    const lastYellow = find("last yellow card in manchester united vs ipswich");
    expect(lastYellow).toBeDefined();
    expect(lastYellow.a).toContain("ben johnson");
    // The "most profitable league" question as phrased has no single-year
    // answer (the Premier League leads on revenue most years and still
    // posted losses), so it is asked in its verifiable form instead.
    const revenue = find("most revenue in europe in the 2024-25 season");
    expect(revenue).toBeDefined();
    expect(revenue.a).toContain("premier league");
  });
  test("2026 knowledge: Mbappe is the World Cup top scorer again", () => {
    const boot2026 = QUESTIONS.find((q) => q.q.includes("Golden Boot at the 2026 World Cup"));
    expect(boot2026).toBeDefined();
    expect(boot2026.a).toContain("kylian mbappe");
    const allTime = QUESTIONS.find((q) => q.q.includes("all-time top scorer in World Cup history"));
    expect(allTime).toBeDefined();
    expect(allTime.a).toContain("kylian mbappe");
    expect(allTime.a).not.toContain("miroslav klose");
    const winner2026 = QUESTIONS.find((q) => q.q === "Who won the 2026 World Cup?");
    expect(winner2026.a).toContain("spain");
    const ballon2026 = QUESTIONS.find((q) => q.q === "Who won the 2026 Ballon d'Or?");
    expect(ballon2026.a).toContain("harry kane");
  });
});

describe("hard player draws hard from every queue", () => {
  test("club queue is all hard when he picks a club", () => {
    const players = [hardPlayer("manchester united"), ownerPlayer()];
    buildQueues(players, new Set());
    const clubQs = players[0].queue.slice(0, 5);
    expect(clubQs.length).toBe(5);
    for (const q of clubQs) expect(difficultyOf(q)).toBe("hard");
  });
  test("mixed and career queues are all hard", () => {
    const players = [hardPlayer("manchester united"), ownerPlayer()];
    buildQueues(players, new Set());
    const mixedQs = players[0].queue.slice(5, 15);
    const careerQs = players[0].queue.slice(15, 20);
    expect(mixedQs.length).toBe(10);
    expect(careerQs.length).toBe(5);
    for (const q of mixedQs) expect(difficultyOf(q)).toBe("hard");
    for (const q of careerQs) expect(difficultyOf(q)).toBe("hard");
  });
  test("hard player with no club still draws all hard", () => {
    const players = [hardPlayer(null), ownerPlayer()];
    buildQueues(players, new Set());
    for (const q of players[0].queue) expect(difficultyOf(q)).toBe("hard");
  });
  test("owner draws no hard questions at all", () => {
    const players = [hardPlayer("arsenal"), ownerPlayer()];
    buildQueues(players, new Set());
    for (const q of players[1].queue) expect(difficultyOf(q)).not.toBe("hard");
  });
  test("owner main number also draws no hard questions", () => {
    const owner = { ...ownerPlayer(), jid: `${OWNER_MAIN}@s.whatsapp.net`, num: OWNER_MAIN };
    const players = [hardPlayer(null), owner];
    buildQueues(players, new Set());
    for (const q of players[1].queue) expect(difficultyOf(q)).not.toBe("hard");
  });
});

describe("dynamic escalation", () => {
  const gameWith = (hardPoints, ownerPoints, currentQ) => {
    const hard = hardPlayer(null);
    const owner = ownerPlayer();
    hard.points = hardPoints;
    owner.points = ownerPoints;
    hard.queue = [currentQ];
    hard.qIndex = 0;
    return { game: { players: [hard, owner], used: new Set(), dealt: new Set() }, hard, owner };
  };
  const easyQ = QUESTIONS.find((q) => q.q === "Which club plays at Old Trafford?");
  test("escalates when the hard player leads the owner", () => {
    const { game, hard } = gameWith(20, 10, easyQ);
    expect(maybeEscalate(game, hard)).toBe(true);
    expect(difficultyOf(hard.queue[0])).toBe("hard");
    expect(hard.queue[0].hard).toBe(true);
  });
  test("does not escalate when tied or behind", () => {
    const tied = gameWith(10, 10, easyQ);
    expect(maybeEscalate(tied.game, tied.hard)).toBe(false);
    expect(tied.hard.queue[0]).toBe(easyQ);
    const behind = gameWith(5, 15, easyQ);
    expect(maybeEscalate(behind.game, behind.hard)).toBe(false);
  });
  test("does not escalate when the next question is already hard", () => {
    const hardQ = QUESTIONS.find((q) => q.hard);
    const { game, hard } = gameWith(20, 10, hardQ);
    expect(maybeEscalate(game, hard)).toBe(false);
    expect(hard.queue[0]).toBe(hardQ);
  });
  test("does not escalate when no owner is playing", () => {
    const hard = hardPlayer(null);
    hard.points = 20;
    hard.queue = [easyQ];
    hard.qIndex = 0;
    const other = { ...hardPlayer(null), num: "2348031234567", jid: "2348031234567@s.whatsapp.net", points: 0 };
    const game = { players: [hard, other], used: new Set(), dealt: new Set() };
    expect(maybeEscalate(game, hard)).toBe(false);
  });
  test("isHardListed / isOwnerPlayer agree with the lists", () => {
    expect(isHardListed(hardPlayer())).toBe(true);
    expect(isHardListed(ownerPlayer())).toBe(false);
    expect(isOwnerPlayer(ownerPlayer())).toBe(true);
    expect(isOwnerPlayer(hardPlayer())).toBe(false);
  });
});

describe("LID resolution at join", () => {
  const lid = "123456789012345@lid";
  test("resolves a LID to the hard number when participantAlt is absent", async () => {
    const sock = {
      signalRepository: {
        lidMapping: {
          getPNForLID: async (l) => (l === lid ? `${HARD_NUM}@s.whatsapp.net` : null),
        },
      },
    };
    const msg = { key: { participant: lid } };
    const num = await resolvePlayerNum(sock, msg, lid);
    expect(num).toBe(HARD_NUM);
  });
  test("uses participantAlt directly when present", async () => {
    const sock = { signalRepository: { lidMapping: { getPNForLID: async () => null } } };
    const msg = { key: { participant: lid, participantAlt: `${OWNER_NUM}@s.whatsapp.net` } };
    expect(await resolvePlayerNum(sock, msg, lid)).toBe(OWNER_NUM);
  });
  test("falls back to the raw JID when nothing resolves", async () => {
    const sock = {};
    const msg = { key: { participant: "2348031234567@s.whatsapp.net" } };
    expect(await resolvePlayerNum(sock, msg, "2348031234567@s.whatsapp.net")).toBe("2348031234567");
  });
});

describe("no repeats until the bank is exhausted", () => {
  test("seven straight games deal no repeats", () => {
    const used = new Set();
    const seen = new Set();
    for (let g = 0; g < 7; g++) {
      const players = [hardPlayer(null), ownerPlayer()];
      buildQueues(players, used);
      for (const p of players) {
        for (const q of p.queue) {
          expect(seen.has(q.q)).toBe(false);
          seen.add(q.q);
        }
      }
    }
    expect(seen.size).toBe(7 * 2 * 20);
  });
  test("first repeat only comes after the bank is nearly exhausted", () => {
    const used = new Set();
    const seen = new Set();
    let dealt = 0;
    let firstRepeatAt = -1;
    for (let g = 0; g < 30 && firstRepeatAt < 0; g++) {
      const players = [hardPlayer(null), ownerPlayer()];
      buildQueues(players, used);
      for (const p of players) {
        for (const q of p.queue) {
          if (seen.has(q.q)) {
            firstRepeatAt = dealt;
            break;
          }
          seen.add(q.q);
          dealt += 1;
        }
        if (firstRepeatAt >= 0) break;
      }
    }
    expect(firstRepeatAt).toBeGreaterThanOrEqual(300);
  });
});
