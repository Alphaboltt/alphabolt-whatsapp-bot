// -removebg: remove the background from an image. Reply to the image.
// Runs locally with rembg (u2netp model, free, no API key) via
// scripts/rembg_remove.py. The old remove.bg route is gone: the stored
// REMOVE_BG_KEY returned 403 (invalid) when tested live 2026-12-11, and
// the default rembg bria-rmbg model (~1GB) OOMs on this VM, so u2netp
// (~5MB, verified live on a real photo) is used instead.
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { downloadContentFromMessage } from "baileys";
import memoryManager from "../../../utils/memory.js";
import { getMediaFlags } from "../../../utils/mediaFlags.js";

const execFileAsync = promisify(execFile);
const getRandom = (ext) => memoryManager.generateTempFileName(ext);
const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "rembg_remove.py",
);

const removeBackground = async (inputPath, outputPath) => {
  // The runtime sets PYTHONNOUSERSITE=1, which hides the pip --user
  // install of rembg. Point python at it explicitly instead.
  const userSite = path.join(
    process.env.HOME || "/home/hatch",
    ".local",
    "lib",
    "python3.12",
    "site-packages",
  );
  const env = { ...process.env, PYTHONNOUSERSITE: "0" };
  env.PYTHONPATH = env.PYTHONPATH ? `${userSite}:${env.PYTHONPATH}` : userSite;
  await execFileAsync("python3", [SCRIPT, inputPath, outputPath], {
    timeout: 120000,
    env,
  });
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { type, content, sendMessageWTyping, extendedMessageOriginal } = msgInfoObj;

  const { isTaggedImage } = getMediaFlags(type, content);

  if (!isTaggedImage && !msg.message.imageMessage) {
    return sendMessageWTyping(from, { text: `*Reply to image only*` }, { quoted: msg });
  }

  let downloadFilePath;
  if (msg.message.imageMessage) {
    downloadFilePath = msg.message.imageMessage;
  } else {
    downloadFilePath = extendedMessageOriginal?.quotedMessage?.imageMessage;
  }
  const stream = await downloadContentFromMessage(downloadFilePath, "image");
  let buffer = Buffer.from([]);
  for await (const chunk of stream) {
    buffer = Buffer.concat([buffer, chunk]);
  }
  const media = getRandom(".jpeg");
  await fs.promises.writeFile(media, buffer);
  const outputPath = getRandom(".png");
  try {
    await removeBackground(media, outputPath);
    try {
      await sendMessageWTyping(
        from,
        {
          image: await fs.promises.readFile(outputPath),
          mimetype: "image/png",
          caption: `*Sent by Alphabolt*`,
        },
        { quoted: msg },
      );
    } catch (err) {
      sendMessageWTyping(from, { text: err.toString() }, { quoted: msg });
    } finally {
      memoryManager.safeUnlink(media);
      memoryManager.safeUnlink(outputPath);
    }
  } catch (err) {
    console.error("[removebg] local removal failed:", err?.message || err);
    sendMessageWTyping(
      from,
      { text: "Sorry, background removal failed for that image. Try a clearer photo and try again." },
      { quoted: msg },
    );
    memoryManager.safeUnlink(media);
    memoryManager.safeUnlink(outputPath);
  }
};

export default () => ({
  cmd: ["removebg", "bg"],
  desc: "Remove the background from an image. Reply to the image.",
  usage: "removebg | reply to image",
  handler,
});
