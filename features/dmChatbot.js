import mdClient from "../db/client.js";

// DM chatbot switch (Alphabolt, 2026-12-03): the Bolt chatbot auto-replies
// to the owner in DMs. This switch turns that OFF until the owner turns it
// back on with -dmchat on. Group chatbot (-toggle bolt) is separate and
// unaffected. Persisted in Settings so restarts keep the choice.

const settingsCol = mdClient.db("MyBotDataDB").collection("Settings");

let cached = null; // null = not loaded yet

export async function isDmChatbotEnabled() {
  if (cached !== null) return cached;
  try {
    const doc = await settingsCol.findOne({ _id: "dmChatbot" });
    cached = doc ? doc.enabled !== false : true;
  } catch {
    cached = true;
  }
  return cached;
}

export async function setDmChatbotEnabled(enabled) {
  cached = !!enabled;
  await settingsCol.updateOne(
    { _id: "dmChatbot" },
    { $set: { enabled: !!enabled, updatedAt: new Date() } },
    { upsert: true }
  );
  return cached;
}
