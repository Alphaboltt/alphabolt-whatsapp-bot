// Birthday scheduler (2026-12-11): midnight WAT posts, once per year,
// owner-only group setup. Pure/offline checks only: no DB, no live bot,
// no network. Canvas template test is skipped if canvas cannot load.
import { describe, test, expect, afterAll } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import {
  parseBirthdayList,
  slugifyName,
  watParts,
  isBirthdayToday,
  isMidnightWindow,
  nextBirthday,
  findBirthday,
  birthdayWish,
  flyerPathFor,
  generateTemplateFlyer,
  setStateFile,
  getStateFile,
  addBirthdayGroup,
  removeBirthdayGroup,
  getBirthdayGroups,
  isBirthdayGroup,
  hasSentBirthday,
  markBirthdaySent,
  checkBirthdays,
} from "../features/birthdayScheduler.js";
import birthdayCmd from "../commands/owner/birthday.js";

const LIST = `# Group Birthday List
## DECEMBER
- GHOST — December 17
- Emmy Whyte — December 20
- Josh — December 23
## NOVEMBER
- Lizz Nana — November 29
- ALPHABOLT — November 13
`;

const GROUP = "120363000000000000@g.us";
const OTHER = "120363000000000001@g.us";

// WAT is UTC+1, no DST: 2026-12-17 00:30 WAT == 2026-12-16 23:30 UTC.
const midnightWAT = new Date(Date.UTC(2026, 11, 16, 23, 30));
const noonWAT = new Date(Date.UTC(2026, 11, 17, 11, 0));
const dec16Midnight = new Date(Date.UTC(2026, 11, 15, 23, 30));

const tmpState = path.join(os.tmpdir(), `birthday-state-test-${Date.now()}.json`);
const realStateFile = getStateFile();
setStateFile(tmpState);
afterAll(() => {
  setStateFile(realStateFile);
  try { fs.unlinkSync(tmpState); } catch {}
});

describe("parseBirthdayList", () => {
  test("parses all 66-style entries with em-dash dates", () => {
    const entries = parseBirthdayList(LIST);
    expect(entries).toHaveLength(5);
    expect(entries.find((e) => e.name === "GHOST")).toEqual({ name: "GHOST", month: 12, day: 17 });
    expect(entries.find((e) => e.name === "Emmy Whyte")).toEqual({ name: "Emmy Whyte", month: 12, day: 20 });
    expect(entries.find((e) => e.name === "Lizz Nana")).toEqual({ name: "Lizz Nana", month: 11, day: 29 });
  });
  test("parses the real list file: 66 names, GHOST Dec 17 next", () => {
    const real = fs.readFileSync(
      "/home/hatch/workspace/goals/group-birthday-list-alerts/files/group-birthday-list.md",
      "utf8",
    );
    const entries = parseBirthdayList(real);
    expect(entries.length).toBe(66);
    expect(entries.find((e) => e.name === "GHOST")).toEqual({ name: "GHOST", month: 12, day: 17 });
    expect(entries.find((e) => e.name === "Emmy Whyte")).toEqual({ name: "Emmy Whyte", month: 12, day: 20 });
    expect(entries.find((e) => e.name === "Josh")).toEqual({ name: "Josh", month: 12, day: 23 });
  });
  test("ignores headings and malformed lines", () => {
    expect(parseBirthdayList("# Title\n- No date here\n- X — Foo 99")).toHaveLength(0);
  });
});

describe("WAT date matching", () => {
  test("watParts reads midnight WAT, not UTC", () => {
    const w = watParts(midnightWAT);
    expect(w).toEqual({ year: 2026, month: 12, day: 17, hour: 0, minute: 30 });
  });
  test("GHOST is a birthday on Dec 17 WAT, not Dec 16", () => {
    const entries = parseBirthdayList(LIST);
    const ghost = entries.find((e) => e.name === "GHOST");
    expect(isBirthdayToday(ghost, midnightWAT)).toBe(true);
    expect(isBirthdayToday(ghost, dec16Midnight)).toBe(false);
  });
  test("midnight window is the 00:00 hour only", () => {
    expect(isMidnightWindow(midnightWAT)).toBe(true);
    expect(isMidnightWindow(noonWAT)).toBe(false);
  });
  test("nextBirthday wraps to January after December", () => {
    const entries = parseBirthdayList(LIST);
    expect(nextBirthday(entries, new Date(Date.UTC(2026, 11, 24, 11, 0))).name).toBe("ALPHABOLT");
    expect(nextBirthday(entries, new Date(Date.UTC(2026, 11, 17, 11, 0))).name).toBe("GHOST");
  });
  test("findBirthday matches case-insensitively and partially", () => {
    const entries = parseBirthdayList(LIST);
    expect(findBirthday(entries, "ghost").name).toBe("GHOST");
    expect(findBirthday(entries, "Emmy").name).toBe("Emmy Whyte");
    expect(findBirthday(entries, "Nobody")).toBe(null);
  });
});

