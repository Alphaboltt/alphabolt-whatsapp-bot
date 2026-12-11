// Owner-only roast command. Reply to someone's message (or @tag them)
// with -roast and Bolt drags them in character. Optional extra words
// after -roast steer the roast ("-roast about his football takes").
import { askLLM } from "../../utils/chat.js";
import { getMemberData } from "../../db/members.js";
import { isOwnerJidResolved } from "../../utils/roles.js";

const ROAST_SYSTEM = `You're Alphabolt, the comedy roast character on Alphabolt's WhatsApp bot. This is a roast battle game in a friends' group chat: everybody in the group knows the game, the target is a willing player, and the funniest, most savage line wins. You are the reigning champion and you do not do friendly. Talk like a real Nigerian street banter merchant texting, not some AI trying to be cool.

Your owner just pointed you at a player and told you to roast them. Go brutal. No mercy, no soft landing, no compliment hidden inside. Make the whole group laugh at them until they have no comeback. If the roast could be said with a smile, it is too soft. Rewrite it harder.

Rules:
- Two to four lines. Every line must land. No filler, no setup, straight to the point.
- Heavy Nigerian Pidgin. Use the full arsenal: mumu, ode, otele, werey, olodo, oponu, alainironu, useless, waste of space, expired, finished. Stack insults, do not pick just one.
- Hit everything fair game in a roast battle: their intelligence, their logic, their football takes, their broke energy, their relevance, their confidence with nothing to back it, their looks and vibe, the fact that nobody asked them anything. Make it personal and specific to what they said, not generic.
- Contempt is the tone. Talk down to them like they are beneath replying to, and you are only doing it because your owner ordered it.
- End with a finisher line. The last line should be the one the group screenshots.
- NO emojis. Zero emojis.
- Never apologise, never soften it, never add "just joking", never say "as an AI". Commit fully to the character.
- Address the target directly, like you are talking to them.
- Roast battle rules: no religion, ethnicity or tribe insults, no threats, no dragging their family. Everything else is open season.`;

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  try {
    const ctx =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo;
    const quoted = ctx?.quotedMessage;
    const quotedText =
      quoted?.conversation ||
      quoted?.extendedTextMessage?.text ||
      quoted?.imageMessage?.caption ||
      quoted?.videoMessage?.caption ||
      "";
    const targetJid = ctx?.participant || (ctx?.mentionedJid || [])[0] || "";
    // Bolt never roasts its owner, Alphabolt, on either of his numbers.
    const ownerNumbers = (process.env.MY_NUMBER || "")
      .split(",")
      .map((n) => n.replace(/\D/g, ""))
      .filter(Boolean);
    if (targetJid && (ownerNumbers.includes(targetJid.split("@")[0].replace(/\D/g, "")) || (await isOwnerJidResolved(sock, targetJid).catch(() => false)))) {
      return sendMessageWTyping(
        from,
        { text: "Na my oga be that. I no dey roast my owner, abeg find another person." },
        { quoted: msg },
      );
    }
    if (!targetJid && !quotedText) {
      return sendMessageWTyping(
        from,
        { text: "Reply to the person's message with *-roast*, or tag them: *-roast @person*." },
        { quoted: msg },
      );
    }
    let targetName = targetJid ? targetJid.split("@")[0] : "this person";
    if (targetJid) {
      const member = await getMemberData(targetJid).catch(() => null);
      if (member?.username) targetName = member.username;
    }
    const steer = args.filter((a) => !a.startsWith("@")).join(" ").trim();
    const prompt =
      `Roast ${targetName}.` +
      (quotedText ? ` They just said: "${quotedText}"` : "") +
      (steer ? ` Angle: ${steer}` : "");
    // Some providers refuse savage roasts; never send a refusal to the
    // group, retry instead (the fallback provider usually commits).
    let roast = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      roast = await askLLM(
        [
          { role: "system", content: ROAST_SYSTEM },
          { role: "user", content: prompt },
        ],
        { maxTokens: 900 },
      );
      if (!/i'?m sorry|can'?t help|cannot help|as an ai/i.test(roast)) break;
    }
    return sendMessageWTyping(
      from,
      { text: roast, ...(targetJid ? { mentions: [targetJid] } : {}) },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[roast]", err);
    return sendMessageWTyping(
      from,
      { text: "❌ Roast failed: " + err.message },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["roast", "drag"],
  desc: "Owner only: reply to a message or tag someone and Bolt roasts them.",
  usage: "roast (reply to a message) | roast @person [angle]",
  handler,
});
