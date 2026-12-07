const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  // The real.discount API this command used is dead, so no listings can be
  // fetched. Reply clearly instead of failing silently or faking courses.
  return sendMessageWTyping(
    from,
    {
      text: "Free course listings are unavailable right now. Please try again later.",
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["un"],
  desc: "Get free Udemy courses. Add a page number for more. (Currently unavailable.)",
  usage: "un | <page number>",
  handler,
});
