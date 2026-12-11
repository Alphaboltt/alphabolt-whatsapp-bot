// Telegram goal videos for live scores (Alphabolt, 2026-12-04).
// ONLY source since 2026-12-10 (owner instruction): the public Telegram
// channel @Futbol_Goals_Highlights (https://t.me/Futbol_Goals_Highlights).
// No other Telegram channel and no YouTube fallback: if this channel has
// no matching video, the hunt ends with no video rather than posting a
// wrong or fake one. Flashscore still drives all live notifications;
// this module only supplies the goal video file after a goal.
//
// How it works: the public channel exposes a web preview at
// https://t.me/s/Futbol_Goals_Highlights with no login needed. Goal posts
// carry a direct .mp4 URL on Telegram's CDN (telesco.pe). Captions are
// structured English, verified live 2026-12-10 on yesterday's goals:
//   "Goal l Arsenal 0-1 Real Madrid l Kylian Mbappe"
//   "Goal l Borussia Dortmund 2-1 Inter Milan l Maximilian Beier"
// (the separator renders as a lowercase L in the preview text).
// Older pages are reachable with ?before=<postId>, so a busy night with
// more than 20 posts cannot roll a goal off the first page before the
// hunt finds it. No Telegram session, no API key, no secrets.
//
// Matching is strict on purpose: a wrong video is worse than no video.
// A post must have a video, land within the window after the goal, and
// either match the structured caption exactly (both teams in the right
// orientation plus the exact new score), or name the scorer plus a team,
// or carry the exact minute plus exact new score plus a team.

import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import mdClient from "../db/client.js";

const execFileAsync = promisify(execFile);

const FETCH_TIMEOUT_MS = 20_000;
const VIDEO_TIMEOUT_MS = 90_000;
const CACHE_TTL_MS = 45_000;
const WINDOW_BEFORE_MS = 3 * 60_000;
const WINDOW_AFTER_MS = 120 * 60_000; // 2026-12-11: channel posts can arrive late; was 60min
const WHATSAPP_MAX_BYTES = 15.5 * 1024 * 1024; // stay under the 16MB cap
const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
const MAX_CLIP_SECONDS = 180; // longer than this is a compilation, not a goal

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const enabled = () => (process.env.TELEGRAM_GOALS_ENABLED || "true").toLowerCase() !== "false";
const dryRun = () => (process.env.TELEGRAM_GOALS_DRY_RUN || "").toLowerCase() === "true";

// Owner instruction 2026-12-10: this channel ONLY. Any old
// TELEGRAM_GOAL_CHANNELS value in .env is deliberately ignored so a stale
// config can never reintroduce another source.
const ONLY_CHANNEL = "Futbol_Goals_Highlights";
const channels = () => [ONLY_CHANNEL];

const postsCol = () => mdClient.db("MyBotDataDB").collection("TelegramGoalPosts");

// ---------- text normalisation ----------
const normLatin = (s) =>
  (s || "")
    .toLowerCase()
    .replace(/ø/g, "o").replace(/æ/g, "ae").replace(/œ/g, "oe")
    .replace(/ß/g, "ss").replace(/đ/g, "d").replace(/ł/g, "l")
    .replace(/þ/g, "th").replace(/ð/g, "d").replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const latinTokens = (s) =>
  new Set(normLatin(s).split(" ").filter((t) => t.length >= 3 && t !== "the"));

// Arabic and Kurdish share the script. Unify letter variants so caption
// spellings match the map below (alef forms, teh marbuta, Kurdish letters).
const normArabic = (s) =>
  (s || "")
    .replace(/[\u0640\u064B-\u0652\u0670]/g, "") // tatweel and vowel marks
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ڕ/g, "ر")
    .replace(/ڵ/g, "ل")
    .replace(/ڤ/g, "ف")
    .replace(/گ/g, "ك")
    .replace(/چ/g, "ج")
    .replace(/پ/g, "ب")
    .replace(/ژ/g, "ز")
    .replace(/ۆ/g, "و")
    .replace(/ە/g, "ه")
    .replace(/ی/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/\s+/g, " ")
    .trim();

