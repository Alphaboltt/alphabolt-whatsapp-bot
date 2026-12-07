/*
 * ═══════════════════════════════════════════════════════════════════════════
 * WARNING — REMOTE CODE EXECUTION. This command runs arbitrary JavaScript on
 * the server with the bot's full privileges: it can read every secret in the
 * environment, read and rewrite the database, and send WhatsApp messages as
 * the bot. It is OFF unless the owner sets ENABLE_EVAL=true exactly, and it
 * only ever runs for the owner (isOwner). NEVER enable it on a shared or
 * public deployment, and NEVER set ENABLE_EVAL=true and leave it on.
 * ═══════════════════════════════════════════════════════════════════════════
 */
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv, isOwner } = msgInfoObj;

  // eval = full server access (env secrets, DB). Real owner only, and off unless explicitly enabled.
  // Both gates must pass: the flag must be exactly "true" AND the sender must be the owner.
  if (process.env.ENABLE_EVAL !== "true") {
    return sendMessageWTyping(
      from,
      { text: "❌ Disabled. Set ENABLE_EVAL=true to use it." },
      { quoted: msg },
    );
  }
  if (!isOwner) {
    return sendMessageWTyping(from, { text: "❌ Owner only." }, { quoted: msg });
  }

  if (args.length === 0) {
    return sendMessageWTyping(from, { text: `❌ empty query!` }, { quoted: msg });
  }
  try {
    // oxlint-disable-next-line no-eval -- gated by ENABLE_EVAL + isOwner above
    let resultTest = eval(evv);
    if (typeof resultTest === "object")
      sendMessageWTyping(from, { text: JSON.stringify(resultTest) }, { quoted: msg });
    else sendMessageWTyping(from, { text: resultTest.toString() }, { quoted: msg });
  } catch (err) {
    sendMessageWTyping(from, { text: err.toString() }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["test", "code"],
  desc: "Run a piece of code to test it.",
  usage: "test | code",
  handler,
});
