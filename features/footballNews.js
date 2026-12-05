// Automated football news engine for Alphabolt Bot (2026-12-04, v3).
//
// v1/v2 (2026-12-03) polled 6 feeds every 5 minutes and posted headline
// batches. v3 is a full news engine inside the same bot:
//  - 14 verified publication RSS feeds + 18 journalist monitors (Google News
//    name searches; official X API used too when a valid token is set)
//  - per-source conditional requests (ETag/Last-Modified), exponential
//    backoff, health tracking, concurrency limit
//  - duplicate detection + story clustering persisted in MongoDB, so the
//    same story from BBC/Sky/ESPN posts once and restarts never repost
//  - credibility levels (Confirmed / Report / Developing / Rumour / News)
//    and automatic categories (transfer, injury, PL, UCL, Nigerian, ...)
//  - formatted WhatsApp cards with the story image when the feed has one
//  - optional Groq AI summaries with a deterministic fallback
//  - per-group settings: categories, rumours on/off, breaking on/off,
//    max posts per hour, quiet hours (defaults keep the old behaviour)
// Existing behaviour preserved: -fnews on demand, -toggle news on/off,
// first run seeds silently, quiet hours 7am-11pm WAT by default.

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import mdClient from "../db/client.js";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import { handleSendError, isDeadGroup, guardedSend } from "../core/sendGuard.js";
import { PUBLICATIONS, INACTIVE_PUBLICATIONS, journalistFeeds } from "./newsSources.js";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  STATUS_LABELS,
  classifyCategory,
  classifyCredibility,
  isBreaking,
  headlineTokens,
  tokenSimilarity,
  titleKey,
  canonicalUrl,
  extractClub,
  extractPlayer,
  isTop5,
} from "./newsClassify.js";

// --- Config (env, all optional; defaults preserve v2 behaviour) -----------
const envBool = (v, dflt) => (v === undefined || v === "" ? dflt : !/^(0|false|no|off)$/i.test(v));
const envInt = (v, dflt) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
};

const CONFIG = {
  enabled: envBool(process.env.FOOTBALL_NEWS_ENABLED, true),
  pollMs: envInt(process.env.FOOTBALL_NEWS_POLL_INTERVAL, 60_000),
  journalistMs: envInt(process.env.FOOTBALL_NEWS_JOURNALIST_INTERVAL, 5 * 60_000),
  maxPerHourDefault: envInt(process.env.FOOTBALL_NEWS_MAX_PER_HOUR, 10),
  rumoursDefault: envBool(process.env.FOOTBALL_NEWS_RUMOURS_ENABLED, true),
  breakingDefault: envBool(process.env.FOOTBALL_NEWS_BREAKING_ENABLED, true),
  aiSummary: envBool(process.env.FOOTBALL_NEWS_AI_SUMMARY, true),
  top5Only: envBool(process.env.FOOTBALL_NEWS_TOP5_ONLY, true),
  englishOnly: envBool(process.env.FOOTBALL_NEWS_ENGLISH_ONLY, true),
  extraGroupJid: (process.env.FOOTBALL_NEWS_GROUP_JID || "").trim(),
  xToken: (process.env.X_BEARER_TOKEN || process.env.TWITTER_BEARER_TOKEN || "").trim(),
};

const FETCH_TIMEOUT_MS = 15_000;
const MAX_AGE_MS = 24 * 60 * 60_000;
const CLUSTER_WINDOW_MS = 24 * 60 * 60_000;
const SIMILARITY_THRESHOLD = 0.5;
const CONCURRENCY = 4;
const SEND_GAP_MS = 2_000;
const TICK_MS = 15_000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const itemsCol = () => mdClient.db("MyBotDataDB").collection("FootballNewsItems");
const sourcesCol = () => mdClient.db("MyBotDataDB").collection("FootballNewsSources");

const LEGACY_SEEN_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "news-seen.json");

// --- Runtime state ---------------------------------------------------------
let started = false;
let ticking = false;
let lastPollAt = 0;
let postedToday = 0;
let postedDayKey = "";
let lastPublished = null; // { title, source, at, groups }
const sources = []; // runtime source states
const recentItems = []; // in-memory index of last 24h items for clustering
const groupSendLog = new Map(); // groupJid -> [timestamps]
let xApiState = CONFIG.xToken ? "unknown" : "no-token";

