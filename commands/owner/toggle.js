import { getGroupData, group } from "../../db/groupData.js";

const FEATURES = {
  bot: ["isBotOn", "Bot replies in this group"],
  bolt: ["isChatBotOn", "Bolt AI chat"],
  boltvoice: ["isBoltVoiceOn", "Bolt replies with voice notes too"],
  img: ["isImgOn", "Image search"],
  autosticker: ["isAutoStickerOn", "Auto sticker from images"],
  ranknotif: ["isRankNotifOn", "Rank-up notifications"],
  only91: ["is91Only", "Only +91 numbers can join"],
  livescore: ["isLiveScoreOn", "Live football score updates (top 5 leagues)"],
  news: ["isNewsOn", "Automated football news (Vetland, Fabrizio Romano, David Ornstein on Telegram only)"],
  unitednews: ["isUnitedNewsOn", "Manchester United only news (match, lineup, goals; @manchester, @manchester_utdffc + Fabrizio/Ornstein/Vetland filtered to United, goal videos from @Futbol_Goals_Highlights)"],
  antispam: ["isAntiSpamOn", "Anti-spam (8+ messages in 10 seconds get deleted)"],
  antimedia: ["isAntiMediaOn", "Anti-media (all images, videos, audio, stickers, files)"],
  antiimage: ["isAntiImageOn", "Anti-image"],
  antivideo: ["isAntiVideoOn", "Anti-video"],
  antiaudio: ["isAntiAudioOn", "Anti-audio (voice notes included)"],
  antisticker: ["isAntiStickerOn", "Anti-sticker"],
  antibot: ["isAntiBotOn", "Anti-bot (messages sent by other bots)"],
  antivirus: ["isAntiVirusOn", "Anti-virus (dangerous files: .apk, .exe, .bat, ...)"],
  anticontact: ["isAntiContactOn", "Anti-contact (shared contacts)"],
  antidelete: ["isAntiDeleteOn", "Anti-delete (re-post deleted messages in this group)"],
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup } = msgInfoObj;
  if (!isGroup) return sendMessageWTyping(from, { text: "Use In Group Only!" }, { quoted: msg });

  const data = await getGroupData(from);
  if (!data)
    return sendMessageWTyping(
      from,
      { text: "No data found in DB for this group" },
      { quoted: msg },
    );

  const feature = FEATURES[args[0]?.toLowerCase()];
  const state = args[1]?.toLowerCase();

  if (!feature || !["on", "off"].includes(state)) {
    const list = Object.entries(FEATURES)
      .map(([k, [field, label]]) => `${data[field] ? "✅" : "❌"} *${k}* — ${label}`)
      .join("\n");
    return sendMessageWTyping(
      from,
      { text: `⚙️ *Group Features*\n\n${list}\n\n💡 _toggle <feature> on|off_` },
      { quoted: msg },
    );
  }

  await group.updateOne({ _id: from }, { $set: { [feature[0]]: state === "on" } });
  sendMessageWTyping(
    from,
    {
      text: `${state === "on" ? "✅" : "❌"} *${args[0].toLowerCase()}* turned *${state}* for this group.`,
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["toggle", "features"],
  desc: "See or switch this group's features (bot, bolt, img, autosticker, ranknotif, only91, livescore, news, antispam, antimedia, antiimage, antivideo, antiaudio, antisticker, antibot, antivirus, anticontact, antidelete).",
  usage: "toggle | toggle <feature> on|off",
  handler,
});
