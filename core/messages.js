import dotenv from "dotenv";
import { isDmChatbotEnabled } from "../features/dmChatbot.js";
import { handleStickerReply } from "../features/stickerReply.js";
import { handlePhotoReply } from "../features/photoReply.js";
import { transcribeVoice } from "../features/boltVoice.js";
import { downloadMediaMessage } from "baileys";
dotenv.config();

import messageQueue from "../queue/messageQueue.js";
import notifyOwner from "../notify/owner.js";
import { escapeHtml } from "../notify/telegram.js";
import { readFileEfficiently } from "../utils/file.js";
import { getGroupMeta, setGroupMeta, delGroupMeta, checkRateLimit } from "../cache/redisCache.js";

const envPrefix = process.env.PREFIX || "-";
import { isModeratorJid, isSudoJid, isOwnerJidResolved } from "../utils/roles.js"; // moderators come from MODERATORS only (see utils/roles.js)
import { getBotPrefix, getBotMode, isAllowedInMode } from "../utils/botSettings.js";
import getGroupAdmins from "../utils/groupAdmins.js";
import { extractPhoneNumber, getPNFromLID, isLID } from "../utils/lid.js";
import { createMembersData, getMemberData, member, migratePNToLID } from "../db/members.js";
import {
  createGroupData,
  getGroupData,
  group,
  migrateGroupMemberPNToLID,
} from "../db/groupData.js";
import {
  commandsPublic,
  commandsMembers,
  commandsAdmins,
  commandsOwners,
  commandsReadyPromise,
  commandsLoaded,
} from "../utils/commandLoader.js";
import { getBotData } from "../db/botData.js";
import { recordCommand } from "../db/cmdStats.js";
import { wasSentByBot } from "./socket.js";
import groupMetaStore from "../cache/groupMetaStore.js";
import { saveChatMessage } from "../utils/chatLogger.js";
import { getRankUp } from "../utils/ranks.js";
import { enforceGroupProtection } from "../features/groupProtection.js";
import { getLang, t } from "../utils/i18n.js";

// Command status reactions: ⏳ while a command runs, ✅ when it finishes,
// ❌ on error; the reaction is removed a few seconds later.
const REACT_LOADING = "⏳";
const REACT_DONE = "✅";
const REACT_ERROR = "❌";
const REACT_CLEAR_MS = 3000;

const reactTo = (sock, msg, emoji) => {
  if (!sock?.user || !msg?.key?.remoteJid || !msg?.key?.id) return;
  sock
    .sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } })
    .catch(() => {});
};
const reactDone = (sock, msg) => {
  reactTo(sock, msg, REACT_DONE);
  setTimeout(() => reactTo(sock, msg, ""), REACT_CLEAR_MS);
};
const reactError = (sock, msg) => {
  reactTo(sock, msg, REACT_ERROR);
  setTimeout(() => reactTo(sock, msg, ""), REACT_CLEAR_MS);
};

// Chatbot auto-reply cooldown per chat, so a busy group cannot flood the bot.
const chatCooldowns = new Map();
const CHAT_COOLDOWN_MS = 4000;

// Short-lived cache for the globally-disabled command list — avoids a Mongo
// round trip on every single command (was previously fetched fresh each time).
let _disabledCache = { list: [], expiresAt: 0 };
const getDisabledGlobally = async () => {
  if (Date.now() < _disabledCache.expiresAt) return _disabledCache.list;
  const botData = await getBotData();
  _disabledCache = { list: botData?.disabledGlobally || [], expiresAt: Date.now() + 30_000 };
  return _disabledCache.list;
};

