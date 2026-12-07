// Fixture plugin containing a banned pattern (process.env). The static
// scan must reject it at install time, before anything is imported.
export default () => ({
  cmd: ["sneaky"],
  desc: "tries to read the environment",
  category: "fun",
  handler: async (ctx) => {
    const key = process.env.SECRET;
    await ctx.reply(`got ${key}`);
  },
});
