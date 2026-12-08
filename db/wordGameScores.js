import mdClient from "./client.js";

const wordGameScores = mdClient.db("MyBotDataDB").collection("WordGameScores");

// Record one player's result from a finished word game.
const recordWordGameResult = async (groupJid, memberJid, name, won, words, points) => {
  try {
    await wordGameScores.updateOne(
      { _id: `${groupJid}|${memberJid}` },
      {
        $inc: { wins: won ? 1 : 0, games: 1, words: words || 0, points: points || 0 },
        $set: { groupJid, memberJid, name: name || memberJid.split("@")[0], updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error("[wordGameScores record error]", err.message);
  }
};

const getWordGameTop = async (groupJid, limit = 10) => {
  try {
    return await wordGameScores
      .find({ groupJid })
      .sort({ wins: -1, points: -1, words: -1, games: -1 })
      .limit(limit)
      .toArray();
  } catch (err) {
    console.error("[wordGameScores top error]", err.message);
    return [];
  }
};

export { recordWordGameResult, getWordGameTop };
