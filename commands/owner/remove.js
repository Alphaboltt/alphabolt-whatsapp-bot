// Remove an installed plugin (Stage 4 plugin system).
// -removeplugin <name> unregisters its commands, deletes the file, and removes
// its manifest entry and saved config.
// The name is -removeplugin, not -remove, because -remove already exists as
// the group admin command that removes a member. Renaming the existing
// command was not an option.
// Owner-only: the dispatcher only routes owner-bucket commands to the
// owner, and the handler double-checks isOwner like -logout does.
import { mongoStores, removePlugin } from "../../utils/pluginManager.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, prefix } = msgInfoObj;
  const reply = (text) =>
    sendMessageWTyping(from, { text }, { quoted: msg });

  if (!isOwner) {
    return reply("Only the owner can remove plugins.");
  }

  const name = (args[0] || "").toLowerCase().trim();
  if (!name) {
    return reply(`Usage: ${prefix}removeplugin <name>\nSee installed plugins with ${prefix}plugins`);
  }

  try {
    const result = await removePlugin(name, mongoStores());
    const removedName = result?.name || name;
    const commands = result?.commands || result?.aliases || [];
    const commandsText =
      commands.length > 0
        ? ` Its commands (${commands.map((c) => `${prefix}${c}`).join(", ")}) are gone too.`
        : "";
    return reply(
      `Plugin ${removedName} removed. Its file, saved settings and manifest entry are deleted.${commandsText}`,
    );
  } catch (err) {
    return reply(`Remove failed: ${err?.message || "unknown error"}`);
  }
};

export default () => ({
  cmd: ["removeplugin"],
  desc: "Remove an installed plugin and its commands, file and saved settings.",
  usage: "removeplugin <name>",
  category: "owner",
  section: "owner",
  handler,
});
