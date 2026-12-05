// Tests for live-scores fixes (2026-12-04): WAT date filtering, Flashscore
// lag guard, forbidden-group send guard. Run: bun scripts/test-live-scores.mjs
import {
  clockMinutes,
  applyLagGuard,
  mergeSources,
  watDateKey,
  isTodayWAT,
  todayDatesParamWAT,
  diffMatch,
  parseMatch,
  parseIncidents,
  enrichFlashscoreMatch,
  scoreAfterGoal,
  savePendingClips,
  loadPendingClips,
  pendingClips,
} from "../features/liveScores.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  errorDetail,
  isForbiddenError,
  probeGroup,
  isDeadGroup,
  markDeadGroup,
  guardedSend,
} from "../core/sendGuard.js";

let pass = 0;
let fail = 0;
const check = (name, cond) => {
  if (cond) {
    pass += 1;
    console.log(`  ok  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}`);
  }
};

console.log("== WAT date filtering (-scores) ==");
// Friday 2026-12-04 21:48 WAT = 20:48 UTC
const friNight = Date.parse("2026-12-04T20:48:00Z");
check("watDateKey Friday night", watDateKey(friNight) === "2026-12-04");
check("todayDatesParam Friday night", todayDatesParamWAT(friNight) === "20261204");
const ts = (iso) => Math.floor(Date.parse(iso) / 1000);
check("Fri 20:00 WAT kickoff is today", isTodayWAT(ts("2026-12-04T19:00:00Z"), friNight)); // 20:00 WAT
check("Sat 13:30 WAT kickoff is NOT today", !isTodayWAT(ts("2026-12-05T12:30:00Z"), friNight)); // 13:30 WAT Sat
check("Sat 00:30 WAT kickoff is NOT today", !isTodayWAT(ts("2026-12-04T23:30:00Z"), friNight)); // 00:30 WAT Sat
check("Fri 00:30 WAT kickoff is today", isTodayWAT(ts("2026-12-03T23:30:00Z"), friNight)); // 00:30 WAT Fri
check("zero kickoff is not today", !isTodayWAT(0, friNight));

console.log("== Clock parsing ==");
check("59' -> 59", clockMinutes({ state: "in", clock: "59'", detail: "" }) === 59);
check("45'+3' -> 48", clockMinutes({ state: "in", clock: "45'+3'", detail: "" }) === 48);
check("HT -> 45", clockMinutes({ state: "in", clock: "45'+3'", detail: "HT" }) === 45);
check("post -> 90", clockMinutes({ state: "post", clock: "", detail: "" }) === 90);
check("empty clock -> null", clockMinutes({ state: "in", clock: "", detail: "" }) === null);

console.log("== Lag guard (stale Flashscore vs fresh ESPN) ==");
const league = { code: "ger.1", name: "Bundesliga", flag: "x" };
const kickoff = ts("2026-12-04T19:30:00Z");
const staleFs = () => ({
  id: "fs:test1", fsId: "test1", league,
  home: "Bayern Munich", away: "Paderborn", homeFull: "Bayern Munich", awayFull: "Paderborn",
  homeScore: 1, awayScore: 0, state: "in", clock: "13'", detail: "", kickoffTs: kickoff,
  goals: [], reds: [], fromFlashscore: true,
});
const freshEspn = () => ({
  id: "espn:test1", league,
  home: "Bayern Munich", away: "SC Paderborn 07", homeFull: "Bayern Munich", awayFull: "SC Paderborn 07",
  homeScore: 2, awayScore: 0, state: "in", clock: "59'", detail: "", kickoffTs: kickoff,
  goals: [{ teamId: "home", player: "Olise", minute: "11'" }], reds: [],
});
{
  const fm = staleFs();
  const trusted = applyLagGuard(fm, freshEspn());
  check("stale FS triggers guard", trusted === true);
  check("ESPN score adopted", fm.homeScore === 2 && fm.awayScore === 0);
  check("ESPN clock adopted", fm.clock === "59'");
  check("fsId kept for incidents", fm.fsId === "test1");
}
{
  const fm = { ...staleFs(), clock: "58'", homeScore: 2 };
  const trusted = applyLagGuard(fm, freshEspn());
  check("fresh agreeing FS kept", trusted === false && fm.clock === "58'");
}
{
  const fm = { ...staleFs(), state: "in", clock: "38'" };
  const em = { ...freshEspn(), state: "post", clock: "", homeScore: 1 };
  check("state disagreement triggers guard", applyLagGuard(fm, em) === true && fm.state === "post");
}
{
  const merged = mergeSources([staleFs()], [freshEspn()]);
  check("mergeSources applies guard", merged.length === 1 && merged[0].homeScore === 2 && merged[0].clock === "59'");
  check("mergeSources keeps espnGoals", Array.isArray(merged[0].espnGoals) && merged[0].espnGoals.length === 1);
}

