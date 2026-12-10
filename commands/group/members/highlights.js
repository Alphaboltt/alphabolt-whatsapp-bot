import fs from "fs";
import {
  findChannelGoalVideos,
  downloadAndPrepare,
  parseGoalCaption,
} from "../../../features/telegramGoals.js";

// On-demand goal videos (Alphabolt, 2026-12-03; source changed 2026-12-10):
// goal video files come ONLY from @Futbol_Goals_Highlights on Telegram.
// No YouTube, no other channel. If the channel has nothing for the fixture,
// the bot says so honestly instead of posting a fake highlights link.
//   -highlights Arsenal Real Madrid
//   -highlights Arsenal vs Real Madrid
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  const raw = args.join(" ").trim();
  if (!raw || raw.toLowerCase() === "help") {
    const text =
      `🎬 *Goal Videos*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}highlights <team> <team> — get the goal videos for a match.\n\n` +
      `Example: ${prefix}highlights Arsenal Real Madrid\n` +
      `Example: ${prefix}highlights Borussia Dortmund vs Inter Milan`;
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
    return sendMessageWTyping(from, { text: `❌ *Give me two teams*, e.g. ${prefix}highlights Arsenal Real Madrid` }, { quoted: msg });
  }

  await sendMessageWTyping(from, { text: `🔍 Searching goal videos: *${home} vs ${away}*...` }, { quoted: msg });

  try {
    const posts = await findChannelGoalVideos(home, away);
    if (!posts.length) {
      return sendMessageWTyping(
        from,
        { text: `❌ No goal videos for *${home} vs ${away}* on @Futbol_Goals_Highlights yet. If the match is still on, try again in a few minutes.` },
        { quoted: msg },
      );
    }
    let sent = 0;
    for (const post of posts) {
      const parsed = parseGoalCaption(post.text);
      const caption = parsed
        ? `Goal: ${parsed.scorer}\n${parsed.home} ${parsed.homeScore}-${parsed.awayScore} ${parsed.away}\nSource: Telegram @Futbol_Goals_Highlights`
        : `${post.text}\nSource: Telegram @Futbol_Goals_Highlights`;
      const { filePath } = await downloadAndPrepare(post);
      try {
        await sendMessageWTyping(
          from,
          { video: fs.readFileSync(filePath), mimetype: "video/mp4", caption },
          { quoted: msg },
        );
        sent += 1;
      } finally {
        try { fs.unlinkSync(filePath); } catch {}
      }
    }
    if (!sent) {
      return sendMessageWTyping(from, { text: `❌ Found goal videos for *${home} vs ${away}* but sending failed, try again in a bit.` }, { quoted: msg });
    }
  } catch (err) {
    console.error("[highlights cmd]", err.message);
    return sendMessageWTyping(from, { text: `❌ Search failed, try again in a bit.` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["highlights", "highlight", "goalvideo", "goalvideos"],
  section: "football",
  desc: "Get goal videos for a match. Example: -highlights Arsenal Real Madrid",
  usage: "highlights <team> <team>",
  handler,
});
