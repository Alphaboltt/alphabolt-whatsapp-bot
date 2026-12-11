// Manchester United only news (owner instruction 2026-12-10).
// Toggle per group: -toggle unitednews on|off. On demand: -unitednews.
// Sources (public Telegram previews, t.me/s/<channel>):
//   @manchester, @manchester_utdffc (United channels, all posts)
//   @FabrizioRomanoTG, @David_Ornstein, @vetland_sports_football1
//     (filtered to Manchester United only)
// Goals/videos invite https://t.me/+akW12At1tGg2Yzgy is a PRIVATE invite:
// its public page is a join screen with no posts (verified 2026-12-10), so
// it cannot be read without a Telegram account joined to it. Owner
// instruction later on 2026-12-10: take United goal videos from the goal
// page already used by live scores, @Futbol_Goals_Highlights, instead.
// Only structured goal posts from a Manchester United match (either team
// scoring) with a video are taken, sent immediately, and deduped per
// group against the liveScores goal-video hunt via goalVideoDelivery.js,
// so a group with both livescore and unitednews on gets each video once.
// Poll 30s, immediate send, seed silently on first poll per source
// (fresh United goals under 20 minutes still catch up after a restart),
// exact/near-identical dedupe, and no double-send to groups that already
// get the same Fabrizio/Ornstein/Vetland post via general -toggle news.
import mdClient from "../db/client.js";
import { group } from "../db/groupData.js";
import { getSock } from "../core/socketRef.js";
import { handleSendError, isDeadGroup, guardedSend } from "../core/sendGuard.js";
import fs from "fs";
import { parseChannelHtml, parseGoalCaption, fetchChannelPosts, downloadAndPrepare, captionKeyOf, ONLY_CHANNEL } from "./telegramGoals.js";
import { claimGoalVideoDelivery, completeGoalVideoDelivery, releaseGoalVideoDelivery } from "./goalVideoDelivery.js";
import { headlineTokens, tokenSimilarity, titleKey } from "./newsClassify.js";
import { selectMorningCatchup, quietWindowFor, watDateString } from "./footballNews.js";
import {
  enqueueSend,
  dueQueuedSends,
  markQueuedAttempt,
  markQueuedDone,
  removeQueuedSend,
} from "./sendQueue.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const POLL_MS = 30_000;
const GOAL_MAX_AGE_MS = 70 * 60_000; // same freshness window as the liveScores hunt
const GOAL_CATCHUP_MS = 20 * 60_000; // fresh goals still send on first poll after restart
const MAX_AGE_MS = 24 * 60 * 60_000;
const CATCHUP_MAX_AGE_MS = 9 * 60 * 60_000; // 2026-12-11: overnight/outage recovery, was 3h
const MORNING_CATCHUP_CAP = 10;
const SEED_FRESH_MS = 20 * 60_000; // first poll: posts this fresh catch up, older ones seed silently

const SOURCES = [
  { id: "mu-manchester", name: "@manchester", channel: "manchester", unitedChannel: true },
  { id: "mu-utdffc", name: "@manchester_utdffc", channel: "manchester_utdffc", unitedChannel: true },
  { id: "mu-fabrizio", name: "@FabrizioRomanoTG", channel: "FabrizioRomanoTG", unitedChannel: false },
  { id: "mu-ornstein", name: "@David_Ornstein", channel: "David_Ornstein", unitedChannel: false },
  { id: "mu-vetland", name: "@vetland_sports_football1", channel: "vetland_sports_football1", unitedChannel: false },
  { id: "mu-goals", name: "@Futbol_Goals_Highlights", channel: ONLY_CHANNEL, unitedChannel: true, goalChannel: true },
];
const PRIVATE_INVITE = "https://t.me/+akW12At1tGg2Yzgy";

const UNITED_RE = /\b(manchester united|man united|man utd|mufc|red devils|old trafford|amorim|bruno fernandes|rashford|mainoo|garnacho|hojlund|højlund|sesko|šeško|mbeumo|cunha|amad|dalot|mazraoui|de ligt|maguire|yoro|shaw|ugarte|casemiro|mount|zirkzee|dorgu|heaven|lammens|bayindir|onana|INEOS|glazers?)\b/i;
const isUnitedPost = (text) => UNITED_RE.test(text || "");