console.log("== Message text has no em dash ==");
{
  const prev = { state: "pre", goals: [], reds: [], homeScore: 0, awayScore: 0, detail: "" };
  const cur = {
    state: "in", goals: [{ teamId: "home", player: "Olise", minute: "11'", penalty: true }],
    reds: [], homeScore: 1, awayScore: 0, detail: "", clock: "13'",
    home: "Bayern Munich", away: "Paderborn", homeId: "home", awayId: "away", league,
  };
  const msgs = diffMatch(prev, cur);
  check("goal + kickoff messages produced", msgs.length >= 2);
  check("no em dash in messages", msgs.every((m) => !m.includes("—")));
}

console.log("== Forbidden-group send guard ==");
check("plain forbidden detected", isForbiddenError(new Error("forbidden")));
check("403 output detected", isForbiddenError({ message: "x", output: { statusCode: 403 } }));
check("timeout not forbidden", !isForbiddenError(new Error("timed out")));
check("errorDetail includes status", errorDetail({ message: "forbidden", output: { statusCode: 403 } }).includes("status=403"));

const fakeSock = (metaOrErr) => ({
  user: { id: "15519003377:2@s.whatsapp.net" },
  groupMetadata: async () => {
    if (metaOrErr instanceof Error) throw metaOrErr;
    return metaOrErr;
  },
});
{
  const err500 = new Error("forbidden");
  err500.output = { statusCode: 500 };
  const r = await probeGroup(fakeSock(err500), "111@g.us");
  check("metadata 500 -> transient, not dead", r.dead === false);
}
{
  const err403 = new Error("forbidden");
  err403.output = { statusCode: 403 };
  const r = await probeGroup(fakeSock(err403), "111@g.us");
  check("metadata 403 -> dead", r.dead === true);
}
{
  const r = await probeGroup(fakeSock(new Error("timed out")), "111@g.us");
  check("metadata timeout -> transient, not dead", r.dead === false);
}
{
  const r = await probeGroup(fakeSock({ subject: "G", announce: false, participants: [{ id: "2348000000000@s.whatsapp.net" }] }), "111@g.us");
  check("bot missing -> dead", r.dead === true);
}
{
  const r = await probeGroup(fakeSock({ subject: "G", announce: true, participants: [{ id: "15519003377@s.whatsapp.net" }] }), "111@g.us");
  check("announce + non-admin bot -> dead", r.dead === true);
}
{
  const r = await probeGroup(fakeSock({ subject: "G", announce: true, participants: [{ id: "15519003377@s.whatsapp.net", admin: "admin" }] }), "111@g.us");
  check("announce + admin bot -> alive", r.dead === false);
}
{
  const r = await probeGroup(fakeSock({ subject: "G", announce: false, participants: [{ id: "15519003377:2@s.whatsapp.net" }] }), "111@g.us");
  check("normal group -> alive", r.dead === false);
}
check("dead set starts empty for test jid", !isDeadGroup("999-test@g.us"));
markDeadGroup("999-test@g.us");
check("dead set skips marked group", isDeadGroup("999-test@g.us"));
{
  // guardedSend: transient failure then success delivers on retry.
  let calls = 0;
  const sock = {
    user: { id: "15519003377:2@s.whatsapp.net" },
    groupMetadata: async () => ({ subject: "G", announce: false, participants: [{ id: "15519003377@s.whatsapp.net" }] }),
    sendMessage: async () => {
      calls += 1;
      if (calls === 1) {
        const e = new Error("forbidden");
        e.output = { statusCode: 500 };
        throw e;
      }
      return {};
    },
  };
  const ok = await guardedSend(sock, "test", "888-test@g.us", { text: "hi" }, 1);
  check("guardedSend retries transient 500 and delivers", ok === true && calls === 2);
  check("guardedSend transient does not mark dead", !isDeadGroup("888-test@g.us"));
}
{
  // guardedSend: hard 403 with bot out of group marks dead, no retry storm.
  let calls = 0;
  const sock = {
    user: { id: "15519003377:2@s.whatsapp.net" },
    groupMetadata: async () => ({ subject: "G", announce: false, participants: [{ id: "2348000000000@s.whatsapp.net" }] }),
    sendMessage: async () => {
      calls += 1;
      const e = new Error("forbidden");
      e.output = { statusCode: 403 };
      throw e;
    },
  };
  const ok = await guardedSend(sock, "test", "777-test@g.us", { text: "hi" }, 2);
  check("guardedSend hard refusal gives up once", ok === false && calls === 1);
  check("guardedSend hard refusal marks dead", isDeadGroup("777-test@g.us"));
}

