import QUESTIONS from "./quizQuestions.js";
import CLUBS from "./clubQuestions.js";
import { addQuizPoints } from "../db/quizScores.js";
import mdClient from "../db/client.js";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const JOIN_TIME_MS = 30_000;
const CLUB_TIME_MS = 20_000;
const QUESTION_TIME_MS = 15_000;
const SPEED_BONUS_MS = 5_000;
const BASE_POINTS = 10;
const SPEED_BONUS = 5;
const NEXT_DELAY_MS = 2_500;
const CLUB_Q = 5;
const MIXED_Q = 10;
const CAREER_Q = 5;
const TOTAL_Q = CLUB_Q + MIXED_Q + CAREER_Q;

const CATEGORY_LABELS = {
  career: "Career Path",
  trivia: "Football Trivia",
  club: "Guess the Club",
  truefalse: "True or False",
  clubq: "Your Club",
};

// groupJid -> game state
const activeGames = new Map();

// Admin players (Alphabolt's own numbers) get fair judgment: easier questions
// first and lenient answer checking. Everyone else gets harder questions
// first and strict checking. Same owner test as core/messages.js.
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

// Rough difficulty from the question itself (the bank has no difficulty tags):
// long career chains and number/year/record questions are hard; short career
// paths and one-club questions are easy; true/false is always normal.
const difficultyOf = (q) => {
  if (q.cat === "truefalse") return "normal";
  if (q.cat === "career") {
    if (/one club/i.test(q.q)) return "easy";
    const clubs = q.q.split("→").length;
    if (clubs >= 5) return "hard";
    if (clubs <= 3) return "easy";
    return "normal";
  }
  const numeric = (q.a || []).some((a) => /^[0-9 ]+$/.test(String(a).trim()));
  if (numeric || /how many|which year|first|only|record|most|youngest|oldest/i.test(q.q)) return "hard";
  return "normal";
};

// Questions already used in a group are remembered in MongoDB so a new game
// never repeats them until the whole pool has been played through.
const qKey = (q, prefix) => `${prefix}|${q.q}`;
const usedCol = () => mdClient.db("MyBotDataDB").collection("QuizUsedQuestions");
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
    console.error("[footballQuiz used save]", err.message);
  }
};

const normalize = (text) =>
  (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "");

// Abbreviations fans actually type (Alphabolt, 2026-12-03): CR7, LM10, Man Utd,
// Man U, Westham and the like must count. Keys and values are in normalize() form.
const ALIASES = {
  // Players
  cr7: "cristiano ronaldo",
  lm10: "lionel messi",
  leo: "lionel messi",
  kdb: "kevin de bruyne",
  vvd: "virgil van dijk",
  taa: "trent alexander arnold",
  sonny: "son heung min",
  lewy: "robert lewandowski",
  // Clubs
  "man utd": "manchester united",
  "man u": "manchester united",
  "man united": "manchester united",
  manutd: "manchester united",
  mufc: "manchester united",
  "man city": "manchester city",
  mancity: "manchester city",
  mcfc: "manchester city",
  westham: "west ham united",
  hammers: "west ham united",
  spurs: "tottenham hotspur",
  psg: "paris saint germain",
  barca: "barcelona",
  bvb: "borussia dortmund",
  wolves: "wolverhampton wanderers",
  gunners: "arsenal",
  magpies: "newcastle united",
  toon: "newcastle united",
  toffees: "everton",
  villans: "aston villa",
  seagulls: "brighton",
  saints: "southampton",
  foxes: "leicester city",
  cherries: "bournemouth",
  bees: "brentford",
  // Competitions
  epl: "premier league",
  ucl: "champions league",
  uel: "europa league",
};

const spaceless = (s) => s.replace(/ /g, "");

