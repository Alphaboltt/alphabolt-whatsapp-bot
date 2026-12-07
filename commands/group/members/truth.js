// Truth (Stage 5). Local bank of 30 light questions. Random pick.
import { t } from "../../../utils/i18n.js";

export const TRUTHS = [
  {
    key: "stage5.features.truth1",
    text: "What is the most embarrassing thing that ever happened to you?",
  },
  { key: "stage5.features.truth2", text: "Have you ever lied to get out of trouble? What was it?" },
  { key: "stage5.features.truth3", text: "What is your biggest fear?" },
  { key: "stage5.features.truth4", text: "Who is your celebrity crush?" },
  { key: "stage5.features.truth5", text: "What is the silliest thing you believed as a child?" },
  { key: "stage5.features.truth6", text: "Have you ever cheated in a game? Which one?" },
  { key: "stage5.features.truth7", text: "What is your most used app on your phone?" },
  { key: "stage5.features.truth8", text: "What song do you secretly love but pretend not to?" },
  { key: "stage5.features.truth9", text: "Have you ever talked to yourself in the mirror?" },
  { key: "stage5.features.truth10", text: "What is the worst gift you ever received?" },
  {
    key: "stage5.features.truth11",
    text: "If you could swap lives with anyone for a day, who would it be?",
  },
  { key: "stage5.features.truth12", text: "What is your guilty pleasure food?" },
  { key: "stage5.features.truth13", text: "Have you ever pretended to be sick to skip something?" },
  { key: "stage5.features.truth14", text: "What is the funniest dream you remember?" },
  { key: "stage5.features.truth15", text: "Who was your first crush?" },
  { key: "stage5.features.truth16", text: "What is one thing you would never do again?" },
  {
    key: "stage5.features.truth17",
    text: "Have you ever been caught dancing when no music was playing?",
  },
  { key: "stage5.features.truth18", text: "What is your biggest pet peeve?" },
  {
    key: "stage5.features.truth19",
    text: "If you could only eat one meal forever, what would it be?",
  },
  { key: "stage5.features.truth20", text: "What is the last lie you told?" },
  { key: "stage5.features.truth21", text: "Have you ever Googled yourself?" },
  { key: "stage5.features.truth22", text: "What is your most embarrassing nickname?" },
  { key: "stage5.features.truth23", text: "What would you do if you won the lottery tomorrow?" },
  { key: "stage5.features.truth24", text: "Have you ever cried during a movie? Which one?" },
  { key: "stage5.features.truth25", text: "What is the weirdest thing in your room right now?" },
  { key: "stage5.features.truth26", text: "Do you talk in your sleep?" },
  { key: "stage5.features.truth27", text: "What is one secret talent you have?" },
  { key: "stage5.features.truth28", text: "Have you ever fallen asleep in class or at work?" },
  { key: "stage5.features.truth29", text: "What is your favourite childhood memory?" },
  { key: "stage5.features.truth30", text: "If you could time travel, where would you go first?" },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const truth = pick(TRUTHS);
  return sendMessageWTyping(
    from,
    {
      text: t(
        "stage5.features.truthPrefix",
        lang,
        { text: t(truth.key, lang, {}, truth.text) },
        `Truth: ${truth.text}`,
      ),
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["truth"],
  desc: "Get a random truth question.",
  usage: "truth",
  section: "games",
  handler,
});
