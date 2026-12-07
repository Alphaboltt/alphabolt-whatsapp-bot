import dotenv from "dotenv";
dotenv.config();
import { TwitterApi } from "twitter-api-v2";
import fs from "fs";
import axios from "axios";
import memoryManager from "../../../utils/memory.js";

const getRandom = (ext) => memoryManager.generateTempFileName(ext);

const client = new TwitterApi(process.env.TWITTER_BEARER_TOKEN);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { evv, sendMessageWTyping } = msgInfoObj;
  if (!process.env.TWITTER_BEARER_TOKEN)
    return sendMessageWTyping(
      from,
      {
        text: "Twitter video downloads are unavailable right now. A valid X API key is needed.",
      },
      { quoted: msg },
    );
  if (!args[0])
    return sendMessageWTyping(from, { text: "Provide Twitter Video URL." }, { quoted: msg });
  let tweetUrl = args[0];

  if (!tweetUrl.startsWith("http"))
    return sendMessageWTyping(from, { text: "Provide Twitter Video URL." }, { quoted: msg });

  let url = `Direct link for ${evv}\n\n`;

  const fileDown = getRandom(".mp4");

  try {
    const tweetId = tweetUrl.split("/").pop().split("?")[0];
    const tweet = await client.v2.singleTweet(tweetId, {
      expansions: ["attachments.media_keys"],
      "media.fields": ["variants"],
    });

    const media = tweet.includes?.media?.[0];
    if (!media || media.type !== "video") {
      return sendMessageWTyping(
        from,
        { text: "This tweet has no video to download." },
        { quoted: msg },
      );
    }

    const mp4Variants = (media.variants || []).filter(
      (variant) => variant.content_type === "video/mp4",
    );
    if (!mp4Variants.length) {
      return sendMessageWTyping(
        from,
        { text: "This tweet has no video to download." },
        { quoted: msg },
      );
    }

    const highestBitrateVariant = mp4Variants.reduce((prev, current) =>
      prev.bit_rate > current.bit_rate ? prev : current,
    );

    const videoUrl = highestBitrateVariant.url;
    const response = await axios({
      url: videoUrl,
      method: "GET",
      responseType: "stream",
      timeout: 20000,
    });

    const writer = fs.createWriteStream(fileDown);
    response.data.pipe(writer);
    // pipe() doesn't forward source errors: an unhandled 'error' here reaches uncaughtException and shuts the bot down
    response.data.on("error", (err) => {
      console.error("Error reading video stream:", err.message);
      writer.destroy();
      sendMessageWTyping(from, { text: "Error downloading video." }, { quoted: msg });
      memoryManager.safeUnlink(fileDown);
    });

    writer.on("finish", () => {
      console.log("Video downloaded successfully.");
      url += "🎬 " + videoUrl + "\n\n";
      sendMessageWTyping(
        from,
        { video: fs.readFileSync(fileDown), mimetype: "video/mp4" },
        { quoted: msg },
      );
      memoryManager.safeUnlink(fileDown);
    });

    writer.on("error", (err) => {
      console.error("Error downloading video:", err);
      sendMessageWTyping(from, { text: "Error downloading video." }, { quoted: msg });
      memoryManager.safeUnlink(fileDown);
    });
  } catch (error) {
    console.error("Error fetching tweet:", error);
    sendMessageWTyping(
      from,
      {
        text: "Sorry, I could not download a video from that tweet. The tweet may have no video, the link may be wrong, or the X API key may be invalid. Please try another link.",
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
