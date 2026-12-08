// Stage 10 final verification invariants (static checks, no bot imports).
// These assert the headline facts the transformation promises, by reading
// the files on disk instead of trusting the loader maps or the docs.
// Plain English, no em dashes.
import { describe, test, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function commandInventory() {
  const files = [];
  const keys = new Set();
  const dups = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".js")) {
        const src = fs.readFileSync(p, "utf8");
        const m = src.match(/cmd:\s*\[([^\]]*)\]/);
        if (!m) continue;
        files.push(p);
        for (const quoted of m[1].match(/"([^"]+)"/g) || []) {
          const key = quoted.slice(1, -1);
          if (keys.has(key)) dups.push(key);
          keys.add(key);
        }
      }
    }
  };
  walk(path.join(ROOT, "commands"));
  return { files, keys, dups };
}

describe("stage 10 headline invariants", () => {
  test("command inventory is 161 files, 291 keys, 0 duplicates", () => {
    const { files, keys, dups } = commandInventory();
    expect(files.length).toBe(161);
    expect(keys.size).toBe(291);
    expect(dups).toEqual([]);
  });

  test("README states the same counts the code has", () => {
    const readme = read("README.md");
    expect(readme).toContain("161 command files");
    expect(readme).toContain("291");
  });

  test("orphaned env vars are gone from example and deploy configs", () => {
    const orphans = [
      "SEARCH_ENGINE_KEY",
      "GOOGLE_API_KEY_SEARCH",
      "VIDEO_FORWARD_FROM_JID",
      "VIDEO_FORWARD_TO_JID",
    ];
    for (const file of [".env.example", "render.yaml", "app.json", "template.json"]) {
      const src = read(file);
      for (const key of orphans) expect(src).not.toContain(key);
    }
  });

  test(".gitignore covers live env backups", () => {
    const ignore = read(".gitignore");
    expect(ignore).toContain(".env.bak*");
    expect(ignore).toContain(".env");
    expect(ignore).toContain("authstate-backup*.json");
    expect(ignore).toContain("data/");
  });

  test("-restore plain-message confirm is wired into the dispatcher", () => {
    const events = read("core/events.js");
    expect(events).toContain('import { handleRestoreConfirm } from "../commands/owner/restore.js"');
    expect(events).toContain("handleRestoreConfirm(sock, msg)");
    const restore = read("commands/owner/restore.js");
    expect(restore).not.toContain("until it is wired");
  });

  test("brand art is the A emblem, not the old T", () => {
    for (const file of [
      "assets/logo.svg",
      "assets/banner.svg",
      "scripts/generate-brand-assets.py",
      "README.md",
    ]) {
      expect(read(file)).not.toContain("T emblem");
    }
    expect(read("assets/logo.svg")).toContain("A emblem");
    expect(exists("assets/logo.svg")).toBe(true);
    expect(exists("assets/banner.svg")).toBe(true);
    expect(exists("website/assets/logo.svg")).toBe(true);
    expect(exists("website/assets/banner.svg")).toBe(true);
  });

  test("device-3 backup header is consistent with its contents", () => {
    const backup = JSON.parse(
      read("authstate-backup-device3-1796671057107.json"),
    );
    expect(backup.format).toBe("alphabolt-authstate-backup");
    expect(backup.identity).toBe("15519003377:3@s.whatsapp.net");
    expect(backup.documentCount).toBe(1693);
    expect(backup.documents.length).toBe(backup.documentCount);
    const creds = backup.documents.find((d) => d._id === "creds");
    expect(creds).toBeDefined();
    expect(JSON.parse(creds.value).me.id).toBe(backup.identity);
  });

  test("deploy configs parse and name the same start command", () => {
    for (const file of ["app.json", "template.json", "railway.json", "package.json"]) {
      expect(() => JSON.parse(read(file))).not.toThrow();
    }
    expect(read("Procfile")).toContain("bun --smol index.js");
    expect(read("Dockerfile")).toContain("bun --smol index.js");
    expect(read("render.yaml")).toContain("bun --smol index.js");
    expect(read("index.js")).toContain("/health");
  });

  test("stage docs exist and the verification report is present", () => {
    for (const file of [
      "TRANSFORMATION-AUDIT.md",
      "SESSION-GUIDE.md",
      "PLUGIN-SYSTEM.md",
      "LANGUAGE-SYSTEM.md",
      "DATABASE-AND-SESSION-STORAGE.md",
      "DEPLOYMENT.md",
      "DASHBOARD.md",
      "docs/USER-GUIDE.md",
      "STAGE10-VERIFICATION.md",
    ]) {
      expect(exists(file)).toBe(true);
    }
  });
});
