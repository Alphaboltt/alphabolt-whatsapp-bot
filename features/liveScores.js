// Live football score updates for groups (Alphabolt, 2026-12-03).
// Watches Europe's top 5 leagues and posts kickoff / goal / red card / HT / FT
// updates to every group that turned the feature on (-toggle livescore on).
//
// Data: Flashscore's public feed is the primary source (fastest updates,
// polled every 30s); ESPN's public scoreboard runs alongside as enrichment
// (half-time flag, scorer fallback) and takes over any league Flashscore is
// not listing, so no league ever goes dark. No keys needed for either.
// Flashscore has no official API: if its feed token rotates or it blocks us,
// the ESPN path keeps everything working (verified design, 2026-12-03).

import fs from "fs";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import {
  findTelegramGoalVideo,
  downloadAndPrepare,
  baselineTelegramGoals,
  markSeen as markTelegramSeen,
  goalCaption,
  dryRun as telegramDryRun,
} from "./telegramGoals.js";

const LEAGUES = [
  { code: "eng.1", name: "Premier League", flag: "🏴󠁧󠁢󠁥󠁮󠁧󠁿" },
  { code: "esp.1", name: "La Liga", flag: "🇪🇸" },
  { code: "ita.1", name: "Serie A", flag: "🇮🇹" },
  { code: "ger.1", name: "Bundesliga", flag: "🇩🇪" },
  { code: "fra.1", name: "Ligue 1", flag: "🇫🇷" },
];

// Flashscore league header (ZA field) -> our league object
const FS_LEAGUES = {
  "ENGLAND: Premier League": LEAGUES[0],
  "SPAIN: LaLiga": LEAGUES[1],
  "ITALY: Serie A": LEAGUES[2],
  "GERMANY: Bundesliga": LEAGUES[3],
  "FRANCE: Ligue 1": LEAGUES[4],
};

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
const fetchLeague = async (league) => {
  const res = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.code}/scoreboard`,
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
    .filter((d) => d.redCard || /red card/i.test(d.type?.text || ""))
    .map((d) => ({
      teamId: sideOf(d.team?.id),
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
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
  };
};

// ---------- Flashscore ----------
const FS_HEADERS = { ...BROWSER_HEADERS, "x-fsign": "SW9D1eZo", Referer: "https://www.flashscore.com/" };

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
  const res = await fetch("https://www.flashscore.com/x/feed/f_1_0_3_en_1", {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: FS_HEADERS,
  });
  if (!res.ok) throw new Error(`Flashscore HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes("ZA÷")) throw new Error("Flashscore feed empty/unexpected");

  const matches = [];
  let league = null;
  for (const f of parseFsRecords(text)) {
    if (f.ZA) league = FS_LEAGUES[f.ZA] || null;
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
      fromFlashscore: true,
    });
  }
  return matches;
};

