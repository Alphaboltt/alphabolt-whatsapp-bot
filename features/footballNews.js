// Automated football news engine for Alphabolt Bot (2026-12-04, v3;
// sources replaced 2026-12-10 by owner instruction).
//
// ONLY sources: three public Telegram channels, read via their public web
// previews (t.me/s/<channel>, no login, no API key):
//   @vetland_sports_football1, @FabrizioRomanoTG, @David_Ornstein
// BBC/Sky/ESPN/Google News/X routes are removed, not fallbacks. Every card
// labels the channel and links the original Telegram post.
//
// Speed first (owner instruction 2026-12-10 evening): post immediately
// they post. Poll every 30s, no gap between cards, every fresh usable
// post sent straight away. Only exact duplicates (same title key, or
// near-identical similarity >= 0.98) and ads/promos are skipped.
// 2026-12-11 reliability fix: dedupe is exact-only now (was 0.85, which
// dropped distinct posts that merely read alike), and a failed send is
// queued in features/sendQueue.js with per-item retries instead of
// relying on the Telegram preview still showing the post. Burst guard
// only: max 20 cards/5min, 30/hour/group. Catch-up after a restart:
// unposted items under 3h old may still post, max 5 older-than-30min
// catch-ups per run so old backlog never floods.
//  - ads/promos/betting/giveaway/join-channel posts skipped, emoji-only or
//    under-40-character posts skipped, GOAL/HALF TIME/FULL TIME score posts
//    skipped (livescore already covers them)
//  - first poll of each channel seeds silently, quiet hours 23:00-07:00 WAT,
//    poll interval and per-group settings preserved from v3

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import mdClient from "../db/client.js";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import { handleSendError, isDeadGroup, guardedSend } from "../core/sendGuard.js";
import {
  enqueueSend,
  dueQueuedSends,
  markQueuedAttempt,
  markQueuedDone,
  removeQueuedSend,
} from "./sendQueue.js";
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
  pollMs: envInt(process.env.FOOTBALL_NEWS_POLL_INTERVAL, 30_000),
  journalistMs: envInt(process.env.FOOTBALL_NEWS_JOURNALIST_INTERVAL, 5 * 60_000),
  maxPerHourDefault: Math.min(30, envInt(process.env.FOOTBALL_NEWS_MAX_PER_HOUR, 30)),
  rumoursDefault: envBool(process.env.FOOTBALL_NEWS_RUMOURS_ENABLED, true),
  breakingDefault: envBool(process.env.FOOTBALL_NEWS_BREAKING_ENABLED, true),
  aiSummary: envBool(process.env.FOOTBALL_NEWS_AI_SUMMARY, true),
  top5Only: envBool(process.env.FOOTBALL_NEWS_TOP5_ONLY, false),
  extraGroupJid: (process.env.FOOTBALL_NEWS_GROUP_JID || "").trim(),
};

const FETCH_TIMEOUT_MS = 15_000;
const MAX_AGE_MS = 24 * 60 * 60_000;
const CLUSTER_WINDOW_MS = 24 * 60 * 60_000;
const SIMILARITY_THRESHOLD = 0.98; // 2026-12-11: exact-only dedupe (was 0.85)
const DEDUPE_WINDOW_MS = 6 * 60 * 60_000;
const MAX_CARDS_PER_WINDOW = 20;
const CARD_WINDOW_MS = 5 * 60_000;
const MIN_CARD_GAP_MS = 0;
const HARD_MAX_PER_HOUR = 30;
const CONCURRENCY = 4;
const SEND_GAP_MS = 1_000;
const TICK_MS = 5_000;
const CATCHUP_MAX_AGE_MS = 9 * 60 * 60_000; // 2026-12-11: overnight/outage recovery, was 3h
const MORNING_CATCHUP_CAP = 10; // 07:00 WAT catch-up cap (separate from CATCHUP_MAX_PER_RUN)
const CATCHUP_FRESH_MS = 30 * 60_000;
const CATCHUP_MAX_PER_RUN = 5;
let catchupsSent = 0;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Same-story test across channels: Jaccard >= 0.98, or one headline
// almost entirely contained in the other (>= 98% of the shorter, at
// least 4 shared tokens). 2026-12-11: exact-only dedupe; the old 0.38
// Jaccard / 0.85 containment clustered distinct posts that merely read
// alike and dropped them as duplicates.
const stemToken = (t) => (t.length >= 5 ? t.replace(/(ing|ed|es|s)$/, "") : t);
const storySimilarity = (a, b) => {
  if (!a.size || !b.size) return 0;
  const sa = new Set([...a].map(stemToken));
  const sb = new Set([...b].map(stemToken));
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  const jaccard = inter / (sa.size + sb.size - inter);
  const containment = inter >= 8 ? inter / Math.min(sa.size, sb.size) : 0;
  return Math.max(jaccard, containment >= 0.98 ? containment : 0);
};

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
let lastCardAt = 0;
const cardSendTimes = []; // global anti-spam window

