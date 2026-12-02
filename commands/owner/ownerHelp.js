import { cmdToText } from "../../utils/commandLoader.js";

const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { prefix, sendMessageWTyping } = msgInfoObj;
  const { ownerCommands } = await cmdToText();

  const shortDesc = (desc) => {
    const first = (desc || "").split(".")[0].trim();
    return first.length > 70 ? `${first.slice(0, 67)}...` : first;
  };
  const line = (c) => `│ ➸ *${prefix}${c.cmd[0]}* (${shortDesc(c.desc)})`;
  const text =
    `⚡ *A L P H A B O L T  B O T* ⚡\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `👑 *Owner Commands* (${ownerCommands.length})\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    readMore +
    `\n╭───「 👑 OWNER 」\n` +
    ownerCommands.map(line).join("\n\n") +
    `\n╰\n\n💡 *${prefix}help <command>* for details\n⚡ *Alphabolt Bot*`;

  sendMessageWTyping(from, { text });
};

export default () => ({
  cmd: ["owner", "ownerhelp", "ownermenu"],
  desc: "Show all owner commands.",
  usage: "owner",
  handler,
});