// Scorer / red-card names for a Flashscore match, from its incident feed.
// Goal records: IE 3 (Goal) / 10 (Penalty), IF = player, IB = minute,
// IA = side (1 home, 2 away), INX/IOX = score after the goal.
const fetchIncidents = async (fsId) => {
  const res = await fetch(`https://www.flashscore.com/x/feed/df_sui_1_${fsId}`, {
    signal: AbortSignal.timeout(10_000),
    headers: FS_HEADERS,
  });
  if (!res.ok) throw new Error(`Flashscore incidents HTTP ${res.status}`);
  const goals = [];
  const reds = [];
  for (const f of parseFsRecords(await res.text())) {
    if (!f.IE) continue;
    const side = f.IA === "1" ? "home" : f.IA === "2" ? "away" : "";
    const label = f.IK || "";
    if (f.IE === "3" || f.IE === "10" || /goal/i.test(label)) {
      goals.push({
        teamId: side,
        player: f.IF || "",
        minute: f.IB || "",
        penalty: f.IE === "10" || /penalty/i.test(label),
        ownGoal: /own goal/i.test(label),
      });
    } else if (/red card|second yellow/i.test(label)) {
      reds.push({ teamId: side, player: f.IF || "", minute: f.IB || "" });
    }
  }
  return { goals, reds };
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

// Compare previous vs current match state; return update messages (strings).
const diffMatch = (prev, m) => {
  const msgs = [];
  if (!prev) return msgs; // first sighting: seed silently, never flood

  if (prev.state === "pre" && m.state === "in") {
    msgs.push(`🔴 *LIVE* — ${m.league.flag} ${m.league.name}\n${m.home} vs ${m.away}`);
  }

  // Goals: use the details list so scorer + minute are right even if 2 goals
  // landed between polls.
  if (m.goals.length > prev.goals.length) {
    for (const g of m.goals.slice(prev.goals.length)) {
      const scorer = g.player ? `\n${g.player}${g.minute ? ` (${g.minute})` : ""}${g.penalty ? " — penalty" : ""}${g.ownGoal ? " — own goal" : ""}` : "";
      msgs.push(`⚽ *GOAL!* ${scoreLine(m)}${m.clock ? ` — ${m.clock}` : ""}${scorer}\n${m.league.flag} ${m.league.name}`);
    }
  } else if (m.homeScore + m.awayScore < prev.homeScore + prev.awayScore) {
    msgs.push(`❌ *Goal disallowed!* ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  if (m.reds.length > prev.reds.length) {
    for (const r of m.reds.slice(prev.reds.length)) {
      const teamName = r.teamId === m.homeId ? m.home : r.teamId === m.awayId ? m.away : "";
      msgs.push(`🟥 *Red card!* ${teamName}${r.player ? ` — ${r.player}` : ""}${r.minute ? ` (${r.minute})` : ""}\n${scoreLine(m)}`);
    }
  }

  if (m.state === "in" && m.detail === "HT" && prev.detail !== "HT") {
    msgs.push(`⏸ *Half time* — ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  if (prev.state !== "post" && m.state === "post") {
    msgs.push(`🏁 *Full time* — ${scoreLine(m)}\n${m.league.flag} ${m.league.name}`);
  }

  return msgs;
};

const enabledGroups = async () => {
  try {
    const docs = await group.find({ isLiveScoreOn: true }, { projection: { _id: 1 } }).toArray();
    return docs.map((d) => d._id);
  } catch (err) {
    console.error("[liveScores] group lookup error:", err.message);
    return [];
  }
};

// ---------- merge Flashscore (primary) + ESPN (enrichment/fallback) ----------
const mergeSources = (fsMatches, espnMatches) => {
  const merged = [];
  const usedEspn = new Set();

  for (const fm of fsMatches) {
    const em = espnMatches.find((e) => !usedEspn.has(e.id) && sameMatch(fm, e));
    if (em) {
      usedEspn.add(em.id);
      alias.set(em.id, fm.id);
      alias.set(fm.id, fm.id);
      // ESPN enrichment: half-time flag + nicer full names for highlights
      if (em.detail === "HT") fm.detail = "HT";
      fm.espnGoals = em.goals;
      fm.espnReds = em.reds;
      if (em.homeFull && em.homeFull.length > fm.homeFull.length) fm.homeFull = em.homeFull;
      if (em.awayFull && em.awayFull.length > fm.awayFull.length) fm.awayFull = em.awayFull;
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

// Fill goals/reds for a Flashscore match whose score or red count changed.
const enrichFlashscoreMatch = async (m, prev) => {
  const totalGoals = m.homeScore + m.awayScore;
  const totalReds = (m.redHome || 0) + (m.redAway || 0);
  const prevGoals = prev?.goals?.length || 0;
  const prevReds = prev?.reds?.length || 0;
  if (!prev) {
    // First sighting: seed counts silently (no incident fetch needed)
    m.goals = padToCount([], totalGoals, () => ({ teamId: "", player: "", minute: "" }));
    m.reds = padToCount([], totalReds, () => ({ teamId: "", player: "", minute: "" }));
    return;
  }
  if (totalGoals === prevGoals && totalReds === prevReds) {
    m.goals = prev.goals;
    m.reds = prev.reds;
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
  } else if (m.espnGoals) {
    m.goals = m.espnGoals;
    m.reds = m.espnReds || [];
  } else {
    m.goals = prev.goals;
    m.reds = prev.reds;
  }
  // If the incident feed is short (missing records), borrow scorer names
  // from ESPN for the newest goals, then pad counts to the scoreboard.
  if (m.goals.length < totalGoals && m.espnGoals?.length) {
    const have = new Set(m.goals.map((g) => `${g.minute}|${g.player}`));
    for (const g of m.espnGoals) {
      if (m.goals.length >= totalGoals) break;
      if (!have.has(`${g.minute}|${g.player}`)) m.goals.push(g);
    }
  }
  m.goals = padToCount(m.goals, totalGoals, () => ({ teamId: "", player: "", minute: m.clock || "" }));
  m.reds = padToCount(m.reds, totalReds, () => ({ teamId: "", player: "", minute: m.clock || "" }));
};

// ---------- highlights (Alphabolt, 2026-12-03) ----------
// Per-goal video files are not available free, so after full time the bot hunts
// for the official highlights on YouTube and posts the link to the group, so
// nobody has to go searching for it themselves.
const HIGHLIGHT_FIRST_TRY_MS = 20 * 60_000; // official highlights land ~30-120 min after FT
const HIGHLIGHT_RETRY_MS = 30 * 60_000;
const HIGHLIGHT_MAX_TRIES = 5;
const HIGHLIGHT_CHECK_MS = 5 * 60_000;
// Channels whose uploads play worldwide (league + club-friendly sources).
const WORLDWIDE_CHANNELS = [
  "premier league", "laliga", "serie a", "bundesliga", "ligue 1",
  "onefootball", "espn fc",
];
// Channels known to region-lock their videos (US/UK only) — Alphabolt's
// group is in Nigeria, so these are last resort only (2026-12-03: NBC Sports
// highlights would not play for Nigerian members). Per-video region checks
// are bot-walled from this machine (tested), so channel tiering is the filter.
const LOCKED_CHANNELS = [
  "nbc sports", "sky sports", "cbs sports", "telemundo", "tnt sports",
  "amazon prime", "espn uk", "bein sports", "fox sports", "paramount",
];

const channelTier = (v) => {
  const name = (v.author?.name || "").toLowerCase();
  if (WORLDWIDE_CHANNELS.some((ch) => name.includes(ch))) return 0;
  if (LOCKED_CHANNELS.some((ch) => name.includes(ch))) return 2;
  return 1; // club channels and everyone else: usually worldwide
};

// Pick the best video: worldwide channels first, region-locked last;
// within a tier, prefer titles carrying the final score when known.
const pickBestVideo = (pool, hasScore) => {
  for (const tier of [0, 1, 2]) {
    const inTier = pool.filter((v) => channelTier(v) === tier);
    if (!inTier.length) continue;
    return inTier.find(hasScore) || inTier[0];
  }
  return pool[0] || null;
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
    const usable = videos.filter((v) => {
      const title = (v.title || "").toLowerCase();
      const secs = v.duration?.seconds || 0;
      return (
        title.includes("highlight") &&
        secs >= 120 &&
        secs <= 1800 &&
        titleHasTeam(title, match.homeFull, match.home) &&
        titleHasTeam(title, match.awayFull, match.away)
      );
    });
    if (!usable.length) continue;
    // Prefer uploads from the last day so an old meeting of the same
    // teams never gets posted by mistake.
    const recent = usable.filter((v) => parseAgoMinutes(v.ago) <= 1440);
    const pool = recent.length ? recent : usable;
    const hasScores = match.homeScore !== "" && match.homeScore != null;
    const scoreStrs = hasScores
      ? [`${match.homeScore}-${match.awayScore}`, `${match.homeScore} - ${match.awayScore}`]
      : [];
    const hasScore = (v) => scoreStrs.some((s) => (v.title || "").includes(s));
    return pickBestVideo(pool, hasScore);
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
        const text = `🎬 *Highlights* — ${scoreLine(job.match)}\n${video.url}`;
        for (const jid of groups) {
          await sock.sendMessage(jid, { text }).catch((e) =>
            console.error("[liveScores highlights send]", e.message),
          );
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
const CLIP_MAX_TRIES = 6;
const CLIP_CHECK_MS = 60_000;

// huntId -> { match, goal, tries, nextTryAt }
const pendingClips = new Map();
let checkingClips = false;
let clipSeq = 0;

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
              for (const jid of groups) {
                await sock
                  .sendMessage(jid, { video: buffer, mimetype: "video/mp4", caption })
                  .catch((e) => console.error("[liveScores telegram goal send]", e.message));
              }
              await markTelegramSeen(post, { usedFor: `${job.match.home} vs ${job.match.away}` });
              sent = true;
              console.log(`[liveScores] telegram goal video posted for ${job.match.home} vs ${job.match.away} from ${post.key}`);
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
        // Last resort only: one strict YouTube hunt, link as before.
        try {
          const video = await findGoalClip(job.match, job.goal);
          if (video) {
            const sock = getSock();
            if (sock?.user) {
              const groups = await enabledGroups();
              const who = job.goal.player ? `${job.goal.player}${job.goal.minute ? ` (${job.goal.minute})` : ""}: ` : "";
              const text = `🎥 *Goal video*: ${who}${scoreLine(job.match)}\n${video.url}`;
              for (const jid of groups) {
                await sock.sendMessage(jid, { text }).catch((e) =>
                  console.error("[liveScores clip send]", e.message),
                );
              }
              console.log(`[liveScores] youtube goal link posted for ${job.match.home} vs ${job.match.away}`);
            }
          }
        } catch (err) {
          console.error("[liveScores] clip search failed:", err.message);
        }
        pendingClips.delete(id);
      } else {
        job.nextTryAt = now + CLIP_RETRY_MS;
      }
    }
  } finally {
    checkingClips = false;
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

    const espnMatches = [];
    for (const league of LEAGUES) {
      try {
        espnMatches.push(...(await fetchLeague(league)));
      } catch (err) {
        console.error(`[liveScores] ESPN fetch ${league.code} failed:`, err.message);
      }
    }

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
      // New goal(s): start hunting the goal video (Telegram first, YouTube last)
      if (prev && m.goals.length > prev.goals.length) {
        for (const goal of m.goals.slice(prev.goals.length)) {
          pendingClips.set(`clip${++clipSeq}`, {
            match: m,
            goal,
            tries: 0,
            nextTryAt: Date.now() + CLIP_FIRST_TRY_MS,
            goalTimeMs: Date.now(),
            scoreHome: m.homeScore,
            scoreAway: m.awayScore,
          });
        }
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
        await sock.sendMessage(jid, { text }).catch((e) =>
          console.error("[liveScores send]", e.message),
        );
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

// On-demand text for the -scores command: today's top-5-league matches.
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

const getTodayScoresText = async () => {
  const sections = [];
  for (const league of LEAGUES) {
    let matches = [];
    try {
      matches = await fetchLeague(league);
    } catch {
      continue;
    }
    if (!matches.length) continue;
    const lines = matches.map((m) => {
      if (m.state === "pre") return `🕐 ${formatKickoffWAT(m.date)} — ${m.home} vs ${m.away}`;
      if (m.state === "post") return `🏁 FT — ${m.home} ${m.homeScore}-${m.awayScore} ${m.away}`;
      const tag = m.detail === "HT" ? "HT" : m.clock || "LIVE";
      return `🔴 ${tag} — ${m.home} ${m.homeScore}-${m.awayScore} ${m.away}`;
    });
    sections.push(`${league.flag} *${league.name}*\n${lines.join("\n")}`);
  }
  if (!sections.length) return "⚽ No top-5-league matches found for today.";
  return `⚽ *Today's matches* (top 5 leagues)\n━━━━━━━━━━━━━━━━\n${sections.join("\n\n")}`;
};

export { startLiveScores, getTodayScoresText, diffMatch, parseMatch, findHighlights, findGoalClip, fetchFlashscore, fetchIncidents, mergeSources };
