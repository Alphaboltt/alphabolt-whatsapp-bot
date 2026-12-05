// Bolt replies to WhatsApp stickers by reading the emotion in them.
// The sticker image (first frame when animated) goes to Gemini vision,
// which names the feeling and writes Bolt's reply in character.
import { downloadMediaMessage } from "baileys";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { askVision, askVisionFallback } from "../utils/chat.js";

const execFileAsync = promisify(execFile);
const TMP_DIR = path.join(process.cwd(), "data", "sticker-reply");

const STICKER_SYSTEM = `You're Alphabolt, the AI assistant on Alphabolt's WhatsApp bot. You have attitude. You're sassy, confident, and real. Talk like an actual person texting, not some AI trying to be cool.

A user just sent a WhatsApp sticker. Look at the image and read the emotion behind it: joy, laughter, mockery, anger, love, sadness, confusion, celebration, disgust, sleepiness, pride, embarrassment, or whatever it actually shows. Also notice any text or known meme in the sticker.

Reply in character, one or two short lines, reacting to that exact emotion like a real person in the chat would. Examples of the energy:
- Laughing sticker: "wetin dey funny you like this, share the joke make we laugh together"
- Angry sticker: "who vex you reach this level, talk make we settle am"
- Love sticker: "aww, somebody don fall in love, we don lose you be that"
- Mocking sticker: "you dey mock me? bold of you, considering your last message"

Rules:
- NO emojis. Zero emojis.
- If the sticker is roasting or mocking you, clap back harder, witty, never apologise.
- If the sticker shows sadness or stress, be real and supportive for one line, no fake niceness.
- Nigerian Pidgin is welcome when it fits the vibe. English is fine too.
- Never describe the sticker like an image caption ("this sticker shows..."). Just react to it.
- No slurs about religion, ethnicity, tribe, family, or looks. No threats. Banter level only.`;

const convert = async (buffer, args, ext) => {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inPath = path.join(TMP_DIR, `${stamp}.webp`);
  const outPath = path.join(TMP_DIR, `${stamp}.${ext}`);
  try {
    fs.writeFileSync(inPath, buffer);
    // First frame only: animated stickers become one still image.
    await execFileAsync("ffmpeg", ["-y", "-i", inPath, "-frames:v", "1", ...args, outPath], { timeout: 15000 });
    return fs.readFileSync(outPath);
  } finally {
    try { fs.unlinkSync(inPath); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
  }
};

const toPng = (buffer) => convert(buffer, [], "png");
// Tiny JPEG for the Pollinations fallback's 16k-character prompt cap.
const toSmallJpeg = (buffer) => convert(buffer, ["-vf", "scale=160:-1", "-q:v", "8"], "jpg");

const handleStickerReply = async (sock, msg, from, sendMessageWTyping) => {
  try {
    const buffer = await downloadMediaMessage(msg, "buffer", {});
    if (!buffer?.length) return;
    let png;
    try {
      png = await toPng(buffer);
    } catch (err) {
      console.error("[stickerReply] ffmpeg failed:", err.message);
      return;
    }
    const text = "The user sent this sticker in the chat. React to it in character.";
    let reply;
    try {
      reply = await askVision({
        system: STICKER_SYSTEM,
        text,
        imageBase64: png.toString("base64"),
        mime: "image/png",
        maxTokens: 200,
      });
    } catch (err) {
      console.warn("[stickerReply] gemini vision unavailable:", err.message);
      const small = await toSmallJpeg(buffer);
      reply = await askVisionFallback({
        system: STICKER_SYSTEM,
        text,
        imageBase64: small.toString("base64"),
        maxTokens: 200,
      });
    }
    if (reply) {
      await sendMessageWTyping(from, { text: reply }, { quoted: msg });
    }
  } catch (err) {
    console.error("[stickerReply] failed:", err.message);
  }
};

export { handleStickerReply };
