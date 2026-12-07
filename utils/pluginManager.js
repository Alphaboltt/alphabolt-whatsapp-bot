// Plugin engine (Stage 4). See PLUGIN-SYSTEM.md for the design.
//
// A plugin is one ESM file under plugins/ that default-exports a function
// returning a command info object, exactly like a core command file. The
// owner installs plugins from allowlisted HTTPS sources only.
//
// Honest limits: the banned-pattern scan in scanSource() is a TRIPWIRE, not
// a sandbox. A plugin file is JavaScript run in the bot process, so a
// malicious file could still import node:fs or process. The protections are,
// in order: the source allowlist, the owner's eyes on the warning before
// anything is fetched, this static scan, the checksum check on load, and the
// fact that only the owner can install. Do not claim more than this.
//
// Safety rules enforced here:
// - No dependency is ever installed automatically. Missing dependencies
//   refuse the install and are reported in plain English.
// - installPluginFromSource() imports the plugin exactly once, only to
//   validate its shape. It never registers its commands during validation,
//   so validation cannot touch the live bot.
// - loadPlugin() verifies the SHA-256 checksum on every load. A changed
//   file is refused with status "failed".
// - One bad plugin never throws the whole load: loadAllPlugins() catches
//   per-plugin errors and keeps going.
// - Stores are injected. Production uses MongoDB (collections Plugins,
//   PluginSources, PluginConfig in MyBotDataDB); tests use the in-memory
//   store from createMemoryStores(). Tests never touch the live database,
//   and this module never imports db/client.js at the top level — the
//   MongoDB store is created lazily on first use.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { builtinModules, createRequire } from "node:module";
import { commandRegistry, DEFAULT_PREFIX } from "./commandRegistry.js";

// Node's require.resolve throws for missing packages (Bun.resolve does not,
// and import.meta.resolve prints noise and poisons the exit code in Bun even
// when caught), so resolvability is checked this way.
const requireForResolve = createRequire(import.meta.url);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_PLUGINS_DIR = path.join(__dirname, "../plugins");
export const MAX_PLUGIN_BYTES = 200 * 1024; // 200 KB, per PLUGIN-SYSTEM.md
export const DEFAULT_SOURCE_PREFIX = "https://raw.githubusercontent.com/WealthFinanceT/";

// Banned patterns for the static scan. This is a tripwire, not a sandbox:
// it catches the obvious exfiltration / escape attempts and nothing more.
export const BANNED_PATTERNS = [
  "process.env",
  "child_process",
  "eval(",
  "Function(",
  "AuthState",
  "SESSION_ID",
  "MongoClient",
  "require(",
];

// Bun's builtinModules also lists Bun-only modules (bun, bun:*, ws,
// undici) that are npm packages in a normal Node project. Those are NOT
// treated as built-ins here, so a plugin importing them is checked against
// the installed packages like any other dependency.
const BUN_ONLY_BUILTINS = new Set(["bun", "ws", "undici"]);
const NODE_BUILTINS = new Set(
  builtinModules
    .map((m) => m.replace(/^node:/, ""))
    .filter((m) => !m.startsWith("bun:") && !BUN_ONLY_BUILTINS.has(m)),
);
const VALID_PLUGIN_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Convert GitHub blob / Gist page URLs to their raw form. Rejects anything
// that is not an HTTPS URL pointing at a JavaScript file.
export function normalizeSourceUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("That is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Plugin sources must use HTTPS.");
  }

  // https://github.com/<owner>/<repo>/blob/<branch>/<path...>
  //   -> https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path...>
  if (url.hostname === "github.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length >= 5 && parts[2] === "blob") {
      const [, repo, , branch, ...fileParts] = parts;
      const raw = new URL(
        `https://raw.githubusercontent.com/${parts[0]}/${repo}/${branch}/${fileParts.join("/")}`,
      );
      if (!raw.pathname.endsWith(".js")) {
        throw new Error("The GitHub file must be a .js file.");
      }
      return raw.href;
    }
    throw new Error("That GitHub URL does not point at a file (expected .../blob/<branch>/<file>.js).");
  }

  // https://gist.github.com/<user>/<id>
  //   -> https://gist.githubusercontent.com/<user>/<id>/raw
  // (works for single-file gists; a multi-file gist needs its file named,
  // so pass the raw gist URL with the filename instead.)
  if (url.hostname === "gist.github.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return `https://gist.githubusercontent.com/${parts[0]}/${parts[1]}/raw`;
    }
    throw new Error("That Gist URL does not point at a gist.");
  }

  if (!url.pathname.endsWith(".js")) {
    throw new Error("The plugin source must be a .js file.");
  }
  return url.href;
}

