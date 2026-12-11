// Live football score updates for groups (Alphabolt, 2026-12-03).
// Watches 8 leagues (EPL, La Liga, Serie A, Bundesliga, Ligue 1,
// Champions League, Europa League, Saudi Pro League) and posts kickoff
// / goal / red card / HT / FT updates to every group that turned the
// feature on (-toggle livescore on).
//
// Data: Flashscore's public feed ALONE drives the live notifications
// (Alphabolt, 2026-12-08: "using flashscore alone as source to drop goal
// yellow cards red card ht and ft notification"). Yellow cards were
// scrapped 2026-12-11 (owner: red cards only); goals/cards/scorers come
// from the incident feed (df_sui), HT from the main feed's break marker,
// FT from the finished state. ESPN is no longer consulted for notifications
// at all: no enrichment, no lag guard, no fallback. If Flashscore's feed
// fails, that poll is skipped and notifications pause until it recovers.
// ESPN's scoreboard is still used only by the on-demand -scores fallback
// and -fixtures commands, which are not notifications.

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
  fetchChannelPosts,
  parseGoalCaption,
  ONLY_CHANNEL,
  isSeen as isTelegramSeen,
  captionKeyOf,
  hasUsedCaption,
} from "./telegramGoals.js";
import { claimGoalVideoDelivery, completeGoalVideoDelivery, releaseGoalVideoDelivery } from "./goalVideoDelivery.js";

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
    missedPens,
  };
};

// ---------- Flashscore ----------
// Cache-busting headers + timestamp query: Flashscore's CDN (varnish)
// can serve a cached snapshot of the main feed with an Age header in the
// minutes (verified 2026-12-04: clocks frozen across polls). The query
// does not always defeat the cache. The incidents feed (df_sui) stays
// fresh and remains the scorer/card source, and bumpScoreFromGoals lets
// it correct a stale scoreboard score.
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
  // 2026-12-11 reliability fix: was a single Bun fetch; one failure
  // skipped the whole poll by design. Now 3 attempts (fetch, curl,
  // fetch), 1s/3s apart. Flashscore ALONE still drives notifications:
  // curl is only another way to reach the same feed, never ESPN.
  const url = `https://www.flashscore.com/x/feed/f_1_0_3_en_1?_=${Date.now()}`;
  let lastErr = null;
  let text = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt === 1) {
        const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "15", "-A", BROWSER_HEADERS["User-Agent"], "-H", "x-fsign: SW9D1eZo", "-H", "Referer: https://www.flashscore.com/", "-H", "Cache-Control: no-cache", url], { stdout: "pipe", stderr: "pipe" });
        text = await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0 || !text) throw new Error(`Flashscore curl exit ${code}`);
      } else {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: FS_HEADERS,
        });
        if (!res.ok) throw new Error(`Flashscore HTTP ${res.status}`);
        text = await res.text();
      }
      if (!text.includes("ZA÷")) throw new Error("Flashscore feed empty/unexpected");
      break;
    } catch (err) {
      lastErr = err;
      text = "";
      if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 1_000 : 3_000));
    }
  }
  if (!text) throw lastErr;
  const matches = [];
  let league = null;
  for (const f of parseFsRecords(text)) {
    if (f.ZA) league = leagueForFlashscoreHeader(f.ZA);
    if (!f.AA || !league) continue;
    // Flashscore groups youth/reserve sides under the senior league
    // header (Bolton U21 under "Premier League", 2026-12-08): their
    // goal updates are noise in the groups, so skip them entirely.
    if (/\bU(16|17|18|19|20|21|23)\b|\bReserves?\b|\bYouth\b/i.test(`${f.AE || ""} ${f.AF || ""}`)) continue;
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
      // Non-numeric AC while live is Flashscore's half-time break marker.
      // The AC minute itself is NOT trusted for the clock: it can freeze
      // for a whole match while the score keeps updating (2026-12-08:
      // Viking-Feyenoord and Villarreal-Sabah stuck at 13' from the 35th
      // minute to full time). Clock/HT are derived in enrich from the
      // kickoff time and the incident feed's half markers instead.
      detail: state === "in" && minute && !isMinute ? "HT" : "",
      clock: "",
      date: kickoffTs ? new Date(kickoffTs * 1000).toISOString() : "",
      kickoffTs,
      goals: [],
      reds: [],
      missedPens: [],
      fromFlashscore: true,
    });
  }
  return matches;
};