// These will be used for permission checks
const expandNumbers = (raw) =>
  (raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((n) => [n + "@s.whatsapp.net", n + "@lid"]);
const myNumber = expandNumbers(process.env.MY_NUMBER);
const botNumber = expandNumbers(process.env.BOT_NUMBER);

// Cached tag sticker - loaded once at startup
let _tagStickerBuffer = null;
const getTagSticker = async () => {
  if (!_tagStickerBuffer) {
    _tagStickerBuffer = await readFileEfficiently("./media/tag.webp");
  }
  return _tagStickerBuffer;
};

const getCommand = async (sock, msg, cache) => {
  if (!commandsLoaded) await commandsReadyPromise;
  const startTime = process.hrtime();

  // Stage 5 i18n: the language resolved for this message. Declared here so
  // the catch block below can still use it if dispatch fails midway.
  let resolvedLang = "en";

  try {
    if (!sock || !sock.user) return;
    // Stage 5: the command prefix is runtime-settable (-setprefix). Read
    // the stored prefix (cached in memory, refreshed at most every 60 s),
    // falling back to process.env.PREFIX and then "-". It is always one
    // character, so the slicing below stays correct.
    const prefix = await getBotPrefix().catch(() => envPrefix);
    // Groups with disappearing messages on deliver the real content wrapped in ephemeralMessage;
    // Baileys only unwraps it internally, so without this the type check below drops every message.
    if (msg.message?.ephemeralMessage?.message) msg.message = msg.message.ephemeralMessage.message;
    const messageKeys = Object.keys(msg.message);
    if (messageKeys.length === 0) return;
    if (msg.key.fromMe && !msg.key.remoteJid) return;
    // Self-bot loop guard: never process the bot's own replies as commands.
    if (wasSentByBot(msg.key)) return;

    // On first group send after idle, WA bundles senderKeyDistributionMessage + messageContextInfo
    // alongside the real content type. Pick the first known content type key directly.
    const _contentTypes = new Set([
      "conversation",
      "imageMessage",
      "videoMessage",
      "extendedTextMessage",
      "buttonsResponseMessage",
      "templateButtonReplyMessage",
      "listResponseMessage",
      "stickerMessage",
      "documentMessage",
      "audioMessage",
    ]);

    const sendMessageWTyping = async (to, msgObj, messageOptions) => {
      try {
        if (!to || !msgObj) return;
        if (!sock || !sock.user) return;

        const mediaTypes = ["sticker", "image", "audio", "video", "document"];
        const messageType = Object.keys(msgObj)[0];
        const isGroupChat = to.endsWith("@g.us");

        // WhatsApp rejects DM sends addressed to a raw @lid JID with
        // "not-acceptable" (406) when this device has no session for that
        // LID (common right after a re-pair). Resolve the phone-number JID
        // and send to that instead; the chat still lands in the same thread.
        if (!isGroupChat && isLID(to)) {
          try {
            const pn = await getPNFromLID(sock, to);
            if (pn) to = pn.includes("@") ? pn : `${pn}@s.whatsapp.net`;
          } catch {
            // keep the LID; the send below will surface any real error
          }
        }

        if (mediaTypes.includes(messageType)) {
          if (typeof msgObj[messageType] === "string") {
            try {
              msgObj[messageType] = await readFileEfficiently(msgObj[messageType]);
            } catch (readErr) {
              console.error("❌ Error reading media file:", readErr.message);
              throw readErr;
            }
          }
        }

        const doSend = async () => {
          if (!isGroupChat) {
            sock.presenceSubscribe(to).catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 300));
            sock.sendPresenceUpdate("composing", to).catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 500));
          }

          try {
            const sendOptions = {
              ...messageOptions,
              mediaUploadTimeoutMs: isGroupChat ? 1000 * 60 * 10 : 1000 * 60 * 5,
            };

            await sock.sendMessage(to, msgObj, sendOptions);
          } catch (err) {
            console.error("❌ Error sending message:", err.message);
            // 406 on a group send usually means our cached metadata is stale (bot removed, group
            // locked/changed). Drop every layer so the next send re-fetches the real state.
            if (isGroupChat && err.message === "not-acceptable") {
              cache.del(to + ":groupMetadata");
              groupMetaStore.del(to);
              delGroupMeta(to);
            }
            throw err;
          } finally {
            if (!isGroupChat) {
              sock.sendPresenceUpdate("paused", to).catch(() => {});
            }
          }
        };

        if (isGroupChat) {
          const priority = mediaTypes.includes(messageType) ? 2 : 1;
          messageQueue
            .enqueue(to, doSend, priority)
            .catch((e) => console.error("[queue enqueue error]", e.message));
          return;
        } else {
          await messageQueue.enqueue(to, doSend, 0);
        }
        return;
      } catch (error) {
        console.error("❌ Error in sendMessageWTyping:", error.message);
        throw error;
      }
    };

    const from = msg.key.remoteJid;
    const content = JSON.stringify(msg.message);
    const type = messageKeys.find((k) => _contentTypes.has(k)) ?? messageKeys[0];

    const m = msg.message || {};

    const bodyMap = {
      conversation: m.conversation,
      imageMessage: m.imageMessage?.caption,
      videoMessage: m.videoMessage?.caption,
      extendedTextMessage: m.extendedTextMessage?.text,
      buttonsResponseMessage: m.buttonsResponseMessage?.selectedDisplayText,
      templateButtonReplyMessage: m.templateButtonReplyMessage?.selectedDisplayText,
      listResponseMessage: m.listResponseMessage?.title,
    };

    let body = bodyMap[type] ?? ""; // handles null + undefined
    body = String(body).trim();

    let types = [
      "conversation",
      "imageMessage",
      "videoMessage",
      "extendedTextMessage",
      "buttonsResponseMessage",
      "templateButtonReplyMessage",
      "listResponseMessage",
      "stickerMessage",
      "documentMessage",
      // audioMessage + contacts are in the list so group protection
      // (anti-audio, anti-contact) can see them; they still never dispatch
      // as commands (see the !isCmd return below).
      "audioMessage",
      "contactMessage",
      "contactsArrayMessage",
    ];

    const extendedMessageOriginal =
      type === "extendedTextMessage" ? msg.message.extendedTextMessage.contextInfo : null;
    // console.log("extendedMessageOriginal:", JSON.stringify(extendedMessageOriginal, null, 2));

    if (!types.includes(type)) return;

    if (type == "buttonsResponseMessage") {
      if (msg.message.buttonsResponseMessage.selectedButtonId == "bolt")
        body = body.startsWith(prefix) ? body : prefix + body;
    } else if (type == "templateButtonReplyMessage") {
      body = body.startsWith(prefix) ? body : prefix + body;
    } else if (type == "listResponseMessage") {
      if (msg.message.listResponseMessage.singleSelectReply.selectedRowId == "bolt")
        body = body.startsWith(prefix) ? body : prefix + body;
    }

    if (body[prefix.length] == " ") body = body[0] + body.slice(prefix.length + 1);
    // "-" alone, "--", "-_-", "- " etc. are plain chat, not commands: need a letter/digit right after the prefix
    const isCmd = body.startsWith(prefix) && /^[a-z0-9]/i.test(body.slice(prefix.length));
    const evv = body
      .trim()
      .split(/ +/)
      .slice(isCmd ? 1 : 0)
      .join(" ");
    const command = body.slice(prefix.length).trim().split(/ +/).shift().toLowerCase();
    const args = body.trim().split(/ +/).slice(1);
    //-------------------------------------------------------------------------------------------------------------//
    const isGroup = from.endsWith("@g.us");
    const senderJid = isGroup ? msg.key.participant : msg.key.remoteJid;
    const senderJidAlt = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;
    // Self-bot mode: bot-sent messages are already filtered by wasSentByBot above,
    // so any remaining fromMe message was sent by the owner from their phone.
    const isOwner =
      msg.key.fromMe === true ||
      (await isOwnerJidResolved(sock, senderJid, senderJidAlt).catch(() => false));
    // Stage 5 sudo: trusted helpers pass the owner gate, the same as the
    // owner. Sudo grants no group-admin rights. Fail-open to false.
    const isSudo = await isSudoJid(senderJid, senderJidAlt).catch(() => false);
    const isOwnerOrSudo = isOwner || isSudo;
    if (!senderJid || !senderJid.includes("@")) return;

    // Stage 5 i18n: resolve the language once per message (group setting
    // first, then the sender's own). Fail-open to "en" on any error; a
    // language failure must never break dispatch.
    try {
      resolvedLang = await getLang(from, senderJid);
    } catch {
      resolvedLang = "en";
    }

    // Migrate the old @s.whatsapp.net member doc to the new @lid one, learned
    // from Baileys 7's participantAlt (group) / remoteJidAlt (dm) on this message.
    if (senderJidAlt && isLID(senderJid)) {
      await migratePNToLID(senderJid, senderJidAlt);
      if (isGroup) await migrateGroupMemberPNToLID(from, senderJid, senderJidAlt);
    }

    const updateId = msg.key.fromMe ? botNumber[0] : senderJid;
    const updateName = msg.key.fromMe ? sock.user.name : msg.pushName;

    // Determine media type field for counting
    const mediaTypeField =
      type === "conversation" || type === "extendedTextMessage"
        ? "texttotal"
        : type === "imageMessage"
          ? "imagetotal"
          : type === "videoMessage"
            ? "videototal"
            : type === "stickerMessage"
              ? "stickertotal"
              : type === "documentMessage"
                ? "pdftotal"
                : null;

    if (mediaTypeField) {
      try {
        await Promise.all([
          member.findOneAndUpdate(
            { _id: updateId },
            {
              $inc: { totalmsg: 1, [mediaTypeField]: 1 },
              $set: { username: updateName },
              $setOnInsert: { isBlock: false, dmLimit: 99999, warning: [] },
            },
            { returnDocument: "after", upsert: true },
          ),
          createMembersData(updateId, updateName),
        ]);
      } catch (e) {
        console.error("[member update error]", e.message);
      }

      if (isGroup) {
        setImmediate(async () => {
          try {
            const snapId = updateId;
            const updated = await group.findOneAndUpdate(
              { _id: from, "members.id": updateId },
              {
                $inc: { "members.$.count": 1, [`members.$.${mediaTypeField}`]: 1 },
                $set: { "members.$.name": updateName },
              },
              { returnDocument: "after" },
            );

            if (!updated) {
              const newMember = {
                id: updateId,
                name: updateName,
                count: 1,
                texttotal: 0,
                imagetotal: 0,
                videototal: 0,
                stickertotal: 0,
                pdftotal: 0,
              };
              newMember[mediaTypeField] = 1;
              // Push only if nobody else did meanwhile: two first messages arriving together used to
              // each push an entry, splitting that member's counts across duplicates.
              const pushed = await group.updateOne(
                { _id: from, "members.id": { $ne: updateId } },
                { $push: { members: newMember } },
              );
              if (pushed.matchedCount === 0) {
                await group.updateOne(
                  { _id: from, "members.id": updateId },
                  { $inc: { "members.$.count": 1, [`members.$.${mediaTypeField}`]: 1 } },
                );
              }
            } else {
              // Check rank-up using per-group count
              const memberEntry = updated.members?.find((m) => m.id === snapId);
              const grpCount = memberEntry?.count || 0;
              const rankUp = getRankUp(grpCount);
              if (rankUp) {
                const grpCheck = await group.findOne(
                  { _id: from },
                  { projection: { isRankNotifOn: 1 } },
                );
                if (grpCheck?.isRankNotifOn) {
                  const text = rankUp.congrats
                    ? `🎉 @${snapId.split("@")[0]} completed *${grpCount.toLocaleString()}* messages in this group! 💎`
                    : `🎉 *Rank Up!*\n${rankUp.emoji} *${rankUp.name}*\n@${snapId.split("@")[0]} just hit *${grpCount.toLocaleString()}* messages in this group! 🚀`;
                  await sendMessageWTyping(from, { text, mentions: [snapId] });
                }
              }
            }
            await group.updateOne({ _id: from }, { $inc: { totalMsgCount: 1 } });
          } catch (e) {
            console.error("[group member update error]", e.message);
          }
        });
      }
    }

    // Bolt sticker replies: when the chatbot is ON, Bolt reads the
    // emotion in a sticker and reacts to it. Same cooldown as text chat.
    // Group stickers follow the same tag-only rule as text (owner's rule,
    // 2026-12-05): @mention the bot or reply to its message, else silence.
    if (!isCmd && type == "stickerMessage" && !msg.key.fromMe) {
      const stickerBotJids = [sock.user?.id, sock.user?.lid]
        .filter(Boolean)
        .map((j) => `${j.split(":")[0].split("@")[0]}@${j.includes("@lid") ? "lid" : "s.whatsapp.net"}`);
      const sCtx = msg.message?.stickerMessage?.contextInfo;
      const stickerTagged =
        !isGroup ||
        (sCtx &&
          ((sCtx.mentionedJid || []).some((j) => stickerBotJids.includes(j)) ||
            (sCtx.participant && stickerBotJids.includes(sCtx.participant))));
      const stickerChatOn = isGroup
        ? stickerTagged && (isOwner || Boolean((await getGroupData(from).catch(() => null))?.isChatBotOn))
        : isOwner && (await isDmChatbotEnabled().catch(() => false));
      if (stickerChatOn) {
        const now = Date.now();
        if (now - (chatCooldowns.get(from) || 0) >= CHAT_COOLDOWN_MS) {
          chatCooldowns.set(from, now);
          handleStickerReply(sock, msg, from, sendMessageWTyping).catch((e) =>
            console.error("[stickerReply error]", e.message),
          );
        }
      }
    }

    // Bolt photo replies: tagged photos in bolt-on groups get a reaction.
    // Tag = @mention in caption context, reply to bot, or caption starting
    // with "bolt". Same cooldown as text chat.
    if (!isCmd && type == "imageMessage" && !msg.key.fromMe && isGroup) {
      const pBotJids = [sock.user?.id, sock.user?.lid]
        .filter(Boolean)
        .map((j) => `${j.split(":")[0].split("@")[0]}@${j.includes("@lid") ? "lid" : "s.whatsapp.net"}`);
      const pCtx = msg.message?.imageMessage?.contextInfo;
      const pCaption = msg.message?.imageMessage?.caption || "";
      const photoTagged =
        /^bolt\b/i.test(pCaption.trim()) ||
        (pCtx &&
          ((pCtx.mentionedJid || []).some((j) => pBotJids.includes(j)) ||
            (pCtx.participant && pBotJids.includes(pCtx.participant))));
      if (photoTagged && (isOwner || (await getGroupData(from).catch(() => null))?.isChatBotOn)) {
        const now = Date.now();
        if (now - (chatCooldowns.get(from) || 0) >= CHAT_COOLDOWN_MS) {
          chatCooldowns.set(from, now);
          handlePhotoReply(sock, msg, from, sendMessageWTyping).catch((e) =>
            console.error("[photoReply error]", e.message),
          );
        }
      }
    }

    // Bolt voice notes in: a voice note replying to the bot (or from the
    // owner in DM when DM chat is on) gets transcribed, Bolt answers in
    // text and voice. Untagged group voice notes stay ignored (tag rule).
    if (!isCmd && type == "audioMessage" && msg.message?.audioMessage?.ptt && !msg.key.fromMe) {
      const vBotJids = [sock.user?.id, sock.user?.lid]
        .filter(Boolean)
        .map((j) => `${j.split(":")[0].split("@")[0]}@${j.includes("@lid") ? "lid" : "s.whatsapp.net"}`);
      const vCtx = msg.message?.audioMessage?.contextInfo;
      const voiceTagged =
        !isGroup ||
        (vCtx?.participant && vBotJids.includes(vCtx.participant));
      const voiceChatOn = isGroup
        ? voiceTagged && (isOwner || (await getGroupData(from).catch(() => null))?.isChatBotOn)
        : isOwner && (await isDmChatbotEnabled().catch(() => false));
      if (voiceChatOn) {
        const now = Date.now();
        if (now - (chatCooldowns.get(from) || 0) >= CHAT_COOLDOWN_MS) {
          chatCooldowns.set(from, now);
          (async () => {
            try {
              const audio = await downloadMediaMessage(msg, "buffer", {});
              if (!audio?.length) return;
              const transcript = await transcribeVoice(audio);
              if (!transcript) return;
              commandsPublic["bolt"](sock, msg, from, args, {
                sendMessageWTyping,
                command: "bolt",
                updateName:
                  updateName == "" || updateName == null || updateName == undefined
                    ? senderData?.username
                    : updateName,
                updateId,
                senderJid,
                groupMetadata: "",
                groupAdmins: "",
                isGroup,
                evv: transcript,
                isOwner,
                voiceReply: true,
              });
            } catch (e) {
              console.error("[boltVoice error]", e.message);
            }
          })();
        }
      }
    }

    // (Non-command sticker/document messages return early below, after the
    // group protection hook, so anti-sticker / anti-virus can still act.)
    //-------------------------------------------------------------------------------------------------------------//

    let groupMetadata = "";
    let groupData = "";
    if (isGroup) {
      // NodeCache first (no network), then Redis, then live fetch
      groupMetadata = cache.get(from + ":groupMetadata") || (await getGroupMeta(from));
      if (groupMetadata) groupMetaStore.set(from, groupMetadata);
      if (!groupMetadata) {
        try {
          // Commands need real admin data (empty list => false "bot is not admin"), so wait longer for them
          groupMetadata = await Promise.race([
            sock.groupMetadata(from),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("Group metadata fetch timeout")),
                isCmd ? 10000 : 2000,
              ),
            ),
          ]);
          groupMetaStore.set(from, groupMetadata);
          setGroupMeta(from, groupMetadata); // Redis (async, non-blocking)
          cache.set(from + ":groupMetadata", groupMetadata, 60 * 60); // NodeCache fallback
          createGroupData(from, groupMetadata).catch((e) =>
            console.error("[createGroupData error]", e.message),
          );
        } catch (e) {
          console.error("Group metadata fetch failed:", e.message);
          // Not cached, so the next message retries. Commands bail instead of guessing admin status.
          if (isCmd) return;
          groupMetadata = { participants: [] };
        }
      }
    }
    if (msg.message.extendedTextMessage) {
      const rawMentioned = msg.message.extendedTextMessage.contextInfo?.mentionedJid;
      const mentioned = Array.isArray(rawMentioned)
        ? rawMentioned
        : rawMentioned
          ? [rawMentioned]
          : [];
      if (mentioned.includes(botNumber[0]) || mentioned.includes(botNumber[1])) {
        try {
          const stickerBuffer = await getTagSticker();
          sendMessageWTyping(from, { sticker: stickerBuffer }, { quoted: msg });
        } catch (err) {
          console.error("Failed to send tag sticker:", err.message);
        }
      }
    }
    if (senderJid !== updateId) {
      createMembersData(senderJid, msg.pushName);
    }
    // Parallelize member and group data fetch, but don't block main thread
    let senderData = null;
    let groupDataFetched = null;
    try {
      [senderData, groupDataFetched] = await Promise.all([
        getMemberData(senderJid),
        isGroup ? getGroupData(from) : Promise.resolve(""),
      ]);
    } catch {
      senderData = null;
      groupDataFetched = null;
    }
    if (isGroup) groupData = groupDataFetched;
    if (isGroup && type == "imageMessage" && groupData?.isAutoStickerOn && !senderData?.isBlock) {
      // Only images sent WITHOUT a caption. A caption-less image has caption === null in this Baileys
      // version (was `== ""`, which is false for null, so auto sticker never triggered).
      if (!msg.message.imageMessage.caption) {
        commandsPublic["sticker"](sock, msg, from, args, {
          senderJid,
          type,
          content,
          isGroup,
          sendMessageWTyping,
          evv,
        }).catch((e) => console.error("[autosticker error]", e.message));
      }
    }
    //-------------------------------------------------------------------------------------------------------------//
    if (senderData?.isBlock && !isOwner) return;
    // Group protection (Queen-Riam merge, Phase 1): anti-link, anti-badword,
    // anti-spam, anti-media, anti-virus, anti-bot. Runs on group messages
    // only, never on commands, and never on admins / owner / moderators.
    // If it deletes the message, stop processing it entirely.
    if (isGroup && !isCmd && groupData) {
      const handled = await enforceGroupProtection({
        sock,
        msg,
        from,
        groupData,
        groupMetadata,
        senderJid,
        isOwner,
        isGroupAdmin: getGroupAdmins(groupMetadata?.participants)?.includes(senderJid) || false,
        isModerator: await isModeratorJid(sock, senderJid, senderJidAlt).catch(() => false),
        sendMessageWTyping,
        botNumber,
      }).catch((e) => {
        console.error("[groupProtection error]", e.message);
        return false;
      });
      if (handled) return;
    }
    // Return early for non-command sticker and document messages (no further processing needed)
    if (!isCmd && (type == "stickerMessage" || type == "documentMessage")) return;
    // Log text messages to chat history for gemini summarization.
    // Only in groups where the bot is switched on (it used to log every group, even ones that never opted in),
    // and only after the blocked-user check.
    // Skip: commands (prefix), bolt triggers, bot's own messages
    const isBoltTrigger = body.trim().split(" ")[0].toLowerCase() === "bolt";
    if (
      isGroup &&
      groupData?.isBotOn &&
      body &&
      !isCmd &&
      !isBoltTrigger &&
      !msg.key.fromMe &&
      (type === "conversation" || type === "extendedTextMessage")
    ) {
      setImmediate(async () => {
        try {
          let replyTo = null;
          const ctx = msg.message?.extendedTextMessage?.contextInfo;
          if (ctx?.quotedMessage) {
            const qText =
              ctx.quotedMessage.conversation || ctx.quotedMessage.extendedTextMessage?.text || "";
            const qSender = ctx.participant || "";
            let qName = "";
            if (qSender) {
              const qMember = await getMemberData(qSender).catch(() => null);
              qName = qMember?.username || "";
            }
            replyTo = { sender: qSender, senderName: qName, text: qText };
          }
          let mentions = [];
          const mentionedJids = ctx?.mentionedJid || [];
          if (mentionedJids.length > 0) {
            mentions = await Promise.all(
              mentionedJids.map(async (jid) => {
                const memberData = await getMemberData(jid).catch(() => null);
                return { jid, name: memberData?.username || jid.split("@")[0] };
              }),
            );
          }
          await saveChatMessage(
            from,
            senderJid,
            updateName || msg.pushName || "",
            body,
            replyTo,
            mentions,
          );
        } catch (e) {
          console.error("[chatLogger error]", e.message);
        }
      });
    }
    const groupAdmins = isGroup ? getGroupAdmins(groupMetadata.participants) : "";
    const isGroupAdmin = groupAdmins?.includes(senderJid) || false;

    //--------------------------------------------CHAT-BOT-FEATURE------------------------------------------------//
    // When the chatbot is ON in a group, Bolt replies ONLY when tagged:
    // an @mention of the bot, a reply to one of the bot's messages, or the
    // "bolt" trigger word. Untagged group messages get no reply (owner's
    // rule, 2026-12-05). In DM it auto-replies to the owner only.
    // Prefixed commands are never treated as chat. A short per-chat cooldown
    // keeps busy groups from flooding the bot.
    const botJids = [sock.user?.id, sock.user?.lid]
      .filter(Boolean)
      .map((j) => `${j.split(":")[0].split("@")[0]}@${j.includes("@lid") ? "lid" : "s.whatsapp.net"}`);
    const taggedForBot = (() => {
      if (/^bolt\b/i.test(body.trim())) return true;
      const ctx =
        msg.message?.extendedTextMessage?.contextInfo ||
        msg.message?.stickerMessage?.contextInfo ||
        msg.message?.imageMessage?.contextInfo;
      if (!ctx) return false;
      const mentioned = ctx.mentionedJid || [];
      if (mentioned.some((j) => botJids.includes(j))) return true;
      if (ctx.participant && botJids.includes(ctx.participant)) return true;
      return false;
    })();
    const isChatBotOn = groupData ? groupData.isChatBotOn : false;
    const isChatText =
      (type == "conversation" || type == "extendedTextMessage") &&
      !isCmd &&
      /[\p{L}\p{N}]/u.test(body); // skip emoji/punctuation-only messages
    const dmChatOn = !isGroup && isOwner ? await isDmChatbotEnabled() : false;
    if (isChatText && ((isGroup && (isChatBotOn || isOwner) && taggedForBot) || dmChatOn)) {
      const now = Date.now();
      if (isOwner || now - (chatCooldowns.get(from) || 0) >= CHAT_COOLDOWN_MS) {
        chatCooldowns.set(from, now);
        // "bolt hello" still works; drop the trigger word from the prompt.
        const chatText = body.replace(/^bolt\b[ ,:]*/i, "").trim() || body;
        commandsPublic["bolt"](sock, msg, from, args, {
          sendMessageWTyping,
          command: "bolt",
          updateName:
            updateName == "" || updateName == null || updateName == undefined
              ? senderData?.username
              : updateName,
          updateId,
          senderJid,
          groupMetadata,
          groupAdmins,
          isGroup,
          evv: chatText,
          isOwner,
        });
      }
    }
    //---------------------------------------------------NO-CMD----------------------------------------------------//
    if (!isCmd) return;
    //-------------------------------------------------------------------------------------------------------------//
    // Rate limit: 3 calls per 5s per user per command. Owners and moderators
    // are exempt, so the owner can never be locked out of their own bot.
    // Runs before command lookup; unknown commands are rate-limited too.
    if (!isOwner && !(await isModeratorJid(sock, senderJid, senderJidAlt))) {
      const allowed = await checkRateLimit(senderJid, command);
      if (!allowed) {
        console.log("Rate limit exceeded for", senderJid, "command:", command);
        return;
      }
    }
    const isKnown = !!(
      commandsPublic[command] ||
      commandsMembers[command] ||
      commandsAdmins[command] ||
      commandsOwners[command]
    );
    // Unknown words after the prefix ("- yes", "-5") are usually normal chat: stay silent unless it looks like a typo
    sock.readMessages([msg.key]).catch(() => {});

    const msgInfoObj = {
      prefix,
      type,
      content,
      evv,
      command,
      isGroup,
      senderJid,
      senderJidAlt,
      lang: resolvedLang,
      groupMetadata,
      groupAdmins,
      isGroupAdmin,
      botNumber,
      sendMessageWTyping,
      notifyOwner,
      updateName,
      updateId,
      isOwner: isOwnerOrSudo,
      // Strict owner (owner numbers in MY_NUMBER only, no sudo): used by
      // the game-start gate (utils/gameGate.js) — only Alphabolt starts games.
      isStrictOwner: isOwner,
      isSudo,
      startTime,
      extendedMessageOriginal,
      cache,
    };
    const displayFrom = senderJid.endsWith("@s.whatsapp.net")
      ? extractPhoneNumber(senderJid)
      : extractPhoneNumber((await Promise.resolve(getPNFromLID(sock, senderJid))) || senderJid);
    console.log(
      "[COMMAND]",
      command,
      "[FROM]",
      displayFrom,
      "[name]",
      msg.pushName,
      "[IN]",
      isGroup ? groupMetadata.subject : "Directs",
    );
    if (command != "") {
      const globallyDisabled = await getDisabledGlobally();
      if (!isOwner && globallyDisabled.includes(command)) {
        return sendMessageWTyping(
          from,
          { text: `🚫 ${t("common.globallyDisabled", resolvedLang)}` },
          { quoted: msg },
        );
      }
    }
    if (isGroup) {
      let resBotOn = groupData ? await groupData.isBotOn : false;
      if (
        !isOwner &&
        isKnown &&
        resBotOn == false &&
        !(command.startsWith("group") || command.startsWith("dev") || command === "toggle")
      ) {
        return sendMessageWTyping(from, {
          text: "```" + t("common.botOff", resolvedLang, { prefix }) + "```",
        });
      }
      let blockCommandsInDB = groupData?.cmdBlocked ?? [];
      if (command != "") {
        if (!isOwner && blockCommandsInDB.includes(command)) {
          return sendMessageWTyping(
            from,
            { text: t("common.commandBlocked", resolvedLang) },
            { quoted: msg },
          );
        }
      }
    }
    // Stage 5 private mode: only the owner and sudo users may run
    // commands. This runs after the globally-disabled, bot-off and
    // per-group blocked checks above, so those still take precedence.
    // Moderators pass the owner gate elsewhere, so they pass here too.
    const botMode = await getBotMode().catch(() => "public");
    const isModerator = await isModeratorJid(sock, senderJid, senderJidAlt).catch(() => false);
    if (!isAllowedInMode(botMode, isOwnerOrSudo || isModerator)) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.modePrivateRefusal",
            resolvedLang,
            {},
            "This bot is in private mode. Only the owner can use commands.",
          ),
        },
        { quoted: msg },
      );
    }
    // Track command usage for admin dashboard
    const { pushActivity, cmdUsage } = await import("../notify/adminEvents.js");
    if (
      commandsPublic[command] ||
      commandsMembers[command] ||
      commandsAdmins[command] ||
      commandsOwners[command]
    ) {
      cmdUsage.set(command, (cmdUsage.get(command) || 0) + 1);
      recordCommand(command, isGroup ? from : null);
      pushActivity("command_used", {
        cmd: command,
        from: senderJid,
        name: msg.pushName || senderJid.split("@")[0],
        group: isGroup ? groupMetadata?.subject || "Group" : "DM",
      });
    }
    reactTo(sock, msg, REACT_LOADING);
    if (commandsPublic[command]) {
      const t0 = Date.now();
      const result = await commandsPublic[command](sock, msg, from, args, msgInfoObj);
      const t1 = Date.now();
      console.log(`[PROFILE] Command '${command}' (public) took ${t1 - t0}ms`);
      reactDone(sock, msg);
      return result;
    } else if (commandsMembers[command]) {
      const t0 = Date.now();
      let result;
      if (isGroup || msg.key.fromMe) {
        result = await commandsMembers[command](sock, msg, from, args, msgInfoObj);
      } else {
        result = await sendMessageWTyping(
          from,
          { text: "```❎ " + t("common.useInGroupOnly", resolvedLang) + "```" },
          { quoted: msg },
        );
      }
      const t1 = Date.now();
      console.log(`[PROFILE] Command '${command}' (members) took ${t1 - t0}ms`);
      reactDone(sock, msg);
      return result;
    } else if (commandsAdmins[command]) {
      const t0 = Date.now();
      let result;
      if (!isGroup) {
        result = await sendMessageWTyping(
          from,
          { text: "```❎ " + t("common.useInGroupOnly", resolvedLang) + "```" },
          { quoted: msg },
        );
      } else if (
        isGroupAdmin ||
        isOwner ||
        (await isModeratorJid(sock, senderJid, senderJidAlt))
      ) {
        result = await commandsAdmins[command](sock, msg, from, args, msgInfoObj);
      } else {
        result = await sendMessageWTyping(
          from,
          { text: "```🤭 " + t("common.onlyAdmin", resolvedLang) + "```" },
          { quoted: msg },
        );
      }
      const t1 = Date.now();
      console.log(`[PROFILE] Command '${command}' (admins) took ${t1 - t0}ms`);
      reactDone(sock, msg);
      return result;
    } else if (commandsOwners[command]) {
      const t0 = Date.now();
      let result;
      if (isOwnerOrSudo || (await isModeratorJid(sock, senderJid, senderJidAlt))) {
        result = await commandsOwners[command](sock, msg, from, args, msgInfoObj);
      } else {
        result = await sendMessageWTyping(
          from,
          { text: "```🤭 " + t("common.onlyOwner", resolvedLang) + "```" },
          { quoted: msg },
        );
      }
      const t1 = Date.now();
      console.log(`[PROFILE] Command '${command}' (owners) took ${t1 - t0}ms`);
      reactDone(sock, msg);
      return result;
    } else {
      const allCmds = [
        ...Object.keys(commandsPublic),
        ...Object.keys(commandsMembers),
        ...Object.keys(commandsAdmins),
        ...Object.keys(commandsOwners),
      ];
      const lev = (a, b) => {
        const dp = Array.from({ length: a.length + 1 }, (_, i) =>
          Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
        );
        for (let i = 1; i <= a.length; i++)
          for (let j = 1; j <= b.length; j++)
            dp[i][j] =
              a[i - 1] === b[j - 1]
                ? dp[i - 1][j - 1]
                : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
        return dp[a.length][b.length];
      };
      let best = null,
        bestDist = Infinity;
      for (const c of allCmds) {
        const d = lev(command, c);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      const threshold = command.length > 4 ? 2 : 1; // short words ("no", "yes") are chat, only suggest near-misses
      if (best && bestDist <= threshold) {
        return sendMessageWTyping(
          from,
          { text: t("common.didYouMean", resolvedLang, { command: `${prefix}${best}` }) },
          { quoted: msg },
        );
      }
      return; // not a command and not a close typo: ignore
    }
  } catch (error) {
    reactError(sock, msg);
    console.error("❌ Error processing message:", error.message);
    console.error("📍 Error stack:", error.stack);
    console.error(
      "📝 Message details:",
      JSON.stringify(
        {
          from: msg?.key?.remoteJid,
          id: msg?.key?.id,
          fromMe: msg?.key?.fromMe,
          messageType: Object.keys(msg?.message || {})[0],
        },
        null,
        2,
      ),
    );
    if (sock?.user && msg?.key?.remoteJid) {
      setTimeout(() => {
        sock
          .sendMessage(
            msg.key.remoteJid,
            {
              text: "❌ " + t("common.error", resolvedLang),
            },
            { quoted: msg },
          )
          .catch(() => {});
      }, 1000);
    }
  }
};

export default getCommand;
