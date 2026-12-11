// Owner-only view-once reveal (owner-requested, 2026-12-08).
// Reply to a view-once image or video with -vv and the bot re-sends it
// as normal media in the same chat. The quoted message is tried first;
// when WhatsApp does not expose downloadable media in the quote, the
// recent-message cache in features/viewOnce.js is checked by stanza id.
import { downloadMediaMessage } from "baileys";
import {
  unwrapMessage,
  isViewOnceMedia,
  viewOnceKind,
  getCachedViewOnce,
  getCachedViewOnceEntry,
} from "../../features/viewOnce.js";

// Both of the owner's numbers live in MY_NUMBER (comma separated).
export const isOwnerSender = (msg, msgInfoObj) => {
  if (msg?.key?.fromMe || msgInfoObj?.isOwner) return true;
  const ownerNumbers = (process.env.MY_NUMBER || "")
    .split(",")
    .map((n) => n.replace(/\D/g, ""))
    .filter(Boolean);
  const candidates = [
    msgInfoObj?.senderJid,
    msgInfoObj?.senderJidAlt,
    msg?.key?.participant,
    msg?.key?.participantAlt,
    msg?.key?.remoteJid,
    msg?.key?.remoteJidAlt,
  ]
    .filter(Boolean)
    .map((jid) => String(jid).split("@")[0].split(":")[0].replace(/\D/g, ""));
  return candidates.some((n) => n && ownerNumbers.includes(n));
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!isOwnerSender(msg, msgInfoObj)) {
    return reply("```🤭 This command is for my owner only.```");
  }

  const ctx =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo;
  const quoted = ctx?.quotedMessage;

  if (!quoted) {
    return reply(
      `❌ Reply to a view-once image or video with *${prefix}vv* to reveal it.`,
    );
  }

  // Prefer the cached original (it carries the full media keys); fall
  // back to the quoted content when it is view-once media itself.
  const cached = getCachedViewOnce(ctx?.stanzaId);
  let mediaMsg = null;
  let kind = null;
  if (cached && isViewOnceMedia(cached.message)) {
    mediaMsg = { ...cached, message: unwrapMessage(cached.message) };
    kind = viewOnceKind(cached.message);
  } else if (isViewOnceMedia(quoted)) {
    mediaMsg = { ...msg, message: unwrapMessage(quoted) };
    kind = viewOnceKind(quoted);
  }

  if (!mediaMsg || !kind) {
    return reply(
      `❌ That is not a view-once image or video. Reply to one with *${prefix}vv* (it must be recent, the bot only remembers the last 10 minutes).`,
    );
  }

  try {
    const entry = getCachedViewOnceEntry(ctx?.stanzaId);
    const buffer =
      entry?.buffer ||
      (await downloadMediaMessage(mediaMsg, "buffer", {}, {
        reuploadRequest: sock.updateMediaMessage,
      }));
    if (!buffer?.length) throw new Error("empty media");
    const caption = "👁️ View-once revealed.";
    return sendMessageWTyping(
      from,
      kind === "image" ? { image: buffer, caption } : { video: buffer, caption },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[vv] failed:", err.message);
    return reply(
      "❌ Could not download that view-once media. It may have expired or already been opened.",
    );
  }
};

export default () => ({
  cmd: ["vv", "viewonce"],
  desc: "Owner only: reply to a view-once image or video to reveal it as normal media.",
  usage: "vv (reply to a view-once message)",
  section: "owner",
  handler,
});
