// -transcribe (Queen-Riam merge, Phase 1, 2026-12-07).
// Standalone voice-note transcription. Queen-Riam had one (its file was
// obfuscated, so this is not a port): it exposes the Whisper path this bot
// already uses for Bolt voice notes (features/boltVoice.js, Groq
// whisper-large-v3-turbo, Alphabolt's own key). Reply to a voice note or
// audio message, or send audio with -transcribe as the caption.
import { downloadMediaMessage } from "baileys";
import { transcribeVoice } from "../../features/boltVoice.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, type, extendedMessageOriginal } = msgInfoObj;

  const quoted = extendedMessageOriginal?.quotedMessage;
  const quotedAudio = quoted?.audioMessage || quoted?.ephemeralMessage?.message?.audioMessage;
  const ownAudio = type === "audioMessage";

  if (!quotedAudio && !ownAudio) {
    return sendMessageWTyping(
      from,
      { text: "🎙️ Reply to a voice note or audio message with `-transcribe`, or send audio with `-transcribe` as the caption." },
      { quoted: msg },
    );
  }

  // Reuse the quoted-media pattern from -tomp3: swap the message in place
  // so downloadMediaMessage reads the quoted audio.
  const target = msg;
  if (quotedAudio) {
    target.message = quoted.ephemeralMessage?.message || quoted;
  }

  let buffer;
  try {
    buffer = await downloadMediaMessage(target, "buffer", {});
  } catch (err) {
    console.error("[transcribe] download failed:", err.message);
    return sendMessageWTyping(from, { text: "❌ Could not download that audio." }, { quoted: msg });
  }
  if (!buffer?.length) {
    return sendMessageWTyping(from, { text: "❌ That audio came back empty." }, { quoted: msg });
  }

  let transcript;
  try {
    transcript = await transcribeVoice(buffer);
  } catch (err) {
    console.error("[transcribe] whisper failed:", err.message);
    return sendMessageWTyping(
      from,
      { text: "❌ Transcription failed. The audio may be too long or the service may be down." },
      { quoted: msg },
    );
  }

  if (!transcript) {
    return sendMessageWTyping(from, { text: "🎙️ I could not hear any words in that audio." }, { quoted: msg });
  }

  sendMessageWTyping(from, { text: `🎙️ *Transcription:*\n\n${transcript}` }, { quoted: msg });
};

export default () => ({
  cmd: ["transcribe", "totext", "voicetotext"],
  desc: "Transcribe a voice note or audio message to text. Reply to the audio.",
  usage: "transcribe (reply to a voice note or audio)",
  section: "tools",
  handler,
});
