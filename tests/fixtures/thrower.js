// Fixture plugin whose handler always throws. Loading must succeed and
// invoking it must not crash the dispatcher path: the wrapper replies
// with a short error message instead.
export default () => ({
  cmd: ["thrower"],
  desc: "always throws",
  category: "fun",
  handler: async () => {
    throw new Error("boom");
  },
});
