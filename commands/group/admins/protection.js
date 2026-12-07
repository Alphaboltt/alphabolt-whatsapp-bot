// -protect (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). One command for the
// on/off protection switches: anti-spam, anti-media and single media kinds,
// anti-bot, anti-virus, anti-contact. The bot must be a group admin to
// delete messages. Anti-link and anti-badword have their own commands
// (-antilink, -antibadword) because they also take an action.
import { getGroupData, group } from "../../../db/groupData.js";

const KEYS = {
  antispam: ["isAntiSpamOn", "Anti-spam (8+ messages in 10 seconds get deleted)"],
  antimedia: ["isAntiMediaOn", "Anti-media (all images, videos, audio, stickers, files)"],
  antiimage: ["isAntiImageOn", "Anti-image"],
  antivideo: ["isAntiVideoOn", "Anti-video"],
  antiaudio: ["isAntiAudioOn", "Anti-audio (voice notes included)"],
  antisticker: ["isAntiStickerOn", "Anti-sticker"],
  antibot: ["isAntiBotOn", "Anti-bot (messages sent by other bots)"],
  antivirus: ["isAntiVirusOn", "Anti-virus (dangerous files: .apk, .exe, .bat, ...)"],
  anticontact: ["isAntiContactOn", "Anti-contact (shared contacts)"],
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, botNumber, groupAdmins, prefix } = msgInfoObj;

  const data = await getGroupData(from);
  if (!data) return sendMessageWTyping(from, { text: "No data found in DB for this group" }, { quoted: msg });

  const key = (args[0] || "").toLowerCase();
  const state = (args[1] || "").toLowerCase();

  if (!key || !KEYS[key]) {
    const list = Object.entries(KEYS)
      .map(([k, [field, label]]) => `${data[field] ? "✅" : "❌"} *${k}* — ${label}`)
      .join("\n");
    return sendMessageWTyping(
      from,
      {
        text:
          `🛡️ *Group Protection*\n\n${list}\n\n` +
          `💡 _${prefix}protect <name> on|off_\n` +
          `Links and bad words have their own commands: ${prefix}antilink, ${prefix}antibadword`,
      },
      { quoted: msg },
    );
  }

  if (!["on", "off"].includes(state)) {
    return sendMessageWTyping(
      from,
      { text: `Usage: ${prefix}protect ${key} on | off` },
      { quoted: msg },
    );
  }

  if (state === "on") {
    const isBotAdmin = groupAdmins.includes(botNumber[0]) || groupAdmins.includes(botNumber[1]);
    if (!isBotAdmin) {
      return sendMessageWTyping(
        from,
        { text: "❌ I need to be a group admin to delete messages." },
        { quoted: msg },
      );
    }
  }

  const [field, label] = KEYS[key];
  await group.updateOne({ _id: from }, { $set: { [field]: state === "on" } });
  sendMessageWTyping(
    from,
    { text: `${state === "on" ? "✅" : "❌"} *${key}* (${label}) turned *${state}* for this group.` },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["protect", "protection", "groupprotect"],
  desc: "See or switch group protection: antispam, antimedia, antiimage, antivideo, antiaudio, antisticker, antibot, antivirus, anticontact.",
  usage: "protect | protect <name> on|off",
  section: "admin",
  handler,
});
