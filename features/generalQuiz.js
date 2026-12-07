// General-knowledge quiz (Queen-Riam merge, Phase 1, 2026-12-07).
// Ported from Queen-Riam's quiz.js (readable) + its 138-question bank
// (features/generalQuizQuestions.js). Solo game: one player, 10 questions
// from one category. Answers come through the -gq command so plain chat
// never clashes with the football / Nigeria quiz answer handlers.
// Deliberately NOT called -quiz: that is the football quiz.
import QUESTIONS from "./generalQuizQuestions.js";

const TOTAL_QUESTIONS = 10;
const LABELS = ["A", "B", "C", "D"];

const CATEGORY_NAMES = {
  bible: "📖 Bible",
  geography: "🌍 Geography",
  science: "🔬 Science",
  history: "📜 History",
  sports: "⚽ Sports",
  entertainment: "🎬 Entertainment",
};

// chatId_userId -> session (in-memory; a restart ends any running quiz)
const sessions = new Map();

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const keyOf = (chatId, userId) => `${chatId}_${userId}`;
const getSession = (chatId, userId) => sessions.get(keyOf(chatId, userId));

const gradeFor = (pct) => {
  if (pct >= 90) return ["A+", "🏆"];
  if (pct >= 80) return ["A", "🌟"];
  if (pct >= 70) return ["B", "👏"];
  if (pct >= 60) return ["C", "👍"];
  if (pct >= 50) return ["D", "😅"];
  return ["F", "📚"];
};

const questionText = (session) => {
  const idx = session.current;
  const q = session.questions[idx];
  const options = shuffle(q.options);
  session.shuffledOptions = options;
  return (
    `❓ *Question ${idx + 1}/${TOTAL_QUESTIONS}*\n` +
    `📊 Score: *${session.score}/${idx}*\n\n` +
    `*${q.q}*\n\n` +
    options.map((opt, i) => `*${LABELS[i]}.* ${opt}`).join("\n") +
    `\n\n_Reply with_ \`-gq <letter or answer>\``
  );
};

const startQuiz = async (send, chatId, userId, category) => {
  const existing = getSession(chatId, userId);
  if (existing) {
    return send(
      `⚠️ You already have a quiz in progress!\n\n📂 Category: *${CATEGORY_NAMES[existing.category]}*\nQuestion: *${existing.current + 1}/${TOTAL_QUESTIONS}*\n\nAnswer the current question or use \`-gquiz stop\` to quit.`,
    );
  }
  const pool = shuffle(QUESTIONS[category]).slice(0, TOTAL_QUESTIONS);
  sessions.set(keyOf(chatId, userId), {
    category,
    questions: pool,
    current: 0,
    score: 0,
    results: [],
    shuffledOptions: [],
  });
  await send(
    `🧠 *Quiz Started!*\n\n📂 Category: *${CATEGORY_NAMES[category]}*\n📊 Questions: *${TOTAL_QUESTIONS}*\n\n_Let's go!_`,
  );
  await send(questionText(sessions.get(keyOf(chatId, userId))));
};

const answerQuiz = async (send, chatId, userId, rawAnswer) => {
  const session = getSession(chatId, userId);
  if (!session) {
    return send("⚠️ No quiz in progress.\n\nStart one with `-gquiz`.");
  }
  const q = session.questions[session.current];
  let userAnswer = (rawAnswer || "").trim();
  if (/^[a-dA-D]$/.test(userAnswer)) {
    const letterIndex = userAnswer.toUpperCase().charCodeAt(0) - 65;
    if (session.shuffledOptions[letterIndex]) {
      userAnswer = session.shuffledOptions[letterIndex];
    }
  }
  if (!userAnswer) {
    return send(`❓ Answer with \`-gq <letter or answer>\`, e.g. \`-gq B\` or \`-gq ${session.shuffledOptions[0]}\`.`);
  }

  const isCorrect = userAnswer.toLowerCase() === q.answer.toLowerCase();
  if (isCorrect) session.score++;
  session.results.push({
    question: q.q,
    yourAnswer: userAnswer,
    correctAnswer: q.answer,
    correct: isCorrect,
  });

  const feedback = isCorrect ? `✅ *Correct!*` : `❌ *Wrong!* The answer is *${q.answer}*`;
  session.current++;

  if (session.current >= TOTAL_QUESTIONS) {
    const { score, results, category } = session;
    const total = results.length;
    const pct = Math.round((score / total) * 100);
    const [grade, emoji] = gradeFor(pct);
    let text =
      `${feedback}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${emoji} *QUIZ COMPLETE!*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +
      `📂 Category: *${CATEGORY_NAMES[category]}*\n` +
      `📊 Score: *${score}/${total}* (${pct}%)\n` +
      `📝 Grade: *${grade}*\n\n`;
    const wrong = results.filter((r) => !r.correct);
    if (wrong.length > 0) {
      text += `❌ *Questions you missed:*\n\n`;
      wrong.forEach((r, i) => {
        text += `${i + 1}. _${r.question}_\n   Your answer: _${r.yourAnswer}_\n   Correct: *${r.correctAnswer}*\n\n`;
      });
    } else {
      text += `🎉 *Perfect score! You got every question right!*\n\n`;
    }
    sessions.delete(keyOf(chatId, userId));
    return send(text);
  }

  await send(`${feedback}\n\n_Next question coming..._`);
  await send(questionText(session));
};

const endQuiz = async (send, chatId, userId) => {
  const session = getSession(chatId, userId);
  if (!session) return send("⚠️ No quiz in progress.");
  const { score, current, category } = session;
  sessions.delete(keyOf(chatId, userId));
  return send(
    `🛑 *Quiz Ended*\n\n📂 Category: *${CATEGORY_NAMES[category]}*\n📊 Score: *${score}/${current}* (answered ${current} of ${TOTAL_QUESTIONS})`,
  );
};

export { QUESTIONS, CATEGORY_NAMES, TOTAL_QUESTIONS, getSession, startQuiz, answerQuiz, endQuiz };