const buildSources = () => {
  const all = [...PUBLICATIONS, ...journalistFeeds()].filter(
    (s) => !CONFIG.englishOnly || (s.lang || "en") === "en",
  );
  for (const s of all) {
    sources.push({
      ...s,
      interval: s.kind === "journalist" ? CONFIG.journalistMs : CONFIG.pollMs,
      nextDue: 0,
      failures: 0,
      bootstrapped: false,
      etag: "",
      lastModified: "",
      lastOkAt: 0,
      lastError: "",
      itemsSeen: 0,
    });
  }
};

// --- Small helpers (carried over from v2) ----------------------------------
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

const watHour = () =>
  parseInt(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(new Date()),
    10,
  );

const watTime = (ts) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts || Date.now()));

// --- RSS parsing (now with images + guid) -----------------------------------
const parseRss = (xml, feed) => {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || [];
  for (const block of blocks) {
    let title = decodeEntities(block.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = decodeEntities(block.match(/<link>([\s\S]*?)<\/link>/)?.[1]);
    const guid = decodeEntities(block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/)?.[1]);
    const pub = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim();
    const desc = decodeEntities(block.match(/<description>([\s\S]*?)<\/description>/)?.[1]);
    const image =
      block.match(/<media:content[^>]+url="([^"]+)"/)?.[1] ||
      block.match(/<media:thumbnail[^>]+url="([^"]+)"/)?.[1] ||
      block.match(/<enclosure[^>]+url="([^"]+)"/)?.[1] ||
      "";
    if (!title || !link) continue;
    if (feed.journalist) title = title.replace(/\s+[-–—]\s+[^-–—]+$/, "").trim();
    items.push({
      title,
      link,
      guid: guid || "",
      desc: cleanSnippet(desc, title),
      image: decodeEntities(image),
      source: feed.name,
      sourceId: feed.id,
      journalist: feed.journalist || "",
      time: pub ? Date.parse(pub) || 0 : 0,
    });
  }
  return items;
};

// --- Fetching: curl first (reliable in-process through the egress proxy),
// Bun fetch fallback. Conditional headers respected on both routes. --------
const fetchFeedCurl = async (feed) => {
  const hfile = path.join(os.tmpdir(), `news-hdr-${feed.id}.txt`);
  const args = ["curl", "-s", "-L", "--max-time", "20", "-A", UA, "-D", hfile];
  if (feed.etag) args.push("-H", `If-None-Match: ${feed.etag}`);
  if (feed.lastModified) args.push("-H", `If-Modified-Since: ${feed.lastModified}`);
  args.push(feed.url);
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const text = await new Response(proc.stdout).text();
  const code = await proc.exited;
  let status = 0;
  try {
    const headers = fs.readFileSync(hfile, "utf8");
    const blocks = headers.split(/\r\n\r\n/).filter(Boolean);
    const last = blocks[blocks.length - 1] || "";
    status = parseInt(last.match(/^HTTP\/[\d.]+ (\d+)/)?.[1] || "0", 10);
    const etag = last.match(/^etag:\s*(.+)$/im)?.[1]?.trim();
    const lm = last.match(/^last-modified:\s*(.+)$/im)?.[1]?.trim();
    if (etag) feed.etag = etag;
    if (lm) feed.lastModified = lm;
  } catch { /* headers optional */ }
  if (status === 304) return { notModified: true, items: [] };
  if (code !== 0 || !text) throw new Error(`${feed.name} curl exit ${code}`);
  if (status >= 400) throw new Error(`${feed.name} HTTP ${status}`);
  return { notModified: false, items: parseRss(text, feed) };
};

const fetchFeedBun = async (feed) => {
  const headers = { "User-Agent": UA };
  if (feed.etag) headers["If-None-Match"] = feed.etag;
  if (feed.lastModified) headers["If-Modified-Since"] = feed.lastModified;
  const res = await fetch(feed.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers });
  if (res.status === 304) return { notModified: true, items: [] };
  if (!res.ok) throw new Error(`${feed.name} HTTP ${res.status}`);
  feed.etag = res.headers.get("etag") || feed.etag;
  feed.lastModified = res.headers.get("last-modified") || feed.lastModified;
  return { notModified: false, items: parseRss(await res.text(), feed) };
};

