// -dbcheck (Stage 6). Owner only (gated by core/messages.js).
// Read-only database health report: document counts for the main
// collections plus the AuthState breakdown (total + by key type). It never
// writes, deletes or modifies anything: every read is a countDocuments or
// the read-only getAuthStateStats helper, and a collection that fails to
// answer is reported as unknown instead of breaking the report.
import mdClient from "../../db/client.js";
import { getAuthStateStats } from "../../core/auth.js";

// Main collections, in the order they are reported.
const COLLECTIONS = [
  "AuthState",
  "AuthTable",
  "BotSettings",
  "Settings",
  "Groups",
  "Members",
  "ChatLogs",
  "CmdStats",
  "QuizScores",
  "QuizUsedQuestions",
  "NigeriaQuizScores",
  "NigeriaQuizUsedQuestions",
  "WhoAmIScores",
  "WordGameScores",
  "FootballNewsItems",
  "FootballNewsSources",
  "SavedContacts",
  "Reminders",
  "Referrals",
  "Plugins",
  "PluginSources",
  "PluginConfig",
  "TelegramGoalPosts",
];

const fmt = (n) => Number(n).toLocaleString("en-US");

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const db = mdClient.db("MyBotDataDB");

  const counts = await Promise.all(
    COLLECTIONS.map(async (name) => {
      try {
        const count = await db.collection(name).countDocuments();
        return { name, count };
      } catch {
        return { name, count: null };
      }
    }),
  );

  let authState = null;
  try {
    authState = await getAuthStateStats();
  } catch {
    authState = null;
  }

  const lines = counts.map(({ name, count }) =>
    count === null ? `${name}: unknown` : `${name}: ${fmt(count)}`,
  );

  let text = `Database check\n${lines.join("\n")}`;

  if (authState) {
    const types = Object.entries(authState.byType || {})
      .sort((a, b) => b[1] - a[1])
      .map(([type, n]) => `${type}: ${fmt(n)}`)
      .join(", ");
    text += `\n\nAuthState breakdown (${fmt(authState.total)} total)`;
    if (types) text += `\n${types}`;
  } else {
    text += `\n\nAuthState breakdown: unknown`;
  }

  text += `\n\nRead only, nothing was changed.`;
  sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["dbcheck"],
  desc: "Show a read-only database health report: document counts per collection and the session key breakdown.",
  usage: "dbcheck",
  section: "owner",
  handler,
});
