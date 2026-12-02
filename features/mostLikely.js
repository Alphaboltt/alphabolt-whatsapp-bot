import { getMemberData } from "../db/members.js";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const VOTE_TIME_MS = 60_000;

const PROMPTS = [
  "miss an open goal in front of everybody",
  "fall asleep during a live match",
  "become a millionaire first",
  "forget their own birthday",
  "argue with the referee until they get sent off",
  "spend all their money on sneakers",
  "be late to their own wedding",
  "eat the last slice of pizza without asking anybody",
  "get lost in their own neighbourhood",
  "start a fight in this group chat",
  "cry during a movie",
  "become famous on TikTok",
  "forget to reply to messages for 3 days",
  "win a dance competition",
  "survive the longest on a desert island",
  "finish their food before everybody else",
  "talk their way out of any trouble",
  "fall for a scam",
  "become a football manager one day",
  "score the winning goal in a final",
  "sing in the shower the loudest",
  "spend the whole day on their phone",
  "be this group's unofficial comedian",
  "lend money and never get it back",
  "show up overdressed to a casual party",
  "forget where they parked their car",
  "be the last person to leave a party",
  "become president one day",
  "eat jollof rice every single day",
  "support three different clubs at the same time",
  "shout at the TV during a match",
  "be the first to get married",
  "keep a secret the longest",
  "spill the gist first",
  "get caught dancing alone in their room",
  "win the lottery",
  "forget their password every week",
  "be the best cook in this group",
  "arrive first at every party",
  "sleep through every alarm",
  "be the most dramatic when they are sick",
  "win a rap battle",
  "get lost even with Google Maps",
  "be the first to finish a whole chicken alone",
  "win an argument against anybody",
];

// groupJid -> vote state
const activeVotes = new Map();
// groupJid -> last prompt used (avoid immediate repeats)
const lastPrompt = new Map();

const send = (sock, groupJid, text, mentions = []) =>
  sock.sendMessage(groupJid, mentions.length ? { text, mentions } : { text }).catch((e) =>
    console.error("[mostLikely send]", e.message),
  );

const resolveName = async (jid) => {
  try {
    const d = await getMemberData(jid);
    return (d ? d.username : null) || jid.split("@")[0];
  } catch {
    return jid.split("@")[0];
  }
};

const pickPrompt = (groupJid) => {
  let prompt = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  if (PROMPTS.length > 1 && lastPrompt.get(groupJid) === prompt) {
    prompt = PROMPTS[(PROMPTS.indexOf(prompt) + 1) % PROMPTS.length];
  }
  lastPrompt.set(groupJid, prompt);
  return prompt;
};

const finishVote = async (sock, groupJid, vote, stoppedEarly = false) => {
  activeVotes.delete(groupJid);
  if (vote.timer) clearTimeout(vote.timer);

  const tally = new Map();
  for (const votedJid of vote.votes.values()) {
    tally.set(votedJid, (tally.get(votedJid) || 0) + 1);
  }

  if (!tally.size) {
    await send(sock, groupJid, `😴 *Nobody voted!*\n"Who is most likely to ${vote.prompt}?"\nNo winner this time.`);
    return;
  }

  const rows = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const medals = ["🥇", "🥈", "🥉"];
  const mentions = rows.map(([jid]) => jid);
  const lines = await Promise.all(
    rows.map(async ([jid, count], i) => {
      const name = await resolveName(jid);
      return `${medals[i]} @${jid.split("@")[0]} (${name}) — ${count} vote${count === 1 ? "" : "s"}`;
    }),
  );

  const title = stoppedEarly ? "🗳️ *Voting closed early!*" : "🗳️ *Results are in!*";
  const text =
    `${title}\n` +
    `"Who is most likely to ${vote.prompt}?"\n` +
    `━━━━━━━━━━━━━━━━\n${lines.join("\n")}\n\n` +
    `Total votes: ${vote.votes.size}`;
  await send(sock, groupJid, text, mentions);
};

const startMostLikely = async (sock, groupJid, { startedBy } = {}) => {
  if (activeVotes.has(groupJid)) return { ok: false, reason: "already-running" };

  const vote = {
    prompt: pickPrompt(groupJid),
    votes: new Map(),
    timer: null,
    startedBy,
  };
  activeVotes.set(groupJid, vote);

  await send(
    sock,
    groupJid,
    `🎲 *Most Likely To*\n` +
      `━━━━━━━━━━━━━━━━\n` +
      `Who is most likely to *${vote.prompt}*?\n\n` +
      `Tag (@) the person you pick! You have ${VOTE_TIME_MS / 1000} seconds to vote.\n` +
      `One vote per person. You can change your vote by tagging someone else.`,
  );

  vote.timer = setTimeout(() => {
    if (activeVotes.get(groupJid) === vote) {
      finishVote(sock, groupJid, vote).catch((e) => console.error("[mostLikely finish]", e.message));
    }
  }, VOTE_TIME_MS);

  return { ok: true };
};

const stopMostLikely = async (sock, groupJid) => {
  const vote = activeVotes.get(groupJid);
  if (!vote) return { ok: false };
  await finishVote(sock, groupJid, vote, true);
  return { ok: true };
};

const isMostLikelyActive = (groupJid) => activeVotes.has(groupJid);
const getMostLikelyStarter = (groupJid) => activeVotes.get(groupJid)?.startedBy || null;

// Fire-and-forget hook called for every incoming message (see core/events.js).
const handleMostLikelyVote = async (sock, msg) => {
  try {
    const groupJid = msg.key?.remoteJid;
    if (!groupJid || !groupJid.endsWith("@g.us")) return;
    const vote = activeVotes.get(groupJid);
    if (!vote) return;
    if (wasSentByBot(msg.key)) return;

    const m = msg.message || {};
    const text = m.conversation || m.extendedTextMessage?.text || "";
    if (text.trim().startsWith(PREFIX)) return;

    const mentions = m.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (!mentions.length) return;

    const voterJid = msg.key.participant || msg.key.remoteJid;
    vote.votes.set(voterJid, mentions[0]);
  } catch (err) {
    console.error("[mostLikely]", err.message);
  }
};

export { startMostLikely, stopMostLikely, isMostLikelyActive, getMostLikelyStarter, handleMostLikelyVote };
