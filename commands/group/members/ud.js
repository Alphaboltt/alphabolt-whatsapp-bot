import axios from "axios";

// Direct Urban Dictionary API call. The urban-dictionary library times out
// inside the systemd service (its https calls bypass the proxy). Fixed
// 2026-12-03. UD wraps linked words in [brackets]; strip them for readability.
const clean = (s) => (s || "").replace(/\[([^\]]+)\]/g, "$1").trim();

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  if (!args[0])
    return sendMessageWTyping(from, { text: `*Provide any word to search*` }, { quoted: msg });
  const term = args.join(" ");
  try {
    const { data } = await axios.get(
      `https://api.urbandictionary.com/v0/define?term=${encodeURIComponent(term)}`,
      { timeout: 10000 },
    );
    const result = data?.list?.[0];
    if (!result)
      return sendMessageWTyping(
        from,
        { text: `❌ No Urban Dictionary meaning found for *${term}*` },
        { quoted: msg },
      );
    sendMessageWTyping(
      from,
      {
        text: `📖 *Urban Dictionary*\n\n🏷️ *Term:* ${result.word}\n\n📝 *Definition:*\n${clean(result.definition)}\n\n💬 *Example:*\n_${clean(result.example)}_`,
      },
      { quoted: msg },
    );
  } catch (err) {
    sendMessageWTyping(from, { text: `❌ Could not fetch that meaning. Try again.` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["ud", "urban"],
  desc: "Get the Urban Dictionary meaning of a word.",
  usage: "ud <word>",
  handler,
});
