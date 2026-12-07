import fs from "fs";
import memoryManager from "../../../utils/memory.js";
import { readFileEfficiently, isValidVideoFile } from "../../../utils/file.js";
import { youtubedl, ytdlpOpts, parseYouTubeUrl, downloadLimits } from "../../../utils/ytdlp.js";

const getRandom = (ext) => memoryManager.generateTempFileName(ext);

// YouTube search via Bun fetch + ytInitialData parsing. yt-search (Node https)
// fails inside the systemd service through the egress proxy (SSL
// WRONG_VERSION_NUMBER). Fixed 2026-12-03, same fix as song.js.
const searchYouTubeFirst = async (query) => {
  const res = await fetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US`,
    {
      signal: AbortSignal.timeout(20000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
    },
  );
  if (!res.ok) throw new Error(`YouTube search HTTP ${res.status}`);
  const html = await res.text();
  const marker = "var ytInitialData = ";
  const start = html.indexOf(marker);
  if (start < 0) throw new Error("YouTube search: ytInitialData not found");
  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf(";</script>", jsonStart);
  const data = JSON.parse(html.slice(jsonStart, jsonEnd));
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents || [];
  for (const section of sections) {
    for (const item of section?.itemSectionRenderer?.contents || []) {
      const v = item?.videoRenderer;
      if (v?.videoId) return `https://youtube.com/watch?v=${v.videoId}`;
    }
  }
  return null;
};

const findVideoURL = async (name) => searchYouTubeFirst(name);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, command, evv } = msgInfoObj;

  if (command != "vs") {
    if (!args[0] || !parseYouTubeUrl(args[0])) {
      return sendMessageWTyping(from, { text: `Enter a youtube link after yt` }, { quoted: msg });
    }
  }

  let URL = command == "vs" ? args[0] : parseYouTubeUrl(args[0]);
  if (command == "vs") {
    if (!args[0])
      return sendMessageWTyping(from, { text: `Enter something to search` }, { quoted: msg });
    try {
      URL = await findVideoURL(evv);
      if (!URL)
        return sendMessageWTyping(from, { text: `❌ No video found for: ${evv}` }, { quoted: msg });
    } catch (searchError) {
      console.error("Video search error:", searchError);
      return sendMessageWTyping(
        from,
        { text: `❌ Search failed. Please try again.` },
        { quoted: msg },
      );
    }
  }

  const fileDown = getRandom(".mp4");
  let fileDown_final = fileDown;

  try {
    await sendMessageWTyping(
      from,
      { text: `⏳ Processing video... Please wait.` },
      { quoted: msg },
    );

    // Get info (title + duration)
    let title = "Unknown Video";
    let duration = 0;
    try {
      const info = await youtubedl(URL, await ytdlpOpts({ dumpSingleJson: true }));
      title = info.title || "Unknown Video";
      duration = info.duration || 0;
    } catch (infoError) {
      console.log("Info fetch failed:", infoError.message);
    }

    if (duration > 1800) {
      return sendMessageWTyping(
        from,
        {
          text: `❌ Video is too long (${Math.round(duration / 60)} minutes). Maximum 30 minutes allowed.`,
        },
        { quoted: msg },
      );
    }

    console.log("Downloading:", title, URL);

    // Best H.264 (+AAC, so WhatsApp can play it) up to 1080p whose streams fit under the 60MB send
    // limit (50MB video + <10MB audio), merged by ffmpeg. HLS formats only report filesize_approx,
    // hence the second tier. Falls back to YouTube's pre-muxed 360p when nothing larger fits.
    const result = await youtubedl(
      URL,
      await ytdlpOpts({
        format:
          "bv[height<=1080][vcodec^=avc1][filesize<50M]+ba[ext=m4a][filesize<10M]/best[height<=1080][vcodec^=avc1][filesize_approx<55M]/best[height<=720][ext=mp4]/best[height<=720]/best",
        mergeOutputFormat: "mp4",
        output: fileDown,
        ...downloadLimits,
      }),
    );
    console.log("yt-dlp result:", JSON.stringify(result)?.slice(0, 300));

    // yt-dlp may write a different extension; check the exact path and nearby variants
    let actualFile = fileDown;
    if (!fs.existsSync(fileDown)) {
      const base = fileDown.replace(/\.[^.]+$/, "");
      const variants = [".mp4", ".mkv", ".webm"].map((e) => base + e);
      actualFile = variants.find((f) => fs.existsSync(f)) || fileDown;
    }

    if (!fs.existsSync(actualFile)) {
      console.error("File not found after download. Expected:", fileDown);
      return sendMessageWTyping(from, { text: "❌ Video file was not created." }, { quoted: msg });
    }
    fileDown_final = actualFile;
    const stats = await fs.promises.stat(fileDown_final);
    if (stats.size === 0) {
      return sendMessageWTyping(from, { text: "❌ Video file is empty." }, { quoted: msg });
    }
    if (!isValidVideoFile(fileDown_final)) {
      return sendMessageWTyping(
        from,
        { text: "❌ Video file is not valid or not supported." },
        { quoted: msg },
      );
    }

    const fileSizeMB = stats.size / (1024 * 1024);
    if (fileSizeMB > 60) {
      memoryManager.safeUnlink(fileDown_final);
      return sendMessageWTyping(
        from,
        {
          text: `❌ Video is too large to send on WhatsApp (${fileSizeMB.toFixed(2)}MB). Limit is 60MB.`,
        },
        { quoted: msg },
      );
    }

    // Read into buffer before enqueuing — BullMQ processes jobs async, file would be
    // deleted by the finally block before the job runs if we pass a path.
    const videoBuffer = await readFileEfficiently(fileDown_final);
    await sendMessageWTyping(
      from,
      {
        video: videoBuffer,
        caption: `🎥 *${title}*\n📊 Size: ${fileSizeMB.toFixed(2)}MB`,
        mimetype: "video/mp4",
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("YTDL Handler Error:", err);
    const m = (err.message || "").toLowerCase();
    let errorMsg = "❌ Download failed. ";
    if (m.includes("sign in to confirm") || m.includes("bot")) {
      errorMsg += "YouTube is blocking this server. Set YTDLP_COOKIES to fix.";
    } else if (m.includes("age")) {
      errorMsg += "Age-restricted. Set YTDLP_COOKIES to download.";
    } else if (m.includes("unavailable") || m.includes("private")) {
      errorMsg += "Video is unavailable or private.";
    } else {
      errorMsg += "Please try with a different video.";
    }
    sendMessageWTyping(from, { text: errorMsg }, { quoted: msg });
  } finally {
    memoryManager.safeUnlink(fileDown_final);
    if (fileDown_final !== fileDown) memoryManager.safeUnlink(fileDown);
  }
};

export default () => ({
  cmd: ["yt", "ytv", "vs"],
  section: "media",
  desc: "Download a YouTube video from its link.",
  usage: "yt <youtube link>",
  handler,
});
