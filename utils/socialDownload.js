// Shared download flow for the Stage 5 social download commands (-fb,
// -tiktok, -pinterest). Mirrors commands/group/members/ytdl.js exactly:
// same 30-minute / 60 MB limits, same H.264 format ladder, same temp-file
// handling, same honest failure messages. Only the URL allowlist differs
// (see utils/ytdlp.js), so a platform command can never point yt-dlp at
// an arbitrary host.
import fs from "fs";
import memoryManager from "./memory.js";
import { readFileEfficiently, isValidVideoFile } from "./file.js";
import { youtubedl, ytdlpOpts, downloadLimits } from "./ytdlp.js";
import { t } from "./i18n.js";

const getRandom = (ext) => memoryManager.generateTempFileName(ext);

// Test seam: tests inject a fake downloader here so no test ever spawns
// yt-dlp or touches the network. Production never calls this.
let downloaderOverride = null;
export const __setDownloaderForTests = (fn) => {
  downloaderOverride = fn;
};
const runDownloader = (url, opts) => (downloaderOverride || youtubedl)(url, opts);

// A pin/post with no video in it: yt-dlp either errors or hands back an
// image. Check the info dump first so the user gets an honest "no video"
// reply instead of a broken download.
const infoHasVideo = (info) => {
  if (!info || typeof info !== "object") return false;
  if (info.ext && ["mp4", "mov", "webm", "mkv"].includes(String(info.ext).toLowerCase()))
    return true;
  const formats = Array.isArray(info.formats) ? info.formats : [];
  return formats.some((f) => f && f.vcodec && f.vcodec !== "none");
};

// Download one allowlisted social video and send it to the chat.
// Returns true when the video was sent, false otherwise (a reply was
// already sent explaining why).
export const downloadSocialVideo = async ({ url, platform, msg, from, msgInfoObj }) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const fileDown = getRandom(".mp4");
  let fileDownFinal = fileDown;

  try {
    await sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.features.socialProcessing",
          lang,
          {},
          "Downloading your video, please wait...",
        ),
      },
      { quoted: msg },
    );

    // Get info (title + duration + whether there is a video at all)
    let title = "Unknown Video";
    let duration = 0;
    try {
      const info = await runDownloader(url, await ytdlpOpts({ dumpSingleJson: true }));
      title = info.title || "Unknown Video";
      duration = info.duration || 0;
      if (!infoHasVideo(info)) {
        await reply(
          t(
            "stage5.features.socialNoVideo",
            lang,
            { platform },
            `That ${platform} post has no video to download.`,
          ),
        );
        return false;
      }
    } catch (infoError) {
      console.log(`[socialDownload] info fetch failed for ${platform}:`, infoError.message);
    }

    if (duration > 1800) {
      await reply(
        t(
          "stage5.features.socialTooLong",
          lang,
          { minutes: Math.round(duration / 60) },
          `Video is too long (${Math.round(duration / 60)} minutes). Maximum 30 minutes allowed.`,
        ),
      );
      return false;
    }

    const result = await runDownloader(
      url,
      await ytdlpOpts({
        format:
          "bv[height<=1080][vcodec^=avc1][filesize<50M]+ba[ext=m4a][filesize<10M]/best[height<=1080][vcodec^=avc1][filesize_approx<55M]/best[height<=720][ext=mp4]/best[height<=720]/best",
        mergeOutputFormat: "mp4",
        output: fileDown,
        ...downloadLimits,
      }),
    );
    console.log("[socialDownload] yt-dlp result:", JSON.stringify(result)?.slice(0, 300));

    // yt-dlp may write a different extension; check the exact path and nearby variants
    let actualFile = fileDown;
    if (!fs.existsSync(fileDown)) {
      const base = fileDown.replace(/\.[^.]+$/, "");
      const variants = [".mp4", ".mkv", ".webm"].map((e) => base + e);
      actualFile = variants.find((f) => fs.existsSync(f)) || fileDown;
    }

    if (!fs.existsSync(actualFile)) {
      console.error("[socialDownload] file not found after download. Expected:", fileDown);
      await reply(t("stage5.features.socialNoFile", lang, {}, "Video file was not created."));
      return false;
    }
    fileDownFinal = actualFile;
    const stats = await fs.promises.stat(fileDownFinal);
    if (stats.size === 0) {
      await reply(t("stage5.features.socialEmpty", lang, {}, "Video file is empty."));
      return false;
    }
    if (!isValidVideoFile(fileDownFinal)) {
      await reply(
        t(
          "stage5.features.socialNoVideo",
          lang,
          { platform },
          `That ${platform} post has no video to download.`,
        ),
      );
      return false;
    }

    const fileSizeMB = stats.size / (1024 * 1024);
    if (fileSizeMB > 60) {
      memoryManager.safeUnlink(fileDownFinal);
      await reply(
        t(
          "stage5.features.socialTooBig",
          lang,
          { size: fileSizeMB.toFixed(2) },
          `Video is too large to send on WhatsApp (${fileSizeMB.toFixed(2)}MB). Limit is 60MB.`,
        ),
      );
      return false;
    }

    // Read into buffer before enqueuing: BullMQ processes jobs async, file would be
    // deleted by the finally block before the job runs if we pass a path.
    const videoBuffer = await readFileEfficiently(fileDownFinal);
    await sendMessageWTyping(
      from,
      {
        video: videoBuffer,
        caption: t(
          "stage5.features.socialCaption",
          lang,
          { title, size: fileSizeMB.toFixed(2) },
          `Video: ${title}\nSize: ${fileSizeMB.toFixed(2)}MB`,
        ),
        mimetype: "video/mp4",
      },
      { quoted: msg },
    );
    return true;
  } catch (err) {
    console.error(`[socialDownload] ${platform} handler error:`, err);
    const m = (err.message || "").toLowerCase();
    let errorMsg = t(
      "stage5.features.socialFailed",
      lang,
      {},
      "Download failed. Try another link.",
    );
    if (m.includes("no video") || m.includes("no video formats") || m.includes("not a video")) {
      errorMsg = t(
        "stage5.features.socialNoVideo",
        lang,
        { platform },
        `That ${platform} post has no video to download.`,
      );
    } else if (m.includes("unavailable") || m.includes("private") || m.includes("removed")) {
      errorMsg = t(
        "stage5.features.socialUnavailable",
        lang,
        {},
        "Download failed. That video is unavailable or private.",
      );
    }
    await reply(errorMsg);
    return false;
  } finally {
    memoryManager.safeUnlink(fileDownFinal);
    if (fileDownFinal !== fileDown) memoryManager.safeUnlink(fileDown);
  }
};
