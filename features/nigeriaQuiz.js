import QUESTIONS from "./nigeriaQuizQuestions.js";
import { normalize, isCorrectAnswer } from "./footballQuiz.js";
import { addNigeriaQuizPoints } from "../db/nigeriaQuizScores.js";
import mdClient from "../db/client.js";
import { wasSentByBot } from "../core/socket.js";

// Nigeria Quiz (Alphabolt, 2026-12-05; two modes 2026-12-06). Bank: 100
// questions (25 each: Political, Food, Cultural, Random).
// Type 1 "race": 4 rounds (Political 10, Food 10, Cultural 10, Random 20).
// Everyone can answer; the FIRST correct answer takes the points.
// Type 2 "turn": players type "join" during a 90-second join phase (the
// bot tags everyone every 10 seconds), then 50 questions are asked turn
// by turn, one player at a time. Points recorded in MongoDB
// (NigeriaQuizScores) for the all-time leaderboard in both modes.

const PREFIX = process.env.PREFIX || "-";
const QUESTION_TIME_MS = 20_000;
const SPEED_BONUS_MS = 5_000;
const BASE_POINTS = 10;
const SPEED_BONUS = 5;
const NEXT_DELAY_MS = 2_500;
const ROUND_DELAY_MS = 4_000;
const JOIN_TIME_MS = 90_000;
const JOIN_REMIND_MS = 10_000;
const TURN_TOTAL_Q = 50;
const TURN_MIN_PLAYERS = 2;
// Per-player difficulty (Alphabolt, 2026-12-06): these numbers always get
// simple questions / hard questions in turn mode. Matched on the last 10
// digits of the player's number.
const EASY_NUMBERS = ["7065552478"];
const HARD_NUMBERS = ["7060454849"];
const playerDifficulty = (num) => {
  const digits = (num || "").replace(/\D/g, "");
  if (EASY_NUMBERS.some((n) => digits.endsWith(n))) return "easy";
  if (HARD_NUMBERS.some((n) => digits.endsWith(n))) return "hard";
  return "any";
};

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

// Answer check (Alphabolt, 2026-12-06): just ONE name from the answer is
// enough — "Azikiwe" or "Nnamdi" alone counts for "Nnamdi Azikiwe", for
// every player, not only admins. Numeric answers stay exact-only.
const TOKEN_STOPWORDS = new Set(["the", "and", "of", "soup", "state", "nigeria", "festival"]);
const isNaijaCorrect = (norm, answers) => {
  if (isCorrectAnswer(norm, answers, true)) return true;
  const givenTokens = norm.split(" ").filter((t) => t.length >= 3 && !TOKEN_STOPWORDS.has(t));
  if (!givenTokens.length) return false;
  for (const ans of answers) {
    const a = normalize(ans);
    if (!a || /^[0-9 ]+$/.test(a)) continue; // numeric answers: exact only
    const ansTokens = a.split(" ").filter((t) => t.length >= 3 && !TOKEN_STOPWORDS.has(t));
    if (givenTokens.some((t) => ansTokens.includes(t))) return true;
  }
  return false;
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
    console.error("[nigeriaQuiz send]", e.message),
  );

// Tag every group member (join-phase reminders). Falls back to a plain
// message when group metadata cannot be fetched.
const sendTagAll = async (sock, groupJid, text) => {
  try {
    const meta = await sock.groupMetadata(groupJid);
    const mentions = (meta?.participants || []).map((p) => p.id).filter(Boolean);
    return send(sock, groupJid, text, mentions);
  } catch {
    return send(sock, groupJid, text);
  }
};

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// Questions already asked in a group are remembered in MongoDB so a new
// game never repeats them in that group until the whole pool has been
// played through (Alphabolt, 2026-12-06: no recycled questions).
const usedCol = () => mdClient.db("MyBotDataDB").collection("NigeriaQuizUsedQuestions");
const loadUsed = async (groupJid) => {
  try {
    const doc = await usedCol().findOne({ _id: groupJid });
    return new Set(doc?.used || []);
  } catch {
    return new Set();
  }
};
const saveUsed = async (groupJid, used) => {
  try {
    await usedCol().updateOne({ _id: groupJid }, { $set: { used: [...used] } }, { upsert: true });
  } catch (err) {
    console.error("[nigeriaQuiz used save]", err.message);
  }
};

