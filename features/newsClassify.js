// News classification for the football news engine: categories, credibility,
// duplicate-detection helpers, and club/player extraction. Pure functions,
// no I/O, so they are unit-testable (scripts/test-football-news.mjs).

const CATEGORIES = [
  "breaking",
  "transfer",
  "confirmed-signing",
  "rumour",
  "premier-league",
  "champions-league",
  "la-liga",
  "serie-a",
  "bundesliga",
  "ligue-1",
  "international",
  "african",
  "nigerian",
  "injury",
  "manager",
  "club-announcement",
  "match-report",
  "business",
  "disciplinary",
  "womens",
];

const CATEGORY_LABELS = {
  breaking: "Breaking News",
  transfer: "Transfer News",
  "confirmed-signing": "Confirmed Signing",
  rumour: "Transfer Rumour",
  "premier-league": "Premier League",
  "champions-league": "Champions League",
  "la-liga": "La Liga",
  "serie-a": "Serie A",
  bundesliga: "Bundesliga",
  "ligue-1": "Ligue 1",
  international: "International Football",
  african: "African Football",
  nigerian: "Nigerian Football",
  injury: "Injury Update",
  manager: "Managerial Change",
  "club-announcement": "Club Announcement",
  "match-report": "Match Report",
  business: "Football Business",
  disciplinary: "Disciplinary News",
  womens: "Women's Football",
};

