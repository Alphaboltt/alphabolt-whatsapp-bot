// Bolt reads photos people send (when tagged) and reacts in character.
import { downloadMediaMessage } from "baileys";
import { askVision, askVisionFallback } from "../utils/chat.js";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);
const TMP_DIR = path.join(process.cwd(), "data", "photo-reply");

const PHOTO_SYSTEM = `You're Alphabolt, the AI assistant on Alphabolt's WhatsApp bot. You have attitude. You're sassy, confident, and real. Talk like an actual person texting, not some AI trying to be cool.

A user just sent a photo and tagged you. Look at the photo properly: who or what is in it, the mood, the setting, anything funny or notable. React in character, one to three short lines, like a real person in the chat would.

Rules:
- NO emojis. Zero emojis.
- Talk about what is actually in the photo. Never invent details you cannot see.
- If the photo is funny, roast it gently. If it is a selfie, hype or drag the person based on the vibe, banter level only.
- If the photo shows sadness, stress, or something serious, be real and supportive.
- Nigerian Pidgin is welcome when it fits. English is fine too.
- Never describe the photo like an image caption ("this image shows..."). Just react.
- No slurs about religion, ethnicity, tribe, family, or looks. No threats.`;

const toSmallJpeg = async (buffer) => {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inPath = path.join(TMP_DIR, `${stamp}.img`);
  const outPath = path.join(TMP_DIR, `${stamp}.jpg`);
  try {
    fs.writeFileSync(inPath, buffer);
    await execFileAsync("ffmpeg", ["-y", "-i", inPath, "-vf", "scale=160:-1", "-q:v", "8", outPath], { timeout: 15000 });
    return fs.readFileSync(outPath);
  } finally {
    try { fs.unlinkSync(inPath); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
  }
};

const handlePhotoReply = async (sock, msg, from, sendMessageWTyping) => {
  try {
    const buffer = await downloadMediaMessage(msg, "buffer", {});
    if (!buffer?.length) return;
    const caption = msg.message?.imageMessage?.caption || "";
    const text = caption
      ? `The user sent this photo with the caption: "${caption}". React to it in character.`
      : "The user sent this photo. React to it in character.";
    let reply;
    try {
      reply = await askVision({
        system: PHOTO_SYSTEM,
        text,
        imageBase64: buffer.toString("base64"),
        mime: "image/jpeg",
        maxTokens: 250,
      });
    } catch (err) {
      console.warn("[photoReply] gemini vision unavailable:", err.message);
      const small = await toSmallJpeg(buffer);
      reply = await askVisionFallback({
        system: PHOTO_SYSTEM,
        text,
        imageBase64: small.toString("base64"),
        maxTokens: 200,
      });
    }
    if (reply) {
      await sendMessageWTyping(from, { text: reply }, { quoted: msg });
    }
  } catch (err) {
    console.error("[photoReply] failed:", err.message);
  }
};

export { handlePhotoReply };