// Partial answers count (surname only, short club name), abbreviations count
// (see ALIASES), and joined-up typing counts ("westham" for West Ham United).
// Spelling must still be right. Numbers must match exactly. No typo tolerance.
// Strict mode (non-admin players): exact answer or known abbreviation only,
// no partial names and no prefix matching, so questions play harder.
const isCorrectAnswer = (given, answers, strict = false) => {
  if (!given) return false;
  const variants = ALIASES[given] ? [given, ALIASES[given]] : [given];
  for (const g of variants) {
    for (const ans of answers) {
      const a = normalize(ans);
      if (!a) continue;
      if (g === a) return true;
      if (strict) continue;
      if (/^[0-9 ]+$/.test(a)) continue; // numeric answers: exact only
      if (g.length >= 3 && ` ${a} `.includes(` ${g} `)) return true; // e.g. "rooney" for "wayne rooney"
      if (a.length >= 3 && ` ${g} `.includes(` ${a} `)) return true; // e.g. "it is rooney"
      // Space-insensitive prefix: "westham" -> "west ham united", "atleti" -> "atletico madrid"
      const gs = spaceless(g);
      const as = spaceless(a);
      if (gs.length >= 3 && as.startsWith(gs)) return true;
      if (as.length >= 3 && gs.startsWith(as)) return true;
    }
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
    console.error("[footballQuiz send]", e.message),
  );

const matchClub = (text) => {
  const t = normalize(text);
  for (const [key, club] of Object.entries(CLUBS)) {
    if (club.aliases.some((al) => normalize(al) === t)) return key;
  }
  return null;
};

// Build every player's queue from shared pools. A question dealt to one
// player is never dealt to another in the same game, and questions used in
// earlier games in this group are skipped until the pool runs out (then that
// pool's memory resets). Admin players draw easy questions first; everyone
// else draws hard ones first.
const buildQueues = (players, used) => {
  const dealt = new Set();
  const drawFor = (player, pool, prefix) => {
    let avail = pool.filter((q) => !used.has(qKey(q, prefix)) && !dealt.has(qKey(q, prefix)));
    if (!avail.length) {
      // Pool fully played through: forget this pool's used marks and start over,
      // still avoiding questions already dealt in this game.
      pool.forEach((q) => used.delete(qKey(q, prefix)));
      avail = pool.filter((q) => !dealt.has(qKey(q, prefix)));
    }
    const tiers = player.isAdmin ? ["easy", "normal", "hard"] : ["hard", "normal", "easy"];
    for (const tier of tiers) {
      const inTier = avail.filter((q) => difficultyOf(q) === tier);
      if (inTier.length) {
        const pick = inTier[Math.floor(Math.random() * inTier.length)];
        dealt.add(qKey(pick, prefix));
        used.add(qKey(pick, prefix));
        return pick;
      }
    }
    const pick = avail[Math.floor(Math.random() * avail.length)];
    dealt.add(qKey(pick, prefix));
    used.add(qKey(pick, prefix));
    return pick;
  };

  const mixedPool = QUESTIONS.filter((q) => q.cat === "trivia" || q.cat === "club" || q.cat === "truefalse");
  const careerPool = QUESTIONS.filter((q) => q.cat === "career");

  for (const player of players) {
    const clubPool = player.club && CLUBS[player.club] ? CLUBS[player.club].questions : null;
    const clubQs = clubPool
      ? Array.from({ length: CLUB_Q }, () => ({ ...drawFor(player, clubPool, player.club), cat: "clubq" }))
      : [];
    const mixedQs = Array.from({ length: MIXED_Q + (CLUB_Q - clubQs.length) }, () => drawFor(player, mixedPool, "mixed"));
    const careerQs = Array.from({ length: CAREER_Q }, () => drawFor(player, careerPool, "career"));
    player.queue = [...clubQs, ...mixedQs, ...careerQs];
    player.qIndex = 0;
  }
};

const standingsText = (game) => {
  const rows = [...game.players].sort((a, b) => b.points - a.points);
  if (!rows.length || rows.every((r) => r.points === 0)) return "No points scored yet.";
  const medals = ["🥇", "🥈", "🥉"];
  return rows
    .map((r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`)
    .join("\n");
};

// Clears the question clock plus the 5-4-3-2-1 countdown timers.
const clearQuestionTimers = (game) => {
  if (game.timer) clearTimeout(game.timer);
  if (game.countdownStart) clearTimeout(game.countdownStart);
  if (game.countdownTick) clearInterval(game.countdownTick);
  game.timer = null;
  game.countdownStart = null;
  game.countdownTick = null;
};

const endGame = async (sock, groupJid, game, stoppedEarly = false) => {
  activeGames.delete(groupJid);
  clearQuestionTimers(game);
  const rows = [...game.players].sort((a, b) => b.points - a.points);
  const winner = rows[0];
  const title = stoppedEarly ? "🛑 *Quiz stopped!*" : "🏁 *Quiz finished!*";
  let text = `${title}\n━━━━━━━━━━━━━━━━\n${standingsText(game)}`;
  if (winner && winner.points > 0) {
    text += `\n\n🏆 Winner: @${winner.jid.split("@")[0]} (${winner.name})`;
    text += `\n\nType ${PREFIX}quiz top for the all-time leaderboard.`;
    await send(sock, groupJid, text, [winner.jid]);
  } else {
    await send(sock, groupJid, text);
  }
};

const nextTurn = (sock, groupJid, game) => {
  // Find the next player who still has questions left
  for (let i = 0; i < game.players.length; i++) {
    game.turn = (game.turn + 1) % game.players.length;
    const player = game.players[game.turn];
    if (player.qIndex < player.queue.length) {
      askQuestion(sock, groupJid, game, player);
      return;
    }
  }
  endGame(sock, groupJid, game).catch((e) => console.error("[footballQuiz end]", e.message));
};

const askQuestion = (sock, groupJid, game, player) => {
  const item = player.queue[player.qIndex];
  game.phase = "playing";
  game.awaiting = true;
  game.currentPlayer = player;
  game.questionStartAt = Date.now();
  const label = CATEGORY_LABELS[item.cat] || "Football Quiz";
  const text =
    `🎯 @${player.jid.split("@")[0]} (${player.name}), your turn!\n` +
    `⚽ *Question ${player.qIndex + 1}/${TOTAL_Q}* — ${label}\n` +
    `━━━━━━━━━━━━━━━━\n${item.q}\n\n` +
    `⏱ ${QUESTION_TIME_MS / 1000} seconds! ${BASE_POINTS} pts (+${SPEED_BONUS} if under ${SPEED_BONUS_MS / 1000}s).${item.cat === "truefalse" ? " One answer only, choose well!" : ""}`;
  send(sock, groupJid, text, [player.jid]);

  // Countdown: when 5 seconds remain, tick 5 4 3 2 1 into the group.
  game.countdownStart = setTimeout(() => {
    if (!game.awaiting || game.currentPlayer !== player) return;
    let left = 5;
    send(sock, groupJid, `⏳ ${left}`);
    game.countdownTick = setInterval(() => {
      if (!game.awaiting || game.currentPlayer !== player) {
        clearQuestionTimers(game);
        return;
      }
      left -= 1;
      if (left <= 0) {
        clearInterval(game.countdownTick);
        game.countdownTick = null;
        return;
      }
      send(sock, groupJid, `⏳ ${left}`);
    }, 1_000);
  }, QUESTION_TIME_MS - 5_000);

  game.timer = setTimeout(() => {
    if (!game.awaiting || game.currentPlayer !== player) return;
    game.awaiting = false;
    clearQuestionTimers(game);
    player.qIndex += 1;
    send(sock, groupJid, `⏰ *Time up, ${player.name}!* The answer was: *${item.a[0]}*`);
    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  }, QUESTION_TIME_MS);
};

const beginPlay = async (sock, groupJid, game) => {
  // Skip questions this group has already played in earlier games.
  const used = await loadUsed(groupJid);
  buildQueues(game.players, used);
  await saveUsed(groupJid, used);
  const order = game.players.map((p, i) => `${i + 1}. ${p.name}${p.club ? ` (${CLUBS[p.club].label})` : ""}`).join("\n");
  await send(
    sock,
    groupJid,
    `🏆 *Game on!* ${game.players.length} player(s), ${TOTAL_Q} questions each, turn by turn.\n` +
      `First ${CLUB_Q} about your club, next ${MIXED_Q} mixed, last ${CAREER_Q} career paths.\n` +
      `━━━━━━━━━━━━━━━━\n*Turn order:*\n${order}`,
  );
  game.turn = -1;
  setTimeout(() => {
    if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
  }, NEXT_DELAY_MS);
};

const startQuiz = async (sock, groupJid, { startedBy, startedByName } = {}) => {
  if (activeGames.has(groupJid)) return { ok: false, reason: "already-running" };

  const game = {
    phase: "joining",
    players: [],
    turn: -1,
    timer: null,
    awaiting: false,
    currentPlayer: null,
    questionStartAt: 0,
    startedBy,
  };
  activeGames.set(groupJid, game);

  await send(
    sock,
    groupJid,
    `⚽ *Football Quiz!*\n` +
      `Who is interested? Type *join* in the next ${JOIN_TIME_MS / 1000} seconds to enter the game.\n` +
      `${TOTAL_Q} questions each, turn by turn. First to join plays first!`,
  );

  game.timer = setTimeout(async () => {
    if (activeGames.get(groupJid) !== game) return;
    if (!game.players.length) {
      activeGames.delete(groupJid);
      await send(sock, groupJid, "😴 Nobody joined. Quiz cancelled. Type " + PREFIX + "quiz to try again.");
      return;
    }
    game.phase = "clubs";
    const names = game.players.map((p) => p.name).join(", ");
    await send(
      sock,
      groupJid,
      `✅ *Players locked in:* ${names}\n\n` +
        `Now, which club do you support? Reply with your club name in the next ${CLUB_TIME_MS / 1000} seconds ` +
        `(e.g. Arsenal, Chelsea, Man United, Liverpool, Man City, Real Madrid, Barcelona, Spurs, Newcastle).`,
    );
    game.timer = setTimeout(() => {
      if (activeGames.get(groupJid) === game) beginPlay(sock, groupJid, game);
    }, CLUB_TIME_MS);
  }, JOIN_TIME_MS);

  return { ok: true };
};

const stopQuiz = async (sock, groupJid) => {
  const game = activeGames.get(groupJid);
  if (!game) return { ok: false };
  clearQuestionTimers(game);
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
    if (!game) return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    if (!text || text.startsWith(PREFIX)) return;

    const senderJid = msg.key.participant || msg.key.remoteJid;
    const name = msg.pushName || senderJid.split("@")[0];
    const norm = normalize(text);

    // JOIN phase
    if (game.phase === "joining") {
      if (norm !== "join") return;
      if (game.players.some((p) => p.jid === senderJid)) return;
      game.players.push({ jid: senderJid, name, club: null, queue: [], qIndex: 0, points: 0, correct: 0, isAdmin: isAdminMsg(msg) });
      await send(sock, groupJid, `✅ ${name} joined! (${game.players.length} player${game.players.length === 1 ? "" : "s"} in)`);
      return;
    }

    // CLUB phase
    if (game.phase === "clubs") {
      const player = game.players.find((p) => p.jid === senderJid);
      if (!player || player.club) return;
      const clubKey = matchClub(text);
      if (!clubKey) return;
      player.club = clubKey;
      await send(sock, groupJid, `👕 ${name} supports *${CLUBS[clubKey].label}*. Locked in!`);
      // Start early once everyone has picked a club
      if (game.players.every((p) => p.club)) {
        if (game.timer) clearTimeout(game.timer);
        beginPlay(sock, groupJid, game);
      }
      return;
    }

    // PLAYING phase: only the current player's answers count
    if (game.phase !== "playing" || !game.awaiting) return;
    const player = game.currentPlayer;
    if (!player || senderJid !== player.jid) return;

    const item = player.queue[player.qIndex];
    if (!item) return;

    // True or False: one answer only, the first message is final. Every other
    // question: wrong guesses don't end the turn, the clock does. Non-admin
    // players are checked strictly (full answer or known abbreviation).
    const correct = isCorrectAnswer(norm, item.a, !player.isAdmin);
    if (!correct && item.cat !== "truefalse") return;
    game.awaiting = false;
    clearQuestionTimers(game);
    player.qIndex += 1;

    if (!correct) {
      await send(sock, groupJid, `❌ *Wrong, ${name}!* The answer was: *${item.a[0]}*`);
      setTimeout(() => {
        if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
      }, NEXT_DELAY_MS);
      return;
    }

    const elapsed = Date.now() - game.questionStartAt;
    const bonus = elapsed <= SPEED_BONUS_MS ? SPEED_BONUS : 0;
    const points = BASE_POINTS + bonus;
    player.points += points;
    player.correct += 1;

    addQuizPoints(groupJid, senderJid, name, points).catch(() => {});

    const bonusLine = bonus ? ` (+${bonus} speed bonus ⚡)` : "";
    await send(
      sock,
      groupJid,
      `✅ *Correct, ${name}!* Answer: *${item.a[0]}*\n+${points} pts${bonusLine} • Your total: ${player.points} pts`,
    );

    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  } catch (err) {
    console.error("[footballQuiz]", err.message);
  }
};

export { startQuiz, stopQuiz, isQuizActive, getQuizStarter, handleQuizAnswer, isCorrectAnswer, normalize };
