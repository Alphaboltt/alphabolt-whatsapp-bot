// Facebook video download (Stage 5). Same flow and limits as -yt
// (utils/socialDownload.js); only facebook.com, www.facebook.com,
// fb.watch and m.facebook.com reach yt-dlp (utils/ytdlp.js SSRF guard).
import { t } from "../../../utils/i18n.js";
import { parseFacebookUrl } from "../../../utils/ytdlp.js";
import { downloadSocialVideo } from "../../../utils/socialDownload.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!args[0]) {
    return reply(
      t(
        "stage5.features.socialNoUrl",
        lang,
        { command: "fb" },
        "Send a link after the command. Example: -fb <link>",
      ),
    );
  }
  const url = parseFacebookUrl(args[0]);
  if (!url) {
    return reply(
      t(
        "stage5.features.socialBadUrl",
        lang,
        { platform: "Facebook" },
        "That does not look like a Facebook link.",
      ),
    );
  }
  await downloadSocialVideo({ url, platform: "Facebook", msg, from, msgInfoObj });
};

export default () => ({
  cmd: ["fb"],
  desc: "Download a Facebook video from its link.",
  usage: "fb <facebook link>",
  section: "media",
  handler,
});
