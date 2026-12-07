// Stage 5 group management + automation + owner tools tests.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level with an in-memory fake:
//   Settings, Groups and Members are plain Maps, and findOne/updateOne
//   behave like MongoDB including upsert. The guard test below proves the
//   mock is active. Never mock the "mongodb" package here — that does not
//   intercept the bare specifier and caused a live-session wipe in Stage 3.
// - Nothing here touches the live MongoDB, the live bot, or the network.
// - The translation manifest is read from disk (lang/*.translations.json);
//   no manifest files are written.
import { describe, test, expect, mock, beforeEach } from "bun:test";

mock.module("../db/client.js", () => {
  const makeCollection = () => {
    const docs = new Map();
    return {
      __docs: docs,
      findOne: async (query) => {
        const doc = docs.get(query?._id);
        return doc ? { ...doc } : null;
      },
      updateOne: async (filter, update, options) => {
        let doc = docs.get(filter?._id);
        if (!doc) {
          if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
          doc = { _id: filter._id };
          docs.set(filter._id, doc);
        }
        if (update?.$set) Object.assign(doc, update.$set);
        return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
      },
      insertOne: async (doc) => {
        docs.set(doc._id, { ...doc });
        return { insertedId: doc._id };
      },
    };
  };
  const collections = {
    Settings: makeCollection(),
    Groups: makeCollection(),
    Members: makeCollection(),
  };
  const fakeClient = {
    __mockDbClient: true,
    __collections: collections,
    __reset: () => {
      for (const c of Object.values(collections)) c.__docs.clear();
    },
    db: () => ({
      listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
      createCollection: async () => ({}),
      collection: (name) => collections[name] || makeCollection(),
    }),
  };
  return { default: fakeClient };
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { t, mergeTranslationManifest } from "../utils/i18n.js";
import { CommandRegistry } from "../utils/commandRegistry.js";
import {
  getAutomationSettings,
  setAutomationSwitch,
  setStatusReactEmoji,
  setStatusReplyText,
  isAutomationOn,
  startAlwaysOnline,
  stopAlwaysOnline,
  isAlwaysOnlineActive,
  handleStatusUpdate,
  clearAutomationCache,
  AUTOMATION_SWITCHES,
  DEFAULT_AUTOMATION,
} from "../features/automation.js";
import {
  recordMessage,
  isDeleteProtocol,
  handleDeletedMessage,
  clearAntiDeleteCache,
  getAntiDeleteCacheSize,
} from "../features/antiDelete.js";
import {
  getSudoList,
  addSudo,
  removeSudo,
  isSudoJid,
  normalizeSudoJid,
  getBotMode,
  setBotMode,
  isAllowedInMode,
  getBotPrefix,
  setBotPrefix,
  isValidPrefix,
  clearBotSettingsCache,
} from "../utils/botSettings.js";
import setgoodbyeCmd from "../commands/group/admins/setgoodbye.js";
import groupinfoCmd from "../commands/group/admins/groupinfo.js";
import resetlinkCmd from "../commands/group/admins/resetlink.js";
import moveCmd from "../commands/group/admins/move.js";
import autoCmd from "../commands/owner/automation.js";
import poststatusCmd from "../commands/owner/poststatus.js";
import sudoCmd from "../commands/owner/sudo.js";
import newsletterCmd from "../commands/owner/newsletter.js";
import modeCmd from "../commands/owner/mode.js";
import setprefixCmd from "../commands/owner/setprefix.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const getFakeDb = async () => (await import("../db/client.js")).default;
const seed = async (collection, id, doc) => {
  const fake = await getFakeDb();
  fake.__collections[collection].__docs.set(id, { _id: id, ...doc });
};
const readDoc = async (collection, id) => {
  const fake = await getFakeDb();
  return fake.__collections[collection].__docs.get(id);
};

beforeEach(async () => {
  (await getFakeDb()).__reset();
  clearAutomationCache();
  clearBotSettingsCache();
  clearAntiDeleteCache();
  stopAlwaysOnline();
  process.env.MY_NUMBER = "2348000000001,2348000000002";
});

// Fake socket: records every send, answers group calls with canned data.
const makeSock = (overrides = {}) => {
  const sent = [];
  const calls = [];
  const sock = {
    sent,
    calls,
    user: { id: "999@s.whatsapp.net", lid: "999@lid" },
    sendMessage: async (jid, content, options) => {
      sent.push({ jid, content, options });
      return { key: { id: "fake-id" } };
    },
    sendPresenceUpdate: async () => {},
    readMessages: async () => {},
    groupInviteCode: async () => "ABCDEF123",
    groupRevokeInvite: async () => "NEWCODE456",
    groupAcceptInvite: async () => "222@g.us",
    groupMetadata: async (jid) => ({
      id: jid,
      subject: "Target Group",
      desc: "Target description",
      creation: 1700000000,
      owner: "111@s.whatsapp.net",
      participants: [
        { id: "999@s.whatsapp.net", admin: "admin" },
        { id: "555@s.whatsapp.net", admin: null },
      ],
    }),
    groupParticipantsUpdate: async (jid, jids, action) => {
      calls.push({ jid, jids, action });
      return [{ status: 200 }];
    },
    updateMediaMessage: async () => {},
    ...overrides,
  };
  return sock;
};

// Invoke a command the way the dispatcher does. Returns sent messages.
const invoke = async (
  factory,
  {
    sock,
    args = [],
    evv = "",
    from = "111@g.us",
    isGroup = true,
    senderJid = "123@s.whatsapp.net",
    isGroupAdmin = true,
    groupAdmins = ["999@s.whatsapp.net", "123@s.whatsapp.net"],
    botNumber = ["999@s.whatsapp.net", "999@lid"],
    groupMetadata = null,
    extendedMessageOriginal = null,
    lang = "en",
  } = {},
) => {
  const info = factory();
  const s = sock || makeSock();
  const sent = [];
  const msgInfoObj = {
    sendMessageWTyping: async (jid, message, options) => {
      sent.push({ jid, message, options });
      return { id: "fake-msg-id" };
    },
    prefix: "-",
    senderJid,
    updateName: "Tester",
    isGroup,
    isGroupAdmin,
    groupAdmins,
    botNumber,
    groupMetadata,
    extendedMessageOriginal,
    evv,
    lang,
  };
  const msg = {
    key: { remoteJid: from, participant: senderJid },
    pushName: "Tester",
    message: { conversation: evv },
  };
  await info.handler(s, msg, from, args, msgInfoObj);
  return { sent, sock: s };
};

describe("guard: mocks are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("the fake database is empty at the start of each test", async () => {
    const fake = await getFakeDb();
    expect(fake.__collections.Settings.__docs.size).toBe(0);
    expect(fake.__collections.Groups.__docs.size).toBe(0);
    expect(fake.__collections.Members.__docs.size).toBe(0);
  });
});

