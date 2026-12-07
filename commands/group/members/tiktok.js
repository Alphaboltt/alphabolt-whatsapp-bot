// TikTok video download (Stage 5). Same flow and limits as -yt
// (utils/socialDownload.js); only tiktok.com, www.tiktok.com,
// vm.tiktok.com and vt.tiktok.com reach yt-dlp (utils/ytdlp.js SSRF guard).
import { t } from "../../../utils/i18n.js";
import { parseTikTokUrl } from "../../../utils/ytdlp.js";
import { downloadSocialVideo } from "../../../utils/socialDownload.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!args[0]) {
    return reply(
      t(
        "stage5.features.socialNoUrl",
        lang,
        { command: "tiktok" },
        "Send a link after the command. Example: -tiktok <link>",
      ),
    );
  }
  const url = parseTikTokUrl(args[0]);
  if (!url) {
    return reply(
      t(
        "stage5.features.socialBadUrl",
        lang,
        { platform: "TikTok" },
        "That does not look like a TikTok link.",
      ),
    );
  }
  await downloadSocialVideo({ url, platform: "TikTok", msg, from, msgInfoObj });
};

export default () => ({
  cmd: ["tiktok"],
  desc: "Download a TikTok video from its link.",
  usage: "tiktok <tiktok link>",
  section: "media",
  handler,
});
