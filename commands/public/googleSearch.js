import axios from "axios";
import { askHeavy } from "../../utils/chat.js";

const maxResults = 5; // Limiting to 5 results for better readability

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Web search via Bing HTML results. The Google Custom Search API route is
// dead for new engines: Google deprecated "search the entire web" for new
// Programmable Search Engines (Jan 2026), so a new cx can only search up to
// 50 named domains. A Google API key + engine were created 2026-12-03 and
// are stored in .env, but whole-web search runs on Bing. DuckDuckGo blocks
// this server's IP with an anomaly page.
const cleanText = (s) =>
  (s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();

// Bing wraps result links in bing.com/ck/a redirects; the real URL is the
// base64url-encoded "u" parameter (prefixed with "a1").
const decodeBingLink = (url) => {
  try {
    const u = new URL(url.replace(/&amp;/g, "&")).searchParams.get("u");
    if (u && u.startsWith("a1")) return Buffer.from(u.slice(2), "base64url").toString("utf8");
  } catch {}
  return url;
};

const fetchSearchResults = async (query) => {
  const { data } = await axios.get(
    `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=10`,
    { timeout: 15000, headers: { "User-Agent": UA } },
  );
  const results = [];
  for (const m of String(data).matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)) {
    const block = m[0];
    const a = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    results.push({
      title: cleanText(a[2]),
      link: decodeBingLink(a[1]),
      snippet: cleanText(p?.[1] || ""),
    });
    if (results.length >= maxResults) break;
  }
  return results;
};

const ANSWER_SYSTEM = `Answer the user's query in 1-3 short sentences using ONLY the search results given. If they don't contain the answer, reply exactly: NO_ANSWER. Plain text, no markdown.`;

// Short answer grounded in the snippets; null when the model can't answer or is unavailable.
const answerFromResults = async (query, results) => {
  try {
    const context = results.map((r, i) => `[${i + 1}] ${r.title}: ${r.snippet}`).join("\n");
    const answer = await askHeavy(
      [
        { role: "system", content: ANSWER_SYSTEM },
        { role: "user", content: `Query: ${query}\n\nResults:\n${context}` },
      ],
      { maxTokens: 200 },
    );
    return answer.includes("NO_ANSWER") ? null : answer;
  } catch (err) {
    console.error("search answer failed:", err.message);
    return null;
  }
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, extendedMessageOriginal } = msgInfoObj;

  // Check if there's no query provided
  if (!args[0] && !extendedMessageOriginal) {
    return sendMessageWTyping(from, { text: "```Enter Word to Search```" }, { quoted: msg });
  }

  // Extract search query from quoted message or direct input
  let searchQuery = evv || extendedMessageOriginal?.quotedMessage?.conversation;

  if (!searchQuery)
    return sendMessageWTyping(from, { text: "```Enter Word to Search```" }, { quoted: msg });

  try {
    const searchResults = await fetchSearchResults(searchQuery);

    if (searchResults && searchResults.length > 0) {
      // Format and prepare message to send
      const answer = await answerFromResults(searchQuery, searchResults);
      let message = answer ? `*Answer*: ${answer}\n\n` : "";
      searchResults.forEach((result) => {
        message += `*Title*: ${result.title}\n*Snippet*: ${result.snippet}\n*Link*: ${result.link}\n\n`;
      });

      sendMessageWTyping(from, { text: message }, { quoted: msg });
    } else {
      sendMessageWTyping(from, { text: "```No Results Found```" }, { quoted: msg });
    }
  } catch (error) {
    console.error("Error during web search:", error.message);
    sendMessageWTyping(from, { text: "```Error occurred while searching```" }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["search", "gs"],
  desc: "Search the web and show the top results.",
  usage: "search | gs <query>",
  handler,
});