// Latin team token -> Arabic/Kurdish spellings seen in goal captions.
const AR_TEAM_TOKENS = {
  arsenal: ["ارسنال"],
  chelsea: ["تشيلسي"],
  liverpool: ["ليفربول"],
  manchester: ["مانشستر"],
  city: ["سيتي"],
  united: ["يونايتد"],
  tottenham: ["توتنهام"],
  hotspur: ["هوتسبير", "هوتسبر"],
  newcastle: ["نيوكاسل"],
  fulham: ["فولهام"],
  brighton: ["برايتون"],
  ham: ["هام"],
  west: ["وست"],
  aston: ["استون"],
  villa: ["فيلا"],
  everton: ["ايفرتون"],
  brentford: ["برينتفورد"],
  wolverhampton: ["وولفرهامبتون"],
  wolves: ["وولفرهامبتون"],
  palace: ["بالاس"],
  forest: ["فورست"],
  bournemouth: ["بورنموث"],
  leeds: ["ليدز"],
  sunderland: ["سندرلاند"],
  burnley: ["بيرنلي"],
  real: ["ريال"],
  madrid: ["مدريد"],
  barcelona: ["برشلونه"],
  atletico: ["اتلتيكو"],
  sevilla: ["اشبيليه"],
  valencia: ["فالنسيا"],
  villarreal: ["فياريال"],
  betis: ["بيتيس"],
  inter: ["انتر"],
  milan: ["ميلان"],
  juventus: ["يوفنتوس"],
  napoli: ["نابولي"],
  roma: ["روما"],
  lazio: ["لاتسيو"],
  atalanta: ["اتالانتا"],
  bayern: ["بايرن"],
  munich: ["ميونخ", "ميونشن"],
  dortmund: ["دورتموند"],
  leipzig: ["لايبزيغ"],
  leverkusen: ["ليفركوزن"],
  paris: ["باريس"],
  germain: ["جيرمان"],
  marseille: ["مارسيليا"],
  monaco: ["موناكو"],
  lille: ["ليل"],
  lyon: ["ليون"],
  toulouse: ["تولوز"],
  alaves: ["الافيس"],
  espanyol: ["اسبانيول"],
  paderborn: ["بادربورن"],
  getafe: ["خيتافي"],
  girona: ["جيرونا"],
  sociedad: ["سوسيداد"],
  bilbao: ["بلباو"],
  como: ["كومو"],
  bologna: ["بولونيا"],
  fiorentina: ["فيورنتينا"],
  torino: ["تورينو"],
  stuttgart: ["شتوتغارت"],
  frankfurt: ["فرانكفورت"],
  wolfsburg: ["فولفسبورغ"],
  gladbach: ["غلادباخ"],
  monchengladbach: ["غلادباخ"],
  lens: ["لانس"],
  rennes: ["رين"],
  nice: ["نيس"],
  nantes: ["نانت"],
  strasbourg: ["ستراسبورغ"],
  coventry: ["كوفنتري"],
  ipswich: ["ابسويتش"],
  hull: ["هال"],
};

// Arabic letter to Latin sound, for scorer surname matching. Arabic script
// has no short vowels, so both sides are compared on consonant skeletons.
const AR_TO_LATIN = {
  ا: "a", ب: "b", ت: "t", ث: "th", ج: "j", ح: "h", خ: "kh", د: "d",
  ذ: "z", ر: "r", ز: "z", س: "s", ش: "sh", ص: "s", ض: "d", ط: "t",
  ظ: "z", ع: "", غ: "gh", ف: "f", ق: "q", ك: "k", ل: "l", م: "m",
  ن: "n", ه: "h", و: "w", ي: "y", ة: "h", ى: "a", ؤ: "w", ئ: "y",
  ء: "", ڕ: "r", ڵ: "l", ڤ: "v", گ: "g", چ: "ch", پ: "p", ژ: "zh",
  ۆ: "o", ە: "e", ی: "y", ک: "k", ێ: "e",
};