export function isSourceAllowed(url, allowlist) {
  const list = Array.isArray(allowlist) ? allowlist : [];
  return list.some((prefix) => typeof prefix === "string" && prefix && url.startsWith(prefix));
}

// Static scan for banned patterns. Returns { ok: true } or
// { ok: false, pattern, error } naming the pattern found.
export function scanSource(source) {
  const text = String(source ?? "");
  for (const pattern of BANNED_PATTERNS) {
    if (text.includes(pattern)) {
      return {
        ok: false,
        pattern,
        error: `Rejected: the plugin contains the banned pattern "${pattern}".`,
      };
    }
  }
  return { ok: true };
}

// Parse the optional manifest comment block at the top of a plugin file:
//   // @plugin name: hello
//   // @plugin version: 1.0.0
//   // @plugin description: ...
//   // @plugin author: ...
//   // @plugin category: fun
//   // @plugin dependencies: axios
export function parsePluginHeader(source) {
  const header = {};
  const text = String(source ?? "");
  for (const match of text.matchAll(/^\s*\/\/\s*@plugin\s+([\w-]+)\s*:\s*(.+?)\s*$/gim)) {
    header[match[1].toLowerCase()] = match[2].trim();
  }
  return header;
}

function packageRoot(specifier) {
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.slice(0, 2).join("/");
  return parts[0];
}

// Static dependency scan: ESM `import ... from 'x'`, dynamic `import('x')`,
// `require('x')`, plus the `// @dependencies:` header. Returns package
// names, excluding Node built-ins, relative paths, and the bot's own utils.
export function detectDependencies(source) {
  const text = String(source ?? "");
  const found = new Set();

  // Header first (it is a comment, so it must be read before stripping).
  const headerDeps = text.match(/^\s*\/\/\s*@dependencies\s*:\s*(.+?)\s*$/im);
  if (headerDeps) {
    for (const dep of headerDeps[1].split(/[,\s]+/)) {
      if (dep) found.add(dep.trim());
    }
  }
  const pluginHeader = parsePluginHeader(text);
  if (pluginHeader.dependencies) {
    for (const dep of pluginHeader.dependencies.split(/[,\s]+/)) {
      if (dep) found.add(dep.trim());
    }
  }

  // Strip comments and string-ish noise is overkill; import/require regexes
  // are specific enough for a tripwire-level scan.
  const patterns = [
    /import\s+[^'"]*?\sfrom\s+['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /import\s+['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      found.add(match[1]);
    }
  }

  const deps = [];
  for (const spec of found) {
    if (!spec) continue;
    if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("data:")) continue;
    if (spec.startsWith("node:")) continue;
    const root = packageRoot(spec);
    if (NODE_BUILTINS.has(root)) continue;
    // The bot's own utils (utils/..., ../utils/...) are internal, not deps.
    if (root === "utils" || spec.includes("/utils/") || spec.startsWith("../")) continue;
    if (!deps.includes(root)) deps.push(root);
  }
  return deps;
}

function isResolvable(specifier) {
  try {
    requireForResolve.resolve(specifier);
    return true;
  } catch {
    return false;
  }
}

// Returns the dependencies that cannot be resolved from this process.
// Never installs anything.
export function findMissingDependencies(deps) {
  return (deps || []).filter((dep) => !isResolvable(dep));
}

// ---------------------------------------------------------------------------
// Module validation
// ---------------------------------------------------------------------------

