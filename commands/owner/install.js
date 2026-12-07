// Install a plugin from a trusted source URL (Stage 4 plugin system).
// -install <url> [name] shows a warning first and stores the install as
// pending for 60 seconds. Nothing is fetched until the owner confirms with
// -install confirm. -install cancel drops the pending install.
// Owner-only: the dispatcher only routes owner-bucket commands to the
// owner, and the handler double-checks isOwner like -logout does.
import {
  installPluginFromSource,
  mongoStores,
  normalizeSourceUrl,
} from "../../utils/pluginManager.js";

const CONFIRM_WINDOW_MS = 60_000;

// senderJid -> { url, name, expiresAt }. In-memory only: a restart cancels
// any pending install, which is the safe default.
const pending = new Map();

const getPending = (senderJid) => {
  const entry = pending.get(senderJid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pending.delete(senderJid);
    return null;
  }
  return entry;
};

// A name for the plugin file, from the explicit name or from the URL.
// Only lower-case letters, digits, dashes and underscores are kept.
const deriveName = (url, explicitName) => {
  if (explicitName) return explicitName.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  try {
    const base = new URL(url).pathname.split("/").pop() || "";
    return base.replace(/\.js$/i, "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
  } catch {
    return "";
  }
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, senderJid, prefix } = msgInfoObj;
  const reply = (text) =>
    sendMessageWTyping(from, { text }, { quoted: msg });

  if (!isOwner) {
    return reply("Only the owner can install plugins.");
  }

  const action = (args[0] || "").toLowerCase();

  if (action === "confirm") {
    const entry = getPending(senderJid);
    if (!entry) {
      return reply(
        "No install is waiting for confirmation. Send -install <url> first, then confirm within 60 seconds.",
      );
    }
    pending.delete(senderJid);
    try {
      const result = await installPluginFromSource({
        url: entry.url,
        name: entry.name,
        fetchImpl: fetch,
        stores: mongoStores(),
      });
      const name = result?.name || entry.name;
      const version = result?.version ? ` version ${result.version}` : "";
      const commands = result?.commands || result?.aliases || [];
      const commandsText =
        commands.length > 0
          ? ` It adds these commands: ${commands.map((c) => `${prefix}${c}`).join(", ")}.`
          : "";
      return reply(
        `Plugin ${name}${version} installed.${commandsText}`,
      );
    } catch (err) {
      return reply(`Install failed: ${err?.message || "unknown error"}`);
    }
  }

  if (action === "cancel") {
    if (pending.delete(senderJid)) {
      return reply("Install cancelled. Nothing was downloaded.");
    }
    return reply("No install is waiting for confirmation.");
  }

  if (!args[0]) {
    return reply(
      `Usage: ${prefix}install <url> [name]\nThen ${prefix}install confirm within 60 seconds to install it, or ${prefix}install cancel to stop.`,
    );
  }

  let normalized;
  try {
    normalized = normalizeSourceUrl(args[0]);
  } catch (err) {
    return reply(`That URL is not usable: ${err?.message || "unknown error"}`);
  }

  const name = deriveName(normalized, args[1]);
  if (!name) {
    return reply(
      "Could not work out a plugin name from that URL. Give one: -install <url> <name>",
    );
  }

  pending.set(senderJid, {
    url: normalized,
    name,
    expiresAt: Date.now() + CONFIRM_WINDOW_MS,
  });

  return reply(
    `Install plugin?\n\n` +
      `Source: ${normalized}\n` +
      `File: plugins/${name}.js\n\n` +
      `What it will be able to do: add new commands to the bot, reply to messages, and read its own saved settings.\n` +
      `What it will NOT be able to do: read the bot session, environment variables, or the database, or touch files outside plugins/.\n\n` +
      `Only install code you trust. The file is checked for banned patterns and its checksum is recorded, but that is a tripwire, not a sandbox.\n\n` +
      `Reply ${prefix}install confirm within 60 seconds to download and install it, or ${prefix}install cancel to stop. Nothing has been downloaded yet.`,
  );
};

export default () => ({
  cmd: ["install"],
  desc: "Install a plugin from a trusted source URL. Shows a warning first, confirm within 60 seconds.",
  usage: "install <url> [name] | install confirm | install cancel",
  category: "owner",
  section: "owner",
  handler,
});