const fetchFeedOnce = async (feed) => {
  try {
    return await fetchFeedCurl(feed);
  } catch {
    return fetchFeedBun(feed);
  }
};

// Official X API recent search for one journalist handle. Only runs when a
// bearer token is configured; any auth failure marks the X route inactive
// (Google News monitoring continues regardless).
const fetchJournalistX = async (feed) => {
  if (!CONFIG.xToken || xApiState === "inactive" || !feed.x) return [];
  const url = `https://api.twitter.com/2/tweets/search/recent?query=${encodeURIComponent(`from:${feed.x}`)}&max_results=10&tweet.fields=created_at`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${CONFIG.xToken}` },
  });
  if (res.status === 401 || res.status === 403) {
    xApiState = "inactive";
    console.error(`[footballNews] X API rejected the token (HTTP ${res.status}); journalist X monitoring inactive, Google News route continues`);
    return [];
  }
  if (!res.ok) throw new Error(`X API HTTP ${res.status}`);
  xApiState = "active";
  const data = await res.json();
  return (data.data || []).map((t) => ({
    title: t.text.replace(/\s+/g, " ").trim(),
    link: `https://x.com/${feed.x}/status/${t.id}`,
    guid: `x:${t.id}`,
    desc: "",
    image: "",
    source: feed.name,
    sourceId: feed.id,
    journalist: feed.journalist,
    time: Date.parse(t.created_at) || 0,
  }));
};

// --- Persistence -------------------------------------------------------------
const articleId = (item) => item.guid || canonicalUrl(item.link);

const saveItem = async (doc) => {
  try {
    await itemsCol().updateOne({ _id: doc._id }, { $set: doc }, { upsert: true });
  } catch (err) {
    console.error("[footballNews] item save failed:", err.message);
  }
};

const saveSourceHealth = async (feed) => {
  try {
    await sourcesCol().updateOne(
      { _id: feed.id },
      {
        $set: {
          name: feed.name,
          kind: feed.kind,
          url: feed.url,
          lastOkAt: feed.lastOkAt ? new Date(feed.lastOkAt) : null,
          lastError: feed.lastError,
          failures: feed.failures,
          itemsSeen: feed.itemsSeen,
          bootstrapped: !!feed.bootstrapped,
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
  } catch { /* health persistence is best-effort */ }
};

const loadState = async () => {
  // Restore the last 24h of processed items for clustering/dedup.
  try {
    const since = new Date(Date.now() - CLUSTER_WINDOW_MS);
    const docs = await itemsCol().find({ time: { $gte: since } }).sort({ time: -1 }).limit(2000).toArray();
    for (const d of docs) {
      recentItems.push({
        _id: d._id,
        title: d.title,
        titleKey: d.titleKey,
        tokens: new Set(d.tokens || []),
        clusterId: d.clusterId || d._id,
        credibility: d.credibility || "news",
        source: d.source,
        time: d.time instanceof Date ? d.time.getTime() : d.time || 0,
        posted: !!d.posted,
      });
    }
    // Prune items older than 7 days so the collection stays small.
    await itemsCol().deleteMany({ time: { $lt: new Date(Date.now() - 7 * 24 * 60 * 60_000) } });
  } catch (err) {
    console.error("[footballNews] state load failed:", err.message);
  }

  // One-time import of the v2 seen-file so upgrading never reposts old news.
  try {
    const count = await itemsCol().countDocuments();
    if (count === 0 && fs.existsSync(LEGACY_SEEN_FILE)) {
      const arr = JSON.parse(fs.readFileSync(LEGACY_SEEN_FILE, "utf8"));
      if (Array.isArray(arr) && arr.length) {
        const docs = arr.map((k) => ({
          _id: `legacy:${k}`,
          titleKey: k,
          title: "",
          tokens: [],
          clusterId: `legacy:${k}`,
          credibility: "news",
          source: "legacy",
          time: new Date(),
          posted: true,
          legacy: true,
        }));
        await itemsCol().insertMany(docs, { ordered: false }).catch(() => {});
        for (const d of docs) recentItems.push({ _id: d._id, title: "", titleKey: d.titleKey, tokens: new Set(), clusterId: d._id, credibility: "news", source: "legacy", time: Date.now(), posted: true });
        console.log(`[footballNews] imported ${docs.length} legacy seen headlines`);
      }
    }
  } catch (err) {
    console.error("[footballNews] legacy import failed:", err.message);
  }

  // Restore per-source bootstrap flags so a restart does not re-baseline
  // (and a brand-new source baselines on its first poll instead of flooding).
  try {
    const health = await sourcesCol().find({}).toArray();
    const byId = new Map(health.map((h) => [h._id, h]));
    for (const s of sources) {
      const h = byId.get(s.id);
      if (h?.bootstrapped) s.bootstrapped = true;
    }
  } catch (err) {
    console.error("[footballNews] source state load failed:", err.message);
  }
};

// --- AI summary (Groq, optional, deterministic fallback) ---------------------
const aiSummarize = async (item) => {
  if (!CONFIG.aiSummary || !process.env.GROQ_API_KEY || !item.desc) return item.desc;
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(8_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        temperature: 0.2,
        max_tokens: 120,
        messages: [
          {
            role: "system",
            content:
              "You write short football news summaries for WhatsApp. Use ONLY the facts in the text given. Never invent quotes, fees, dates or names. Reply with 1-2 short sentences, no headline, no emojis.",
          },
          { role: "user", content: `Headline: ${item.title}\nText: ${item.desc}` },
        ],
      }),
    });
    if (!res.ok) return item.desc;
    const data = await res.json();
    const text = (data.choices?.[0]?.message?.content || "").replace(/\s+/g, " ").trim();
    return text && text.length >= 20 ? text.slice(0, 300) : item.desc;
  } catch {
    return item.desc;
  }
};

