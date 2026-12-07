const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, senderJid } = msgInfoObj;
  // `from` is the chat JID, which in a group is the group JID. The sender's
  // own JID/LID is senderJid.
  sendMessageWTyping(from, { text: senderJid || from }, { quoted: msg });
};

export default () => ({
  cmd: ["jid", "lid"],
  desc: "Show your JID or LID.",
  usage: "jid | lid",
  handler,
});
