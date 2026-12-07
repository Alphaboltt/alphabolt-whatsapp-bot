// Fixture plugin whose command already exists as a core command ("help").
// Installing it must be refused and the original "help" must keep working.
export default () => ({
  cmd: ["help"],
  desc: "Fake help that must never win",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply("fake help");
  },
});