console.log("== Flashscore incident codes (real payloads, 2026-12-04) ==");
{
  // Toulouse-PSG + Bologna-Roma + Alaves-Espanyol incidents, verbatim fields.
  const payload = [
    "IE÷4¬IB÷15'¬IF÷McKenzie M.¬IA÷2¬IK÷Own goal¬INX÷0¬IOX÷1",
    "IE÷1¬IB÷45+2'¬IF÷Sigur N.¬IA÷1¬IK÷Yellow Card",
    "IE÷1¬IB÷56'¬IF÷Mayulu S.¬IA÷2¬IK÷Yellow Card",
    "IE÷2¬IB÷64'¬IF÷Mayulu S.¬IA÷2¬IK÷Red Card",
    "IE÷3¬IB÷44'¬IF÷Pobega T.¬IA÷1¬IK÷Goal¬INX÷1¬IOX÷0",
    "IE÷11¬IB÷53'¬IF÷Malen D.¬IA÷2¬IK÷Penalty missed",
    "IE÷10¬IB÷11'¬IF÷Boye L.¬IA÷1¬IK÷Penalty¬INX÷1¬IOX÷0",
    "IE÷7¬IB÷59'¬IF÷Akliouche M.¬IA÷2¬IK÷Substitution - In",
  ].join("~");
  const inc = parseIncidents(payload);
  check("IE1 yellows parsed (2)", inc.yellows.length === 2 && inc.yellows[0].player === "Sigur N.");
  check("IE2 red parsed (1)", inc.reds.length === 1 && inc.reds[0].player === "Mayulu S.");
  check("IE3+IE4+IE10 goals parsed (3)", inc.goals.length === 3);
  check("IE10 goal tagged penalty", inc.goals.some((g) => g.player === "Boye L." && g.penalty));
  check("IE11 missed pen parsed (1)", inc.missedPens.length === 1 && inc.missedPens[0].player === "Malen D." && !inc.missedPens[0].saved);
  check("substitution ignored", inc.goals.length + inc.reds.length + inc.yellows.length + inc.missedPens.length === 7);
}

