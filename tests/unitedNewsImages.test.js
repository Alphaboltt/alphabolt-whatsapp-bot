// United news pictures (2026-12-11): United posts went out text-only
// even when the Telegram post had a picture, because parseChannelHtml
// returned text + video only and sendPost never tried an image.
// Pure/offline checks: image extraction, downloadImage against a local
// server, and sendPost routing with a fake socket. No DB, no live bot.
import { describe, test, expect, afterAll } from "bun:test";
import { parseChannelHtml } from "../features/telegramGoals.js";
import { sendPost, downloadImage } from "../features/unitedNews.js";

const sampleHtml = (body) =>
  `<div class="tgme_widget_message_wrap" data-post="manchester/123"><time datetime="2026-12-11T10:00:00+00:00"></time>${body}</div>`;

// A photo post on t.me/s: text plus a background-image on the block.
const PHOTO_BLOCK = `<div class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn.telegram.org/photos/united-team.jpg')"></div><div class="tgme_widget_message_text">Pochettino names his team for Palace</div>`;

describe("parseChannelHtml extracts post pictures", () => {
  test("photo post returns imageUrl, text and time", () => {
    const [p] = parseChannelHtml(sampleHtml(PHOTO_BLOCK), "manchester");
    expect(p.imageUrl).toBe("https://cdn.telegram.org/photos/united-team.jpg");
    expect(p.text).toContain("Pochettino names his team");
    expect(p.timeMs).toBe(Date.parse("2026-12-11T10:00:00+00:00"));
    expect(p.videoUrl).toBe("");
  });

  test("telegram emoji images are not treated as photos", () => {
    const [p] = parseChannelHtml(
      sampleHtml(`<div style="background-image:url('https://telegram.org/img/emoji/1f525.png')"></div><div class="tgme_widget_message_text">Hot news</div>`),
      "manchester",
    );
    expect(p.imageUrl).toBe("");
  });

  test("text-only post has no imageUrl", () => {
    const [p] = parseChannelHtml(
      sampleHtml(`<div class="tgme_widget_message_text">No picture here</div>`),
      "manchester",
    );
    expect(p.imageUrl).toBe("");
  });

  test("goal video post still extracts videoUrl (unchanged behaviour)", () => {
    const [p] = parseChannelHtml(
      sampleHtml(`<video src="https://telesco.pe/goal.mp4"></video><div class="tgme_widget_message_text">Goal l Man United 1-0 Palace l Bruno</div>`),
      "Futbol_Goals_Highlights",
    );
    expect(p.videoUrl).toBe("https://telesco.pe/goal.mp4");
    expect(p.text).toContain("Goal l Man United");
  });
});

// Local image server: >5KB body, so downloadImage's size gate passes.
const IMG_BODY = Buffer.alloc(6000, 0xaa);
const server = Bun.serve({
  port: 0,
  fetch(req) {
    if (new URL(req.url).pathname === "/photo.jpg") {
      return new Response(IMG_BODY, { headers: { "Content-Type": "image/jpeg" } });
    }
    return new Response("not found", { status: 404 });
  },
});
const imgUrl = `http://127.0.0.1:${server.port}/photo.jpg`;
afterAll(() => server.stop());

const fakeSock = () => {
  const sent = [];
  return {
    sent,
    user: { id: "15519003377:1@s.whatsapp.net" },
    sendMessage: async (jid, payload) => { sent.push({ jid, payload }); return {}; },
  };
};
const post = (over = {}) => ({
  text: "Pochettino names his team for Palace",
  source: "@manchester",
  link: "https://t.me/manchester/123",
  time: Date.now(),
  unitedChannel: true,
  goalChannel: false,
  ...over,
});

describe("downloadImage", () => {
  test("fetches an image over the size floor", async () => {
    const buf = await downloadImage(imgUrl);
    expect(buf).not.toBeNull();
    expect(buf.length).toBe(6000);
  });

  test("returns null on an unreachable URL", async () => {
    expect(await downloadImage("http://127.0.0.1:9/nope.jpg")).toBeNull();
    expect(await downloadImage("")).toBeNull();
  });
});

describe("sendPost carries the picture", () => {
  test("image post sends {image, caption} with the card text", async () => {
    const sock = fakeSock();
    const ok = await sendPost(sock, "111@g.us", post({ imageUrl: imgUrl }));
    expect(ok).toBe(true);
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0].payload.image).toBeInstanceOf(Buffer);
    expect(sock.sent[0].payload.caption).toContain("Pochettino names his team");
    expect(sock.sent[0].payload.caption).toContain("MANCHESTER UNITED NEWS");
  });

  test("no image falls back to a text card", async () => {
    const sock = fakeSock();
    const ok = await sendPost(sock, "222@g.us", post());
    expect(ok).toBe(true);
    expect(sock.sent[0].payload).toHaveProperty("text");
    expect(sock.sent[0].payload).not.toHaveProperty("image");
    expect(sock.sent[0].payload.text).toContain("Pochettino names his team");
  });

  test("failed image download falls back to a text card", async () => {
    const sock = fakeSock();
    const ok = await sendPost(sock, "333@g.us", post({ imageUrl: "http://127.0.0.1:9/nope.jpg" }));
    expect(ok).toBe(true);
    expect(sock.sent[0].payload).toHaveProperty("text");
    expect(sock.sent[0].payload).not.toHaveProperty("image");
  });

  test("goal video buffer still wins over an image", async () => {
    const sock = fakeSock();
    const video = Buffer.alloc(8000, 0x01);
    const ok = await sendPost(sock, "444@g.us", post({ imageUrl: imgUrl, goalChannel: true }), video);
    expect(ok).toBe(true);
    expect(sock.sent[0].payload.video).toBe(video);
    expect(sock.sent[0].payload).not.toHaveProperty("image");
  });

  test("over-long caption falls back to text, like footballNews", async () => {
    const sock = fakeSock();
    const ok = await sendPost(sock, "555@g.us", post({ imageUrl: imgUrl, text: "x".repeat(2000) }));
    expect(ok).toBe(true);
    expect(sock.sent[0].payload).toHaveProperty("text");
    expect(sock.sent[0].payload).not.toHaveProperty("image");
  });
});