// English + Spanish keyword rules (MARCA/Mundo/Relevo feeds are Spanish).
const RULES = [
  ["injury", /\b(injur(y|ed|ies)|ruled out|sidelined|hamstring|acl|cruciate|fracture|broken (leg|ankle|foot)|fitness doubt|lesión|lesionado|baja por lesión)\b/i],
  ["manager", /\b(sack(s|ed)?|dismissed|appointed|new (manager|head coach)|resigns|steps down|interim (manager|coach)|managerial|destituido|nuevo entrenador)\b/i],
  ["disciplinary", /\b(banned|ban|suspended|suspension|charged|red card|sent off|disciplinary|fa charge|fine[sd]?|sanción|sancionado)\b/i],
  ["business", /\b(takeover|revenue|profit|loss(es)?|sponsorship|kit deal|broadcast(ing)? deal|tv rights|ticket prices|financial|accounts|takeover bid)\b/i],
  ["womens", /\b(women'?s|wsl|nwsl|female|femenino|femenina)\b/i],
  ["nigerian", /\b(nigeria|nigerian|super eagles|super falcons|npfl|osimhen|lookman|chukwueze|iwobi|ndidi|bassey|aina|simon|boniface|oshimen)\b/i],
  ["african", /\b(africa|african|afcon|caf|morocco|senegal|ghana|cameroon|egypt|algeria|ivory coast|salah|mahrez|mané|mane|kudus|partey|diallo)\b/i],
  ["champions-league", /\b(champions league|ucl|european cup)\b/i],
  ["premier-league", /\b(premier league|epl|english premier)\b/i],
  ["la-liga", /\b(la ?liga|spanish league|laliga)\b/i],
  ["serie-a", /\b(serie a|italian league|calcio)\b/i],
  ["bundesliga", /\b(bundesliga|german league)\b/i],
  ["ligue-1", /\b(ligue 1|french league)\b/i],
  ["international", /\b(world cup|euro 20\d\d|international|national team|qualifier|friendly|fifa|uefa nations)\b/i],
  ["match-report", /\b(beat|defeat(ed|s)?|win|won|draw|drew|victory|full[- ]time|match report|thrash|rout|comeback|gana|victoria|empate)\b/i],
];

const TRANSFER_RE = /\b(transfer|sign(ing|ed|s)?|deal|move|join(s|ed|ing)?|bid|offer|fee|contract|loan|swap|free agent|linked|target|fichaje|ficha|traspaso|cesión|renueva)\b/i;
const CONFIRMED_RE = /\b(confirm(s|ed)?|official(ly)?|announce[sd]?|completes? (the )?(signing|move|transfer|deal)|done deal|here we go|sealed|unveil(ed|s)?|present(ed|s)? (as|new)|oficial|confirmado|anuncia)\b/i;
const RUMOUR_RE = /\b(linked|interested|reportedly|rumou?r|eyeing|could|set to|close to|talks|monitoring|target|want(s|ed)?|considering|weighing|in talks|approach(ed)?|suena|interés|interesa|podría)\b/i;
const BREAKING_RE = /\b(confirmed|official|done deal|here we go|sacked|appointed|signs|signed|completes|agrees? (deal|terms)|medical (booked|passed|done)|oficial|confirmado)\b/i;

// Credibility levels:
//  confirmed  - official/confirmed language from a reputable source (Level 1)
//  report     - attributed journalist report (Level 2)
//  developing - same story from 2+ reputable outlets (Level 3)
//  rumour     - single-source rumour language (Level 4)
//  news       - ordinary reputable reporting (no rumour/confirmed markers)
const classifyCredibility = (item, clusterOutlets = 1) => {
  const text = `${item.title} ${item.desc || ""}`;
  if (CONFIRMED_RE.test(text)) return "confirmed";
  if (item.journalist) return "report";
  if (RUMOUR_RE.test(text) && TRANSFER_RE.test(text)) return "rumour";
  if (clusterOutlets >= 2) return "developing";
  return "news";
};

const STATUS_LABELS = {
  confirmed: "Confirmed ✅",
  report: "Report 🗞️",
  developing: "Developing 🔄",
  rumour: "Rumour 🔁",
  news: "News 📰",
};

const classifyCategory = (item, credibility) => {
  const text = `${item.title} ${item.desc || ""}`;
  const tags = [];
  for (const [cat, re] of RULES) if (re.test(text)) tags.push(cat);
  const isTransfer = TRANSFER_RE.test(text);
  if (credibility === "rumour") tags.unshift("rumour");
  else if (isTransfer && credibility === "confirmed") tags.unshift("confirmed-signing");
  else if (isTransfer) tags.unshift("transfer");
  if (credibility === "confirmed" && BREAKING_RE.test(text)) tags.unshift("breaking");
  if (!tags.length) tags.push("match-report");
  return { primary: tags[0], tags: [...new Set(tags)] };
};

const isBreaking = (item, credibility, category) =>
  credibility === "confirmed" || category.primary === "breaking" || category.primary === "confirmed-signing" ||
  (category.primary === "manager" && BREAKING_RE.test(item.title));

// --- Duplicate detection -------------------------------------------------

const STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "as", "at", "by",
  "with", "from", "after", "before", "over", "under", "new", "says", "say", "said",
  "will", "has", "have", "had", "is", "are", "was", "were", "be", "been", "it", "its",
  "he", "she", "they", "his", "her", "their", "this", "that", "but", "not", "no",
]);

const headlineTokens = (title) =>
  new Set(
    (title || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );

const tokenSimilarity = (a, b) => {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
};

const sameStory = (tokensA, tokensB, threshold = 0.5) => tokenSimilarity(tokensA, tokensB) >= threshold;

const titleKey = (title) => (title || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Canonical article id: strip tracking params/fragments so the same article
// shared with different query strings still dedupes.
const canonicalUrl = (url) => {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const p of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref|cmpid|output)/i.test(p)) u.searchParams.delete(p);
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return (url || "").trim();
  }
};

// --- Club / player extraction (only when confident) ----------------------

