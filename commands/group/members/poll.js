// -poll (Queen-Riam merge, Phase 1, 2026-12-07).
// Any group member can create a poll. Format:
//   -poll Question? | Option 1 | Option 2 | Option 3
// 2 to 12 options. WhatsApp polls are single-choice.
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, prefix } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Polls only work in groups." }, { quoted: msg });
  }

  const parts = args
    .join(" ")
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length < 3) {
    return sendMessageWTyping(
      from,
      {
        text:
          `📊 *Create a poll*\n\n` +
          `Usage: \`${prefix}poll Question? | Option 1 | Option 2\`\n` +
          `Example: \`${prefix}poll Who wins on Tuesday? | United | Leipzig | Draw\``,
      },
      { quoted: msg },
    );
  }

  const question = parts[0];
  const options = parts.slice(1);
  if (options.length > 12) {
    return sendMessageWTyping(from, { text: "❌ At most 12 options." }, { quoted: msg });
  }

  await sendMessageWTyping(
    from,
    {
      poll: {
        name: question,
        values: options,
        selectableCount: 1,
      },
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["poll"],
  desc: "Create a group poll: -poll Question? | Option 1 | Option 2",
  usage: "poll Question? | Option 1 | Option 2",
  section: "group",
  handler,
});
