import QUESTIONS from "./nigeriaQuizQuestions.js";
import { normalize, isCorrectAnswer } from "./footballQuiz.js";
import { addNigeriaQuizPoints } from "../db/nigeriaQuizScores.js";
import { wasSentByBot } from "../core/socket.js";

// Nigeria Quiz (Alphabolt, 2026-12-05): race format. 4 rounds in order:
// Political (10), Food (10), Cultural (10), Random (20). Everyone can
// answer; the FIRST correct answer takes the points. After each round
// the round winner and standings are posted, and points are recorded
// in MongoDB (NigeriaQuizScores) for the all-time leaderboard.

const PREFIX = process.env.PREFIX || "-";
const QUESTION_TIME_MS = 20_000;
const SPEED_BONUS_MS = 5_000;
const BASE_POINTS = 10;
const SPEED_BONUS = 5;
const NEXT_DELAY_MS = 2_500;
const ROUND_DELAY_MS = 4_000;

const ROUNDS = [
  { cat: "political", label: "🏛️ Political", count: 10 },
  { cat: "food", label: "🍲 Food", count: 10 },
  { cat: "cultural", label: "🎭 Cultural", count: 10 },
  { cat: "random", label: "🎲 Random", count: 20 },
];

// groupJid -> game state
const activeGames = new Map();

