import mdClient from "./client.js";

const nigeriaQuizScores = mdClient.db("MyBotDataDB").collection("NigeriaQuizScores");

const addNigeriaQuizPoints = async (groupJid, memberJid, name, points) => {
  try {
    await nigeriaQuizScores.updateOne(
      { _id: `${groupJid}|${memberJid}` },
      {
        $inc: { points, correct: 1 },
        $set: { groupJid, memberJid, name: name || memberJid.split("@")[0], updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error("[nigeriaQuizScores add error]", err.message);
  }
};

const getNigeriaQuizTop = async (groupJid, limit = 10) => {
  try {
    return await nigeriaQuizScores
      .find({ groupJid })
      .sort({ points: -1, correct: -1 })
      .limit(limit)
      .toArray();
  } catch (err) {
    console.error("[nigeriaQuizScores top error]", err.message);
    return [];
  }
};

export { addNigeriaQuizPoints, getNigeriaQuizTop };
