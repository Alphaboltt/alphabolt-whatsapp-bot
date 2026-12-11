// -twitter: download a video from a Twitter/X post link.
// Source: api.fxtwitter.com (free, no key). The old X API route is gone:
// the stored TWITTER_BEARER_TOKEN never returned a usable video from
// this VM. vxtwitter was tested too, but it Cloudflare-blocks the bot's
// browser user-agent; fxtwitter returned a real direct mp4 for a SpaceX
// video post (status 1732824684683784516) when tested live 2026-12-11.
// Videos over 50MB are refused honestly instead of failing mid-send.
import fs from "fs";
import memoryManager from "../../../utils/memory.js";
import { fetchText } from "../../../utils/curlFetch.js";

const getRandom = (ext) => memoryManager.generateTempFileName(ext);
const MAX_BYTES = 50 * 1024 * 1024;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Pull the tweet id out of an x.com / twitter.com status link.
export const parseTweetId = (url) => {
  const m = String(url || "").match(/\/status\/(\d+)/);
  return m ? m[1] : null;
};

// fxtwitter JSON: tweet.media.all[] holds { url, type, format, width,
// height }; pick the largest mp4 video. Also accepts the vxtwitter
// shape (top-level mediaURLs) as a fallback.
export const pickVideoUrl = (text) => {
  try {
    const data = JSON.parse(text);
    const fx = (data?.tweet?.media?.all || []).filter(
      (m) => m?.type === "video" && /\.mp4(\?|$)/i.test(m?.url || ""),
    );
    if (fx.length) {
      fx.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
      return fx[0].url;
    }
    const urls = (data?.mediaURLs || []).filter((u) => /\.mp4(\?|$)/i.test(u));
    if (!urls.length) return null;
    const resOf = (u) => {
      const m = u.match(/(\d+)x(\d+)/);
      return m ? parseInt(m[1], 10) * parseInt(m[2], 10) : 0;
    };
    return urls.slice().sort((a, b) => resOf(b) - resOf(a))[0];
  } catch {
    return null;
  }
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  if (!args[0])
    return sendMessageWTyping(from, { text: "Provide Twitter Video URL." }, { quoted: msg });

  const tweetUrl = args[0];
  const tweetId = parseTweetId(tweetUrl);
  if (!tweetId)
    return sendMessageWTyping(from, { text: "Provide a valid Twitter/X post link." }, { quoted: msg });

  const fileDown = getRandom(".mp4");
  try {
    const text = await fetchText(`https://api.fxtwitter.com/status/${tweetId}`);
    const videoUrl = pickVideoUrl(text);
    if (!videoUrl) {
      return sendMessageWTyping(
        from,
        { text: "This tweet has no video to download." },
        { quoted: msg },
      );
    }

    const proc = Bun.spawn(
      ["curl", "-s", "-L", "--max-time", "300", "-A", UA, "-o", fileDown, videoUrl],
      { stdout: "pipe", stderr: "pipe" },
    );
    const code = await proc.exited;
    if (code !== 0) throw new Error(`download failed (curl exit ${code})`);
    const size = fs.statSync(fileDown).size;
    if (size === 0) throw new Error("downloaded file is empty");
    if (size > MAX_BYTES) {
      memoryManager.safeUnlink(fileDown);
      return sendMessageWTyping(
        from,
        { text: "That video is too large to send on WhatsApp (over 50MB)." },
        { quoted: msg },
      );
    }

    await sendMessageWTyping(
      from,
      { video: fs.readFileSync(fileDown), mimetype: "video/mp4" },
      { quoted: msg },
    );
    memoryManager.safeUnlink(fileDown);
  } catch (error) {
    console.error("[twitter] fxtwitter fetch failed:", error?.message || error);
    memoryManager.safeUnlink(fileDown);
    sendMessageWTyping(
      from,
      {
        text: "Sorry, I could not download a video from that tweet. The tweet may have no video, the link may be wrong, or the service may be down. Please try another link.",
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["twitter", "tw", "x"],
  desc: "Download a video from a Twitter/X post link.",
  usage: "twitter <tweet url>",
  handler,
});
