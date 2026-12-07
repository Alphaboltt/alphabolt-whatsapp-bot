// Movie info (Stage 5). Public IMDb suggestion endpoint, no key.
//   -imdb <title>
// Returns the first match: title, year, starring, plot. Honest failure
// message when nothing is found.
import axios from "axios";
import { t } from "../../../utils/i18n.js";

export const buildImdbSuggestUrl = (title) => {
  const first = title.trim().charAt(0).toLowerCase();
  return `https://v2.sg.media-imdb.com/suggestion/titles/${first}/${encodeURIComponent(title.trim())}.json`;
};

export const parseImdbSuggest = (data) => {
  const d = data?.d;
  if (!Array.isArray(d) || !d.length) return null;
  const first = d.find((item) => item && item.l) || d[0];
  if (!first?.l) return null;
  return {
    title: first.l,
    year: first.y ? String(first.y) : "Unknown",
    stars: first.s || "Unknown",
    plot: first.q || "",
  };
};

export const searchMovie = async (title, httpGet = axios.get) => {
  const res = await httpGet(buildImdbSuggestUrl(title), {
    timeout: 15000,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    validateStatus: () => true,
  });
  if (res.status !== 200) throw new Error(`IMDb suggest HTTP ${res.status}`);
  return parseImdbSuggest(res.data);
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const title = String(evv || args.join(" ") || "").trim();
  if (!title) {
    return reply(
      t("stage5.features.imdbUsage", lang, {}, "Give me a movie name. Example: -imdb Inception"),
    );
  }

  try {
    const movie = await searchMovie(title);
    if (!movie) {
      return reply(
        t(
          "stage5.features.imdbNotFound",
          lang,
          { title },
          `Could not find a movie called "${title}".`,
        ),
      );
    }
    return reply(
      t(
        "stage5.features.imdbCard",
        lang,
        { title: movie.title, year: movie.year, stars: movie.stars, plot: movie.plot },
        `${movie.title} (${movie.year})\nStarring: ${movie.stars}${movie.plot ? `\n${movie.plot}` : ""}`,
      ),
    );
  } catch (err) {
    console.error("[imdb] failed:", err.message);
    return reply(
      t("stage5.features.imdbFailed", lang, {}, "Movie search did not answer. Try again in a bit."),
    );
  }
};

export default () => ({
  cmd: ["imdb"],
  desc: "Look up a movie: title, year and starring.",
  usage: "imdb <movie name>",
  section: "tools",
  handler,
});
