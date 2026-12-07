# Alphabolt Plugin System (Stage 4)

## What this is

A way for the owner to add new commands to the bot without touching the core
code and without restarting the bot. A plugin is one JavaScript file that
exports one command, in the exact same shape as a core command file.

This design is informed by Queen-Riam's readable `lib/pluginLoader.js`
(two plugin directories, live load, dependency detection, per-file removal).
Nothing is copied from it. Queen-Riam installs any URL with no checks and
runs `npm install` for whatever a plugin declares. Alphabolt does the
opposite: trusted sources only, owner confirmation before any fetch, a
checksum recorded at install, no automatic dependency installation, and a
restricted context for plugin code.

## Plugin file shape

A plugin is an ESM module. Its default export is a function that returns a
command info object, exactly like a core command:

```js
export default () => ({
  cmd: ["hello", "hi"],          // aliases, lower-case, no prefix
  desc: "Say hello",             // shown in help
  category: "fun",               // help section
  handler: async (ctx) => {
    await ctx.reply("Hello " + ctx.senderName);
  },
});
```

Optional manifest, as a comment block at the top of the file:

```js
// @plugin name: hello
// @plugin version: 1.0.0
// @plugin description: Say hello
// @plugin author: someone
// @plugin category: fun
// @plugin dependencies: axios
```

Rules for a plugin file:

- It must default-export a function returning an object with a `cmd` array
  (non-empty, lower-case strings) and a `handler` function.
- `handler` receives ONE argument: a restricted context object (see below).
  It does NOT receive the raw WhatsApp socket.
- It may import Node built-ins, relative files inside `plugins/`, and npm
  packages that are already installed in the bot. Anything else is reported
  as a missing dependency at install time. Dependencies are never installed
  automatically.

## Restricted context

`ctx` given to a plugin handler:

- `ctx.reply(textOrMessage)` — send a message back to the chat.
- `ctx.args` — the command arguments, split on spaces.
- `ctx.text` — the full argument text.
- `ctx.from` — the chat JID.
- `ctx.senderJid`, `ctx.senderName` — who sent the command.
- `ctx.isGroup`, `ctx.groupId` — group info.
- `ctx.prefix` — the bot prefix (`-`).
- `ctx.config` — this plugin's stored config object.
- `ctx.plugin` — `{ name, version }`.

A plugin does NOT get: the WhatsApp socket, session credentials, environment
variables, the MongoDB client, or filesystem access outside `plugins/`.

Honest limits: a plugin file is JavaScript run in the bot process, so a
malicious file could still import `node:fs` or `process`. The protections
are, in order: the source allowlist, the owner's eyes on the warning before
anything is fetched, a static scan that rejects files containing banned
patterns (`process.env`, `child_process`, `eval(`, `Function(`, `AuthState`,
`SESSION_ID`, `MongoClient`, `require(`), the checksum check on load, and
the fact that only the owner can install. The scan is a tripwire, not a
sandbox. Do not claim more than this.

## Trust rules

1. Install sources must be HTTPS URLs from an allowlisted source.
2. The allowlist lives in the MongoDB collection `PluginSources`, one
   document per allowed URL prefix (`{ _id: <prefix>, addedBy, addedAt }`).
   Default entry: `https://raw.githubusercontent.com/WealthFinanceT/`
   (the bot's own repo). The owner adds more with
   `-plugins allow add <url-prefix>` and removes them with
   `-plugins allow remove <url-prefix>`.
3. Supported source shapes: a raw `.js` file URL, a GitHub repository file
   URL (converted to raw), and a GitHub Gist URL (converted to raw).
4. Before anything is fetched, `-install` shows a warning: the source URL,
   the file it will become, what the plugin will be able to do, and that
   the owner should only install code they trust. The owner confirms with
   `-install confirm` within 60 seconds. No confirmation, no fetch.
5. At install, the file is downloaded (max 200 KB), scanned (banned
   patterns rejected), checked for missing dependencies (reported, install
   refused until they exist), validated as a command module (it must load
   and return a valid command info object), and stored under `plugins/`
   with its SHA-256 checksum recorded in the manifest.
6. On every load, the checksum is verified. A changed file is refused with
   status `failed` and a plain message. Reinstall to accept a new version.

## Storage

- Files: `plugins/` in the repo root, gitignored. One file per plugin,
  named `<name>.js`.
- Manifest: MongoDB collection `Plugins`, one document per plugin:
  `{ _id: <name>, file, sourceUrl, sha256, version, description, category,
  author, commands: [aliases], bucket, status, enabled, installedAt }`.
  Status is one of `loaded`, `failed`, `disabled`.
- Config: MongoDB collection `PluginConfig`, one document per plugin:
  `{ _id: <name>, config: { ... } }`. Set with
  `-plugins config <name> <key> <value>` (owner only), read with
  `-plugininfo <name>` (owner sees full detail).
- In tests, both stores are in-memory objects behind the same interface.
  Tests never touch the live database.

## Loading, reload, remove

- Boot: after the core commands load, the loader reads the manifest in
  install order, verifies each checksum, imports each enabled plugin with a
  cache-busting query, validates it, and registers its commands through
  `utils/commandRegistry.js`. A failed plugin is marked `failed` with the
  reason and the boot continues.
- Duplicate command names are refused by the registry, exactly like core
  commands. A plugin whose command already exists is not loaded.
- `-reloadplugins [name]`: reload one plugin or all. Unregister its
  commands, re-verify the checksum, re-import fresh, re-register. A plugin
  that throws during load fails alone and never takes the bot down.
- Reload cannot undo module side effects (timers, listeners). A restart is
  still required for a full clean reload; the command says so when it
  applies.
- `-removeplugin <name>`: unregister the commands, delete the file, delete the
  manifest entry and the config. Named `-removeplugin` because `-remove`
  already exists as the group admin command that removes a member.
- `-plugins`: list installed plugins with name, status, commands and
  version. Owner sees sources and failure reasons. Anyone else sees a safe
  public summary (names and command counts only).
- `-plugininfo <name>`: detail for one plugin. Owner sees everything
  including source URL, checksum and config. Anyone else sees name,
  description, version and commands only.

## Commands

- `-install <url> [name]` (owner): show the warning first, then
  `-install confirm` to fetch and install.
- `-removeplugin <name>` (owner): remove a plugin.
- `-plugins [allow|config|enable|disable ...]` (everyone for the list;
  owner-only for allow/config/enable/disable): list plugins, manage the
  source allowlist, set plugin config, enable/disable a plugin.
- `-reloadplugins [name]` (owner): reload one plugin or all.
- `-plugininfo <name>` (everyone for basic info; owner for full detail).

All five keep the `-` prefix and the existing help/menu style. No existing
command is renamed or removed.

## What a restart is still needed for

- A plugin that starts timers or registers listeners: reload re-registers
  commands only; old timers/listeners stay until restart.
- A plugin that needs a new npm package: dependencies are never installed
  automatically. Install the package, then reload.
- Core command changes: plugins do not affect core loading.
