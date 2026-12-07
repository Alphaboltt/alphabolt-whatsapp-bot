// Fixture plugin used for the reload round-trip: version two. The test
// overwrites the installed v1 file with this source and updates the
// recorded checksum (as a reinstall of a new version would), then reloads.
// @plugin name: versioned
// @plugin version: 2.0.0
// @plugin description: Reload me
export default () => ({
  cmd: ["versioned"],
  desc: "Reload me",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply("version two");
  },
});
