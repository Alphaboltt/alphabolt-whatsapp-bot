// League tables for Europe's top 5 leagues (Alphabolt, 2026-12-06).
// Data: ESPN public standings API (same source family as liveScores).
// Cached for 5 minutes per league so repeated -table calls stay cheap.

const LEAGUES = [
  { code: "eng.1", name: "Premier League", flag: "🏴󠁧󠁢󠁥󠁮󠁧󠁿", keys: ["epl", "premier", "premierleague", "england", "eng", "pl"] },
  { code: "esp.1", name: "La Liga", flag: "🇪🇸", keys: ["laliga", "spain", "esp", "la"] },
  { code: "ita.1", name: "Serie A", flag: "🇮🇹", keys: ["seriea", "italy", "ita", "serie"] },
  { code: "ger.1", name: "Bundesliga", flag: "🇩🇪", keys: ["bundesliga", "germany", "ger", "bundes"] },
  { code: "fra.1", name: "Ligue 1", flag: "🇫🇷", keys: ["ligue1", "france", "fra", "ligue"] },
];

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // code -> { at, text }

export const resolveLeague = (raw = "") => {
  const key = String(raw).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!key) return null;
  return LEAGUES.find((l) => l.keys.includes(key)) || null;
};

export const leagueMenuText = (prefix = "-") =>
  `🏆 *League Tables*\n━━━━━━━━━━━━━━━━\n` +
  LEAGUES.map((l) => `${l.flag} ${prefix}table ${l.keys[0]} — ${l.name}`).join("\n") +
  `\n\nOr just type ${prefix}epl, ${prefix}laliga, ${prefix}seriea, ${prefix}bundesliga, ${prefix}ligue1.`;

const stat = (entry, name) => entry.stats?.find((s) => s.name === name)?.value ?? 0;

const fetchTableText = async (league) => {
  const res = await fetch(`https://site.api.espn.com/apis/v2/sports/soccer/${league.code}/standings`, {
    signal: AbortSignal.timeout(15000),
    headers: { ...BROWSER_HEADERS, Accept: "application/json, text/plain, */*", Referer: "https://www.espn.com/" },
  });
  if (!res.ok) throw new Error(`ESPN standings ${league.code} HTTP ${res.status}`);
  const data = await res.json();
  const entries = data.children?.[0]?.standings?.entries || [];
  if (!entries.length) throw new Error(`No standings entries for ${league.code}`);

  const rows = entries
    .map((e) => ({
      rank: stat(e, "rank"),
      team: e.team?.shortDisplayName || e.team?.displayName || "?",
      played: stat(e, "gamesPlayed"),
      wins: stat(e, "wins"),
      draws: stat(e, "ties"),
      losses: stat(e, "losses"),
      gd: stat(e, "pointDifferential"),
      pts: stat(e, "points"),
    }))
    .sort((a, b) => a.rank - b.rank);

  const gdText = (gd) => (gd > 0 ? `+${gd}` : `${gd}`);
  const pad = (v, n) => String(v).padEnd(n);
  const padL = (v, n) => String(v).padStart(n);
  const total = rows.length;
  // Zone markers: 🟩 Champions League, 🟦 Europe, 🟥 relegation (bottom 3;
  // 18-team leagues drop 2 + 1 playoff, marked 🟨).
  const zone = (rank) => {
    if (rank <= 4) return "🟩";
    if (rank <= 6) return "🟦";
    if (total === 18 && rank === 16) return "🟨";
    if (rank > total - 3) return "🟥";
    return "⬜";
  };

  const header = `${pad("#", 3)}${pad("Team", 15)}${padL("P", 3)}${padL("W", 3)}${padL("D", 3)}${padL("L", 3)}${padL("GD", 4)}${padL("Pts", 4)}`;
  const lines = rows.map((r) => {
    const team = r.team.length > 14 ? r.team.slice(0, 14) : r.team;
    return `${zone(r.rank)} ${pad(r.rank, 3)}${pad(team, 15)}${padL(r.played, 3)}${padL(r.wins, 3)}${padL(r.draws, 3)}${padL(r.losses, 3)}${padL(gdText(r.gd), 4)}${padL(r.pts, 4)}`;
  });

  return (
    `${league.flag} *${league.name} Table* 🏆\n` +
    "```\n" +
    header +
    "\n" +
    lines.join("\n") +
    "\n```\n" +
    `🟩 Champions League · 🟦 Europe · 🟥 Relegation`
  );
};

export const getTableText = async (league) => {
  const hit = cache.get(league.code);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  const text = await fetchTableText(league);
  cache.set(league.code, { at: Date.now(), text });
  return text;
};
