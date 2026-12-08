// -emojimix <emoji1> <emoji2>: combine two emojis with Google Emoji
// Kitchen and send the result as an image. Mixes live on gstatic under
// a release-date folder; a pair exists under exactly one date and one
// order, so both orders are tried across the known dates until one
// returns 200. Verified live 2026-12-08 (😀+😍 under 20201001).
import axios from "axios";

// Emoji Kitchen release dates (folder names on gstatic).
export const KITCHEN_DATES = [
  "20201001",
  "20210218",
  "20210521",
  "20210831",
  "20211115",
  "20220110",
  "20220406",
  "20220506",
  "20220815",
  "20221101",
  "20230126",
  "20230418",
  "20230803",
  "20231030",
  "20231113",
  "20240101",
  "20240201",
  "20240301",
  "20240501",
  "20240701",
  "20241001",
  "20250101",
];

// First emoji in a string -> "u1f600" style codepoint slug. Variation
// selectors and ZWJ sequences are reduced to the base codepoint, which
// is how Emoji Kitchen names its files.
export const emojiSlug = (str) => {
  for (const ch of String(str || "")) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x2000) return `u${cp.toString(16)}`;
  }
  return null;
};

export const kitchenUrls = (slugA, slugB) => {
  const urls = [];
  for (const date of KITCHEN_DATES) {
    urls.push(
      `https://www.gstatic.com/android/keyboard/emojikitchen/${date}/${slugA}/${slugA}_${slugB}.png`,
    );
    if (slugA !== slugB) {
      urls.push(
        `https://www.gstatic.com/android/keyboard/emojikitchen/${date}/${slugB}/${slugB}_${slugA}.png`,
      );
    }
  }
  return urls;
};

export const findEmojiMix = async (slugA, slugB, httpGet = axios.get) => {
  const urls = kitchenUrls(slugA, slugB);
  // Probe in parallel batches; first 200 wins.
  const batchSize = 12;
  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map((url) =>
        httpGet(url, {
          responseType: "arraybuffer",
          timeout: 10000,
          validateStatus: () => true,
        }).then((res) => ({ url, res })),
      ),
    );
    for (const r of results) {
      if (r.status !== "fulfilled") continue;
      const { url, res } = r.value;
      if (res.status === 200 && res.data?.byteLength > 0) {
        return { url, buffer: Buffer.from(res.data) };
      }
    }
  }
  return null;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  // Accept "-emojimix 😀 😍" and "-emojimix 😀😍".
  const joined = args.join("");
  const slugs = [];
  for (const ch of joined) {
    if (ch.codePointAt(0) >= 0x2000) slugs.push(`u${ch.codePointAt(0).toString(16)}`);
    if (slugs.length === 2) break;
  }
  if (slugs.length < 2) {
    return reply(
      `❌ Provide two emojis.\n_Usage: ${prefix}emojimix <emoji1> <emoji2>_\nExample: ${prefix}emojimix 😀 😍`,
    );
  }
  try {
    const mix = await findEmojiMix(slugs[0], slugs[1]);
    if (!mix) {
      return reply("❌ No Emoji Kitchen mix exists for that pair. Try two face emojis.");
    }
    return sendMessageWTyping(
      from,
      { image: mix.buffer, caption: `${args.join(" ")} mixed` },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[emojimix] failed:", err.message);
    return reply("❌ Emoji mix failed. Try again in a bit.");
  }
};

export default () => ({
  cmd: ["emojimix"],
  desc: "Combine two emojis with Google Emoji Kitchen.",
  usage: "emojimix <emoji1> <emoji2>",
  section: "tools",
  handler,
});
