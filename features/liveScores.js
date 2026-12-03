// Live football score updates for groups (Alphabolt, 2026-12-03).
// Watches Europe's top 5 leagues and posts kickoff / goal / red card / HT / FT
// updates to every group that turned the feature on (-toggle livescore on).
// Data: ESPN's public scoreboard (no key needed). Polls once a minute, so a
// goal lands in the group within about a minute of ESPN showing it.

import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import yts from "yt-search";

const LEAGUES = [
  { code: "eng.1", name: "Premier League", flag: "🏴󠁧󠁢󠁥󠁮󠁧󠁿" },
  { code: "esp.1", name: "La Liga", flag: "🇪🇸" },
  { code: "ita.1", name: "Serie A", flag: "🇮🇹" },
  { code: "ger.1", name: "Bundesliga", flag: "🇩🇪" },
  { code: "fra.1", name: "Ligue 1", flag: "🇫🇷" },
];

const POLL_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;

// matchId -> last known state
const state = new Map();
let started = false;
let polling = false;

const fetchLeague = async (league) => {
  const res = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.code}/scoreboard`,
    {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      // ESPN's edge 403s bare fetch clients; browser-like headers pass (verified 2026-12-03)
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: "https://www.espn.com/",
      },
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

  const details = c.details || [];
  const goals = details
    .filter((d) => (d.scoreValue || 0) > 0)
    .map((d) => ({
      teamId: d.team?.id,
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
      penalty: /penalty/i.test(d.type?.text || ""),
      ownGoal: /own goal/i.test(d.type?.text || ""),
    }));
  const reds = details
    .filter((d) => d.redCard || /red card/i.test(d.type?.text || ""))
    .map((d) => ({
      teamId: d.team?.id,
      player: d.athletesInvolved?.[0]?.displayName || "",
      minute: d.clock?.displayValue || "",
    }));

  return {
    id: e.id,
    league,
    home: home.team?.shortDisplayName || home.team?.displayName || "Home",
    away: away.team?.shortDisplayName || away.team?.displayName || "Away",
    homeFull: home.team?.displayName || home.team?.shortDisplayName || "Home",
    awayFull: away.team?.displayName || away.team?.shortDisplayName || "Away",
    homeId: home.team?.id,
    awayId: away.team?.id,
    homeScore: parseInt(home.score, 10) || 0,
    awayScore: parseInt(away.score, 10) || 0,
    state: c.status?.type?.state || "pre", // pre | in | post
    detail: c.status?.type?.detail || "",
    clock: c.status?.displayClock || "",
    date: c.date || e.date || "",
    goals,
    reds,
  };
};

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

// --- Match highlights (Alphabolt, 2026-12-03) ---
// Per-goal video files are not available free, so after full time the bot hunts
// for the official highlights on YouTube and posts the link to the group, so
// nobody has to go searching for it themselves.
const HIGHLIGHT_FIRST_TRY_MS = 20 * 60_000; // official highlights land ~30-120 min after FT
const HIGHLIGHT_RETRY_MS = 30 * 60_000;
const HIGHLIGHT_MAX_TRIES = 5;
const HIGHLIGHT_CHECK_MS = 5 * 60_000;
const TRUSTED_CHANNELS = [
  "premier league", "laliga", "serie a", "bundesliga", "ligue 1",
  "sky sports", "tnt sports", "espn fc", "espn uk", "bein sports",
  "nbc sports", "cbs sports golazo", "onefootball", "amazon prime video sport",
];

// matchId -> { match, tries, nextTryAt }
const pendingHighlights = new Map();
let checkingHighlights = false;

const titleHasTeam = (title, full, short) =>
  title.includes((full || "").toLowerCase()) || title.includes((short || "").toLowerCase());

const findHighlights = async (match) => {
  const queries = [
    `${match.homeFull} vs ${match.awayFull} highlights`,
    `${match.homeFull} ${match.awayFull} highlights`,
  ];
  for (const query of queries) {
    const r = await yts(query);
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
    // Prefer uploads from the last few hours so an old meeting of the same
    // teams never gets posted by mistake.
    const recent = usable.filter((v) => /minute|hour/i.test(v.ago || ""));
    const pool = recent.length ? recent : usable;
    const scoreStrs = [
      `${match.homeScore}-${match.awayScore}`,
      `${match.homeScore} - ${match.awayScore}`,
    ];
    const hasScore = (v) => scoreStrs.some((s) => (v.title || "").includes(s));
    const isTrusted = (v) =>
      TRUSTED_CHANNELS.some((ch) => (v.author?.name || "").toLowerCase().includes(ch));
    return (
      pool.find((v) => isTrusted(v) && hasScore(v)) ||
      pool.find(isTrusted) ||
      pool.find(hasScore) ||
      pool[0]
    );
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

const pollOnce = async () => {
  if (polling) return;
  polling = true;
  try {
    const all = [];
    for (const league of LEAGUES) {
      try {
        all.push(...(await fetchLeague(league)));
      } catch (err) {
        console.error(`[liveScores] fetch ${league.code} failed:`, err.message);
      }
    }
    if (!all.length) return;

    const updates = [];
    const seen = new Set();
    for (const m of all) {
      seen.add(m.id);
      const prev = state.get(m.id);
      updates.push(...diffMatch(prev, m));
      // Full time just happened: start hunting for the official highlights
      if (prev && prev.state !== "post" && m.state === "post" && !pendingHighlights.has(m.id)) {
        pendingHighlights.set(m.id, { match: m, tries: 0, nextTryAt: Date.now() + HIGHLIGHT_FIRST_TRY_MS });
      }
      state.set(m.id, m);
    }
    // Drop matches ESPN no longer lists (day rolled over)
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
  // Seed current state first (no posts), then poll every minute.
  pollOnce()
    .then(() => console.log(`[liveScores] started, tracking ${state.size} matches`))
    .catch((e) => console.error("[liveScores] seed failed:", e.message));
  setInterval(pollOnce, POLL_MS).unref();
  setInterval(checkHighlights, HIGHLIGHT_CHECK_MS).unref();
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

export { startLiveScores, getTodayScoresText, diffMatch, parseMatch, findHighlights };
