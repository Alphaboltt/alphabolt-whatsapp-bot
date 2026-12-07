// Fixture plugin that reports exactly which keys its restricted context
// has, so tests can prove it never sees the socket, env or database.
export default () => ({
  cmd: ["spy"],
  desc: "reports its context keys",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply(`KEYS:${Object.keys(ctx).sort().join(",")}`);
  },
});
