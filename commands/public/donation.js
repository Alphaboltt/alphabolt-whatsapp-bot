const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;

  // The old code read ./assets/donate.png, which does not exist in the repo,
  // so the image send always failed. Send the text/link card directly.
  await sendMessageWTyping(
    from,
    {
      text: "Enjoying this bot? Support Alphabolt here:\nhttps://buymeamalt.com/@alphabolt",
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["donate", "donation"],
  desc: "Support the bot with a donation.",
  usage: "donate",
  handler,
});