// Strict Manchester United side match for goal captions. "United" alone
// is not enough (Newcastle United, Leeds United, West Ham United) and
// "Manchester" alone is not enough (Manchester City).
const MAN_UTD_SIDES = new Set(["manchester united", "man united", "man utd", "manchester utd", "mufc"]);
const isManUtdSide = (name) => MAN_UTD_SIDES.has(
  (name || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\b(fc|afc)\b/g, " ").replace(/\s+/g, " ").trim(),
);
// A United match goal: structured @Futbol_Goals_Highlights caption, one
// side is Manchester United, and the post carries the video file.
const isUnitedGoalPost = (post) => {
  if (!post?.videoUrl) return false;
  const cap = parseGoalCaption(post.text);
  return !!cap && cap.homeScore + cap.awayScore >= 1 && (isManUtdSide(cap.home) || isManUtdSide(cap.away));
};

const AD_TAIL_RE = /\s*[💧🔥🦘]?\s*(rainbet\.com|roobet\b)[\s\S]*$/i;
const SPAM_RE = /\b(betting|bet now|odds boost|promo ?code|sponsored|giveaway|1xbet|betway|sportybet|casino|vip tips?|join (our|the) channel|subscribe now|new youtube video|youtube video uploaded)\b/i;
const cleanText = (t) => (t || "").replace(AD_TAIL_RE, "").replace(/�/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").replace(/\s+/g, " ").trim();
const isUsable = (post) => {
  const text = cleanText(post.text);
  if (SPAM_RE.test(text)) return false;
  if (post.videoUrl) return true; // goal/match videos even with short captions
  if (/\b(goal|line ?up|starting xi|full ?time|half ?time|kick ?off|team news)\b/i.test(text)) return text.length >= 3;
  return text.length >= (post.unitedChannel ? 15 : 40);
};

const itemsCol = () => mdClient.db("MyBotDataDB").collection("UnitedNewsItems");
const sourcesCol = () => mdClient.db("MyBotDataDB").collection("UnitedNewsSources");

let started = false;
let ticking = false;
const state = SOURCES.map((s) => ({ ...s, bootstrapped: false, failures: 0, lastOkAt: 0, lastError: "", itemsSeen: 0 }));
const recent = []; // {id, key, tokens, time, posted}

const watTime = (ts) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts || Date.now()));

// 2026-12-11 reliability fix: the text channels used plain Bun fetch
// only (15s, no curl fallback, no retry), the weakest fetch path in
// the bot. Now curl-first with in-poll retries, same as footballNews:
// attempt 1 curl, attempt 2 Bun fetch, attempt 3 curl, 1s/2s apart.
const fetchPreviewHtml = async (url) => {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt !== 1) {
        const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "15", "-A", UA, url], { stdout: "pipe", stderr: "pipe" });
        const text = await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0 || !text) throw new Error(`curl exit ${code}`);
        return text;
      }
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 1_000 : 2_000));
    }
  }
  throw lastErr;
};

const fetchSource = async (src) => {
  // Goal channel: two preview pages, fresh (no cache), so a busy night
  // cannot roll a United goal off page one before the sweep sees it.
  const raw = src.goalChannel
    ? await fetchChannelPosts(ONLY_CHANNEL, { fresh: true, pages: 2 })
    : parseChannelHtml(await fetchPreviewHtml(`https://t.me/s/${src.channel}`), src.channel);
  const posts = raw
    .map((p) => ({ ...p, text: cleanText(p.text), source: src.name, sourceId: src.id, unitedChannel: src.unitedChannel, goalChannel: !!src.goalChannel, link: `https://t.me/${src.channel}/${p.postId}`, time: p.timeMs }))
    .filter((p) => src.goalChannel
      ? isUnitedGoalPost(p) && p.time >= Date.now() - GOAL_MAX_AGE_MS
      : isUsable(p) && (src.unitedChannel || isUnitedPost(p.text)));
  return posts;
};

// Honest access check for the private goals/videos invite.
const checkPrivateInvite = async () => {
  try {
    const res = await fetch(PRIVATE_INVITE, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) });
    const html = await res.text();
    const posts = parseChannelHtml(html, "private");
    return { accessible: posts.length > 0, posts: posts.length, status: res.status };
  } catch (e) {
    return { accessible: false, posts: 0, error: e.message };
  }
};

