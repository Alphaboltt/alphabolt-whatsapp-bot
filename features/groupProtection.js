// Group protection enforcement (Queen-Riam merge, Phase 1, 2026-12-07).
// Ported from Queen-Riam's antilink / antibadword / groupProtection logic,
// rewritten for this bot: state lives in the Groups MongoDB document
// (never JSON files), prefix is "-", and only the bot's own keys/servers
// are involved. Nothing here calls any Queen-Riam service.
//
// Checks, in order: anti-spam, anti-link, anti-badword, anti-media kinds
// (image/video/audio/sticker/contact/document), anti-virus (dangerous
// files), anti-bot (messages sent by other bots).
// Admins, the owner and moderators are always exempt. The bot must be a
// group admin to delete or kick; otherwise the protection is skipped.
import { group } from "../db/groupData.js";
import { extractPhoneNumber } from "../utils/lid.js";

const LINK_RE = /\b(?:https?:\/\/|www\.)\S+|chat\.whatsapp\.com\/\S+|wa\.me\/\S+/i;

const SPAM_WINDOW_MS = 10_000;
const SPAM_LIMIT = 8;
const NOTICE_COOLDOWN_MS = 30_000;
const WARN_LIMIT = 3;

// In-memory only, like Queen-Riam's: a restart clears the buckets.
const spamBuckets = new Map();
const noticeCooldowns = new Map();

// Curated from Queen-Riam's list: hard profanity, slurs and sexual terms.
// Mild / false-positive-prone words from that list (damn, hell, idiot,
// moron, sex, weed, pot, dope, trip, ...) are deliberately left out so
// normal football banter is not deleted. Admins can add/remove words
// per group with -antibadword add/remove.
const DEFAULT_BADWORDS = [
  // profanity
  "fuck", "fucker", "motherfucker", "fck", "fckr", "fcker", "fuk", "fukk", "fcuk", "f*ck",
  "f@ck", "f***er", "shit", "bitch", "btch", "bch", "b!tch", "bastard", "asshole", "a**hole",
  "a$$", "dick", "d!ck", "cock", "cunt", "pussy", "twat", "wanker", "douchebag", "jackass",
  "scumbag", "skank", "slut", "slutty", "whore", "prick", "arse", "bugger", "sod off",
  "blowjob", "handjob", "cumshot", "jizz", "deepthroat", "hentai", "orgasm", "dildo",
  "vibrator", "gangbang", "threesome", "porn", "xxx", "fap", "cum",
  // slurs
  "nigga", "n!gga", "spic", "chink", "cracker", "towelhead", "gook", "kike", "paki",
  "honky", "wetback", "raghead", "jungle bunny", "sand nigger", "beaner",
  "fag", "faggot", "dyke", "tranny", "homo", "sissy", "fairy", "lesbo",
  // drugs
  "heroin", "meth", "crack", "kush", "hash", "bong",
  // Hindi/Urdu abuse (Queen-Riam's list, kept for his groups)
  "gandu", "madarchod", "bhosdike", "bsdk", "bhosda", "lauda", "laude", "betichod",
  "chutiya", "maa ki chut", "behenchod", "behen ki chut", "randi", "chuchi", "lund",
  "lodu", "benchod", "chut", "harami", "haramzada", "kameena", "chodu", "chudai",
  "teri ma ki chut", "teri maa ki", "lund le", "gandu saala", "laude ka baal",
  "madar", "behen ke lode", "chodne", "sala kutta", "randi ki aulad", "gaand mara",
  "chamiya", "chodne wala", "chutiye ke baap", "l0du", "lund69", "tatto ke saudagar",
  "machar ki jhant", "jhant ka baal",
];

const DANGEROUS_EXT_RE =
  /\.(apk|appx|bat|cmd|com|cpl|dll|dmg|exe|jar|js|jse|msi|ps1|scr|sh|vbe|vbs|wsf|wsc|hta)(?:$|\?)/i;
const DANGEROUS_MIME_RE =
  /(?:x-msdownload|x-dosexec|android\.package-archive|java-archive|x-sh|x-bat|x-cmd|x-sql|javascript)/i;

const MEDIA_KINDS = new Set(["contact", "audio", "image", "video", "sticker", "document"]);

// Strip ephemeral / view-once wrappers to reach the real content.
const unwrapContent = (message) => {
  let current = message;
  for (let i = 0; i < 6; i += 1) {
    const nested =
      current?.ephemeralMessage?.message ||
      current?.viewOnceMessage?.message ||
      current?.viewOnceMessageV2?.message ||
      current?.viewOnceMessageV2Extension?.message ||
      current?.documentWithCaptionMessage?.message;
    if (!nested) return current || {};
    current = nested;
  }
  return current || {};
};