// Priority order: Fabrizio and Ornstein first, Vetland last.
const TELEGRAM_CHANNELS = [
  { id: "tg-fabrizio", name: "@FabrizioRomanoTG", channel: "FabrizioRomanoTG" },
  { id: "tg-ornstein", name: "@David_Ornstein", channel: "David_Ornstein" },
  { id: "tg-vetland", name: "@vetland_sports_football1", channel: "vetland_sports_football1" },
];

const buildSources = () => {
  for (const s of TELEGRAM_CHANNELS) {
    sources.push({
      ...s,
      kind: "telegram",
      url: `https://t.me/s/${s.channel}`,
      interval: CONFIG.pollMs,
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

// --- Telegram channel parsing -------------------------------------------------
const cleanPostText = (text) =>
  (text || "")
    .replace(/https?:\/\/t\.co\/\S+/gi, " ")
    .replace(/\s+[—-]\s+[^—-]*\(@[A-Za-z0-9_]+\)[^.]*$/i, "")
    .replace(/@[A-Za-z0-9_]+\s*$/g, "")
    .replace(/#[A-Za-z0-9_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const SPAM_RE =
  /\b(betting|bet now|odds boost|promo code|promocode|sponsored|advertisement|giveaway|join (our|the) channel|subscribe|1xbet|betway|sportybet|download (the )?app|link in bio|free bets?|casino|vip tips?|new youtube video|youtube video uploaded)\b/i;
const SCORE_POST_RE = /^(⚽️?\s*)?(goal\b|full[ -]?time\b|half[ -]?time\b|⏱️?\s*(full|half)[ -]?time\b)/i;

const isSpamPost = (text) => {
  const clean = cleanPostText(text);
  const words = clean.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  if (clean.length < 40 || words.length < 6) return true; // emoji-only / stub
  if (SPAM_RE.test(clean)) return true;
  if (SCORE_POST_RE.test(clean)) return true; // livescore covers score posts
  return false;
};

const parseTelegramChannel = (html, feed) => {
  const items = [];
  for (const block of (html || "").split("tgme_widget_message_wrap").slice(1)) {
    const idMatch = block.match(/data-post="([^"]+)"/);
    if (!idMatch) continue;
    const postId = idMatch[1].split("/").pop();
    const timeMatch = block.match(/<time datetime="([^"]+)"/);
    const textMatch = block.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    const rawText = textMatch
      ? decodeEntities(textMatch[1].replace(/<br\s*\/?>/gi, "\n"))
      : "";
    const text = cleanPostText(rawText);
    if (!text || isSpamPost(text)) continue;
    const image =
      [...block.matchAll(/background-image:url\('([^']+)'\)/g)]
        .map((m) => decodeEntities(m[1]))
        .find((u) => !u.includes("telegram.org/img/emoji")) || "";
    // Headline = first sentence/line (capped), rest becomes the snippet.
    const firstBreak = text.search(/(?<=[.!?])\s+[A-Z0-9"“]/);
    let title = firstBreak > 40 ? text.slice(0, firstBreak + 1) : text;
    if (title.length > 180) title = title.slice(0, 180).replace(/\s+\S*$/, "") + "…";
    const rest = text.slice(title.replace(/…$/, "").length).trim();
    items.push({
      title,
      link: `https://t.me/${feed.channel}/${postId}`,
      guid: `telegram:${feed.channel}/${postId}`,
      desc: cleanSnippet(rest, title),
      image,
      source: feed.name,
      sourceId: feed.id,
      journalist: "",
      time: timeMatch ? Date.parse(timeMatch[1]) || 0 : 0,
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
  return { notModified: false, items: parseTelegramChannel(text, feed) };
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
  return { notModified: false, items: parseTelegramChannel(await res.text(), feed) };
};

const fetchFeedOnce = async (feed) => {
  try {
    return await fetchFeedCurl(feed);
  } catch {
    return fetchFeedBun(feed);
  }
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
  if (item.sourceId === "tg-fabrizio" || item.sourceId === "tg-ornstein") return item.desc; // their posts are already concise, no AI delay
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(4_000),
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
  const link = item.link;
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
  lines.push("", "🔗 *Original post:*", link, "━━━━━━━━━━━━━━━━━━", "⚽ *FOOTBALL NEWS UPDATE*");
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
  // Returns true when delivered (guardedSend already retries transient
  // failures twice). Callers queue on false instead of dropping the card.
  if (item.image && text.length <= 1000) {
    const buf = await downloadImage(item.image);
    if (buf) {
      return guardedSend(sock, "footballNews", groupJid, { image: buf, caption: text });
    }
  }
  return guardedSend(sock, "footballNews", groupJid, { text });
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

const groupSettings = (doc) => {
  const s = { ...DEFAULT_SETTINGS, ...(doc?.newsSettings || {}) };
  if (!s.maxPerHour || s.maxPerHour <= 6) s.maxPerHour = HARD_MAX_PER_HOUR; // old 6/hour default migrated
  s.maxPerHour = Math.max(1, Math.min(HARD_MAX_PER_HOUR, s.maxPerHour));
  return s;
};

const inQuietHours = (settings) => {
  const h = watHour();
  const { quietFrom, quietUntil } = settings;
  if (quietFrom === quietUntil) return false;
  return quietFrom > quietUntil ? h >= quietFrom || h < quietUntil : h >= quietFrom && h < quietUntil;
};

// --- Morning catch-up (2026-12-11, owner: "never let it happen again") -------
// Quiet hours 23:00-07:00 WAT used to silently drop overnight news: items
// were recorded posted:false but the 3h catch-up cap and the 20-post feed
// roll-off meant they were never re-seen after 07:00. Now they queue in the
// DB and are sent at 07:00 WAT, newest first, capped at 10.
const WAT_OFFSET_MS = 60 * 60_000; // WAT is UTC+1, no DST
export const watDateString = (ts = Date.now()) => {
  const d = new Date(ts + WAT_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};
// Start/end (ms) of the quiet period that just ended at 07:00 WAT today:
// 23:00 WAT yesterday -> 07:00 WAT today.
export const quietWindowFor = (nowMs = Date.now()) => {
  const wat = new Date(nowMs + WAT_OFFSET_MS);
  const y = wat.getUTCFullYear(), m = wat.getUTCMonth(), d = wat.getUTCDate();
  return {
    startMs: Date.UTC(y, m, d - 1, 22, 0, 0), // 23:00 WAT = 22:00 UTC
    endMs: Date.UTC(y, m, d, 6, 0, 0), // 07:00 WAT = 06:00 UTC
  };
};
// Pick morning catch-up items from DB docs: unposted, inside the quiet
// window (or at most 9h old), newest first, one per story cluster/title,
// capped. Pure, so tests can drive it without Mongo.
export const selectMorningCatchup = (docs, nowMs = Date.now(), cap = MORNING_CATCHUP_CAP) => {
  const { startMs, endMs } = quietWindowFor(nowMs);
  const oldest = nowMs - CATCHUP_MAX_AGE_MS;
  const seen = new Set();
  const out = [];
  for (const doc of [...docs].sort((a, b) => (b.time instanceof Date ? b.time.getTime() : b.time) - (a.time instanceof Date ? a.time.getTime() : a.time))) {
    if (out.length >= cap) break;
    if (doc.posted || doc.baseline || doc.legacy) continue;
    const t = doc.time instanceof Date ? doc.time.getTime() : doc.time;
    if (!t || t < Math.max(startMs, oldest) || t > endMs + 60_000) continue;
    const story = doc.clusterId || doc.titleKey || doc._id;
    if (seen.has(story)) continue;
    seen.add(story);
    out.push(doc);
  }
  return out;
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
const processItems = async (items, { seedOnly = false, morningCatchup = false } = {}) => {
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
    const existing = recentItems.find((r) => r._id === id);
    const isCatchup = !!existing && !existing.posted;
    if (existing?.posted) continue;
    if (!existing && recentItems.some((r) => r.titleKey === key && r.posted)) continue;
    if (isCatchup && Date.now() - item.time > CATCHUP_MAX_AGE_MS) continue;
    if (!morningCatchup && isCatchup && Date.now() - item.time > CATCHUP_FRESH_MS && catchupsSent >= CATCHUP_MAX_PER_RUN) continue;

    const tokens = headlineTokens(item.title);
    // Story clustering: same story already seen from another outlet?
    let cluster = null;
    let bestSim = 0;
    for (const r of recentItems) {
      if (r._id === id || !r.tokens?.size) continue;
      if (Math.abs(item.time - r.time) > DEDUPE_WINDOW_MS) continue;
      const sim = storySimilarity(tokens, r.tokens);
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

    // Record BEFORE the burst guard: a blocked fresh post used to be
    // `continue`d away unrecorded, so if the feed rolled off before the
    // next poll it was lost forever. Now it is saved posted:false and
    // recovered by the send queue / morning catch-up.
    const record = existing || { _id: id, title: item.title, titleKey: key, tokens, clusterId, credibility, source: item.source, time: item.time, posted: false };
    Object.assign(record, { title: item.title, titleKey: key, tokens, clusterId, credibility, source: item.source, time: item.time });
    if (!existing) recentItems.push(record);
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
      desc: item.desc || "",
      image: item.image || "",
      source: item.source,
      journalist: item.journalist || "",
      time: new Date(item.time),
      posted: false,
    });

    // Burst guard checked AFTER recording, so a blocked fresh post is
    // reconsidered from the DB/queue instead of being permanently lost.
    const nowMs0 = Date.now();
    while (cardSendTimes.length && nowMs0 - cardSendTimes[0] > CARD_WINDOW_MS) cardSendTimes.shift();
    const willPost = !(isDup && !(credibility === "confirmed" && cluster.credibility !== "confirmed" && cluster.posted))
      && !(CONFIG.top5Only && !isTop5(item, category)) && docs.length && sock?.user;
    if (willPost && cardSendTimes.length >= MAX_CARDS_PER_WINDOW) continue;

    // Duplicate story: only repost when credibility escalates to Confirmed.
    if (isDup && !(credibility === "confirmed" && cluster.credibility !== "confirmed" && cluster.posted)) {
      continue;
    }
    // Europe top 5 leagues only (owner preference): recorded above so it is
    // never reprocessed, but not posted to groups.
    if (CONFIG.top5Only && !isTop5(item, category)) continue;
    if (!docs.length || !sock?.user) continue;
    // No gap between cards: send immediately.

    const summary = await aiSummarize(item);
    const text = await formatNewsCard(item, { credibility, category, summary });
    let sentTo = 0;
    for (const d of docs) {
      const settings = groupSettings(d);
      if (inQuietHours(settings)) continue;
      if (!groupAccepts(settings, { credibility, category, breaking })) continue;
      if (!underHourlyCap(d._id, settings.maxPerHour)) {
        // Hourly cap hit: queue for retry instead of dropping the card.
        if (!isDeadGroup(d._id)) {
          enqueueSend("footballNews", d._id, { id, text, image: item.image || "", title: item.title, source: item.source, link: item.link, time: item.time }, "hourly cap reached");
        }
        continue;
      }
      try {
        const ok = await sendCard(sock, d._id, item, text);
        if (ok) {
          noteSent(d._id);
          sentTo += 1;
          // A live re-attempt succeeding must clear any queued retry
          // for the same group+item, or the drain would resend it.
          removeQueuedSend(`footballNews:${d._id}:${id}`);
        } else if (!isDeadGroup(d._id)) {
          // Send failed after guardedSend's own retries: queue it with
          // per-item retry logging instead of losing it.
          enqueueSend("footballNews", d._id, { id, text, image: item.image || "", title: item.title, source: item.source, link: item.link, time: item.time }, "send failed");
        }
        await new Promise((r) => setTimeout(r, SEND_GAP_MS));
      } catch (err) {
        await handleSendError(sock, "footballNews", d._id, err);
        if (!isDeadGroup(d._id)) {
          enqueueSend("footballNews", d._id, { id, text, image: item.image || "", title: item.title, source: item.source, link: item.link, time: item.time }, err?.message || String(err));
        }
      }
    }
    if (sentTo) {
      if (isCatchup && Date.now() - item.time > CATCHUP_FRESH_MS) catchupsSent += 1;
      lastCardAt = Date.now();
      cardSendTimes.push(lastCardAt);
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

// --- Persistent send queue drain (2026-12-11) ---------------------------
// Retries failed/capped news sends from features/sendQueue.js. Runs every
// tick; each due entry is attempted once, then re-queued with backoff or
// dropped after MAX_QUEUE_ATTEMPTS. Quiet-hours groups are left queued
// (the 07:00 morning catch-up covers them). A group that turned news
// off, or is now dead, has its entries dropped instead of retried.
let drainingQueue = false;
const processSendQueue = async () => {
  if (drainingQueue) return;
  const due = dueQueuedSends().filter((i) => i.engine === "footballNews");
  if (!due.length) return;
  const sock = getSock();
  if (!sock?.user) return;
  drainingQueue = true;
  try {
    let docs = [];
    try {
      docs = await group.find({ _id: { $in: due.map((i) => i.groupJid) } }).toArray();
    } catch (err) {
      console.error("[footballNews] queue group load failed:", err.message);
      return;
    }
    const byId = new Map(docs.map((d) => [d._id, d]));
    for (const entry of due) {
      const doc = byId.get(entry.groupJid);
      if (!doc?.isNewsOn) { markQueuedDone(entry.id); continue; }
      if (isDeadGroup(entry.groupJid)) { markQueuedDone(entry.id); continue; }
      const settings = groupSettings(doc);
      if (inQuietHours(settings)) continue;
      if (!underHourlyCap(entry.groupJid, settings.maxPerHour)) continue;
      const p = entry.payload || {};
      const ok = await sendCard(sock, entry.groupJid, { image: p.image || "" }, p.text || "");
      if (ok) {
        noteSent(entry.groupJid);
        markQueuedDone(entry.id);
        await saveItem({ _id: p.id, posted: true, postedAt: new Date() });
        console.log(`[footballNews] queue retry delivered "${(p.title || "").slice(0, 60)}" to ${entry.groupJid}`);
      } else {
        markQueuedAttempt(entry.id, "send failed");
      }
      await new Promise((r) => setTimeout(r, SEND_GAP_MS));
    }
  } finally {
    drainingQueue = false;
  }
};

// --- Polling -----------------------------------------------------------------------
// 2026-12-11: a transient fetch failure no longer backs the source off
// for up to 30 minutes. Each poll retries in-poll (up to 3 attempts,
// 2s/5s apart, curl then Bun fetch each time via fetchFeedOnce), and
// the post-failure backoff is capped at 5 minutes.
const pollSource = async (feed) => {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { notModified, items } = await fetchFeedOnce(feed);
      feed.failures = 0;
      feed.lastOkAt = Date.now();
      feed.lastError = "";
      feed.nextDue = Date.now() + feed.interval;
      if (!notModified) {
        feed.itemsSeen += items.length;
        const all = items;
        if (!feed.bootstrapped) {
          // First successful poll of this source ever: baseline only.
          feed.bootstrapped = true;
          await processItems(all, { seedOnly: true });
        } else {
          await processItems(all);
        }
      }
      saveSourceHealth(feed);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 2_000 : 5_000));
    }
  }
  feed.failures += 1;
  feed.lastError = lastErr?.message || String(lastErr);
  const backoff = Math.min(5 * 60_000, feed.interval * 2 ** feed.failures);
  feed.nextDue = Date.now() + backoff;
  console.error(`[footballNews] ${feed.name} failed (${feed.failures}x, retry in ${Math.round(backoff / 1000)}s):`, feed.lastError);
  saveSourceHealth(feed);
};

const tick = async () => {
  if (ticking || !CONFIG.enabled) return;
  ticking = true;
  try {
    const now = Date.now();
    catchupsSent = 0; // per-tick budget (2026-12-11: was never reset, so after 5 catch-ups ever, none could ever run again)
    const due = sources.filter((s) => s.nextDue <= now);
    if (due.length) {
      lastPollAt = now;
      for (const f of due) await pollSource(f); // priority order: Fabrizio, Ornstein, Vetland
    }
    // Retry failed/capped sends from the persistent queue (2026-12-11).
    await processSendQueue().catch((e) => console.error("[footballNews] send queue:", e.message));
    await runMorningCatchup().catch((e) => console.error("[footballNews] morning catch-up:", e.message));
  } catch (err) {
    console.error("[footballNews tick]", err.message);
  } finally {
    ticking = false;
  }
};

// 07:00 WAT morning catch-up: send queued overnight items (posted:false in
// the DB) newest first, cap 10. Runs once per WAT day; if the bot restarts
// after 07:00 with items still pending, the next tick sends them instead of
// waiting for tomorrow.
let morningCatchupDoneFor = "";
const runMorningCatchup = async () => {
  if (watHour() < 7) return;
  const today = watDateString();
  if (morningCatchupDoneFor === today) return;
  morningCatchupDoneFor = today;
  const docs = await itemsCol()
    .find({ posted: false, legacy: { $ne: true }, time: { $gte: new Date(Date.now() - CATCHUP_MAX_AGE_MS) } })
    .sort({ time: -1 })
    .limit(200)
    .toArray();
  const picked = selectMorningCatchup(docs);
  if (!picked.length) return;
  const items = picked.map((d) => ({
    title: d.title,
    link: d.url,
    guid: d._id,
    desc: d.desc || "",
    image: d.image || "",
    source: d.source,
    sourceId: d.source === "@FabrizioRomanoTG" ? "tg-fabrizio" : d.source === "@David_Ornstein" ? "tg-ornstein" : d.source === "@vetland_sports_football1" ? "tg-vetland" : "",
    journalist: d.journalist || "",
    time: d.time instanceof Date ? d.time.getTime() : d.time,
  }));
  console.log(`[footballNews] morning catch-up: sending ${items.length} queued overnight item(s)`);
  await processItems(items, { morningCatchup: true });
};

const refreshNewsNow = async () => {
  for (const s of sources) s.nextDue = 0;
  await tick();
  return getNewsStatus();
};

// --- On-demand (-fnews) ---------------------------------------------------------------
const fetchAllItems = async () => {
  const results = await Promise.allSettled(sources.map((f) => fetchFeedOnce(f)));
  const all = [];
  results.forEach((r) => {
    if (r.status === "fulfilled" && !r.value.notModified) all.push(...r.value.items);
  });
  const seen = new Set();
  const unique = [];
  for (const item of all.sort((a, b) => b.time - a.time)) {
    const key = titleKey(item.title);
    if (seen.has(key)) continue;
    const tokens = headlineTokens(item.title);
    if (unique.some((u) => Math.abs(u.time - item.time) <= DEDUPE_WINDOW_MS && storySimilarity(tokens, headlineTokens(u.title)) >= SIMILARITY_THRESHOLD)) continue;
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
      const link = it.link;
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
    pollMs: CONFIG.pollMs,
    antiSpam: { maxCardsPer5Min: MAX_CARDS_PER_WINDOW, minCardGapMs: MIN_CARD_GAP_MS, hardMaxPerHour: HARD_MAX_PER_HOUR },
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
  inactive: [],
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
    desc: "This is a test card from the automated football news engine. Real stories come only from @vetland_sports_football1, @FabrizioRomanoTG and @David_Ornstein on Telegram.",
    link: "https://t.me/FabrizioRomanoTG",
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
        s.nextDue = Date.now() + 3_000 + i * 1_000;
      });
      setInterval(() => tick().catch((e) => console.error("[footballNews] tick:", e.message)), TICK_MS).unref();
      console.log(`[footballNews] engine started: ${sources.length} Telegram channels only (${sources.map((x) => x.name).join(", ")}) every ${CONFIG.pollMs / 1000}s, immediate posting, burst guard ${MAX_CARDS_PER_WINDOW} cards/5min, no card gap, ${HARD_MAX_PER_HOUR}/hour/group, top5Only: ${CONFIG.top5Only}`);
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
  parseTelegramChannel,
  isSpamPost,
  cleanPostText,
  TELEGRAM_CHANNELS,
  storySimilarity,
  articleId,
  // exported for tests (quietWindowFor, watDateString, selectMorningCatchup
  // are already exported at definition)
  CATCHUP_MAX_AGE_MS,
  CATCHUP_MAX_PER_RUN,
  MORNING_CATCHUP_CAP,
};