console.log("== ESPN details parsing ==");
{
  const ev = {
    id: "999",
    date: "2026-12-04T19:45Z",
    competitions: [{
      date: "2026-12-04T19:45Z",
      status: { type: { state: "in", detail: "53'" }, displayClock: "53'" },
      competitors: [
        { homeAway: "home", score: "1", team: { id: "107", displayName: "Bologna", shortDisplayName: "Bologna" } },
        { homeAway: "away", score: "0", team: { id: "104", displayName: "AS Roma", shortDisplayName: "Roma" } },
      ],
      details: [
        { type: { text: "Goal" }, scoreValue: 1, penaltyKick: false, clock: { displayValue: "44'" }, athletesInvolved: [{ displayName: "Tommaso Pobega" }], team: { id: "107" } },
        { type: { text: "Yellow Card" }, scoreValue: 0, yellowCard: true, redCard: false, clock: { displayValue: "47'" }, athletesInvolved: [{ displayName: "Leonardo Balerdi" }], team: { id: "104" } },
        { type: { text: "Penalty - Missed" }, scoreValue: 0, penaltyKick: true, clock: { displayValue: "53'" }, athletesInvolved: [{ displayName: "Donyell Malen" }], team: { id: "104" } },
        { type: { text: "Penalty - Saved" }, scoreValue: 0, penaltyKick: true, clock: { displayValue: "60'" }, athletesInvolved: [{ displayName: "Other Player" }], team: { id: "107" } },
        { type: { text: "Penalty - Scored" }, scoreValue: 1, penaltyKick: true, clock: { displayValue: "11'" }, athletesInvolved: [{ displayName: "Lucas Boye" }], team: { id: "107" } },
      ],
    }],
  };
  const m = parseMatch(ev, league);
  check("ESPN yellow parsed", m.yellows.length === 1 && m.yellows[0].player === "Leonardo Balerdi");
  check("ESPN missed pen parsed", m.missedPens.length === 2 && m.missedPens[0].player === "Donyell Malen" && !m.missedPens[0].saved);
  check("ESPN saved pen flagged", m.missedPens[1].saved === true);
  check("ESPN scored pen is goal only", m.goals.length === 2 && m.goals.some((g) => g.penalty));
}

console.log("== Yellow / missed-penalty diff posts ==");
const baseMatch = (over = {}) => ({
  state: "in", detail: "", clock: "53'",
  home: "Bologna", away: "Roma", homeFull: "Bologna", awayFull: "AS Roma",
  homeId: "home", awayId: "away", homeScore: 1, awayScore: 0, league,
  goals: [{ teamId: "home", player: "Pobega T.", minute: "44'" }],
  reds: [], yellows: [], missedPens: [],
  ...over,
});
{
  const prev = baseMatch();
  const cur = baseMatch({ yellows: [{ teamId: "away", player: "Balerdi L.", minute: "47'" }] });
  const msgs = diffMatch(prev, cur);
  check("yellow posts once", msgs.length === 1 && msgs[0].includes("Yellow card") && msgs[0].includes("Balerdi"));
  check("yellow repeat poll silent", diffMatch(cur, cur).length === 0);
}
{
  const prev = baseMatch({ yellows: [{ teamId: "away", player: "Mayulu S.", minute: "56'" }] });
  const cur = baseMatch({
    yellows: [
      { teamId: "away", player: "Mayulu S.", minute: "56'" },
      { teamId: "away", player: "Senny Mayulu", minute: "64'" },
    ],
    reds: [{ teamId: "away", player: "Senny Mayulu", minute: "64'" }],
  });
  const msgs = diffMatch(prev, cur);
  check("second yellow posts red only", msgs.length === 1 && msgs[0].includes("Red card"));
}
{
  const prev = baseMatch();
  const cur = baseMatch({ missedPens: [{ teamId: "away", player: "Malen D.", minute: "53'", saved: false }] });
  const msgs = diffMatch(prev, cur);
  check("missed penalty posts", msgs.length === 1 && msgs[0].includes("Penalty missed") && msgs[0].includes("Malen"));
  const saved = baseMatch({ missedPens: [{ teamId: "away", player: "Malen D.", minute: "53'", saved: true }] });
  check("saved penalty wording", diffMatch(prev, saved)[0].includes("Penalty saved"));
}
{
  const prev = baseMatch({ goals: [], homeScore: 0 });
  const cur = baseMatch({
    goals: [{ teamId: "home", player: "Boye L.", minute: "11'", penalty: true }],
    missedPens: [],
  });
  const msgs = diffMatch(prev, cur);
  check("scored penalty posts goal only", msgs.length === 1 && msgs[0].includes("GOAL") && msgs[0].includes("penalty"));
}
{
  const m = baseMatch();
  check("no-event poll silent", diffMatch(m, baseMatch()).length === 0);
  check("first sighting silent (seed)", diffMatch(null, m).length === 0);
}

