// Reload installed plugins (Stage 4 plugin system).
// -reloadplugins [name] reloads one plugin, or all of them when no name
// is given. Each plugin is re-verified against its recorded checksum and
// re-imported fresh. A plugin that fails to load fails alone and never
// takes the bot down.
// Reload re-registers commands only. It cannot undo module side effects
// such as timers or listeners, so the reply says when a full restart is
// still needed for a clean reload.
// Owner-only: the dispatcher only routes owner-bucket commands to the
// owner, and the handler double-checks isOwner like -logout does.
import {
  mongoStores,
  reloadAllPlugins,
  reloadPlugin,
} from "../../utils/pluginManager.js";

const RESTART_NOTE =
  "Note: reload re-registers commands only. If a plugin started timers or listeners, those keep running until the bot restarts, so a restart is still needed for a full clean reload.";

// One result row. Accepts the manager's result shape and tolerates
// variations in field names.
const formatResult = (result) => {
  const name = result?.name || result?._id || "unknown";
  const ok = result?.ok ?? result?.loaded ?? result?.status === "loaded";
  if (ok) return `Loaded: ${name}`;
  const reason = result?.reason || result?.error || result?.message || "unknown error";
  return `Failed: ${name} (${reason})`;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, prefix } = msgInfoObj;
  const reply = (text) =>
    sendMessageWTyping(from, { text }, { quoted: msg });

  if (!isOwner) {
    return reply("Only the owner can reload plugins.");
  }

  try {
    const name = (args[0] || "").toLowerCase().trim();
    if (name) {
      const result = await reloadPlugin(name, mongoStores());
      return reply(`${formatResult(result)}\n\n${RESTART_NOTE}`);
    }

    const results = await reloadAllPlugins(mongoStores());
    if (!results || results.length === 0) {
      return reply("No plugins are installed, so there is nothing to reload.");
    }
    const loaded = results.filter(
      (r) => r?.ok ?? r?.loaded ?? r?.status === "loaded",
    ).length;
    const lines = results.map(formatResult).join("\n");
    return reply(
      `Reloaded ${loaded} of ${results.length} plugin(s):\n${lines}\n\n${RESTART_NOTE}`,
    );
  } catch (err) {
    return reply(`Reload failed: ${err?.message || "unknown error"}`);
  }
};

export default () => ({
  cmd: ["reloadplugins"],
  desc: "Reload one plugin or all plugins without restarting the bot.",
  usage: "reloadplugins [name]",
  category: "owner",
  section: "owner",
  handler,
});