// Checks a loaded module default-exports a function returning an object
// with a non-empty `cmd` string array and a `handler` function.
export function validatePluginModule(mod) {
  const factory = mod?.default;
  if (typeof factory !== "function") {
    return { ok: false, error: "The plugin must default-export a function." };
  }
  let cmdInfo;
  try {
    cmdInfo = factory();
  } catch (err) {
    return { ok: false, error: `The plugin threw an error when loaded: ${err?.message || err}` };
  }
  if (!cmdInfo || typeof cmdInfo !== "object") {
    return { ok: false, error: "The plugin did not return a command object." };
  }
  if (!Array.isArray(cmdInfo.cmd) || cmdInfo.cmd.length === 0) {
    return { ok: false, error: "The plugin must list at least one command name in `cmd`." };
  }
  for (const alias of cmdInfo.cmd) {
    if (typeof alias !== "string" || alias.trim() === "" || alias !== alias.toLowerCase()) {
      return { ok: false, error: "Command names in `cmd` must be non-empty lower-case strings." };
    }
  }
  if (typeof cmdInfo.handler !== "function") {
    return { ok: false, error: "The plugin must provide a `handler` function." };
  }
  return { ok: true, cmdInfo };
}

// ---------------------------------------------------------------------------
// Stores (same interface, two implementations)
// ---------------------------------------------------------------------------
//
// plugins:  get(name) -> entry | null
//           list() -> entries in install order
//           upsert(entry) / update(name, patch) / remove(name)
// sources:  list() -> [prefix, ...]
//           add(prefix, by) / remove(prefix)
// config:   get(name) -> object ({} when unset)
//           set(name, key, value) / remove(name)
//
// A manifest entry: { _id, file, sourceUrl, sha256, version, description,
//   category, author, commands, bucket, status, enabled, installedAt,
//   failureReason? }

export function createMemoryStores() {
  const plugins = new Map();
  const sources = new Set();
  const config = new Map();

  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));

  return {
    plugins: {
      async get(name) {
        const entry = plugins.get(name);
        return entry ? clone(entry) : null;
      },
      async list() {
        return [...plugins.values()]
          .sort((a, b) => new Date(a.installedAt || 0) - new Date(b.installedAt || 0))
          .map(clone);
      },
      async upsert(entry) {
        plugins.set(entry._id, clone(entry));
        return clone(entry);
      },
      async update(name, patch) {
        const entry = plugins.get(name);
        if (!entry) return null;
        Object.assign(entry, clone(patch));
        return clone(entry);
      },
      async remove(name) {
        return plugins.delete(name);
      },
    },
    sources: {
      async list() {
        return [...sources];
      },
      async add(prefix, by) {
        sources.add(prefix);
        return { _id: prefix, addedBy: by || null, addedAt: new Date().toISOString() };
      },
      async remove(prefix) {
        return sources.delete(prefix);
      },
    },
    config: {
      async get(name) {
        const entry = config.get(name);
        return entry ? clone(entry.config || {}) : {};
      },
      async set(name, key, value) {
        const entry = config.get(name) || { _id: name, config: {} };
        entry.config[key] = value;
        config.set(name, entry);
        return clone(entry.config);
      },
      async remove(name) {
        return config.delete(name);
      },
    },
  };
}

// MongoDB-backed stores. `client` is the shared MongoClient from
// db/client.js (passed in so this module never imports it at the top level).
export function createMongoStores(client) {
  const db = client.db("MyBotDataDB");
  const pluginsCol = db.collection("Plugins");
  const sourcesCol = db.collection("PluginSources");
  const configCol = db.collection("PluginConfig");

  return {
    plugins: {
      async get(name) {
        return pluginsCol.findOne({ _id: name });
      },
      async list() {
        return pluginsCol.find({}).sort({ installedAt: 1 }).toArray();
      },
      async upsert(entry) {
        await pluginsCol.updateOne({ _id: entry._id }, { $set: entry }, { upsert: true });
        return entry;
      },
      async update(name, patch) {
        await pluginsCol.updateOne({ _id: name }, { $set: patch });
        return pluginsCol.findOne({ _id: name });
      },
      async remove(name) {
        const res = await pluginsCol.deleteOne({ _id: name });
        return res.deletedCount > 0;
      },
    },
    sources: {
      async list() {
        const docs = await sourcesCol.find({}).toArray();
        return docs.map((doc) => doc._id);
      },
      async add(prefix, by) {
        const doc = { _id: prefix, addedBy: by || null, addedAt: new Date() };
        await sourcesCol.updateOne({ _id: prefix }, { $set: doc }, { upsert: true });
        return doc;
      },
      async remove(prefix) {
        const res = await sourcesCol.deleteOne({ _id: prefix });
        return res.deletedCount > 0;
      },
    },
    config: {
      async get(name) {
        const doc = await configCol.findOne({ _id: name });
        return doc?.config || {};
      },
      async set(name, key, value) {
        await configCol.updateOne(
          { _id: name },
          { $set: { [`config.${key}`]: value } },
          { upsert: true },
        );
        const doc = await configCol.findOne({ _id: name });
        return doc?.config || {};
      },
      async remove(name) {
        const res = await configCol.deleteOne({ _id: name });
        return res.deletedCount > 0;
      },
    },
  };
}

