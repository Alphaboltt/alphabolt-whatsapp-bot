import { cmdToText } from "../../../utils/commandLoader.js";

const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  let { prefix, sendMessageWTyping } = msgInfoObj;
  const { adminCommands } = await cmdToText();

  const shortDesc = (desc) => {
    const first = (desc || "").split(".")[0].trim();
    return first.length > 70 ? `${first.slice(0, 67)}...` : first;
  };
  const line = (c) => `│ ➸ *${prefix}${c.cmd[0]}* (${shortDesc(c.desc)})`;
  const text =
    `⚡ *A L P H A B O L T  B O T* ⚡\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `🛡️ *Admin Commands* (${adminCommands.length})\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    readMore +
    `\n╭───「 🛡️ ADMIN 」\n` +
    adminCommands.map(line).join("\n\n") +
    `\n╰\n\n💡 *${prefix}help <command>* for details\n⚡ *Alphabolt Bot*`;

  sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["admin"],
  desc: "Show all admin commands.",
  usage: "admin",
  handler,
});
