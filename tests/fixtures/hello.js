// Valid fixture plugin: says hello. Used by tests/pluginSystem.test.js.
// @plugin name: hello
// @plugin version: 1.0.0
// @plugin description: Say hello
// @plugin author: test
// @plugin category: fun
export default () => ({
  cmd: ["hello", "hi"],
  desc: "Say hello",
  category: "fun",
  handler: async (ctx) => {
    await ctx.reply(`Hello ${ctx.senderName || "there"}!`);
  },
});
