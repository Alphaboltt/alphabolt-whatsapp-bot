// -porn adult video command (2026-12-11). Pure helpers + handler with
// injected network fakes: no live porn sites are hit in tests.
import { describe, test, expect } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import {
  parseXnxxSearch,
  parseXnxxVideoPage,
  parseDuration,
  sortByDuration,
  isUnderSizeLimit,
  MAX_VIDEO_BYTES,
  createPornHandler,
} from "../commands/owner/porn.js";
import pornFactory from "../commands/owner/porn.js";

const SEARCH_HTML = `
<div class="thumb-block"><a href="/video-1j836y43/mom_s_hot_friend" title="Mom&#039;s Hot Friend Lets Me Fuck"></a><p class="metadata">8min</p></div>
<div class="thumb-block"><a href="/video-1j76cvfe/cheating_on_girlfriend" title="Cheating On Girlfriend"></a><p class="metadata">25min</p></div>
<div class="thumb-block"><a href="/video-1j836y43/mom_s_hot_friend" title="Mom&#039;s Hot Friend Lets Me Fuck"></a></div>
<div class="thumb-block"><a href="/video-13pk6x65/THUMBNUM/prueba_de_video" title="Thumb placeholder"></a></div>
`;

const VIDEO_HTML_HIGH = `
<script>html5player.setVideoUrlHigh('https://mp4-cdn77.xnxx-cdn.com/abc/6/mp4_sd.mp4?secure=x==,1796979047');
html5player.setVideoUrlLow('https://mp4-cdn77.xnxx-cdn.com/abc/6/mp4_low.mp4?secure=y==,1796979047');</script>
`;
const VIDEO_HTML_LOW_ONLY = `
<script>html5player.setVideoUrlLow('https://mp4-cdn77.xnxx-cdn.com/abc/6/mp4_low.mp4?secure=y==,1796979047');</script>
`;
const VIDEO_HTML_NONE = `<html><body>No video here</body></html>`;

const makeSend = () => {
  const sent = [];
  const sendMessageWTyping = async (_to, content) => {
    sent.push(content);
    return {};
  };
  return { sent, sendMessageWTyping };
};

const info = ({ strictOwner = true, owner = true } = {}) => ({
  sendMessageWTyping: null,
  isGroup: false,
  senderJid: "15519003377@s.whatsapp.net",
  isGroupAdmin: false,
  isOwner: owner,
  isStrictOwner: strictOwner,
  prefix: "-",
  updateName: "Tester",
});

const fakeDownload = async () => {
  const p = path.join(os.tmpdir(), `porn-test-${Date.now()}-${Math.random()}.mp4`);
  fs.writeFileSync(p, Buffer.alloc(1024, 0));
  return p;
};

describe("parseDuration / sortByDuration", () => {
  test("parses min, hours+min and sec", () => {
    expect(parseDuration("11min")).toBe(660);
    expect(parseDuration("1h 5min")).toBe(3900);
    expect(parseDuration("45sec")).toBe(45);
    expect(parseDuration("no duration here")).toBeNull();
  });

  test("shortest first, unknown durations last", () => {
    const sorted = sortByDuration([
      { title: "long", durationSec: 1800 },
      { title: "unknown", durationSec: null },
      { title: "short", durationSec: 300 },
    ]);
    expect(sorted.map((r) => r.title)).toEqual(["short", "long", "unknown"]);
  });
});

describe("parseXnxxSearch", () => {
  test("extracts titles and urls in order", () => {
    const out = parseXnxxSearch(SEARCH_HTML);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      url: "https://www.xnxx.com/video-1j836y43/mom_s_hot_friend",
      title: "Mom's Hot Friend Lets Me Fuck",
      durationSec: 480,
    });
    expect(out[1].title).toBe("Cheating On Girlfriend");
  });

  test("dedupes repeat links and skips THUMBNUM placeholders", () => {
    const out = parseXnxxSearch(SEARCH_HTML);
    expect(out.map((r) => r.url)).not.toContain(
      expect.stringContaining("THUMBNUM"),
    );
    expect(new Set(out.map((r) => r.url)).size).toBe(out.length);
  });

  test("empty or junk html gives no results", () => {
    expect(parseXnxxSearch("")).toEqual([]);
    expect(parseXnxxSearch("<html>nothing</html>")).toEqual([]);
  });
});

