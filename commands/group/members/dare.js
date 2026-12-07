// Dare (Stage 5). Local bank of 30 light, safe dares. Random pick.
import { t } from "../../../utils/i18n.js";

export const DARES = [
  { key: "stage5.features.dare1", text: "Send a voice note singing your favourite song chorus." },
  {
    key: "stage5.features.dare2",
    text: "Text the group using only emojis for the next 5 minutes.",
  },
  { key: "stage5.features.dare3", text: "Do 10 push-ups and report back." },
  { key: "stage5.features.dare4", text: "Change your display name to 'Champion' for one hour." },
  { key: "stage5.features.dare5", text: "Send your last photo in your gallery to the group." },
  { key: "stage5.features.dare6", text: "Talk in rhymes for your next 3 messages." },
  {
    key: "stage5.features.dare7",
    text: "Pretend to be a football commentator for the next goal you see.",
  },
  { key: "stage5.features.dare8", text: "Send a selfie with your funniest face." },
  { key: "stage5.features.dare9", text: "Type your next message with your eyes closed." },
  {
    key: "stage5.features.dare10",
    text: "Say the alphabet backwards as fast as you can in a voice note.",
  },
  { key: "stage5.features.dare11", text: "Compliment the person above you in the group." },
  { key: "stage5.features.dare12", text: "Dance for 30 seconds and send a video." },
  { key: "stage5.features.dare13", text: "Speak only in questions for the next 5 minutes." },
  { key: "stage5.features.dare14", text: "Send a voice note in a movie trailer voice." },
  { key: "stage5.features.dare15", text: "Eat a spoon of hot sauce or pepper and describe it." },
  {
    key: "stage5.features.dare16",
    text: "Call a friend and tell them you love them, then hang up.",
  },
  { key: "stage5.features.dare17", text: "Draw your favourite footballer and share the picture." },
  {
    key: "stage5.features.dare18",
    text: "Do your best impression of a famous person in a voice note.",
  },
  {
    key: "stage5.features.dare19",
    text: "Send the group a screenshot of your battery percentage.",
  },
  { key: "stage5.features.dare20", text: "Wear your clothes backwards for the next hour." },
  { key: "stage5.features.dare21", text: "Tell the group your most embarrassing school memory." },
  { key: "stage5.features.dare22", text: "Sing the national anthem in a voice note." },
  {
    key: "stage5.features.dare23",
    text: "Send a message using only capital letters for 5 minutes.",
  },
  { key: "stage5.features.dare24", text: "Balance a book on your head for one minute." },
  { key: "stage5.features.dare25", text: "Tell a joke. If nobody laughs, you do 10 squats." },
  { key: "stage5.features.dare26", text: "Send your most used emoji 20 times." },
  { key: "stage5.features.dare27", text: "Speak like a robot for your next 3 messages." },
  { key: "stage5.features.dare28", text: "Post a throwback photo of yourself in the group." },
  { key: "stage5.features.dare29", text: "Say something nice about the person who dared you." },
  { key: "stage5.features.dare30", text: "Do 20 jumping jacks right now." },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const dare = pick(DARES);
  return sendMessageWTyping(
    from,
    {
      text: t(
        "stage5.features.darePrefix",
        lang,
        { text: t(dare.key, lang, {}, dare.text) },
        `Dare: ${dare.text}`,
      ),
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["dare"],
  desc: "Get a random dare.",
  usage: "dare",
  section: "games",
  handler,
});
