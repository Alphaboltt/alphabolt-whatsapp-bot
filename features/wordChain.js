// Word Chain Game (Queen-Riam merge, Phase 1, 2026-12-07).
// Ported from Queen-Riam's plugins/wcg.js + lib/wordChain.js (readable).
// Anyone in the chat replies with a word starting with the last letter of
// the previous word. Real English words only, 3+ letters, no repeats,
// 30 seconds per word. Dictionary is the bot's own local wordlist
// (features/wordlist.txt, the same file the word game uses) — NOT the
// `word-list` npm package Queen-Riam used.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";
const TIME_LIMIT_SECONDS = 30;
const MIN_WORD_LENGTH = 3;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let WORD_SET = null;
let WORD_ARRAY = null;

const loadWords = () => {
  if (WORD_SET) return;
  try {
    const raw = fs.readFileSync(path.join(__dirname, "wordlist.txt"), "utf-8");
    WORD_ARRAY = raw
      .split("\n")
      .map((w) => w.trim())
      .filter((w) => w.length >= MIN_WORD_LENGTH && /^[a-z]+$/.test(w));
    WORD_SET = new Set(WORD_ARRAY);
  } catch (err) {
    console.error("[wordChain] wordlist.txt missing:", err.message);
    WORD_SET = new Set();
    WORD_ARRAY = [];
  }
};

const isRealWord = (word) => {
  loadWords();
  return WORD_SET.has(String(word || "").toLowerCase());
};

const randomWord = () => {
  loadWords();
  if (!WORD_ARRAY.length) return "apple";
  return WORD_ARRAY[Math.floor(Math.random() * WORD_ARRAY.length)];
};

// chatId -> { lastWord, usedWords: Set, timer }
const games = new Map();

const send = (sock, chatId, text) =>
  sock.sendMessage(chatId, { text }).catch((e) => console.error("[wordChain]", e.message));

const endGameOnTimeout = async (sock, chatId) => {
  const game = games.get(chatId);
  if (!game) return;
  games.delete(chatId);
  await send(
    sock,
    chatId,
    `⏰ *Time's up!* Nobody replied in time.\n\n🎮 *Game over!* Chain length: ${game.usedWords.size} word(s).\n\nType \`${PREFIX}wcg\` to play again.`,
  );
};

const scheduleTimeout = (sock, chatId) =>
  setTimeout(() => endGameOnTimeout(sock, chatId), TIME_LIMIT_SECONDS * 1000);

const isActive = (chatId) => games.has(chatId);

const startGame = async (sock, chatId) => {
  if (games.has(chatId)) {
    return send(
      sock,
      chatId,
      `⚠️ A Word Chain game is already running here! Reply with a word, or type \`${PREFIX}wcg stop\` to end it.`,
    );
  }
  const start = randomWord();
  const game = { lastWord: start, usedWords: new Set([start]), timer: null };
  game.timer = scheduleTimeout(sock, chatId);
  game.timer.unref?.();
  games.set(chatId, game);
  await send(
    sock,
    chatId,
    `🔗 *Word Chain Game started!*\n\nStart word: *${start}*\nNext word must start with *${start[start.length - 1].toUpperCase()}*\n\n📜 *Rules:*\n• Real English words only, 3+ letters\n• No repeats\n• ⏱ ${TIME_LIMIT_SECONDS}s per word\n• Type \`${PREFIX}wcg stop\` to end`,
  );
};

const stopGame = async (sock, chatId) => {
  const game = games.get(chatId);
  if (!game) return send(sock, chatId, "❌ No active Word Chain game here.");
  clearTimeout(game.timer);
  games.delete(chatId);
  await send(sock, chatId, `🛑 Game stopped. Final chain length: ${game.usedWords.size} word(s).`);
};

const extractText = (msg) => {
  let m = msg.message || {};
  if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  );
};

// Called from core/events.js for every non-command message.
// Returns true when the message was consumed as a game move.
const handleWordChainMove = async (sock, msg) => {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId) return false;
    const game = games.get(chatId);
    if (!game) return false;
    if (wasSentByBot(msg.key)) return false;

    const word = String(extractText(msg) || "")
      .trim()
      .toLowerCase();
    // Only single alphabetic words count as moves; anything else (sentences,
    // emojis, links, commands) is left alone for normal chat.
    if (!word || !/^[a-z]+$/.test(word)) return false;
    if (word.startsWith(PREFIX)) return false;

    clearTimeout(game.timer);

    const requiredLetter = game.lastWord[game.lastWord.length - 1];
    let failReason = null;
    if (word.length < MIN_WORD_LENGTH) {
      failReason = "Words must be at least 3 letters long.";
    } else if (word[0] !== requiredLetter) {
      failReason = `Word must start with *${requiredLetter.toUpperCase()}*.`;
    } else if (game.usedWords.has(word)) {
      failReason = `*${word}* was already used in this game.`;
    } else if (!isRealWord(word)) {
      failReason = `*${word}* isn't a recognized English word.`;
    }

    if (failReason) {
      games.delete(chatId);
      await send(
        sock,
        chatId,
        `❌ ${failReason}\n\n🎮 *Game over!* Chain length: ${game.usedWords.size} word(s).\n\nType \`${PREFIX}wcg\` to play again.`,
      );
      return true;
    }

    game.usedWords.add(word);
    game.lastWord = word;
    const nextLetter = word[word.length - 1].toUpperCase();
    game.timer = scheduleTimeout(sock, chatId);
    game.timer.unref?.();

    await send(
      sock,
      chatId,
      `✅ *${word}* accepted!\n\nNext word must start with *${nextLetter}* (⏱ ${TIME_LIMIT_SECONDS}s)`,
    );
    return true;
  } catch (err) {
    console.error("[wordChain]", err.message);
    return false;
  }
};

export { isRealWord, randomWord, isActive, startGame, stopGame, handleWordChainMove, TIME_LIMIT_SECONDS };