// Scorer / card names for a Flashscore match, from its incident feed.
// Verified live 2026-12-04 (Toulouse-PSG, Bayern-Paderborn,
// Bologna-Roma, Alaves-Espanyol): IE 3 Goal, IE 4 Own goal, IE 10
// Penalty (scored), IE 11 Penalty missed, IE 2 Red Card. IF = player,
// IB = minute, IA = side (1 home, 2 away), INX/IOX = score after the
// goal. A second yellow arrives as a single IE 2 red (Mayulu 56'
// yellow, 64' red), never as yellow + red. Yellow cards (IE 1) are
// deliberately NOT parsed any more (owner instruction 2026-12-11:
// scrap yellow card notifications, red cards only).
const parseIncidents = (text) => {
  const goals = [];
  const reds = [];
  const missedPens = [];
  let hasSecondHalf = false;
  // First occurrence wins per record: a goal record carries its assist
  // as a second incident inside the same record (IE÷3 goal ... IE÷8
  // assistance, IF overwritten by the assister). Last-wins parsing
  // silently dropped every assisted goal (found 2026-12-08: Viking
  // 3-3 Feyenoord parsed as 3 goals). ESPN borrowing used to mask it.
  const records = text.split("~").map((rec) => {
    const f = {};
    for (const part of rec.split("¬")) {
      const i = part.indexOf("÷");
      if (i > 0 && !(part.slice(0, i) in f)) f[part.slice(0, i)] = part.slice(i + 1);
    }
    return f;
  });
  for (const f of records) {
    // Period section headers: "AC÷1st Half" / "AC÷2nd Half" (verified
    // live 2026-12-08). The 2nd Half header only appears after the
    // restart, which is how HT is detected without the main feed clock.
    if (/2nd Half/i.test(f.AC || "")) hasSecondHalf = true;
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
    }
    // IE 1 yellow cards are ignored on purpose (owner 2026-12-11):
    // no yellow notifications, red cards only.
  }
  return { goals, reds, missedPens, hasSecondHalf };
};

