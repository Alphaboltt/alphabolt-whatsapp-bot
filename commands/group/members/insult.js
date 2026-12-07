// Playful insult (Stage 5). Local bank, random pick. Kept light on
// purpose: no slurs, no targeting of looks, religion, tribe or family,
// no threats. Banter level only, the way friends drag each other.
import { t } from "../../../utils/i18n.js";

export const INSULTS = [
  { key: "stage5.features.insult1", text: "You have the focus of a goldfish on holiday." },
  { key: "stage5.features.insult2", text: "Your jokes are so dry, the desert is jealous." },
  { key: "stage5.features.insult3", text: "You run like your phone is at 1 percent." },
  { key: "stage5.features.insult4", text: "You are the human version of a loading screen." },
  { key: "stage5.features.insult5", text: "Your dance moves need a warning label." },
  { key: "stage5.features.insult6", text: "You have the memory of a sieve with extra holes." },
  { key: "stage5.features.insult7", text: "Your singing could make the rain stop." },
  {
    key: "stage5.features.insult8",
    text: "You are proof that practice does not always make perfect.",
  },
  { key: "stage5.features.insult9", text: "Your Wi-Fi signal is stronger than your comebacks." },
  { key: "stage5.features.insult10", text: "You bring joy to a room by leaving it." },
  { key: "stage5.features.insult11", text: "Your football takes are worse than a Monday morning." },
  { key: "stage5.features.insult12", text: "You could not find water if you fell out of a boat." },
  { key: "stage5.features.insult13", text: "Your brain has too many tabs open." },
  { key: "stage5.features.insult14", text: "You are the reason instructions have pictures." },
  { key: "stage5.features.insult15", text: "Your cooking could be used as a punishment." },
  { key: "stage5.features.insult16", text: "You have the timing of a broken clock." },
  { key: "stage5.features.insult17", text: "Your playlist is a crime against music." },
  {
    key: "stage5.features.insult18",
    text: "You argue like a person who lost the argument already.",
  },
  { key: "stage5.features.insult19", text: "Your selfies need a filter and an apology." },
  { key: "stage5.features.insult20", text: "You are as useful as a chocolate teapot." },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const insult = pick(INSULTS);
  return sendMessageWTyping(from, { text: t(insult.key, lang, {}, insult.text) }, { quoted: msg });
};

export default () => ({
  cmd: ["insult"],
  desc: "Get a playful insult. Light banter only.",
  usage: "insult",
  section: "games",
  handler,
});
