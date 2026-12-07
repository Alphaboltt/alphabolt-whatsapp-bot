// Wallpaper search (Stage 5). Reuses the Bing image scrape path from
// commands/group/members/googleImgSearch.js (Bing is the working image
// source after Google whole-web search and DuckDuckGo both died), with
// "wallpaper" added to the query. Returns one image, trying up to 3
// results because result links are arbitrary hosts and some are dead or
// refused by the safe fetcher.
import axios from "axios";
import { t } from "../../../utils/i18n.js";
import { fetchImageBuffer } from "../../../utils/safeFetch.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_TRIES = 3;

export const buildWallpaperQuery = (query) => `${query.trim()} wallpaper`;

export const fetchWallpaperLinks = async (query, httpGet = axios.get) => {
  const { data } = await httpGet(
    `https://www.bing.com/images/search?q=${encodeURIComponent(buildWallpaperQuery(query))}&first=1`,
    { timeout: 15000, headers: { "User-Agent": UA } },
  );
  const links = [];
  for (const m of String(data).matchAll(/murl&quot;:&quot;(.*?)&quot;/g)) {
    links.push(m[1].replace(/&amp;/g, "&"));
    if (links.length >= 10) break;
  }
  return links;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const query = String(evv || args.join(" ") || "").trim();
  if (!query) {
    return reply(
      t(
        "stage5.features.wallpaperUsage",
        lang,
        {},
        "Give me a word to search. Example: -wallpaper mountains",
      ),
    );
  }

  try {
    const links = await fetchWallpaperLinks(query);
    if (!links.length) {
      return reply(
        t(
          "stage5.features.wallpaperNotFound",
          lang,
          { query },
          `No wallpaper found for "${query}".`,
        ),
      );
    }
    // Result links are arbitrary hosts, so some are dead, too big or
    // refused by the safe fetcher. Skip those instead of failing.
    let image = null;
    for (const url of links.slice(0, MAX_TRIES)) {
      try {
        image = await fetchImageBuffer(url);
        break;
      } catch (err) {
        console.log("[wallpaper] skipped a result:", err.message);
      }
    }
    if (!image) {
      return reply(
        t(
          "stage5.features.wallpaperNotFound",
          lang,
          { query },
          `No wallpaper found for "${query}".`,
        ),
      );
    }
    return sendMessageWTyping(from, { image, caption: query }, { quoted: msg });
  } catch (err) {
    console.error("[wallpaper] failed:", err.message);
    return reply(
      t(
        "stage5.features.wallpaperFailed",
        lang,
        {},
        "Wallpaper search did not answer. Try again in a bit.",
      ),
    );
  }
};

export default () => ({
  cmd: ["wallpaper"],
  desc: "Search for a wallpaper image.",
  usage: "wallpaper <query>",
  section: "media",
  handler,
});
