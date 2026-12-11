// -un: list free Udemy courses (100% off coupons).
// Source: real.discount homepage (free, no key), scraped for its offer
// list. The old real.discount API this command used is dead (404), but
// the site itself is live and lists real free courses with titles and
// offer pages (verified 2026-12-11). Each entry links to its offer page,
// where the coupon lives — no coupon codes are invented here.
// Usage: -un | -un <page number>, 5 courses per page.
import { fetchText } from "../../../utils/curlFetch.js";

const BASE_URL = "https://www.real.discount";
const PER_PAGE = 5;

// Parse homepage HTML into [{ title, url }] from /offer/ links.
export const parseOffers = (html) => {
  const seen = new Set();
  const offers = [];
  const re = /<a[^>]*href="(\/offer\/[^"]+)"[^>]*>([^<]+)<\/a>/gi;
  let m;
  while ((m = re.exec(html || "")) !== null) {
    const title = m[2].replace(/&amp;/g, "&").trim();
    const url = BASE_URL + m[1];
    if (!title || seen.has(url)) continue;
    seen.add(url);
    offers.push({ title, url });
  }
  return offers;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const page = Math.max(1, parseInt(args[0], 10) || 1);
  try {
    const html = await fetchText(BASE_URL + "/");
    const offers = parseOffers(html);
    if (!offers.length) throw new Error("no offers parsed");
    const pages = Math.ceil(offers.length / PER_PAGE);
    const slice = offers.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    if (!slice.length) {
      return sendMessageWTyping(
        from,
        { text: `No more free courses. There are ${pages} page(s). Try \`${prefix}un 1\`.` },
        { quoted: msg },
      );
    }
    const lines = slice.map((o, i) => `${(page - 1) * PER_PAGE + i + 1}. ${o.title}\n   ${o.url}`);
    return sendMessageWTyping(
      from,
      {
        text: `🎓 *Free Udemy Courses (100% off)* — page ${page}/${pages}\n\n${lines.join("\n\n")}\n\n_Next page: ${prefix}un ${page + 1}_`,
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[courseAPI] real.discount fetch failed:", err?.message || err);
    return sendMessageWTyping(
      from,
      { text: "Free course listings are unavailable right now. Please try again later." },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["un"],
  desc: "Get free Udemy courses. Add a page number for more.",
  usage: "un | <page number>",
  handler,
});
