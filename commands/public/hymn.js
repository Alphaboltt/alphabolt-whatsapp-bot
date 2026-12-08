// -hymn <title or number>: reply with hymn lyrics from the Open Hymnal
// Project (openhymnal.org/alllyrics.html, freely distributable public
// domain hymns, 367 hymns with full lyrics; verified live 2026-12-08).
// The index page is cached in memory for 24h. A number picks the hymn
// by its position in the Open Hymnal alphabetical list (1-367).
import { fetchText } from "../../utils/curlFetch.js";

const SOURCE_URL = "https://openhymnal.org/alllyrics.html";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
let cache = { at: 0, hymns: null };

// Parse alllyrics.html: each hymn is <h3>Title</h3> followed by verse
// paragraphs and a Words/Music credit line.
export const parseHymns = (html) => {
  const hymns = [];
  const parts = String(html).split(/<h3>/i).slice(1);
  for (const part of parts) {
    const titleMatch = part.match(/^([^<]+)<\/h3>/i);
    if (!titleMatch) continue;
    const title = titleMatch[1].replace(/\s+/g, " ").trim();
    const body = part
      .slice(titleMatch[0].length)
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (title && body) hymns.push({ title, body });
  }
  return hymns;
};

const normalize = (s) =>
  String(s)
    .toLowerCase()
    .replace(/\(also known as[^)]*\)/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const findHymn = (hymns, query) => {
  const q = String(query).trim();
  if (/^\d+$/.test(q)) {
    const n = Number(q);
    return n >= 1 && n <= hymns.length ? { ...hymns[n - 1], number: n } : null;
  }
  const nq = normalize(q);
  let idx = hymns.findIndex((h) => normalize(h.title) === nq);
  if (idx === -1) idx = hymns.findIndex((h) => normalize(h.title).startsWith(nq));
  if (idx === -1) idx = hymns.findIndex((h) => normalize(h.title).includes(nq));
  if (idx === -1) {
    const words = nq.split(" ").filter(Boolean);
    idx = hymns.findIndex((h) =>
      words.every((w) => normalize(h.title).includes(w)),
    );
  }
  return idx === -1 ? null : { ...hymns[idx], number: idx + 1 };
};

export const loadHymns = async (fetchPage = fetchText) => {
  if (cache.hymns && Date.now() - cache.at < CACHE_TTL_MS) return cache.hymns;
  const html = await fetchPage(SOURCE_URL, { timeoutSec: 30 });
  const hymns = parseHymns(html);
  if (!hymns.length) throw new Error("no hymns parsed");
  cache = { at: Date.now(), hymns };
  return hymns;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  if (!args[0]) {
    return reply(
      `❌ Provide a hymn title or number.\n_Usage: ${prefix}hymn <title or number>_\nExample: ${prefix}hymn amazing grace`,
    );
  }
  const query = args.join(" ");
  try {
    const hymns = await loadHymns();
    const hymn = findHymn(hymns, query);
    if (!hymn) {
      return reply(
        `❌ No hymn found for *${query}*. Try the first line, e.g. ${prefix}hymn abide with me`,
      );
    }
    let text = `🎵 *${hymn.title}* (No. ${hymn.number})\n\n${hymn.body}`;
    if (text.length > 3500) text = `${text.slice(0, 3500).trim()}...`;
    return reply(text);
  } catch (err) {
    console.error("[hymn] failed:", err.message);
    return reply("❌ Hymn lookup failed. Try again in a bit.");
  }
};

export default () => ({
  cmd: ["hymn"],
  desc: "Get hymn lyrics by title or Open Hymnal number.",
  usage: "hymn <title or number>",
  section: "tools",
  handler,
});
