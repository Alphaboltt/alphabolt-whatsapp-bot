// Shared Settings / Groups document access for Stage 5 features.
//
// All collections are resolved from db/client.js via dynamic import, never
// from the db helpers' module-level bindings: `bun test` shares one module
// cache across test files, so another file may already have loaded those
// helpers bound to its own fake client (see utils/i18n.js for the same
// pattern). Resolving fresh always uses the client this caller sees, and
// it keeps the live database out of tests. In production the dispatcher
// has already loaded the real client, so this is just a registry lookup.
// Every function here is fail-open on read (null / default) and throws on
// write failure, so the caller can reply with an error instead of crashing.
const loadCollections = async () => {
  const { default: mdClient } = await import("../db/client.js");
  const db = mdClient.db("MyBotDataDB");
  return {
    settings: db.collection("Settings"),
    groups: db.collection("Groups"),
    members: db.collection("Members"),
  };
};

export const getSettingsDoc = async (id) => {
  try {
    const { settings } = await loadCollections();
    return await settings.findOne({ _id: id });
  } catch (err) {
    console.error("[settingsStore] getSettingsDoc failed:", err.message);
    return null;
  }
};

export const updateSettingsDoc = async (id, fields) => {
  const { settings } = await loadCollections();
  await settings.updateOne(
    { _id: id },
    { $set: { ...fields, updatedAt: new Date() } },
    { upsert: true },
  );
  return true;
};

export const getGroupDoc = async (jid) => {
  try {
    const { groups } = await loadCollections();
    return await groups.findOne({ _id: jid });
  } catch (err) {
    console.error("[settingsStore] getGroupDoc failed:", err.message);
    return null;
  }
};

export const updateGroupDoc = async (jid, fields) => {
  const { groups } = await loadCollections();
  await groups.updateOne({ _id: jid }, { $set: fields }, { upsert: true });
  return true;
};

export const getMemberDoc = async (jid) => {
  try {
    const { members } = await loadCollections();
    return await members.findOne({ _id: jid });
  } catch (err) {
    console.error("[settingsStore] getMemberDoc failed:", err.message);
    return null;
  }
};
