import { readFileEfficiently } from "../../utils/file.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;

  try {
    const imageBuffer = await readFileEfficiently("./assets/donate.png");
    await sendMessageWTyping(
      from,
      {
        image: imageBuffer,
        caption:
          "Enjoying this bot? Support Alphabolt here:\nhttps://buymeamalt.com/@alphabolt",
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("Failed to load donation image:", err.message);
    await sendMessageWTyping(
      from,
      {
        text: "Enjoying this bot? Support Alphabolt here:\nhttps://buymeamalt.com/@alphabolt",
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["donate", "donation"],
  desc: "Support the bot with a donation.",
  usage: "donate",
  handler,
});