const getMessageKind = (msg) => {
  const content = unwrapContent(msg?.message);
  if (content.contactMessage || content.contactsArrayMessage) return "contact";
  if (content.audioMessage) return "audio";
  if (content.imageMessage) return "image";
  if (content.videoMessage) return "video";
  if (content.stickerMessage) return "sticker";
  if (content.documentMessage) return "document";
  return "other";
};

const getText = (msg) => {
  const content = unwrapContent(msg?.message);
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    ""
  );
};

const isBotAdmin = (groupMetadata, botNumber) => {
  const admins = (groupMetadata?.participants || [])
    .filter((p) => p.admin === "admin" || p.admin === "superadmin")
    .flatMap((p) => [p.id, p.phoneNumber, p.lid])
    .filter(Boolean);
  return admins.includes(botNumber?.[0]) || admins.includes(botNumber?.[1]);
};

const looksLikeBotMessage = (msg) => {
  if (msg?.key?.isBot === true || msg?.key?.bot === true) return true;
  const id = String(msg?.key?.id || "");
  return (id.startsWith("3EB0") && id.length === 12) || (id.startsWith("BAAE") && id.length === 16);
};

const isPotentiallyUnsafeFile = (msg) => {
  const content = unwrapContent(msg?.message);
  const doc = content.documentMessage;
  if (!doc) return false;
  const fileName = String(doc.fileName || "");
  const mimeType = String(doc.mimetype || "").toLowerCase();
  return DANGEROUS_EXT_RE.test(fileName) || DANGEROUS_MIME_RE.test(mimeType);
};

const spamDetected = (groupJid, senderJid) => {
  const key = `${groupJid}:${senderJid}`;
  const now = Date.now();
  const cutoff = now - SPAM_WINDOW_MS;
  const recent = (spamBuckets.get(key) || []).filter((t) => t >= cutoff);
  recent.push(now);
  spamBuckets.set(key, recent);
  return recent.length > SPAM_LIMIT;
};

const deleteMessage = async (sendMessageWTyping, from, msg) => {
  try {
    await sendMessageWTyping(from, {
      delete: {
        remoteJid: from,
        fromMe: false,
        id: msg.key.id,
        participant: msg.key.participant,
      },
    });
    return true;
  } catch (err) {
    console.error("[groupProtection] could not delete message:", err.message);
    return false;
  }
};

const sendNotice = async (sendMessageWTyping, from, senderJid, protection, label) => {
  const key = `${from}:${protection}`;
  const now = Date.now();
  if (now - (noticeCooldowns.get(key) || 0) < NOTICE_COOLDOWN_MS) return;
  noticeCooldowns.set(key, now);
  const number = extractPhoneNumber(senderJid);
  const text =
    protection === "antispam"
      ? `⚠️ @${number}, please slow down. Sending too many messages quickly is not allowed here.`
      : protection === "antivirus"
        ? `🛡️ @${number}, potentially unsafe files are not allowed in this group.`
        : `🚫 @${number}, ${label} are not allowed in this group.`;
  try {
    await sendMessageWTyping(from, { text, mentions: [senderJid] });
  } catch (err) {
    console.error("[groupProtection] notice failed:", err.message);
  }
};

// Warn, same 3-strike rule as -warn: third warning removes the member.
const issueWarn = async (sock, sendMessageWTyping, from, senderJid, reason) => {
  try {
    const doc = await group.findOne({ _id: from }, { projection: { memberWarnCount: 1 } });
    const existing = doc?.memberWarnCount?.find((w) => w.member === senderJid);
    const warnCount = (existing?.count || 0) + 1;
    if (existing) {
      await group.updateOne(
        { _id: from, "memberWarnCount.member": senderJid },
        { $inc: { "memberWarnCount.$.count": 1 } },
      );
    } else {
      await group.updateOne(
        { _id: from },
        { $push: { memberWarnCount: { member: senderJid, count: 1 } } },
      );
    }
    const number = extractPhoneNumber(senderJid);
    const bars = "🔴".repeat(warnCount) + "⚪".repeat(Math.max(0, WARN_LIMIT - warnCount));
    if (warnCount >= WARN_LIMIT) {
      await sendMessageWTyping(from, {
        text: `⚠️ *Warning Issued*\n\n@${number}\n${bars} *(${warnCount}/${WARN_LIMIT})*\n\n_${reason}_\n⛔ Warning limit reached — you are being removed.`,
        mentions: [senderJid],
      });
      await sock.groupParticipantsUpdate(from, [senderJid], "remove");
    } else {
      await sendMessageWTyping(from, {
        text: `⚠️ *Warning Issued*\n\n@${number}\n${bars} *(${warnCount}/${WARN_LIMIT})*\n\n_${reason}_`,
        mentions: [senderJid],
      });
    }
  } catch (err) {
    console.error("[groupProtection] warn failed:", err.message);
  }
};

