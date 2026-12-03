import axios from "axios";
import { getGroupData } from "../../../db/groupData.js";
import { fetchImageBuffer } from "../../../utils/safeFetch.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Image search via Bing Images. The Google Custom Search route is dead for
// new engines (Google deprecated whole-web search for new Programmable
// Search Engines, Jan 2026); DuckDuckGo blocks this server's IP. Bing image
// results carry the direct image URL in each result's murl field.
const fetchImageLinks = async (query) => {
  const { data } = await axios.get(
    `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&first=1`,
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
  const { sendMessageWTyping, evv, extendedMessageOriginal } = msgInfoObj;

  const data = await getGroupData(from);

  if (!data?.isImgOn) {
    return sendMessageWTyping(
      from,
      { text: "```By Default Search Image is Disable in this group.```" },
      { quoted: msg },
    );
  }

  if (args[0]?.startsWith("@") && extendedMessageOriginal) {
    return sendMessageWTyping(from, { text: "```Enter Word to Search```" }, { quoted: msg });
  }

  try {
    const links = await fetchImageLinks(evv);
    sendImage(links, from, msg, { args, sendMessageWTyping });
  } catch (err) {
    console.error("image search error:", err.message);
    sendMessageWTyping(from, { text: "Error while fetching data" }, { quoted: msg });
  }
};

const MAX_TRIES = 3;

const sendImage = async (links, from, msg, { args, sendMessageWTyping }) => {
  if (!links?.length) {
    return sendMessageWTyping(from, { text: "No image found" }, { quoted: msg });
  }
  let random = 0;
  if (args[0] == "1") {
    random = 0;
  } else if (links.length > 5) {
    random = Math.floor(Math.random() * 5);
  }
  // The chosen result first, then the next ones: result links are arbitrary hosts, so some are dead, too big
  // or refused by the safe fetcher (private addresses, non-images). Skip those instead of failing the command.
  const candidates = [links[random], ...links.filter((_, i) => i !== random)]
    .filter(Boolean)
    .slice(0, MAX_TRIES);
  let image;
  for (const url of candidates) {
    try {
      image = await fetchImageBuffer(url);
      break;
    } catch (err) {
      console.log("[img] skipped a result:", err.message);
    }
  }
  if (!image) {
    return sendMessageWTyping(
      from,
      { text: "❌ Couldn't download an image for that search. Try another word." },
      { quoted: msg },
    );
  }
  await sendMessageWTyping(from, { image }, { quoted: msg });
};

export default () => ({
  cmd: ["img"],
  desc: "Search Google Images. Add a number to get that many results.",
  usage: "img <search word> | <number> (optional) <search word>",
  handler,
});
