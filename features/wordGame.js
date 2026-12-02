import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { recordWordGameResult } from "../db/wordGameScores.js";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const JOIN_TIME_MS = 30_000;
const TURN_TIME_MS = 15_000;
const NEXT_DELAY_MS = 2_000;
const START_LEVEL = 3;
const MIN_PLAYERS = 2;
// Level-up rule (Alphabolt, 2026-12-02): do not raise the word length every round.
// Stay at a level for at least MIN_ROUNDS_PER_LEVEL rounds, then level up only when
// the bot sees it is easy: average correct-answer time at or under EASY_AVG_MS and
// nobody eliminated that round.
const MIN_ROUNDS_PER_LEVEL = 2;
const EASY_AVG_MS = 7_000;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Dictionary: words_alpha.txt from dwyl/english-words, filtered to 3-15 letters.
// If the file is missing, download it again with:
// curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
let WORDS = null;
try {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const raw = fs.readFileSync(path.join(dir, "wordlist.txt"), "utf8");
  WORDS = new Set(raw.split("\n").map((w) => w.trim()).filter(Boolean));
  console.log(`[wordGame] dictionary loaded: ${WORDS.size} words`);
} catch (err) {
  console.error("[wordGame] wordlist.txt missing, word game disabled:", err.message);
}

// groupJid -> game state
const activeGames = new Map();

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
    console.error("[wordGame send]", e.message),
  );

const alivePlayers = (game) => game.players.filter((p) => p.alive);

const endGame = async (sock, groupJid, game, stoppedEarly = false) => {
  activeGames.delete(groupJid);
  if (game.timer) clearTimeout(game.timer);
  game.awaiting = false;

  const alive = alivePlayers(game);
  const winner = !stoppedEarly && alive.length === 1 ? alive[0] : null;

  // Record stats for everyone who played (only for games that actually ran)
  if (game.phase === "playing" || winner) {
    for (const p of game.players) {
      recordWordGameResult(groupJid, p.jid, p.name, winner?.jid === p.jid, p.words).catch(() => {});
    }
  }

  const rows = [...game.players].sort((a, b) => b.words - a.words);
  const stats = rows.map((p) => `• ${p.name} — ${p.words} word${p.words === 1 ? "" : "s"}${p.alive ? "" : " (out)"}`).join("\n");

  if (stoppedEarly) {
    await send(sock, groupJid, `🛑 *Word game stopped!*\n━━━━━━━━━━━━━━━━\n${stats || "No words played."}`);
    return;
  }

  if (winner) {
    const text =
      `🏆 *Last one standing: @${winner.jid.split("@")[0]} (${winner.name})!*\n` +
      `Survived up to *${game.level}-letter* words.\n` +
      `━━━━━━━━━━━━━━━━\n${stats}\n\n` +
      `Type ${PREFIX}wordgame top for the all-time leaderboard.`;
    await send(sock, groupJid, text, [winner.jid]);
  } else {
    await send(sock, groupJid, `🏁 *Word game finished!*\n━━━━━━━━━━━━━━━━\n${stats || "No words played."}`);
  }
};

const askWord = (sock, groupJid, game, player) => {
  game.awaiting = true;
  game.currentPlayer = player;
  game.currentLetter = LETTERS[Math.floor(Math.random() * LETTERS.length)];
  game.turnStartAt = Date.now();

  const text =
    `🎯 @${player.jid.split("@")[0]} (${player.name}), your turn!\n` +
    `🔤 Letter: *${game.currentLetter}* — give a *${game.level}-letter* word starting with *${game.currentLetter}*.\n` +
    `⏱ ${TURN_TIME_MS / 1000} seconds!`;
  send(sock, groupJid, text, [player.jid]);

  game.timer = setTimeout(() => {
    if (!game.awaiting || game.currentPlayer !== player) return;
    game.awaiting = false;
    player.alive = false;
    game.roundEliminated = true;
    game.playedThisRound.add(player.jid);
    const left = alivePlayers(game).length;
    send(
      sock,
      groupJid,
      `⏰ *Time up, ${player.name}!* You're OUT! ❌\nPlayers left: ${left}`,
    );
    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  }, TURN_TIME_MS);
};

// Decide whether a finished round was easy enough to raise the word length.
const shouldLevelUp = ({ roundsAtLevel, roundTimes, roundEliminated }) => {
  if (roundsAtLevel < MIN_ROUNDS_PER_LEVEL) return false;
  if (roundEliminated) return false;
  if (!roundTimes.length) return false;
  const avg = roundTimes.reduce((a, b) => a + b, 0) / roundTimes.length;
  return avg <= EASY_AVG_MS;
};

const nextTurn = (sock, groupJid, game) => {
  const alive = alivePlayers(game);
  if (alive.length <= 1) {
    endGame(sock, groupJid, game).catch((e) => console.error("[wordGame end]", e.message));
    return;
  }

  // A full round just finished: everyone alive has played. Decide on the level.
  if (alive.every((p) => game.playedThisRound.has(p.jid))) {
    game.roundsAtLevel += 1;
    const levelUp = shouldLevelUp(game);
    game.playedThisRound.clear();
    game.roundTimes = [];
    game.roundEliminated = false;
    if (levelUp) {
      game.level += 1;
      game.roundsAtLevel = 0;
      send(
        sock,
        groupJid,
        `📈 *Too easy! Level up!* Now *${game.level}-letter* words.\nPlayers left: ${alive.length}`,
      );
      setTimeout(() => {
        if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
      }, NEXT_DELAY_MS);
      return;
    }
    // Not easy enough yet: stay at this level and play on.
  }

  // Next alive player in turn order
  for (let i = 0; i < game.players.length; i++) {
    game.turnIdx = (game.turnIdx + 1) % game.players.length;
    const player = game.players[game.turnIdx];
    if (player.alive) {
      askWord(sock, groupJid, game, player);
      return;
    }
  }
};

