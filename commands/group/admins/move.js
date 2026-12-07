import { isPrivileged } from "../../../utils/roles.js";
import { t } from "../../../utils/i18n.js";

const extractInviteCode = (text) => {
  const m = String(text || "").match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
  return m ? m[1] : null;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { groupAdmins, sendMessageWTyping, groupMetadata, botNumber, extendedMessageOriginal } =
    msgInfoObj;
  const lang = msgInfoObj.lang || "en";

  if (!botNumber?.some((n) => groupAdmins?.includes(n))) {
    return sendMessageWTyping(
      from,
      { text: t("stage5.groups.notBotAdmin", lang, {}, "The bot is not an admin here.") },
      { quoted: msg },
    );
  }

  const taggedJid =
    extendedMessageOriginal?.participant || extendedMessageOriginal?.mentionedJid?.[0];
  const targetArg = args[0] || "";
  if (!taggedJid || !targetArg) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveUsage",
          lang,
          {},
          "Reply to or tag the member, then give the target group invite link or group JID. Example: -move https://chat.whatsapp.com/xxxx",
        ),
      },
      { quoted: msg },
    );
  }

  if (
    taggedJid === groupMetadata?.owner ||
    botNumber.includes(taggedJid) ||
    groupAdmins.includes(taggedJid) ||
    (await isPrivileged(sock, taggedJid).catch(() => false))
  ) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveRefused",
          lang,
          {},
          "The bot owner, admins and moderators cannot be moved.",
        ),
      },
      { quoted: msg },
    );
  }

  // Resolve the target group. An invite link makes the bot join that group
  // (groupAcceptInvite returns its JID); a bare JID is used as given.
  let targetJid = null;
  try {
    const code = extractInviteCode(targetArg);
    if (code) {
      targetJid = await sock.groupAcceptInvite(code);
    } else if (targetArg.endsWith("@g.us")) {
      targetJid = targetArg;
    }
  } catch (err) {
    console.error("[move] target resolve failed:", err.message);
    targetJid = null;
  }
  if (!targetJid) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveNoTarget",
          lang,
          {},
          "Could not open that target group. Check the invite link or group JID and try again.",
        ),
      },
      { quoted: msg },
    );
  }
  if (targetJid === from) {
    return sendMessageWTyping(
      from,
      { text: t("stage5.groups.moveSameGroup", lang, {}, "That is the group you are already in.") },
      { quoted: msg },
    );
  }

  // The bot must be an admin in the target group too, or it cannot add.
  let targetMeta = null;
  try {
    targetMeta = await sock.groupMetadata(targetJid);
  } catch (err) {
    console.error("[move] target metadata failed:", err.message);
    targetMeta = null;
  }
  const targetAdmins = (targetMeta?.participants || [])
    .filter((p) => p.admin === "admin" || p.admin === "superadmin")
    .flatMap((p) => [p.id, p.phoneNumber, p.lid])
    .filter(Boolean);
  const botIsTargetAdmin =
    (sock.user?.id && targetAdmins.includes(sock.user.id)) ||
    (sock.user?.lid && targetAdmins.includes(sock.user.lid)) ||
    botNumber?.some((n) => targetAdmins.includes(n));
  if (!targetMeta || !botIsTargetAdmin) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveNotAdminTarget",
          lang,
          {},
          "The bot is not an admin in the target group, so it cannot add members there.",
        ),
      },
      { quoted: msg },
    );
  }

  try {
    await sock.groupParticipantsUpdate(from, [taggedJid], "remove");
    const res = await sock.groupParticipantsUpdate(targetJid, [taggedJid], "add");
    const status = res?.[0]?.status;
    if (status && status !== 200) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.groups.moveAddFailed",
            lang,
            {},
            "The member was removed from this group but could not be added to the target group (their privacy settings may block adds).",
          ),
        },
        { quoted: msg },
      );
    }
    const targetName = targetMeta.subject || targetJid;
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveDone",
          lang,
          { name: taggedJid.split("@")[0], group: targetName },
          `Moved @${taggedJid.split("@")[0]} to ${targetName}.`,
        ),
        mentions: [taggedJid],
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[move]", err.message);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.moveFailed",
          lang,
          {},
          "Could not move that member. Try again later.",
        ),
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["move"],
  desc: "Move a member to another group. Reply to or tag the member and give the target invite link or group JID.",
  usage: "move <invite link or group JID> | reply",
  handler,
});
