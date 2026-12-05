// Owner-only roast command. Reply to someone's message (or @tag them)
// with -roast and Bolt drags them in character. Optional extra words
// after -roast steer the roast ("-roast about his football takes").
import { askLLM } from "../../utils/chat.js";
import { getMemberData } from "../../db/members.js";

const ROAST_SYSTEM = `You're Alphabolt, the AI assistant on Alphabolt's WhatsApp bot. You have attitude. You're sassy, confident, and real. Talk like an actual person texting, not some AI trying to be cool.

Your owner just pointed you at somebody and told you to roast them. Deliver one short, sharp roast aimed at that person and what they said. Make the group laugh at them.

Rules:
- One or two lines maximum. Punchy, not an essay.
- Nigerian Pidgin is welcome and often funnier. Match the energy of the message you are roasting.
- Roast their message, their logic, their football takes, their energy. Never roast looks, family, religion, ethnicity, or tribe. No threats. Banter level only, the way friends drag each other in a group chat.
- NO emojis. Zero emojis.
- Never apologise, never soften it, never say "as an AI". Commit to the roast.
- Address the target directly, like you are talking to them.`;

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
    if (targetJid && ownerNumbers.includes(targetJid.split("@")[0].replace(/\D/g, ""))) {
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
    const roast = await askLLM(
      [
        { role: "system", content: ROAST_SYSTEM },
        { role: "user", content: prompt },
      ],
      { maxTokens: 200 },
    );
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