const beginPlay = async (sock, groupJid, game) => {
  game.phase = "playing";
  const order = game.players.map((p, i) => `${i + 1}. ${p.name}`).join("\n");
  await send(
    sock,
    groupJid,
    `🔤 *Game on!* ${game.players.length} players, last one standing wins.\n` +
      `Start at *${START_LEVEL}-letter* words. When the bot sees it is too easy, it raises the length: 4, 5, 6...\n` +
      `Each turn you get a random letter and ${TURN_TIME_MS / 1000} seconds.\n` +
      `No repeating a word another player has used. Run out of time and you're OUT!\n` +
      `━━━━━━━━━━━━━━━━\n*Turn order:*\n${order}`,
  );
  game.turnIdx = -1;
  setTimeout(() => {
    if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
  }, NEXT_DELAY_MS);
};

const startWordGame = async (sock, groupJid, { startedBy } = {}) => {
  if (!WORDS) return { ok: false, reason: "no-dictionary" };
  if (activeGames.has(groupJid)) return { ok: false, reason: "already-running" };

  const game = {
    phase: "joining",
    players: [],
    turnIdx: -1,
    level: START_LEVEL,
    roundsAtLevel: 0,
    roundTimes: [],
    roundEliminated: false,
    playedThisRound: new Set(),
    usedWords: new Set(),
    timer: null,
    awaiting: false,
    currentPlayer: null,
    currentLetter: "",
    turnStartAt: 0,
    startedBy,
  };
  activeGames.set(groupJid, game);

  await send(
    sock,
    groupJid,
    `🔤 *Word Game!*\n` +
      `Who is interested? Type *join* in the next ${JOIN_TIME_MS / 1000} seconds to enter.\n` +
      `The bot gives you a random letter, you give a word starting with it.\n` +
      `Starts at ${START_LEVEL} letters. When it gets too easy, the bot raises it. Last one standing wins!`,
  );

  game.timer = setTimeout(async () => {
    if (activeGames.get(groupJid) !== game) return;
    if (game.players.length < MIN_PLAYERS) {
      activeGames.delete(groupJid);
      await send(
        sock,
        groupJid,
        `😴 Not enough players (need at least ${MIN_PLAYERS}). Word game cancelled. Type ${PREFIX}wordgame to try again.`,
      );
      return;
    }
    beginPlay(sock, groupJid, game);
  }, JOIN_TIME_MS);

  return { ok: true };
};

const stopWordGame = async (sock, groupJid) => {
  const game = activeGames.get(groupJid);
  if (!game) return { ok: false };
  if (game.timer) clearTimeout(game.timer);
  await endGame(sock, groupJid, game, true);
  return { ok: true };
};

const isWordGameActive = (groupJid) => activeGames.has(groupJid);
const getWordGameStarter = (groupJid) => activeGames.get(groupJid)?.startedBy || null;

// Fire-and-forget hook called for every incoming message (see core/events.js).
const handleWordGameAnswer = async (sock, msg) => {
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

    // JOIN phase
    if (game.phase === "joining") {
      if (text.toLowerCase() !== "join") return;
      if (game.players.some((p) => p.jid === senderJid)) return;
      game.players.push({ jid: senderJid, name, alive: true, words: 0 });
      await send(sock, groupJid, `✅ ${name} joined! (${game.players.length} player${game.players.length === 1 ? "" : "s"} in)`);
      return;
    }

    // PLAYING phase: only the current player's answers count
    if (game.phase !== "playing" || !game.awaiting) return;
    const player = game.currentPlayer;
    if (!player || senderJid !== player.jid) return;

    const word = text.toLowerCase().replace(/[^a-z]/g, "");
    if (!word) return;

    const letter = game.currentLetter.toLowerCase();
    if (!word.startsWith(letter)) {
      await send(sock, groupJid, `❌ Must start with *${game.currentLetter}*, ${name}! Clock is running...`);
      return;
    }
    if (word.length !== game.level) {
      await send(sock, groupJid, `❌ Must be *${game.level} letters*, ${name}! Clock is running...`);
      return;
    }
    if (game.usedWords.has(word)) {
      await send(sock, groupJid, `❌ *${word}* already used! Try another.`);
      return;
    }
    if (!WORDS.has(word)) {
      await send(sock, groupJid, `❌ *${word}* is not a real word! Try again.`);
      return;
    }

    // Correct
    game.awaiting = false;
    if (game.timer) clearTimeout(game.timer);
    game.usedWords.add(word);
    player.words += 1;
    game.roundTimes.push(Date.now() - game.turnStartAt);
    game.playedThisRound.add(player.jid);

    await send(sock, groupJid, `✅ *${word}* — correct, ${name}!`);

    setTimeout(() => {
      if (activeGames.get(groupJid) === game) nextTurn(sock, groupJid, game);
    }, NEXT_DELAY_MS);
  } catch (err) {
    console.error("[wordGame]", err.message);
  }
};

export { startWordGame, stopWordGame, isWordGameActive, getWordGameStarter, handleWordGameAnswer, shouldLevelUp };