describe("stage5 translation manifest", () => {
  test("manifest parses and every key in every language matches English", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "lang", "stage5-groups.translations.json"), "utf8"),
    );
    const langs = Object.keys(manifest).sort();
    expect(langs).toEqual(["en", "es", "fr", "ha", "hi", "pt"]);
    const enKeys = Object.keys(manifest.en).sort();
    expect(enKeys.length).toBeGreaterThan(40);
    for (const code of ["ha", "fr", "es", "pt", "hi"]) {
      expect(Object.keys(manifest[code]).sort()).toEqual(enKeys);
    }
    for (const key of enKeys) {
      expect(key.startsWith("stage5.groups.") || key.startsWith("stage5.auto.")).toBe(true);
    }
    // Placeholders must be spelled the same in every language.
    const placeholders = (text) => (text.match(/\{(\w+)\}/g) || []).sort().join(",");
    for (const key of enKeys) {
      for (const code of ["ha", "fr", "es", "pt", "hi"]) {
        expect(placeholders(manifest[code][key])).toBe(placeholders(manifest.en[key]));
      }
    }
  });

  test("t() returns the stage5 strings in each language and falls back to English", () => {
    expect(t("stage5.groups.goodbyeSet", "en", { text: "Bye!" })).toBe("Goodbye message set: Bye!");
    expect(t("stage5.groups.goodbyeSet", "fr", { text: "Bye!" })).toBe(
      "Message d'au revoir défini : Bye!",
    );
    expect(t("stage5.groups.goodbyeSet", "ha", { text: "Bye!" })).toBe(
      "An sa saƙon bankwana: Bye!",
    );
    expect(t("stage5.auto.modePrivateRefusal", "es")).toBe(
      "Este bot está en modo privado. Solo el dueño puede usar comandos.",
    );
    expect(t("stage5.auto.prefixSet", "pt", { prefix: "." })).toBe(
      "O prefixo agora é .. Os comandos começam com . a partir de agora, sem reiniciar.",
    );
    expect(t("stage5.groups.antiDeleteRepost", "hi", { name: "Ada", text: "hello" })).toBe(
      "Ada का हटाया गया संदेश: hello",
    );
    // A key that exists only in English falls back to English everywhere.
    expect(mergeTranslationManifest({ en: { "stage5.groups.onlyEnglish": "Only English" } })).toBe(
      1,
    );
    expect(t("stage5.groups.onlyEnglish", "fr")).toBe("Only English");
    expect(t("stage5.groups.onlyEnglish", "ha")).toBe("Only English");
  });

  test("t() never throws on stage5 keys and falls back to the fallback text", () => {
    expect(t("stage5.groups.noSuchKey", "en", {}, "fallback text")).toBe("fallback text");
    expect(t("stage5.groups.noSuchKey", "fr")).toBe("stage5.groups.noSuchKey");
  });
});

