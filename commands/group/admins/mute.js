// -mute / -unmute (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). Mutes the group so only
// admins can send. `-mute <minutes>` auto-unmutes after that long;
// `-mute` with no time stays muted until `-unmute`. The auto-unmute timer
// lives in memory: a bot restart cancels it (the group stays muted until
// someone runs -unmute).

let unmuteTimer = null;

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, botNumber, groupAdmins, command, prefix } = msgInfoObj;

  const isBotAdmin = groupAdmins.includes(botNumber[0]) || groupAdmins.includes(botNumber[1]);
  if (!isBotAdmin) {
    return sendMessageWTyping(
      from,
      { text: "❌ I need to be a group admin to mute or unmute." },
      { quoted: msg },
    );
  }

  if (command === "unmute") {
    if (unmuteTimer) {
      clearTimeout(unmuteTimer);
      unmuteTimer = null;
    }
    try {
      await sock.groupSettingUpdate(from, "not_announcement");
      return sendMessageWTyping(from, { text: "🔊 Group unmuted. Everyone can send again." }, { quoted: msg });
    } catch (err) {
      console.error("[mute] unmute failed:", err.message);
      return sendMessageWTyping(from, { text: "❌ Could not unmute the group." }, { quoted: msg });
    }
  }

  // mute
  const minutes = parseInt(args[0], 10);
  const timed = Number.isFinite(minutes) && minutes > 0;
  try {
    await sock.groupSettingUpdate(from, "announcement");
  } catch (err) {
    console.error("[mute] mute failed:", err.message);
    return sendMessageWTyping(from, { text: "❌ Could not mute the group." }, { quoted: msg });
  }

  if (unmuteTimer) {
    clearTimeout(unmuteTimer);
    unmuteTimer = null;
  }

  if (timed) {
    unmuteTimer = setTimeout(async () => {
      unmuteTimer = null;
      try {
        await sock.groupSettingUpdate(from, "not_announcement");
        await sendMessageWTyping(from, { text: "🔊 Group auto-unmuted." });
      } catch (err) {
        console.error("[mute] auto-unmute failed:", err.message);
      }
    }, minutes * 60 * 1000);
    // A restart cancels the timer; the group stays muted until -unmute.
    unmuteTimer.unref?.();
    return sendMessageWTyping(
      from,
      { text: `🔇 Group muted for *${minutes} minute${minutes === 1 ? "" : "s"}*. Only admins can send.` },
      { quoted: msg },
    );
  }

  sendMessageWTyping(
    from,
    { text: `🔇 Group muted. Only admins can send. Use ${prefix}unmute to open it again.` },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["mute", "unmute"],
  desc: "Mute the group (admins only can send) or unmute it.",
  usage: "mute [minutes] | unmute",
  section: "admin",
  handler,
});
