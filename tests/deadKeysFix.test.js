// Fixes for the dead keys/commands (2026-12-11): lyrics.ovh, vxtwitter,
// programming-quotes GitHub list, real.discount offers. Fixtures only —
// no live sites are hit in these tests.
import { describe, test, expect } from "bun:test";
import { parseSuggest, parseLyrics, splitArtistTitle } from "../commands/group/members/lyrics.js";
import { parseTweetId, pickVideoUrl } from "../commands/group/members/twitter.js";
import { parseQuotes, pickQuote } from "../commands/group/members/programing-quote.js";
import { parseOffers } from "../commands/group/members/courseAPI.js";

describe("lyrics (lyrics.ovh)", () => {
  test("suggest resolves the first hit", () => {
    const out = parseSuggest(
      JSON.stringify({ data: [{ title: "Yellow", artist: { name: "Coldplay" } }] }),
    );
    expect(out).toEqual({ artist: "Coldplay", title: "Yellow" });
  });
  test("suggest returns null when nothing matches", () => {
    expect(parseSuggest(JSON.stringify({ data: [] }))).toBeNull();
    expect(parseSuggest("not json")).toBeNull();
  });
  test("lyrics body is returned, empty is null", () => {
    expect(parseLyrics(JSON.stringify({ lyrics: "Look at the stars\n" }))).toContain("Look at the stars");
    expect(parseLyrics(JSON.stringify({ error: "No lyrics found" }))).toBeNull();
  });
  test("artist - title split", () => {
    expect(splitArtistTitle("Adele - Hello")).toEqual({ artist: "Adele", title: "Hello" });
    expect(splitArtistTitle("Yellow")).toBeNull();
  });
});

describe("twitter (vxtwitter)", () => {
  test("tweet id parsed from x.com and twitter.com links", () => {
    expect(parseTweetId("https://x.com/SpaceX/status/1732824684683784516")).toBe("1732824684683784516");
    expect(parseTweetId("https://twitter.com/a/status/123?s=20")).toBe("123");
    expect(parseTweetId("https://x.com/SpaceX")).toBeNull();
  });
  test("picks the largest mp4 from fxtwitter media", () => {
    const out = pickVideoUrl(
      JSON.stringify({
        tweet: {
          media: {
            all: [
              { url: "https://video.twimg.com/x/pu/vid/avc1/640x360/a.mp4?tag=14", type: "video", format: "video/mp4", width: 640, height: 360 },
              { url: "https://video.twimg.com/x/pu/vid/avc1/1920x1080/b.mp4?tag=14", type: "video", format: "video/mp4", width: 1920, height: 1080 },
              { url: "https://pbs.twimg.com/thumb.jpg", type: "photo", format: "image/jpeg" },
            ],
          },
        },
      }),
    );
    expect(out).toContain("1920x1080");
  });
  test("falls back to vxtwitter mediaURLs", () => {
    const out = pickVideoUrl(
      JSON.stringify({
        mediaURLs: [
          "https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/640x360/a.mp4",
          "https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1920x1080/b.mp4",
        ],
      }),
    );
    expect(out).toContain("1920x1080");
  });
  test("no media returns null", () => {
    expect(pickVideoUrl(JSON.stringify({ mediaURLs: [] }))).toBeNull();
    expect(pickVideoUrl("garbage")).toBeNull();
  });
});

describe("proquote (GitHub quote list)", () => {
  test("parses the list, skips bad rows", () => {
    const out = parseQuotes(
      JSON.stringify([
        { text: "Simplicity is prerequisite for reliability.", author: "Edsger W. Dijkstra" },
        { text: "", author: "Nobody" },
        { text: "Talk is cheap.", author: "" },
      ]),
    );
    expect(out).toEqual([
      { text: "Simplicity is prerequisite for reliability.", author: "Edsger W. Dijkstra" },
      { text: "Talk is cheap.", author: "Unknown" },
    ]);
  });
  test("pickQuote returns one entry, null when empty", () => {
    expect(pickQuote([{ text: "a", author: "b" }])).toEqual({ text: "a", author: "b" });
    expect(pickQuote([])).toBeNull();
  });
});

describe("courseAPI (real.discount offers)", () => {
  test("parses offer titles and links, dedupes", () => {
    const html = `<a href="/offer/azure-course-269">Bootcamp AZ-900: Microsoft Azure Fundamentals Course</a>
<a href="/offer/azure-course-269">Bootcamp AZ-900: Microsoft Azure Fundamentals Course</a>
<a href="/offer/excel-course-1">Microsoft Excel Pivot Tables</a>
<a href="/other/page">Not an offer</a>`;
    expect(parseOffers(html)).toEqual([
      { title: "Bootcamp AZ-900: Microsoft Azure Fundamentals Course", url: "https://www.real.discount/offer/azure-course-269" },
      { title: "Microsoft Excel Pivot Tables", url: "https://www.real.discount/offer/excel-course-1" },
    ]);
  });
  test("empty html returns no offers", () => {
    expect(parseOffers("")).toEqual([]);
  });
});
