// Trivia game (Queen-Riam merge, Phase 1, 2026-12-07).
// Ported from Queen-Riam's trivia.js (readable): one question per game
// from OpenTDB (free, no key), first correct answer in the chat wins.
// Named -gtrivia on purpose: -quiz already claims the "trivia" alias for
// the football quiz. Answers are plain messages, handled by
// handleTriviaAnswer in core/events.js — the same pattern as the football
// and Nigeria quizzes.
import { wasSentByBot } from "../core/socket.js";
import { playerDifficulty } from "../utils/playerDifficulty.js";

const PREFIX = process.env.PREFIX || "-";
const ANSWER_TIME_MS = 30_000;
const LABELS = ["A", "B", "C", "D"];

// chatId -> { question, correctAnswer, options, timer }
const activeGames = new Map();

const decodeHTML = (text) =>
  String(text || "")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&eacute;/g, "é")
    .replace(/&ouml;/g, "ö")
    .replace(/&uuml;/g, "ü")
    .replace(/&ntilde;/g, "ñ")
    .replace(/&lrm;/g, "")
    .replace(/&rlm;/g, "")
    .replace(/&#\d+;/g, (m) => String.fromCharCode(Number(m.match(/\d+/)[0])));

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

const send = (sock, chatId, text) =>
  sock.sendMessage(chatId, { text }).catch((e) => console.error("[trivia]", e.message));

const isActive = (chatId) => activeGames.has(chatId);

// Per-player difficulty (Alphabolt, 2026-12-11): the starter's number
// decides the OpenTDB difficulty — owners get easy, 7058929158 (and
// 7060454849) get hard, everyone else gets a random difficulty. The
// question itself is shared (first correct answer in the group wins),
// so this only sets the difficulty of the question the starter asked for.
const startTrivia = async (sock, chatId, starterNum) => {
  if (activeGames.has(chatId)) {
    return send(sock, chatId, "⚠️ A trivia question is already running here. Answer it first!");
  }
  const diff = playerDifficulty(starterNum);
  const diffParam = diff === "easy" ? "&difficulty=easy" : diff === "hard" ? "&difficulty=hard" : "";
  let q;
  try {
    const res = await fetch(`https://opentdb.com/api.php?amount=1&type=multiple${diffParam}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`OpenTDB HTTP ${res.status}`);
    const data = await res.json();
    q = data.results?.[0];
    if (!q) throw new Error("OpenTDB returned no question");
  } catch (err) {
    console.error("[trivia] fetch failed:", err.message);
    return send(sock, chatId, "❌ Could not fetch a trivia question. Try again in a bit.");
  }

  const question = decodeHTML(q.question);
  const correct = decodeHTML(q.correct_answer);
  const options = [...q.incorrect_answers.map(decodeHTML), correct].sort();

  const timer = setTimeout(() => {
    activeGames.delete(chatId);
    send(sock, chatId, `⏰ *Time's up!* Nobody got it.\n\nThe answer was *${correct}*.`);
  }, ANSWER_TIME_MS);
  timer.unref?.();

  activeGames.set(chatId, { question, correctAnswer: correct, options, timer });

  const diffEmoji = { easy: "🟢", medium: "🟡", hard: "🔴" }[q.difficulty] || "⚪";
  await send(
    sock,
    chatId,
    `🧠 *Trivia Time!*\n\n` +
      `📂 *Category:* ${decodeHTML(q.category)}\n` +
      `${diffEmoji} *Difficulty:* ${q.difficulty}\n\n` +
      `❓ *${question}*\n\n` +
      options.map((opt, i) => `*${LABELS[i]}.* ${opt}`).join("\n") +
      `\n\n_Just type your answer (or the letter) — first correct answer wins! ⏱ ${ANSWER_TIME_MS / 1000}s_`,
  );
};

const stopTrivia = async (sock, chatId) => {
  const game = activeGames.get(chatId);
  if (!game) return send(sock, chatId, "⚠️ No trivia question running here.");
  clearTimeout(game.timer);
  activeGames.delete(chatId);
  await send(sock, chatId, `🛑 Trivia stopped. The answer was *${game.correctAnswer}*.`);
};

const handleTriviaAnswer = async (sock, msg) => {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId || !chatId.endsWith("@g.us")) return;
    const game = activeGames.get(chatId);
    if (!game) return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    if (!text || text.startsWith(PREFIX)) return;

    let answer = text;
    if (/^[a-dA-D]$/.test(text)) {
      const idx = text.toUpperCase().charCodeAt(0) - 65;
      if (game.options[idx]) answer = game.options[idx];
    }

    if (answer.toLowerCase() !== game.correctAnswer.toLowerCase()) return;

    clearTimeout(game.timer);
    activeGames.delete(chatId);
    const senderJid = msg.key.participant || msg.key.remoteJid;
    try {
      await sock.sendMessage(chatId, {
        text: `✅ *Correct!* 🎉\n\n@${senderJid.split("@")[0]} got it first!\nThe answer is *${game.correctAnswer}*.`,
        mentions: [senderJid],
      });
    } catch (e) {
      console.error("[trivia] winner message failed:", e.message);
    }
  } catch (err) {
    console.error("[trivia]", err.message);
  }
};

export { startTrivia, stopTrivia, isActive, handleTriviaAnswer };
