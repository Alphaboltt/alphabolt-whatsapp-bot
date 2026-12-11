// Owner-only game starts (2026-12-11). Only the two owner numbers in
// MY_NUMBER may start a game; everyone else gets a refusal and nothing
// starts. Join/answer/help paths are unaffected.
import { describe, test, expect } from "bun:test";
import { canStartGame, denyGameStart, GAME_START_REFUSAL } from "../utils/gameGate.js";
import { ownerNumbers, isOwnerJid } from "../utils/roles.js";
import footballQuiz from "../commands/group/members/footballQuiz.js";
import generalQuiz from "../commands/group/members/generalQuiz.js";
import nigeriaQuiz from "../commands/group/members/nigeriaQuiz.js";
import trivia from "../commands/group/members/trivia.js";
import wordGame from "../commands/group/members/wordGame.js";
import whoAmI from "../commands/group/members/whoAmI.js";
import mostLikely from "../commands/group/members/mostLikely.js";
import hangman from "../commands/group/members/hangman.js";
import ticTacToe from "../commands/group/members/ticTacToe.js";
import wordChain from "../commands/group/members/wordChain.js";

const GROUP = "120363000000000000@g.us";
const OWNER_1 = "15519003377@s.whatsapp.net";
const OWNER_2 = "2347065552478@s.whatsapp.net";
const STRANGER = "2348000000000@s.whatsapp.net";

const makeSend = () => {
  const texts = [];
  const sendMessageWTyping = async (_to, content) => {
    texts.push(content?.text ?? "");
    return {};
  };
  return { texts, sendMessageWTyping };
};

const info = ({ strictOwner = false, owner = false, admin = false, command = "" } = {}) => ({
  sendMessageWTyping: null, // set per-call below
  isGroup: true,
  senderJid: STRANGER,
  isGroupAdmin: admin,
  isOwner: owner,
  isStrictOwner: strictOwner,
  prefix: "-",
  updateName: "Tester",
  command,
  lang: "en",
});

const run = async (factory, args, opts) => {
  const { texts, sendMessageWTyping } = makeSend();
  const msgInfoObj = { ...info(opts), sendMessageWTyping };
  const { handler } = factory();
  await handler({}, { key: {} }, GROUP, args, msgInfoObj);
  return texts;
};

describe("owner numbers", () => {
  test("both owner numbers are recognised", () => {
    expect(ownerNumbers).toContain("15519003377");
    expect(ownerNumbers).toContain("2347065552478");
    expect(isOwnerJid(OWNER_1)).toBe(true);
    expect(isOwnerJid(OWNER_2)).toBe(true);
    expect(isOwnerJid(STRANGER)).toBe(false);
  });
});

describe("game gate", () => {
  test("strict owner can start", () => {
    expect(canStartGame({ isStrictOwner: true })).toBe(true);
    expect(denyGameStart({ isStrictOwner: true })).toBe(false);
  });
  test("non-owner cannot start", () => {
    expect(denyGameStart({ isStrictOwner: false })).toBe(true);
    expect(denyGameStart({})).toBe(true);
    expect(denyGameStart(null)).toBe(true);
  });
  test("sudo-only (isOwner true, isStrictOwner false) cannot start", () => {
    expect(denyGameStart({ isOwner: true, isStrictOwner: false })).toBe(true);
  });
  test("group admin cannot start", () => {
    expect(denyGameStart({ isStrictOwner: false, isGroupAdmin: true })).toBe(true);
  });
});

describe("non-owner start is refused on every game", () => {
  const cases = [
    ["football quiz", footballQuiz, []],
    ["general quiz", generalQuiz, ["sports"]],
    ["nigeria quiz", nigeriaQuiz, ["race"]],
    ["trivia", trivia, []],
    ["word game", wordGame, []],
    ["who am i", whoAmI, []],
    ["most likely", mostLikely, []],
    ["hangman", hangman, []],
    ["tic-tac-toe", ticTacToe, []],
    ["word chain", wordChain, []],
  ];
  for (const [name, factory, args] of cases) {
    test(`${name}: stranger refused`, async () => {
      const texts = await run(factory, args, { strictOwner: false });
      expect(texts).toHaveLength(1);
      expect(texts[0]).toBe(GAME_START_REFUSAL);
    });
    test(`${name}: group admin refused`, async () => {
      const texts = await run(factory, args, { strictOwner: false, admin: true });
      expect(texts).toHaveLength(1);
      expect(texts[0]).toBe(GAME_START_REFUSAL);
    });
  }
});

describe("join/answer/help paths are unaffected for non-owners", () => {
  test("general quiz answer (-gq) is not refused", async () => {
    const texts = await run(generalQuiz, ["B"], { strictOwner: false, command: "gq" });
    expect(texts[0]).not.toBe(GAME_START_REFUSAL);
    expect(texts[0]).toContain("No quiz in progress");
  });
  test("football quiz help is not refused", async () => {
    const texts = await run(footballQuiz, ["help"], { strictOwner: false });
    expect(texts[0]).not.toBe(GAME_START_REFUSAL);
    expect(texts[0]).toContain("Football Quiz");
  });
  test("word game help is not refused", async () => {
    const texts = await run(wordGame, ["help"], { strictOwner: false });
    expect(texts[0]).not.toBe(GAME_START_REFUSAL);
    expect(texts[0]).toContain("Word Game");
  });
  test("tic-tac-toe join is allowed when a game is waiting (owner opened it)", async () => {
    const { startOrJoin } = await import("../features/ticTacToe.js");
    const fakeSock = { sendMessage: async () => ({}) };
    const sent = [];
    const send = async (_to, content) => {
      sent.push(content?.text ?? "");
      return {};
    };
    // Owner opens a game (feature-level, bypasses the command gate).
    await startOrJoin(fakeSock, GROUP, OWNER_1, "Alphabolt");
    // A stranger typing -ttt now joins instead of being refused.
    const { handler } = ticTacToe();
    await handler(fakeSock, { key: {} }, GROUP, [], {
      ...info({ strictOwner: false }),
      sendMessageWTyping: send,
    });
    expect(sent.join("\n")).not.toContain("Only Alphabolt can start games");
  });
});