let defaultStoresPromise = null;

// Lazily creates the MongoDB stores on first use (never at import time, so
// importing this module — e.g. in tests — never touches the live database).
export function getDefaultStores() {
  if (!defaultStoresPromise) {
    defaultStoresPromise = import("../db/client.js").then((mod) =>
      createMongoStores(mod.default),
    );
  }
  return defaultStoresPromise;
}

// The MongoDB-backed stores, as the plugin commands use them:
// `installPluginFromSource({ ..., stores: mongoStores() })`,
// `listPlugins(mongoStores())`, and so on. Returns a promise of the stores;
// every manager method awaits its `stores` argument, so a promise works
// anywhere a store object does.
export function mongoStores() {
  return getDefaultStores();
}

// ---------------------------------------------------------------------------
// Restricted plugin context
// ---------------------------------------------------------------------------

// Builds the restricted ctx a plugin handler receives. The plugin never
// sees the raw socket, session credentials, env vars, or the Mongo client.
export function buildPluginContext({ sock, msg, from, args, msgInfoObj, plugin, config }) {
  const info = msgInfoObj || {};
  const chatJid = from || msg?.key?.remoteJid || "";
  const isGroup = info.isGroup ?? chatJid.endsWith("@g.us");
  const send = info.sendMessageWTyping || (sock ? sock.sendMessage?.bind(sock) : null);

  const reply = async (payload, options) => {
    const message = typeof payload === "string" ? { text: payload } : payload;
    if (!send) {
      console.warn("[plugins] No send function available for plugin reply, dropping message.");
      return null;
    }
    return send(chatJid, message, options ?? (msg ? { quoted: msg } : undefined));
  };

  return {
    reply,
    args: Array.isArray(args) ? args : [],
    text: Array.isArray(args) ? args.join(" ") : "",
    from: chatJid,
    senderJid: info.senderJid || msg?.key?.participant || msg?.key?.remoteJid || "",
    senderName: info.updateName || msg?.pushName || "",
    isGroup,
    groupId: isGroup ? chatJid : null,
    prefix: info.prefix || process.env.PREFIX || DEFAULT_PREFIX,
    config: config || {},
    plugin: { name: plugin?.name || plugin?._id || "unknown", version: plugin?.version || "0.0.0" },
  };
}

// ---------------------------------------------------------------------------
// Plugin manager
// ---------------------------------------------------------------------------

export class PluginManager {
  constructor({ stores, registry, pluginsDir, fetchImpl } = {}) {
    // `stores` may be a ready store object or a promise of one (the lazy
    // MongoDB stores). Nothing touches the database until first use.
    this._stores = stores || null;
    this.registry = registry || commandRegistry;
    this.pluginsDir = pluginsDir || DEFAULT_PLUGINS_DIR;
    this.fetchImpl = fetchImpl || globalThis.fetch?.bind(globalThis);
    // name -> { manifest, commands, file, bucket, cmdInfo, handler }
    this.loaded = new Map();
  }

  async _getStores() {
    if (!this._stores) this._stores = getDefaultStores();
    return this._stores;
  }

  // -- allowlist ------------------------------------------------------------

  async listSources(stores) {
    const s = await (stores || this._getStores());
    let list = await s.sources.list();
    if (list.length === 0) {
      // Seed the default allowlist entry lazily, never at import time.
      await s.sources.add(DEFAULT_SOURCE_PREFIX, "system");
      list = await s.sources.list();
    }
    return list;
  }

  async addSource(prefix, by, stores) {
    const s = await (stores || this._getStores());
    if (typeof prefix !== "string" || !prefix.startsWith("https://")) {
      throw new Error("A source prefix must be an HTTPS URL.");
    }
    // Seed the default entry first so the collection is never left with a
    // single custom prefix and no default.
    await this.listSources(s);
    return s.sources.add(prefix, by);
  }

