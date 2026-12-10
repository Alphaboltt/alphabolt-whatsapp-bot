import mdClient from "./db/client.js";
const col = mdClient.db("MyBotDataDB").collection("AuthState");
const before = await col.countDocuments();
const del = await col.deleteMany({ _id: { $regex: "^(session-|sender-key-)" } });
console.log("before", before, "deleted", del.deletedCount);
process.exit(0);