const formatCard = (p) => {
  const kind = p.goalChannel ? "⚽ *UNITED MATCH GOAL*"
    : /\bgoal\b/i.test(p.text) ? "⚽ *UNITED GOAL*"
    : /\b(line ?up|starting xi|team news)\b/i.test(p.text) ? "📋 *UNITED LINEUP / TEAM NEWS*"
    : /\b(full ?time|half ?time|kick ?off)\b/i.test(p.text) ? "🔴 *UNITED MATCH UPDATE*"
    : "🔴 *MANCHESTER UNITED NEWS*";
  return [kind, "━━━━━━━━━━━━━━━━━━", p.text || "Video update", "", `📰 *Source:* ${p.source}`, `🕐 *Time:* ${watTime(p.time)} WAT`, "", "🔗 *Original post:*", p.link].join("\n");
};

const download = async (url, max) => {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length >= 5_000 && buf.length <= max ? buf : null;
  } catch { return null; }
};

// Post photo download, same pattern as footballNews sendCard: curl
// (reliable through the egress proxy), 5KB-5MB, null on any failure so
// the caller falls back to a text card instead of losing the post.
const downloadImage = async (url) => {
  if (!url) return null;
  try {
    const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "15", "-A", UA, url], { stdout: "pipe", stderr: "pipe" });
    const buf = Buffer.from(await new Response(proc.stdout).arrayBuffer());
    const code = await proc.exited;
    if (code !== 0 || buf.length < 5_000 || buf.length > 5_000_000) return null;
    return buf;
  } catch {
    return null;
  }
};

const sendPost = async (sock, jid, p, goalVideoBuffer = null) => {
  const text = formatCard(p);
  if (goalVideoBuffer) {
    return guardedSend(sock, "unitedNews goal", jid, { video: goalVideoBuffer, mimetype: "video/mp4", caption: text });
  }
  if (p.videoUrl && text.length <= 1000) {
    const buf = await download(p.videoUrl, 16_000_000);
    if (buf) return guardedSend(sock, "unitedNews", jid, { video: buf, caption: text });
  }
  // 2026-12-11: United posts finally carry their picture, like football
  // news. Video (goal posts) still wins above; a missing/failed download
  // falls through to the text card, never drops the post.
  if (p.imageUrl && text.length <= 1000) {
    const buf = await downloadImage(p.imageUrl);
    if (buf) return guardedSend(sock, "unitedNews", jid, { image: buf, caption: text });
  }
  return guardedSend(sock, "unitedNews", jid, { text });
};

const saveItem = async (doc) => { try { await itemsCol().updateOne({ _id: doc._id }, { $set: doc }, { upsert: true }); } catch {} };
const saveSource = async (s) => { try { await sourcesCol().updateOne({ _id: s.id }, { $set: { bootstrapped: s.bootstrapped, lastOkAt: s.lastOkAt ? new Date(s.lastOkAt) : null, lastError: s.lastError, failures: s.failures, updatedAt: new Date() } }, { upsert: true }); } catch {} };

