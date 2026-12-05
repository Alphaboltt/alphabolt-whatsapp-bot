// Bet prediction engine: ESPN fixtures + standings + last-5 form,
// turned into a simple model pick (1X2, goals lean, BTTS lean).
// Predictions are opinions from form data, never guarantees.

const LEAGUES = [
  { code: "eng.1", name: "Premier League" },
  { code: "esp.1", name: "La Liga" },
  { code: "ita.1", name: "Serie A" },
  { code: "ger.1", name: "Bundesliga" },
  { code: "fra.1", name: "Ligue 1" },
];

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "application/json, text/plain, */*",
  Referer: "https://www.espn.com/",
};

const fetchJson = async (url) => {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`ESPN HTTP ${res.status}`);
  return res.json();
};

const lagosDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" }).replace(/-/g, "");
};

const fetchMatches = async (datesParam) => {
  const all = [];
  for (const league of LEAGUES) {
    try {
      const data = await fetchJson(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.code}/scoreboard?dates=${datesParam}`,
      );
      for (const e of data.events || []) {
        const c = e.competitions?.[0];
        if (!c) continue;
        const home = c.competitors?.find((x) => x.homeAway === "home") || c.competitors?.[0];
        const away = c.competitors?.find((x) => x.homeAway === "away") || c.competitors?.[1];
        if (!home || !away) continue;
        all.push({
          id: e.id,
          league,
          home: home.team?.displayName || "Home",
          away: away.team?.displayName || "Away",
          homeId: home.team?.id,
          awayId: away.team?.id,
          kickoff: c.date || e.date || "",
          state: c.status?.type?.state || "pre",
          homeScore: parseInt(home.score, 10) || 0,
          awayScore: parseInt(away.score, 10) || 0,
        });
      }
    } catch (err) {
      console.warn(`[betPredict] ${league.code} fixtures failed:`, err.message);
    }
  }
  return all;
};

const standingsCache = new Map(); // league code -> { at, map }
const fetchStandings = async (leagueCode) => {
  const hit = standingsCache.get(leagueCode);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.map;
  const data = await fetchJson(
    `https://site.api.espn.com/apis/v2/sports/soccer/${leagueCode}/standings`,
  );
  const entries = data.children?.[0]?.standings?.entries || [];
  const map = new Map();
  entries.forEach((en, i) => {
    const stats = {};
    for (const s of en.stats || []) stats[s.name] = s.value;
    map.set(en.team?.id, {
      pos: i + 1,
      points: stats.points ?? 0,
      played: stats.gamesPlayed ?? 0,
      gf: stats.pointsFor ?? 0,
      ga: stats.pointsAgainst ?? 0,
    });
  });
  standingsCache.set(leagueCode, { at: Date.now(), map });
  return map;
};

const fetchForm = async (leagueCode, teamId) => {
  try {
    const data = await fetchJson(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueCode}/teams/${teamId}/schedule`,
    );
    const done = (data.events || []).filter(
      (e) => e.competitions?.[0]?.status?.type?.completed,
    );
    const last5 = done.slice(-5);
    let pts = 0, gf = 0, ga = 0, scored = 0;
    const letters = [];
    for (const e of last5) {
      const c = e.competitions[0];
      const me = c.competitors.find((x) => x.team?.id === teamId);
      const opp = c.competitors.find((x) => x.team?.id !== teamId);
      const my = parseInt(me?.score?.value ?? me?.score, 10) || 0;
      const op = parseInt(opp?.score?.value ?? opp?.score, 10) || 0;
      gf += my; ga += op;
      if (my > 0) scored++;
      if (my > op) { pts += 3; letters.push("W"); }
      else if (my === op) { pts += 1; letters.push("D"); }
      else letters.push("L");
    }
    return { pts, gf, ga, scored, played: last5.length, letters: letters.join("") };
  } catch (err) {
    console.warn(`[betPredict] form ${teamId} failed:`, err.message);
    return { pts: 0, gf: 0, ga: 0, scored: 0, played: 0, letters: "" };
  }
};

const predict = (match, hStand, aStand, hForm, aForm) => {
  // Form points (0-15) + league position edge + home advantage.
  let edge = (hForm.pts - aForm.pts) + ((aStand?.pos || 10) - (hStand?.pos || 10)) * 0.25 + 1.2;
  const pHome = Math.min(0.78, Math.max(0.12, 0.42 + edge * 0.045));
  const pAway = Math.min(0.78, Math.max(0.10, 0.34 - edge * 0.04));
  const pDraw = Math.max(0.08, 1 - pHome - pAway);
  const pick = pHome >= pAway && pHome >= pDraw ? "1" : pAway >= pDraw ? "2" : "X";
  const pickProb = pick === "1" ? pHome : pick === "2" ? pAway : pDraw;

  const hAvg = hStand?.played ? (hStand.gf + hStand.ga) / hStand.played : 2.4;
  const aAvg = aStand?.played ? (aStand.gf + aStand.ga) / aStand.played : 2.4;
  const expGoals = (hAvg + aAvg) / 2;
  const goalsLean = expGoals >= 2.9 ? "Over 2.5" : expGoals <= 2.1 ? "Under 2.5" : "Over 1.5";
  const btts =
    hForm.played && aForm.played && hForm.scored / hForm.played >= 0.6 && aForm.scored / aForm.played >= 0.6
      ? "BTTS Yes"
      : "BTTS No lean";

  return { pick, pickProb: Math.round(pickProb * 100), goalsLean, btts, expGoals: expGoals.toFixed(1) };
};

const kickoffWAT = (iso) => {
  try {
    return new Date(iso).toLocaleTimeString("en-GB", {
      timeZone: "Africa/Lagos",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
};

const buildPredictions = async ({ teamQuery = "", max = 8 } = {}) => {
  let matches = await fetchMatches(lagosDate(0));
  if (teamQuery) {
    const tomorrow = await fetchMatches(lagosDate(1));
    matches = [...matches, ...tomorrow];
    const q = teamQuery.toLowerCase();
    matches = matches.filter(
      (m) => m.home.toLowerCase().includes(q) || m.away.toLowerCase().includes(q),
    );
  }
  matches = matches.filter((m) => m.state !== "post").slice(0, max);
  if (!matches.length) return null;

  const lines = [];
  for (const m of matches) {
    const standings = await fetchStandings(m.league.code).catch(() => new Map());
    const [hForm, aForm] = await Promise.all([
      fetchForm(m.league.code, m.homeId),
      fetchForm(m.league.code, m.awayId),
    ]);
    const p = predict(m, standings.get(m.homeId), standings.get(m.awayId), hForm, aForm);
    const live = m.state === "in" ? ` (LIVE ${m.homeScore}-${m.awayScore})` : "";
    const pickName = p.pick === "1" ? m.home : p.pick === "2" ? m.away : "Draw";
    lines.push(
      `⚽ *${m.home} vs ${m.away}*${live}\n` +
        `   ${m.league.name} • ${kickoffWAT(m.kickoff)} WAT\n` +
        `   Form: ${hForm.letters || "-"} vs ${aForm.letters || "-"}\n` +
        `   🎯 Pick: *${pickName}* (${p.pick}) ${p.pickProb}% • ${p.goalsLean} • ${p.btts}`,
    );
  }
  return lines.join("\n\n");
};

// Player props from the ESPN match summary leaders: season goals,
// assists, total shots and saves per team, turned into per-match rates.
const parseNum = (s, re) => {
  const m = String(s || "").match(re);
  return m ? parseFloat(m[1]) : 0;
};

const fetchPlayerProps = async (match) => {
  const data = await fetchJson(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${match.league.code}/summary?event=${match.id}`,
  );
  const players = new Map(); // athlete id -> record
  for (const t of data.leaders || []) {
    for (const cat of t.leaders || []) {
      for (const l of cat.leaders || []) {
        const id = l.athlete?.id;
        if (!id) continue;
        const rec = players.get(id) || {
          name: l.athlete.displayName,
          team: t.team.displayName,
          goals: 0, assists: 0, shots: 0, saves: 0, matches: 0,
        };
        const dv = l.displayValue || "";
        const matches = parseNum(dv, /Matches:\s*(\d+)/);
        if (matches) rec.matches = Math.max(rec.matches, matches);
        if (cat.name === "goalsLeaders") rec.goals = parseNum(dv, /Goals:\s*(\d+)/);
        else if (cat.name === "assistsLeaders") rec.assists = parseNum(dv, /Assists:\s*(\d+)/);
        else if (cat.name === "totalShots") rec.shots = parseNum(dv, /^(\d+)/);
        else if (cat.name === "saves") rec.saves = parseNum(dv, /^(\d+)/);
        players.set(id, rec);
      }
    }
  }
  const list = [...players.values()].map((p) => ({
    ...p,
    shotsPer: p.matches ? p.shots / p.matches : 0,
    goalsPer: p.matches ? p.goals / p.matches : 0,
    assistsPer: p.matches ? p.assists / p.matches : 0,
  }));
  const top = (key, n = 3) =>
    list.filter((p) => p[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, n);

  const fmt = (arr, key, label) =>
    arr.map((p, i) => `${i + 1}. ${p.name} (${p.team}) - ${p[key].toFixed(1)} ${label}`).join("\n");

  // Shots-on-target lean: shot volume weighted by scoring threat
  // (ESPN leaders carry total shots, not on-target splits).
  const sot = list
    .filter((p) => p.shotsPer > 0)
    .map((p) => ({ ...p, sotScore: p.shotsPer * (0.35 + p.goalsPer * 0.5) }))
    .sort((a, b) => b.sotScore - a.sotScore)
    .slice(0, 3);

  const sections = [];
  const shots = top("shotsPer");
  if (shots.length) sections.push(`🎯 *Most shots (per match)*\n${fmt(shots, "shotsPer", "shots")}`);
  if (sot.length)
    sections.push(
      `🥅 *Shots on target lean*\n${sot.map((p, i) => `${i + 1}. ${p.name} (${p.team}) - ~${p.sotScore.toFixed(1)} on target`).join("\n")}`,
    );
  const scorers = top("goalsPer");
  if (scorers.length) sections.push(`⚽ *Anytime scorer lean (goals per match)*\n${fmt(scorers, "goalsPer", "goals")}`);
  const creators = top("assistsPer");
  if (creators.length) sections.push(`🅰️ *Assist lean (per match)*\n${fmt(creators, "assistsPer", "assists")}`);
  const keepers = list.filter((p) => p.saves > 0).sort((a, b) => b.saves - a.saves).slice(0, 2);
  if (keepers.length)
    sections.push(
      `🧤 *Goalkeeper saves (season)*\n${keepers.map((p, i) => `${i + 1}. ${p.name} (${p.team}) - ${p.saves} saves`).join("\n")}`,
    );
  return sections.length ? sections.join("\n\n") : null;
};

const buildPlayerProps = async (teamQuery) => {
  const q = teamQuery.toLowerCase();
  let matches = [...(await fetchMatches(lagosDate(0))), ...(await fetchMatches(lagosDate(1)))];
  matches = matches.filter(
    (m) => m.home.toLowerCase().includes(q) || m.away.toLowerCase().includes(q),
  );
  const m = matches.find((x) => x.state !== "post") || matches[0];
  if (!m) return null;
  const props = await fetchPlayerProps(m).catch((err) => {
    console.warn("[betPredict] props failed:", err.message);
    return null;
  });
  if (!props) return null;
  return { match: m, props };
};

export { buildPredictions, buildPlayerProps };
