// -apk <app name>: find an Android app on APKCombo and reply with its
// name, version, size and download/info links. Free source, no key.
// (APKPure and APKMirror were unreachable from this VM when tested
// 2026-12-08; APKCombo search + app pages returned 200.)
import * as cheerio from "cheerio";
import { fetchText } from "../../utils/curlFetch.js";

// Parse APKCombo search HTML into app results: { name, url, info }.
// Only real app links (/<slug>/<package>/) with visible text are kept,
// duplicates and nav/category links are dropped.
export const parseApkSearch = (html) => {
  const $ = cheerio.load(html);
  const seen = new Set();
  const results = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    const match = href.match(
      /^https:\/\/apkcombo\.com\/([a-z0-9][a-z0-9-]*)\/([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\/$/,
    );
    if (!match) return;
    const url = href;
    if (seen.has(url)) return;
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (!text || text === "Details") return;
    seen.add(url);
    results.push({ name: text, url, pkg: match[2] });
  });
  return results;
};

// Version + size live in the app page's JSON-LD (softwareVersion /
// fileSize), with a plain-text fallback.
export const parseApkAppPage = (html) => {
  const version =
    html.match(/"softwareVersion"\s*:\s*"([^"]+)"/)?.[1] ||
    html.match(/"Version"\s*:\s*"([^"]+)"/)?.[1] ||
    html.match(/\bversion\s+([0-9][0-9A-Za-z.\-]*)/i)?.[1] ||
    null;
  const size =
    html.match(/"fileSize"\s*:\s*"([^"]+)"/)?.[1] ||
    html.match(/(\d+(?:\.\d+)?\s*(?:MB|GB|KB))\b/)?.[1] ||
    null;
  return { version, size };
};

export const searchApk = async (query, fetchPage = fetchText) => {
  const searchHtml = await fetchPage(
    `https://apkcombo.com/search/${encodeURIComponent(query)}`,
  );
  const results = parseApkSearch(searchHtml);
  if (!results.length) return null;
  // Best match: first result whose name starts with the query, else first.
  const q = query.toLowerCase();
  const best =
    results.find((r) => r.name.toLowerCase().startsWith(q)) || results[0];
  let version = null;
  let size = null;
  try {
    const pageHtml = await fetchPage(best.url);
    ({ version, size } = parseApkAppPage(pageHtml));
  } catch {
    // Search result alone is still useful without version/size.
  }
  return { ...best, version, size, others: results.slice(0, 4) };
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  if (!args[0]) {
    return reply(`❌ Provide an app name.\n_Usage: ${prefix}apk <app name>_`);
  }
  const query = args.join(" ");
  try {
    const app = await searchApk(query);
    if (!app) return reply(`❌ No Android app found for *${query}*.`);
    const lines = [
      `📱 *${app.name}*`,
      app.version ? `Version: ${app.version}` : null,
      app.size ? `Size: ${app.size}` : null,
      `Package: ${app.pkg}`,
      ``,
      `⬇️ Download: ${app.url}download/apk`,
      `ℹ️ Info: ${app.url}`,
    ].filter((l) => l !== null);
    return reply(lines.join("\n"));
  } catch (err) {
    console.error("[apk] failed:", err.message);
    return reply("❌ APK search failed. Try again in a bit.");
  }
};

export default () => ({
  cmd: ["apk"],
  desc: "Search for an Android app and get its version, size and download link.",
  usage: "apk <app name>",
  section: "tools",
  handler,
});
