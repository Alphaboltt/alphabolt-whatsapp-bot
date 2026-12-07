import { cmdToText } from "../../utils/commandLoader.js";

const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

const GAMES = [
  ["quiz", "Football quiz: join, pick your club, 20 questions each"],
  ["naijaquiz", "Nigeria quiz: 50 questions, 4 rounds, first correct answer wins"],
  ["wordgame", "Word game: random letter, any word starting with it, last one standing"],
  ["whoami", "Guess the footballer or famous person from clues"],
  ["mostlikely", "Most Likely To: tag who fits, bot announces the winner"],
  ["love", "Love calculator for two people"],
  ["gquiz", "General quiz: 10 questions, solo, bible / geography / science / history / sports / entertainment"],
  ["gtrivia", "Trivia: one question, first correct answer in the group wins"],
  ["ttt", "Tic-tac-toe: two players, type 1-9 to play"],
  ["wcg", "Word Chain: reply with a word starting with the last letter of the previous word"],
];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { prefix, sendMessageWTyping, updateName } = msgInfoObj;
  const userName = updateName || "friend";
  const invoked = (msgInfoObj.command || "").toLowerCase();

  const header = (title, total) =>
    `⚡ *A L P H A B O L T  B O T* ⚡\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `👋 Hello, *${userName}*!\n` +
    `${title} (${total})\n` +
    `━━━━━━━━━━━━━━━━━━\n`;

  if (invoked === "menugroup") {
    const { groupCommands } = await cmdToText();
    const shortDesc = (desc) => {
      const first = (desc || "").split(".")[0].trim();
      return first.length > 70 ? `${first.slice(0, 67)}...` : first;
    };
    const line = (c) => `│ ➸ *${prefix}${c.cmd[0]}* (${shortDesc(c.desc)})`;
    const text =
      header("👥 *Group Menu*", groupCommands.length) +
      readMore +
      `\n╭───「 👥 GROUP 」\n` +
      groupCommands.map(line).join("\n\n") +
      `\n╰\n\n💡 *${prefix}help <command>* for details\n⚡ *Alphabolt Bot*`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  // Default: games menu
  const line = ([name, desc]) => `│ ➸ *${prefix}${name}* (${desc})`;
  const text =
    header("🎮 *Game Menu*", GAMES.length) +
    `\n╭───「 🎮 GAMES 」\n` +
    GAMES.map(line).join("\n\n") +
    `\n╰\n\n💡 *${prefix}help <command>* for details\n⚡ *Alphabolt Bot*`;
  return sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["menugame", "menugroup"],
  desc: "Show the games menu or the group commands menu.",
  usage: "menugame | menugroup",
  handler,
});