describe("-setgoodbye", () => {
  test("sets, shows and resets the goodbye text in the Groups doc", async () => {
    await seed("Groups", "111@g.us", { goodbye: "" });
    let res = await invoke(setgoodbyeCmd, { args: ["See", "you", "soon!"], evv: "See you soon!" });
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0].message.text).toBe("Goodbye message set: See you soon!");
    expect((await readDoc("Groups", "111@g.us")).goodbye).toBe("See you soon!");

    res = await invoke(setgoodbyeCmd, { args: [] });
    expect(res.sent[0].message.text).toBe("Goodbye message: See you soon!");

    res = await invoke(setgoodbyeCmd, { args: ["reset"] });
    expect(res.sent[0].message.text).toBe("Goodbye message cleared.");
    expect((await readDoc("Groups", "111@g.us")).goodbye).toBe("");
  });

  test("no args with nothing set explains how to set one", async () => {
    await seed("Groups", "111@g.us", { goodbye: "" });
    const res = await invoke(setgoodbyeCmd, { args: [] });
    expect(res.sent[0].message.text).toContain("No goodbye message set.");
  });
});

describe("-groupinfo and -resetlink", () => {
  const meta = {
    subject: "Test Group",
    desc: "A group for testing",
    creation: 1700000000,
    participants: [
      { id: "111@s.whatsapp.net", admin: "superadmin" },
      { id: "222@s.whatsapp.net", admin: "admin" },
      { id: "333@s.whatsapp.net", admin: null },
    ],
  };

  test("groupinfo shows name, description, counts, creation date and invite link from cached metadata", async () => {
    const res = await invoke(groupinfoCmd, { groupMetadata: meta });
    expect(res.sent).toHaveLength(1);
    const text = res.sent[0].message.text;
    expect(text).toContain("Group info: Test Group");
    expect(text).toContain("Name: Test Group");
    expect(text).toContain("Description: A group for testing");
    expect(text).toContain("Members: 3");
    expect(text).toContain("Admins: 2");
    expect(text).toContain("Created: 14 November 2023");
    expect(text).toContain("https://chat.whatsapp.com/ABCDEF123");
  });

  test("groupinfo still works when the invite link cannot be read", async () => {
    const sock = makeSock({
      groupInviteCode: async () => {
        throw new Error("not admin");
      },
    });
    const res = await invoke(groupinfoCmd, { sock, groupMetadata: meta });
    expect(res.sent[0].message.text).toContain("Members: 3");
    expect(res.sent[0].message.text).toContain("not available");
  });

  test("resetlink returns the new link", async () => {
    const res = await invoke(resetlinkCmd, {});
    expect(res.sent[0].message.text).toBe("New invite link: https://chat.whatsapp.com/NEWCODE456");
  });

  test("resetlink refuses when the bot is not an admin", async () => {
    const res = await invoke(resetlinkCmd, { groupAdmins: ["123@s.whatsapp.net"] });
    expect(res.sent[0].message.text).toBe("The bot is not an admin here.");
  });
});

