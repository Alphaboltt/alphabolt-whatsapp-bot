import QUESTIONS from "./quizQuestions.js";
import { addQuizPoints } from "../db/quizScores.js";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const QUESTION_TIME_MS = 30_000;
const SPEED_BONUS_MS = 10_000;
const BASE_POINTS = 10;
const SPEED_BONUS = 5;
const NEXT_DELAY_MS = 3_000;

const CATEGORY_LABELS = {
  career: "Career Path",
  trivia: "Football Trivia",
  club: "Guess the Club",
  truefalse: "True or False",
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
    console.error("[footballQuiz send]", e.message),
  );

const standingsText = (game) => {
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points);
  if (!rows.length) return "No points scored yet.";
  const medals = ["🥇", "🥈", "🥉"];
  return rows
    .slice(0, 10)
    .map((r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`)
    .join("\n");
};

const endGame = async (sock, groupJid, game, stoppedEarly = false) => {
  activeGames.delete(groupJid);
  const rows = [...game.scores.values()].sort((a, b) => b.points - a.points);
  const winner = rows[0];
  const title = stoppedEarly ? "🛑 *Quiz stopped!*" : "🏁 *Quiz finished!*";
  let text = `${title}\n━━━━━━━━━━━━━━━━\n${standingsText(game)}`;
  if (winner) {
    text += `\n\n🏆 Winner: @${winner.jid.split("@")[0]} (${winner.name})`;
    text += `\n\nType ${PREFIX}quiz top for the all-time leaderboard.`;
    await send(sock, groupJid, text, [winner.jid]);
  } else {
    await send(sock, groupJid, text);
  }
};

const nextQuestion = (sock, groupJid, game) => {
  game.index += 1;
  if (game.index >= game.questions.length) {
    endGame(sock, groupJid, game).catch((e) => console.error("[footballQuiz end]", e.message));
    return;
  }
  askQuestion(sock, groupJid, game);
};

const askQuestion = (sock, groupJid, game) => {
  const item = game.questions[game.index];
  game.awaiting = true;
  game.questionStartAt = Date.now();
  const label = CATEGORY_LABELS[item.cat] || "Football Quiz";
  const text =
    `⚽ *Question ${game.index + 1}/${game.questions.length}* — ${label}\n` +
    `━━━━━━━━━━━━━━━━\n${item.q}\n\n` +
    `⏱ ${QUESTION_TIME_MS / 1000} seconds! First correct answer wins ${BASE_POINTS} pts (+${SPEED_BONUS} speed bonus under ${SPEED_BONUS_MS / 1000}s). Just type the answer.`;
  send(sock, groupJid, text);

  game.timer = setTimeout(() => {
    if (!game.awaiting) return;
    game.awaiting = false;
    send(sock, groupJid, `⏰ *Time up!* The answer was: *${item.a[0]}*`);
    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextQuestion(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  }, QUESTION_TIME_MS);
};

const startQuiz = async (sock, groupJid, { category = "mixed", count = 10, startedBy, startedByName } = {}) => {
  if (activeGames.has(groupJid)) return { ok: false, reason: "already-running" };

  const pool = category === "mixed" ? QUESTIONS : QUESTIONS.filter((q) => q.cat === category);
  if (!pool.length) return { ok: false, reason: "no-questions" };

  const questions = shuffle(pool).slice(0, Math.min(count, pool.length));
  const game = {
    questions,
    index: -1,
    scores: new Map(),
    timer: null,
    awaiting: false,
    questionStartAt: 0,
    startedBy,
    category,
  };
  activeGames.set(groupJid, game);

  const label = category === "mixed" ? "Mixed" : CATEGORY_LABELS[category] || category;
  await send(
    sock,
    groupJid,
    `🏆 *Football Quiz started!* (${label})\n` +
      `${questions.length} questions. First correct answer each round wins the points.\n` +
      `Type ${PREFIX}quiz stop to end the game. Good luck! ⚽`,
  );

  setTimeout(() => {
    if (activeGames.get(groupJid) === game) nextQuestion(sock, groupJid, game);
  }, NEXT_DELAY_MS);

  return { ok: true };
};

const stopQuiz = async (sock, groupJid) => {
  const game = activeGames.get(groupJid);
  if (!game) return { ok: false };
  if (game.timer) clearTimeout(game.timer);
  game.awaiting = false;
  await endGame(sock, groupJid, game, true);
  return { ok: true };
};

const isQuizActive = (groupJid) => activeGames.has(groupJid);
const getQuizStarter = (groupJid) => activeGames.get(groupJid)?.startedBy || null;

// Fire-and-forget hook called for every incoming message (see core/events.js).
const handleQuizAnswer = async (sock, msg) => {
  try {
    const groupJid = msg.key?.remoteJid;
    if (!groupJid || !groupJid.endsWith("@g.us")) return;
    const game = activeGames.get(groupJid);
    if (!game || !game.awaiting) return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    if (!text || text.startsWith(PREFIX)) return;

    const item = game.questions[game.index];
    if (!item) return;

    const guess = normalize(text);
    const correct = item.a.some((ans) => normalize(ans) === guess);
    if (!correct) return;

    // First correct answer wins the round
    game.awaiting = false;
    if (game.timer) clearTimeout(game.timer);

    const senderJid = msg.key.participant || msg.key.remoteJid;
    const name = msg.pushName || senderJid.split("@")[0];
    const elapsed = Date.now() - game.questionStartAt;
    const bonus = elapsed <= SPEED_BONUS_MS ? SPEED_BONUS : 0;
    const points = BASE_POINTS + bonus;

    const entry = game.scores.get(senderJid) || { jid: senderJid, name, points: 0, correct: 0 };
    entry.points += points;
    entry.correct += 1;
    entry.name = name;
    game.scores.set(senderJid, entry);

    addQuizPoints(groupJid, senderJid, name, points).catch(() => {});

    const bonusLine = bonus ? ` (+${bonus} speed bonus ⚡)` : "";
    await send(
      sock,
      groupJid,
      `✅ *Correct!* @${senderJid.split("@")[0]} (${name}) got it: *${item.a[0]}*\n+${points} pts${bonusLine} • Total this game: ${entry.points} pts`,
      [senderJid],
    );

    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextQuestion(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  } catch (err) {
    console.error("[footballQuiz answer]", err.message);
  }
};

export { startQuiz, stopQuiz, isQuizActive, getQuizStarter, handleQuizAnswer };
