import { getNewsText } from "../../../features/footballNews.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  if ((args[0] || "").toLowerCase() === "help") {
    const text =
      `📰 *Football News*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}fnews — latest football headlines right now.\n\n` +
      `Want headlines in this group every morning at 8:00am? Turn on the daily digest:\n` +
      `${prefix}toggle news on`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  const text = await getNewsText(6);
  return sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["fnews", "footballnews", "footynews"],
  desc: "Latest football headlines. Daily 8am digest per group with -toggle news on.",
  usage: "fnews [help]",
  handler,
});
