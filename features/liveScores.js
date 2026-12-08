// Live football score updates for groups (Alphabolt, 2026-12-03).
// Watches 8 leagues (EPL, La Liga, Serie A, Bundesliga, Ligue 1,
// Champions League, Europa League, Saudi Pro League) and posts kickoff
// / goal / red card / HT / FT updates to every group that turned the
// feature on (-toggle livescore on).
//
// Data: Flashscore's public feed is the primary source (fastest updates,
// polled every 30s); ESPN's public scoreboard runs alongside as enrichment
// (half-time flag, scorer fallback) and takes over any league Flashscore is
// not listing, so no league ever goes dark. No keys needed for either.
// Flashscore has no official API: if its feed token rotates or it blocks us,
// the ESPN path keeps everything working (verified design, 2026-12-03).

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import { handleSendError, isDeadGroup, guardedSend } from "../core/sendGuard.js";
import {
  findTelegramGoalVideo,
  downloadAndPrepare,
  baselineTelegramGoals,
  markSeen as markTelegramSeen,
  goalCaption,
  dryRun as telegramDryRun,
} from "./telegramGoals.js";

const LEAGUES = [
  { code: "eng.1", name: "Premier League", flag: "🏴󠁧󠁢󠁥󠁮󠁧󠁿", keys: ["epl", "premier", "premierleague", "england", "eng", "pl"] },
  { code: "esp.1", name: "La Liga", flag: "🇪🇸", keys: ["laliga", "spain", "esp", "la"] },
  { code: "ita.1", name: "Serie A", flag: "🇮🇹", keys: ["seriea", "italy", "ita", "serie"] },
  { code: "ger.1", name: "Bundesliga", flag: "🇩🇪", keys: ["bundesliga", "germany", "ger", "bundes"] },
  { code: "fra.1", name: "Ligue 1", flag: "🇫🇷", keys: ["ligue1", "france", "fra", "ligue"] },
  // Added 2026-12-08 (Alphabolt: fixtures for all his leagues, not just
  // the top 5). ESPN slug for the Saudi Pro League is ksa.1, not sau.1
  // (sau.1 400s: "Failed to get events endpoint", verified 2026-12-08).
  { code: "uefa.champions", name: "Champions League", flag: "🏆", keys: ["ucl", "champions", "championsleague"] },
  { code: "uefa.europa", name: "Europa League", flag: "🇪🇺", keys: ["europa", "uel", "europaleague"] },
  { code: "ksa.1", name: "Saudi Pro League", flag: "🇸🇦", keys: ["saudi", "spl", "ksa", "saudipro"] },
];

// Flashscore league header (ZA field) -> our league object. Matched by
// prefix: the header carries a phase suffix ("- League phase",
// "- Play Offs") that changes through the season, and the UCL/Europa
// headers are "EUROPE: ..." while the domestic ones are "COUNTRY: ...".
// (Exact-match map broke on the UCL suffix, found 2026-12-08.)
const FS_LEAGUE_PREFIXES = [
  ["ENGLAND: Premier League", LEAGUES[0]],
  ["SPAIN: LaLiga", LEAGUES[1]],
  ["ITALY: Serie A", LEAGUES[2]],
  ["GERMANY: Bundesliga", LEAGUES[3]],
  ["FRANCE: Ligue 1", LEAGUES[4]],
  ["EUROPE: Champions League", LEAGUES[5]],
  ["EUROPE: Europa League", LEAGUES[6]],
  ["SAUDI ARABIA: Saudi Professional League", LEAGUES[7]],
];

const leagueForFlashscoreHeader = (za) =>
  FS_LEAGUE_PREFIXES.find(([prefix]) => (za || "").startsWith(prefix))?.[1] || null;

const POLL_MS = 30_000;
const FETCH_TIMEOUT_MS = 15_000;

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

// canonical match id -> last known state
const state = new Map();
// source id ("fs:<id>" / "espn:<id>") -> canonical id, learned when both
// sources list the same match in one poll
const alias = new Map();
let started = false;
let polling = false;
let lastSourceMode = "";

// ---------- name normalisation / cross-source matching ----------
const normName = (s) =>
  (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\butd\b/g, "united")
    .replace(/\batl\b/g, "atletico")
    .replace(/\s+/g, " ")
    .trim();

const nameTokens = (s) =>
  new Set(normName(s).split(" ").filter((t) => t.length >= 3 && !["the"].includes(t)));

const tokensOverlap = (a, b) => {
  const tb = nameTokens(b);
  for (const t of nameTokens(a)) if (tb.has(t)) return true;
  return false;
};

// Same match across sources? Same league, kickoff within 15 min, and at
// least one side's team name shares a token (handles "Tottenham" vs
// "Tottenham Hotspur", "Dortmund" vs "Borussia Dortmund", "PSG" vs
// "Paris Saint-Germain" via the opponent matching).
const sameMatch = (a, b) =>
  a.league.code === b.league.code &&
  Math.abs((a.kickoffTs || 0) - (b.kickoffTs || 0)) <= 15 * 60 &&
  (tokensOverlap(a.homeFull, b.homeFull) || tokensOverlap(a.awayFull, b.awayFull));