const processPosts = async (posts, seedOnly) => {
  const fresh = posts.filter((p) => p.time >= Date.now() - MAX_AGE_MS).sort((a, b) => a.time - b.time);
  let docs = [];
  if (!seedOnly) {
    try { docs = (await group.find({ isUnitedNewsOn: true }).toArray()).filter((d) => !isDeadGroup(d._id)); } catch {}
  }
  const sock = getSock();
  for (const p of fresh) {
    const id = `united:${p.key}`;
    const key = titleKey(p.text || p.key);
    const tokens = headlineTokens(p.text || "");
    const existing = recent.find((r) => r.id === id);
    if (existing?.posted) continue;
    if (!seedOnly && existing && Date.now() - p.time > CATCHUP_MAX_AGE_MS) continue;
    // Exact / near-identical duplicate from another source already posted.
    // A goal VIDEO is never blocked by an earlier text-only goal post of
    // the same goal; only an earlier video post dedupes it.
    // 2026-12-11: dedupe exact duplicates only (same title key, or
    // near-identical 0.98+). Distinct posts that merely read alike (0.85)
    // were being dropped as "duplicates".
    const dup = recent.some((r) => r.id !== id && r.posted && Math.abs(r.time - p.time) < 6 * 3600_000
      && (!p.goalChannel || r.video)
      && (r.key === key || tokenSimilarity(tokens, r.tokens) >= 0.98));
    const record = existing || { id, key, tokens, time: p.time, posted: false };
    Object.assign(record, { key, tokens, time: p.time, video: !!p.videoUrl });
    if (!existing) recent.push(record);
    await saveItem({ _id: id, title: p.text, text: p.text, source: p.source, url: p.link, time: new Date(p.time), posted: seedOnly || dup, baseline: !!seedOnly, video: !!p.videoUrl, image: p.imageUrl || "", unitedChannel: !!p.unitedChannel, goalChannel: !!p.goalChannel });
    if (seedOnly || dup || !docs.length || !sock?.user) { if (seedOnly || dup) record.posted = true; continue; }
    // United goal video: prepare the file once (download + compress under
    // the WhatsApp cap, same path as liveScores), then claim each group
    // in the shared delivery ledger so liveScores cannot resend it there.
    let goalVideoBuffer = null;
    if (p.goalChannel) {
      try {
        const { filePath } = await downloadAndPrepare(p);
        try { goalVideoBuffer = fs.readFileSync(filePath); }
        finally { try { fs.unlinkSync(filePath); } catch {} }
      } catch (e) {
        console.error(`[unitedNews] goal video prepare failed ${p.key}:`, e.message);
        continue; // retry next poll while inside the 70-minute window
      }
    }
    let sent = 0;
    let handled = 0; // delivered here, or already delivered by liveScores
    let inFlight = 0; // liveScores is delivering to that group right now
    for (const d of docs) {
      // General news already sends Fabrizio/Ornstein/Vetland to isNewsOn
      // groups; do not double-send those there. United channels are new.
      if (!p.unitedChannel && d.isNewsOn) continue;
      const identity = p.goalChannel ? (captionKeyOf(p) || p.key) : "";
      try {
        if (p.goalChannel) {
          const claim = await claimGoalVideoDelivery(identity, d._id, "unitedNews");
          if (!claim.claimed) {
            if (claim.inFlight) inFlight += 1; else handled += 1;
            continue;
          }
          const ok = await sendPost(sock, d._id, p, goalVideoBuffer);
          if (ok) { await completeGoalVideoDelivery(identity, d._id); sent += 1; handled += 1; }
          else await releaseGoalVideoDelivery(identity, d._id, "unitedNews");
        } else if (await sendPost(sock, d._id, p)) {
          sent += 1; handled += 1;
          // Live re-attempt succeeding clears any queued retry for the
          // same group+item, or the drain would resend it.
          removeQueuedSend(`unitedNews:${d._id}:${id}`);
        }
        else if (!p.goalChannel && !isDeadGroup(d._id)) {
          // Text send failed after guardedSend's own retries: queue it
          // with per-item retry logging instead of losing it. Goal
          // videos are NOT queued here: the shared delivery ledger plus
          // the liveScores hunt already retry them while in window.
          enqueueSend("unitedNews", d._id, { id, text: formatCard(p), title: p.text, source: p.source, link: p.link, time: p.time, image: p.imageUrl || "", unitedChannel: !!p.unitedChannel }, "send failed");
        }
        await new Promise((r) => setTimeout(r, 1000));
      } catch (e) {
        if (p.goalChannel) await releaseGoalVideoDelivery(identity, d._id, "unitedNews");
        await handleSendError(sock, "unitedNews", d._id, e);
      }
    }
    // Mark posted once every target group is handled. If liveScores is
    // mid-delivery to some group, stay unposted and re-check next poll:
    // its claim will resolve to sent (skip) or released (we send).
    if (handled && !inFlight) {
      record.posted = true;
      await saveItem({ _id: id, posted: true, postedAt: new Date(), groups: sent });
      console.log(`[unitedNews] posted ${p.key} to ${sent} group(s)${handled > sent ? ` (${handled - sent} already had it via liveScores)` : ""}`);
    }
  }
};

const poll = async () => {
  if (ticking) return;
  ticking = true;
  try {
    // 2026-12-11: sources poll in parallel. Sequential polling let one
    // slow/hanging source delay all the others in the same tick, and the
    // ticking guard then blocked the next tick too.
    await Promise.allSettled(state.map((src) => pollOneSource(src)));
    await processUnitedQueue().catch((e) => console.error("[unitedNews] send queue:", e.message));
    await runMorningCatchup().catch((e) => console.error("[unitedNews] morning catch-up:", e.message));
  } finally { ticking = false; }
};