describe("-move", () => {
  test("removes from the current group and adds to the target group", async () => {
    const res = await invoke(moveCmd, {
      args: ["https://chat.whatsapp.com/INVITE123"],
      extendedMessageOriginal: { participant: "555@s.whatsapp.net" },
      groupMetadata: { owner: "111@s.whatsapp.net" },
    });
    expect(res.sock.calls).toEqual([
      { jid: "111@g.us", jids: ["555@s.whatsapp.net"], action: "remove" },
      { jid: "222@g.us", jids: ["555@s.whatsapp.net"], action: "add" },
    ]);
    expect(res.sent[0].message.text).toContain("Moved @555 to Target Group.");
  });

  test("refuses when the bot is not an admin in the target group", async () => {
    const sock = makeSock({
      groupMetadata: async () => ({
        subject: "Target Group",
        participants: [{ id: "777@s.whatsapp.net", admin: "admin" }],
      }),
    });
    const res = await invoke(moveCmd, {
      sock,
      args: ["222@g.us"],
      extendedMessageOriginal: { participant: "555@s.whatsapp.net" },
      groupMetadata: { owner: "111@s.whatsapp.net" },
    });
    expect(res.sent[0].message.text).toBe(
      "The bot is not an admin in the target group, so it cannot add members there.",
    );
    expect(res.sock.calls).toEqual([]);
  });

  test("refuses without a member or a target", async () => {
    const res = await invoke(moveCmd, { args: [], extendedMessageOriginal: null });
    expect(res.sent[0].message.text).toContain("Reply to or tag the member");
  });

  test("refuses an unresolvable target", async () => {
    const res = await invoke(moveCmd, {
      args: ["not-a-link"],
      extendedMessageOriginal: { participant: "555@s.whatsapp.net" },
    });
    expect(res.sent[0].message.text).toContain("Could not open that target group.");
  });
});

describe("anti-delete", () => {
  const groupMsg = (id, text, kind = "text") => {
    const message = kind === "image" ? { imageMessage: { caption: text } } : { conversation: text };
    return {
      key: { remoteJid: "111@g.us", id, participant: "222@s.whatsapp.net" },
      pushName: "Ada",
      message,
    };
  };
  const deleteMsg = (id) => ({
    key: { remoteJid: "111@g.us", id: "del-1", participant: "333@s.whatsapp.net" },
    message: { protocolMessage: { type: 0, key: { remoteJid: "111@g.us", id } } },
  });

  test("re-posts a deleted text message into the same group only, when ON", async () => {
    await seed("Groups", "111@g.us", { isAntiDeleteOn: true });
    expect(isDeleteProtocol(deleteMsg("m1"))).toBe(true);
    recordMessage(groupMsg("m1", "hello world"));
    const sock = makeSock();
    const res = await handleDeletedMessage(sock, deleteMsg("m1"));
    expect(res).toEqual({ reposted: true, reason: "ok" });
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0].jid).toBe("111@g.us");
    expect(sock.sent[0].content.text).toBe("Deleted message from Ada: hello world");
    expect(sock.sent[0].content.mentions).toEqual(["222@s.whatsapp.net"]);
  });

  test("does nothing when the toggle is OFF", async () => {
    await seed("Groups", "111@g.us", { isAntiDeleteOn: false });
    recordMessage(groupMsg("m1", "hello world"));
    const sock = makeSock();
    const res = await handleDeletedMessage(sock, deleteMsg("m1"));
    expect(res.reposted).toBe(false);
    expect(res.reason).toBe("toggle-off");
    expect(sock.sent).toHaveLength(0);
  });

  test("does nothing when the message was never cached", async () => {
    await seed("Groups", "111@g.us", { isAntiDeleteOn: true });
    const sock = makeSock();
    const res = await handleDeletedMessage(sock, deleteMsg("never-seen"));
    expect(res).toEqual({ reposted: false, reason: "not-cached" });
    expect(sock.sent).toHaveLength(0);
  });

  test("media with no caption re-posts a short note, never media bytes", async () => {
    await seed("Groups", "111@g.us", { isAntiDeleteOn: true });
    recordMessage(groupMsg("m2", "", "image"));
    const sock = makeSock();
    const res = await handleDeletedMessage(sock, deleteMsg("m2"));
    expect(res.reposted).toBe(true);
    expect(sock.sent[0].content.text).toBe("A image from Ada was deleted.");
    expect(JSON.stringify(sock.sent[0].content)).not.toContain("base64");
  });

  test("the cache is in-memory only: at most 100 per group and nothing is written to the DB", async () => {
    await seed("Groups", "111@g.us", { isAntiDeleteOn: true, goodbye: "" });
    for (let i = 0; i < 105; i++) recordMessage(groupMsg(`m${i}`, `msg ${i}`));
    expect(getAntiDeleteCacheSize("111@g.us")).toBe(100);
    const doc = await readDoc("Groups", "111@g.us");
    expect(JSON.stringify(doc)).not.toContain("msg 0");
    expect(doc.goodbye).toBe("");
  });
});