// ---------- ESPN ----------
// datesParam (YYYYMMDD) pins the scoreboard to one calendar day. Without
// it ESPN uses its own (US) day boundary, which leaks tomorrow's fixtures
// into "today" on Nigerian evenings (seen 2026-12-04).
const fetchLeague = async (league, datesParam = "") => {
  const res = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.code}/scoreboard${datesParam ? `?dates=${datesParam}` : ""}`,
    {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      // ESPN's edge 403s bare fetch clients; browser-like headers pass (verified 2026-12-03)
      headers: { ...BROWSER_HEADERS, Accept: "application/json, text/plain, */*", Referer: "https://www.espn.com/" },
    },
  );
  if (!res.ok) throw new Error(`ESPN ${league.code} HTTP ${res.status}`);
  const data = await res.json();
  return (data.events || []).map((e) => parseMatch(e, league)).filter(Boolean);
};

const parseMatch = (e, league) => {
  const c = e.competitions?.[0];
  if (!c) return null;
  const home = c.competitors?.find((x) => x.homeAway === "home") || c.competitors?.[0];
  const away = c.competitors?.find((x) => x.homeAway === "away") || c.competitors?.[1];
  if (!home || !away) return null;

  const sideOf = (teamId) => (teamId === home.team?.id ? "home" : teamId === away.team?.id ? "away" : "");
  const details = c.details || [];
  const goals = details
    .filter((d) => (d.scoreValue || 0) > 0)
    .map((d) => ({
      teamId: sideOf(d.team?.id),
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
      penalty: /penalty/i.test(d.type?.text || ""),
      ownGoal: /own goal/i.test(d.type?.text || ""),
    }));
  const reds = details
    .filter((d) => d.redCard || /red card|second yellow/i.test(d.type?.text || ""))
    .map((d) => ({
      teamId: sideOf(d.team?.id),
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
    }));
  // Yellow cards (verified 2026-12-04: yellowCard=true, type "Yellow
  // Card"). A second yellow arrives as a red only, never both.
  const yellows = details
    .filter(
      (d) =>
        !d.redCard &&
        !/second yellow/i.test(d.type?.text || "") &&
        (d.yellowCard || /yellow card/i.test(d.type?.text || "")),
    )
    .map((d) => ({
      teamId: sideOf(d.team?.id),
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
    }));
  // Missed/saved penalties: penaltyKick with no score. ESPN's scoreboard
  // details often omit these (verified 2026-12-04: Malen 53' missing),
  // so Flashscore incidents are the main source; this catches the rest.
  const missedPens = details
    .filter((d) => d.penaltyKick && !(d.scoreValue > 0))
    .map((d) => ({
      teamId: sideOf(d.team?.id),
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
      saved: /saved/i.test(d.type?.text || ""),
    }));

  const date = c.date || e.date || "";
  return {
    id: `espn:${e.id}`,
    league,
    home: home.team?.shortDisplayName || home.team?.displayName || "Home",
    away: away.team?.shortDisplayName || away.team?.displayName || "Away",
    homeFull: home.team?.displayName || home.team?.shortDisplayName || "Home",
    awayFull: away.team?.displayName || away.team?.shortDisplayName || "Away",
    homeId: "home",
    awayId: "away",
    homeScore: parseInt(home.score, 10) || 0,
    awayScore: parseInt(away.score, 10) || 0,
    state: c.status?.type?.state || "pre", // pre | in | post
    detail: c.status?.type?.detail || "",
    clock: c.status?.displayClock || "",
    date,
    kickoffTs: date ? Math.floor(new Date(date).getTime() / 1000) : 0,
    goals,
    reds,
    yellows,
    missedPens,
  };
};

// ---------- Flashscore ----------
// Cache-busting headers + timestamp query: Flashscore's CDN (varnish)
// serves a cached snapshot of the main feed with an Age header in the
// minutes (verified 2026-12-04: clocks frozen across polls while ESPN
// advanced). The query does not always defeat the cache, so mergeSources
// also runs a lag guard that trusts ESPN on disagreement. The incidents
// feed (df_sui) stays fresh and remains the scorer source.
const FS_HEADERS = {
  ...BROWSER_HEADERS,
  "x-fsign": "SW9D1eZo",
  Referer: "https://www.flashscore.com/",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};

// Flashscore feed format: records split by ~, fields by ¬, key÷value.
const parseFsRecords = (text) =>
  text.split("~").map((rec) => {
    const f = {};
    for (const part of rec.split("¬")) {
      const i = part.indexOf("÷");
      if (i > 0) f[part.slice(0, i)] = part.slice(i + 1);
    }
    return f;
  });

const fetchFlashscore = async () => {
  const res = await fetch(`https://www.flashscore.com/x/feed/f_1_0_3_en_1?_=${Date.now()}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: FS_HEADERS,
  });
  if (!res.ok) throw new Error(`Flashscore HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes("ZA÷")) throw new Error("Flashscore feed empty/unexpected");

  const matches = [];
  let league = null;
  for (const f of parseFsRecords(text)) {
    if (f.ZA) league = leagueForFlashscoreHeader(f.ZA);
    if (!f.AA || !league) continue;
    const ab = f.AB || "1";
    const state = ab === "3" ? "post" : ab === "2" ? "in" : "pre";
    const minute = f.AC || "";
    const isMinute = /^\d+$/.test(minute);
    const kickoffTs = parseInt(f.AD, 10) || 0;
    matches.push({
      id: `fs:${f.AA}`,
      fsId: f.AA,
      league,
      home: f.AE || "Home",
      away: f.AF || "Away",
      homeFull: f.AE || "Home",
      awayFull: f.AF || "Away",
      homeId: "home",
      awayId: "away",
      homeScore: parseInt(f.AG, 10) || 0,
      awayScore: parseInt(f.AH, 10) || 0,
      redHome: parseInt(f.GRA, 10) || 0,
      redAway: parseInt(f.GRB, 10) || 0,
      state,
      // Non-numeric AC while live is Flashscore's half-time break marker;
      // ESPN enrichment also sets detail="HT" when it sees it.
      detail: state === "in" && minute && !isMinute ? "HT" : "",
      clock: state === "in" && isMinute ? `${minute}'` : "",
      date: kickoffTs ? new Date(kickoffTs * 1000).toISOString() : "",
      kickoffTs,
      goals: [],
      reds: [],
      yellows: [],
      missedPens: [],
      fromFlashscore: true,
    });
  }
  return matches;
};

// Scorer / card names for a Flashscore match, from its incident feed.
// Verified live 2026-12-04 (Toulouse-PSG, Bayern-Paderborn,
// Bologna-Roma, Alaves-Espanyol): IE 3 Goal, IE 4 Own goal, IE 10
// Penalty (scored), IE 11 Penalty missed, IE 1 Yellow Card, IE 2 Red
// Card. IF = player, IB = minute, IA = side (1 home, 2 away),
// INX/IOX = score after the goal. A second yellow arrives as a single
// IE 2 red (Mayulu 56' yellow, 64' red), never as yellow + red.
const parseIncidents = (text) => {
  const goals = [];
  const reds = [];
  const yellows = [];
  const missedPens = [];
  for (const f of parseFsRecords(text)) {
    if (!f.IE) continue;
    const side = f.IA === "1" ? "home" : f.IA === "2" ? "away" : "";
    const label = f.IK || "";
    if (f.IE === "11" || /penalty (missed|saved)/i.test(label)) {
      missedPens.push({
        teamId: side,
        player: f.IF || "",
        minute: f.IB || "",
        saved: /saved/i.test(label),
      });
    } else if (f.IE === "3" || f.IE === "4" || f.IE === "10" || /goal/i.test(label)) {
      // INX/IOX = score after this goal (verified in real payloads
      // 2026-12-04). The incidents feed is fresh even when the main
      // scoreboard feed is a stale CDN snapshot, so this is the
      // authoritative score for the GOAL message (2026-12-05 fix:
      // bot posted "GOAL! Chelsea 0-0 Liverpool" for a 17' scorer).
      const scoreHome = parseInt(f.INX, 10);
      const scoreAway = parseInt(f.IOX, 10);
      goals.push({
        teamId: side,
        player: f.IF || "",
        minute: f.IB || "",
        penalty: f.IE === "10" || /penalty/i.test(label),
        ownGoal: f.IE === "4" || /own goal/i.test(label),
        ...(Number.isFinite(scoreHome) && Number.isFinite(scoreAway)
          ? { scoreHome, scoreAway }
          : {}),
      });
    } else if (f.IE === "2" || /red card|second yellow/i.test(label)) {
      reds.push({ teamId: side, player: f.IF || "", minute: f.IB || "" });
    } else if (f.IE === "1" || /yellow card/i.test(label)) {
      yellows.push({ teamId: side, player: f.IF || "", minute: f.IB || "" });
    }
  }
  return { goals, reds, yellows, missedPens };
};

const fetchIncidents = async (fsId) => {
  const res = await fetch(`https://www.flashscore.com/x/feed/df_sui_1_${fsId}?_=${Date.now()}`, {
    signal: AbortSignal.timeout(10_000),
    headers: FS_HEADERS,
  });
  if (!res.ok) throw new Error(`Flashscore incidents HTTP ${res.status}`);
  return parseIncidents(await res.text());
};

// Pad goal/red lists with nameless placeholders so counts always match the
// scoreboard even if an incident record is missing (seen on some finished
// matches). diffMatch only fires on count growth, so placeholders are safe.
const padToCount = (list, count, make) => {
  const out = [...list];
  while (out.length < count) out.push(make());
  return out.slice(0, Math.max(count, list.length));
};

// ---------- diff / messages ----------
const scoreLine = (m) => `${m.home} *${m.homeScore}-${m.awayScore}* ${m.away}`;

