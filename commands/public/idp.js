const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  if (!args[0] || args[0].includes("http"))
    return sendMessageWTyping(from, { text: `*Provide Username*` }, { quoted: msg });
  // The Instagram web_profile_info endpoint this command used is dead, so no
  // profile picture can be fetched. Reply clearly instead of failing silently.
  return sendMessageWTyping(
    from,
    {
      text: "Instagram profile pictures are unavailable right now. Please try again later.",
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["idp", "dp"],
  desc: "Get an Instagram profile picture from a username. (Currently unavailable.)",
  usage: "idp | dp <username>",
  handler,
});
