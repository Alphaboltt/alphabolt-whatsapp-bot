// -porn [search terms]: owner-only real adult videos from Xnxx.
// Owner is an adult; strict-owner only (MY_NUMBER numbers, no sudo,
// no moderators) on top of the dispatcher's owner-folder gate.
// Source verified live 2026-12-11 from this VM (egress proxy, curl):
//   Xnxx search pages return 200 with video links + titles, video
//   pages expose direct signed mp4 URLs (setVideoUrlHigh/Low), and a
//   360p mp4 downloads as a valid 21MB MP4.
// Tested and rejected the same day:
//   Eporner API search works (clean JSON) but its gvideo mp4s are 403
//   from this VM, so it cannot supply a sendable file.
//   Pornhub search page returns 200 but its mp4s are behind JS/player
//   tokens that do not resolve to a direct downloadable file here.
// Videos over 50MB are skipped (next result is tried instead); the
// file is downloaded to /tmp, sent as a WhatsApp video, then deleted.
// Never invents a URL: every video comes from a live Xnxx search.
import { fetchText } from "../../utils/curlFetch.js";
import fs from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";

export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";

const decodeEntities = (s) =>
  s
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

// Parse an Xnxx search/best page: [{ url, title, durationSec }],
// deduped, in page order. Video links carry a title attribute;
// THUMBNUM slugs are thumb placeholders, not videos, and are skipped.
// Duration comes from the result's metadata line ("11min",
// "1h 5min", "45sec") — full-length videos are 50–150MB at 360p and
// cannot be sent, so short videos are what make a result sendable.
export const parseDuration = (text) => {
  if (!text) return null;
  const h = text.match(/(\d+)\s*h\s*(\d+)\s*min/);
  if (h) return parseInt(h[1], 10) * 3600 + parseInt(h[2], 10) * 60;
  const m = text.match(/(\d+)\s*min/);
  if (m) return parseInt(m[1], 10) * 60;
  const s = text.match(/(\d+)\s*sec/);
  if (s) return parseInt(s[1], 10);
  return null;
};