// Draw up to `count` questions from `pool` that this group has not seen.
// The pool only resets (recycles) when fewer than `minNeeded` unseen
// questions remain, i.e. the group has played through the whole pool.
const drawQuestions = async (groupJid, pool, count, minNeeded = count) => {
  const used = await loadUsed(groupJid);
  let avail = pool.filter((q) => !used.has(q.q));
  if (avail.length < minNeeded) {
    pool.forEach((q) => used.delete(q.q));
    avail = [...pool];
  }
  const picked = shuffle(avail).slice(0, count);
  picked.forEach((q) => used.add(q.q));
  await saveUsed(groupJid, used);
  return picked;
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
  if (game.remindTimer) clearInterval(game.remindTimer);
  game.remindTimer = null;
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
    game.roundQuestions = await drawQuestions(
      groupJid,
      QUESTIONS.filter((q) => q.cat === ROUNDS[game.roundIndex].cat),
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

// ---------- Type 2: join + turn-by-turn ----------
// Draw the next question for a player from the shuffled deck, honouring
// their difficulty (easy/hard numbers). Falls back to any remaining
// question when their pool is exhausted.
const pickTurnQuestion = (game, player) => {
  if (!game.deck.length) return null;
  const want = playerDifficulty(player.num);
  let idx = 0;
  if (want === "easy") idx = game.deck.findIndex((q) => !q.hard);
  else if (want === "hard") idx = game.deck.findIndex((q) => q.hard);
  if (idx < 0) idx = 0;
  return game.deck.splice(idx, 1)[0];
};

const askTurnQuestion = async (sock, groupJid, game) => {
  if (activeGames.get(groupJid) !== game) return;
  const player = game.players[game.qIndex % game.players.length];
  const item = game.qIndex < TURN_TOTAL_Q ? pickTurnQuestion(game, player) : null;
  if (!item) {
    await endGame(sock, groupJid, game);
    return;
  }
  game.current = item;
  game.currentPlayer = player;
  game.awaiting = true;
  game.questionStartAt = Date.now();
  const num = player.jid.split("@")[0];
  await send(
    sock,
    groupJid,
    `🎯 *Q${game.qIndex + 1}/${TURN_TOTAL_Q}* — @${num} (${player.name}), your turn!\n❓ ${item.q}\n⏱️ ${QUESTION_TIME_MS / 1000} seconds!`,
    [player.jid],
  );
  game.timer = setTimeout(async () => {
    if (activeGames.get(groupJid) !== game || !game.awaiting) return;
    game.awaiting = false;
    game.qIndex += 1;
    await send(sock, groupJid, `⏰ *Time up, ${player.name}!* The answer was: *${item.a[0]}*`);
    game.timer = setTimeout(() => askTurnQuestion(sock, groupJid, game), NEXT_DELAY_MS);
  }, QUESTION_TIME_MS);
};

const beginTurnPlay = async (sock, groupJid, game) => {
  game.phase = "playing";
  // Whole unseen bank as the deck (difficulty picks draw from it); the
  // pool only resets once fewer than a full game's worth remains unseen.
  game.deck = await drawQuestions(groupJid, QUESTIONS, QUESTIONS.length, TURN_TOTAL_Q);
  game.qIndex = 0;
  const order = game.players.map((p, i) => `${i + 1}. ${p.name}`).join("\n");
  await send(
    sock,
    groupJid,
    `🏆 *Game on!* ${game.players.length} players, ${TURN_TOTAL_Q} questions, turn by turn.\n` +
      `Correct = 10 pts (+5 speed bonus under 5 seconds). ${QUESTION_TIME_MS / 1000} seconds per question.\n` +
      `━━━━━━━━━━━━━━━━\n*Turn order:*\n${order}`,
  );
  game.timer = setTimeout(() => askTurnQuestion(sock, groupJid, game), ROUND_DELAY_MS);
};

const startTurnQuiz = async (sock, groupJid, { startedBy, startedByName } = {}) => {
  if (activeGames.has(groupJid)) return { ok: false, reason: "active" };
  const game = {
    mode: "turn",
    phase: "joining",
    startedBy,
    startedByName,
    players: [], // { jid, name, num }
    deck: [],
    qIndex: 0,
    current: null,
    currentPlayer: null,
    awaiting: false,
    questionStartAt: 0,
    timer: null,
    remindTimer: null,
    joinEndsAt: Date.now() + JOIN_TIME_MS,
    scores: new Map(),
    roundScores: new Map(),
  };
  activeGames.set(groupJid, game);
  await sendTagAll(
    sock,
    groupJid,
    `🇳🇬 *NIGERIA QUIZ — TURN MODE* 🇳🇬\n━━━━━━━━━━━━━━━━\n` +
      `Type *join* in the next ${JOIN_TIME_MS / 1000} seconds to enter the game!\n` +
      `${TURN_TOTAL_Q} questions, asked one by one, turn by turn. First to join plays first!`,
  );
  game.remindTimer = setInterval(async () => {
    if (activeGames.get(groupJid) !== game || game.phase !== "joining") return;
    const left = Math.max(0, Math.round((game.joinEndsAt - Date.now()) / 1000));
    if (left <= 0) return;
    await sendTagAll(
      sock,
      groupJid,
      `⏳ *${left} seconds left to join!* Type *join* now (${game.players.length} player${game.players.length === 1 ? "" : "s"} in)`,
    );
  }, JOIN_REMIND_MS);
  game.timer = setTimeout(async () => {
    if (activeGames.get(groupJid) !== game) return;
    clearTimers(game);
    if (game.players.length < TURN_MIN_PLAYERS) {
      activeGames.delete(groupJid);
      await send(
        sock,
        groupJid,
        `😴 Only ${game.players.length} player(s) joined — need at least ${TURN_MIN_PLAYERS}. Quiz cancelled. Type ${PREFIX}naijaquiz join to try again.`,
      );
      return;
    }
    await beginTurnPlay(sock, groupJid, game);
  }, JOIN_TIME_MS);
  return { ok: true };
};

const startNigeriaQuiz = async (sock, groupJid, { startedBy, startedByName, mode = "race" } = {}) => {
  if (mode === "turn") return startTurnQuiz(sock, groupJid, { startedBy, startedByName });
  if (activeGames.has(groupJid)) return { ok: false, reason: "active" };
  const game = {
    mode: "race",
    startedBy,
    startedByName,
    roundIndex: 0,
    roundQuestions: await drawQuestions(
      groupJid,
      QUESTIONS.filter((q) => q.cat === ROUNDS[0].cat),
      ROUNDS[0].count,
    ),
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
    if (!game) return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    if (!text || text.startsWith(PREFIX)) return;

    const senderJid = msg.key.participant || msg.key.remoteJid;
    const name = msg.pushName || senderJid.split("@")[0];
    const norm = normalize(text);

    // Type 2 JOIN phase: type "join" to enter.
    if (game.mode === "turn" && game.phase === "joining") {
      if (norm !== "join") return;
      if (game.players.some((p) => p.jid === senderJid)) return;
      const num = (msg.key.participantAlt || senderJid).split("@")[0];
      game.players.push({ jid: senderJid, name, num });
      const left = Math.max(0, Math.round((game.joinEndsAt - Date.now()) / 1000));
      await send(
        sock,
        groupJid,
        `✅ ${name} joined! (${game.players.length} player${game.players.length === 1 ? "" : "s"} in, ${left}s left)`,
      );
      return;
    }

    if (!game.awaiting || !game.current) return;

    // Type 2 PLAYING phase: only the current player's answers count.
    if (game.mode === "turn") {
      const player = game.currentPlayer;
      if (!player || senderJid !== player.jid) return;
      const correct = isNaijaCorrect(norm, game.current.a);
      if (!correct) return; // wrong guesses are free, the clock ends the turn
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
      addNigeriaQuizPoints(groupJid, senderJid, name, points).catch(() => {});

      const bonusLine = bonus ? ` (+${bonus} speed bonus ⚡)` : "";
      await send(
        sock,
        groupJid,
        `✅ *Correct, ${name}!* Answer: *${item.a[0]}*\n+${points} pts${bonusLine} • Your total: ${total.points} pts`,
      );
      game.timer = setTimeout(() => askTurnQuestion(sock, groupJid, game), NEXT_DELAY_MS);
      return;
    }

    // Type 1 RACE phase: first correct answer from anyone wins.
    const correct = isNaijaCorrect(norm, game.current.a);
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
  isNaijaCorrect,
  playerDifficulty,
};