// One source, independent of the others: fetch (curl-first, retries
// inside fetchSource), then process or seed.
const pollOneSource = async (src) => {
  try {
    const posts = await fetchSource(src);
    src.failures = 0; src.lastOkAt = Date.now(); src.lastError = ""; src.itemsSeen += posts.length;
    if (!src.bootstrapped) {
      src.bootstrapped = true;
      if (src.goalChannel) {
        // A restart mid-match must not seed away a goal scored minutes
        // ago: fresh United goals catch up, older ones seed silently.
        // The delivery ledger stops any double-send vs liveScores.
        const fresh = posts.filter((x) => Date.now() - x.time <= GOAL_CATCHUP_MS);
        await processPosts(posts.filter((x) => !fresh.includes(x)), true);
        if (fresh.length) await processPosts(fresh, false);
        console.log(`[unitedNews] seeded ${src.name} silently (${posts.length - fresh.length}), ${fresh.length} fresh goal(s) caught up`);
      } else {
        // 2026-12-11: seeding everything silently swallowed posts made
        // minutes before the bot started. Fresh posts catch up instead.
        const fresh = posts.filter((x) => Date.now() - x.time <= SEED_FRESH_MS);
        await processPosts(posts.filter((x) => !fresh.includes(x)), true);
        if (fresh.length) await processPosts(fresh, false);
        console.log(`[unitedNews] seeded ${src.name} silently (${posts.length - fresh.length}), ${fresh.length} fresh caught up`);
      }
    }
    else await processPosts(posts, false);
  } catch (e) {
    src.failures += 1; src.lastError = e.message;
    console.error(`[unitedNews] ${src.name} failed:`, e.message);
  }
  saveSource(src);
};