// --- Formatting ---------------------------------------------------------------
const formatNewsCard = async (item, { credibility, category, summary }) => {
  const breaking = isBreaking(item, credibility, category);
  const header =
    credibility === "rumour"
      ? "🔁 *TRANSFER RUMOUR*"
      : breaking
        ? "🚨 *FOOTBALL BREAKING NEWS*"
        : "📰 *FOOTBALL NEWS*";
  const player = extractPlayer(item.title);
  const club = extractClub(item.title);
  const link = await shortenLink(item.link);
  const lines = [
    header,
    "━━━━━━━━━━━━━━━━━━",
    `*${item.title}*`,
  ];
  if (summary) lines.push("", summary);
  lines.push("");
  if (player) lines.push(`⚽ *Player:* ${player}`);
  if (club) lines.push(`🏟️ *Club:* ${club}`);
  lines.push(`📰 *Source:* ${item.journalist ? `${item.journalist} (via ${item.source})` : item.source}`);
  lines.push(`📊 *Status:* ${STATUS_LABELS[credibility] || STATUS_LABELS.news}`);
  lines.push(`🏷️ *Category:* ${CATEGORY_LABELS[category.primary] || category.primary}`);
  lines.push(`🕐 *Time:* ${watTime(item.time)} WAT`);
  lines.push("", "🔗 *Read Full Story:*", link, "━━━━━━━━━━━━━━━━━━", "⚽ *FOOTBALL NEWS UPDATE*");
  return lines.join("\n");
};

const downloadImage = async (url) => {
  if (!url) return null;
  try {
    const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "15", "-A", UA, url], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const buf = Buffer.from(await new Response(proc.stdout).arrayBuffer());
    const code = await proc.exited;
    if (code !== 0 || buf.length < 5_000 || buf.length > 5_000_000) return null;
    return buf;
  } catch {
    return null;
  }
};

const sendCard = async (sock, groupJid, item, text) => {
  // Image with caption when the feed provides one and the card fits the
  // WhatsApp caption limit; plain text otherwise.
  if (item.image && text.length <= 1000) {
    const buf = await downloadImage(item.image);
    if (buf) {
      await guardedSend(sock, "footballNews", groupJid, { image: buf, caption: text });
      return;
    }
  }
  await guardedSend(sock, "footballNews", groupJid, { text });
};

// --- Per-group settings ---------------------------------------------------------
const DEFAULT_SETTINGS = {
  categories: [], // empty = all
  rumours: CONFIG.rumoursDefault,
  breaking: CONFIG.breakingDefault,
  maxPerHour: CONFIG.maxPerHourDefault,
  quietFrom: 23, // no posts 23:00-07:00 WAT
  quietUntil: 7,
};

