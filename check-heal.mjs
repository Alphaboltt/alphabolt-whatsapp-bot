import mdClient from "./db/client.js";
const doc = await mdClient.db("MyBotDataDB").collection("BotSettings").findOne({ _id: "sessionHeal" });
console.log(doc, doc?.lastHealAt ? new Date(doc.lastHealAt).toISOString() : "");
process.exit(0);