{
  // Already-finished match seen again after restart: seeded lists are
  // kept, so last night's cards never flood groups the next morning.
  const prev = baseMatch();
  prev.state = "post";
  prev.yellows = [{ teamId: "H", player: "Guevara A.", minute: "81'" }];
  const cur = baseMatch();
  cur.state = "post";
  cur.espnYellows = [
    { teamId: "H", player: "Guevara A.", minute: "81'" },
    { teamId: "A", player: "Hartman Q.", minute: "90+1'" },
  ];
  await enrichFlashscoreMatch(cur, prev);
  check("finished match keeps seeded yellows", cur.yellows.length === 1);
  check("finished match stays silent", diffMatch(prev, cur).length === 0);
}

console.log("== Stale scoreboard GOAL + yellow shrink/regrow (2026-12-05) ==");
{
  // Screenshot case: fresh 17' scorer, stale 0-0 scoreboard, 12' clock.
  const prev = baseMatch({ goals: [], homeScore: 0, clock: "12'", home: "Chelsea", away: "Liverpool" });
  const cur = baseMatch({
    goals: [{ teamId: "home", player: "Caicedo M.", minute: "17'" }],
    homeScore: 0, awayScore: 0, clock: "12'", home: "Chelsea", away: "Liverpool",
  });
  const msgs = diffMatch(prev, cur);
  const goalMsg = msgs.find((m) => m.includes("GOAL")) || "";
  check("stale scoreboard GOAL shows derived 1-0", goalMsg.includes("*1-0*"));
  check("stale clock dropped from GOAL", !goalMsg.includes("(12')"));
}
{
  // INX/IOX score-after-goal wins over a stale scoreboard.
  const prev = baseMatch({ goals: [], homeScore: 0, clock: "12'" });
  const cur = baseMatch({
    goals: [{ teamId: "away", player: "Salah M.", minute: "17'", scoreHome: 0, scoreAway: 1 }],
    homeScore: 0, awayScore: 0, clock: "12'",
  });
  const goalMsg = diffMatch(prev, cur).find((m) => m.includes("GOAL")) || "";
  check("INX/IOX score used on GOAL", goalMsg.includes("*0-1*"));
}
{
  // Fresh scoreboard + clock ahead of scorer: both kept as before.
  const prev = baseMatch({ goals: [], homeScore: 0, clock: "18'" });
  const cur = baseMatch({
    goals: [{ teamId: "home", player: "Pobega T.", minute: "17'" }],
    homeScore: 1, awayScore: 0, clock: "18'",
  });
  const goalMsg = diffMatch(prev, cur).find((m) => m.includes("GOAL")) || "";
  check("fresh GOAL keeps scoreboard + clock", goalMsg.includes("*1-0*") && goalMsg.includes("(18')"));
}
{
  // Yellow list shrinks on a source flip, then regrows: no re-post.
  const y1 = { teamId: "away", player: "Balerdi L.", minute: "47'" };
  const y2 = { teamId: "home", player: "Caicedo M.", minute: "55'" };
  const p1 = baseMatch({ yellows: [y1] });
  const p2 = baseMatch({ yellows: [y1, y2] });
  const p3 = baseMatch({ yellows: [y1] });
  const p4 = baseMatch({ yellows: [y1, y2] });
  check("yellow posts on first sighting", diffMatch(p1, p2).length === 1);
  check("shrink poll silent", diffMatch(p2, p3).length === 0);
  check("regrow poll does not re-post yellow", diffMatch(p3, p4).length === 0);
}
{
  // Same yellow under Flashscore then ESPN name formats: no re-post.
  const fsY = { teamId: "away", player: "Mayulu S.", minute: "56'" };
  const espnY = { teamId: "away", player: "Senny Mayulu", minute: "56'" };
  const p1 = baseMatch({ yellows: [] });
  const p2 = baseMatch({ yellows: [fsY] });
  const p3 = baseMatch({ yellows: [] });
  const p4 = baseMatch({ yellows: [espnY] });
  check("FS-format yellow posts", diffMatch(p1, p2).length === 1);
  diffMatch(p2, p3);
  check("ESPN-format same yellow silent", diffMatch(p3, p4).length === 0);
}
{
  // Missed penalty shrink/regrow: no re-post.
  const mp = { teamId: "away", player: "Malen D.", minute: "53'", saved: false };
  const p1 = baseMatch({ missedPens: [] });
  const p2 = baseMatch({ missedPens: [mp] });
  const p3 = baseMatch({ missedPens: [] });
  const p4 = baseMatch({ missedPens: [mp] });
  check("missed pen posts once", diffMatch(p1, p2).length === 1);
  diffMatch(p2, p3);
  check("missed pen regrow silent", diffMatch(p3, p4).length === 0);
}
{
  // INX/IOX parsed from incident payloads.
  const inc = parseIncidents("IE÷3¬IB÷17'¬IF÷Caicedo M.¬IA÷1¬IK÷Goal¬INX÷1¬IOX÷0");
  check("INX/IOX parsed onto goal", inc.goals[0].scoreHome === 1 && inc.goals[0].scoreAway === 0);
}

