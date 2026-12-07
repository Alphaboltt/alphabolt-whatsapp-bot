// Malformed fixture: default export returns an object with no cmd array.
export default () => ({
  desc: "no cmd array here",
  handler: async (ctx) => {
    await ctx.reply("should never load");
  },
});
