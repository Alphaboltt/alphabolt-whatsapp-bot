// Session bundle tests (Stage 3): encode/decode round-trip and validation.
// Uses fabricated fixtures only. No real session material, no network, no
// WhatsApp connection, no database.
import { describe, test, expect } from "bun:test";
import {
  buildSessionId,
  buildSessionIdFromDocs,
  decodeSessionId,
  encodeSessionBundle,
  validateSessionBundle,
  isValidSessionIdString,
} from "../utils/sessionBundle.js";

// A minimal bundle shaped like a real Baileys auth folder: registered creds
// with an account identity and keys, plus one signal key file.
const validCreds = () => ({
  registered: true,
  me: { id: "15550001111@s.whatsapp.net", name: "Test Bot" },
  noiseKey: { type: "Buffer", data: [1, 2, 3, 4] },
  signedIdentityKey: { type: "Buffer", data: [5, 6, 7, 8] },
  platform: "test",
});

const validBundle = () => ({
  v: 1,
  creds: validCreds(),
  keys: {
    "pre-key-1": { type: "Buffer", data: [9, 10] },
    "app-state-sync-key-abc": { key: "deadbeef" },
  },
});

const validSessionId = () => encodeSessionBundle(validBundle());

describe("encode / decode round-trip", () => {
  test("encode then decode returns the same bundle", () => {
    const bundle = validBundle();
    const decoded = decodeSessionId(encodeSessionBundle(bundle));
    expect(decoded).toEqual(bundle);
  });

  test("encoded string starts with the ALPHABOLT~ prefix", () => {
    expect(validSessionId().startsWith("ALPHABOLT~")).toBe(true);
  });

  test("buildSessionIdFromDocs packs creds and keys the same way", () => {
    const docs = [
      { _id: "creds", value: JSON.stringify(validCreds()) },
      { _id: "pre-key-1", value: JSON.stringify({ type: "Buffer", data: [9, 10] }) },
      // Unparseable and malformed docs are skipped, never fatal.
      { _id: "broken", value: "{not json" },
      { _id: 42, value: "{}" },
      null,
    ];
    const decoded = decodeSessionId(buildSessionIdFromDocs(docs));
    expect(decoded.v).toBe(1);
    expect(decoded.creds).toEqual(validCreds());
    expect(decoded.keys["pre-key-1"]).toEqual({ type: "Buffer", data: [9, 10] });
    expect(decoded.keys.broken).toBeUndefined();
    expect(validateSessionBundle(decoded).ok).toBe(true);
  });

  test("buildSessionIdFromDocs with no creds doc throws", () => {
    expect(() => buildSessionIdFromDocs([{ _id: "pre-key-1", value: "{}" }])).toThrow();
  });

  test("decode rejects a non-ALPHABOLT~ string and garbage payload", () => {
    expect(() => decodeSessionId("OTHER~abc")).toThrow();
    expect(() => decodeSessionId("ALPHABOLT~!!!not-base64!!!")).toThrow();
    expect(() => decodeSessionId("ALPHABOLT~aGVsbG8=")).toThrow(); // "hello", not JSON
  });

  test("encode rejects a bundle without version 1 or creds", () => {
    expect(() => encodeSessionBundle({ v: 2, creds: validCreds(), keys: {} })).toThrow();
    expect(() => encodeSessionBundle({ v: 1, creds: null, keys: {} })).toThrow();
    expect(() => encodeSessionBundle(null)).toThrow();
  });
});

describe("validateSessionBundle rejects malformed bundles", () => {
  test("accepts a well-formed bundle", () => {
    expect(validateSessionBundle(validBundle())).toEqual({ ok: true });
  });

  test("accepts a bundle with no keys at all", () => {
    expect(validateSessionBundle({ v: 1, creds: validCreds(), keys: {} }).ok).toBe(true);
  });

  const badBundles = [
    ["not an object", null],
    ["not an object", "a string"],
    ["not an object", [1, 2, 3]],
    ["wrong version", { v: 2, creds: validCreds(), keys: {} }],
    ["wrong version", { v: "1", creds: validCreds(), keys: {} }],
    ["wrong version", { creds: validCreds(), keys: {} }],
    ["missing creds", { v: 1, keys: {} }],
    ["empty creds", { v: 1, creds: {}, keys: {} }],
    ["creds not an object", { v: 1, creds: "nope", keys: {} }],
    ["unregistered creds", { v: 1, creds: { ...validCreds(), registered: false }, keys: {} }],
    ["unregistered creds", { v: 1, creds: { ...validCreds(), registered: undefined }, keys: {} }],
    ["missing me.id", { v: 1, creds: { ...validCreds(), me: undefined }, keys: {} }],
    ["missing me.id", { v: 1, creds: { ...validCreds(), me: {} }, keys: {} }],
    ["missing me.id", { v: 1, creds: { ...validCreds(), me: { id: "" } }, keys: {} }],
    ["missing me.id", { v: 1, creds: { ...validCreds(), me: { id: "   " } }, keys: {} }],
    ["missing noiseKey", { v: 1, creds: { ...validCreds(), noiseKey: undefined }, keys: {} }],
    [
      "missing signedIdentityKey",
      { v: 1, creds: { ...validCreds(), signedIdentityKey: undefined }, keys: {} },
    ],
    ["missing keys", { v: 1, creds: validCreds() }],
    ["keys not an object", { v: 1, creds: validCreds(), keys: [] }],
    ["keys not an object", { v: 1, creds: validCreds(), keys: "nope" }],
    ["extra top-level field", { ...validBundle(), extra: true }],
  ];

  for (const [label, bundle] of badBundles) {
    test(`rejects: ${label}`, () => {
      let result;
      expect(() => {
        result = validateSessionBundle(bundle);
      }).not.toThrow();
      expect(result.ok).toBe(false);
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    });
  }

  test("rejects a circular key value", () => {
    const circular = {};
    circular.self = circular;
    const bundle = validBundle();
    bundle.keys["pre-key-9"] = circular;
    expect(validateSessionBundle(bundle).ok).toBe(false);
  });

  test("rejects a bigint key value", () => {
    const bundle = validBundle();
    bundle.keys["pre-key-9"] = 10n;
    expect(validateSessionBundle(bundle).ok).toBe(false);
  });
});

describe("isValidSessionIdString", () => {
  test("accepts a well-formed session id", () => {
    expect(isValidSessionIdString(validSessionId())).toBe(true);
  });

  test("rejects a tampered string (creds flipped to unregistered)", () => {
    const bundle = validBundle();
    bundle.creds.registered = false;
    expect(isValidSessionIdString(encodeSessionBundle(bundle))).toBe(false);
  });

  test("rejects a truncated string", () => {
    const id = validSessionId();
    expect(isValidSessionIdString(id.slice(0, -4))).toBe(false);
  });

  test("rejects garbage, wrong prefixes and non-strings, never throwing", () => {
    const bad = [
      "",
      "garbage",
      "ALPHABOLT~",
      "ALPHABOLT~!!!",
      "ALPHABOLT~aGVsbG8=",
      "OTHER~" + validSessionId().slice("ALPHABOLT~".length),
      "alphabolt~" + validSessionId().slice("ALPHABOLT~".length),
      null,
      undefined,
      123,
      {},
      [],
    ];
    for (const value of bad) {
      let result;
      expect(() => {
        result = isValidSessionIdString(value);
      }).not.toThrow();
      expect(result).toBe(false);
    }
  });
});
