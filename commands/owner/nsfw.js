// -nsfw [category]: owner-only adult image. Source: nekobot.xyz image
// API (verified live 2026-12-08; waifu.pics/waifu.im unreachable from
// this VM, nekos.life mostly 500s). Owner-only via folder placement
// plus the dispatcher's owner gate, so only Alphabolt can trigger it.
import { fetchText } from "../../utils/curlFetch.js";

export const NSFW_CATEGORIES = [
  "hentai",
  "boobs",
  "ass",
  "pussy",
  "thigh",
  "paizuri",
  "anal",
  "hanal",
  "tentacle",
];

export const parseNekobot = (text) => {
  try {
    const data = JSON.parse(text);
    if (data?.success && typeof data.message === "string" && data.message.startsWith("http")) {
      return data.message;
    }
  } catch {}
  return null;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  const wanted = (args[0] || "").toLowerCase();
  if (wanted === "list" || wanted === "help") {
    return reply(
      `🔞 Categories: ${NSFW_CATEGORIES.join(", ")}\n_Usage: ${prefix}nsfw [category]_`,
    );
  }
  const category = NSFW_CATEGORIES.includes(wanted)
    ? wanted
    : NSFW_CATEGORIES[Math.floor(Math.random() * NSFW_CATEGORIES.length)];
  try {
    const text = await fetchText(
      `https://nekobot.xyz/api/image?type=${encodeURIComponent(category)}`,
    );
    const url = parseNekobot(text);
    if (!url) return reply("❌ Source returned nothing. Try again.");
    const isGif = url.toLowerCase().endsWith(".gif");
    return sendMessageWTyping(
      from,
      isGif
        ? { video: { url }, gifPlayback: true, caption: `🔞 ${category}` }
        : { image: { url }, caption: `🔞 ${category}` },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[nsfw] failed:", err.message);
    return reply("❌ Adult source unreachable right now. Try again in a bit.");
  }
};

export default () => ({
  cmd: ["nsfw"],
  desc: "Owner only: adult image, optional category (nsfw list).",
  usage: "nsfw [category]",
  section: "owner",
  handler,
});