const transliterate = (arabicWord) =>
  [...(arabicWord || "")].map((ch) => AR_TO_LATIN[ch] ?? "").join("");

// Fold sounds Arabic cannot separate (f/v, g/gh, w/u, y/i) and drop vowels,
// leaving a consonant skeleton that survives transliteration. Latin C folds
// by sound: soft C (before e/i/y) to s, hard C to k, because Arabic writes
// the sound it hears, س for soft and ك for hard (2026-12-05: "Caicedo"
// skeletoned to "ccd" but كايسيدو to "ksd", so the scorer never matched;
// with the sound fold both sides skeleton to "ksd" exactly). The
// exact-equality rule for short skeletons stays, keeping false positives
// out; the score-based routes below cover names this still misses.
const skeleton = (latin) =>
  (latin || "")
    .toLowerCase()
    .replace(/gh/g, "g")
    .replace(/kh/g, "k")
    .replace(/sh/g, "s")
    .replace(/th/g, "t")
    .replace(/ch/g, "c")
    .replace(/zh/g, "z")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/v/g, "f")
    .replace(/w/g, "u")
    .replace(/y/g, "i")
    .replace(/[aeiou]/g, "");

const editDistance = (a, b) => {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
};

// Does any Arabic word in the caption transliterate to the scorer surname?
const scorerMatchesArabic = (caption, scorerTokens) => {
  if (!scorerTokens.length) return false;
  const words = (caption || "").split(/\s+/).filter((w) => /[\u0600-\u06FF]/.test(w));
  const skeletons = words.map((w) => skeleton(transliterate(normArabic(w)))).filter((s) => s.length >= 2);
  return scorerTokens.some((tok) => {
    const target = skeleton(tok);
    // Short surnames can leave a 2-letter skeleton (Olise -> ls). Allow
    // those on exact equality only, never fuzzy.
    if (target.length < 2) return false;
    return skeletons.some((s) => s === target || (target.length >= 4 && editDistance(s, target) <= 1));
  });
};

