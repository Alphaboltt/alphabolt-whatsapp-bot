// Upload media to catbox.moe (Stage 5). Free upload API, no key.
//   -catbox   reply to an image, video or document
// Returns the public link. Uploads are capped at 50 MB; the file is
// downloaded from the quoted message first, so a huge quoted file is
// refused before anything is uploaded.
import { downloadMediaMessage } from "baileys";
import axios from "axios";
import FormData from "form-data";
import { t } from "../../../utils/i18n.js";

export const MAX_CATBOX_BYTES = 50 * 1024 * 1024;
const CATBOX_API = "https://catbox.moe/user/api.php";

export const guessCatboxExt = (kind, quoted) => {
  const mime = quoted?.mimetype || "";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  if (mime === "video/mp4") return "mp4";
  if (quoted?.fileName) {
    const ext = String(quoted.fileName).split(".").pop();
    if (ext && /^[A-Za-z0-9]{1,10}$/.test(ext)) return ext.toLowerCase();
  }
  return kind === "image" ? "jpg" : kind === "video" ? "mp4" : "bin";
};

// Upload one buffer to catbox.moe. httpPost is injectable for tests.
export const uploadToCatbox = async (buffer, filename, httpPost = axios.post) => {
  const form = new FormData();
  form.append("reqtype", "fileupload");
  form.append("fileToUpload", buffer, { filename });
  const res = await httpPost(CATBOX_API, form, {
    headers: form.getHeaders(),
    timeout: 60000,
    maxBodyLength: Infinity,
    validateStatus: () => true,
  });
  if (res.status !== 200 || typeof res.data !== "string") {
    throw new Error(`catbox HTTP ${res.status}`);
  }
  const url = res.data.trim();
  if (!url.startsWith("https://")) throw new Error("catbox returned an unexpected reply");
  return url;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, extendedMessageOriginal, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const quoted = extendedMessageOriginal?.quotedMessage;
  const kind = quoted?.imageMessage
    ? "image"
    : quoted?.videoMessage
      ? "video"
      : quoted?.documentMessage
        ? "document"
        : null;
  if (!kind) {
    return reply(
      t(
        "stage5.features.catboxUsage",
        lang,
        {},
        "Reply to an image, video or document with -catbox to upload it.",
      ),
    );
  }

  try {
    const mediaMsg = { ...msg, message: quoted };
    const buffer = await downloadMediaMessage(mediaMsg, "buffer", {});
    if (!buffer?.length) throw new Error("empty media");
    if (buffer.length > MAX_CATBOX_BYTES) {
      return reply(
        t(
          "stage5.features.catboxTooBig",
          lang,
          { size: (buffer.length / (1024 * 1024)).toFixed(2) },
          `That file is too big (${(buffer.length / (1024 * 1024)).toFixed(2)}MB). Limit is 50MB.`,
        ),
      );
    }
    const filename = `upload-${Date.now()}.${guessCatboxExt(kind, quoted[`${kind}Message`])}`;
    const url = await uploadToCatbox(buffer, filename);
    return reply(t("stage5.features.catboxDone", lang, { url }, `Uploaded: ${url}`));
  } catch (err) {
    console.error("[catbox] failed:", err.message);
    return reply(t("stage5.features.catboxFailed", lang, {}, "Upload failed. Try again."));
  }
};

export default () => ({
  cmd: ["catbox"],
  desc: "Upload a replied image, video or document and get a link.",
  usage: "catbox (reply to media)",
  section: "tools",
  handler,
});
