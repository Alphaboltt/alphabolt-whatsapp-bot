// Football news source definitions for the news engine (features/footballNews.js).
// Every publication feed below was verified live from this server on 2026-12-04
// (HTTP 200 + real <item> entries). Sources with no usable public RSS feed are
// listed as inactive with the reason, never with an invented endpoint.
//
// Journalists: X blocks bots and the X API needs a valid bearer token, so the
// working route is Google News RSS name searches (aggregates outlets quoting
// them). If TWITTER_BEARER_TOKEN / X_BEARER_TOKEN is set and valid, the engine
// also polls the official X API recent-search endpoint per handle.

const GNEWS = (q) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const PUBLICATIONS = [
  { id: "bbc-football", name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/rss.xml", kind: "publication", lang: "en" },
  { id: "bbc-pl", name: "BBC Premier League", url: "https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", kind: "publication", lang: "en" },
  { id: "bbc-ucl", name: "BBC Champions League", url: "https://feeds.bbci.co.uk/sport/football/champions-league/rss.xml", kind: "publication", lang: "en" },
  { id: "sky", name: "Sky Sports", url: "https://www.skysports.com/rss/11095", kind: "publication", lang: "en" },
  { id: "espn", name: "ESPN", url: "https://www.espn.com/espn/rss/soccer/news", kind: "publication", lang: "en" },
  { id: "guardian", name: "The Guardian", url: "https://www.theguardian.com/football/rss", kind: "publication", lang: "en" },
  { id: "athletic", name: "The Athletic", url: "https://www.nytimes.com/athletic/rss/football/", kind: "publication", lang: "en" },
  { id: "cbs", name: "CBS Sports", url: "https://www.cbssports.com/rss/headlines/soccer/", kind: "publication", lang: "en" },
  { id: "marca", name: "MARCA", url: "https://e00-marca.uecdn.es/rss/futbol.xml", kind: "publication", lang: "es" },
  { id: "as", name: "AS", url: "https://feeds.as.com/mrss-s/pages/as/site/en.as.com/portada/", kind: "publication", lang: "en" },
  { id: "mundo", name: "Mundo Deportivo", url: "https://www.mundodeportivo.com/rss/futbol.xml", kind: "publication", lang: "es" },
  { id: "relevo", name: "Relevo", url: "https://www.relevo.com/rss/", kind: "publication", lang: "es" },
  { id: "90min", name: "90min", url: "https://www.90min.com/posts.rss", kind: "publication", lang: "en" },
  { id: "football-italia", name: "Football Italia", url: "https://www.football-italia.net/rss.xml", kind: "publication", lang: "en" },
];

// No usable public RSS feed found (checked 2026-12-04). Kept listed so
// -fnews sources can report them honestly as pending another integration.
const INACTIVE_PUBLICATIONS = [
  { id: "lequipe", name: "L'Équipe", reason: "No public RSS feed found (actu_rss endpoints return no items)" },
  { id: "goal", name: "GOAL", reason: "No public RSS feed found (feeds endpoints return no items)" },
  { id: "bild", name: "BILD", reason: "No public football RSS feed found" },
  { id: "onefootball", name: "OneFootball", reason: "No public RSS feed found" },
];

// Transfer journalists / insiders. x = official X handle (used only when a
// valid X API bearer token is configured). query = Google News name search,
// the working monitoring route.
const JOURNALISTS = [
  { name: "Fabrizio Romano", x: "FabrizioRomano", query: '"Fabrizio Romano"' },
  { name: "David Ornstein", x: "David_Ornstein", query: '"David Ornstein"' },
  { name: "Ben Jacobs", x: "JacobsBen", query: '"Ben Jacobs" transfer' },
  { name: "Florian Plettenberg", x: "Plettigoal", query: '"Florian Plettenberg"' },
  { name: "Gianluca Di Marzio", x: "DiMarzio", query: '"Gianluca Di Marzio"' },
  { name: "Matteo Moretto", x: "MatteMoretto", query: '"Matteo Moretto"' },
  { name: "Christian Falk", x: "cfbayern", query: '"Christian Falk" Bayern' },
  { name: "Sami Mokbel", x: "SamiMokbel81_DM", query: '"Sami Mokbel"' },
  { name: "Simon Stone", x: "sistoney67", query: '"Simon Stone" football' },
  { name: "James Olley", x: "JamesOlley", query: '"James Olley" football' },
  { name: "Mark Ogden", x: "MarkOgden_", query: '"Mark Ogden" football' },
  { name: "Miguel Delaney", x: "MiguelDelaney", query: '"Miguel Delaney"' },
  { name: "Sacha Tavolieri", x: "sachatavolieri", query: '"Sacha Tavolieri"' },
  { name: "Gerard Romero", x: "GerardRomero", query: '"Gerard Romero"' },
  { name: "Mario Cortegana", x: "MarioCortegana", query: '"Mario Cortegana"' },
  { name: "Arancha Rodríguez", x: "AranchaMOBILE", query: '"Arancha Rodríguez"' },
  { name: "César Luis Merlo", x: "CLMerlo", query: '"César Luis Merlo"' },
  { name: "Fabrice Hawkins", x: "FabriceHawkins", query: '"Fabrice Hawkins"' },
];

const journalistFeeds = () =>
  JOURNALISTS.map((j) => ({
    id: `journo-${j.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: j.name,
    journalist: j.name,
    x: j.x,
    url: GNEWS(j.query),
    kind: "journalist",
    lang: "en",
  }));

export { PUBLICATIONS, INACTIVE_PUBLICATIONS, JOURNALISTS, journalistFeeds, GNEWS };
