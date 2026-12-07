// Fixture plugin importing a relative file inside plugins/. Loading must
// still resolve the relative import (the engine imports a copy in the
// same directory, not a temp dir elsewhere).
import { word } from "./helper.js";

export default () => ({
  cmd: ["relplug"],
  desc: "uses a relative helper",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply(`got ${word}`);
  },
});