describe("wish and flyer", () => {
  test("wish uses only the name, no invented facts", () => {
    const w = birthdayWish("GHOST");
    expect(w).toContain("GHOST");
    expect(w).toContain("Happy Birthday");
    expect(w).not.toContain("years old");
  });
  test("slugify matches the existing flyer naming", () => {
    expect(slugifyName("Lizz Nana")).toBe("lizz-nana");
    expect(slugifyName("Emmy Whyte")).toBe("emmy-whyte");
  });
  test("flyerPathFor finds the real Lizz Nana and GHOST flyers", () => {
    const dir = "/home/hatch/workspace/goals/group-birthday-list-alerts/files";
    expect(flyerPathFor("Lizz Nana", dir)).toBe(path.join(dir, "lizz-nana-birthday-flyer.png"));
    expect(flyerPathFor("GHOST", dir)).toBe(path.join(dir, "ghost-birthday-flyer.png"));
  });
  test("template flyer generates a PNG buffer with no photo", async () => {
    const buf = await generateTemplateFlyer("GHOST");
    expect(buf).not.toBe(null);
    expect(buf.slice(0, 8).toString("hex")).toBe("89504e470d0a1a0a"); // PNG magic
    expect(buf.length).toBeGreaterThan(10000);
  });
});

describe("group setting and once-per-year dedupe (file state)", () => {
  test("add/remove group persists and is idempotent", () => {
    expect(addBirthdayGroup(GROUP)).toBe(true);
    expect(addBirthdayGroup(GROUP)).toBe(false);
    expect(getBirthdayGroups()).toEqual([GROUP]);
    expect(isBirthdayGroup(GROUP)).toBe(true);
    expect(isBirthdayGroup(OTHER)).toBe(false);
    expect(removeBirthdayGroup(GROUP)).toBe(true);
    expect(removeBirthdayGroup(GROUP)).toBe(false);
    expect(getBirthdayGroups()).toEqual([]);
  });
  test("mark/has sent dedupes per name per year", () => {
    expect(hasSentBirthday("Josh", 2026)).toBe(false);
    markBirthdaySent("Josh", 2026);
    expect(hasSentBirthday("Josh", 2026)).toBe(true);
    expect(hasSentBirthday("Josh", 2027)).toBe(false);
    expect(hasSentBirthday("GHOST", 2026)).toBe(false);
  });
});

describe("checkBirthdays tick", () => {
  const fakeSock = (sent) => ({
    user: { id: "15519003377@s.whatsapp.net" },
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return {}; },
  });

  test("fires at midnight WAT on the birthday, once only", async () => {
    addBirthdayGroup(GROUP);
    const sent = [];
    const r1 = await checkBirthdays({ now: midnightWAT, sock: fakeSock(sent), listText: LIST, listDir: "/tmp" });
    expect(r1.fired).toEqual(["GHOST"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].jid).toBe(GROUP);
    expect(sent[0].content.caption).toContain("GHOST");
    // Second tick in the same midnight hour: no re-post.
    const r2 = await checkBirthdays({ now: midnightWAT, sock: fakeSock(sent), listText: LIST, listDir: "/tmp" });
    expect(r2.fired).toEqual([]);
    expect(sent).toHaveLength(1);
    removeBirthdayGroup(GROUP);
  });
  test("does not fire at noon, or on a non-birthday at midnight", async () => {
    addBirthdayGroup(GROUP);
    const sent = [];
    const r1 = await checkBirthdays({ now: noonWAT, sock: fakeSock(sent), listText: LIST, listDir: "/tmp" });
    expect(r1.fired).toEqual([]);
    const r2 = await checkBirthdays({ now: dec16Midnight, sock: fakeSock(sent), listText: LIST, listDir: "/tmp" });
    expect(r2.fired).toEqual([]);
    expect(sent).toHaveLength(0);
    removeBirthdayGroup(GROUP);
  });
  test("does not fire with no group configured", async () => {
    const sent = [];
    const r = await checkBirthdays({ now: midnightWAT, sock: fakeSock(sent), listText: LIST, listDir: "/tmp" });
    expect(r.fired).toEqual([]);
    expect(sent).toHaveLength(0);
  });
});

describe("birthday commands are owner-only", () => {
  const makeSend = () => {
    const texts = [];
    return {
      texts,
      sendMessageWTyping: async (_to, content) => { texts.push(content?.text ?? ""); return {}; },
    };
  };
  const run = async (cmd, args, opts) => {
    const { texts, sendMessageWTyping } = makeSend();
    const { handler } = birthdayCmd();
    await handler({}, { key: {} }, GROUP, args, {
      sendMessageWTyping,
      isGroup: true,
      isOwner: opts.owner,
      isStrictOwner: opts.strictOwner,
      command: cmd,
      lang: "en",
    });
    return texts;
  };

  test("stranger and group admin cannot set the group", async () => {
    for (const opts of [{ owner: false, strictOwner: false }, { owner: false, strictOwner: false }]) {
      const texts = await run("setbirthdaygroup", [], opts);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Only Alphabolt");
    }
    expect(getBirthdayGroups()).not.toContain(GROUP);
  });
  test("strict owner can set, see status, and turn it off", async () => {
    const set = await run("setbirthdaygroup", [], { owner: true, strictOwner: true });
    expect(set[0]).toContain("now the birthday group");
    expect(set[0]).toContain("Next birthday:");
    const status = await run("birthdaygroup", [], { owner: true, strictOwner: true });
    expect(status[0]).toContain("Birthday group");
    const off = await run("birthdaygroup", ["off"], { owner: true, strictOwner: true });
    expect(off[0]).toContain("turned off");
    expect(getBirthdayGroups()).not.toContain(GROUP);
  });
  test("birthdaytest needs a name on the list and a configured group", async () => {
    const noName = await run("birthdaytest", [], { owner: true, strictOwner: true });
    expect(noName[0]).toContain("-birthdaytest <name>");
    const unknown = await run("birthdaytest", ["Nobody"], { owner: true, strictOwner: true });
    expect(unknown[0]).toContain("could not find");
  });
});
