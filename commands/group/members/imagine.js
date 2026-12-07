// AI image generation (Stage 5). No key: Pollinations image API.
//   -imagine <prompt>   draw the prompt, 1024x1024, no logo
// Prompt is capped at 200 characters. The image is fetched through the
// bot's SSRF-guarded image fetcher (public hosts only, size capped) and
// sent with the prompt as the caption.
import { t } from "../../../utils/i18n.js";
import { fetchImageBuffer } from "../../../utils/safeFetch.js";

const MAX_PROMPT_CHARS = 200;

export const buildImagineUrl = (prompt) =>
  `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true`;

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const prompt = String(evv || args.join(" ") || "").trim();
  if (!prompt) {
    return reply(
      t(
        "stage5.features.imagineUsage",
        lang,
        {},
        "Give me a prompt to draw. Example: -imagine a cat riding a bicycle at sunset",
      ),
    );
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return reply(
      t(
        "stage5.features.imagineTooLong",
        lang,
        { max: MAX_PROMPT_CHARS },
        `Keep the prompt under ${MAX_PROMPT_CHARS} characters.`,
      ),
    );
  }

  try {
    await sendMessageWTyping(
      from,
      { text: t("stage5.features.imagineDrawing", lang, {}, "Drawing that for you...") },
      { quoted: msg },
    );
    const image = await fetchImageBuffer(buildImagineUrl(prompt), {
      maxBytes: 10 * 1024 * 1024,
      timeoutMs: 60000,
    });
    return sendMessageWTyping(from, { image, caption: prompt }, { quoted: msg });
  } catch (err) {
    console.error("[imagine] failed:", err.message);
    return reply(
      t(
        "stage5.features.imagineFailed",
        lang,
        {},
        "Could not draw that image. Try again with a different prompt.",
      ),
    );
  }
};

export default () => ({
  cmd: ["imagine"],
  desc: "Generate an image from a text prompt.",
  usage: "imagine <prompt>",
  section: "ai",
  handler,
});
