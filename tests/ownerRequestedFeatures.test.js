// Owner-requested features (2026-12-08): -vv view-once reveal, -apk,
// -hymn, -truecaller, -emojimix. Pure helpers only: no network, no
// database, no live bot session. HTTP is injected as fakes.
import { describe, test, expect } from "bun:test";
import {
  unwrapMessage,
  isViewOnceMedia,
  viewOnceKind,
  recordViewOnce,
  getCachedViewOnce,
  clearViewOnceCache,
} from "../features/viewOnce.js";
import { isOwnerSender } from "../commands/owner/viewOnce.js";
import { parseApkSearch, parseApkAppPage } from "../commands/public/apk.js";
import { parseHymns, findHymn } from "../commands/public/hymn.js";
import { parsePhoneNumber } from "../commands/public/truecaller.js";
import {
  emojiSlug,
  kitchenUrls,
  findEmojiMix,
} from "../commands/public/emojimix.js";

describe("view-once helpers", () => {
  test("unwraps viewOnceMessageV2 down to the image", () => {
    const message = {
      viewOnceMessageV2: {
        message: { imageMessage: { mimetype: "image/jpeg" } },
      },
    };
    expect(unwrapMessage(message).imageMessage.mimetype).toBe("image/jpeg");
    expect(isViewOnceMedia(message)).toBe(true);
    expect(viewOnceKind(message)).toBe("image");
  });

  test("plain image with viewOnce flag counts, normal image does not", () => {
    expect(isViewOnceMedia({ imageMessage: { viewOnce: true } })).toBe(true);
    expect(isViewOnceMedia({ videoMessage: { viewOnce: true } })).toBe(true);
    expect(isViewOnceMedia({ imageMessage: {} })).toBe(false);
    expect(isViewOnceMedia({ conversation: "hi" })).toBe(false);
    expect(isViewOnceMedia(null)).toBe(false);
  });

  test("cache stores view-once only, keyed by message id", () => {
    clearViewOnceCache();
    const vo = {
      key: { id: "ABC123", remoteJid: "123@g.us" },
      message: { viewOnceMessage: { message: { videoMessage: {} } } },
    };
    const plain = {
      key: { id: "DEF456", remoteJid: "123@g.us" },
      message: { conversation: "hello" },
    };
    expect(recordViewOnce(vo)).toBe(true);
    expect(recordViewOnce(plain)).toBe(false);
    expect(getCachedViewOnce("ABC123")).toBe(vo);
    expect(getCachedViewOnce("DEF456")).toBeNull();
    expect(getCachedViewOnce("missing")).toBeNull();
    clearViewOnceCache();
  });

  test("owner check matches either MY_NUMBER, rejects strangers", () => {
    const prev = process.env.MY_NUMBER;
    process.env.MY_NUMBER = "15519003377,2347065552478";
    try {
      expect(
        isOwnerSender(
          { key: { fromMe: false, participant: "2347065552478@s.whatsapp.net" } },
          {},
        ),
      ).toBe(true);
      expect(
        isOwnerSender({ key: { fromMe: true } }, {}),
      ).toBe(true);
      expect(
        isOwnerSender(
          { key: { fromMe: false, participant: "2348000000000@s.whatsapp.net" } },
          { senderJid: "2348000000000@s.whatsapp.net" },
        ),
      ).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.MY_NUMBER;
      else process.env.MY_NUMBER = prev;
    }
  });
});

describe("apk parsing", () => {
  test("search HTML yields deduped app results, nav links dropped", () => {
    const html = `
      <a href="https://apkcombo.com/category/app/">Apps</a>
      <a href="https://apkcombo.com/whatsapp/com.whatsapp/">WhatsApp</a>
      <a href="https://apkcombo.com/whatsapp/com.whatsapp/">Details</a>
      <a href="https://apkcombo.com/whatsapp-business/com.whatsapp.w4b/">WhatsApp Business WhatsApp LLC · Communication</a>`;
    const results = parseApkSearch(html);
    expect(results.length).toBe(2);
    expect(results[0].pkg).toBe("com.whatsapp");
    expect(results[1].name).toContain("WhatsApp Business");
  });

  test("app page JSON-LD gives version and size", () => {
    const html = `{"softwareVersion":"2.26.47.82","fileSize":"104.61 MB"}`;
    expect(parseApkAppPage(html)).toEqual({
      version: "2.26.47.82",
      size: "104.61 MB",
    });
  });
});

describe("hymn parsing and lookup", () => {
  const html = `
    <h3>Abide With Me</h3><p>1. Abide with me; fast falls the eventide;</p>
    <h3>Amazing Grace</h3><p>1. Amazing grace! How sweet the sound</p>
    <p>Words: John Newton, 1779.</p>`;
  const hymns = parseHymns(html);

  test("parses titles and bodies", () => {
    expect(hymns.length).toBe(2);
    expect(hymns[1].title).toBe("Amazing Grace");
    expect(hymns[1].body).toContain("sweet the sound");
  });

  test("finds by title, partial title and number", () => {
    expect(findHymn(hymns, "amazing grace").number).toBe(2);
    expect(findHymn(hymns, "abide").title).toBe("Abide With Me");
    expect(findHymn(hymns, "1").title).toBe("Abide With Me");
    expect(findHymn(hymns, "99")).toBeNull();
    expect(findHymn(hymns, "no such hymn xyz")).toBeNull();
  });
});

describe("truecaller local parsing", () => {
  test("Nigerian local number: country and carrier by prefix", () => {
    const p = parsePhoneNumber("08031234567");
    expect(p.valid).toBe(true);
    expect(p.e164).toBe("+2348031234567");
    expect(p.country).toBe("Nigeria");
    expect(p.carrier).toBe("MTN");
    expect(parsePhoneNumber("+2349051234567").carrier).toBe("Glo");
    expect(parsePhoneNumber("07081234567").carrier).toBe("Airtel");
  });

  test("international number and invalid input", () => {
    const p = parsePhoneNumber("+44 7700 900123");
    expect(p.country).toBe("United Kingdom");
    expect(p.e164).toBe("+447700900123");
    expect(parsePhoneNumber("123").valid).toBe(false);
  });
});

describe("emojimix helpers", () => {
  test("slug and URL building", () => {
    expect(emojiSlug("😀")).toBe("u1f600");
    expect(emojiSlug("😍")).toBe("u1f60d");
    expect(emojiSlug("abc")).toBeNull();
    const urls = kitchenUrls("u1f600", "u1f60d");
    expect(urls).toContain(
      "https://www.gstatic.com/android/keyboard/emojikitchen/20201001/u1f600/u1f600_u1f60d.png",
    );
    expect(urls.some((u) => u.includes("u1f60d_u1f600"))).toBe(true);
  });

  test("findEmojiMix returns first 200, null when none", async () => {
    const fakeGet = async (url) =>
      url.includes("20201001/u1f600/u1f600_u1f60d")
        ? { status: 200, data: new Uint8Array([1, 2, 3]).buffer }
        : { status: 404, data: new ArrayBuffer(0) };
    const mix = await findEmojiMix("u1f600", "u1f60d", fakeGet);
    expect(mix.buffer.length).toBe(3);
    const none = await findEmojiMix("u1f600", "u1f525", async () => ({
      status: 404,
      data: new ArrayBuffer(0),
    }));
    expect(none).toBeNull();
  });
});
