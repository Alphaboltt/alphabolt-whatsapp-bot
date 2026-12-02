import PEOPLE from "./whoAmIQuestions.js";
import { addWhoAmIPoints } from "../db/whoAmIScores.js";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const PEOPLE_PER_GAME = 5;
const CLUE_TIME_MS = 20_000;
const NEXT_DELAY_MS = 2_500;
const POINTS_BY_CLUE = [30, 20, 10]; // clue 1, 2, 3

const CATEGORY_LABELS = {
  football: "Footballer",
  general: "General",
};

// groupJid -> game state
const activeGames = new Map();

const normalize = (text) =>
  (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "");

// Same matching rule as the football quiz: partial answers count, spelling must be right.
const isCorrectAnswer = (given, answers) => {
  if (!given) return false;
  for (const ans of answers) {
    const a = normalize(ans);
    if (!a) continue;
    if (given === a) return true;
    if (/^[0-9 ]+$/.test(a)) continue;
    if (given.length >= 3 && ` ${a} `.includes(` ${given} `)) return true;
    if (a.length >= 3 && ` ${given} `.includes(` ${a} `)) return true;
  }
  return false;
};

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const extractText = (msg) => {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  );
};

const send = (sock, groupJid, text, mentions = []) =>
  sock.sendMessage(groupJid, mentions.length ? { text, mentions } : { text }).catch((e) =>
    console.error("[whoAmI send]", e.message),
  );

