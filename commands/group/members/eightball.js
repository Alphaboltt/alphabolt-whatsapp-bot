// Magic 8-ball (Stage 5). Local answer bank, random pick, no API.
//   -8ball <question>   (alias: 8b)
import { t } from "../../../utils/i18n.js";

export const EIGHTBALL_ANSWERS = [
  { key: "stage5.features.eightball1", text: "It is certain." },
  { key: "stage5.features.eightball2", text: "Without a doubt." },
  { key: "stage5.features.eightball3", text: "Yes, definitely." },
  { key: "stage5.features.eightball4", text: "Most likely." },
  { key: "stage5.features.eightball5", text: "Yes." },
  { key: "stage5.features.eightball6", text: "Signs point to yes." },
  { key: "stage5.features.eightball7", text: "Ask again later." },
  { key: "stage5.features.eightball8", text: "Better not tell you now." },
  { key: "stage5.features.eightball9", text: "Cannot predict now." },
  { key: "stage5.features.eightball10", text: "Concentrate and ask again." },
  { key: "stage5.features.eightball11", text: "Do not count on it." },
  { key: "stage5.features.eightball12", text: "My reply is no." },
  { key: "stage5.features.eightball13", text: "My sources say no." },
  { key: "stage5.features.eightball14", text: "Outlook not so good." },
  { key: "stage5.features.eightball15", text: "Very doubtful." },
  { key: "stage5.features.eightball16", text: "It is decidedly so." },
  { key: "stage5.features.eightball17", text: "You may rely on it." },
  { key: "stage5.features.eightball18", text: "As I see it, yes." },
  { key: "stage5.features.eightball19", text: "Outlook good." },
  { key: "stage5.features.eightball20", text: "Reply hazy, try again." },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!String(evv || "").trim()) {
    return reply(
      t(
        "stage5.features.eightballUsage",
        lang,
        {},
        "Ask a question. Example: -8ball will it rain tomorrow?",
      ),
    );
  }
  const answer = pick(EIGHTBALL_ANSWERS);
  return reply(t(answer.key, lang, {}, answer.text));
};

export default () => ({
  cmd: ["8ball", "8b"],
  desc: "Ask the magic 8-ball a question.",
  usage: "8ball <question>",
  section: "games",
  handler,
});
