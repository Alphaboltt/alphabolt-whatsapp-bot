// Show detail for one installed plugin (Stage 4 plugin system).
// -plugininfo <name> shows name, description, version, commands and
// status to everyone. The owner additionally sees the source URL, the
// checksum (first 12 characters only, never the full value in chat),
// the saved config, and the install date.
import {
  getPlugin,
  getPluginConfig,
  mongoStores,
} from "../../utils/pluginManager.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, prefix } = msgInfoObj;
  const reply = (text) =>
    sendMessageWTyping(from, { text }, { quoted: msg });

  const name = (args[0] || "").toLowerCase().trim();
  if (!name) {
    return reply(`Usage: ${prefix}plugininfo <name>\nSee installed plugins with ${prefix}plugins`);
  }

  try {
    const plugin = await getPlugin(name, mongoStores());
    if (!plugin) {
      return reply(`No plugin named ${name} is installed.`);
    }

    const pluginName = plugin.name || plugin._id || name;
    const commands = plugin.commands || plugin.aliases || [];
    const lines = [
      `Plugin: ${pluginName}`,
      `Status: ${plugin.status || (plugin.enabled === false ? "disabled" : "loaded")}`,
    ];
    if (plugin.description) lines.push(`About: ${plugin.description}`);
    if (plugin.version) lines.push(`Version: ${plugin.version}`);
    if (plugin.author) lines.push(`Author: ${plugin.author}`);
    if (plugin.category) lines.push(`Category: ${plugin.category}`);
    lines.push(
      `Commands: ${commands.length > 0 ? commands.map((c) => `${prefix}${c}`).join(", ") : "none"}`,
    );

    if (isOwner) {
      if (plugin.sourceUrl) lines.push(`Source: ${plugin.sourceUrl}`);
      if (plugin.sha256) {
        lines.push(`Checksum: ${String(plugin.sha256).slice(0, 12)}...`);
      }
      if (plugin.installedAt) {
        const installed =
          plugin.installedAt instanceof Date
            ? plugin.installedAt.toISOString()
            : String(plugin.installedAt);
        lines.push(`Installed: ${installed}`);
      }
      const reason = plugin.failureReason || plugin.reason || plugin.error;
      if (reason) lines.push(`Problem: ${reason}`);
      const config = await getPluginConfig(pluginName, mongoStores());
      const configText =
        config && Object.keys(config).length > 0
          ? JSON.stringify(config)
          : "none saved";
      lines.push(`Config: ${configText}`);
    }

    return reply(lines.join("\n"));
  } catch (err) {
    return reply(`Could not show that plugin: ${err?.message || "unknown error"}`);
  }
};

export default () => ({
  cmd: ["plugininfo"],
  desc: "Show detail for one installed plugin. Owner sees source, checksum, config and install date too.",
  usage: "plugininfo <name>",
  category: "tools",
  section: "tools",
  handler,
});
