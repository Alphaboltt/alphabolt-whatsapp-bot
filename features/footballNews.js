// Football news for groups (Alphabolt, 2026-12-03; v2 same day).
// v1 was a single 8:00am digest. Alphabolt asked for news dropping through
// the day, including from Fabrizio Romano, David Ornstein and Ben Jacobs.
// Their home is X, which blocks bots (tested), so their stories come via
// Google News RSS searches for their names (aggregates everything quoting
// them). Polls every 30 minutes, 7am-11pm WAT, posts only NEW headlines
// (seen-set persisted on disk so restarts never repost) to groups that
// turned it on (-toggle news on). -fnews pulls the latest anytime.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";

const GNEWS = (q) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const FEEDS = [
  { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  { name: "Sky Sports", url: "https://www.skysports.com/rss/11095" },
  { name: "ESPN", url: "https://www.espn.com/espn/rss/soccer/news" },
  { name: "Fabrizio Romano", journalist: "Fabrizio Romano", url: GNEWS('"Fabrizio Romano"') },
  { name: "David Ornstein", journalist: "David Ornstein", url: GNEWS('"David Ornstein"') },
  { name: "Ben Jacobs", journalist: "Ben Jacobs", url: GNEWS('"Ben Jacobs" transfer') },
];

const POLL_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const ACTIVE_FROM_WAT = 7; // 7:00am
const ACTIVE_UNTIL_WAT = 23; // 11:00pm
const MAX_PER_POST = 5;
const MAX_AGE_MS = 24 * 60 * 60_000;
const SEEN_CAP = 1000;

const SEEN_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "news-seen.json");

let started = false;
let polling = false;
let seeded = false;
let seenKeys = new Set();

const loadSeen = () => {
  try {
    const arr = JSON.parse(fs.readFileSync(SEEN_FILE, "utf8"));
    if (Array.isArray(arr)) seenKeys = new Set(arr);
  } catch {
    seenKeys = new Set();
  }
};

const saveSeen = () => {
  try {
    fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true });
    const arr = [...seenKeys].slice(-SEEN_CAP);
    const tmp = `${SEEN_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(arr));
    fs.renameSync(tmp, SEEN_FILE);
  } catch (err) {
    console.error("[footballNews] seen save failed:", err.message);
  }
};

const decodeEntities = (s) =>
  (s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/<[^>]+>/g, "")
    .trim();


// A bit of the story: clean the RSS description into a short snippet.
// Google News descriptions are HTML link lists that repeat the headline,
// so anything that looks like that (or is too short / just the title) is dropped.
const cleanSnippet = (desc, title) => {
  let t = (desc || "").replace(/\s+/g, " ").trim();
  if (!t || t.length < 30) return "";
  if (/news\.google\.com|href=/i.test(t)) return "";
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  if (norm(t).startsWith(norm(title).slice(0, 40))) {
    t = t.slice(title.length).replace(/^[-–—:,. ]+/, "").trim();
    if (t.length < 30) return "";
  }
  if (t.length > 220) t = t.slice(0, 220).replace(/\s+\S*$/, "") + "…";
  return t;
};

// WhatsApp text cannot hide a URL inside a word (no markdown links), so the
// closest clean look is a short link after "Read more:". is.gd via curl
// (same reliable route as the feeds), cached, raw link as fallback.
const shortCache = new Map();
const shortenLink = async (url) => {
  if (!url || url.length <= 40) return url;
  if (shortCache.has(url)) return shortCache.get(url);
  let out = url;
  try {
    const proc = Bun.spawn(
      ["curl", "-s", "--max-time", "10", `https://is.gd/create.php?format=simple&url=${encodeURIComponent(url)}`],
      { stdout: "pipe", stderr: "pipe" },
    );
    const text = (await new Response(proc.stdout).text()).trim();
    await proc.exited;
    if (/^https?:\/\/is\.gd\/[A-Za-z0-9]+$/.test(text)) out = text;
  } catch { /* keep raw link */ }
  shortCache.set(url, out);
  return out;
};

