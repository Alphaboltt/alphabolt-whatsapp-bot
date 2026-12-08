// Docs checks (Stage 9): README and doc links resolve, the command count
// stated in the README matches the loader, and no stale branding or pasted
// secret lands in a doc.
//
// Rules, so a future failure is easy to read:
//
// (a) Links. Every relative markdown link in README.md, the seven root
// stage docs, and docs/*.md must resolve to a file that exists in the
// repo. External http(s) links, mailto links, and # anchors are skipped:
// this test checks the repo, not the internet. Fenced code blocks are
// stripped first, so a link-shaped string in a code example is not
// treated as a link. NOTE: docs/USER-GUIDE.md and assets/logo.svg and
// assets/banner.png are created by other Stage 9 workers in parallel.
// Until they land, this test fails on exactly those three links. That
// is expected: the coordinator re-runs the suite after all workers
// finish. Do not "fix" it by removing the links.
//
// (b) Command count. The README states its counts in one stable
// sentence ("155 command files, 284 command names including aliases").
// The test reads both numbers out of that sentence and compares them
// with the real counts: .js files under commands/, and the loader's
// registered keys (the same source the loader test uses, with the same
// mongodb stub, so no live database is touched). If the README wording
// changes, update the regexes here to match the new sentence.
//
// (c) Banned strings, over README.md, the seven root stage docs,
// docs/*.md, and website/*.html:
//   - "Eva" as a capitalised whole word: the bot's old name. The only
//     legitimate "eva" strings are the lowercase command aliases
//     cleareva, reseteva and forgeteva, which never match the
//     capitalised word-boundary pattern. "eval(", "evaluate" and
//     similar words do not match either.
//   - "Queen-Riam" (any case): allowed only in
//     queen-riam-pair-method.md, the clearly labelled reference note.
//   - 40 or more consecutive hex characters: a pasted token, key, or
//     session value looks like this. Docs only ever show the
//     "ALPHABOLT~..." placeholder, which is base64url, not hex, and
//     the long percent-encoded deploy button URLs never run 40 hex
//     characters in a row, so this rule has no false positives in
//     the current docs. If a doc ever needs a real example hash, add
//     it to an allowlist here instead of weakening the rule.
//
// Files outside this scan still mention Queen-Riam on purpose and are
// left alone: the internal TRANSFORMATION-AUDIT.md and
// queen-riam-merge-plan.md (historical records), and "Queen-Riam
// merge, Phase 1" provenance comments in code.
import { describe, test, expect, mock } from "bun:test";

mock.module("mongodb", () => ({
  MongoClient: class FakeMongoClient {
    async connect() {
      return this;
    }
    db() {
      return {
        listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
        createCollection: async () => ({}),
        collection: () => ({ createIndex: async () => ({}) }),
      };
    }
  },
  ServerApiVersion: { v1: "1" },
}));

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const ROOT_DOCS = [
  "README.md",
  "SESSION-GUIDE.md",
  "DEPLOYMENT.md",
  "PLUGIN-SYSTEM.md",
  "LANGUAGE-SYSTEM.md",
  "DATABASE-AND-SESSION-STORAGE.md",
  "DASHBOARD.md",
  "queen-riam-pair-method.md",
];

function docFiles() {
  const files = ROOT_DOCS.map((f) => path.join(repoRoot, f));
  const docsDir = path.join(repoRoot, "docs");
  if (fs.existsSync(docsDir)) {
    for (const f of fs.readdirSync(docsDir).sort()) {
      if (f.endsWith(".md")) files.push(path.join(docsDir, f));
    }
  }
  return files.filter((f) => fs.existsSync(f));
}

function websiteFiles() {
  const dir = path.join(repoRoot, "website");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => path.join(dir, f));
}

function stripCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, "");
}

function extractLocalLinks(text) {
  const links = [];
  const re = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/i.test(target)) continue;
    links.push(target.split("#")[0]);
  }
  return links;
}

describe("docs links", () => {
  test("every relative link in README.md and docs/*.md resolves to a file", () => {
    const missing = [];
    for (const doc of docFiles()) {
      const text = stripCodeBlocks(fs.readFileSync(doc, "utf8"));
      for (const target of extractLocalLinks(text)) {
        if (!target) continue;
        const resolved = path.resolve(path.dirname(doc), target);
        if (!fs.existsSync(resolved)) {
          missing.push(`${path.relative(repoRoot, doc)} -> ${target}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("README command count", () => {
  test("the counts stated in the README match the loader", async () => {
    const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
    const filesMatch = readme.match(/(\d+)\s+command files/);
    const keysMatch = readme.match(/(\d+)\s+command names/);
    expect(filesMatch).not.toBeNull();
    expect(keysMatch).not.toBeNull();

    let fileCount = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js")) fileCount += 1;
      }
    };
    walk(path.join(repoRoot, "commands"));

    const {
      commandsPublic,
      commandsMembers,
      commandsAdmins,
      commandsOwners,
      commandsReadyPromise,
    } = await import("../utils/commandLoader.js");
    await commandsReadyPromise;
    const keyCount =
      Object.keys(commandsPublic).length +
      Object.keys(commandsMembers).length +
      Object.keys(commandsAdmins).length +
      Object.keys(commandsOwners).length;

    expect(Number(filesMatch[1])).toBe(fileCount);
    expect(Number(keysMatch[1])).toBe(keyCount);
  }, 60000);
});

describe("docs banned strings", () => {
  test("no stale branding or pasted secret in docs or website pages", () => {
    const files = [...docFiles(), ...websiteFiles()];
    expect(files.length).toBeGreaterThan(0);
    const problems = [];
    for (const file of files) {
      const rel = path.relative(repoRoot, file);
      const text = fs.readFileSync(file, "utf8");
      if (/\bEva\b/.test(text)) {
        problems.push(`${rel}: contains "Eva" (old bot name)`);
      }
      if (rel !== "queen-riam-pair-method.md" && /queen-riam/i.test(text)) {
        problems.push(`${rel}: contains "Queen-Riam"`);
      }
      const hex = text.match(/[0-9a-f]{40,}/i);
      if (hex) {
        problems.push(`${rel}: contains a ${hex[0].length}-character hex string`);
      }
    }
    expect(problems).toEqual([]);
  });
});
