import axios from "axios";
const readMore = String.fromCharCode(8206).repeat(4000);

// News via Google News RSS. The inshorts-api source returned zero items
// (dead upstream). Fixed 2026-12-03. GNews titles end with " - Source";
// split that off for the author line. gl=US params are required (gl=NG
// returns a consent page with no items).
const decodeEntities = (s) =>
  (s || "")
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

const fetchNews = async (category) => {
  const url = category
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(category)}&hl=en-US&gl=US&ceid=US:en`
    : "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en";
  const { data } = await axios.get(url, {
    timeout: 15000,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
  });
  const items = [];
  for (const m of String(data).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const rawTitle = decodeEntities(m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
    if (!rawTitle) continue;
    const splitAt = rawTitle.lastIndexOf(" - ");
    const title = splitAt > 0 ? rawTitle.slice(0, splitAt) : rawTitle;
    const author = splitAt > 0 ? rawTitle.slice(splitAt + 3) : "Google News";
    items.push({ title, author });
    if (items.length >= 10) break;
  }
  return items;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { prefix, command, sendMessageWTyping } = msgInfoObj;

  let arr = [
    "national",
    "business",
    "sports",
    "world",
    "politics",
    "technology",
    "startup",
    "entertainment",
    "miscellaneous",
    "hatke",
    "science",
    "automobile",
  ];

  if (command == "categories") {
    return sendMessageWTyping(
      from,
      {
        text: `📋 *News Categories*\n\n${arr.map((e, i) => `${i + 1}. ${e.charAt(0).toUpperCase() + e.slice(1)}`).join("\n")}\n\n_Usage: news <category>_`,
      },
      { quoted: msg },
    );
  }

  let newsType = (args[0] || "").toLowerCase();

  if (!arr.includes(newsType) && newsType != "") {
    return sendMessageWTyping(
      from,
      {
        text: `❌ *Invalid category:* _${newsType}_\n\nUse *${prefix}categories* to see all available categories.`,
      },
      { quoted: msg },
    );
  }

  try {
    const result = await fetchNews(newsType);
    if (result.length === 0) {
      return sendMessageWTyping(
        from,
        { text: `❌ Failed to fetch news. Try again.` },
        { quoted: msg },
      );
    }
    const category =
      newsType === "" ? "Top Stories" : newsType.charAt(0).toUpperCase() + newsType.slice(1);
    let message = `📰 *${category} News*\n${readMore}`;
    result.forEach((news, i) => {
      message += `${i + 1}. *${news.title}*\n   _— ${news.author}_\n\n`;
    });
    sendMessageWTyping(from, { text: message }, { quoted: msg });
  } catch (err) {
    console.error("news error:", err.message);
    sendMessageWTyping(from, { text: `❌ Failed to fetch news. Try again.` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["news", "categories", "cate"],
  desc: "Get the latest news, optionally by category.",
  usage: "news | news <category> | categories",
  handler,
});
