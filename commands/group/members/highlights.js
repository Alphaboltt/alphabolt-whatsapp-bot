import { findHighlights } from "../../../features/liveScores.js";

// On-demand highlights lookup (Alphabolt, 2026-12-03): anyone can pull the
// official highlights link for a match without searching YouTube themselves.
//   -highlights Arsenal Chelsea
//   -highlights Arsenal vs Chelsea
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  const raw = args.join(" ").trim();
  if (!raw || raw.toLowerCase() === "help") {
    const text =
      `🎬 *Match Highlights*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}highlights <team> <team> — get the official highlights link for a match.\n\n` +
      `Example: ${prefix}highlights Arsenal Chelsea\n` +
      `Example: ${prefix}highlights Real Madrid vs Barcelona`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  let home = "";
  let away = "";
  const vsSplit = raw.split(/\s+vs\.?\s+/i);
  if (vsSplit.length === 2) {
    [home, away] = vsSplit.map((s) => s.trim());
  } else {
    const words = raw.split(/\s+/);
    if (words.length >= 2) {
      home = words[0];
      away = words.slice(1).join(" ");
    }
  }
  if (!home || !away) {
    return sendMessageWTyping(from, { text: `❌ *Give me two teams*, e.g. ${prefix}highlights Arsenal Chelsea` }, { quoted: msg });
  }

  await sendMessageWTyping(from, { text: `🔍 Searching highlights: *${home} vs ${away}*...` }, { quoted: msg });

  try {
    const video = await findHighlights({
      homeFull: home,
      awayFull: away,
      home,
      away,
      homeScore: "",
      awayScore: "",
    });
    if (!video) {
      return sendMessageWTyping(
        from,
        { text: `❌ No official highlights found for *${home} vs ${away}* yet. If the match just ended, try again in 30 minutes.` },
        { quoted: msg },
      );
    }
    return sendMessageWTyping(
      from,
      { text: `🎬 *Highlights* — ${video.title}\n${video.url}` },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[highlights cmd]", err.message);
    return sendMessageWTyping(from, { text: `❌ Search failed, try again in a bit.` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["highlights", "highlight", "goalvideo", "goalvideos"],
  section: "football",
  desc: "Get the official highlights link for a match. Example: -highlights Arsenal Chelsea",
  usage: "highlights <team> <team>",
  handler,
});
