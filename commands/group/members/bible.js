// Bible verse lookup (Stage 5). bible-api.com, free, no key.
//   -bible <reference>   e.g. -bible john 3:16
import axios from "axios";
import { t } from "../../../utils/i18n.js";

export const fetchBibleVerse = async (reference, httpGet = axios.get) => {
  const res = await httpGet(`https://bible-api.com/${encodeURIComponent(reference)}`, {
    timeout: 15000,
    validateStatus: () => true,
  });
  if (res.status === 404) {
    const err = new Error("verse not found");
    err.status = 404;
    throw err;
  }
  if (res.status !== 200) throw new Error(`bible-api HTTP ${res.status}`);
  const d = res.data || {};
  if (!d.text) return null;
  return {
    reference: d.reference || reference,
    text: String(d.text).trim(),
    translation: d.translation_name || "Bible",
  };
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const reference = String(evv || args.join(" ") || "").trim();
  if (!reference) {
    return reply(
      t("stage5.features.bibleUsage", lang, {}, "Give me a reference. Example: -bible john 3:16"),
    );
  }

  try {
    const verse = await fetchBibleVerse(reference);
    if (!verse) {
      return reply(
        t(
          "stage5.features.bibleNotFound",
          lang,
          { reference },
          `Could not find "${reference}" in the Bible.`,
        ),
      );
    }
    return reply(
      t(
        "stage5.features.bibleCard",
        lang,
        { reference: verse.reference, text: verse.text, translation: verse.translation },
        `${verse.reference}\n"${verse.text}"\n- ${verse.translation}`,
      ),
    );
  } catch (err) {
    console.error("[bible] failed:", err.message);
    if (err.status === 404) {
      return reply(
        t(
          "stage5.features.bibleNotFound",
          lang,
          { reference },
          `Could not find "${reference}" in the Bible.`,
        ),
      );
    }
    return reply(
      t(
        "stage5.features.bibleFailed",
        lang,
        {},
        "Bible lookup did not answer. Try again in a bit.",
      ),
    );
  }
};

export default () => ({
  cmd: ["bible"],
  desc: "Look up a Bible verse by reference.",
  usage: "bible <reference>",
  section: "tools",
  handler,
});