  async removeSource(prefix, stores) {
    const s = await (stores || this._getStores());
    return s.sources.remove(prefix);
  }

  // -- manifest / config ----------------------------------------------------

  async listPlugins(stores) {
    const s = await (stores || this._getStores());
    return s.plugins.list();
  }

  async getPlugin(name, stores) {
    const s = await (stores || this._getStores());
    return s.plugins.get(name);
  }

  async getPluginConfig(name, stores) {
    const s = await (stores || this._getStores());
    return s.config.get(name);
  }

  async setPluginConfig(name, key, value, stores) {
    const s = await (stores || this._getStores());
    if (!key) throw new Error("A config key is required.");
    return s.config.set(name, key, value);
  }

  async setEnabled(name, enabled, stores) {
    const s = await (stores || this._getStores());
    const entry = await s.plugins.get(name);
    if (!entry) throw new Error(`No plugin named "${name}" is installed.`);
    const want = Boolean(enabled);
    await s.plugins.update(name, { enabled: want, status: want ? entry.status : "disabled" });
    if (!want) {
      this._unregisterLoaded(name);
      await s.plugins.update(name, { status: "disabled" });
    } else if (!this.loaded.has(name)) {
      await this.loadPlugin(name, s);
    }
    return s.plugins.get(name);
  }

  // -- install --------------------------------------------------------------

  async installPluginFromSource({ url, name, fetchImpl, stores } = {}) {
    const s = await (stores || this._getStores());
    const fetchFn = fetchImpl || this.fetchImpl;
    if (typeof fetchFn !== "function") {
      throw new Error("No fetch implementation is available to download the plugin.");
    }

    const normalized = normalizeSourceUrl(url);
    const allowlist = await this.listSources(s);
    if (!isSourceAllowed(normalized, allowlist)) {
      throw new Error(
        `That source is not on the allowlist. Add it first with -plugins allow add ${new URL(normalized).origin}/`,
      );
    }

    const res = await fetchFn(normalized);
    if (!res || !res.ok) {
      throw new Error(`Could not download the plugin (HTTP ${res?.status || "unknown"}).`);
    }
    const source = await res.text();
    if (Buffer.byteLength(source, "utf8") > MAX_PLUGIN_BYTES) {
      throw new Error(`The plugin file is larger than the 200 KB limit.`);
    }

    const scan = scanSource(source);
    if (!scan.ok) throw new Error(scan.error);

    const deps = detectDependencies(source);
    const missing = findMissingDependencies(deps);
    if (missing.length > 0) {
      throw new Error(
        `The plugin needs packages that are not installed: ${missing.join(", ")}. ` +
          `Install them first, then install the plugin again. Dependencies are never installed automatically.`,
      );
    }

    const header = parsePluginHeader(source);
    const pluginName = (name || header.name || "").trim();
    if (!pluginName || !VALID_PLUGIN_NAME.test(pluginName)) {
      throw new Error(
        "The plugin needs a valid name (letters, numbers, - and _, starting with a letter or number). " +
          "Pass one with -install <url> <name> or add a `// @plugin name:` line to the file.",
      );
    }

    // Validate by importing the source from a uniquely named copy inside
    // plugins/, then deleting it. It must live there (not in a temp dir)
    // so relative imports inside the plugin resolve against plugins/ —
    // and a unique name avoids Bun's file-URL module cache serving a
    // stale copy. This import only checks the module shape; its commands
    // are never registered here, so validation cannot touch the live bot.
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const tmpFile = path.join(
      this.pluginsDir,
      `.${pluginName}.validate-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2)}.js`,
    );
    try {
      await fs.writeFile(tmpFile, source, "utf8");
      const mod = await import(pathToFileURL(tmpFile).href);
      const validation = validatePluginModule(mod);
      if (!validation.ok) throw new Error(`The plugin is not a valid command: ${validation.error}`);
      var cmdInfo = validation.cmdInfo;
    } finally {
      await fs.rm(tmpFile, { force: true });
    }

    const fileName = `${pluginName}.js`;
    const filePath = path.join(this.pluginsDir, fileName);
    await fs.writeFile(filePath, source, "utf8");

    const manifest = {
      _id: pluginName,
      file: fileName,
      sourceUrl: normalized,
      sha256: sha256(source),
      version: header.version || "0.0.0",
      description: header.description || cmdInfo.desc || "",
      category: header.category || cmdInfo.category || "misc",
      author: header.author || "",
      commands: [...cmdInfo.cmd],
      bucket: "public",
      status: "loaded",
      enabled: true,
      installedAt: new Date().toISOString(),
    };
    await s.plugins.upsert(manifest);

    // Load it for real now that the file and manifest are in place. A load
    // failure is recorded on the manifest instead of throwing the install.
    const loaded = await this.loadPlugin(pluginName, s);
    if (!loaded.ok) {
      await s.plugins.update(pluginName, { status: "failed", failureReason: loaded.error });
      throw new Error(`Installed but failed to load: ${loaded.error}`);
    }
    return s.plugins.get(pluginName);
  }