const fetchIncidents = async (fsId) => {
  // 2026-12-11: was a single fetch; on failure the previous match
  // state was kept and the poll lost that tick's events. Now 2 attempts
  // (fetch, then curl), 1s apart. Still Flashscore only.
  const url = `https://www.flashscore.com/x/feed/df_sui_1_${fsId}?_=${Date.now()}`;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt === 1) {
        const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "10", "-A", BROWSER_HEADERS["User-Agent"], "-H", "x-fsign: SW9D1eZo", "-H", "Referer: https://www.flashscore.com/", url], { stdout: "pipe", stderr: "pipe" });
        const text = await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0 || !text) throw new Error(`Flashscore incidents curl exit ${code}`);
        return parseIncidents(text);
      }
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10_000),
        headers: FS_HEADERS,
      });
      if (!res.ok) throw new Error(`Flashscore incidents HTTP ${res.status}`);
      return parseIncidents(await res.text());
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  throw lastErr;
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
// Count-growth slicing alone re-posts events when a list shrinks (a
// dropped incident record) and later regrows: the
// same event was sliced and posted again. diffMatch records every
// event key it has seen on m._seenEvents, and pollOnce stores m, so the
// memory survives list shrink/regrow across polls.
const EVENT_TYPES = ["goals", "reds", "missedPens"];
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

  // Goals: use the incident list so scorer + minute are right even if 2
  // goals landed between polls. Count growth is the gate, with a
  // seen-key filter so a
  // goal that returns after a source-flip shrink never re-posts.
  if (m.goals.length > prev.goals.length) {
    const start = prev.goals.length;
    m.goals.slice(start).forEach((g, i) => {
      if (!g.player && !g.teamId) return; // placeholder, never news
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

  // Missed/saved penalties: same key-based dedupe as reds (also no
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

// ---------- match clock ----------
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

// Fill goals/reds/missedPens for a Flashscore match from its
// incident feed alone. Missed-penalty counts have no
// scoreboard total to compare against, so live matches fetch incidents
// every poll (the feed is small); finished matches keep the previous
// lists.
// Dedupe key: side + normalized minute + surname. Flashscore names are
// "Surname I." (surname first, initial last): when the last token is a
// single-letter initial, the surname is the first token.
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

// Derive match clock + HT flag from kickoff time and the incident
// feed's half markers. The main feed's AC minute can freeze (see
// fetchFlashscore), so it never drives the clock or HT on its own.
const deriveClockAndDetail = (m, incidents, prev) => {
  if (m.state === "post") { m.detail = ""; m.clock = ""; return; }
  if (m.state !== "in" || !m.kickoffTs) return;
  if (!incidents) {
    // Incident feed unreachable this poll: keep last known clock/HT
    // rather than guessing a transition.
    if (prev) { m.detail = prev.detail || ""; m.clock = prev.clock || ""; }
    return;
  }
  const elapsedMin = (Date.now() / 1000 - m.kickoffTs) / 60;
  if (incidents.hasSecondHalf) {
    m.detail = "";
    // Second half starts ~62 min after kickoff (45 + stoppage + 15 HT).
    const minute = 45 + Math.max(1, Math.round(elapsedMin - 62));
    m.clock = `${Math.min(minute, 99)}'`;
  } else if (elapsedMin >= 50 || m.detail === "HT") {
    m.detail = "HT";
    m.clock = "";
  } else {
    m.detail = "";
    m.clock = `${Math.max(1, Math.round(elapsedMin))}'`;
  }
};

const enrichFlashscoreMatch = async (m, prev) => {
  if (!prev) {
    // First sighting: seed silently so old events never flood on restart.
    // For a match already live, seed every list from Flashscore incidents
    // so the seen-event keys are real from the first poll (an empty seed
    // made every old red look new and spammed groups, 2026-12-05).
    m.goals = [];
    m.reds = [];
    m.missedPens = [];
    let seedIncidents = null;
    if (m.state === "in" && m.fsId) {
      try {
        seedIncidents = await fetchIncidents(m.fsId);
        if (seedIncidents) {
          m.goals = seedIncidents.goals;
          m.reds = seedIncidents.reds;
          m.missedPens = seedIncidents.missedPens;
        }
      } catch (err) {
        console.error("[liveScores] seed incidents fetch failed:", err.message);
      }
    }
    deriveClockAndDetail(m, seedIncidents, null);
    bumpScoreFromGoals(m);
    return;
  }
  if (m.state === "pre" || (m.state === "post" && prev.state === "post")) {
    // Not started yet, or already finished in an earlier poll: keep the
    // previous lists. Fetching incidents for a finished match would make
    // last night's cards look "new" and flood groups the next morning.
    m.goals = prev.goals;
    m.reds = prev.reds;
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
    m.goals = incidents.goals;
    m.reds = incidents.reds;
    m.missedPens = incidents.missedPens;
  } else {
    m.goals = prev.goals;
    m.reds = prev.reds;
    m.missedPens = prev.missedPens || [];
  }
  // No placeholder padding to the scoreboard count: when the scoreboard
  // ran ahead of the incident feed, padded nameless "goals" posted as
  // phantom GOAL updates with no scorer and triggered duplicate video
  // hunts (2026-12-08). The incident feed alone decides what dropped.
  deriveClockAndDetail(m, incidents, prev);
  // Fresh incidents can be ahead of a stale scoreboard snapshot: let
  // the goals list correct the score (never lowers it).
  bumpScoreFromGoals(m);
};

// ---------- in-game goal clips (Alphabolt, 2026-12-03, Telegram 2026-12-04) ----------
// ONLY video source since 2026-12-10 (owner instruction): the public
// Telegram channel @Futbol_Goals_Highlights (see telegramGoals.js). The
// bot downloads the real video FILE and sends it to the group. There is
// no YouTube or other-channel fallback and no full-time highlights hunt:
// if the channel has no matching goal video, nothing is posted.
const CLIP_FIRST_TRY_MS = 90_000;
const CLIP_RETRY_MS = 2 * 60_000;
const CLIP_MAX_TRIES = 60; // 2026-12-11: first try 90s, then every 2 min: covers ~2h, was 24 (~48min)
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
const CLIP_HUNT_WINDOW_MS = 120 * 60_000; // hunts survive restarts for 2h, was 70min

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
      postKey: job.postKey || "",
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
            await markTelegramSeen(post, { dryRun: true, captionKey: captionKeyOf(post) });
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
              // Shared per-group ledger with unitedNews: a group with both
              // livescore and unitednews on gets this goal video once,
              // whichever engine claims the group first.
              const identity = captionKeyOf(post) || post.key;
              let delivered = 0;
              let alreadyHad = 0;
              let inFlight = 0;
              for (const jid of groups) {
                const claim = await claimGoalVideoDelivery(identity, jid, "liveScores");
                if (!claim.claimed) {
                  if (claim.inFlight) inFlight += 1; else alreadyHad += 1;
                  continue;
                }
                if (await guardedSend(sock, "liveScores telegram goal", jid, { video: buffer, mimetype: "video/mp4", caption })) {
                  await completeGoalVideoDelivery(identity, jid);
                  delivered += 1;
                } else {
                  await releaseGoalVideoDelivery(identity, jid, "liveScores");
                }
              }
              if (inFlight > 0) {
                // unitedNews is mid-delivery to some group; keep the hunt
                // alive and re-check next try instead of marking the post
                // seen while that delivery could still fail.
                console.log(`[liveScores] telegram goal video ${post.key}: ${inFlight} group(s) in flight via unitedNews, will re-check`);
              } else if (delivered + alreadyHad > 0) {
                await markTelegramSeen(post, { usedFor: `${job.match.home} vs ${job.match.away}`, captionKey: captionKeyOf(post) });
                sent = true;
                console.log(`[liveScores] telegram goal video posted for ${job.match.home} vs ${job.match.away} from ${post.key} to ${delivered}/${groups.length} groups${alreadyHad ? ` (${alreadyHad} already had it via unitedNews)` : ""}`);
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
        // No fallback of any kind (owner, 2026-12-10: @Futbol_Goals_
        // Highlights only). If no video matched after all retries, the
        // hunt ends quietly; the goal text update already went out.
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


// Channel sweep (2026-12-10, owner: channel had 19 videos, bot sent 2).
// Root causes yesterday: bot still used the old sparse channels, and any
// goal scored while the bot was dead/restarting never triggered a hunt
// because first-sighting seeds silently. This sweep closes both: every
// minute it scans ONLY @Futbol_Goals_Highlights for fresh structured goal
// posts, matches them to a tracked covered match by teams + exact score
// state, and queues a hunt even if Flashscore detection was missed.
// Duplicate posts of the same goal (channel posted Beier twice) are
// marked seen once the caption has been used, never resent.
let sweepingChannel = false;
const sideTokens = (name) =>
  new Set(normName(name).split(" ").filter((t) => t.length >= 3 && !["fc","the","club"].includes(t)));
const sideOverlap = (a, b) => {
  const ta = sideTokens(a); const tb = sideTokens(b);
  for (const t of ta) if (tb.has(t)) return true;
  // Flashscore abbreviations: Atl. Madrid, Inter, PSV, Dortmund
  const alias = { atl:"atletico", inter:"milan", psv:"eindhoven", dortmund:"borussia" };
  for (const t of ta) if (alias[t] && tb.has(alias[t])) return true;
  for (const t of tb) if (alias[t] && ta.has(alias[t])) return true;
  return false;
};
const sweepChannelGoals = async () => {
  if (sweepingChannel || !state.size) return;
  sweepingChannel = true;
  try {
    const posts = await fetchChannelPosts(ONLY_CHANNEL, { pages: 3 });
    const now = Date.now();
    for (const post of posts) {
      if (!post.videoUrl || !post.timeMs) continue;
      if (now - post.timeMs > CLIP_HUNT_WINDOW_MS || post.timeMs > now + 5 * 60_000) continue;
      const cap = parseGoalCaption(post.text);
      if (!cap || cap.homeScore + cap.awayScore < 1) continue;
      if (await isTelegramSeen(post.key)) continue;
      if (await hasUsedCaption(post)) {
        await markTelegramSeen(post, { duplicateOfUsed: true, captionKey: captionKeyOf(post) });
        continue;
      }
      const match = [...state.values()].find((m) =>
        sideOverlap(cap.home, m.homeFull || m.home) &&
        sideOverlap(cap.away, m.awayFull || m.away) &&
        cap.homeScore <= Math.max(m.homeScore, (m.goals||[]).length) &&
        cap.awayScore <= Math.max(m.awayScore, (m.goals||[]).length));
      if (!match) continue;
      // Score state must be real: either a goal in the incident list
      // produced exactly this score, or it equals the current score.
      const goalIdx = (match.goals || []).findIndex((g, i) => {
        const snap = scoreAfterGoal(match, i);
        return snap.home === cap.homeScore && snap.away === cap.awayScore;
      });
      const equalsCurrent = match.homeScore === cap.homeScore && match.awayScore === cap.awayScore;
      if (goalIdx < 0 && !equalsCurrent) continue;
      const dupPending = [...pendingClips.values()].some((j) =>
        j.postKey === post.key ||
        (j.match?.id === match.id && j.scoreHome === cap.homeScore && j.scoreAway === cap.awayScore));
      if (dupPending) continue;
      const goal = goalIdx >= 0 ? match.goals[goalIdx] : { player: cap.scorer, minute: "" };
      pendingClips.set(`clip${++clipSeq}`, {
        match, goal, tries: 0, nextTryAt: now,
        goalTimeMs: post.timeMs - 120_000,
        scoreHome: cap.homeScore, scoreAway: cap.awayScore,
        postKey: post.key,
      });
      savePendingClips();
      console.log(`[liveScores] channel sweep queued goal video hunt ${post.key} for ${match.home} ${cap.homeScore}-${cap.awayScore} ${match.away}`);
    }
  } catch (err) {
    console.error("[liveScores] channel sweep failed:", err.message);
  } finally { sweepingChannel = false; }
};

// ---------- polling ----------
const pollOnce = async () => {
  if (polling) return;
  polling = true;
  try {
    // Flashscore alone (Alphabolt, 2026-12-08). If its feed fails, skip
    // this poll entirely: state stays untouched, so nothing floods or
    // double-posts when the feed recovers. No ESPN fallback.
    let all;
    try {
      all = await fetchFlashscore();
    } catch (err) {
      console.error("[liveScores] Flashscore fetch failed, skipping poll:", err.message);
      return;
    }
    if (lastSourceMode !== "flashscore-only") {
      console.log("[liveScores] source mode: flashscore-only");
      lastSourceMode = "flashscore-only";
    }
    if (!all.length) return;

    const updates = [];
    const seen = new Set();
    for (const m of all) {
      seen.add(m.id);
      const prev = state.get(m.id);
      if (m.fromFlashscore) await enrichFlashscoreMatch(m, prev);
      updates.push(...diffMatch(prev, m));
      // New goal(s): start hunting the goal video on @Futbol_Goals_Highlights only.
      // Seen-key filter mirrors diffMatch so a goal returning after a
      // source-flip shrink never triggers a duplicate hunt.
      if (prev && m.goals.length > prev.goals.length) {
        const prevSeenGoals = seenKeysOf(prev, "goals");
        const startIdx = prev.goals.length;
        m.goals.slice(startIdx).forEach((goal, i) => {
          if (!goal.player && !goal.teamId) return; // placeholder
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
      // Full time: no highlights hunt. Goal videos already went out per
      // goal from @Futbol_Goals_Highlights, the only video source.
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
  setInterval(checkClips, CLIP_CHECK_MS).unref();
  setInterval(() => sweepChannelGoals().catch(()=>{}), CLIP_CHECK_MS).unref();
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
  fetchFlashscore,
  fetchIncidents,
  parseIncidents,
  clockMinutes,
  watDateKey,
  isTodayWAT,
  todayDatesParamWAT,
  enrichFlashscoreMatch,
  scoreAfterGoal,
  savePendingClips,
  loadPendingClips,
  pendingClips,
  // exported for tests
  CLIP_MAX_TRIES,
  CLIP_HUNT_WINDOW_MS,
};
