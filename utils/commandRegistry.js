// Command registry: the single source of truth for command -> handler maps.
//
// The static loader (utils/commandLoader.js) registers every command file here
// at startup, and the dispatcher (core/messages.js) reads the same live maps
// through the loader's exports. Stage 4 (plugin system) will use register and
// unregister to add and remove commands while the bot is running, without
// touching the loader or the dispatcher.
//
// Rules:
// - One flat namespace across all buckets. A key may be registered once only.
// - A duplicate registration warns and does NOT overwrite what is already there.
// - Buckets are the four permission groups, in dispatcher lookup order:
//   public, members, admins, owner.
import { sectionFor } from "./sections.js";

export const BUCKETS = ["public", "members", "admins", "owner"];

// Dispatcher lookup order in core/messages.js: public, then members, then
// admins, then owners. Keep this list in sync with that order.
export const BUCKET_ORDER = ["public", "members", "admins", "owner"];

// Default command prefix. The dispatcher reads process.env.PREFIX and falls
// back to this value; plugins should use it when they build help text.
export const DEFAULT_PREFIX = "-";

const isValidBucket = (bucket) => BUCKETS.includes(bucket);

class CommandRegistry {
  constructor() {
    // Alias -> handler maps. These are plain objects, not Maps, because the
    // dispatcher indexes them directly (commandsPublic[command]).
    this.commands = {
      public: {},
      members: {},
      admins: {},
      owner: {},
    };
    // Help menu detail entries, one per registered command file, in load order.
    this.details = {
      public: [],
      members: [],
      admins: [],
      owner: [],
    };
  }

  // Register one alias in one bucket. Returns true when registered, false
  // when the key already exists somewhere (warns, keeps the old handler).
  register(bucket, key, handler) {
    if (!isValidBucket(bucket)) {
      console.warn(`[registry] Unknown bucket "${bucket}", ignoring command "${key}".`);
      return false;
    }
    if (typeof handler !== "function") {
      console.warn(`[registry] Handler for "${key}" is not a function, ignoring.`);
      return false;
    }
    if (Object.prototype.hasOwnProperty.call(this.commands[bucket], key)) {
      console.warn(
        `[registry] Duplicate command "${key}" in bucket "${bucket}" ignored, existing registration kept.`,
      );
      return false;
    }
    for (const other of BUCKETS) {
      if (other !== bucket && Object.prototype.hasOwnProperty.call(this.commands[other], key)) {
        console.warn(
          `[registry] Command "${key}" is already registered in bucket "${other}", ignoring registration in "${bucket}".`,
        );
        return false;
      }
    }
    this.commands[bucket][key] = handler;
    return true;
  }

  // Register one command file's export: every alias in cmdInfo.cmd plus its
  // help menu detail entry. Returns { registered, skipped } key lists.
  // The detail entry is added only when at least one alias was registered,
  // so a duplicate file never adds a second help entry.
  registerCommand(bucket, cmdInfo) {
    const registered = [];
    const skipped = [];
    if (!cmdInfo || !Array.isArray(cmdInfo.cmd)) {
      console.warn(`[registry] Invalid command info for bucket "${bucket}", ignoring.`);
      return { registered, skipped };
    }
    for (const key of cmdInfo.cmd) {
      if (this.register(bucket, key, cmdInfo.handler)) registered.push(key);
      else skipped.push(key);
    }
    if (registered.length > 0) {
      this.details[bucket].push({
        cmd: cmdInfo.cmd,
        desc: cmdInfo.desc,
        usage: cmdInfo.usage,
        section: sectionFor(cmdInfo.section, bucket),
      });
    }
    return { registered, skipped };
  }

  // Remove one alias from one bucket. Returns true when something was removed.
  // Also drops the help detail entry when none of that command's aliases
  // remain registered in the bucket.
  unregister(bucket, key) {
    if (!isValidBucket(bucket)) return false;
    if (!Object.prototype.hasOwnProperty.call(this.commands[bucket], key)) return false;
    delete this.commands[bucket][key];
    this.details[bucket] = this.details[bucket].filter((detail) =>
      detail.cmd.some((alias) => Object.prototype.hasOwnProperty.call(this.commands[bucket], alias)),
    );
    return true;
  }

  // Handler for one alias in one bucket, or undefined.
  get(bucket, key) {
    if (!isValidBucket(bucket)) return undefined;
    return this.commands[bucket][key];
  }

  // Handler for one alias across all buckets, in dispatcher lookup order.
  // Returns { bucket, handler } or undefined when the key is not registered.
  lookup(key) {
    for (const bucket of BUCKET_ORDER) {
      const handler = this.commands[bucket][key];
      if (handler) return { bucket, handler };
    }
    return undefined;
  }

  has(bucket, key) {
    if (!isValidBucket(bucket)) return false;
    return Object.prototype.hasOwnProperty.call(this.commands[bucket], key);
  }

  // Registered alias keys. list("public") returns that bucket's keys;
  // list() with no bucket returns all four buckets as an object.
  list(bucket) {
    if (bucket === undefined) {
      return {
        public: Object.keys(this.commands.public),
        members: Object.keys(this.commands.members),
        admins: Object.keys(this.commands.admins),
        owner: Object.keys(this.commands.owner),
      };
    }
    if (!isValidBucket(bucket)) return [];
    return Object.keys(this.commands[bucket]);
  }

  // Help menu detail entries for one bucket (a copy), or all buckets.
  listDetails(bucket) {
    if (bucket === undefined) {
      return {
        public: [...this.details.public],
        members: [...this.details.members],
        admins: [...this.details.admins],
        owner: [...this.details.owner],
      };
    }
    if (!isValidBucket(bucket)) return [];
    return [...this.details[bucket]];
  }

  // Number of registered aliases in one bucket, or in all buckets.
  count(bucket) {
    if (bucket === undefined) {
      return BUCKETS.reduce((total, name) => total + Object.keys(this.commands[name]).length, 0);
    }
    if (!isValidBucket(bucket)) return 0;
    return Object.keys(this.commands[bucket]).length;
  }
}

// Shared singleton used by the loader. Stage 4 plugins register here.
const commandRegistry = new CommandRegistry();

export { CommandRegistry, commandRegistry };
