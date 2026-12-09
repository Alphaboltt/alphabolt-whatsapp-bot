const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;

  const text = `*👨‍💻 Owner — Alphabolt*

╭───────────────────────────
│ This bot is owned and run
│ by Alphabolt.
│
│ Type -help to see everything
│ it can do.
│
│ *🍺 Support*
│ buymeamalt.com/@alphabolt
│
│ *⭐ Get your own bot*
│ github.com/WealthFinanceT/
│ alphabolt-whatsapp-bot
╰───────────────────────────`;

  await sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["dev", "developer"],
  desc: "Show who owns this bot.",
  usage: "dev | developer",
  handler,
});
