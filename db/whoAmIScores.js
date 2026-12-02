import mdClient from "./client.js";

const whoAmIScores = mdClient.db("MyBotDataDB").collection("WhoAmIScores");

const addWhoAmIPoints = async (groupJid, memberJid, name, points) => {
  try {
    await whoAmIScores.updateOne(
      { _id: `${groupJid}|${memberJid}` },
      {
        $inc: { points, correct: 1 },
        $set: { groupJid, memberJid, name: name || memberJid.split("@")[0], updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error("[whoAmIScores add error]", err.message);
  }
};

const getWhoAmITop = async (groupJid, limit = 10) => {
  try {
    return await whoAmIScores
      .find({ groupJid })
      .sort({ points: -1, correct: -1 })
      .limit(limit)
      .toArray();
  } catch (err) {
    console.error("[whoAmIScores top error]", err.message);
    return [];
  }
};

export { addWhoAmIPoints, getWhoAmITop };
