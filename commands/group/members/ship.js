// Ship / love compatibility (Stage 5). Deterministic: the score comes
// from an FNV-1a hash of the two names (sorted, so order does not matter),
// so the same pair always gets the same score. No API, no randomness.
//   -ship <name1> <name2>   (alias: shipit)
// Note: -love already exists with its own AI-captioned score; -ship is the
// quick deterministic version.
import { t } from "../../../utils/i18n.js";

// FNV-1a 32-bit hash, folded into 0-100.
export const shipScore = (name1, name2) => {
  const [a, b] = [String(name1 || ""), String(name2 || "")]
    .map((n) => n.toLowerCase().trim())
    .sort();
  const input = `${a}|${b}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 101;
};

export const SHIP_LINES = [
  { max: 10, key: "stage5.features.shipLine0", text: "Not meant to be. Maybe just stay friends." },
  { max: 25, key: "stage5.features.shipLine1", text: "A rocky road. It would take a miracle." },
  {
    max: 40,
    key: "stage5.features.shipLine2",
    text: "Just friends for now. Stranger things have happened.",
  },
  {
    max: 55,
    key: "stage5.features.shipLine3",
    text: "Something is brewing. Keep an eye on these two.",
  },
  { max: 70, key: "stage5.features.shipLine4", text: "Good vibes. This could really work." },
  { max: 85, key: "stage5.features.shipLine5", text: "Strong connection. These two fit well." },
  { max: 95, key: "stage5.features.shipLine6", text: "Almost soulmates. Very strong bond." },
  { max: 100, key: "stage5.features.shipLine7", text: "A perfect match. Soulmates!" },
];

export const shipLineFor = (score) =>
  SHIP_LINES.find((band) => score <= band.max) || SHIP_LINES[SHIP_LINES.length - 1];

// "John vs Mary", "John and Mary", "John x Mary" all split into two names;
// otherwise the first word is name 1 and the rest is name 2.
export const parseShipArgs = (args) => {
  const joined = args.join(" ").trim();
  const split = joined.split(/\s+(?:vs|and|x|\+)\s+/i);
  if (split.length === 2 && split[0].trim() && split[1].trim()) {
    return [split[0].trim(), split[1].trim()];
  }
  if (args.length < 2) return null;
  return [args[0], args.slice(1).join(" ")];
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const names = parseShipArgs(args);
  if (!names) {
    return reply(
      t("stage5.features.shipUsage", lang, {}, "Give me two names. Example: -ship John Mary"),
    );
  }
  const [name1, name2] = names;
  const score = shipScore(name1, name2);
  const line = shipLineFor(score);
  return reply(
    t(
      "stage5.features.shipResult",
      lang,
      { name1, name2, score: String(score), line: t(line.key, lang, {}, line.text) },
      `${name1} + ${name2} = ${score}%\n${line.text}`,
    ),
  );
};

export default () => ({
  cmd: ["ship", "shipit"],
  desc: "Check the love compatibility of two names.",
  usage: "ship <name1> <name2>",
  section: "games",
  handler,
});
