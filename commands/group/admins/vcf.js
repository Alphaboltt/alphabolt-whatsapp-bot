// -vcf (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). Exports the group's
// members as a .vcf contact file. Numbers come from the participant's
// phone number where WhatsApp supplies it; LID-only participants are
// resolved to phone numbers first, and skipped if they cannot be resolved.
import { getPNFromLID, isLID, extractPhoneNumber } from "../../../utils/lid.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, groupMetadata } = msgInfoObj;

  if (!groupMetadata?.participants?.length) {
    return sendMessageWTyping(from, { text: "❌ Could not read the group members." }, { quoted: msg });
  }

  let vcard = "";
  let counter = 1;
  for (const member of groupMetadata.participants) {
    let num = null;
    const phone = member.phoneNumber;
    if (phone && /^\d+$/.test(extractPhoneNumber(phone))) {
      num = extractPhoneNumber(phone);
    } else if (member.id?.endsWith("@s.whatsapp.net")) {
      num = member.id.split("@")[0].split(":")[0];
    } else if (member.id && isLID(member.id)) {
      try {
        const pn = await getPNFromLID(sock, member.id);
        if (pn) num = extractPhoneNumber(pn);
      } catch {
        // unresolvable: skip this member
      }
    }
    if (!num || !/^\d+$/.test(num)) continue;
    const name = member.notify || `Contact ${counter}`;
    vcard += `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nTEL;type=CELL;type=VOICE;waid=${num}:+${num}\nEND:VCARD\n`;
    counter++;
  }

  if (!vcard.trim()) {
    return sendMessageWTyping(
      from,
      { text: "❌ Could not extract any phone numbers from this group." },
      { quoted: msg },
    );
  }

  const fileName = `Contacts_${(groupMetadata.subject || "group").replace(/\s+/g, "_")}.vcf`;
  await sendMessageWTyping(
    from,
    {
      document: Buffer.from(vcard.trim(), "utf-8"),
      mimetype: "text/vcard",
      fileName,
      caption: `📇 Contacts for *${groupMetadata.subject}* (${counter - 1} members)`,
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["vcf"],
  desc: "Export this group's members as a .vcf contact file.",
  usage: "vcf",
  section: "admin",
  handler,
});