const groupSettings = (doc) => ({ ...DEFAULT_SETTINGS, ...(doc?.newsSettings || {}) });

const inQuietHours = (settings) => {
  const h = watHour();
  const { quietFrom, quietUntil } = settings;
  if (quietFrom === quietUntil) return false;
  return quietFrom > quietUntil ? h >= quietFrom || h < quietUntil : h >= quietFrom && h < quietUntil;
};

const underHourlyCap = (groupJid, maxPerHour) => {
  const now = Date.now();
  const log = (groupSendLog.get(groupJid) || []).filter((t) => now - t < 60 * 60_000);
  groupSendLog.set(groupJid, log);
  return log.length < maxPerHour;
};

const noteSent = (groupJid) => {
  const log = groupSendLog.get(groupJid) || [];
  log.push(Date.now());
  groupSendLog.set(groupJid, log);
};

const groupAccepts = (settings, { credibility, category, breaking }) => {
  if (credibility === "rumour" && !settings.rumours) return false;
  if (breaking && !settings.breaking) return false;
  if (settings.categories.length && !category.tags.some((t) => settings.categories.includes(t))) return false;
  return true;
};

// --- Core processing --------------------------------------------------------------
const processItems = async (items, { seedOnly = false } = {}) => {
  const sock = getSock();
  const cutoff = Date.now() - MAX_AGE_MS;
  const fresh = items.filter((it) => it.time >= cutoff).sort((a, b) => a.time - b.time);
  if (!fresh.length) return;

  // A source's first successful poll after install seeds silently: baseline
  // everything, post nothing, so new feeds never flood groups with backlog.
  if (seedOnly) {
    for (const it of fresh) {
      const id = articleId(it);
      if (recentItems.some((r) => r._id === id)) continue;
      recentItems.push({ _id: id, title: it.title, titleKey: titleKey(it.title), tokens: headlineTokens(it.title), clusterId: id, credibility: "news", source: it.source, time: it.time, posted: true });
      await saveItem({ _id: id, title: it.title, titleKey: titleKey(it.title), url: it.link, tokens: [...headlineTokens(it.title)], clusterId: id, credibility: "news", source: it.source, time: new Date(it.time), posted: true, baseline: true });
    }
    console.log(`[footballNews] seeded ${fresh.length} headlines silently (source baseline)`);
    return;
  }

  let docs = [];
  try {
    docs = await group.find({ isNewsOn: true }).toArray();
  } catch (err) {
    console.error("[footballNews] group load failed:", err.message);
  }
  if (CONFIG.extraGroupJid && !docs.some((d) => d._id === CONFIG.extraGroupJid)) {
    docs.push({ _id: CONFIG.extraGroupJid });
  }
  // Groups proven dead by the send guard are skipped for this run.
  docs = docs.filter((d) => !isDeadGroup(d._id));

  for (const item of fresh) {
    const id = articleId(item);
    const key = titleKey(item.title);
    if (recentItems.some((r) => r._id === id || r.titleKey === key)) continue;

    const tokens = headlineTokens(item.title);
    // Story clustering: same story already seen from another outlet?
    let cluster = null;
    let bestSim = 0;
    for (const r of recentItems) {
      if (!r.tokens?.size) continue;
      const sim = tokenSimilarity(tokens, r.tokens);
      if (sim > bestSim) {
        bestSim = sim;
        cluster = r;
      }
    }
    const isDup = bestSim >= SIMILARITY_THRESHOLD;
    const clusterId = isDup ? cluster.clusterId : id;
    const clusterOutlets = isDup
      ? new Set(recentItems.filter((r) => r.clusterId === clusterId).map((r) => r.source)).size + 1
      : 1;

    const credibility = classifyCredibility(item, clusterOutlets);
    const category = classifyCategory(item, credibility);
    const breaking = isBreaking(item, credibility, category);

    const record = { _id: id, title: item.title, titleKey: key, tokens, clusterId, credibility, source: item.source, time: item.time, posted: false };
    recentItems.push(record);
    await saveItem({
      _id: id,
      title: item.title,
      titleKey: key,
      url: item.link,
      tokens: [...tokens],
      clusterId,
      credibility,
      category: category.primary,
      tags: category.tags,
      source: item.source,
      journalist: item.journalist || "",
      time: new Date(item.time),
      posted: false,
    });

    // Duplicate story: only repost when credibility escalates to Confirmed.
    if (isDup && !(credibility === "confirmed" && cluster.credibility !== "confirmed" && cluster.posted)) {
      continue;
    }
    // Europe top 5 leagues only (owner preference): recorded above so it is
    // never reprocessed, but not posted to groups.
    if (CONFIG.top5Only && !isTop5(item, category)) continue;
    if (!docs.length || !sock?.user) continue;

    const summary = await aiSummarize(item);
    const text = await formatNewsCard(item, { credibility, category, summary });
    let sentTo = 0;
    for (const d of docs) {
      const settings = groupSettings(d);
      if (inQuietHours(settings)) continue;
      if (!groupAccepts(settings, { credibility, category, breaking })) continue;
      if (!underHourlyCap(d._id, settings.maxPerHour)) continue;
      try {
        await sendCard(sock, d._id, item, text);
        noteSent(d._id);
        sentTo += 1;
        await new Promise((r) => setTimeout(r, SEND_GAP_MS));
      } catch (err) {
        await handleSendError(sock, "footballNews", d._id, err);
      }
    }
    if (sentTo) {
      record.posted = true;
      await saveItem({ _id: id, posted: true, postedAt: new Date(), groups: sentTo });
      const dayKey = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos" }).format(new Date());
      if (dayKey !== postedDayKey) {
        postedDayKey = dayKey;
        postedToday = 0;
      }
      postedToday += 1;
      lastPublished = { title: item.title, source: item.source, at: Date.now(), groups: sentTo };
      console.log(`[footballNews] posted "${item.title.slice(0, 60)}" (${credibility}) to ${sentTo} group(s)`);
    }
  }

  // Trim the in-memory index to the cluster window.
  const minTime = Date.now() - CLUSTER_WINDOW_MS;
  for (let i = recentItems.length - 1; i >= 0; i--) {
    if (recentItems[i].time < minTime) recentItems.splice(i, 1);
  }
};

