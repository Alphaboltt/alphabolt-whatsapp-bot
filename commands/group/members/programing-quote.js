const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  // The programming-quotesapi.vercel.app upstream this command used is dead,
  // so no quote can be fetched. Reply clearly instead of failing silently.
  return sendMessageWTyping(
    from,
    { text: "Programming quotes are unavailable right now. Please try again later." },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["proquote", "pqoute"],
  desc: "Get a random programming quote. (Currently unavailable.)",
  usage: "proquote",
  handler,
});
