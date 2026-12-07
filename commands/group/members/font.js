// Fancy Unicode text (Stage 5). Pure local character mapping, no API.
//   -font <bold|italic|mono|script> <text>   (alias: fancy)
// Styles are the Unicode mathematical alphanumeric blocks. Script has a
// few one-off code points (B, E, F, H, I, L, M, R and lowercase e, g, o)
// that do not follow the block offset; those are mapped explicitly.
// Characters with no styled form (spaces, punctuation, digits in italic
// and script) pass through unchanged.
import { t } from "../../../utils/i18n.js";

export const FONT_STYLES = ["bold", "italic", "mono", "script"];

const rangeMap = (startUpper, startLower, startDigit) => {
  const map = new Map();
  for (let i = 0; i < 26; i++) {
    map.set(String.fromCharCode(65 + i), String.fromCodePoint(startUpper + i));
    map.set(String.fromCharCode(97 + i), String.fromCodePoint(startLower + i));
  }
  if (startDigit != null) {
    for (let i = 0; i < 10; i++) {
      map.set(String(i), String.fromCodePoint(startDigit + i));
    }
  }
  return map;
};

const SCRIPT_EXCEPTIONS = new Map([
  ["B", "ℬ"],
  ["E", "ℰ"],
  ["F", "ℱ"],
  ["H", "ℋ"],
  ["I", "ℐ"],
  ["L", "ℒ"],
  ["M", "ℳ"],
  ["R", "ℛ"],
  ["e", "ℯ"],
  ["g", "ℊ"],
  ["o", "ℴ"],
]);

const buildScriptMap = () => {
  const map = rangeMap(0x1d49c, 0x1d4b6, null);
  for (const [plain, styled] of SCRIPT_EXCEPTIONS) map.set(plain, styled);
  return map;
};

export const FANCY_MAPS = {
  bold: rangeMap(0x1d400, 0x1d41a, 0x1d7ce),
  italic: rangeMap(0x1d434, 0x1d44e, null),
  mono: rangeMap(0x1d670, 0x1d68a, 0x1d7f6),
  script: buildScriptMap(),
};

export const toFancy = (style, text) => {
  const map = FANCY_MAPS[style];
  if (!map) return null;
  return [...String(text || "")].map((ch) => map.get(ch) ?? ch).join("");
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const style = (args[0] || "").toLowerCase().trim();
  const text = args.slice(1).join(" ").trim();
  if (!style) {
    return reply(
      t("stage5.features.fontUsage", lang, {}, "Usage: -font <bold|italic|mono|script> <text>"),
    );
  }
  if (!FONT_STYLES.includes(style)) {
    return reply(
      t(
        "stage5.features.fontBadStyle",
        lang,
        { style: style || "?" },
        `Unknown style "${style || "?"}". Use bold, italic, mono or script.`,
      ),
    );
  }
  if (!text) {
    return reply(
      t(
        "stage5.features.fontNoText",
        lang,
        { style },
        `Add some text after the style. Example: -font ${style} hello`,
      ),
    );
  }
  return reply(toFancy(style, text));
};

export default () => ({
  cmd: ["font", "fancy"],
  desc: "Rewrite text in a fancy Unicode style.",
  usage: "font <bold|italic|mono|script> <text>",
  section: "games",
  handler,
});