// --- Polling -----------------------------------------------------------------------
const pollSource = async (feed) => {
  try {
    const { notModified, items } = await fetchFeedOnce(feed);
    feed.failures = 0;
    feed.lastOkAt = Date.now();
    feed.lastError = "";
    feed.nextDue = Date.now() + feed.interval;
    if (!notModified) {
      feed.itemsSeen += items.length;
      let all = items;
      if (feed.kind === "journalist") {
        const xItems = await fetchJournalistX(feed).catch(() => []);
        if (xItems.length) all = [...items, ...xItems];
      }
      if (!feed.bootstrapped) {
        // First successful poll of this source ever: baseline only.
        feed.bootstrapped = true;
        await processItems(all, { seedOnly: true });
      } else {
        await processItems(all);
      }
    }
  } catch (err) {
    feed.failures += 1;
    feed.lastError = err.message || String(err);
    const backoff = Math.min(30 * 60_000, feed.interval * 2 ** feed.failures);
    feed.nextDue = Date.now() + backoff;
    console.error(`[footballNews] ${feed.name} failed (${feed.failures}x, retry in ${Math.round(backoff / 1000)}s):`, feed.lastError);
  }
  saveSourceHealth(feed);
};

const tick = async () => {
  if (ticking || !CONFIG.enabled) return;
  ticking = true;
  try {
    const now = Date.now();
    const due = sources.filter((s) => s.nextDue <= now);
    if (due.length) {
      lastPollAt = now;
      for (let i = 0; i < due.length; i += CONCURRENCY) {
        await Promise.allSettled(due.slice(i, i + CONCURRENCY).map((f) => pollSource(f)));
      }
    }
  } catch (err) {
    console.error("[footballNews tick]", err.message);
  } finally {
    ticking = false;
  }
};

const refreshNewsNow = async () => {
  for (const s of sources) s.nextDue = 0;
  await tick();
  return getNewsStatus();
};