const takeAction = async (ctx, protection, label, action) => {
  const { sock, msg, from, senderJid, sendMessageWTyping } = ctx;
  const deleted = await deleteMessage(sendMessageWTyping, from, msg);
  if (!deleted) return false;
  if (action === "kick") {
    try {
      await sock.groupParticipantsUpdate(from, [senderJid], "remove");
      await sendNotice(sendMessageWTyping, from, senderJid, protection, `${label} — member removed`);
    } catch (err) {
      console.error("[groupProtection] kick failed:", err.message);
    }
  } else if (action === "warn") {
    await issueWarn(sock, sendMessageWTyping, from, senderJid, `${label} are not allowed here.`);
  } else {
    await sendNotice(sendMessageWTyping, from, senderJid, protection, label);
  }
  return true;
};

const containsBadWord = (text, customWords) => {
  const clean = text
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return false;
  const words = new Set([...DEFAULT_BADWORDS, ...(customWords || [])].map((w) => w.toLowerCase()));
  // Exact word match, plus multi-word phrases.
  for (const word of clean.split(" ")) {
    if (word.length >= 2 && words.has(word)) return true;
  }
  for (const bad of words) {
    if (bad.includes(" ") && clean.includes(bad)) return true;
  }
  return false;
};

// Runs on every group message (commands excluded by the caller).
// Returns true when the message was deleted — the caller should then stop
// processing it (no Bolt reply, no chat log, no command).
const enforceGroupProtection = async (ctx) => {
  const { msg, from, groupData, groupMetadata, senderJid, isOwner, isGroupAdmin, isModerator } =
    ctx;
  if (!from?.endsWith("@g.us") || !msg?.message || msg.key?.fromMe) return false;
  if (isOwner || isGroupAdmin || isModerator) return false;
  if (!groupData) return false;
  if (!isBotAdmin(groupMetadata, ctx.botNumber)) return false;

  const kind = getMessageKind(msg);
  const text = getText(msg);

  // Anti-spam: more than 8 messages in 10 seconds.
  if (groupData.isAntiSpamOn && spamDetected(from, senderJid)) {
    return takeAction(ctx, "antispam", "spam", "delete");
  }

  // Anti-bot: messages sent by another bot.
  if (groupData.isAntiBotOn && looksLikeBotMessage(msg)) {
    return takeAction(ctx, "antibot", "automated bot messages", "delete");
  }

  // Anti-virus: dangerous file types.
  if (groupData.isAntiVirusOn && isPotentiallyUnsafeFile(msg)) {
    return takeAction(ctx, "antivirus", "unsafe files", "delete");
  }

  // Anti-media: all media kinds, or one kind at a time.
  if (MEDIA_KINDS.has(kind)) {
    if (groupData.isAntiMediaOn) {
      return takeAction(ctx, "antimedia", `${kind} messages`, "delete");
    }
    const kindFlag = {
      image: "isAntiImageOn",
      video: "isAntiVideoOn",
      audio: "isAntiAudioOn",
      sticker: "isAntiStickerOn",
      contact: "isAntiContactOn",
      document: "isAntiMediaOn",
    }[kind];
    if (kindFlag && groupData[kindFlag]) {
      return takeAction(ctx, `anti${kind}`, `${kind} messages`, "delete");
    }
  }

  // Anti-link: any URL / WhatsApp invite link in text.
  if (groupData.antiLink?.enabled && text && LINK_RE.test(text)) {
    return takeAction(ctx, "antilink", "links", groupData.antiLink.action || "delete");
  }

  // Anti-badword: curated list + per-group custom words.
  if (groupData.antiBadword?.enabled && text && containsBadWord(text, groupData.badwords)) {
    return takeAction(ctx, "antibadword", "bad words", groupData.antiBadword.action || "delete");
  }

  return false;
};

export { enforceGroupProtection, DEFAULT_BADWORDS, LINK_RE, containsBadWord, getMessageKind };
