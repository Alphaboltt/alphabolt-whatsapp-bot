// -proquote: get a random programming quote.
// Source: the programming-quotes-api quote list on GitHub (raw file,
// free, no key), cached in memory. The old programming-quotesapi.vercel.app
// upstream is dead: it now returns a Vercel security checkpoint from this
// VM (tested 2026-12-11), while the same quote list loads fine from the
// raw GitHub file.
import { fetchText } from "../../../utils/curlFetch.js";

const QUOTES_URL =
  "https://raw.githubusercontent.com/skolakoda/programming-quotes-api/master/data/quotes.json";

let cachedQuotes = null;

// Parse the quote list JSON into [{ text, author }], skipping bad rows.
export const parseQuotes = (text) => {
  try {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) return [];
    return data
      .filter((q) => typeof q?.text === "string" && q.text.trim())
      .map((q) => ({ text: q.text.trim(), author: (q.author || "Unknown").trim() || "Unknown" }));
  } catch {
    return [];
  }
};

export const pickQuote = (quotes) => {
  if (!quotes?.length) return null;
  return quotes[Math.floor(Math.random() * quotes.length)];
};

const loadQuotes = async () => {
  if (cachedQuotes) return cachedQuotes;
  const text = await fetchText(QUOTES_URL);
  cachedQuotes = parseQuotes(text);
  return cachedQuotes;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  try {
    const quotes = await loadQuotes();
    const quote = pickQuote(quotes);
    if (!quote) throw new Error("empty quote list");
    return sendMessageWTyping(
      from,
      { text: `_"${quote.text}"_\n\n— *${quote.author}*` },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[proquote] quote fetch failed:", err?.message || err);
    return sendMessageWTyping(
      from,
      { text: "Programming quotes are unavailable right now. Please try again later." },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["proquote", "pqoute"],
  desc: "Get a random programming quote.",
  usage: "proquote",
  handler,
});