describe("automation switches", () => {
  test("all switches default to OFF with a heart emoji and no reply text", async () => {
    const settings = await getAutomationSettings();
    for (const key of AUTOMATION_SWITCHES) expect(settings[key]).toBe(false);
    expect(settings.statusReactEmoji).toBe("❤️");
    expect(settings.statusReplyText).toBe("");
    expect(await isAutomationOn("autoread")).toBe(false);
    expect(await isAutomationOn("notaswitch")).toBe(false);
  });

  test("setAutomationSwitch stores and reads back", async () => {
    await setAutomationSwitch("autoread", true);
    expect(await isAutomationOn("autoread")).toBe(true);
    expect((await readDoc("Settings", "automation")).autoread).toBe(true);
    await setAutomationSwitch("autoread", false);
    expect(await isAutomationOn("autoread")).toBe(false);
    await expect(setAutomationSwitch("nope", true)).rejects.toThrow("Unknown automation switch");
  });

  test("-auto with no args lists every switch and its state", async () => {
    await setAutomationSwitch("typing", true);
    const res = await invoke(autoCmd, { args: [], from: "123@s.whatsapp.net", isGroup: false });
    const text = res.sent[0].message.text;
    expect(text).toContain("Automation switches");
    expect(text).toContain("ON - Auto-typing");
    expect(text).toContain("OFF - Auto-read");
    expect(text).toContain("Status react emoji: ❤️");
  });

  test("-auto sets a switch and reports it", async () => {
    const res = await invoke(autoCmd, {
      args: ["online", "on"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("Always online turned on.");
    expect(await isAutomationOn("online")).toBe(true);
    // Turning online on starts the timer; turning it off stops it.
    expect(isAlwaysOnlineActive()).toBe(true);
    const off = await invoke(autoCmd, {
      args: ["online", "off"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(off.sent[0].message.text).toBe("Always online turned off.");
    expect(isAlwaysOnlineActive()).toBe(false);
  });

  test("-auto rejects an unknown switch and a missing on/off", async () => {
    let res = await invoke(autoCmd, {
      args: ["nope", "on"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toContain("Unknown automation switch: nope.");
    res = await invoke(autoCmd, { args: ["typing"], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toContain("Use -auto typing on or -auto typing off.");
  });

  test("-auto statusreact and statusreply store their values", async () => {
    let res = await invoke(autoCmd, {
      args: ["statusreact", "🔥"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("Status react emoji set to 🔥.");
    expect((await getAutomationSettings()).statusReactEmoji).toBe("🔥");
    res = await invoke(autoCmd, {
      args: ["statusreply", "Nice", "one!"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("Status reply text set to: Nice one!");
    expect((await getAutomationSettings()).statusReplyText).toBe("Nice one!");
    expect(await setStatusReactEmoji("🎉")).toBe("🎉");
    expect(await setStatusReplyText("hello")).toBe("hello");
  });

  test("always-online timer starts once and never stacks duplicates", async () => {
    const sock = makeSock();
    expect(startAlwaysOnline(sock)).toBe(true);
    expect(startAlwaysOnline(sock)).toBe(false);
    expect(isAlwaysOnlineActive()).toBe(true);
    expect(stopAlwaysOnline()).toBe(true);
    expect(stopAlwaysOnline()).toBe(false);
    expect(isAlwaysOnlineActive()).toBe(false);
  });

  test("status updates react and reply only for known senders", async () => {
    await seed("Members", "123@s.whatsapp.net", { username: "Ada" });
    await seed("Settings", "automation", {
      statusreact: true,
      statusreply: true,
      statusReactEmoji: "🔥",
      statusReplyText: "Nice status!",
    });
    const statusMsg = (participant) => ({
      key: { remoteJid: "status@broadcast", participant, id: "st1" },
      message: { conversation: "my day" },
    });
    // Stranger: nothing happens.
    let sock = makeSock();
    let res = await handleStatusUpdate(sock, statusMsg("999@s.whatsapp.net"));
    expect(res).toEqual({ reacted: false, replied: false });
    expect(sock.sent).toHaveLength(0);
    // Known sender: react on the status and reply in DM.
    sock = makeSock();
    res = await handleStatusUpdate(sock, statusMsg("123@s.whatsapp.net"));
    expect(res).toEqual({ reacted: true, replied: true });
    expect(sock.sent).toHaveLength(2);
    expect(sock.sent[0].jid).toBe("status@broadcast");
    expect(sock.sent[0].content.react.text).toBe("🔥");
    expect(sock.sent[1].jid).toBe("123@s.whatsapp.net");
    expect(sock.sent[1].content.text).toBe("Nice status!");
  });
});

describe("sudo", () => {
  test("add, list and remove round-trip, and isSudoJid follows the list", async () => {
    expect(await getSudoList()).toEqual([]);
    expect(await isSudoJid("2348012345678@s.whatsapp.net")).toBe(false);
    expect(normalizeSudoJid("2348012345678")).toBe("2348012345678@s.whatsapp.net");
    expect(normalizeSudoJid("not a number")).toBe("");

    let res = await invoke(sudoCmd, {
      args: ["add", "2348012345678"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe(
      "2348012345678 is now a sudo user. They can run owner commands.",
    );
    expect(await isSudoJid("2348012345678@s.whatsapp.net")).toBe(true);
    expect((await readDoc("Settings", "sudo")).jids).toEqual(["2348012345678@s.whatsapp.net"]);

    res = await invoke(sudoCmd, {
      args: ["add", "2348012345678"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("2348012345678 is already a sudo user.");

    res = await invoke(sudoCmd, { args: ["list"], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toContain("Sudo users (1):");
    expect(res.sent[0].message.text).toContain("2348012345678");

    res = await invoke(sudoCmd, {
      args: ["remove", "2348012345678"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("2348012345678 is no longer a sudo user.");
    expect(await isSudoJid("2348012345678@s.whatsapp.net")).toBe(false);

    res = await invoke(sudoCmd, {
      args: ["remove", "2348012345678"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("2348012345678 is not a sudo user.");
  });

  test("sudo refuses an invalid number and shows empty list", async () => {
    let res = await invoke(sudoCmd, {
      args: ["add", "abc"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toContain("Give a valid phone number.");
    res = await invoke(sudoCmd, { args: ["list"], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toContain("No sudo users.");
    res = await invoke(sudoCmd, { args: [], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toContain("Use -sudo add");
  });

  test("addSudo and removeSudo throw on an invalid number", async () => {
    await expect(addSudo("xx")).rejects.toThrow("phone number");
    await expect(removeSudo("")).rejects.toThrow("phone number");
  });
});

describe("mode gate", () => {
  test("mode defaults to public and isAllowedInMode blocks only non-owners in private", async () => {
    expect(await getBotMode()).toBe("public");
    expect(isAllowedInMode("public", false)).toBe(true);
    expect(isAllowedInMode("private", false)).toBe(false);
    expect(isAllowedInMode("private", true)).toBe(true);
    expect(isAllowedInMode("private", undefined)).toBe(false);
  });

  test("-mode sets public and private and rejects anything else", async () => {
    let res = await invoke(modeCmd, {
      args: ["private"],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe(
      "Bot mode is now private. Only the owner and sudo users can run commands.",
    );
    expect(await getBotMode()).toBe("private");
    expect((await readDoc("Settings", "botMode")).mode).toBe("private");

    res = await invoke(modeCmd, { args: ["public"], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toBe(
      "Bot mode is now public. Everyone can run commands again.",
    );
    expect(await getBotMode()).toBe("public");

    res = await invoke(modeCmd, { args: ["secret"], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toBe("Mode must be public or private.");
    await expect(setBotMode("secret")).rejects.toThrow("public or private");
  });

  test("-mode with no args reports the current mode", async () => {
    const res = await invoke(modeCmd, { args: [], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toBe("Bot mode is public. Use -mode public or -mode private.");
  });
});

describe("setprefix", () => {
  test("isValidPrefix accepts one symbol and refuses letters, digits, spaces and multi-char input", () => {
    for (const good of [".", "!", "#", "?", "/", "$", "-"]) expect(isValidPrefix(good)).toBe(true);
    for (const bad of ["a", "Z", "1", " ", "", "..", "!!", "a!", null, undefined, 5])
      expect(isValidPrefix(bad)).toBe(false);
  });

  test("-setprefix stores a valid character and reports the current one", async () => {
    let res = await invoke(setprefixCmd, {
      args: ["."],
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe(
      "Prefix is now .. Commands start with . from now on, no restart needed.",
    );
    expect(await getBotPrefix()).toBe(".");
    expect((await readDoc("Settings", "botPrefix")).prefix).toBe(".");

    res = await invoke(setprefixCmd, { args: [], from: "123@s.whatsapp.net", isGroup: false });
    expect(res.sent[0].message.text).toBe(
      "Current prefix is .. Use -setprefix <character> to change it.",
    );
    await expect(setBotPrefix("ab")).rejects.toThrow("exactly one character");
  });

  test("-setprefix refuses letters, digits, spaces and multi-character input", async () => {
    for (const bad of ["a", "1", " ", "..", "!!"]) {
      const res = await invoke(setprefixCmd, {
        args: [bad],
        from: "123@s.whatsapp.net",
        isGroup: false,
      });
      expect(res.sent[0].message.text).toBe(
        "Prefix must be exactly one character, not a letter, digit or space. Try . or ! or # instead.",
      );
    }
    expect(await getBotPrefix()).not.toBe("a");
  });
});

describe("-poststatus and -newsletter", () => {
  test("poststatus refuses empty text and posts text to status@broadcast", async () => {
    let res = await invoke(poststatusCmd, {
      args: [],
      evv: "",
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("Give some text to post as a status.");
    const sock = makeSock();
    res = await invoke(poststatusCmd, {
      sock,
      args: ["Hello"],
      evv: "Hello",
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe("Status posted.");
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0].jid).toBe("status@broadcast");
    expect(sock.sent[0].content.text).toBe("Hello");
  });

  test("newsletter refuses empty text and sends to owner numbers plus sudo users", async () => {
    let res = await invoke(newsletterCmd, {
      args: [],
      evv: "",
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toContain("Give some text to send.");
    await addSudo("2348099999999");
    const sock = makeSock();
    res = await invoke(newsletterCmd, {
      sock,
      args: ["Hi"],
      evv: "Hi team",
      from: "123@s.whatsapp.net",
      isGroup: false,
    });
    expect(res.sent[0].message.text).toBe(
      "Newsletter sent to 3 people (owner numbers plus sudo users).",
    );
    // Sends go through the message queue, so wait a tick for delivery.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const targets = sock.sent.map((s) => s.jid).sort();
    expect(targets).toEqual([
      "2348000000001@s.whatsapp.net",
      "2348000000002@s.whatsapp.net",
      "2348099999999@s.whatsapp.net",
    ]);
    expect(sock.sent[0].content.text).toBe("Hi team");
  });
});

describe("new commands load and a throwing feature does not crash the loader", () => {
  test("all ten new command files export a factory with cmd and handler", async () => {
    const factories = [
      setgoodbyeCmd,
      groupinfoCmd,
      resetlinkCmd,
      moveCmd,
      autoCmd,
      poststatusCmd,
      sudoCmd,
      newsletterCmd,
      modeCmd,
      setprefixCmd,
    ];
    const names = new Set();
    for (const factory of factories) {
      const info = factory();
      expect(Array.isArray(info.cmd)).toBe(true);
      expect(info.cmd.length).toBeGreaterThan(0);
      expect(typeof info.handler).toBe("function");
      expect(typeof info.desc).toBe("string");
      for (const cmd of info.cmd) {
        expect(names.has(cmd)).toBe(false);
        names.add(cmd);
      }
    }
    expect([...names].sort()).toEqual([
      "auto",
      "groupinfo",
      "mode",
      "move",
      "newsletter",
      "poststatus",
      "resetlink",
      "setgoodbye",
      "setprefix",
      "sudo",
    ]);
  });

  test("a throwing handler is contained by the caller's try/catch, like the dispatcher's", async () => {
    const registry = new CommandRegistry();
    registry.registerCommand("owner", {
      cmd: ["thrower"],
      desc: "Throws",
      usage: "thrower",
      handler: async () => {
        throw new Error("kaboom");
      },
    });
    const handler = registry.get("owner", "thrower");
    expect(typeof handler).toBe("function");
    let caught = null;
    try {
      await handler({}, { key: {} }, "123@s.whatsapp.net", [], {
        sendMessageWTyping: async () => {},
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).not.toBeNull();
    expect(caught.message).toBe("kaboom");
    // The registry still holds the command and the loader is unaffected.
    expect(registry.get("owner", "thrower")).toBe(handler);
  });
});

describe("dispatcher wiring contract", () => {
  test("core/messages.js reads the runtime prefix, sudo and private mode", () => {
    const source = fs.readFileSync(path.join(repoRoot, "core", "messages.js"), "utf8");
    expect(source).toContain("const prefix = await getBotPrefix()");
    expect(source).toContain("isSudoJid(senderJid, senderJidAlt)");
    expect(source).toContain("isAllowedInMode(botMode, isOwnerOrSudo || isModerator)");
    expect(source).toContain('"stage5.auto.modePrivateRefusal"');
    expect(source).toContain(
      "isOwnerOrSudo || (await isModeratorJid(sock, senderJid, senderJidAlt))",
    );
  });

  test("core/events.js wires status, anti-delete, auto-read and typing", () => {
    const source = fs.readFileSync(path.join(repoRoot, "core", "events.js"), "utf8");
    expect(source).toContain('msg.key?.remoteJid === "status@broadcast"');
    expect(source).toContain("handleStatusUpdate(sock, msg)");
    expect(source).toContain("isDeleteProtocol(msg)");
    expect(source).toContain("handleDeletedMessage(sock, msg)");
    expect(source).toContain("recordMessage(msg)");
    expect(source).toContain('isAutomationOn("autoread")');
    expect(source).toContain('showTypingPresence(sock, msg.key.remoteJid, "composing")');
    expect(source).toContain('showTypingPresence(sock, msg.key.remoteJid, "recording")');
    expect(source).toContain('event["messages.update"]');
  });

  test("core/connectionUpdate.js starts and stops the always-online timer", () => {
    const source = fs.readFileSync(path.join(repoRoot, "core", "connectionUpdate.js"), "utf8");
    expect(source).toContain("await maybeStartAlwaysOnline(sock)");
    expect(source).toContain("stopAlwaysOnline()");
  });

  test("core/groupEvent.js sends the goodbye text on remove", () => {
    const source = fs.readFileSync(path.join(repoRoot, "core", "groupEvent.js"), "utf8");
    expect(source).toContain("groupDataDB.goodbye");
    expect(source).toContain('events.action === "remove"');
  });

  test("toggle lists antidelete and groupData defaults it off with an empty goodbye", () => {
    const toggleSource = fs.readFileSync(
      path.join(repoRoot, "commands", "owner", "toggle.js"),
      "utf8",
    );
    expect(toggleSource).toContain('antidelete: ["isAntiDeleteOn"');
    const groupSource = fs.readFileSync(path.join(repoRoot, "db", "groupData.js"), "utf8");
    expect(groupSource).toContain('goodbye: ""');
    expect(groupSource).toContain("isAntiDeleteOn: false");
  });
});
