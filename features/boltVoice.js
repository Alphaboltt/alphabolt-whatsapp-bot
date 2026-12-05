// Bolt voice: text -> WhatsApp voice note (Google TTS -> ogg/opus),
// and voice note -> text (Groq Whisper) so Bolt can hear people.
import tts from "google-tts-api";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";

dotenv.config();
const execFileAsync = promisify(execFile);
const TMP_DIR = path.join(process.cwd(), "data", "bolt-voice");

const textToVoiceNote = async (text) => {
  const clean = text.replace(/[*_~`#]/g, "").slice(0, 200).trim();
  if (!clean) return null;
  const url = await tts(clean, "en", 1);
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`TTS fetch HTTP ${res.status}`);
  const mp3 = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inPath = path.join(TMP_DIR, `${stamp}.mp3`);
  const outPath = path.join(TMP_DIR, `${stamp}.ogg`);
  try {
    fs.writeFileSync(inPath, mp3);
    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", inPath, "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", outPath],
      { timeout: 20000 },
    );
    return fs.readFileSync(outPath);
  } finally {
    try { fs.unlinkSync(inPath); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
  }
};

const transcribeVoice = async (buffer) => {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "audio/ogg" }), "voice.ogg");
  form.append("model", "whisper-large-v3-turbo");
  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`Whisper HTTP ${res.status}`);
  const data = await res.json();
  return (data.text || "").trim();
};

export { textToVoiceNote, transcribeVoice };
