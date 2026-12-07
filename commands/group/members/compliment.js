// Compliment (Stage 5). Local bank, random pick.
import { t } from "../../../utils/i18n.js";

export const COMPLIMENTS = [
  { key: "stage5.features.compliment1", text: "You have a smile that can fix a bad day." },
  { key: "stage5.features.compliment2", text: "Your energy makes every group chat better." },
  {
    key: "stage5.features.compliment3",
    text: "You are smarter than you give yourself credit for.",
  },
  { key: "stage5.features.compliment4", text: "You have great taste in music." },
  {
    key: "stage5.features.compliment5",
    text: "You are the kind of friend everyone wishes they had.",
  },
  { key: "stage5.features.compliment6", text: "Your laugh is genuinely contagious." },
  { key: "stage5.features.compliment7", text: "You always know the right thing to say." },
  { key: "stage5.features.compliment8", text: "You make hard things look easy." },
  { key: "stage5.features.compliment9", text: "Your kindness does not go unnoticed." },
  { key: "stage5.features.compliment10", text: "You have a brilliant sense of humour." },
  { key: "stage5.features.compliment11", text: "You are braver than you think." },
  { key: "stage5.features.compliment12", text: "Your football knowledge is seriously impressive." },
  { key: "stage5.features.compliment13", text: "You light up every room you walk into." },
  { key: "stage5.features.compliment14", text: "You are a genuinely good person, and it shows." },
  { key: "stage5.features.compliment15", text: "Your hard work is paying off, keep going." },
  { key: "stage5.features.compliment16", text: "You have a heart of gold." },
  { key: "stage5.features.compliment17", text: "You are funnier than most comedians." },
  { key: "stage5.features.compliment18", text: "Your confidence is inspiring." },
  { key: "stage5.features.compliment19", text: "You are one of a kind, and that is a good thing." },
  { key: "stage5.features.compliment20", text: "You make the people around you better." },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const compliment = pick(COMPLIMENTS);
  return sendMessageWTyping(
    from,
    { text: t(compliment.key, lang, {}, compliment.text) },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["compliment"],
  desc: "Get a random compliment.",
  usage: "compliment",
  section: "games",
  handler,
});
