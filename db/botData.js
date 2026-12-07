import mdClient from "./client.js";

const bot = mdClient.db("MyBotDataDB").collection("AuthTable");

const createBotData = async () => {
  try {
    const res = await bot.findOne({ _id: "bot" });
    if (res == null) {
      await bot.insertOne({
        _id: "bot",
        youtube_session: "",
        disabledGlobally: [],
        // Anti-call mode (Queen-Riam merge, Phase 1): "decline" (default,
        // current behaviour), "off" (let calls ring), "block" (reject + block caller).
        antiCall: "decline",
      });
    } else if (!res.disabledGlobally) {
      await bot.updateOne({ _id: "bot" }, { $set: { disabledGlobally: [] } });
    } else if (res.antiCall === undefined) {
      await bot.updateOne({ _id: "bot" }, { $set: { antiCall: "decline" } });
    }
  } catch (err) {
    console.log(err);
  }
};

const getBotData = async () => {
  try {
    const res = await bot.findOne({ _id: "bot" });
    return res;
  } catch (err) {
    console.error("[botDataDb error]", err.message);
    return null;
  }
};

export { getBotData, createBotData, bot };