export const parseXnxxSearch = (html) => {
  const out = [];
  const seen = new Set();
  const blocks = (html || "").split(/class="thumb-block/);
  for (const block of blocks.slice(1)) {
    const m = block.match(/href="(\/video-[a-z0-9]+\/[^"]+)" title="([^"]+)"/i);
    if (!m) continue;
    if (/THUMBNUM/i.test(m[1])) continue;
    const url = `https://www.xnxx.com${m[1]}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const title = decodeEntities(m[2]).trim();
    if (!title) continue;
    const plain = block.replace(/<[^>]+>/g, " ");
    out.push({ url, title, durationSec: parseDuration(plain) });
  }
  return out;
};

// Shortest first: a ~10min 360p video is ~25MB (sendable), a 30min
// one is 70MB+ (not). Unknown durations go last.
export const sortByDuration = (results) =>
  [...results].sort(
    (a, b) =>
      (a.durationSec ?? Number.MAX_SAFE_INTEGER) -
      (b.durationSec ?? Number.MAX_SAFE_INTEGER),
  );

// Parse an Xnxx video page for its direct mp4 URL: High first, then
// Low, then any mp4 CDN URL in the page.
export const parseXnxxVideoPage = (html) => {
  const src = html || "";
  const high = src.match(/setVideoUrlHigh\('([^']+\.mp4[^']*)'\)/);
  if (high) return high[1];
  const low = src.match(/setVideoUrlLow\('([^']+\.mp4[^']*)'\)/);
  if (low) return low[1];
  const any = src.match(/https:\/\/[a-z0-9.-]*mp4-cdn[^"' )]*\.mp4[^"' )]*/i);
  return any ? any[0] : null;
};

export const isUnderSizeLimit = (bytes) =>
  Number.isFinite(bytes) && bytes > 0 && bytes <= MAX_VIDEO_BYTES;

// HEAD a URL (curl) and return its Content-Length in bytes, or null.
const headContentLength = async (url) => {
  try {
    const proc = Bun.spawn(
      ["curl", "-s", "-I", "-L", "--max-time", "20", "-A", UA, url],
      { stdout: "pipe", stderr: "pipe" },
    );
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    const m = text.match(/content-length:\s*(\d+)/i);
    return m ? parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
};

// Download a URL to a temp file, return the path. Throws on failure.
const downloadVideo = async (url) => {
  const dest = path.join(os.tmpdir(), `porn-${randomUUID()}.mp4`);
  const proc = Bun.spawn(
    ["curl", "-s", "-L", "--max-time", "300", "-A", UA, "-o", dest, url],
    { stdout: "pipe", stderr: "pipe" },
  );
  const code = await proc.exited;
  if (code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size === 0) {
    try {
      fs.unlinkSync(dest);
    } catch {}
    throw new Error(`download failed (curl exit ${code})`);
  }
  return dest;
};

const realDeps = { fetchText, headContentLength, downloadVideo };

export const createPornHandler = (deps = realDeps) => async (
  sock,
  msg,
  from,
  args,
  msgInfoObj,
) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  // Strict owner only: the dispatcher's owner gate also lets sudo and
  // moderators through, but adult videos are for Alphabolt alone.
  // (isStrictOwner may be undefined on old call paths; then isOwner
  // is the fallback, matching the dispatcher's owner numbers.)
  const allowed =
    msgInfoObj?.isStrictOwner === true ||
    (msgInfoObj?.isStrictOwner === undefined && msgInfoObj?.isOwner === true);
  if (!allowed) {
    return reply("🚫 Only Alphabolt can use this command.");
  }
  const query = (args || []).join(" ").trim();
  if (/^(list|help)$/i.test(query)) {
    return reply(
      `🔞 Adult videos (owner only)\n` +
        `Usage: ${prefix}porn [search terms]\n` +
        `No search terms = a random trending video.\n` +
        `Example: ${prefix}porn milf\n` +
        `Videos come from Xnxx and are sent as real video files (max 50MB).`,
    );
  }
  const searchUrl = query
    ? `https://www.xnxx.com/search/${encodeURIComponent(query).replace(/%20/g, "+")}`
    : "https://www.xnxx.com/best/";
  await reply(`🔞 ${query ? `Searching Xnxx for "${query}"` : "Picking a trending video"}…`);
  let results;
  try {
    const html = await deps.fetchText(searchUrl);
    results = parseXnxxSearch(html);
  } catch (err) {
    console.error("[porn] search failed:", err.message);
    return reply("❌ Adult source unreachable right now. Try again in a bit.");
  }
  if (!results.length) {
    return reply(
      query
        ? `❌ Nothing found on Xnxx for "${query}". Try different words.`
        : "❌ No videos found right now. Try again in a bit.",
    );
  }
  // Try candidates shortest-first (up to 8): short videos fit the
  // 50MB cap, long ones do not. Shuffle just the 3 shortest so
  // repeats of the same search still vary.
  const pool = sortByDuration(results).slice(0, 8);
  for (let i = Math.min(2, pool.length - 1); i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (const candidate of pool) {
    try {
      const pageHtml = await deps.fetchText(candidate.url);
      const mp4 = parseXnxxVideoPage(pageHtml);
      if (!mp4) continue;
      const size = await deps.headContentLength(mp4);
      if (size !== null && !isUnderSizeLimit(size)) continue;
      const file = await deps.downloadVideo(mp4);
      try {
        const bytes = fs.statSync(file).size;
        if (!isUnderSizeLimit(bytes)) continue;
        const buffer = fs.readFileSync(file);
        return sendMessageWTyping(
          from,
          {
            video: buffer,
            caption: `🔞 ${candidate.title}\n${candidate.url}`,
            mimetype: "video/mp4",
          },
          { quoted: msg },
        );
      } finally {
        try {
          fs.unlinkSync(file);
        } catch {}
      }
    } catch (err) {
      console.error("[porn] candidate failed:", candidate.url, err.message);
    }
  }
  return reply(
    "❌ Could not fetch a sendable video for that search (all results too big or unavailable). Try different words.",
  );
};

export default () => ({
  cmd: ["porn", "pornvid"],
  desc: "Owner only: real adult video from Xnxx, optional search (porn list).",
  usage: "porn [search terms]",
  section: "owner",
  handler: createPornHandler(),
});
