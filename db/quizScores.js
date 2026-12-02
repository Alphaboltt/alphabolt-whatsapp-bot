import mdClient from "./client.js";

const quizScores = mdClient.db("MyBotDataDB").collection("QuizScores");

const addQuizPoints = async (groupJid, memberJid, name, points) => {
  try {
    await quizScores.updateOne(
      { _id: `${groupJid}|${memberJid}` },
      {
        $inc: { points, correct: 1 },
        $set: { groupJid, memberJid, name: name || memberJid.split("@")[0], updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error("[quizScores add error]", err.message);
  }
};

const getQuizTop = async (groupJid, limit = 10) => {
  try {
    return await quizScores
      .find({ groupJid })
      .sort({ points: -1, correct: -1 })
      .limit(limit)
      .toArray();
  } catch (err) {
    console.error("[quizScores top error]", err.message);
    return [];
  }
};

const getQuizScore = async (groupJid, memberJid) => {
  try {
    return await quizScores.findOne({ _id: `${groupJid}|${memberJid}` });
  } catch (err) {
    console.error("[quizScores get error]", err.message);
    return null;
  }
};

export { addQuizPoints, getQuizTop, getQuizScore };
