// Owner-only session backup (Stage 6).
// -backup saves a backup of the WhatsApp session (AuthState: creds plus
// signal keys) to a gitignored file in the repo root, with the device
// identity and document count recorded in the file header. It refuses
// when the session identity cannot be read, so a backup can never be
// written without knowing which device it belongs to. See
// utils/sessionBackup.js for the full rules.
import { createSessionBackup } from "../../utils/sessionBackup.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner } = msgInfoObj;
  if (!isOwner) {
    return sendMessageWTyping(from, { text: "Only the owner can back up the session." }, { quoted: msg });
  }
  try {
    const result = await createSessionBackup({});
    return sendMessageWTyping(
      from,
      {
        text:
          `Session backup saved: ${result.fileName}\n` +
          `Identity: ${result.identity}\n` +
          `Documents: ${result.documentCount}`,
      },
      { quoted: msg },
    );
  } catch (err) {
    return sendMessageWTyping(from, { text: `Backup failed: ${err.message}` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["backup"],
  desc: "Save a backup of the WhatsApp session with its device identity recorded.",
  usage: "backup",
  section: "owner",
  handler,
});