const parseRss = (xml, feed) => {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || [];
  for (const block of blocks) {
    let title = decodeEntities(block.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = decodeEntities(block.match(/<link>([\s\S]*?)<\/link>/)?.[1]);
    const pub = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim();
    const desc = decodeEntities(block.match(/<description>([\s\S]*?)<\/description>/)?.[1]);
    if (!title || !link) continue;
    // Google News titles end with " - Outlet Name" (hyphen or en dash); drop it
    if (feed.journalist) title = title.replace(/\s+[-–—]\s+[^-–—]+$/, "").trim();
    items.push({
      title,
      link,
      desc: cleanSnippet(desc, title),
      source: feed.name,
      journalist: feed.journalist || "",
      time: pub ? Date.parse(pub) || 0 : 0,
    });
  }
  return items;
};

// Feeds are fetched with curl as a subprocess: Bun fetch inside the
// long-running bot process times out on BBC/Sky/Google News through the
// egress proxy (ESPN/Flashscore work; standalone Bun fetch works — process
// state issue, root cause unknown). curl is reliable here (system CA store
// trusts the proxy CA), so news goes through it. Found 2026-12-03.
const fetchFeedCurl = async (feed) => {
  const proc = Bun.spawn(
    [
      "curl", "-s", "-L", "--max-time", "20",
      "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      feed.url,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const text = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0 || !text) throw new Error(`${feed.name} curl exit ${code}`);
  return parseRss(text, feed);
};

const fetchFeedBun = async (feed) => {
  const res = await fetch(feed.url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
  });
  if (!res.ok) throw new Error(`${feed.name} HTTP ${res.status}`);
  return parseRss(await res.text(), feed);
};

// curl first (reliable for BBC/Sky/Google News in-process), Bun fetch as
// fallback (ESPN's feed returns empty to curl but works via fetch).
const fetchFeedOnce = async (feed) => {
  try {
    return await fetchFeedCurl(feed);
  } catch {
    return fetchFeedBun(feed);
  }
};

// The egress proxy throttles bursts (bot startup fires many fetches at
// once), so retry each feed once after a short pause.
const fetchFeed = async (feed) => {
  try {
    return await fetchFeedOnce(feed);
  } catch (err) {
    await new Promise((r) => setTimeout(r, 3_000));
    return fetchFeedOnce(feed);
  }
};

const titleKey = (title) => title.toLowerCase().replace(/[^a-z0-9]/g, "");

const fetchAllItems = async () => {
  const results = await Promise.allSettled(FEEDS.map((feed) => fetchFeed(feed)));
  const all = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") all.push(...r.value);
    else console.error(`[footballNews] ${FEEDS[i].name} failed:`, r.reason?.message || r.reason);
  });
  const seen = new Set();
  const unique = [];
  for (const item of all.sort((a, b) => b.time - a.time)) {
    const key = titleKey(item.title);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
};

const getNewsItems = async (limit = 6) => (await fetchAllItems()).slice(0, limit);

const formatItems = async (items) => {
  const parts = await Promise.all(
    items.map(async (it, i) => {
      const head = it.journalist
        ? `🗞 *${it.journalist}:* ${it.title}`
        : `${i + 1}. *${it.title}* (${it.source})`;
      const snippet = it.desc ? `\n_${it.desc}_` : "";
      const link = await shortenLink(it.link);
      return `${head}${snippet}\nRead more: ${link}`;
    }),
  );
  return parts.join("\n\n");
};

const getNewsText = async (limit = 6) => {
  const items = await getNewsItems(limit);
  if (!items.length) return "📰 No football news available right now. Try again later.";
  const today = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date());
  return `📰 *Football News* — ${today}\n━━━━━━━━━━━━━━━━\n${await formatItems(items)}`;
};

const watHour = () =>
  parseInt(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(new Date()),
    10,
  );

const pollNews = async () => {
  if (polling) return;
  polling = true;
  try {
    const items = await fetchAllItems();
    if (!items.length) return;

    const cutoff = Date.now() - MAX_AGE_MS;
    const fresh = items.filter((it) => it.time >= cutoff);

    if (!seeded) {
      // First poll after start: mark everything seen, post nothing, so a
      // restart never floods groups with backlog.
      for (const it of fresh) seenKeys.add(titleKey(it.title));
      saveSeen();
      seeded = true;
      console.log(`[footballNews] seeded ${fresh.length} headlines silently`);
      return;
    }

    const news = fresh.filter((it) => !seenKeys.has(titleKey(it.title)));
    if (!news.length) return;
    for (const it of news) seenKeys.add(titleKey(it.title));
    saveSeen();

    const hour = watHour();
    if (hour < ACTIVE_FROM_WAT || hour >= ACTIVE_UNTIL_WAT) return; // quiet hours: marked seen, no post

    const sock = getSock();
    if (!sock?.user) return;
    const docs = await group.find({ isNewsOn: true }, { projection: { _id: 1 } }).toArray();
    if (!docs.length) return;

    const text = `📰 *Football News*\n━━━━━━━━━━━━━━━━\n${await formatItems(news.slice(0, MAX_PER_POST))}`;
    for (const d of docs) {
      await sock.sendMessage(d._id, { text }).catch((e) =>
        console.error("[footballNews send]", e.message),
      );
    }
    console.log(`[footballNews] posted ${Math.min(news.length, MAX_PER_POST)} new headline(s) to ${docs.length} group(s)`);
  } catch (err) {
    console.error("[footballNews]", err.message);
  } finally {
    polling = false;
  }
};

const startFootballNews = () => {
  if (started) return;
  started = true;
  loadSeen();
  // Delay the first poll so it does not fight the bot's startup fetch burst
  setTimeout(() => pollNews().catch((e) => console.error("[footballNews] seed failed:", e.message)), 45_000).unref();
  setInterval(pollNews, POLL_MS).unref();
  console.log("[footballNews] news watcher started (every 30 min, 7am-11pm WAT)");
};

export { startFootballNews, getNewsText, getNewsItems };
