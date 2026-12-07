// Fixture plugin importing a package that is not installed. Install must
// refuse it and report the missing dependency; nothing is ever installed.
import "definitely-not-a-real-package-xyz";

export default () => ({
  cmd: ["needy"],
  desc: "needs a package that does not exist",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply("should never load");
  },
});
