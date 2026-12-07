// Registry unit tests. These use fresh CommandRegistry instances and never
// import the loader, so no command file and no database is involved.
import { describe, test, expect, spyOn } from "bun:test";
import {
  CommandRegistry,
  BUCKETS,
  BUCKET_ORDER,
  DEFAULT_PREFIX,
} from "../utils/commandRegistry.js";

const handlerA = () => "a";
const handlerB = () => "b";

const warnings = () => {
  const seen = [];
  const spy = spyOn(console, "warn").mockImplementation((message) => {
    seen.push(String(message));
  });
  return { seen, spy };
};

describe("register, get, list, count", () => {
  test("registers and returns handlers", () => {
    const registry = new CommandRegistry();
    expect(registry.register("public", "ping", handlerA)).toBe(true);
    expect(registry.get("public", "ping")).toBe(handlerA);
    expect(registry.has("public", "ping")).toBe(true);
    expect(registry.list("public")).toEqual(["ping"]);
    expect(registry.count("public")).toBe(1);
    expect(registry.count()).toBe(1);
    expect(registry.get("public", "missing")).toBeUndefined();
  });

  test("list with no bucket returns all four buckets", () => {
    const registry = new CommandRegistry();
    registry.register("public", "ping", handlerA);
    registry.register("owner", "secret", handlerA);
    expect(registry.list()).toEqual({ public: ["ping"], members: [], admins: [], owner: ["secret"] });
    expect(BUCKETS).toEqual(["public", "members", "admins", "owner"]);
    expect(BUCKET_ORDER).toEqual(["public", "members", "admins", "owner"]);
    expect(DEFAULT_PREFIX).toBe("-");
  });

  test("rejects unknown buckets and non-function handlers", () => {
    const registry = new CommandRegistry();
    const { seen, spy } = warnings();
    expect(registry.register("nonsense", "ping", handlerA)).toBe(false);
    expect(registry.register("public", "ping", "not a function")).toBe(false);
    expect(registry.get("nonsense", "ping")).toBeUndefined();
    expect(registry.count()).toBe(0);
    expect(seen.length).toBe(2);
    spy.mockRestore();
  });
});

describe("duplicate detection", () => {
  test("same-bucket duplicate warns and does not overwrite", () => {
    const registry = new CommandRegistry();
    registry.register("members", "quiz", handlerA);
    const { seen, spy } = warnings();
    expect(registry.register("members", "quiz", handlerB)).toBe(false);
    expect(registry.get("members", "quiz")).toBe(handlerA);
    expect(registry.count("members")).toBe(1);
    expect(seen.length).toBe(1);
    expect(seen[0]).toContain("quiz");
    spy.mockRestore();
  });

  test("cross-bucket duplicate warns and does not register anywhere", () => {
    const registry = new CommandRegistry();
    registry.register("public", "quiz", handlerA);
    const { seen, spy } = warnings();
    expect(registry.register("members", "quiz", handlerB)).toBe(false);
    expect(registry.get("members", "quiz")).toBeUndefined();
    expect(registry.get("public", "quiz")).toBe(handlerA);
    expect(registry.count()).toBe(1);
    expect(seen.length).toBe(1);
    spy.mockRestore();
  });
});

describe("registerCommand and unregister", () => {
  test("registerCommand registers every alias and one help entry", () => {
    const registry = new CommandRegistry();
    const result = registry.registerCommand("public", {
      cmd: ["sticker", "s"],
      desc: "Make a sticker.",
      usage: "sticker",
      handler: handlerA,
    });
    expect(result).toEqual({ registered: ["sticker", "s"], skipped: [] });
    expect(registry.count("public")).toBe(2);
    const details = registry.listDetails("public");
    expect(details.length).toBe(1);
    expect(details[0].cmd).toEqual(["sticker", "s"]);
    expect(details[0].desc).toBe("Make a sticker.");
    expect(details[0].usage).toBe("sticker");
    expect(typeof details[0].section).toBe("string");
  });

  test("duplicate registerCommand skips aliases and adds no help entry", () => {
    const registry = new CommandRegistry();
    registry.registerCommand("public", { cmd: ["sticker", "s"], desc: "d", usage: "u", handler: handlerA });
    const { spy } = warnings();
    const result = registry.registerCommand("public", {
      cmd: ["sticker", "s"],
      desc: "d",
      usage: "u",
      handler: handlerB,
    });
    expect(result).toEqual({ registered: [], skipped: ["sticker", "s"] });
    expect(registry.listDetails("public").length).toBe(1);
    expect(registry.get("public", "sticker")).toBe(handlerA);
    spy.mockRestore();
  });

  test("unregister removes the key and prunes the help entry when empty", () => {
    const registry = new CommandRegistry();
    registry.registerCommand("owner", { cmd: ["demo", "d"], desc: "d", usage: "u", handler: handlerA });
    expect(registry.unregister("owner", "missing")).toBe(false);
    expect(registry.unregister("owner", "demo")).toBe(true);
    expect(registry.get("owner", "demo")).toBeUndefined();
    expect(registry.get("owner", "d")).toBe(handlerA);
    expect(registry.listDetails("owner").length).toBe(1);
    expect(registry.unregister("owner", "d")).toBe(true);
    expect(registry.listDetails("owner").length).toBe(0);
    expect(registry.count("owner")).toBe(0);
  });
});

describe("lookup", () => {
  test("finds handlers in dispatcher order and misses unknown keys", () => {
    const registry = new CommandRegistry();
    registry.register("owner", "shared", handlerA);
    registry.register("public", "ping", handlerB);
    expect(registry.lookup("ping")).toEqual({ bucket: "public", handler: handlerB });
    expect(registry.lookup("shared")).toEqual({ bucket: "owner", handler: handlerA });
    expect(registry.lookup("missing")).toBeUndefined();
  });
});