  // -- load / reload / remove ------------------------------------------------

  _unregisterLoaded(name) {
    const record = this.loaded.get(name);
    if (!record) return;
    for (const alias of record.commands) {
      this.registry.unregister(record.bucket, alias);
    }
    this.loaded.delete(name);
  }

  _wrapHandler({ manifest, cmdInfo }) {
    const manager = this;
    // The registry/dispatcher call handlers as
    // (sock, msg, from, args, msgInfoObj). The plugin only ever sees the
    // restricted ctx built here, and its errors become a short reply
    // instead of crashing the bot.
    return async (sock, msg, from, args, msgInfoObj) => {
      const config = await manager.getPluginConfig(manifest._id).catch(() => ({}));
      const ctx = buildPluginContext({
        sock,
        msg,
        from,
        args,
        msgInfoObj,
        plugin: manifest,
        config,
      });
      try {
        return await cmdInfo.handler(ctx);
      } catch (err) {
        console.error(`[plugins] Plugin "${manifest._id}" failed:`, err?.message || err);
        try {
          await ctx.reply("Sorry, that plugin ran into a problem. Please try again later.");
        } catch {
          // Reply failed too; nothing more to do.
        }
        return null;
      }
    };
  }

  async loadPlugin(name, stores) {
    const s = await (stores || this._getStores());
    const entry = await s.plugins.get(name);
    if (!entry) return { ok: false, name, error: `No plugin named "${name}" is installed.` };
    if (entry.enabled === false) {
      await s.plugins.update(name, { status: "disabled" });
      return { ok: false, name, error: `Plugin "${name}" is disabled.` };
    }

    const filePath = path.join(this.pluginsDir, entry.file || `${name}.js`);
    let source;
    try {
      source = await fs.readFile(filePath, "utf8");
    } catch {
      const error = `Plugin file "${entry.file || `${name}.js`}" is missing. Reinstall the plugin.`;
      await s.plugins.update(name, { status: "failed", failureReason: error });
      return { ok: false, name, error };
    }

    // Checksum verified on every load. A changed file is refused.
    const checksum = sha256(source);
    if (entry.sha256 && checksum !== entry.sha256) {
      const error =
        `Plugin "${name}" changed since it was installed (checksum mismatch). ` +
        `Reinstall it to accept the new version.`;
      await s.plugins.update(name, { status: "failed", failureReason: error });
      return { ok: false, name, error };
    }

    let mod;
    // Bun ignores the query string when caching file-URL imports, so the
    // old `?v=${Date.now()}` trick does NOT bust the cache: a reload would
    // silently serve the previously imported module. Importing a uniquely
    // named copy in the same directory instead guarantees fresh code, and
    // relative imports inside the plugin still resolve inside plugins/.
    // The copy is deleted right after the import; the evaluated module
    // stays in memory.
    const copyPath = path.join(
      this.pluginsDir,
      `.${name}.reload-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2)}.js`,
    );
    try {
      await fs.copyFile(filePath, copyPath);
      mod = await import(pathToFileURL(copyPath).href);
    } catch (err) {
      const error = `Plugin "${name}" could not be imported: ${err?.message || err}`;
      await s.plugins.update(name, { status: "failed", failureReason: error });
      return { ok: false, name, error };
    } finally {
      await fs.rm(copyPath, { force: true }).catch(() => {});
    }

    const validation = validatePluginModule(mod);
    if (!validation.ok) {
      await s.plugins.update(name, { status: "failed", failureReason: validation.error });
      return { ok: false, name, error: validation.error };
    }
    const cmdInfo = validation.cmdInfo;

    // Drop any previous registration of this plugin before re-registering.
    this._unregisterLoaded(name);
    const bucket = entry.bucket || "public";
    const wrapped = {
      ...cmdInfo,
      handler: this._wrapHandler({ manifest: entry, cmdInfo }),
    };
    const { registered, skipped } = this.registry.registerCommand(bucket, wrapped);
    if (registered.length === 0) {
      const error =
        `Plugin "${name}" could not register: ` +
        (skipped.length > 0
          ? `command "${skipped[0]}" already exists.`
          : "no commands registered.");
      await s.plugins.update(name, { status: "failed", failureReason: error });
      return { ok: false, name, error };
    }

    this.loaded.set(name, {
      manifest: entry,
      commands: registered,
      file: entry.file || `${name}.js`,
      bucket,
      cmdInfo,
    });
    await s.plugins.update(name, {
      status: "loaded",
      failureReason: null,
      commands: [...cmdInfo.cmd],
    });
    return { ok: true, name, commands: registered };
  }