describe("parseXnxxVideoPage", () => {
  test("prefers the High mp4", () => {
    expect(parseXnxxVideoPage(VIDEO_HTML_HIGH)).toContain("mp4_sd.mp4");
  });

  test("falls back to Low when High is missing", () => {
    expect(parseXnxxVideoPage(VIDEO_HTML_LOW_ONLY)).toContain("mp4_low.mp4");
  });

  test("returns null when no mp4 is present", () => {
    expect(parseXnxxVideoPage(VIDEO_HTML_NONE)).toBeNull();
  });
});

describe("size guard", () => {
  test("50MB is the cap", () => {
    expect(MAX_VIDEO_BYTES).toBe(50 * 1024 * 1024);
    expect(isUnderSizeLimit(50 * 1024 * 1024)).toBe(true);
    expect(isUnderSizeLimit(50 * 1024 * 1024 + 1)).toBe(false);
    expect(isUnderSizeLimit(0)).toBe(false);
    expect(isUnderSizeLimit(null)).toBe(false);
  });
});

describe("porn handler", () => {
  test("command registers as porn + pornvid, owner section", () => {
    const def = pornFactory();
    expect(def.cmd).toEqual(["porn", "pornvid"]);
    expect(def.section).toBe("owner");
    expect(def.usage).toContain("porn");
  });

  test("non-owner is refused and no fetch happens", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    let fetched = 0;
    const handler = createPornHandler({
      fetchText: async () => {
        fetched += 1;
        return "";
      },
      headContentLength: async () => 1,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["milf"], {
      ...info({ strictOwner: false, owner: false }),
      sendMessageWTyping,
    });
    expect(fetched).toBe(0);
    expect(sent[0].text).toContain("Only Alphabolt");
  });

  test("sudo (owner but not strict owner) is refused", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    const handler = createPornHandler({
      fetchText: async () => "",
      headContentLength: async () => 1,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["milf"], {
      ...info({ strictOwner: false, owner: true }),
      sendMessageWTyping,
    });
    expect(sent[0].text).toContain("Only Alphabolt");
  });

  test("search sends a real video file with the title", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    const fetchedUrls = [];
    const handler = createPornHandler({
      fetchText: async (url) => {
        fetchedUrls.push(url);
        return url.includes("/search/") ? SEARCH_HTML : VIDEO_HTML_HIGH;
      },
      headContentLength: async () => 10 * 1024 * 1024,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["milf"], {
      ...info(),
      sendMessageWTyping,
    });
    expect(fetchedUrls[0]).toContain("xnxx.com/search/milf");
    const video = sent.find((s) => s.video);
    expect(video).toBeTruthy();
    expect(Buffer.isBuffer(video.video)).toBe(true);
    // pool shuffles the shortest results, so either fixture title may win
    expect(
      video.caption.includes("Mom's Hot Friend") ||
        video.caption.includes("Cheating On Girlfriend"),
    ).toBe(true);
    expect(video.caption).toContain("xnxx.com/video-");
  });

  test("no search terms uses the trending page", async () => {
    const fetchedUrls = [];
    const handler = createPornHandler({
      fetchText: async (url) => {
        fetchedUrls.push(url);
        return SEARCH_HTML;
      },
      headContentLength: async () => 1024,
      downloadVideo: fakeDownload,
    });
    const { sendMessageWTyping } = makeSend();
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", [], {
      ...info(),
      sendMessageWTyping,
    });
    expect(fetchedUrls[0]).toBe("https://www.xnxx.com/best/");
  });

  test("nothing found replies honestly", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    const handler = createPornHandler({
      fetchText: async () => "<html>no videos</html>",
      headContentLength: async () => 1,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["zzzqqq"], {
      ...info(),
      sendMessageWTyping,
    });
    expect(sent.some((s) => (s.text || "").includes("Nothing found"))).toBe(true);
  });

  test("oversize videos are skipped, not sent", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    const handler = createPornHandler({
      fetchText: async (url) =>
        url.includes("/search/") ? SEARCH_HTML : VIDEO_HTML_HIGH,
      headContentLength: async () => 60 * 1024 * 1024,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["milf"], {
      ...info(),
      sendMessageWTyping,
    });
    expect(sent.some((s) => s.video)).toBe(false);
    expect(sent.some((s) => (s.text || "").includes("Could not fetch"))).toBe(true);
  });

  test("list shows usage", async () => {
    const { sent, sendMessageWTyping } = makeSend();
    const handler = createPornHandler({
      fetchText: async () => "",
      headContentLength: async () => 1,
      downloadVideo: fakeDownload,
    });
    await handler({}, { key: {} }, "15519003377@s.whatsapp.net", ["list"], {
      ...info(),
      sendMessageWTyping,
    });
    expect(sent[0].text).toContain("-porn [search terms]");
  });
});
