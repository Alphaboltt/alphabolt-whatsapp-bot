import { t } from "../../../utils/i18n.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, groupMetadata, botNumber, groupAdmins } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const meta = groupMetadata || {};

  const participants = Array.isArray(meta.participants) ? meta.participants : [];
  const admins = participants.filter((p) => p.admin === "admin" || p.admin === "superadmin");
  const name = meta.subject || t("stage5.groups.groupinfoUnknown", lang, {}, "Unknown group");
  const desc = meta.desc ? String(meta.desc) : "";
  const created = meta.creation
    ? new Date(meta.creation * 1000).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : t("stage5.groups.groupinfoUnknown", lang, {}, "Unknown group");

  // The invite link needs one socket call; if it fails the rest of the
  // info still shows instead of the whole command failing.
  let link = "";
  const botIsAdmin = botNumber?.some((n) => groupAdmins?.includes(n));
  if (botIsAdmin && typeof sock?.groupInviteCode === "function") {
    try {
      const code = await sock.groupInviteCode(from);
      if (code) link = `https://chat.whatsapp.com/${code}`;
    } catch {
      link = "";
    }
  }

  const lines = [
    t("stage5.groups.groupinfoTitle", lang, { name }, `Group info: ${name}`),
    "",
    t("stage5.groups.groupinfoName", lang, { name }, `Name: ${name}`),
    t(
      "stage5.groups.groupinfoDescription",
      lang,
      { desc: desc || "-" },
      `Description: ${desc || "-"}`,
    ),
    t(
      "stage5.groups.groupinfoMembers",
      lang,
      { count: participants.length },
      `Members: ${participants.length}`,
    ),
    t("stage5.groups.groupinfoAdmins", lang, { count: admins.length }, `Admins: ${admins.length}`),
    t("stage5.groups.groupinfoCreated", lang, { date: created }, `Created: ${created}`),
  ];
  if (link) {
    lines.push(t("stage5.groups.groupinfoLink", lang, { link }, `Invite link: ${link}`));
  } else {
    lines.push(
      t(
        "stage5.groups.groupinfoNoLink",
        lang,
        {},
        "Invite link: not available (the bot must be an admin to read it).",
      ),
    );
  }
  return sendMessageWTyping(from, { text: lines.join("\n") }, { quoted: msg });
};

export default () => ({
  cmd: ["groupinfo"],
  desc: "Show this group's name, description, member and admin counts, creation date and invite link.",
  usage: "groupinfo",
  handler,
});