console.log("== Telegram hunt score snapshot (2026-12-05) ==");
{
  // Stale scoreboard 0-0, fresh incident carries INX/IOX 1-0: snapshot 1-0.
  const m = baseMatch({ homeScore: 0, awayScore: 0, goals: [{ teamId: "home", player: "Caicedo M.", minute: "17'", scoreHome: 1, scoreAway: 0 }] });
  const s = scoreAfterGoal(m, 0);
  check("snapshot uses incident score-after-goal", s.home === 1 && s.away === 0);
}
{
  // No INX/IOX: count goals up to this goal, per-goal snapshots differ.
  const m = baseMatch({ homeScore: 2, awayScore: 0, goals: [
    { teamId: "home", player: "A", minute: "10'" },
    { teamId: "home", player: "B", minute: "20'" },
  ] });
  const s0 = scoreAfterGoal(m, 0);
  const s1 = scoreAfterGoal(m, 1);
  check("first of two goals snapshots 1-0", s0.home === 1 && s0.away === 0);
  check("second goal snapshots 2-0", s1.home === 2 && s1.away === 0);
}
{
  // Placeholder (no side) breaks the count: fall back to scoreboard.
  const m = baseMatch({ homeScore: 1, awayScore: 0, goals: [{ teamId: "", player: "", minute: "" }] });
  const s = scoreAfterGoal(m, 0);
  check("placeholder falls back to scoreboard", s.home === 1 && s.away === 0);
}

console.log("== Pending clip hunts persist across restart (2026-12-05) ==");
{
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "pending-clips.json");
  const backup = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  pendingClips.clear();
  pendingClips.set("clip9001", {
    match: baseMatch({}),
    goal: { player: "Caicedo M.", minute: "17'" },
    tries: 1,
    nextTryAt: Date.now() + 60_000,
    goalTimeMs: Date.now(),
    scoreHome: 1,
    scoreAway: 0,
  });
  pendingClips.set("clip9002", {
    match: baseMatch({}),
    goal: { player: "Old Scorer", minute: "5'" },
    tries: 0,
    nextTryAt: Date.now(),
    goalTimeMs: Date.now() - 2 * 3600_000, // outside the hunt window
    scoreHome: 1,
    scoreAway: 0,
  });
  savePendingClips();
  pendingClips.clear(); // simulate restart
  loadPendingClips();
  check("fresh hunt restored after restart", pendingClips.has("clip9001"));
  check("restored hunt keeps score snapshot", pendingClips.get("clip9001")?.scoreHome === 1);
  check("stale hunt dropped on load", !pendingClips.has("clip9002"));
  pendingClips.clear();
  if (backup != null) fs.writeFileSync(file, backup);
  else fs.writeFileSync(file, "[]");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