// Minute string ("17'", "45+2'") -> numeric minute, null when unknown.
const minuteNum = (minute) => {
  const s = String(minute || "").replace(/['\s]/g, "");
  const mm = s.match(/^(\d+)\+(\d+)$/);
  if (mm) return parseInt(mm[1], 10) + parseInt(mm[2], 10);
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
};

// Score to show on a GOAL message. The scoreboard (m.homeScore/awayScore)
// comes from Flashscore's main feed, which can be a stale CDN snapshot
// (2026-12-05: fresh 17' scorer posted as "Chelsea 0-0 Liverpool (12')").
// Prefer, in order: the incident's own score-after-goal (INX/IOX, fresh
// feed), then a count of the goals list up to this goal when that count
// is ahead of the scoreboard, else the scoreboard itself.
const goalScoreLine = (m, g, idx) => {
  if (Number.isFinite(g.scoreHome) && Number.isFinite(g.scoreAway)) {
    return `${m.home} *${g.scoreHome}-${g.scoreAway}* ${m.away}`;
  }
  let h = 0;
  let a = 0;
  for (let i = 0; i <= idx && i < m.goals.length; i++) {
    const gg = m.goals[i];
    // Own goals are credited to the other side.
    const side = gg.ownGoal
      ? gg.teamId === "home" ? "away" : gg.teamId === "away" ? "home" : ""
      : gg.teamId;
    if (side === "home") h += 1;
    else if (side === "away") a += 1;
  }
  if (h + a > m.homeScore + m.awayScore) return `${m.home} *${h}-${a}* ${m.away}`;
  return scoreLine(m);
};

// Already-posted event keys carried on the match state (2026-12-05 fix).
// Count-growth slicing alone re-posts events when a list shrinks on a
// source flip (Flashscore incidents <-> ESPN) and later regrows: the
// same yellow was sliced and posted again. diffMatch records every
// event key it has seen on m._seenEvents, and pollOnce stores m, so the
// memory survives list shrink/regrow across polls.
const EVENT_TYPES = ["goals", "reds", "yellows", "missedPens"];
const seenKeysOf = (match, type) => {
  const keys = new Set(match?._seenEvents?.[type] || []);
  for (const e of match?.[type] || []) keys.add(eventKey(e));
  return keys;
};
const recordSeenKeys = (prev, m) => {
  const seen = {};
  for (const type of EVENT_TYPES) {
    seen[type] = seenKeysOf(prev, type);
    for (const e of m[type] || []) seen[type].add(eventKey(e));
  }
  m._seenEvents = seen;
};

// Compare previous vs current match state; return update messages (strings).
const diffMatch = (prev, m) => {
  const msgs = [];
  if (!prev) {
    recordSeenKeys(null, m); // first sighting: seed silently, never flood
    return msgs;
  }
  const prevSeen = {};
  for (const type of EVENT_TYPES) prevSeen[type] = seenKeysOf(prev, type);

  if (prev.state === "pre" && m.state === "in") {
    msgs.push(`🔴 *LIVE*: ${m.league.flag} ${m.league.name}\n${m.home} vs ${m.away}`);
  }

  // Goals: use the details list so scorer + minute are right even if 2 goals
  // landed between polls. Count growth stays the gate (scoreboard-anchored
  // via padToCount, placeholders included), with a seen-key filter so a
  // goal that returns after a source-flip shrink never re-posts.
  if (m.goals.length > prev.goals.length) {
    const start = prev.goals.length;
    m.goals.slice(start).forEach((g, i) => {
      if (g.player && prevSeen.goals.has(eventKey(g))) return;
      const scorer = g.player ? `\n${g.player}${g.minute ? ` (${g.minute})` : ""}${g.penalty ? ", penalty" : ""}${g.ownGoal ? ", own goal" : ""}` : "";
      // Drop the scoreboard clock when it is behind the scorer minute:
      // a stale main-feed clock next to a fresh scorer reads as a bug.
      const clockMin = clockMinutes(m);
      const goalMin = minuteNum(g.minute);
      const clockPart = m.clock && (clockMin == null || goalMin == null || clockMin >= goalMin) ? ` (${m.clock})` : "";
      msgs.push(`⚽ *GOAL!* ${goalScoreLine(m, g, start + i)}${clockPart}${scorer}\n${m.league.flag} ${m.league.name}`);
    });
  } else if (m.homeScore + m.awayScore < prev.homeScore + prev.awayScore) {
    msgs.push(`❌ *Goal disallowed!* ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  // Stale-event guard: an event whose minute is far behind the match
  // clock is an old incident surfacing late (source flip, restart seed
  // mismatch), not news. Never post it; recordSeenKeys still marks it
  // seen so it stays buried. 12 minutes of slack covers late feeds.
  const clockNow = clockMinutes(m);
  const isStale = (e) => {
    const em = minuteNum(e.minute);
    return clockNow != null && em != null && em < clockNow - 12;
  };

  const newReds = m.reds
    .slice(prev.reds.length)
    .filter((r) => !(r.player && prevSeen.reds.has(eventKey(r))) && !isStale(r));
  if (newReds.length) {
    for (const r of newReds) {
      const teamName = r.teamId === m.homeId ? m.home : r.teamId === m.awayId ? m.away : "";
      msgs.push(`🟥 *Red card!* ${teamName}${r.player ? ` - ${r.player}` : ""}${r.minute ? ` (${r.minute})` : ""}\n${scoreLine(m)}`);
    }
  }

  // Yellow cards: key-based dedupe, not list length. The yellows list
  // has no scoreboard total anchoring it, so it shrinks/regrows when
  // the source flips between Flashscore incidents and ESPN; any yellow
  // whose key was already seen (posted or seeded) never posts again.
  // A second yellow must post as red only: skip any yellow matching a
  // red on the current list (same player and minute).
  const curYellows = m.yellows || [];
  {
    const postedNow = new Set();
    for (const y of curYellows) {
      const key = eventKey(y);
      if (prevSeen.yellows.has(key) || postedNow.has(key)) continue;
      if (isStale(y)) continue;
      postedNow.add(key);
      const isSecondYellow = (m.reds || []).some((r) => eventKey(r) === key);
      if (isSecondYellow) continue;
      const teamName = y.teamId === m.homeId ? m.home : y.teamId === m.awayId ? m.away : "";
      msgs.push(`🟨 *Yellow card!* ${teamName}${y.player ? ` - ${y.player}` : ""}${y.minute ? ` (${y.minute})` : ""}\n${scoreLine(m)}`);
    }
  }

  // Missed/saved penalties: same key-based dedupe as yellows (also no
  // scoreboard anchor). Scored penalties already post as goals with
  // the penalty tag, and never appear in missedPens.
  const curMissed = m.missedPens || [];
  {
    const postedNow = new Set();
    for (const p of curMissed) {
      const key = eventKey(p);
      if (prevSeen.missedPens.has(key) || postedNow.has(key)) continue;
      if (isStale(p)) continue;
      postedNow.add(key);
      const teamName = p.teamId === m.homeId ? m.home : p.teamId === m.awayId ? m.away : "";
      const label = p.saved ? "Penalty saved!" : "Penalty missed!";
      msgs.push(`❌ *${label}* ${teamName}${p.player ? ` - ${p.player}` : ""}${p.minute ? ` (${p.minute})` : ""}\n${scoreLine(m)}`);
    }
  }

  if (m.state === "in" && m.detail === "HT" && prev.detail !== "HT") {
    msgs.push(`⏸ *Half time*: ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  if (prev.state !== "post" && m.state === "post") {
    msgs.push(`🏁 *Full time*: ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  recordSeenKeys(prev, m);
  return msgs;
};

const enabledGroups = async () => {
  try {
    const docs = await group.find({ isLiveScoreOn: true }, { projection: { _id: 1 } }).toArray();
    // Groups proven dead by the send guard (bot removed, or
    // announcement-only without admin) are skipped for this run.
    return docs.map((d) => d._id).filter((jid) => !isDeadGroup(jid));
  } catch (err) {
    console.error("[liveScores] group lookup error:", err.message);
    return [];
  }
};

// ---------- merge Flashscore (primary) + ESPN (enrichment/fallback) ----------
// Match clock in minutes for cross-source comparison. "45'+3'" counts as
// 48, half time as 45, full time as 90. Returns null when unknown.
const clockMinutes = (m) => {
  if (!m) return null;
  if (m.state === "post") return 90;
  if (m.detail === "HT") return 45;
  const c = (m.clock || "").replace(/'/g, "").trim();
  const mm = c.match(/^(\d+)\+(\d+)$/);
  if (mm) return parseInt(mm[1], 10) + parseInt(mm[2], 10);
  const n = parseInt(c, 10);
  return Number.isFinite(n) ? n : null;
};

// Lag guard (2026-12-04): Flashscore's main feed can be a stale CDN
// snapshot (frozen clocks, missing goals) while ESPN stays fresh. When
// the two disagree on score, state, or clock by more than 5 minutes,
// trust ESPN for score/clock/state and keep Flashscore only for scorer
// incidents (its df_sui feed stays fresh). Disagreements are logged once
// per signature so the journal shows the fault without 30s spam.
const lagLogSeen = new Set();
const applyLagGuard = (fm, em) => {
  const fsMin = clockMinutes(fm);
  const esMin = clockMinutes(em);
  const scoreDiff = fm.homeScore !== em.homeScore || fm.awayScore !== em.awayScore;
  const stateDiff = fm.state !== em.state;
  const clockDiff = fsMin != null && esMin != null && Math.abs(fsMin - esMin) > 5;
  if (!scoreDiff && !stateDiff && !clockDiff) return false;
  // Signature excludes clocks so a persistently stale feed logs once per
  // score/state combination instead of once per poll.
  const sig = `${fm.id}|${fm.homeScore}-${fm.awayScore}|${em.homeScore}-${em.awayScore}|${fm.state}|${em.state}`;
  if (!lagLogSeen.has(sig)) {
    lagLogSeen.add(sig);
    if (lagLogSeen.size > 500) lagLogSeen.clear();
    console.log(
      `[liveScores] source disagreement ${fm.home} vs ${fm.away}: Flashscore ${fm.homeScore}-${fm.awayScore} ${fm.state} clock=${fm.clock || "?"} vs ESPN ${em.homeScore}-${em.awayScore} ${em.state} clock=${em.clock || "?"}; trusting ESPN`,
    );
  }
  fm.homeScore = em.homeScore;
  fm.awayScore = em.awayScore;
  fm.state = em.state;
  fm.clock = em.clock;
  fm.detail = em.detail;
  fm.trustedEspn = true;
  return true;
};

const mergeSources = (fsMatches, espnMatches) => {
  const merged = [];
  const usedEspn = new Set();

  for (const fm of fsMatches) {
    const em = espnMatches.find((e) => !usedEspn.has(e.id) && sameMatch(fm, e));
    if (em) {
      usedEspn.add(em.id);
      alias.set(em.id, fm.id);
      alias.set(fm.id, fm.id);
      fm.espnGoals = em.goals;
      fm.espnReds = em.reds;
      fm.espnYellows = em.yellows || [];
      fm.espnMissedPens = em.missedPens || [];
      if (em.homeFull && em.homeFull.length > fm.homeFull.length) fm.homeFull = em.homeFull;
      if (em.awayFull && em.awayFull.length > fm.awayFull.length) fm.awayFull = em.awayFull;
      // Lag guard before the HT enrichment below: copying ESPN's HT flag
      // first would mask a stale Flashscore clock in clockMinutes.
      applyLagGuard(fm, em);
      // ESPN enrichment: half-time flag
      if (em.detail === "HT") fm.detail = "HT";
    }
    merged.push(fm);
  }

  for (const em of espnMatches) {
    if (usedEspn.has(em.id)) continue;
    // Adopt the canonical id if this ESPN match was paired with a
    // Flashscore match before (Flashscore gap mid-game must not duplicate).
    let canonical = alias.get(em.id);
    if (!canonical) {
      for (const [id, prev] of state) {
        if (sameMatch(em, prev)) { canonical = id; break; }
      }
    }
    if (canonical) em.id = canonical;
    merged.push(em);
  }
  return merged;
};

// Fill goals/reds/yellows/missedPens for a Flashscore match from its
// incident feed, with ESPN lists as fallback and for borrowed names.
// Yellow and missed-penalty counts have no scoreboard total to compare
// against, so live matches fetch incidents every poll (the feed is
// small); finished matches keep the previous lists.
// Dedupe key: side + normalized minute + surname, so Flashscore
// "Mayulu S." / "45+2'" and ESPN "Senny Mayulu" / "45'+2'" count as
// the same event and never double-post. Flashscore names are
// "Surname I." (surname first, initial last), ESPN names are full
// "First Surname": when the last token is a single-letter initial,
// the surname is the first token.
const eventKey = (g) => {
  const parts = (g.player || "")
    .replace(/\./g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  const surname =
    parts.length > 1 && parts[parts.length - 1].length === 1
      ? parts[0]
      : parts[parts.length - 1] || "";
  const minute = String(g.minute || "").replace(/['\s]/g, "");
  return `${g.teamId || ""}|${minute}|${surname}`;
};

const borrowMissing = (list, espnList, cap = Infinity) => {
  if (!espnList?.length) return list;
  const have = new Set(list.map(eventKey));
  const out = [...list];
  for (const g of espnList) {
    if (out.length >= cap) break;
    if (!have.has(eventKey(g))) out.push(g);
  }
  return out;
};

// The incidents feed is fresh even when the main scoreboard feed is a
// stale CDN snapshot, so when the goals list proves a higher score
// than the scoreboard shows, trust the goals list (2026-12-05: a 17'
// scorer was posted as 0-0). Never lowers the score: a disallowed
// goal is handled by the scoreboard total dropping in diffMatch.
const bumpScoreFromGoals = (m) => {
  const lastScored = [...(m.goals || [])]
    .reverse()
    .find((g) => Number.isFinite(g.scoreHome) && Number.isFinite(g.scoreAway));
  if (lastScored && lastScored.scoreHome + lastScored.scoreAway > m.homeScore + m.awayScore) {
    m.homeScore = lastScored.scoreHome;
    m.awayScore = lastScored.scoreAway;
    return;
  }
  let h = 0;
  let a = 0;
  for (const g of m.goals || []) {
    if (!g.player && !g.teamId) continue; // nameless placeholder
    const side = g.ownGoal
      ? g.teamId === "home" ? "away" : g.teamId === "away" ? "home" : ""
      : g.teamId;
    if (side === "home") h += 1;
    else if (side === "away") a += 1;
  }
  if (h + a > m.homeScore + m.awayScore) {
    m.homeScore = h;
    m.awayScore = a;
  }
};

const enrichFlashscoreMatch = async (m, prev) => {
  const totalGoals = m.homeScore + m.awayScore;
  const totalReds = (m.redHome || 0) + (m.redAway || 0);
  if (!prev) {
    // First sighting: seed silently so old events never flood on restart.
    // For a match already live, seed from Flashscore incidents too: the
    // ESPN-only seed uses different event keys (minute formats, missing
    // names), so the first Flashscore poll after a restart made every
    // old yellow look new and spammed groups (seen 2026-12-05 14:41).
    m.goals = padToCount(m.espnGoals || [], totalGoals, () => ({ teamId: "", player: "", minute: "" }));
    m.reds = padToCount(m.espnReds || [], totalReds, () => ({ teamId: "", player: "", minute: "" }));
    m.yellows = m.espnYellows || [];
    m.missedPens = m.espnMissedPens || [];
    if (m.state === "in" && m.fsId) {
      try {
        const incidents = await fetchIncidents(m.fsId);
        if (incidents) {
          m.yellows = borrowMissing(incidents.yellows, m.espnYellows);
          m.missedPens = borrowMissing(incidents.missedPens, m.espnMissedPens);
          m.reds = borrowMissing(incidents.reds, m.espnReds, Math.max(totalReds, incidents.reds.length));
        }
      } catch (err) {
        console.error("[liveScores] seed incidents fetch failed:", err.message);
      }
    }
    bumpScoreFromGoals(m);
    return;
  }
  if (m.state === "pre") {
    m.goals = prev.goals;
    m.reds = prev.reds;
    m.yellows = prev.yellows || [];
    m.missedPens = prev.missedPens || [];
    return;
  }
  if (m.state === "post" && prev.state === "post") {
    // Already finished in an earlier poll (or first seen finished after
    // a restart): keep the seeded lists. Fetching incidents here would
    // make last night's cards look "new" against the ESPN-only seed and
    // flood groups the next morning.
    m.goals = prev.goals;
    m.reds = prev.reds;
    m.yellows = prev.yellows || [];
    m.missedPens = prev.missedPens || [];
    return;
  }
  let incidents = null;
  try {
    incidents = await fetchIncidents(m.fsId);
  } catch (err) {
    console.error("[liveScores] incidents fetch failed:", err.message);
  }
  if (incidents) {
    m.goals = borrowMissing(incidents.goals, m.espnGoals, Math.max(totalGoals, incidents.goals.length));
    m.reds = borrowMissing(incidents.reds, m.espnReds, Math.max(totalReds, incidents.reds.length));
    m.yellows = borrowMissing(incidents.yellows, m.espnYellows);
    m.missedPens = borrowMissing(incidents.missedPens, m.espnMissedPens);
  } else if (m.espnGoals) {
    m.goals = m.espnGoals;
    m.reds = m.espnReds || [];
    m.yellows = m.espnYellows || [];
    m.missedPens = m.espnMissedPens || [];
  } else {
    m.goals = prev.goals;
    m.reds = prev.reds;
    m.yellows = prev.yellows || [];
    m.missedPens = prev.missedPens || [];
  }
  // Pad goal/red counts to the scoreboard so a dropped incident record
  // can never hide a goal or red from diffMatch.
  m.goals = padToCount(m.goals, totalGoals, () => ({ teamId: "", player: "", minute: m.clock || "" }));
  m.reds = padToCount(m.reds, totalReds, () => ({ teamId: "", player: "", minute: m.clock || "" }));
  // Fresh incidents can be ahead of a stale scoreboard snapshot: let
  // the goals list correct the score (never lowers it).
  bumpScoreFromGoals(m);
};

// ---------- highlights (Alphabolt, 2026-12-03) ----------
// Per-goal video files are not available free, so after full time the bot hunts
// for the official highlights on YouTube and posts the link to the group, so
// nobody has to go searching for it themselves.
const HIGHLIGHT_FIRST_TRY_MS = 20 * 60_000; // official highlights land ~30-120 min after FT
const HIGHLIGHT_RETRY_MS = 30 * 60_000;
const HIGHLIGHT_MAX_TRIES = 5;
const HIGHLIGHT_CHECK_MS = 5 * 60_000;
// Official sources only (Alphabolt, 2026-12-06: highlights links were fake
// clickbait channels; take them from the actual team YouTube pages, e.g.
// Arsenal or Spurs, or the league's own channel). Anything else is rejected
// even if it means no link: a fake highlights video is worse than none.
const OFFICIAL_LEAGUE_CHANNELS = [
  "premier league", "laliga", "serie a", "bundesliga", "ligue 1",
  "champions league", "europa league", "saudi pro league",
];
// Normalized team name -> extra acceptable official channel names.
const CLUB_CHANNEL_ALIASES = {
  "manchester city": ["man city"],
  "manchester united": ["man utd", "manchester united tv"],
  "tottenham hotspur": ["spurs", "tottenham"],
  "wolverhampton wanderers": ["wolves"],
  "paris saint germain": ["psg", "paris sg"],
  "atletico madrid": ["atletico de madrid"],
  "inter": ["inter milan", "fc internazionale milano"],
  "milan": ["ac milan"],
  "bayern munich": ["fc bayern munchen", "fc bayern", "bayern"],
  "borussia dortmund": ["bvb", "bvb 09"],
  "real madrid": ["real madrid cf"],
  "barcelona": ["fc barcelona", "barca"],
  "newcastle united": ["newcastle"],
  "west ham united": ["west ham"],
  "brighton and hove albion": ["brighton"],
  "leeds united": ["leeds"],
  "aston villa": ["avfc"],
  "rb leipzig": ["rasenballsport leipzig"],
  "bayer leverkusen": ["bayer 04 leverkusen", "leverkusen"],
  "olympique marseille": ["marseille", "om"],
  "olympique lyonnais": ["lyon", "ol"],
  "as monaco": ["monaco"],
  "real sociedad": ["real sociedad de futbol"],
  "athletic club": ["athletic bilbao"],
  "ssc napoli": ["napoli"],
  "as roma": ["roma"],
  "ss lazio": ["lazio"],
  // Saudi Pro League clubs (added 2026-12-08): YouTube channels carry
  // the "Saudi FC" suffix, e.g. "Al Hilal Saudi FC" -> "al hilal saudi".
  "al hilal": ["al hilal saudi", "al hilal sfc"],
  "al nassr": ["al nassr fc", "alnassr"],
  "al ittihad": ["al ittihad fc", "ittihad fc"],
  "al ahli": ["al ahli saudi", "al ahli saudi fc"],
  "al qadsiah": ["al qadsiah fc"],
};

const stripChannelName = (name) =>
  normName(name)
    .replace(/\b(official|football club|fc|tv|channel)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const acceptableChannelNames = (match) => {
  const names = new Set();
  for (const full of [match.homeFull, match.awayFull, match.home, match.away]) {
    const n = stripChannelName(full || "");
    if (!n) continue;
    names.add(n);
    for (const alias of CLUB_CHANNEL_ALIASES[n] || []) names.add(stripChannelName(alias));
    // "manchester city" also accepts the bare city/club token pair endings
    const toks = n.split(" ");
    if (toks.length > 1) names.add(toks.slice(-1)[0]);
  }
  return names;
};

// 0 = official club channel of either team, 1 = official league channel,
// -1 = not official (rejected).
// Kept for findGoalClip (no longer used by the goal flow since the
// YouTube fallback was removed 2026-12-06): first title carrying the
// score wins, else the first video.
const pickBestVideo = (pool, hasScore) => pool.find(hasScore) || pool[0] || null;

const officialTier = (v, match) => {
  const name = stripChannelName(v.author?.name || "");
  if (!name) return -1;
  if (acceptableChannelNames(match).has(name)) return 0;
  if (OFFICIAL_LEAGUE_CHANNELS.some((ch) => name === ch || name.includes(ch))) return 1;
  return -1;
};

// canonical id -> { match, tries, nextTryAt }
const pendingHighlights = new Map();
let checkingHighlights = false;

const titleHasTeam = (title, full, short) =>
  title.includes((full || "").toLowerCase()) ||
  title.includes(normName(full)) ||
  title.includes((short || "").toLowerCase());

// yt-search "ago" strings look like "5m ago", "11h ago", "3 days ago", ...
const parseAgoMinutes = (ago) => {
  const s = (ago || "").toLowerCase();
  if (/just now/.test(s)) return 0;
  const num = (re) => {
    const m = s.match(re);
    return m ? parseInt(m[1], 10) : null;
  };
  let n;
  if ((n = num(/(\d+)\s*(?:y|year)/)) != null) return n * 525600;
  if ((n = num(/(\d+)\s*(?:mo|month)/)) != null) return n * 43200;
  if ((n = num(/(\d+)\s*(?:w|week)/)) != null) return n * 10080;
  if ((n = num(/(\d+)\s*(?:d|day)/)) != null) return n * 1440;
  if ((n = num(/(\d+)\s*(?:h|hour)/)) != null) return n * 60;
  if ((n = num(/(\d+)\s*(?:m|min)/)) != null) return n;
  return Infinity;
};

// YouTube search via the public results page (ytInitialData JSON), using
// Bun fetch. The yt-search package uses Node's https module, which breaks
// through this machine's egress proxy inside the bot service
// (SSL WRONG_VERSION_NUMBER — found 2026-12-03 when -highlights failed in
// production while standalone tests passed). Bun fetch works, so search
// goes through it. Returns yt-search-shaped results.
const parseLengthSeconds = (text) => {
  const parts = (text || "").split(":").map((p) => parseInt(p, 10));
  if (!parts.length || parts.some(Number.isNaN)) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
};

const searchYouTube = async (query) => {
  const res = await fetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US`,
    {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { ...BROWSER_HEADERS, Accept: "text/html,application/xhtml+xml" },
    },
  );
  if (!res.ok) throw new Error(`YouTube search HTTP ${res.status}`);
  const html = await res.text();
  const marker = "var ytInitialData = ";
  const start = html.indexOf(marker);
  if (start < 0) throw new Error("YouTube search: ytInitialData not found");
  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf(";</script>", jsonStart);
  const data = JSON.parse(html.slice(jsonStart, jsonEnd));

  const videos = [];
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents || [];
  for (const section of sections) {
    for (const item of section?.itemSectionRenderer?.contents || []) {
      const v = item?.videoRenderer;
      if (!v?.videoId) continue;
      videos.push({
        type: "video",
        videoId: v.videoId,
        title: (v.title?.runs || []).map((r) => r.text).join(""),
        url: `https://youtube.com/watch?v=${v.videoId}`,
        author: { name: (v.ownerText?.runs || []).map((r) => r.text).join("") },
        duration: { seconds: parseLengthSeconds(v.lengthText?.simpleText) },
        ago: v.publishedTimeText?.simpleText || "",
      });
    }
  }
  return { videos };
};

const findHighlights = async (match) => {
  const queries = [
    `${match.homeFull} vs ${match.awayFull} highlights`,
    `${match.homeFull} ${match.awayFull} highlights`,
  ];
  for (const query of queries) {
    const r = await searchYouTube(query);
    const videos = (r.videos || r.all || []).filter((v) => v.type === "video" || v.videoId);
    // Must be a highlights video about THIS match: both teams named in the title.
    // Youth/reserve/women's uploads from the same official channels are a
    // different match and are rejected (seen live 2026-12-06: Newcastle
    // United channel's "U21 PL2 Highlights" for a senior fixture).
    const usable = videos.filter((v) => {
      const title = (v.title || "").toLowerCase();
      const secs = v.duration?.seconds || 0;
      return (
        title.includes("highlight") &&
        !/\b(u21|u18|u23|pl2|academy|women|wsl|reserves?|youth|under[- ]?\d+)\b/.test(title) &&
        secs >= 120 &&
        secs <= 1800 &&
        titleHasTeam(title, match.homeFull, match.home) &&
        titleHasTeam(title, match.awayFull, match.away)
      );
    });
    if (!usable.length) continue;
    // Official club/league channels only (2026-12-06): random uploaders
    // posting fake "highlights" are rejected outright.
    const official = usable.filter((v) => officialTier(v, match) >= 0);
    if (!official.length) continue;
    // When the final score is known, a title carrying a DIFFERENT score is
    // a different meeting of the same teams (seen live 2026-12-06: an old
    // FA Cup derby video picked for today's league match). Reject those.
    const hasScores = match.homeScore !== "" && match.homeScore != null;
    const scoreOk = (v) => {
      if (!hasScores) return true;
      const m = (v.title || "").match(/\b(\d{1,2})\s*[-–]\s*(\d{1,2})\b/);
      if (!m) return true; // no score in title: cannot disprove
      const [a, b] = [parseInt(m[1], 10), parseInt(m[2], 10)];
      return (a === match.homeScore && b === match.awayScore) || (a === match.awayScore && b === match.homeScore);
    };
    const scored = official.filter(scoreOk);
    if (!scored.length) continue;
    // Only recent uploads: an old meeting of the same teams must never be
    // posted. If nothing official is up yet, return null and let the
    // retry schedule check again later.
    const pool = scored.filter((v) => parseAgoMinutes(v.ago) <= 10080); // 7 days
    if (!pool.length) continue;
    const scoreStrs = hasScores
      ? [`${match.homeScore}-${match.awayScore}`, `${match.homeScore} - ${match.awayScore}`]
      : [];
    const hasScore = (v) => scoreStrs.some((s) => (v.title || "").includes(s));
    // Club channels first, then the league's own channel; within a tier,
    // prefer titles carrying the final score.
    for (const tier of [0, 1]) {
      const inTier = pool.filter((v) => officialTier(v, match) === tier);
      if (inTier.length) return inTier.find(hasScore) || inTier[0];
    }
    return null;
  }
  return null;
};

const checkHighlights = async () => {
  if (checkingHighlights || !pendingHighlights.size) return;
  checkingHighlights = true;
  try {
    const now = Date.now();
    for (const [id, job] of [...pendingHighlights]) {
      if (now < job.nextTryAt) continue;
      let video = null;
      try {
        video = await findHighlights(job.match);
      } catch (err) {
        console.error("[liveScores] highlights search failed:", err.message);
      }
      if (video) {
        pendingHighlights.delete(id);
        const sock = getSock();
        if (!sock?.user) continue;
        const groups = await enabledGroups();
        const text = `🎬 *Highlights*: ${scoreLine(job.match)}\n${video.url}`;
        for (const jid of groups) {
          await guardedSend(sock, "liveScores highlights", jid, { text });
        }
        console.log(`[liveScores] highlights posted for ${job.match.home} vs ${job.match.away}`);
      } else {
        job.tries += 1;
        if (job.tries >= HIGHLIGHT_MAX_TRIES) pendingHighlights.delete(id);
        else job.nextTryAt = now + HIGHLIGHT_RETRY_MS;
      }
    }
  } finally {
    checkingHighlights = false;
  }
};

// ---------- in-game goal clips (Alphabolt, 2026-12-03, Telegram 2026-12-04) ----------
// Primary source since 2026-12-04: public Telegram goal channels (see
// telegramGoals.js). The bot downloads the real video FILE and sends it to
// the group, because YouTube search results are often fake. YouTube stays
// only as a last resort after the Telegram tries are exhausted, still
// posting a link with its strict filters. X blocks bots completely (no free
// API; Nitter mirrors dead, tested), so X is not used.
const CLIP_FIRST_TRY_MS = 90_000;
const CLIP_RETRY_MS = 2 * 60_000;
const CLIP_MAX_TRIES = 10;
const CLIP_CHECK_MS = 60_000;

// huntId -> { match, goal, tries, nextTryAt }
const pendingClips = new Map();
let checkingClips = false;
let clipSeq = 0;

// Pending hunts survive restarts (2026-12-05): they used to live only in
// memory, so a mid-hunt restart lost the hunt and the startup baseline
// then marked the goal post seen, permanently unmatchable. Persisted to
// data/pending-clips.json (same pattern as footballNews seen-set) with a
// slim match copy: everything checkClips needs, nothing else.
const PENDING_CLIPS_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "pending-clips.json",
);
const CLIP_HUNT_WINDOW_MS = 40 * 60_000;

const slimMatch = (m) => ({
  id: m.id,
  home: m.home,
  away: m.away,
  homeFull: m.homeFull,
  awayFull: m.awayFull,
  homeId: m.homeId,
  awayId: m.awayId,
  homeScore: m.homeScore,
  awayScore: m.awayScore,
  league: m.league,
});

const savePendingClips = () => {
  try {
    const jobs = [...pendingClips.entries()].map(([id, job]) => ({
      id,
      match: slimMatch(job.match),
      goal: job.goal,
      tries: job.tries,
      nextTryAt: job.nextTryAt,
      goalTimeMs: job.goalTimeMs,
      scoreHome: job.scoreHome,
      scoreAway: job.scoreAway,
    }));
    fs.mkdirSync(path.dirname(PENDING_CLIPS_FILE), { recursive: true });
    fs.writeFileSync(PENDING_CLIPS_FILE, JSON.stringify(jobs));
  } catch (err) {
    console.error("[liveScores] pending clips save failed:", err.message);
  }
};

const loadPendingClips = () => {
  try {
    if (!fs.existsSync(PENDING_CLIPS_FILE)) return;
    const jobs = JSON.parse(fs.readFileSync(PENDING_CLIPS_FILE, "utf8"));
    const now = Date.now();
    for (const job of Array.isArray(jobs) ? jobs : []) {
      if (!job?.id || !job.match || !job.goal) continue;
      if (now - (job.goalTimeMs || 0) > CLIP_HUNT_WINDOW_MS) continue; // goal too old
      if ((job.tries || 0) >= CLIP_MAX_TRIES) continue;
      pendingClips.set(job.id, job);
      const seq = parseInt(String(job.id).replace(/\D/g, ""), 10);
      if (Number.isFinite(seq) && seq > clipSeq) clipSeq = seq;
    }
    if (pendingClips.size) {
      console.log(`[liveScores] restored ${pendingClips.size} pending goal-video hunts`);
    }
    savePendingClips(); // rewrite without the dropped hunts
  } catch (err) {
    console.error("[liveScores] pending clips load failed:", err.message);
  }
};

// Score immediately after the goal at goals[idx], for the Telegram hunt
// snapshot. The hunt must carry the post-goal score (2026-12-05: the
// Caicedo hunt was queued with a stale 0-0 from the frozen main feed).
// Prefer the incident's own score-after-goal (INX/IOX), then a count of
// the goals list up to this goal when every counted goal has a side,
// else the (already bumped) scoreboard.
const scoreAfterGoal = (m, idx) => {
  const g = m.goals[idx];
  if (Number.isFinite(g?.scoreHome) && Number.isFinite(g?.scoreAway)) {
    return { home: g.scoreHome, away: g.scoreAway };
  }
  let h = 0;
  let a = 0;
  let complete = true;
  for (let i = 0; i <= idx && i < m.goals.length; i++) {
    const gg = m.goals[i];
    const side = gg.ownGoal
      ? gg.teamId === "home" ? "away" : gg.teamId === "away" ? "home" : ""
      : gg.teamId;
    if (side === "home") h += 1;
    else if (side === "away") a += 1;
    else complete = false;
  }
  if (complete && h + a === idx + 1) return { home: h, away: a };
  return { home: m.homeScore, away: m.awayScore };
};

const scorerTokens = (player) => {
  const parts = (player || "").replace(/\./g, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  return [...new Set([parts[0].toLowerCase(), parts[parts.length - 1].toLowerCase()])].filter(
    (t) => t.length >= 3,
  );
};

const findGoalClip = async (match, goal, maxAgeMin = 180) => {
  const surname = scorerTokens(goal.player);
  const queries = [
    goal.player ? `${goal.player.replace(/\./g, "")} goal ${match.homeFull} vs ${match.awayFull}` : "",
    `${match.homeFull} vs ${match.awayFull} goal`,
  ].filter(Boolean);
  for (const query of queries) {
    const r = await searchYouTube(query);
    const videos = (r.videos || r.all || []).filter((v) => v.type === "video" || v.videoId);
    const usable = videos.filter((v) => {
      const title = (v.title || "").toLowerCase();
      const secs = v.duration?.seconds || 0;
      if (secs < 15 || secs > 600) return false; // clips, not full highlights
      if (parseAgoMinutes(v.ago) > maxAgeMin) return false; // must be fresh
      const hasScorer = surname.some((t) => title.includes(t));
      const hasTeams =
        titleHasTeam(title, match.homeFull, match.home) && titleHasTeam(title, match.awayFull, match.away);
      return hasScorer || (hasTeams && title.includes("goal"));
    });
    if (!usable.length) continue;
    return pickBestVideo(usable, () => false);
  }
  return null;
};

const checkClips = async () => {
  if (checkingClips || !pendingClips.size) return;
  checkingClips = true;
  try {
    const now = Date.now();
    for (const [id, job] of [...pendingClips]) {
      if (now < job.nextTryAt) continue;
      const scoreSnapshot = { home: job.scoreHome, away: job.scoreAway };

      // Telegram first: download the real video file and send the file.
      let sent = false;
      try {
        const post = await findTelegramGoalVideo(job.match, job.goal, job.goalTimeMs, scoreSnapshot);
        if (post) {
          if (telegramDryRun()) {
            console.log(`[liveScores] telegram goal dry run: ${post.key} for ${job.match.home} vs ${job.match.away}`);
            await markTelegramSeen(post, { dryRun: true });
            pendingClips.delete(id);
            continue;
          }
          const sock = getSock();
          if (sock?.user) {
            const { filePath } = await downloadAndPrepare(post);
            try {
              const groups = await enabledGroups();
              const buffer = fs.readFileSync(filePath);
              const caption = goalCaption(job.match, job.goal, post, scoreSnapshot);
              let delivered = 0;
              for (const jid of groups) {
                if (await guardedSend(sock, "liveScores telegram goal", jid, { video: buffer, mimetype: "video/mp4", caption })) delivered += 1;
              }
              if (delivered > 0) {
                await markTelegramSeen(post, { usedFor: `${job.match.home} vs ${job.match.away}` });
                sent = true;
                console.log(`[liveScores] telegram goal video posted for ${job.match.home} vs ${job.match.away} from ${post.key} to ${delivered}/${groups.length} groups`);
              } else {
                // Every group send failed (e.g. transient 500s right after a
                // reconnect). Keep the post unseen and the hunt alive so the
                // video is retried instead of lost.
                console.error(`[liveScores] telegram goal video for ${job.match.home} vs ${job.match.away} delivered to 0/${groups.length} groups, will retry`);
              }
            } finally {
              try { fs.unlinkSync(filePath); } catch {}
            }
          }
        }
      } catch (err) {
        console.error("[liveScores] telegram goal failed:", err.message);
      }
      if (sent) {
        pendingClips.delete(id);
        continue;
      }

      job.tries += 1;
      if (job.tries >= CLIP_MAX_TRIES) {
        // No YouTube link fallback (Alphabolt, 2026-12-06: "remove those
        // stupid YouTube links, send goal videos"). If no Telegram video
        // matched after all retries, the hunt ends quietly; the goal text
        // update already went out.
        console.log(`[liveScores] no telegram goal video found for ${job.match.home} vs ${job.match.away} after ${job.tries} tries, giving up (no youtube fallback)`);
        pendingClips.delete(id);
      } else {
        job.nextTryAt = now + CLIP_RETRY_MS;
      }
    }
  } finally {
    checkingClips = false;
    savePendingClips();
  }
};

// ---------- polling ----------
const pollOnce = async () => {
  if (polling) return;
  polling = true;
  try {
    let fsMatches = [];
    let fsOk = false;
    try {
      fsMatches = await fetchFlashscore();
      fsOk = true;
    } catch (err) {
      console.error("[liveScores] Flashscore fetch failed:", err.message);
    }

    // All 5 leagues in parallel so one slow league cannot delay the poll.
    const espnMatches = [];
    const espnResults = await Promise.allSettled(LEAGUES.map((league) => fetchLeague(league)));
    espnResults.forEach((r, i) => {
      if (r.status === "fulfilled") espnMatches.push(...r.value);
      else console.error(`[liveScores] ESPN fetch ${LEAGUES[i].code} failed:`, r.reason?.message || r.reason);
    });

    const mode = fsOk ? "flashscore+espn" : "espn-only";
    if (mode !== lastSourceMode) {
      console.log(`[liveScores] source mode: ${mode}`);
      lastSourceMode = mode;
    }

    const all = fsOk ? mergeSources(fsMatches, espnMatches) : espnMatches;
    if (!all.length) return;

    const updates = [];
    const seen = new Set();
    for (const m of all) {
      seen.add(m.id);
      const prev = state.get(m.id);
      if (m.fromFlashscore) await enrichFlashscoreMatch(m, prev);
      updates.push(...diffMatch(prev, m));
      // New goal(s): start hunting the goal video (Telegram first, YouTube last).
      // Seen-key filter mirrors diffMatch so a goal returning after a
      // source-flip shrink never triggers a duplicate hunt.
      if (prev && m.goals.length > prev.goals.length) {
        const prevSeenGoals = seenKeysOf(prev, "goals");
        const startIdx = prev.goals.length;
        m.goals.slice(startIdx).forEach((goal, i) => {
          if (goal.player && prevSeenGoals.has(eventKey(goal))) return;
          // Per-goal post-goal score, not the raw scoreboard: two goals
          // between polls must not share one snapshot, and a stale
          // scoreboard must never queue 0-0 for a real goal.
          const snap = scoreAfterGoal(m, startIdx + i);
          pendingClips.set(`clip${++clipSeq}`, {
            match: m,
            goal,
            tries: 0,
            nextTryAt: Date.now() + CLIP_FIRST_TRY_MS,
            goalTimeMs: Date.now(),
            scoreHome: snap.home,
            scoreAway: snap.away,
          });
        });
        savePendingClips();
      }
      // Full time just happened: start hunting for the official highlights
      if (prev && prev.state !== "post" && m.state === "post" && !pendingHighlights.has(m.id)) {
        pendingHighlights.set(m.id, { match: m, tries: 0, nextTryAt: Date.now() + HIGHLIGHT_FIRST_TRY_MS });
      }
      state.set(m.id, m);
    }
    // Drop matches no source lists any more (day rolled over)
    for (const id of [...state.keys()]) if (!seen.has(id)) state.delete(id);

    if (!updates.length) return;
    const sock = getSock();
    if (!sock?.user) return; // bot not ready; state already advanced, no flood later
    const groups = await enabledGroups();
    if (!groups.length) return;

    for (const text of updates) {
      for (const jid of groups) {
        if (isDeadGroup(jid)) continue;
        await guardedSend(sock, "liveScores", jid, { text });
      }
    }
  } catch (err) {
    console.error("[liveScores]", err.message);
  } finally {
    polling = false;
  }
};

const startLiveScores = () => {
  if (started) return;
  started = true;
  loadPendingClips();
  // Seed current state first (no posts), then poll every 30 seconds.
  pollOnce()
    .then(() => console.log(`[liveScores] started, tracking ${state.size} matches`))
    .catch((e) => console.error("[liveScores] seed failed:", e.message));
  // Record current Telegram posts so old goal videos can never flood groups.
  // Delayed: at startup the bot is busy loading and polling, and an
  // immediate Telegram fetch timed out under that load (2026-12-04).
  setTimeout(() => {
    baselineTelegramGoals().catch((e) => console.error("[telegramGoals] baseline failed:", e.message));
  }, 30_000).unref();
  setInterval(pollOnce, POLL_MS).unref();
  setInterval(checkHighlights, HIGHLIGHT_CHECK_MS).unref();
  setInterval(checkClips, CLIP_CHECK_MS).unref();
};

// On-demand text for the -scores command: today's matches, all 8 leagues.
// "Today" means the Africa/Lagos calendar day. ESPN's default scoreboard
// uses a US day boundary and leaks tomorrow's fixtures into Nigerian
// evenings (seen 2026-12-04), so matches are filtered by WAT kickoff
// date, and the poller's merged state is preferred so -scores always
// matches what the groups were posted.
const formatKickoffWAT = (iso) => {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return "";
  }
};

const watDateKey = (ts) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

const isTodayWAT = (kickoffTs, nowMs = Date.now()) =>
  !!kickoffTs && watDateKey(kickoffTs * 1000) === watDateKey(nowMs);

const todayDatesParamWAT = (nowMs = Date.now()) => watDateKey(nowMs).replace(/-/g, "");

const formatScoreLine = (m) => {
  if (m.state === "pre") return `🕐 ${formatKickoffWAT(m.date)}: ${m.home} vs ${m.away}`;
  if (m.state === "post") return `🏁 FT: ${m.home} ${m.homeScore}-${m.awayScore} ${m.away}`;
  const tag = m.detail === "HT" ? "HT" : m.clock || "LIVE";
  return `🔴 ${tag}: ${m.home} ${m.homeScore}-${m.awayScore} ${m.away}`;
};

const getTodayScoresText = async () => {
  const nowMs = Date.now();
  // Prefer the poller's merged state (same data the groups get).
  let matches = [...state.values()].filter((m) => isTodayWAT(m.kickoffTs, nowMs));
  if (!matches.length) {
    const results = await Promise.allSettled(
      LEAGUES.map((league) => fetchLeague(league, todayDatesParamWAT(nowMs))),
    );
    matches = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    matches = matches.filter((m) => isTodayWAT(m.kickoffTs, nowMs));
  }
  const sections = [];
  for (const league of LEAGUES) {
    const leagueMatches = matches
      .filter((m) => m.league.code === league.code)
      .sort((a, b) => (a.kickoffTs || 0) - (b.kickoffTs || 0));
    if (!leagueMatches.length) continue;
    sections.push(`${league.flag} *${league.name}*\n${leagueMatches.map(formatScoreLine).join("\n")}`);
  }
  if (!sections.length) return "⚽ No matches found for today in the 8 leagues.";
  return `⚽ *Today's matches* (8 leagues)\n━━━━━━━━━━━━━━━━\n${sections.join("\n\n")}`;
};

// ---------- fixtures ----------
// Upcoming fixtures for the next `days` WAT days, from ESPN's scoreboard
// with a dates= param per day (Alphabolt, 2026-12-08: the bot only had
// today's matches for the top 5 leagues; now every league he follows
// has a fixtures list). Single-league calls default to 7 days; the
// all-leagues call caps at 3 days so one reply never fires 50+ requests.
// Days are capped at 7 either way. Only matches not yet kicked off are
// listed, grouped by WAT day, then league, kickoff order within a day.
const findLeagueByKey = (key) => {
  const k = (key || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return LEAGUES.find((l) => (l.keys || []).includes(k)) || null;
};

const watDayLabel = (ts) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(ts));

const getFixturesText = async (leagueKey = "", days = 0) => {
  const league = leagueKey ? findLeagueByKey(leagueKey) : null;
  if (leagueKey && !league) {
    return `⚽ I don't cover *${leagueKey}* for fixtures. Try one of: ${LEAGUES.map((l) => l.keys[0]).join(", ")}.`;
  }
  const leagues = league ? [league] : LEAGUES;
  const wantDays = Math.min(Math.max(days || (league ? 7 : 3), 1), 7);
  const nowMs = Date.now();
  const dayKeys = [];
  for (let d = 0; d < wantDays; d++) {
    dayKeys.push(watDateKey(nowMs + d * 86400_000).replace(/-/g, ""));
  }
  const results = await Promise.allSettled(
    leagues.flatMap((l) => dayKeys.map((dk) => fetchLeague(l, dk))),
  );
  const seen = new Set();
  const matches = results
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .filter((m) => {
      if (!m || m.state !== "pre" || !m.kickoffTs) return false;
      if (m.kickoffTs * 1000 < nowMs - 60_000) return false; // already kicked off
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    })
    .sort((a, b) => (a.kickoffTs || 0) - (b.kickoffTs || 0));
  if (!matches.length) {
    return `📅 No ${league ? `${league.name} ` : ""}fixtures in the next ${wantDays} day${wantDays > 1 ? "s" : ""}.`;
  }
  const dayOrder = [];
  const byDay = new Map();
  for (const m of matches) {
    const day = watDayLabel(m.kickoffTs * 1000);
    if (!byDay.has(day)) {
      byDay.set(day, []);
      dayOrder.push(day);
    }
    byDay.get(day).push(m);
  }
  const title = league
    ? `📅 *Fixtures — ${league.name}* (next ${wantDays} days)`
    : `📅 *Fixtures* (next ${wantDays} days)`;
  const sections = dayOrder.map((day) => {
    const lines = [];
    for (const l of leagues) {
      const lm = byDay.get(day).filter((m) => m.league.code === l.code);
      if (!lm.length) continue;
      if (!league) lines.push(`${l.flag} *${l.name}*`);
      for (const m of lm) {
        lines.push(`🕐 ${formatKickoffWAT(m.date)}: ${m.home} vs ${m.away}`);
      }
    }
    return `*${day}*\n${lines.join("\n")}`;
  });
  return `${title}\n━━━━━━━━━━━━━━━━\n${sections.join("\n\n")}`;
};

export {
  startLiveScores,
  getTodayScoresText,
  getFixturesText,
  findLeagueByKey,
  LEAGUES,
  diffMatch,
  parseMatch,
  findHighlights,
  findGoalClip,
  fetchFlashscore,
  fetchIncidents,
  parseIncidents,
  mergeSources,
  clockMinutes,
  applyLagGuard,
  watDateKey,
  isTodayWAT,
  todayDatesParamWAT,
  enrichFlashscoreMatch,
  scoreAfterGoal,
  savePendingClips,
  loadPendingClips,
  pendingClips,
};