const CLUB_NAMES = [
  "Manchester United", "Manchester City", "Liverpool", "Arsenal", "Chelsea",
  "Tottenham Hotspur", "Tottenham", "Newcastle United", "Newcastle", "Aston Villa",
  "West Ham United", "West Ham", "Brighton", "Everton", "Leicester City", "Leicester",
  "Wolverhampton Wanderers", "Wolves", "Fulham", "Brentford", "Crystal Palace",
  "Nottingham Forest", "Bournemouth", "Leeds United", "Sunderland", "Burnley",
  "Real Madrid", "Barcelona", "Atlético Madrid", "Atletico Madrid", "Sevilla",
  "Valencia", "Real Betis", "Villarreal", "Real Sociedad", "Athletic Club",
  "Bayern Munich", "Borussia Dortmund", "Dortmund", "RB Leipzig", "Leipzig",
  "Bayer Leverkusen", "Leverkusen", "Paris Saint-Germain", "PSG", "Monaco",
  "Marseille", "Lyon", "Inter Milan", "Inter", "AC Milan", "Milan", "Juventus",
  "Napoli", "Roma", "Lazio", "Atalanta", "Fiorentina", "Ajax", "PSV", "Porto",
  "Benfica", "Sporting CP", "Celtic", "Rangers", "Galatasaray", "Fenerbahçe",
  "Al-Nassr", "Al-Hilal", "Al-Ittihad", "Inter Miami", "LA Galaxy",
];

const extractClub = (title) => {
  const t = ` ${title || ""} `;
  for (const club of CLUB_NAMES) {
    if (new RegExp(`\\b${club.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t)) return club;
  }
  return "";
};

// "X signs for Y", "X joins Y", "X completes move to Y" - name must look like
// a person (2-3 capitalised words) at the start of the headline.
const extractPlayer = (title) => {
  const m = (title || "").match(
    /^([A-ZÀ-Þ][\w'’.-]+(?:\s+[A-ZÀ-Þ][\w'’.-]+){1,2})\s+(?:signs|joins|completes|agrees|seals|moves|returns|extends|signs new|pens)\b/,
  );
  return m ? m[1].trim() : "";
};

// Europe's top 5 leagues filter (Alphabolt, 2026-12-04): a story passes if
// it is tagged with a top-5 league or the Champions League, or it is about
// a top-5 league club. Clubs outside the top 5 (Ajax, Porto, Galatasaray,
// Saudi/MLS clubs...) do not pass on club alone.
const TOP5_TAGS = ["premier-league", "la-liga", "serie-a", "bundesliga", "ligue-1", "champions-league"];
const TOP5_CLUBS = new Set([
  "Manchester United", "Manchester City", "Liverpool", "Arsenal", "Chelsea",
  "Tottenham Hotspur", "Tottenham", "Newcastle United", "Newcastle", "Aston Villa",
  "West Ham United", "West Ham", "Brighton", "Everton", "Leicester City", "Leicester",
  "Wolverhampton Wanderers", "Wolves", "Fulham", "Brentford", "Crystal Palace",
  "Nottingham Forest", "Bournemouth", "Leeds United", "Sunderland", "Burnley",
  "Real Madrid", "Barcelona", "Atlético Madrid", "Atletico Madrid", "Sevilla",
  "Valencia", "Real Betis", "Villarreal", "Real Sociedad", "Athletic Club",
  "Bayern Munich", "Borussia Dortmund", "Dortmund", "RB Leipzig", "Leipzig",
  "Bayer Leverkusen", "Leverkusen", "Paris Saint-Germain", "PSG", "Monaco",
  "Marseille", "Lyon", "Inter Milan", "Inter", "AC Milan", "Milan", "Juventus",
  "Napoli", "Roma", "Lazio", "Atalanta", "Fiorentina",
]);

const isTop5 = (item, category) => {
  if (category.tags.some((t) => TOP5_TAGS.includes(t))) return true;
  const club = extractClub(item.title);
  if (club && TOP5_CLUBS.has(club)) return true;
  // Headline may mention a top-5 club that extractClub missed (e.g. second club)
  const t = ` ${item.title || ""} `;
  for (const c of TOP5_CLUBS) {
    if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t)) return true;
  }
  return false;
};

export {
  CATEGORIES,
  CATEGORY_LABELS,
  STATUS_LABELS,
  classifyCategory,
  classifyCredibility,
  isBreaking,
  headlineTokens,
  tokenSimilarity,
  sameStory,
  titleKey,
  canonicalUrl,
  extractClub,
  extractPlayer,
  isTop5,
};
