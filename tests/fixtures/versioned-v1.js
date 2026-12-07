// Fixture plugin used for the reload round-trip: version one.
// @plugin name: versioned
// @plugin version: 1.0.0
// @plugin description: Reload me
export default () => ({
  cmd: ["versioned"],
  desc: "Reload me",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply("version one");
  },
});