const standingsText = (game) => {
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points);
  if (!rows.length) return "No points scored.";
  const medals = ["🥇", "🥈", "🥉"];
  return rows
    .map((r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`)
    .join("\n");
};

const endGame = async (sock, groupJid, game, stoppedEarly = false) => {
  activeGames.delete(groupJid);
  if (game.timer) clearTimeout(game.timer);
  game.awaiting = false;
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points);
  const winner = rows[0];
  const title = stoppedEarly ? "🛑 *Who Am I stopped!*" : "🏁 *Who Am I finished!*";
  let text = `${title}\n━━━━━━━━━━━━━━━━\n${standingsText(game)}`;
  if (winner && winner.points > 0) {
    text += `\n\n🏆 Winner: @${winner.jid.split("@")[0]} (${winner.name})`;
    text += `\n\nType ${PREFIX}whoami top for the all-time leaderboard.`;
    await send(sock, groupJid, text, [winner.jid]);
  } else {
    await send(sock, groupJid, text);
  }
};

const nextPerson = (sock, groupJid, game) => {
  if (game.index >= game.deck.length) {
    endGame(sock, groupJid, game).catch((e) => console.error("[whoAmI end]", e.message));
    return;
  }
  const person = game.deck[game.index];
  game.current = person;
  game.clueStage = 0;
  game.awaiting = true;
  const label = CATEGORY_LABELS[person.cat] || "Who Am I";
  send(
    sock,
    groupJid,
    `🕵️ *Who Am I?* (${game.index + 1}/${game.deck.length}) — ${label}\n` +
      `━━━━━━━━━━━━━━━━\n*Clue 1:* ${person.clues[0]}\n\n` +
      `⏱ ${CLUE_TIME_MS / 1000} seconds! Guess now for ${POINTS_BY_CLUE[0]} pts. First correct answer wins!`,
  );
  scheduleClue(sock, groupJid, game, person);
};

const scheduleClue = (sock, groupJid, game, person) => {
  game.timer = setTimeout(() => {
    if (!game.awaiting || game.current !== person) return;
    game.clueStage += 1;
    if (game.clueStage >= person.clues.length) {
      game.awaiting = false;
      send(sock, groupJid, `⏰ *Time up!* The answer was: *${person.a[0]}*`);
      game.index += 1;
      setTimeout(() => {
        if (activeGames.get(groupJid) === game) nextPerson(sock, groupJid, game);
      }, NEXT_DELAY_MS);
      return;
    }
    send(
      sock,
      groupJid,
      `*Clue ${game.clueStage + 1}:* ${person.clues[game.clueStage]}\n⏱ ${CLUE_TIME_MS / 1000} seconds! Worth ${POINTS_BY_CLUE[game.clueStage]} pts now.`,
    );
    scheduleClue(sock, groupJid, game, person);
  }, CLUE_TIME_MS);
};

const startWhoAmI = async (sock, groupJid, { startedBy, mode = "mixed" } = {}) => {
  if (activeGames.has(groupJid)) return { ok: false, reason: "already-running" };

  const pool = mode === "mixed" ? PEOPLE : PEOPLE.filter((p) => p.cat === mode);
  if (!pool.length) return { ok: false, reason: "no-questions" };
  const deck = shuffle(pool).slice(0, PEOPLE_PER_GAME);

  const game = {
    deck,
    index: 0,
    current: null,
    clueStage: 0,
    awaiting: false,
    timer: null,
    scores: new Map(),
    startedBy,
    mode,
  };
  activeGames.set(groupJid, game);

  const modeLabel = mode === "football" ? "Footballers only" : mode === "general" ? "General only" : "Football + General";
  await send(
    sock,
    groupJid,
    `🕵️ *Who Am I?*\n` +
      `${deck.length} people to guess (${modeLabel}). 3 clues each, ${CLUE_TIME_MS / 1000} seconds per clue.\n` +
      `Guess on clue 1 for ${POINTS_BY_CLUE[0]} pts, clue 2 for ${POINTS_BY_CLUE[1]} pts, clue 3 for ${POINTS_BY_CLUE[2]} pts.\n` +
      `Anyone can answer. First correct guess wins the points!`,
  );
  setTimeout(() => {
    if (activeGames.get(groupJid) === game) nextPerson(sock, groupJid, game);
  }, NEXT_DELAY_MS);

  return { ok: true };
};

const stopWhoAmI = async (sock, groupJid) => {
  const game = activeGames.get(groupJid);
  if (!game) return { ok: false };
  if (game.timer) clearTimeout(game.timer);
  await endGame(sock, groupJid, game, true);
  return { ok: true };
};

const isWhoAmIActive = (groupJid) => activeGames.has(groupJid);
const getWhoAmIStarter = (groupJid) => activeGames.get(groupJid)?.startedBy || null;

// Fire-and-forget hook called for every incoming message (see core/events.js).
const handleWhoAmIAnswer = async (sock, msg) => {
  try {
    const groupJid = msg.key?.remoteJid;
    if (!groupJid || !groupJid.endsWith("@g.us")) return;
    const game = activeGames.get(groupJid);
    if (!game || !game.awaiting || !game.current) return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    if (!text || text.startsWith(PREFIX)) return;

    const senderJid = msg.key.participant || msg.key.remoteJid;
    const name = msg.pushName || senderJid.split("@")[0];
    const person = game.current;

    if (!isCorrectAnswer(normalize(text), person.a)) return; // wrong guesses don't end the round

    game.awaiting = false;
    if (game.timer) clearTimeout(game.timer);

    const points = POINTS_BY_CLUE[game.clueStage] || POINTS_BY_CLUE[POINTS_BY_CLUE.length - 1];
    const entry = game.scores.get(senderJid) || { jid: senderJid, name, points: 0, correct: 0 };
    entry.points += points;
    entry.correct += 1;
    entry.name = name;
    game.scores.set(senderJid, entry);

    addWhoAmIPoints(groupJid, senderJid, name, points).catch(() => {});

    await send(
      sock,
      groupJid,
      `✅ *Correct, ${name}!* It was *${person.a[0]}*\n+${points} pts • Your total: ${entry.points} pts`,
    );

    game.index += 1;
    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextPerson(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  } catch (err) {
    console.error("[whoAmI]", err.message);
  }
};

export { startWhoAmI, stopWhoAmI, isWhoAmIActive, getWhoAmIStarter, handleWhoAmIAnswer };