// Same owner test as core/messages.js (admins get lenient checking).
const expandNumbers = (raw) =>
  (raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((n) => [n + "@s.whatsapp.net", n + "@lid"]);
const ADMIN_JIDS = expandNumbers(process.env.MY_NUMBER);
const isAdminMsg = (msg) => {
  if (msg.key?.fromMe === true) return true;
  const jids = [msg.key?.participant, msg.key?.participantAlt, msg.key?.remoteJid, msg.key?.remoteJidAlt];
  return jids.some((j) => j && ADMIN_JIDS.includes(j));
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

const send = (sock, groupJid, text) =>
  sock.sendMessage(groupJid, { text }).catch((e) =>
    console.error("[nigeriaQuiz send]", e.message),
  );

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const standingsText = (game, title) => {
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points || b.correct - a.correct);
  if (!rows.length) return `${title}\nNo points yet.`;
  const medals = ["🥇", "🥈", "🥉"];
  const lines = rows
    .slice(0, 10)
    .map((r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`);
  return `${title}\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}`;
};

const roundWinnerText = (game, roundLabel) => {
  const rows = [...game.roundScores.values()].sort((a, b) => b.points - a.points || b.correct - a.correct);
  if (!rows.length) return `🏁 *${roundLabel} round over!* Nobody scored this round.`;
  const top = rows[0];
  const tied = rows.filter((r) => r.points === top.points && r.correct === top.correct);
  const names = tied.map((r) => r.name).join(" & ");
  return `🏁 *${roundLabel} round over!*\n🏆 Round winner: *${names}* (${top.points} pts, ${top.correct} correct)`;
};

const clearTimers = (game) => {
  if (game.timer) clearTimeout(game.timer);
  game.timer = null;
};

const endGame = async (sock, groupJid, game, stoppedEarly = false) => {
  clearTimers(game);
  game.awaiting = false;
  activeGames.delete(groupJid);
  const title = stoppedEarly
    ? "🛑 *Nigeria Quiz stopped!* Final standings:"
    : "🇳🇬 *Nigeria Quiz finished!* Final standings:";
  await send(sock, groupJid, standingsText(game, title));
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points || b.correct - a.correct);
  if (rows.length && !stoppedEarly) {
    await send(sock, groupJid, `👑 *Overall winner: ${rows[0].name}* with ${rows[0].points} pts! 🎉`);
  }
};

const askNext = async (sock, groupJid, game) => {
  if (activeGames.get(groupJid) !== game) return;

  // Round finished?
  if (game.qIndex >= game.roundQuestions.length) {
    const round = ROUNDS[game.roundIndex];
    await send(sock, groupJid, roundWinnerText(game, round.label));
    await send(sock, groupJid, standingsText(game, "📊 *Standings so far:*"));
    game.roundIndex += 1;
    if (game.roundIndex >= ROUNDS.length) {
      await endGame(sock, groupJid, game);
      return;
    }
    game.roundScores = new Map();
    game.roundQuestions = shuffle(QUESTIONS.filter((q) => q.cat === ROUNDS[game.roundIndex].cat)).slice(
      0,
      ROUNDS[game.roundIndex].count,
    );
    game.qIndex = 0;
    await send(
      sock,
      groupJid,
      `➡️ *Next round: ${ROUNDS[game.roundIndex].label}* (${game.roundQuestions.length} questions)`,
    );
    game.timer = setTimeout(() => askNext(sock, groupJid, game), ROUND_DELAY_MS);
    return;
  }

  const item = game.roundQuestions[game.qIndex];
  game.current = item;
  game.awaiting = true;
  game.questionStartAt = Date.now();
  const round = ROUNDS[game.roundIndex];
  await send(
    sock,
    groupJid,
    `${round.label} • Q${game.qIndex + 1}/${game.roundQuestions.length}\n❓ ${item.q}\n⏱️ ${QUESTION_TIME_MS / 1000} seconds — first correct answer wins!`,
  );
  game.timer = setTimeout(async () => {
    if (activeGames.get(groupJid) !== game || !game.awaiting) return;
    game.awaiting = false;
    game.qIndex += 1;
    await send(sock, groupJid, `⏰ *Time up!* The answer was: *${item.a[0]}*`);
    game.timer = setTimeout(() => askNext(sock, groupJid, game), NEXT_DELAY_MS);
  }, QUESTION_TIME_MS);
};

const startNigeriaQuiz = async (sock, groupJid, { startedBy, startedByName } = {}) => {
  if (activeGames.has(groupJid)) return { ok: false, reason: "active" };
  const game = {
    startedBy,
    startedByName,
    roundIndex: 0,
    roundQuestions: shuffle(QUESTIONS.filter((q) => q.cat === ROUNDS[0].cat)).slice(0, ROUNDS[0].count),
    qIndex: 0,
    current: null,
    awaiting: false,
    questionStartAt: 0,
    timer: null,
    scores: new Map(), // jid -> { name, points, correct }
    roundScores: new Map(),
  };
  activeGames.set(groupJid, game);
  await send(
    sock,
    groupJid,
    `🇳🇬 *NIGERIA QUIZ* 🇳🇬\n━━━━━━━━━━━━━━━━\n` +
      `4 rounds: 🏛️ Political (10) • 🍲 Food (10) • 🎭 Cultural (10) • 🎲 Random (20)\n` +
      `Anyone can answer — *first correct answer* takes the points!\n` +
      `Correct = 10 pts (+5 speed bonus under 5 seconds). ${QUESTION_TIME_MS / 1000} seconds per question.\n` +
      `Round winners and standings after every round. Good luck! 🍀`,
  );
  game.timer = setTimeout(() => askNext(sock, groupJid, game), ROUND_DELAY_MS);
  return { ok: true };
};

const stopNigeriaQuiz = async (sock, groupJid) => {
  const game = activeGames.get(groupJid);
  if (!game) return { ok: false };
  await endGame(sock, groupJid, game, true);
  return { ok: true };
};

const isNigeriaQuizActive = (groupJid) => activeGames.has(groupJid);
const getNigeriaQuizStarter = (groupJid) => activeGames.get(groupJid)?.startedBy || null;

// Fire-and-forget hook called for every incoming message (see core/events.js).
const handleNigeriaQuizAnswer = async (sock, msg) => {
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
    const norm = normalize(text);

    const correct = isCorrectAnswer(norm, game.current.a, !isAdminMsg(msg));
    if (!correct) return; // wrong guesses are free, race continues

    game.awaiting = false;
    clearTimers(game);
    const item = game.current;
    game.qIndex += 1;

    const elapsed = Date.now() - game.questionStartAt;
    const bonus = elapsed <= SPEED_BONUS_MS ? SPEED_BONUS : 0;
    const points = BASE_POINTS + bonus;

    const total = game.scores.get(senderJid) || { name, points: 0, correct: 0 };
    total.name = name;
    total.points += points;
    total.correct += 1;
    game.scores.set(senderJid, total);

    const roundScore = game.roundScores.get(senderJid) || { name, points: 0, correct: 0 };
    roundScore.name = name;
    roundScore.points += points;
    roundScore.correct += 1;
    game.roundScores.set(senderJid, roundScore);

    addNigeriaQuizPoints(groupJid, senderJid, name, points).catch(() => {});

    const bonusLine = bonus ? ` (+${bonus} speed bonus ⚡)` : "";
    await send(
      sock,
      groupJid,
      `✅ *Correct, ${name}!* Answer: *${item.a[0]}*\n+${points} pts${bonusLine} • Your total: ${total.points} pts`,
    );
    game.timer = setTimeout(() => askNext(sock, groupJid, game), NEXT_DELAY_MS);
  } catch (err) {
    console.error("[nigeriaQuiz]", err.message);
  }
};

export {
  startNigeriaQuiz,
  stopNigeriaQuiz,
  isNigeriaQuizActive,
  getNigeriaQuizStarter,
  handleNigeriaQuizAnswer,
};