// --- Persistent send queue drain (2026-12-11) ---------------------------
// Retries failed United text sends from features/sendQueue.js. Same
// double-send guard as the live path: Fabrizio/Ornstein/Vetland items
// are never re-sent to groups that already get them via general news.
let drainingQueue = false;
const processUnitedQueue = async () => {
  if (drainingQueue) return;
  const due = dueQueuedSends().filter((i) => i.engine === "unitedNews");
  if (!due.length) return;
  const sock = getSock();
  if (!sock?.user) return;
  drainingQueue = true;
  try {
    let docs = [];
    try {
      docs = (await group.find({ _id: { $in: due.map((i) => i.groupJid) } }).toArray());
    } catch (err) {
      console.error("[unitedNews] queue group load failed:", err.message);
      return;
    }
    const byId = new Map(docs.map((d) => [d._id, d]));
    for (const entry of due) {
      const doc = byId.get(entry.groupJid);
      const p = entry.payload || {};
      if (!doc?.isUnitedNewsOn || isDeadGroup(entry.groupJid)) { markQueuedDone(entry.id); continue; }
      if (!p.unitedChannel && doc.isNewsOn) { markQueuedDone(entry.id); continue; }
      // 2026-12-11: queued retries carry the picture too. Rebuild the
      // post from the queued payload (title is the raw text) and send
      // through sendPost so the image path is used; entries queued
      // before this change have no title and fall back to text only.
      const ok = p.title
        ? await sendPost(sock, entry.groupJid, { text: p.title, source: p.source, link: p.link, time: p.time, imageUrl: p.image || "", unitedChannel: !!p.unitedChannel, goalChannel: false })
        : await guardedSend(sock, "unitedNews queue", entry.groupJid, { text: p.text || "" });
      if (ok) {
        markQueuedDone(entry.id);
        console.log(`[unitedNews] queue retry delivered "${(p.title || "").slice(0, 60)}" to ${entry.groupJid}`);
      } else {
        markQueuedAttempt(entry.id, "send failed");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    drainingQueue = false;
  }
};

// 07:00 WAT morning catch-up (2026-12-11): send queued overnight items
// (posted:false in the DB) newest first, cap 10. Once per WAT day; a
// restart after 07:00 with items pending sends them on the next poll.
let morningCatchupDoneFor = "";
const runMorningCatchup = async () => {
  const h = parseInt(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(new Date()), 10);
  if (h < 7) return;
  const today = watDateString();
  if (morningCatchupDoneFor === today) return;
  morningCatchupDoneFor = today;
  const docs = await itemsCol()
    .find({ posted: false, baseline: { $ne: true }, time: { $gte: new Date(Date.now() - CATCHUP_MAX_AGE_MS) } })
    .sort({ time: -1 })
    .limit(200)
    .toArray();
  const picked = selectMorningCatchup(docs, Date.now(), MORNING_CATCHUP_CAP);
  if (!picked.length) return;
  // Goal posts need the real .mp4 URL, which the DB does not store (url is
  // the Telegram post link). Recover it from a fresh channel fetch; if the
  // post has rolled off, leave it unposted - the liveScores channel sweep
  // covers the same goal video via the shared delivery ledger.
  let goalPosts = [];
  if (picked.some((d) => d.goalChannel)) {
    try { goalPosts = await fetchChannelPosts(ONLY_CHANNEL, { fresh: true, pages: 3 }); } catch {}
  }
  const posts = [];
  for (const d of picked) {
    const key = String(d._id).replace(/^united:/, "");
    let videoUrl = "";
    if (d.goalChannel) {
      const fresh = goalPosts.find((x) => x.key === key);
      if (!fresh?.videoUrl) continue;
      videoUrl = fresh.videoUrl;
    }
    posts.push({
      key,
      text: d.text || d.title || "",
      link: d.url,
      time: d.time instanceof Date ? d.time.getTime() : d.time,
      source: d.source,
      sourceId: "",
      unitedChannel: !!d.unitedChannel,
      goalChannel: !!d.goalChannel,
      videoUrl,
      imageUrl: d.image || "",
    });
  }
  if (!posts.length) return;
  console.log(`[unitedNews] morning catch-up: sending ${posts.length} queued overnight item(s)`);
  await processPosts(posts, false);
};

const loadState = async () => {
  try {
    const docs = await itemsCol().find({ time: { $gte: new Date(Date.now() - MAX_AGE_MS) } }).sort({ time: -1 }).limit(1000).toArray();
    for (const d of docs) recent.push({ id: d._id, key: titleKey(d.title || ""), tokens: headlineTokens(d.title || ""), time: d.time instanceof Date ? d.time.getTime() : d.time || 0, posted: !!d.posted });
    const health = await sourcesCol().find({}).toArray();
    for (const s of state) if (health.find((h) => h._id === s.id)?.bootstrapped) s.bootstrapped = true;
  } catch (e) { console.error("[unitedNews] loadState:", e.message); }
};

const getUnitedNewsText = async (limit = 6) => {
  const results = await Promise.allSettled(state.map((s) => fetchSource(s)));
  const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const seen = new Set(); const unique = [];
  for (const p of all.sort((a, b) => b.time - a.time)) {
    const key = titleKey(p.text || p.key);
    if (seen.has(key)) continue;
    if (unique.some((u) => tokenSimilarity(headlineTokens(p.text || ""), headlineTokens(u.text || "")) >= 0.98)) continue;
    seen.add(key); unique.push(p);
    if (unique.length >= limit) break;
  }
  if (!unique.length) return "🔴 No Manchester United news available right now. Try again later.";
  return `🔴 *Manchester United News*\n━━━━━━━━━━━━━━━━\n` + unique.map((p, i) => `${i + 1}. *${p.text.slice(0, 220)}* (${p.source}${p.videoUrl ? ", video" : ""})\nRead more: ${p.link}`).join("\n\n");
};

const getUnitedStatus = async () => ({
  running: started,
  pollMs: POLL_MS,
  sources: state.map((s) => ({ name: s.name, ok: s.failures === 0 && !!s.lastOkAt, failures: s.failures, lastError: s.lastError, itemsSeen: s.itemsSeen })),
  privateInvite: await checkPrivateInvite(),
});

const startUnitedNews = () => {
  if (started) return;
  started = true;
  loadState().finally(() => {
    setTimeout(() => poll().catch(() => {}), 5_000).unref();
    setInterval(() => poll().catch(() => {}), POLL_MS).unref();
    console.log(`[unitedNews] engine started: ${state.map((s) => s.name).join(", ")} every ${POLL_MS / 1000}s (United goal videos from @${ONLY_CHANNEL}; private goals invite has no public preview)`);
  });
};

export { startUnitedNews, getUnitedNewsText, getUnitedStatus, checkPrivateInvite, fetchSource, isUnitedPost, isUnitedGoalPost, isManUtdSide, isUsable, cleanText, SOURCES, PRIVATE_INVITE, sendPost, downloadImage };
