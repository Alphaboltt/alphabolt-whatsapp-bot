// List installed plugins and manage them (Stage 4 plugin system).
// -plugins lists installed plugins for everyone: name, status, commands
// and version. The owner additionally sees source URLs and failure reasons.
// Subcommands are owner-only:
//   -plugins allow add <url-prefix> / allow list / allow remove <url-prefix>
//   -plugins config <name> <key> [value]  (no value shows the value)
//   -plugins enable <name> / disable <name>
import {
  addSource,
  getPluginConfig,
  listPlugins,
  listSources,
  mongoStores,
  removeSource,
  setEnabled,
  setPluginConfig,
} from "../../utils/pluginManager.js";

const USAGE =
  "Usage: -plugins\n" +
  "-plugins allow add <url-prefix>\n" +
  "-plugins allow list\n" +
  "-plugins allow remove <url-prefix>\n" +
  "-plugins config <name> <key> [value]\n" +
  "-plugins enable <name>\n" +
  "-plugins disable <name>";

const pluginName = (p) => p?.name || p?._id || "unknown";
const pluginCommands = (p) => p?.commands || p?.aliases || [];
const pluginStatus = (p) => p?.status || (p?.enabled === false ? "disabled" : "loaded");
const pluginReason = (p) => p?.failureReason || p?.reason || p?.error || "";

const formatPlugin = (p, isOwner) => {
  const commands = pluginCommands(p);
  const commandsText =
    commands.length > 0 ? commands.join(", ") : "no commands";
  let line =
    `${pluginName(p)} (${pluginStatus(p)})` +
    (p?.version ? ` v${p.version}` : "") +
    `\nCommands: ${commandsText}`;
  if (isOwner) {
    if (p?.sourceUrl) line += `\nSource: ${p.sourceUrl}`;
    const reason = pluginReason(p);
    if (reason) line += `\nProblem: ${reason}`;
  }
  return line;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, senderJid, prefix } = msgInfoObj;
  const reply = (text) =>
    sendMessageWTyping(from, { text }, { quoted: msg });
  const stores = mongoStores();

  const sub = (args[0] || "").toLowerCase();

  // Plain -plugins: the list, for everyone.
  if (!sub) {
    try {
      const plugins = await listPlugins(stores);
      if (!plugins || plugins.length === 0) {
        return reply("No plugins are installed yet.");
      }
      const lines = plugins.map((p) => formatPlugin(p, isOwner)).join("\n\n");
      return reply(`Installed plugins:\n\n${lines}`);
    } catch (err) {
      return reply(`Could not list plugins: ${err?.message || "unknown error"}`);
    }
  }

  // Everything below is owner-only.
  if (!isOwner) {
    return reply("Only the owner can manage plugins. Use -plugins to see the installed list.");
  }

  try {
    if (sub === "allow") {
      const action = (args[1] || "").toLowerCase();
      if (action === "add") {
        const urlPrefix = args[2];
        if (!urlPrefix) {
          return reply(`Usage: ${prefix}plugins allow add <url-prefix>`);
        }
        await addSource(urlPrefix, senderJid, stores);
        return reply(`Trusted source added: ${urlPrefix}`);
      }
      if (action === "list") {
        const sources = await listSources(stores);
        if (!sources || sources.length === 0) {
          return reply("No trusted sources are set.");
        }
        const lines = sources
          .map((s) => (typeof s === "string" ? s : s?._id || s?.prefix || String(s)))
          .join("\n");
        return reply(`Trusted plugin sources:\n${lines}`);
      }
      if (action === "remove") {
        const urlPrefix = args[2];
        if (!urlPrefix) {
          return reply(`Usage: ${prefix}plugins allow remove <url-prefix>`);
        }
        await removeSource(urlPrefix, stores);
        return reply(`Trusted source removed: ${urlPrefix}`);
      }
      return reply(USAGE);
    }

    if (sub === "config") {
      const name = (args[1] || "").toLowerCase();
      const key = args[2];
      if (!name || !key) {
        return reply(`Usage: ${prefix}plugins config <name> <key> [value]`);
      }
      const value = args.slice(3).join(" ");
      if (!value) {
        const config = await getPluginConfig(name, stores);
        const current = config?.[key];
        if (current === undefined) {
          return reply(`Plugin ${name} has no saved value for ${key}.`);
        }
        const shown =
          typeof current === "string" ? current : JSON.stringify(current);
        return reply(`Plugin ${name}: ${key} = ${shown}`);
      }
      await setPluginConfig(name, key, value, stores);
      return reply(`Plugin ${name}: ${key} set to ${value}`);
    }

    if (sub === "enable" || sub === "disable") {
      const name = (args[1] || "").toLowerCase();
      if (!name) {
        return reply(`Usage: ${prefix}plugins ${sub} <name>`);
      }
      await setEnabled(name, sub === "enable", stores);
      return reply(
        sub === "enable"
          ? `Plugin ${name} enabled. It will load on the next reload.`
          : `Plugin ${name} disabled. Its commands stop working on the next reload.`,
      );
    }

    return reply(USAGE);
  } catch (err) {
    return reply(`That failed: ${err?.message || "unknown error"}`);
  }
};

export default () => ({
  cmd: ["plugins"],
  desc: "List installed plugins. Owner can also manage sources, config and enable or disable plugins.",
  usage:
    "plugins | plugins allow add|list|remove <url-prefix> | plugins config <name> <key> [value] | plugins enable|disable <name>",
  category: "tools",
  section: "tools",
  handler,
});
