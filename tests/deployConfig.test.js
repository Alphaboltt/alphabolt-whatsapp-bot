// Deploy config validation tests (Stage 7: multi-platform deployment).
//
// What this file checks, all by reading the repo files dynamically (no
// snapshots, so a stale config fails here instead of passing quietly):
//   - every deploy config parses as valid JSON/YAML
//   - every env var a config or deploy button asks for exists in .env.example
//   - deploy buttons in README.md / website/index.html point at this repo
//     (WealthFinanceT/alphabolt-whatsapp-bot, branch main) and at config
//     files that actually exist in the repo
//   - the start command in every config matches package.json ("bun index.js")
//   - the health-check path in every config matches the code's /health
//   - no config or doc file contains an obvious real secret (placeholders
//     such as user:pass@ or your-... are fine)
//   - systemd units, Dockerfile and nginx conf are structurally sound
//
// Safety rules for this file:
// - Read-only. Nothing here writes, deploys, restarts the bot, or touches
//   the network, the live MongoDB, or any session material.
// - Shell syntax checks shell out to `bash -n` (read-only syntax check);
//   they skip if bash is not installed.
// - YAML parsing uses Bun.YAML (built into Bun, no new dependency).
import { describe, test, expect } from "bun:test";
import { readFileSync, existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => existsSync(path.join(ROOT, rel));
const parseJSON = (rel) => JSON.parse(read(rel));
const parseYAML = (rel) => Bun.YAML.parse(read(rel));

const REPO = "WealthFinanceT/alphabolt-whatsapp-bot";

// Every file a deployer could copy a secret into by mistake. Configs get
// the strict secret scan; docs get the connection-string scan only, because
// prose legitimately contains 40-char git SHAs.
const CONFIG_FILES = [
  "Dockerfile",
  "docker-compose.yml",
  "ecosystem.config.cjs",
  "Procfile",
  "build.sh",
  "render.yaml",
  "app.json",
  "template.json",
  "railway.json",
  "heroku.yml",
  "deploy/nginx/wabot.conf",
  "deploy/systemd/whatsapp-bot.service",
  "deploy/systemd/mongod-wa.service",
  "deploy/systemd/redis-wa.service",
  "deploy/systemd/install.sh",
  ".dockerignore",
  ".gitignore",
];
const DOC_FILES = [...CONFIG_FILES, "DEPLOYMENT.md", "README.md", "website/index.html", ".env.example"];

// ── .env.example ────────────────────────────────────────────────────────────

function envExampleKeys() {
  const keys = new Set();
  for (const line of read(".env.example").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    expect(eq, `.env.example line is not KEY=VALUE: ${trimmed}`).toBeGreaterThan(0);
    const key = trimmed.slice(0, eq).trim();
    expect(key).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(keys.has(key), `.env.example defines ${key} twice`).toBe(false);
    keys.add(key);
  }
  return keys;
}

describe("deploy configs parse", () => {
  test("JSON configs parse", () => {
    for (const f of ["app.json", "template.json", "railway.json"]) {
      expect(() => parseJSON(f), `${f} must be valid JSON`).not.toThrow();
    }
  });

  test("YAML configs parse", () => {
    for (const f of ["render.yaml", "docker-compose.yml", "heroku.yml"]) {
      expect(() => parseYAML(f), `${f} must be valid YAML`).not.toThrow();
    }
  });

  test(".env.example parses as KEY=VALUE lines with unique keys", () => {
    const keys = envExampleKeys();
    expect(keys.size).toBeGreaterThan(40);
    // Worker B added this; the session-import flow depends on deployers seeing it.
    expect(keys.has("SESSION_ID")).toBe(true);
  });

  test("ecosystem.config.cjs is valid JS (node --check equivalent)", () => {
    // Bun parses the file on import; a syntax error fails the test.
    expect(() => read("ecosystem.config.cjs")).not.toThrow();
    const proc = Bun.spawnSync(["node", "--check", path.join(ROOT, "ecosystem.config.cjs")]);
    expect(proc.exitCode).toBe(0);
  });
});

describe("env var coverage: every var a config asks for is in .env.example", () => {
  test("app.json env vars", () => {
    const keys = envExampleKeys();
    const missing = Object.keys(parseJSON("app.json").env).filter((k) => !keys.has(k));
    expect(missing).toEqual([]);
  });

  test("render.yaml envVars", () => {
    const keys = envExampleKeys();
    const render = parseYAML("render.yaml");
    const vars = render.services[0].envVars.map((v) => v.key);
    expect(vars.length).toBeGreaterThan(0);
    expect(vars.filter((k) => !keys.has(k))).toEqual([]);
  });

  test("template.json variables", () => {
    const keys = envExampleKeys();
    const tpl = parseJSON("template.json");
    const vars = Object.keys(tpl.services["alphabolt-whatsapp-bot"].variables);
    expect(vars.filter((k) => !keys.has(k))).toEqual([]);
  });

  test("railway.json declares no env vars of its own (they come from template.json)", () => {
    const railway = parseJSON("railway.json");
    expect(railway.build.builder).toBe("DOCKERFILE");
    expect(railway.deploy).toBeDefined();
  });

  test("deploy-button env lists in README.md and website/index.html", () => {
    const keys = envExampleKeys();
    for (const f of ["README.md", "website/index.html"]) {
      const text = read(f);
      const listed = new Set();
      for (const m of text.matchAll(/envs=([A-Z_,%0-9]+)/g)) {
        for (const v of decodeURIComponent(m[1]).split(",")) if (v) listed.add(v);
      }
      for (const m of text.matchAll(/env%5B([A-Z_]+)%5D/g)) listed.add(m[1]);
      expect(listed.size).toBeGreaterThan(0);
      expect([...listed].filter((k) => !keys.has(k))).toEqual([]);
    }
  });
});

describe("deploy buttons point at this repo and existing files", () => {
  const BUTTON_FILES = {
    railway: ["railway.json", "template.json", "Dockerfile"],
    heroku: ["heroku.yml", "app.json", "Dockerfile"],
    render: ["render.yaml", "Dockerfile"],
    koyeb: ["Dockerfile"],
  };

  for (const f of ["README.md", "website/index.html"]) {
    test(`${f}: buttons reference ${REPO} on branch main`, () => {
      const text = read(f);
      // Every deploy URL that names a repo must name this repo.
      const repoRefs = [
        ...text.matchAll(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/g),
        ...text.matchAll(/repository=github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/g),
      ].map((m) => m[1].replace(/\.git$/, ""));
      expect(repoRefs.length).toBeGreaterThan(0);
      for (const ref of repoRefs) expect(ref).toBe(REPO);
      // No button may point at a different branch.
      for (const m of text.matchAll(/branch=([A-Za-z0-9_.-]+)/g)) {
        expect(m[1]).toBe("main");
      }
      for (const m of text.matchAll(/template=https[^ \s")]+github\.com%2F([^%&]+)%2F([^%&]+)/g)) {
        expect(`${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`).toBe(REPO);
      }
    });

    test(`${f}: every deploy button is present`, () => {
      const text = read(f);
      for (const host of ["railway.com", "heroku.com/deploy", "render.com/deploy", "app.koyeb.com/deploy"]) {
        expect(text.includes(host), `${f} is missing the ${host} deploy button`).toBe(true);
      }
    });
  }

  test("config files each button relies on exist", () => {
    for (const [platform, files] of Object.entries(BUTTON_FILES)) {
      for (const file of files) {
        expect(exists(file), `${platform} button needs ${file}, which is missing`).toBe(true);
      }
    }
    expect(exists("deploy/nginx/wabot.conf")).toBe(true);
    expect(exists("deploy/systemd/install.sh")).toBe(true);
  });

  test("app.json repository and template.json source name this repo", () => {
    expect(parseJSON("app.json").repository).toBe(`https://github.com/${REPO}`);
    const tpl = parseJSON("template.json");
    expect(tpl.services["alphabolt-whatsapp-bot"].source.repo).toBe(REPO);
    expect(tpl.services["alphabolt-whatsapp-bot"].source.branch).toBe("main");
    expect(tpl.services["alphabolt-whatsapp-bot"].source.type).toBe("github");
  });
});

describe("start command matches package.json", () => {
  const startScript = () => parseJSON("package.json").scripts.start;

  test("package.json start is bun index.js", () => {
    expect(startScript()).toBe("bun index.js");
  });

  // "bun index.js" with an optional --smol flag (start:production) is the
  // one accepted form; anything else (node, a different file) is a drift.
  const runsBot = (cmd, label) => {
    expect(cmd, label).toMatch(/bun\s+(--smol\s+)?index\.js/);
    expect(cmd, label).not.toMatch(/\bnode\s+index\.js/);
  };

  test("Procfile", () => {
    runsBot(read("Procfile").trim().replace(/^web:\s*/, ""), "Procfile");
  });

  test("heroku.yml run.web", () => {
    runsBot(parseYAML("heroku.yml").run.web, "heroku.yml run.web");
  });

  test("render.yaml dockerCommand", () => {
    const render = parseYAML("render.yaml");
    expect(render.services[0].env).toBe("docker");
    expect(render.services[0].dockerfilePath).toBe("./Dockerfile");
    runsBot(render.services[0].dockerCommand, "render.yaml dockerCommand");
  });

  test("railway.json and template.json startCommand", () => {
    runsBot(parseJSON("railway.json").deploy.startCommand, "railway.json");
    runsBot(
      parseJSON("template.json").services["alphabolt-whatsapp-bot"].deploy.startCommand,
      "template.json",
    );
  });

  test("ecosystem.config.cjs runs index.js under bun", () => {
    const text = read("ecosystem.config.cjs");
    expect(text).toMatch(/script:\s*"index\.js"/);
    expect(text).toMatch(/interpreter:\s*"bun"/);
  });

  test("Dockerfile CMD runs index.js under bun (via setpriv when present)", () => {
    const text = read("Dockerfile");
    expect(text).toMatch(/FROM oven\/bun:/);
    expect(text).toMatch(/EXPOSE 8000/);
    expect(text).toMatch(/bun\s+(--smol\s+)?index\.js/);
    expect(text).toMatch(/COPY package\.json bun\.lock/);
  });
});

describe("health-check path matches the code", () => {
  test("index.js serves GET /health returning { ok: true }", () => {
    const text = read("index.js");
    expect(text).toMatch(/app\.get\("\/health",\s*\(_req,\s*res\)\s*=>\s*res\.json\(\{\s*ok:\s*true\s*\}\)\)/);
    expect(text).toMatch(/const port = process\.env\.PORT \|\| process\.env\.SERVER_PORT \|\| 8000/);
  });

  test("routes/admin.js serves public GET /api/status", () => {
    const text = read("routes/admin.js");
    expect(text).toMatch(/router\.get\("\/api\/status"/);
    expect(text).toMatch(/Public bot status/);
  });

  test("every config healthcheck uses /health", () => {
    const render = parseYAML("render.yaml");
    expect(render.services[0].healthCheckPath).toBe("/health");
    const railway = parseJSON("railway.json");
    expect(railway.deploy.healthcheckPath).toBe("/health");
    const tpl = parseJSON("template.json");
    expect(tpl.services["alphabolt-whatsapp-bot"].deploy.healthcheckPath).toBe("/health");
    const compose = parseYAML("docker-compose.yml");
    const hc = compose.services["whatsapp-bot"].healthcheck.test.join(" ");
    expect(hc).toContain("/health");
  });

  test("docker-compose port default and nginx upstream agree (8080)", () => {
    const compose = parseYAML("docker-compose.yml");
    const mapping = compose.services["whatsapp-bot"].ports[0];
    expect(mapping).toContain("8080");
    expect(read("deploy/nginx/wabot.conf")).toContain("server 127.0.0.1:8080;");
  });
});

describe("systemd units are structurally sound", () => {
  for (const unit of [
    "deploy/systemd/whatsapp-bot.service",
    "deploy/systemd/mongod-wa.service",
    "deploy/systemd/redis-wa.service",
  ]) {
    test(`${unit} has [Unit], [Service], [Install] and an ExecStart`, () => {
      const text = read(unit);
      for (const section of ["[Unit]", "[Service]", "[Install]"]) {
        expect(text.includes(section), `${unit} is missing ${section}`).toBe(true);
      }
      expect(text).toMatch(/^ExecStart=\S+/m);
      expect(text).toMatch(/^Restart=always/m);
    });
  }

  test("whatsapp-bot.service starts bun index.js and requires the local mongo unit", () => {
    const text = read("deploy/systemd/whatsapp-bot.service");
    expect(text).toMatch(/^ExecStart=\S*bun index\.js/m);
    expect(text).toMatch(/^Requires=mongod-wa\.service/m);
    expect(text).toMatch(/^After=.*mongod-wa\.service/m);
  });
});

describe("shell scripts parse", () => {
  test("build.sh and deploy/systemd/install.sh pass bash -n", () => {
    const bash = Bun.which("bash");
    if (!bash) {
      console.warn("bash not found, skipping shell syntax checks");
      return;
    }
    for (const f of ["build.sh", "deploy/systemd/install.sh"]) {
      const proc = Bun.spawnSync([bash, "-n", path.join(ROOT, f)]);
      expect(proc.exitCode, `${f} must pass bash -n`).toBe(0);
    }
  });
});

describe("no real secrets in configs or docs", () => {
  // A connection string with real credentials (user:pass@ placeholders,
  // and the bare mongodb://host form without credentials, are fine).
  const CRED_URL = /(mongodb(\+srv)?|rediss?):\/\/[^\s"'<>]*:[^\s"'<>@]+@[^\s"'<>]+/g;
  const isPlaceholder = (m) =>
    /user:pass@|username:password@|:pass@|password@host|your-|example\.com|<\w+>|\$\{/.test(m);

  test("no credential-bearing connection strings", () => {
    for (const f of DOC_FILES) {
      const text = read(f);
      for (const m of text.matchAll(CRED_URL)) {
        expect(isPlaceholder(m[0]), `${f} contains a credential-bearing URL: ${m[0]}`).toBe(true);
      }
    }
  });

  test("no long hex-looking tokens or known token prefixes in configs", () => {
    const HEX_TOKEN = /\b[0-9a-f]{40,}\b/g;
    const KNOWN_PREFIX = /\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g;
    for (const f of CONFIG_FILES) {
      const text = read(f);
      for (const m of text.matchAll(HEX_TOKEN)) {
        expect(m[0], `${f} contains a 40+ char hex token: ${m[0].slice(0, 12)}…`).toBe("");
      }
      expect([...text.matchAll(KNOWN_PREFIX)]).toEqual([]);
    }
  });

  test(".dockerignore keeps secrets and live session data out of the image", () => {
    const ignore = read(".dockerignore");
    for (const entry of [".env", "data/", "authstate-backup", ".admin-password.txt"]) {
      expect(ignore.includes(entry), `.dockerignore must exclude ${entry}`).toBe(true);
    }
  });

  test(".env (live secrets) is git-ignored", () => {
    expect(read(".gitignore")).toMatch(/^\.env$/m);
  });
});

describe("DEPLOYMENT.md covers the configs", () => {
  test("DEPLOYMENT.md exists and names every platform config", () => {
    expect(exists("DEPLOYMENT.md")).toBe(true);
    const text = read("DEPLOYMENT.md");
    expect(text.length).toBeGreaterThan(1000);
    for (const f of [
      "Dockerfile",
      "docker-compose.yml",
      "render.yaml",
      "railway.json",
      "heroku.yml",
      "ecosystem.config.cjs",
      "Procfile",
    ]) {
      expect(text.includes(f), `DEPLOYMENT.md never mentions ${f}`).toBe(true);
    }
    // The units are referenced as a glob plus the install script, not by
    // full path: `deploy/systemd/*.service` and `deploy/systemd/install.sh`.
    expect(text.includes("deploy/systemd/")).toBe(true);
    expect(text.includes("whatsapp-bot.service")).toBe(true);
    expect(text.includes("deploy/systemd/install.sh")).toBe(true);
  });
});
