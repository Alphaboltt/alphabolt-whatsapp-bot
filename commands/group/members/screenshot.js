// Web page screenshot (Stage 5). No key: thum.io.
//   -screenshot <url>   full-page screenshot of the address
//
// SSRF guard, two layers (documented because the input is a URL the
// server is asked to fetch):
//   1. isScreenshotUrlSyntaxOk (pure, tested): http/https only, no
//      credentials in the URL, standard ports only, hostname is not
//      localhost and is not a literal private-range, link-local or
//      loopback IP.
//   2. assertPublicUrl (utils/safeFetch.js): the hostname must resolve,
//      and every address it resolves to must be public. This catches
//      hostnames that point at internal addresses, which layer 1 cannot
//      see.
// The screenshot itself comes back over axios, which index.js routes
// through the egress proxy like every other HTTP call in the bot.
import axios from "axios";
import net from "net";
import { t } from "../../../utils/i18n.js";
import { isPrivateIp, assertPublicUrl } from "../../../utils/safeFetch.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const isScreenshotUrlSyntaxOk = (input) => {
  try {
    const u = new URL(input);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "80" && u.port !== "443") return false;
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost")) return false;
    if (net.isIP(host) && isPrivateIp(host)) return false;
    return true;
  } catch {
    return false;
  }
};

export const buildScreenshotUrl = (target) => `https://image.thum.io/get/fullpage/${target}`;

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const target = (args[0] || "").trim();
  if (!target) {
    return reply(
      t(
        "stage5.features.screenshotUsage",
        lang,
        {},
        "Send a web address after the command. Example: -screenshot https://example.com",
      ),
    );
  }
  if (!isScreenshotUrlSyntaxOk(target)) {
    return reply(
      t(
        "stage5.features.screenshotBadUrl",
        lang,
        {},
        "That web address is not allowed. Use a public http or https address.",
      ),
    );
  }
  try {
    await assertPublicUrl(target);
  } catch {
    return reply(
      t(
        "stage5.features.screenshotBadUrl",
        lang,
        {},
        "That web address is not allowed. Use a public http or https address.",
      ),
    );
  }

  try {
    await sendMessageWTyping(
      from,
      { text: t("stage5.features.screenshotTaking", lang, {}, "Taking a screenshot...") },
      { quoted: msg },
    );
    const res = await axios.get(buildScreenshotUrl(target), {
      responseType: "arraybuffer",
      timeout: 60000,
      headers: { "User-Agent": UA },
      validateStatus: () => true,
    });
    if (res.status !== 200) throw new Error(`thum.io HTTP ${res.status}`);
    const type = String(res.headers["content-type"] || "");
    if (!type.startsWith("image/")) throw new Error("thum.io did not return an image");
    const image = Buffer.from(res.data);
    if (!image.length || image.length > MAX_IMAGE_BYTES) throw new Error("bad screenshot size");
    return sendMessageWTyping(from, { image, caption: target }, { quoted: msg });
  } catch (err) {
    console.error("[screenshot] failed:", err.message);
    return reply(
      t(
        "stage5.features.screenshotFailed",
        lang,
        {},
        "Could not take a screenshot of that page. Try another address.",
      ),
    );
  }
};

export default () => ({
  cmd: ["screenshot"],
  desc: "Take a full-page screenshot of a web address.",
  usage: "screenshot <url>",
  section: "tools",
  handler,
});