// --- On-demand (-fnews) ---------------------------------------------------------------
const fetchAllItems = async () => {
  const results = await Promise.allSettled(sources.slice(0, PUBLICATIONS.length + 3).map((f) => fetchFeedOnce(f)));
  const all = [];
  results.forEach((r) => {
    if (r.status === "fulfilled" && !r.value.notModified) all.push(...r.value.items);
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

const getNewsText = async (limit = 6) => {
  const items = await getNewsItems(limit);
  if (!items.length) return "📰 No football news available right now. Try again later.";
  const today = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date());
  const parts = await Promise.all(
    items.map(async (it, i) => {
      const head = it.journalist ? `🗞 *${it.journalist}:* ${it.title}` : `${i + 1}. *${it.title}* (${it.source})`;
      const snippet = it.desc ? `\n_${it.desc}_` : "";
      const link = await shortenLink(it.link);
      return `${head}${snippet}\nRead more: ${link}`;
    }),
  );
  return `📰 *Football News* — ${today}\n━━━━━━━━━━━━━━━━\n${parts.join("\n\n")}`;
};

// --- Status / command support ------------------------------------------------------------
const getNewsStatus = () => {
  const ok = sources.filter((s) => s.lastOkAt && s.failures === 0).length;
  const failing = sources.filter((s) => s.failures > 0);
  return {
    enabled: CONFIG.enabled,
    running: started,
    sourcesTotal: sources.length,
    sourcesOk: ok,
    sourcesFailing: failing.map((s) => ({ name: s.name, failures: s.failures, error: s.lastError })),
    lastPollAt,
    postedToday,
    lastPublished,
    xApi: xApiState,
    pollMs: CONFIG.pollMs,
    journalistMs: CONFIG.journalistMs,
  };
};

const getSourceStatus = () => ({
  active: sources.map((s) => ({
    name: s.name,
    kind: s.kind,
    ok: s.failures === 0 && !!s.lastOkAt,
    failures: s.failures,
    lastOkAt: s.lastOkAt,
    lastError: s.lastError,
    itemsSeen: s.itemsSeen,
  })),
  inactive: INACTIVE_PUBLICATIONS,
  xApi: xApiState,
});

const getLatestCollected = async (limit = 5) => {
  try {
    return await itemsCol().find({ legacy: { $ne: true } }).sort({ time: -1 }).limit(limit).toArray();
  } catch {
    return [];
  }
};

const buildTestCard = async () => {
  const item = {
    title: "Test: Football News Engine is live",
    desc: "This is a test card from the automated football news engine. Real stories will look like this, with the story image when the feed provides one.",
    link: "https://www.bbc.com/sport/football",
    source: "Alphabolt Bot",
    journalist: "",
    image: "",
    time: Date.now(),
  };
  return formatNewsCard(item, {
    credibility: "news",
    category: { primary: "club-announcement", tags: ["club-announcement"] },
    summary: item.desc,
  });
};

// --- Start ------------------------------------------------------------------------------
const startFootballNews = () => {
  if (started) return;
  started = true;
  if (!CONFIG.enabled) {
    console.log("[footballNews] disabled via FOOTBALL_NEWS_ENABLED");
    return;
  }
  buildSources();
  loadState()
    .catch((e) => console.error("[footballNews] loadState:", e.message))
    .finally(() => {
      // Stagger first polls so startup does not fire 30+ requests at once.
      sources.forEach((s, i) => {
        s.nextDue = Date.now() + 45_000 + i * 2_000;
      });
      setInterval(() => tick().catch((e) => console.error("[footballNews] tick:", e.message)), TICK_MS).unref();
      console.log(
        `[footballNews] engine started: ${sources.filter((s) => s.kind === "publication").length} publications every ${CONFIG.pollMs / 1000}s, ${sources.filter((s) => s.kind === "journalist").length} journalists every ${CONFIG.journalistMs / 60000}min, X API: ${xApiState}, top5Only: ${CONFIG.top5Only}, englishOnly: ${CONFIG.englishOnly}`,
      );
    });
};

export {
  startFootballNews,
  getNewsText,
  getNewsItems,
  getNewsStatus,
  getSourceStatus,
  getLatestCollected,
  refreshNewsNow,
  buildTestCard,
  groupSettings,
  DEFAULT_SETTINGS,
  CATEGORIES,
  CATEGORY_LABELS,
  watTime,
  // exported for tests
  parseRss,
  articleId,
};