  async loadAllPlugins(stores) {
    const s = await (stores || this._getStores());
    const entries = await s.plugins.list();
    const results = [];
    for (const entry of entries) {
      try {
        results.push(await this.loadPlugin(entry._id, s));
      } catch (err) {
        // One bad plugin never throws the whole load.
        const error = err?.message || String(err);
        await s.plugins
          .update(entry._id, { status: "failed", failureReason: error })
          .catch(() => {});
        console.error(`[plugins] Failed to load "${entry._id}":`, error);
        results.push({ ok: false, name: entry._id, error });
      }
    }
    return results;
  }

  async reloadPlugin(name, stores) {
    const s = await (stores || this._getStores());
    this._unregisterLoaded(name);
    return this.loadPlugin(name, s);
  }

  async reloadAllPlugins(stores) {
    const s = await (stores || this._getStores());
    const entries = await s.plugins.list();
    const results = [];
    for (const entry of entries) {
      try {
        results.push(await this.reloadPlugin(entry._id, s));
      } catch (err) {
        const error = err?.message || String(err);
        console.error(`[plugins] Failed to reload "${entry._id}":`, error);
        results.push({ ok: false, name: entry._id, error });
      }
    }
    return results;
  }

  async removePlugin(name, stores) {
    const s = await (stores || this._getStores());
    const entry = await s.plugins.get(name);
    if (!entry) return { ok: false, error: `No plugin named "${name}" is installed.` };
    this._unregisterLoaded(name);
    const filePath = path.join(this.pluginsDir, entry.file || `${name}.js`);
    await fs.rm(filePath, { force: true });
    await s.plugins.remove(name);
    await s.config.remove(name);
    return { ok: true, name };
  }
}

// Default manager used by the loader and (later) the plugin commands. Its
// stores resolve lazily to MongoDB, so importing this module never opens a
// database connection.
export const pluginManager = new PluginManager();

// Convenience wrappers over the default manager, for callers that do not
// need their own instance.
export const loadPlugin = (name, stores) => pluginManager.loadPlugin(name, stores);
export const loadAllPlugins = (stores) => pluginManager.loadAllPlugins(stores);
export const reloadPlugin = (name, stores) => pluginManager.reloadPlugin(name, stores);
export const reloadAllPlugins = (stores) => pluginManager.reloadAllPlugins(stores);
export const removePlugin = (name, stores) => pluginManager.removePlugin(name, stores);
export const listPlugins = (stores) => pluginManager.listPlugins(stores);
export const getPlugin = (name, stores) => pluginManager.getPlugin(name, stores);
export const setEnabled = (name, enabled, stores) =>
  pluginManager.setEnabled(name, enabled, stores);
export const installPluginFromSource = (opts) => pluginManager.installPluginFromSource(opts);
export const getPluginConfig = (name, stores) => pluginManager.getPluginConfig(name, stores);
export const setPluginConfig = (name, key, value, stores) =>
  pluginManager.setPluginConfig(name, key, value, stores);
export const listSources = (stores) => pluginManager.listSources(stores);
export const addSource = (prefix, by, stores) => pluginManager.addSource(prefix, by, stores);
export const removeSource = (prefix, stores) => pluginManager.removeSource(prefix, stores);
