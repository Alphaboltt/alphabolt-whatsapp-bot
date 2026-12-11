import "dotenv/config"; // ESM hoists imports: load .env here so this module never sees it half-set
import { extractPhoneNumber, isLID, getPNFromLID } from "./lid.js";

// Sudo users (Stage 5, utils/botSettings.js) pass the owner gate, the same
// as the owner and moderators. Sudo is for trusted helpers only, not group
// admins: it grants no group-admin rights. The sudo list lives in
// Settings {_id:"sudo"} and is read with an in-memory cache; when the
// database cannot be read, sudo is empty and only the env MODERATORS list
// still passes (fail-open to moderators only).
export { isSudoJid } from "./botSettings.js";
import { isSudoJid } from "./botSettings.js";

// MODERATORS: comma-separated phone numbers, "+91 98…" style is normalised to digits.
export const moderatorNumbers = (process.env.MODERATORS?.split(",") ?? [])
  .map((n) => n.replace(/\D/g, ""))
  .filter(Boolean);

export const ownerNumbers = (process.env.MY_NUMBER ?? "")
  .split(",")
  .map((n) => n.replace(/\D/g, ""))
  .filter(Boolean);
const ownerJids = ownerNumbers.map((n) => `${n}@s.whatsapp.net`);

const bareJid = (jid) => {
  if (!jid || typeof jid !== "string") return "";
  const [user, domain] = jid.split("@");
  return domain ? `${user.split(":")[0]}@${domain}` : jid;
};

export const isOwnerJid = (jid) => !!jid && ownerJids.includes(bareJid(jid));

// Owner recognition that survives WhatsApp LID addressing: a sender may
// arrive as <lid>@lid with the phone JID in the *Alt field, or with no alt
// at all. Resolve LID -> phone through Baileys' mapping before deciding,
// so the owner's second line (07065552478) is never treated as a stranger.
export const isOwnerJidResolved = async (sock, jid, altJid) => {
  if (isOwnerJid(jid) || isOwnerJid(altJid)) return true;
  for (const j of [jid, altJid]) {
    if (j && isLID(j)) {
      try {
        const pn = await getPNFromLID(sock, j);
        if (pn && isOwnerJid(pn)) return true;
        if (pn && ownerNumbers.includes(String(pn).replace(/\D/g, ""))) return true;
      } catch {
        /* no mapping known */
      }
    }
  }
  return false;
};

// Moderators are configured by PHONE number, but in LID chats the sender arrives as a LID.
// Try the alternate JID WhatsApp sends along (participantAlt/remoteJidAlt), then the LID->PN mapping.
export const isModeratorJid = async (sock, jid, altJid) => {
  for (const j of [jid, altJid]) {
    if (j && !isLID(j) && moderatorNumbers.includes(extractPhoneNumber(j))) return true;
  }
  if (isLID(jid)) {
    try {
      const pn = await getPNFromLID(sock, jid);
      if (pn && moderatorNumbers.includes(extractPhoneNumber(pn))) return true;
    } catch {
      /* no mapping known */
    }
  }
  return false;
};

// Owner or moderator: used to protect them from warn / remove / block.
export const isPrivileged = async (sock, jid, altJid) =>
  (await isOwnerJidResolved(sock, jid, altJid)) || (await isModeratorJid(sock, jid, altJid));

// Owner, moderator or sudo user: the owner gate for owner commands and
// for private-mode dispatch. Sudo never grants group-admin rights.
export const isOwnerOrSudo = async (sock, jid, altJid) =>
  (await isOwnerJidResolved(sock, jid, altJid)) ||
  (await isModeratorJid(sock, jid, altJid).catch(() => false)) ||
  (await isSudoJid(jid, altJid).catch(() => false));