// ---------- caption parsing ----------
const decodeEntities = (s) =>
  (s || "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));

const stripTags = (s) => decodeEntities((s || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

// Parse a t.me/s/ preview page into posts. Exported for tests.
const parseChannelHtml = (html, channel) => {
  const posts = [];
  const blocks = (html || "").split("tgme_widget_message_wrap");
  for (const block of blocks.slice(1)) {
    const idMatch = block.match(/data-post="([^"]+)"/);
    if (!idMatch) continue;
    const fullId = idMatch[1]; // e.g. "Premierleague101/905"
    const postId = fullId.split("/").pop();
    const timeMatch = block.match(/<time datetime="([^"]+)"/);
    const timeMs = timeMatch ? Date.parse(timeMatch[1]) : 0;
    const textMatch = block.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    const text = textMatch ? stripTags(textMatch[1]) : "";
    const videoMatch = block.match(/<video[^>]+src="([^"]+)"/);
    const videoUrl = videoMatch ? decodeEntities(videoMatch[1]) : "";
    // Post photo, same extraction as footballNews: Telegram renders it as
    // a background-image on the message block. Emoji images are not photos.
    // (2026-12-11: unitedNews never carried pictures because this parser
    // returned text + video only.) Video posts may also carry a poster
    // image here; callers keep video priority over image.
    const imageUrl =
      [...block.matchAll(/background-image:url\('([^']+)'\)/g)]
        .map((m) => decodeEntities(m[1]))
        .find((u) => !u.includes("telegram.org/img/emoji")) || "";
    const durMatch = block.match(/tgme_widget_message_video_duration[^>]*>([^<]+)</);
    let durationSec = 0;
    if (durMatch) {
      const parts = durMatch[1].trim().split(":").map((p) => parseInt(p, 10));
      if (parts.length && parts.every((p) => !Number.isNaN(p))) {
        durationSec = parts.reduce((acc, p) => acc * 60 + p, 0);
      }
    }
    posts.push({
      key: `${channel}/${postId}`,
      channel,
      postId,
      timeMs,
      text,
      videoUrl,
      imageUrl,
      durationSec,
    });
  }
  return posts;
};

// Minutes mentioned in a caption: "د 21", "د60", "[90+4']", "21'", "دقيقة 60".
const captionMinutes = (text) => {
  const found = new Set();
  const t = text || "";
  for (const m of t.matchAll(/د\s*(\d{1,3})/g)) found.add(parseInt(m[1], 10));
  for (const m of t.matchAll(/دقيقة\s*(\d{1,3})/g)) found.add(parseInt(m[1], 10));
  for (const m of t.matchAll(/\[(\d{1,3})(?:\+\d+)?['′]?\]/g)) found.add(parseInt(m[1], 10));
  for (const m of t.matchAll(/(\d{1,3})['′]/g)) found.add(parseInt(m[1], 10));
  return [...found].filter((n) => n >= 1 && n <= 130);
};

// Scores mentioned in a caption: "[0-1]", "Chelsea 1-1 Palace", "0:1".
const captionScores = (text) => {
  const found = [];
  for (const m of (text || "").matchAll(/\[(\d{1,2})\s*[-:]\s*(\d{1,2})\]/g)) {
    found.push([parseInt(m[1], 10), parseInt(m[2], 10)]);
  }
  for (const m of (text || "").matchAll(/(?:^|\s)(\d{1,2})\s*[-:]\s*(\d{1,2})(?:\s|$|[.,])/g)) {
    found.push([parseInt(m[1], 10), parseInt(m[2], 10)]);
  }
  return found;
};

const goalMinuteNumber = (goal) => {
  const m = String(goal?.minute || "").match(/(\d{1,3})/);
  return m ? parseInt(m[1], 10) : null;
};

const scorerTokensOf = (player) => {
  const parts = (player || "").replace(/\./g, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const toks = [...new Set([parts[0], parts[parts.length - 1]])]
    .map((p) => normLatin(p))
    .filter((t) => t.length >= 3);
  return toks;
};

const teamTokensOf = (match) => {
  const toks = new Set();
  for (const name of [match.homeFull, match.awayFull, match.home, match.away]) {
    for (const t of latinTokens(name)) toks.add(t);
  }
  // "Man United" style short names: keep "man" out, "united" stays.
  toks.delete("man");
  return [...toks];
};

// Structured caption from @Futbol_Goals_Highlights:
// "Goal l <Home> <H>-<A> <Away> l <Scorer>". Exported for tests.
const parseGoalCaption = (text) => {
  const m = String(text || "").trim().match(
    /^goal\s+(?:\||l)\s+(.+?)\s+(\d{1,2})\s*-\s*(\d{1,2})\s+(.+?)\s+(?:\||l)\s+(.+)$/i,
  );
  if (!m) return null;
  return {
    home: m[1].trim(),
    homeScore: parseInt(m[2], 10),
    awayScore: parseInt(m[3], 10),
    away: m[4].trim(),
    scorer: m[5].trim(),
  };
};

const sideMatches = (captionSide, matchNames) => {
  const cap = latinTokens(captionSide);
  if (!cap.size) return false;
  for (const name of matchNames) {
    for (const t of latinTokens(name)) {
      if (t !== "man" && cap.has(t)) return true;
    }
  }
  return false;
};

// Strict goal-to-post match. Returns true only on strong evidence.
const postMatchesGoal = (post, match, goal, goalTimeMs, scoreSnapshot) => {
  if (!post?.videoUrl) return false;
  if (post.durationSec && post.durationSec > MAX_CLIP_SECONDS) return false;
  if (!post.timeMs || !goalTimeMs) return false;
  if (post.timeMs < goalTimeMs - WINDOW_BEFORE_MS) return false;
  if (post.timeMs > goalTimeMs + WINDOW_AFTER_MS) return false;

  const text = post.text || "";
  const latin = ` ${normLatin(text)} `;
  const arabic = normArabic(text);
  const scorerToks = scorerTokensOf(goal.player);
  const teamToks = teamTokensOf(match);

  const scorerLatin = scorerToks.some((t) => latin.includes(` ${t} `) || latin.includes(t));
  const scorerArabic = scorerMatchesArabic(text, scorerToks);
  const teamLatin = teamToks.some((t) => latin.includes(t));
  const teamArabic = teamToks.some((t) =>
    (AR_TEAM_TOKENS[t] || []).some((ar) => arabic.includes(normArabic(ar))),
  );
  const hasScorer = scorerLatin || scorerArabic;
  const hasTeam = teamLatin || teamArabic;

  // Route 0 (@Futbol_Goals_Highlights structured caption): both teams in
  // the right orientation plus the exact new score. That combination is
  // unique to one goal, so it holds even when the scorer field carries a
  // team name (own goals) or a spelling Flashscore writes differently.
  const structured = parseGoalCaption(text);
  if (
    structured &&
    structured.homeScore === scoreSnapshot.home &&
    structured.awayScore === scoreSnapshot.away &&
    scoreSnapshot.home + scoreSnapshot.away >= 1 &&
    sideMatches(structured.home, [match.homeFull, match.home]) &&
    sideMatches(structured.away, [match.awayFull, match.away])
  ) return true;

  // Route 1: scorer named plus a team named.
  if (hasScorer && hasTeam) return true;

  // Route 2 (Arabic captions without a matchable scorer name): exact minute
  // plus exact new score plus a team. All three required.
  const gMin = goalMinuteNumber(goal);
  const minuteOk =
    gMin != null && captionMinutes(text).some((n) => Math.abs(n - gMin) <= 3);
  const scoreOk = captionScores(text).some(
    ([h, a]) => h === scoreSnapshot.home && a === scoreSnapshot.away,
  );
  if (minuteOk && scoreOk && hasTeam) return true;

  // Route 3 (2026-12-05): the channel's current caption format carries no
  // minute, just a goal word, the new score, the teams and the scorer
  // ("جووووووووووول 1-0 تشيلسي ضد ليفربول | كايسيدو"). Exact new score plus
  // a team plus a goal word inside the time window is strong evidence:
  // two different goals cannot produce the same new score. The snapshot
  // must be a post-goal score (total >= 1), never a stale 0-0.
  const hasGoalWord =
    /جو+ل/.test(arabic) || // جووول (stretched "goooal")
    arabic.includes(normArabic("هدف")) || // هدف = goal
    arabic.includes(normArabic("گۆڵ")) || // Kurdish گۆڵ, folded to كول
    latin.includes(" goal ");
  if (scoreOk && hasTeam && hasGoalWord && scoreSnapshot.home + scoreSnapshot.away >= 1) return true;

  return false;
};

// Loose match (2026-12-06, Alphabolt: "even if in heaven language it should
// know it's the video, pick it and send"): NRTGOAL captions often carry only
// a team and the word for goal in Kurdish, no score, minute or scorer
// (seen live 2026-12-06: post 7194 "گۆڵە نایابەکەی تۆتنهام لە ئارسناڵ" for
// Kudus 38' Tottenham 1-0 Arsenal, missed by every strict route). Team plus
// goal word inside the window is accepted ONLY when it is the single loose
// candidate across all channels, so two simultaneous goals can never cross.
const postMatchesGoalLoose = (post, match, goal, goalTimeMs, scoreSnapshot) => {
  if (!post?.videoUrl) return false;
  if (post.durationSec && post.durationSec > MAX_CLIP_SECONDS) return false;
  if (!post.timeMs || !goalTimeMs) return false;
  if (post.timeMs < goalTimeMs - WINDOW_BEFORE_MS) return false;
  if (post.timeMs > goalTimeMs + WINDOW_AFTER_MS) return false;
  if ((scoreSnapshot?.home || 0) + (scoreSnapshot?.away || 0) < 1) return false;

  const text = post.text || "";
  const latin = ` ${normLatin(text)} `;
  const arabic = normArabic(text);
  const teamToks = teamTokensOf(match);
  const hasTeam =
    teamToks.some((t) => latin.includes(t)) ||
    teamToks.some((t) => (AR_TEAM_TOKENS[t] || []).some((ar) => arabic.includes(normArabic(ar))));
  const hasGoalWord =
    /جو+ل/.test(arabic) ||
    arabic.includes(normArabic("هدف")) ||
    arabic.includes(normArabic("گۆڵ")) ||
    latin.includes(" goal ");
  return hasTeam && hasGoalWord;
};

// ---------- fetching ----------
const cache = new Map(); // channel -> { at, posts }

const fetchChannelPage = async (channel, beforeId = "") => {
  let lastErr = null;
  // 2026-12-11 reliability fix: was 2 Bun-fetch attempts only, no curl
  // fallback. Now 3 attempts (curl, Bun fetch, curl), 2s/5s apart:
  // curl through the egress proxy answers on hosts where Bun fetch
  // hangs, and vice versa. Single goal channel only, unchanged.
  const qs = beforeId ? `?before=${encodeURIComponent(beforeId)}` : "";
  const url = `https://t.me/s/${encodeURIComponent(channel)}${qs}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt !== 1) {
        const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "20", "-A", BROWSER_HEADERS["User-Agent"], url], { stdout: "pipe", stderr: "pipe" });
        const text = await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0 || !text) throw new Error(`Telegram preview ${channel} curl exit ${code}`);
        return parseChannelHtml(text, channel);
      }
      const res = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { ...BROWSER_HEADERS, Accept: "text/html,application/xhtml+xml" },
      });
      if (!res.ok) throw new Error(`Telegram preview ${channel} HTTP ${res.status}`);
      return parseChannelHtml(await res.text(), channel);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 2_000 : 5_000));
    }
  }
  throw lastErr;
};

const fetchChannelPosts = async (channel, { fresh = false, pages = 1 } = {}) => {
  const hit = cache.get(channel);
  if (!fresh && hit && hit.pages >= pages && Date.now() - hit.at < CACHE_TTL_MS) return hit.posts;
  const byKey = new Map();
  let beforeId = "";
  for (let page = 0; page < pages; page++) {
    const posts = await fetchChannelPage(channel, beforeId);
    if (!posts.length) break;
    for (const post of posts) byKey.set(post.key, post);
    const oldest = posts.reduce((a, b) => (Number(a.postId) < Number(b.postId) ? a : b));
    if (!oldest.postId || oldest.postId === beforeId) break;
    beforeId = oldest.postId;
  }
  const posts = [...byKey.values()].sort((a, b) => a.timeMs - b.timeMs);
  cache.set(channel, { at: Date.now(), posts, pages });
  return posts;
};

// ---------- dedupe persistence ----------
const seenMemory = new Set();

const isSeen = async (key) => {
  if (seenMemory.has(key)) return true;
  try {
    const doc = await postsCol().findOne({ _id: key }, { projection: { _id: 1 } });
    if (doc) seenMemory.add(key);
    return !!doc;
  } catch {
    return false;
  }
};

const markSeen = async (post, info = {}) => {
  seenMemory.add(post.key);
  try {
    await postsCol().updateOne(
      { _id: post.key },
      {
        $setOnInsert: {
          channel: post.channel,
          postId: post.postId,
          timeMs: post.timeMs,
          createdAt: new Date(),
        },
        $set: { ...info, updatedAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error("[telegramGoals] markSeen failed:", err.message);
  }
};

const captionKeyOf = (post) => normLatin(post?.text || "");
const hasUsedCaption = async (post) => {
  const key = captionKeyOf(post);
  if (!key) return false;
  try {
    const doc = await postsCol().findOne(
      { captionKey: key, usedFor: { $exists: true } },
      { projection: { _id: 1 } },
    );
    return !!doc;
  } catch { return false; }
};

// Record old posts so they can never be sent. Runs once at startup.
// Posts younger than the match window are left unmarked on purpose
// (2026-12-05): a restart mid-hunt used to baseline a fresh goal post as
// seen, making it permanently unmatchable for the hunt that was waiting
// on it. Fresh posts can only ever match a hunt whose goal is within the
// window anyway, so leaving them matchable cannot flood groups.
const BASELINE_AGE_MS = 120 * 60_000; // keep in step with the hunt window
const baselineTelegramGoals = async () => {
  if (!enabled()) return;
  for (const channel of channels()) {
    try {
      const posts = await fetchChannelPosts(channel, { fresh: true, pages: 3 });
      let marked = 0;
      for (const post of posts) {
        if (!post.timeMs || Date.now() - post.timeMs > BASELINE_AGE_MS) {
          await markSeen(post, { baseline: true });
          marked += 1;
        }
      }
      console.log(`[telegramGoals] baseline ${channel}: ${marked} old posts recorded, ${posts.length - marked} fresh left matchable`);
    } catch (err) {
      console.error(`[telegramGoals] baseline ${channel} failed:`, err.message);
    }
  }
};

// Find the best unseen Telegram post for a goal, or null.
const findTelegramGoalVideo = async (match, goal, goalTimeMs, scoreSnapshot) => {
  if (!enabled()) return null;
  const candidates = [];
  const looseCandidates = [];
  for (const channel of channels()) {
    let posts = [];
    try {
      posts = await fetchChannelPosts(channel, { pages: 3 });
    } catch (err) {
      console.error(`[telegramGoals] fetch ${channel} failed:`, err.message);
      continue;
    }
    for (const post of posts) {
      if (!post.videoUrl) continue;
      if (await isSeen(post.key)) continue;
      if (postMatchesGoal(post, match, goal, goalTimeMs, scoreSnapshot)) candidates.push(post);
      else if (postMatchesGoalLoose(post, match, goal, goalTimeMs, scoreSnapshot)) looseCandidates.push(post);
    }
  }
  if (candidates.length) {
    // Closest post after the goal wins.
    candidates.sort((a, b) => a.timeMs - b.timeMs);
    return candidates[0];
  }
  // Loose evidence (team + goal word only) is accepted only when exactly
  // one post in the window qualifies, so simultaneous goals never cross.
  if (looseCandidates.length === 1) {
    console.log(`[telegramGoals] loose match accepted: ${looseCandidates[0].key} for ${match.home} vs ${match.away}`);
    return looseCandidates[0];
  }
  if (looseCandidates.length > 1) {
    console.log(`[telegramGoals] loose match ambiguous (${looseCandidates.length} posts) for ${match.home} vs ${match.away}, skipping`);
  }
  return null;
};

// On-demand -highlights: goal videos for a fixture from the ONLY channel.
// Returns the most recent meeting's videos in goal order, duplicates
// removed (the channel sometimes posts the same goal twice), or [] when
// the channel has nothing for these teams. No other source is consulted.
const findChannelGoalVideos = async (home, away, { limit = 6, pages = 5 } = {}) => {
  if (!enabled()) return [];
  const posts = await fetchChannelPosts(ONLY_CHANNEL, { pages });
  const matched = posts.filter((post) => {
    if (!post.videoUrl) return false;
    const structured = parseGoalCaption(post.text);
    if (structured) {
      return (
        (sideMatches(structured.home, [home]) && sideMatches(structured.away, [away])) ||
        (sideMatches(structured.home, [away]) && sideMatches(structured.away, [home]))
      );
    }
    const latin = ` ${normLatin(post.text)} `;
    return (
      [...latinTokens(home)].some((t) => latin.includes(t)) &&
      [...latinTokens(away)].some((t) => latin.includes(t)) &&
      latin.includes(" goal ")
    );
  });
  if (!matched.length) return [];
  const latest = Math.max(...matched.map((p) => p.timeMs));
  const seenCaptions = new Set();
  return matched
    .filter((p) => latest - p.timeMs <= 3 * 60 * 60_000)
    .filter((p) => {
      const key = normLatin(p.text);
      if (seenCaptions.has(key)) return false;
      seenCaptions.add(key);
      return true;
    })
    .sort((a, b) => a.timeMs - b.timeMs)
    .slice(0, limit);
};

// ---------- download and size handling ----------
const workDir = () => {
  const dir = path.join(process.cwd(), "data", "telegram-goals");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const downloadVideo = async (post) => {
  // 2026-12-11 reliability fix: was a single Bun fetch with no retry,
  // so one failed download lost the goal video for that try. Now 3
  // attempts (Bun fetch, curl, Bun fetch), 2s/5s apart; curl writes
  // straight to the file so a large video never sits in memory twice.
  const safe = post.key.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dest = path.join(workDir(), `tg_${safe}.mp4`);
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt === 1) {
        const proc = Bun.spawn(["curl", "-s", "-L", "--max-time", "90", "-A", BROWSER_HEADERS["User-Agent"], "-o", dest, post.videoUrl], { stdout: "pipe", stderr: "pipe" });
        await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0) throw new Error(`Telegram video curl exit ${code}`);
      } else {
        const res = await fetch(post.videoUrl, {
          signal: AbortSignal.timeout(VIDEO_TIMEOUT_MS),
          headers: { ...BROWSER_HEADERS, Accept: "video/mp4,*/*" },
        });
        if (!res.ok) throw new Error(`Telegram video HTTP ${res.status}`);
        const len = parseInt(res.headers.get("content-length") || "0", 10);
        if (len > MAX_DOWNLOAD_BYTES) throw new Error(`Telegram video too large: ${len} bytes`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error(`Telegram video too large: ${buf.length} bytes`);
        fs.writeFileSync(dest, buf);
      }
      const size = fs.statSync(dest).size;
      if (size > MAX_DOWNLOAD_BYTES) throw new Error(`Telegram video too large: ${size} bytes`);
      if (size < 10_000) throw new Error(`Telegram video suspiciously small: ${size} bytes`);
      return dest;
    } catch (err) {
      lastErr = err;
      try { fs.unlinkSync(dest); } catch {}
      if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 2_000 : 5_000));
    }
  }
  throw lastErr;
};

const compressVideo = async (inputPath) => {
  const outPath = inputPath.replace(/\.mp4$/i, "_small.mp4");
  await execFileAsync(
    "ffmpeg",
    [
      "-y", "-i", inputPath,
      "-vf", "scale='min(854,iw)':-2",
      "-c:v", "libx264", "-crf", "28", "-preset", "veryfast",
      "-c:a", "aac", "-b:a", "96k",
      "-movflags", "+faststart",
      outPath,
    ],
    { timeout: 180_000 },
  );
  return outPath;
};

// Download a matched post and return a WhatsApp-ready file path (under the
// cap), or null when it cannot be made ready. Caller deletes the file.
const downloadAndPrepare = async (post) => {
  let filePath = await downloadVideo(post);
  let size = fs.statSync(filePath).size;
  if (size <= WHATSAPP_MAX_BYTES) return { filePath, size, compressed: false };
  const smallPath = await compressVideo(filePath);
  fs.unlinkSync(filePath);
  size = fs.statSync(smallPath).size;
  if (size > WHATSAPP_MAX_BYTES) {
    fs.unlinkSync(smallPath);
    throw new Error(`Telegram video still over cap after compression: ${size} bytes`);
  }
  return { filePath: smallPath, size, compressed: true };
};

// Caption for the WhatsApp video. No em dashes in user-visible text.
const goalCaption = (match, goal, post, scoreSnapshot) => {
  const who = goal.player ? `${goal.player}${goal.minute ? ` (${goal.minute})` : ""}` : "Goal";
  return `Goal video: ${who}\n${match.home} ${scoreSnapshot.home}-${scoreSnapshot.away} ${match.away}\nSource: Telegram @${post.channel}`;
};

export {
  parseChannelHtml,
  parseGoalCaption,
  findChannelGoalVideos,
  ONLY_CHANNEL,
  captionMinutes,
  captionScores,
  postMatchesGoal,
  postMatchesGoalLoose,
  scorerMatchesArabic,
  fetchChannelPosts,
  findTelegramGoalVideo,
  downloadAndPrepare,
  baselineTelegramGoals,
  markSeen,
  isSeen,
  captionKeyOf,
  hasUsedCaption,
  goalCaption,
  channels,
  dryRun,
  enabled,
  // exported for tests
  WINDOW_AFTER_MS,
  BASELINE_AGE_MS,
};
