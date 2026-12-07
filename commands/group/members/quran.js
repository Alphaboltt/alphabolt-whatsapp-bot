// Quran verse lookup (Stage 5). alquran.cloud, free, no key, English
// translation included (Asad translation).
//   -quran <reference>   e.g. -quran 2:255
import axios from "axios";
import { t } from "../../../utils/i18n.js";

export const parseQuranReference = (input) => {
  const m = /^(\d{1,3}):(\d{1,3})$/.exec(String(input || "").trim());
  return m ? { surah: Number(m[1]), ayah: Number(m[2]) } : null;
};

export const fetchQuranVerse = async (reference, httpGet = axios.get) => {
  const res = await httpGet(
    `https://api.alquran.cloud/v1/ayah/${encodeURIComponent(reference)}/en.asad`,
    { timeout: 15000, validateStatus: () => true },
  );
  if (res.status === 404) {
    const err = new Error("verse not found");
    err.status = 404;
    throw err;
  }
  if (res.status !== 200) throw new Error(`alquran.cloud HTTP ${res.status}`);
  const d = res.data?.data;
  if (!d?.text) return null;
  return {
    reference: `${d.surah?.number ?? ""}:${d.numberInSurah ?? ""}`,
    text: String(d.text).trim(),
    surahName: d.surah?.englishName || "",
    translation: "Asad translation",
  };
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const reference = String(evv || args.join(" ") || "").trim();
  if (!parseQuranReference(reference)) {
    return reply(
      t("stage5.features.quranUsage", lang, {}, "Give me a reference. Example: -quran 2:255"),
    );
  }

  try {
    const verse = await fetchQuranVerse(reference);
    if (!verse) {
      return reply(
        t(
          "stage5.features.quranNotFound",
          lang,
          { reference },
          `Could not find "${reference}" in the Quran.`,
        ),
      );
    }
    return reply(
      t(
        "stage5.features.quranCard",
        lang,
        {
          reference: verse.reference,
          text: verse.text,
          surahName: verse.surahName,
          translation: verse.translation,
        },
        `${verse.reference}${verse.surahName ? ` (${verse.surahName})` : ""}\n"${verse.text}"\n- ${verse.translation}`,
      ),
    );
  } catch (err) {
    console.error("[quran] failed:", err.message);
    if (err.status === 404) {
      return reply(
        t(
          "stage5.features.quranNotFound",
          lang,
          { reference },
          `Could not find "${reference}" in the Quran.`,
        ),
      );
    }
    return reply(
      t(
        "stage5.features.quranFailed",
        lang,
        {},
        "Quran lookup did not answer. Try again in a bit.",
      ),
    );
  }
};

export default () => ({
  cmd: ["quran"],
  desc: "Look up a Quran verse by reference, with English translation.",
  usage: "quran <chapter:verse>",
  section: "tools",
  handler,
});
