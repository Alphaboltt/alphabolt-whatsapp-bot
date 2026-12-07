import fs from "fs";
import memoryManager from "../../../utils/memory.js";
import { readFileEfficiently, isValidAudioFile } from "../../../utils/file.js";
import { youtubedl, ytdlpOpts, downloadLimits } from "../../../utils/ytdlp.js";

const getRandom = (ext) => memoryManager.generateTempFileName(ext);

// YouTube search via Bun fetch + ytInitialData parsing. yt-search (Node https)
// fails inside the systemd service through the egress proxy (SSL
// WRONG_VERSION_NUMBER) while passing standalone tests — same fault the
// highlights finder had. Fixed 2026-12-03.
const parseLengthSeconds = (text) => {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.some(Number.isNaN)) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

const searchYouTube = async (query) => {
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

  const videos = [];
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents || [];
  for (const section of sections) {
    for (const item of section?.itemSectionRenderer?.contents || []) {
      const v = item?.videoRenderer;
      if (!v?.videoId) continue;
      videos.push({
        url: `https://youtube.com/watch?v=${v.videoId}`,
        seconds: parseLengthSeconds(v.lengthText?.simpleText),
      });
    }
  }
  return videos;
};

const findSongURL = async (name) => {
  const videos = await searchYouTube(name);
  if (videos.length === 0) throw new Error("No results found");
  // Prefer a normal song-length result (30s–15min); fall back to the first hit.
  const song = videos.find((v) => v.seconds >= 30 && v.seconds <= 900) || videos[0];
  return song.url;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { evv, command, sendMessageWTyping } = msgInfoObj;

  if (!args[0]) return sendMessageWTyping(from, { text: `❌ *Enter song name*` }, { quoted: msg });

  await sendMessageWTyping(from, { text: `🔍 Searching for: *${evv}*...` }, { quoted: msg });
  console.log("Song request:", evv);

  const fileDown = getRandom(".mp3");
  let title = "Unknown Song";

  try {
    let URL;
    try {
      URL = await findSongURL(evv);
      console.log("Found URL:", URL);
    } catch (searchError) {
      console.error("Search failed:", searchError);
      return sendMessageWTyping(from, { text: `❌ No songs found for: *${evv}*` }, { quoted: msg });
    }

    await sendMessageWTyping(from, { text: `⏳ Downloading audio...` }, { quoted: msg });

    // Title (best-effort) runs alongside the actual download instead of before it —
    // the two yt-dlp invocations are independent, no need to serialize them.
    const titlePromise = youtubedl(URL, await ytdlpOpts({ dumpSingleJson: true }))
      .then((info) => {
        title = info.title || "Unknown Song";
      })
      .catch((e) => console.log("Title fetch failed:", e.message));

    // Download + extract to mp3 (yt-dlp uses ffmpeg-static)
    const downloadPromise = youtubedl(
      URL,
      await ytdlpOpts({
        format: "bestaudio/best",
        extractAudio: true,
        audioFormat: "mp3",
        audioQuality: 0,
        output: fileDown,
        ...downloadLimits,
      }),
    );

    await Promise.all([titlePromise, downloadPromise]);

    if (!fs.existsSync(fileDown)) throw new Error("Audio file was not created");
    if (!isValidAudioFile(fileDown)) throw new Error("Invalid audio file generated");

    const stats = await fs.promises.stat(fileDown);
    const fileSizeMB = stats.size / 1024 / 1024;
    if (stats.size === 0) throw new Error("Downloaded file is empty");
    if (fileSizeMB > 50) throw new Error(`File too large: ${fileSizeMB.toFixed(2)}MB (max 50MB)`);

    console.log(`Audio ready: ${fileSizeMB.toFixed(2)}MB - ${title}`);

    const audioBuffer = await readFileEfficiently(fileDown);
    let sock_data;
    if (command === "song") {
      sock_data = {
        document: audioBuffer,
        mimetype: "audio/mpeg",
        fileName: `${title}.mp3`,
        ptt: true,
        caption: `🎵 *${title}*\n📊 Size: ${fileSizeMB.toFixed(2)}MB`,
      };
    } else {
      sock_data = {
        audio: audioBuffer,
        mimetype: "audio/mpeg",
        fileName: `${title}.mp3`,
      };
    }

    await sendMessageWTyping(from, sock_data, { quoted: msg });
    console.log("Audio sent successfully");
  } catch (err) {
    console.error("Song download error:", err);
    const m = (err.message || "").toLowerCase();
    let errorMsg = "❌ Download failed. ";
    if (m.includes("sign in to confirm") || m.includes("bot")) {
      errorMsg += "YouTube is blocking this server. Set YTDLP_COOKIES to fix.";
    } else if (m.includes("age")) {
      errorMsg += "Age-restricted. Set YTDLP_COOKIES to download.";
    } else if (m.includes("not created")) {
      errorMsg += "That result is too long (max 30 min) or live. Try a more specific name.";
    } else if (m.includes("too large")) {
      errorMsg += err.message;
    } else {
      errorMsg += "Please try again with a different song.";
    }
    await sendMessageWTyping(from, { text: errorMsg }, { quoted: msg });
  } finally {
    memoryManager.safeUnlink(fileDown);
  }
};

export default () => ({
  cmd: ["song", "play"],
  section: "media",
  desc: "Download a song by name.",
  usage: "song | play | song [song name]",
  handler,
});
