// Pinterest video pin download (Stage 5). Same flow and limits as -yt
// (utils/socialDownload.js); only pinterest.com, www.pinterest.com and
// pin.it reach yt-dlp (utils/ytdlp.js SSRF guard). A pin with no video in
// it gets a plain refusal instead of a broken download.
import { t } from "../../../utils/i18n.js";
import { parsePinterestUrl } from "../../../utils/ytdlp.js";
import { downloadSocialVideo } from "../../../utils/socialDownload.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!args[0]) {
    return reply(
      t(
        "stage5.features.socialNoUrl",
        lang,
        { command: "pinterest" },
        "Send a link after the command. Example: -pinterest <link>",
      ),
    );
  }
  const url = parsePinterestUrl(args[0]);
  if (!url) {
    return reply(
      t(
        "stage5.features.socialBadUrl",
        lang,
        { platform: "Pinterest" },
        "That does not look like a Pinterest link.",
      ),
    );
  }
  await downloadSocialVideo({ url, platform: "Pinterest", msg, from, msgInfoObj });
};

export default () => ({
  cmd: ["pinterest"],
  desc: "Download a Pinterest video pin from its link.",
  usage: "pinterest <pinterest link>",
  section: "media",
  handler,
});
