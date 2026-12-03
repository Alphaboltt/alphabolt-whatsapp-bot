import { getNewsText } from "../../../features/footballNews.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  if ((args[0] || "").toLowerCase() === "help") {
    const text =
      `📰 *Football News*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}fnews — latest football headlines right now.\n\n` +
      `Want headlines dropping in this group through the day (BBC, Sky, ESPN, Fabrizio Romano, David Ornstein, Ben Jacobs)? Turn it on:\n` +
      `${prefix}toggle news on`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  const text = await getNewsText(6);
  return sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["fnews", "footballnews", "footynews"],
  desc: "Latest football headlines (BBC, Sky, ESPN, Fabrizio Romano, David Ornstein, Ben Jacobs). Automatic drops through the day per group with -toggle news on.",
  usage: "fnews [help]",
  handler,
});
