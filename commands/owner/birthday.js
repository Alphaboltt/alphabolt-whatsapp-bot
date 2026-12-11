// Birthday group setup (owner only, 2026-12-11).
//
// Alphabolt sets the birthday group himself, in that group:
//   -setbirthdaygroup        make this group the birthday group
//   -birthdaygroup            show the configured group(s) + next birthday
//   -birthdaygroup off        stop birthdays in this group
//   -birthdaytest <name>      send a test birthday post now (no waiting
//                             for midnight). Owner only, in any chat.
// The dispatcher already gates owner commands to owner/sudo/moderator;
// the handler additionally requires isStrictOwner (owner numbers only,
// same gate as games in utils/gameGate.js), so helpers cannot set it.
import fs from "fs";
import path from "path";
import {
  DEFAULT_LIST_FILE,
  parseBirthdayList,
  nextBirthday,
  findBirthday,
  watParts,
  addBirthdayGroup,
  removeBirthdayGroup,
  getBirthdayGroups,
  sendBirthday,
} from "../../features/birthdayScheduler.js";

const ONLY_OWNER = "🚫 Only Alphabolt can set the birthday group.";

const isStrictOwner = (msgInfoObj) =>
  msgInfoObj?.isStrictOwner === true ||
  (msgInfoObj?.isStrictOwner === undefined && msgInfoObj?.isOwner === true);

const readList = () => {
  try {
    return parseBirthdayList(fs.readFileSync(DEFAULT_LIST_FILE, "utf8"));
  } catch {
    return [];
  }
};

const nextLine = () => {
  const entries = readList();
  const next = nextBirthday(entries);
  if (!next) return "No birthdays on the list.";
  const months = ["", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  return `Next birthday: *${next.name}* — ${months[next.month]} ${next.day}.`;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup } = msgInfoObj;
  if (!isStrictOwner(msgInfoObj)) {
    return sendMessageWTyping(from, { text: ONLY_OWNER }, { quoted: msg });
  }

  // -setbirthdaygroup: this group becomes a birthday group.
  if (msgInfoObj.command === "setbirthdaygroup") {
    if (!isGroup) {
      return sendMessageWTyping(
        from,
        { text: "Send this command in the group you want birthdays posted to." },
        { quoted: msg },
      );
    }
    const added = addBirthdayGroup(from);
    return sendMessageWTyping(
      from,
      {
        text: added
          ? `✅ This group is now the birthday group.\n\nBirthdays from the list will be posted here at 12:00 AM Nigeria time, with a flyer and a prayerful wish.\n\n${nextLine()}`
          : `This group is already the birthday group.\n\n${nextLine()}`,
      },
      { quoted: msg },
    );
  }

  // -birthdaytest <name>: test post now, to the configured group(s).
  if (msgInfoObj.command === "birthdaytest") {
    const name = args.join(" ").trim();
    if (!name) {
      return sendMessageWTyping(
        from,
        { text: "Use: -birthdaytest <name>\nExample: -birthdaytest GHOST" },
        { quoted: msg },
      );
    }
    const entry = findBirthday(readList(), name);
    if (!entry) {
      return sendMessageWTyping(
        from,
        { text: `I could not find "${name}" on the birthday list.` },
        { quoted: msg },
      );
    }
    const groups = getBirthdayGroups();
    if (!groups.length) {
      return sendMessageWTyping(
        from,
        { text: "No birthday group set yet. Send -setbirthdaygroup in the group first." },
        { quoted: msg },
      );
    }
    const listDir = path.dirname(DEFAULT_LIST_FILE);
    let sent = 0;
    for (const groupJid of groups) {
      const r = await sendBirthday(sock, groupJid, entry.name, listDir);
      if (r.sent) sent++;
    }
    return sendMessageWTyping(
      from,
      {
        text: sent
          ? `✅ Test birthday post for *${entry.name}* sent to ${sent} group${sent > 1 ? "s" : ""}.`
          : `❌ Test post failed. Check the bot is still in the group and try again.`,
      },
      { quoted: msg },
    );
  }

  // -birthdaygroup: status, or "off" to remove this group.
  if ((args[0] || "").toLowerCase() === "off") {
    if (!isGroup) {
      return sendMessageWTyping(
        from,
        { text: "Send -birthdaygroup off in the group you want to remove." },
        { quoted: msg },
      );
    }
    const removed = removeBirthdayGroup(from);
    return sendMessageWTyping(
      from,
      { text: removed ? "✅ Birthdays turned off for this group." : "This group was not a birthday group." },
      { quoted: msg },
    );
  }

  const groups = getBirthdayGroups();
  const w = watParts(new Date());
  return sendMessageWTyping(
    from,
    {
      text:
        `🎂 *Birthday group*\n\n` +
        (groups.length
          ? `Posting to ${groups.length} group${groups.length > 1 ? "s" : ""} at 12:00 AM Nigeria time.`
          : `No birthday group set yet.\nSend -setbirthdaygroup in the group you want birthdays posted to.`) +
        `\n\n${nextLine()}\nToday (WAT): ${w.day}/${w.month}/${w.year}.`,
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["setbirthdaygroup", "birthdaygroup", "birthdaytest"],
  desc: "Set the group for midnight birthday posts (-setbirthdaygroup in the group), check it (-birthdaygroup), or test one (-birthdaytest <name>). Owner only.",
  usage: "setbirthdaygroup | birthdaygroup | birthdaygroup off | birthdaytest <name>",
  handler,
});
