// Daily football news for groups (Alphabolt, 2026-12-03).
// Posts a short headline digest every morning at 8:00am WAT to groups that
// turned it on (-toggle news on). Anyone can also pull headlines anytime
// with -news. Sources: BBC Sport, Sky Sports and ESPN football RSS feeds.

import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";

const FEEDS = [
  { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  { name: "Sky Sports", url: "https://www.skysports.com/rss/11095" },
  { name: "ESPN", url: "https://www.espn.com/espn/rss/soccer/news" },
];

const SEND_HOUR_WAT = 8; // 8:00am Africa/Lagos
const FETCH_TIMEOUT_MS = 15_000;

let started = false;
let sending = false;
let lastSentDay = "";

const decodeEntities = (s) =>
  (s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, "")
    .trim();

const parseRss = (xml, source) => {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || [];
  for (const block of blocks) {
    const title = decodeEntities(block.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = decodeEntities(block.match(/<link>([\s\S]*?)<\/link>/)?.[1]);
    const pub = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim();
    if (title && link) items.push({ title, link, source, time: pub ? Date.parse(pub) || 0 : 0 });
  }
  return items;
};

const fetchFeed = async (feed) => {
  const res = await fetch(feed.url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; AlphaboltBot/1.0)" },
  });
  if (!res.ok) throw new Error(`${feed.name} HTTP ${res.status}`);
  return parseRss(await res.text(), feed.name);
};

const getNewsItems = async (limit = 6) => {
  const all = [];
  for (const feed of FEEDS) {
    try {
      all.push(...(await fetchFeed(feed)));
    } catch (err) {
      console.error(`[footballNews] ${feed.name} failed:`, err.message);
    }
  }
  const seen = new Set();
  const unique = [];
  for (const item of all.sort((a, b) => b.time - a.time)) {
    const key = item.title.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique.slice(0, limit);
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
  const lines = items.map((it, i) => `${i + 1}. *${it.title}*\n${it.link}`);
  return `📰 *Football News* — ${today}\n━━━━━━━━━━━━━━━━\n${lines.join("\n\n")}`;
};

const watNow = () => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  return {
    hour: parseInt(get("hour"), 10),
    minute: parseInt(get("minute"), 10),
    day: `${get("year")}-${get("month")}-${get("day")}`,
  };
};

const sendDailyNews = async () => {
  if (sending) return;
  const { hour, minute, day } = watNow();
  if (hour !== SEND_HOUR_WAT || minute > 1 || lastSentDay === day) return;

  const sock = getSock();
  if (!sock?.user) return; // bot not ready; next tick within the minute window may still catch it

  sending = true;
  try {
    const docs = await group.find({ isNewsOn: true }, { projection: { _id: 1 } }).toArray();
    if (!docs.length) {
      lastSentDay = day;
      return;
    }
    const text = await getNewsText(6);
    for (const d of docs) {
      await sock.sendMessage(d._id, { text }).catch((e) =>
        console.error("[footballNews send]", e.message),
      );
    }
    lastSentDay = day;
    console.log(`[footballNews] daily news sent to ${docs.length} group(s)`);
  } catch (err) {
    console.error("[footballNews]", err.message);
  } finally {
    sending = false;
  }
};

const startFootballNews = () => {
  if (started) return;
  started = true;
  setInterval(sendDailyNews, 60_000).unref();
  console.log("[footballNews] daily news scheduler started (8:00am WAT)");
};

export { startFootballNews, getNewsText, getNewsItems };
