// Pair-backend session bundle parity (Stage 3).
// The pair backend keeps its own copy of the session bundle helpers at
// pair-backend/lib/sessionBundle.js with the same names and signatures.
// This pins the shared behaviour both copies must keep: a well-formed
// bundle passes, garbage fails, and neither function ever throws.
// It also pins the one known difference: the pair copy is more lenient,
// it does not require the creds to be registered or to name an account,
// because it validates bundles before the link is confirmed. The bot copy
// (tests/sessionBundle.test.js) is strict and refuses unregistered bundles.
import { describe, test, expect } from "bun:test";
import {
  encodeSessionBundle,
  validateSessionBundle,
  isValidSessionIdString,
} from "../../alphabolt-pair-site/pair-backend/lib/sessionBundle.js";

const validCreds = () => ({
  registered: true,
  me: { id: "15550001111@s.whatsapp.net", name: "Test Bot" },
  noiseKey: { type: "Buffer", data: [1, 2, 3, 4] },
  signedIdentityKey: { type: "Buffer", data: [5, 6, 7, 8] },
});

const validBundle = () => ({
  v: 1,
  creds: validCreds(),
  keys: { "pre-key-1": { type: "Buffer", data: [9, 10] } },
});

describe("pair-backend session bundle", () => {
  test("accepts a well-formed bundle and its encoded string", () => {
    expect(validateSessionBundle(validBundle()).ok).toBe(true);
    expect(isValidSessionIdString(encodeSessionBundle(validBundle()))).toBe(true);
  });

  test("rejects wrong version, empty creds, missing keys and garbage", () => {
    const bad = [
      { v: 2, creds: validCreds(), keys: {} },
      { v: 1, creds: {}, keys: {} },
      { v: 1, creds: null, keys: {} },
      { v: 1, creds: validCreds() },
      { v: 1, creds: validCreds(), keys: [] },
      null,
      "a string",
    ];
    for (const bundle of bad) {
      let result;
      expect(() => {
        result = validateSessionBundle(bundle);
      }).not.toThrow();
      expect(result.ok).toBe(false);
    }
    for (const str of ["", "garbage", "ALPHABOLT~!!!", "OTHER~abc", null, 42]) {
      expect(isValidSessionIdString(str)).toBe(false);
    }
  });

  test("rejects a circular creds value", () => {
    const circular = {};
    circular.self = circular;
    expect(validateSessionBundle({ v: 1, creds: circular, keys: {} }).ok).toBe(false);
  });

  test("known leniency: an unregistered bundle passes here but not on the bot", () => {
    const bundle = validBundle();
    bundle.creds.registered = false;
    expect(validateSessionBundle(bundle).ok).toBe(true);
  });
});
