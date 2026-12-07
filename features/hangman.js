// Hangman (Stage 5). One game per chat, state in memory, letter guesses
// are plain messages handled by handleHangmanGuess in core/events.js
// (same hook shape as ticTacToe.js / wordChain.js). Local word list only,
// no API. 6 wrong guesses and the game is over.
import { wasSentByBot } from "../core/socket.js";
import { getLang, t } from "../utils/i18n.js";

const PREFIX = process.env.PREFIX || "-";
export const MAX_WRONG = 6;

// Curated common words (3-8 letters). Game data, not user-facing copy,
// so it stays a plain list.
export const WORDS = [
  "apple",
  "banana",
  "orange",
  "grape",
  "lemon",
  "mango",
  "peach",
  "melon",
  "cherry",
  "berry",
  "bread",
  "butter",
  "cheese",
  "honey",
  "sugar",
  "salt",
  "pepper",
  "coffee",
  "tea",
  "milk",
  "water",
  "juice",
  "pizza",
  "pasta",
  "rice",
  "beans",
  "corn",
  "potato",
  "tomato",
  "carrot",
  "onion",
  "garlic",
  "ginger",
  "chicken",
  "beef",
  "fish",
  "egg",
  "cake",
  "pie",
  "cookie",
  "candy",
  "soup",
  "salad",
  "kitchen",
  "table",
  "chair",
  "spoon",
  "fork",
  "knife",
  "plate",
  "cup",
  "bottle",
  "glass",
  "window",
  "door",
  "wall",
  "floor",
  "roof",
  "house",
  "home",
  "room",
  "bed",
  "pillow",
  "blanket",
  "lamp",
  "clock",
  "watch",
  "phone",
  "book",
  "pen",
  "pencil",
  "paper",
  "school",
  "teacher",
  "student",
  "friend",
  "family",
  "mother",
  "father",
  "sister",
  "brother",
  "baby",
  "child",
  "happy",
  "smile",
  "laugh",
  "love",
  "heart",
  "music",
  "song",
  "dance",
  "game",
  "ball",
  "toy",
  "doll",
  "kite",
  "bike",
  "car",
  "bus",
  "train",
  "plane",
  "boat",
  "ship",
  "road",
  "bridge",
  "park",
  "garden",
  "flower",
  "tree",
  "leaf",
  "grass",
  "sun",
  "moon",
  "star",
  "sky",
  "cloud",
  "rain",
  "snow",
  "wind",
  "storm",
  "sea",
  "ocean",
  "river",
  "lake",
  "beach",
  "sand",
  "mountain",
  "forest",
  "desert",
  "island",
  "earth",
  "world",
  "fire",
  "light",
  "dark",
  "night",
  "day",
  "morning",
  "evening",
  "animal",
  "dog",
  "cat",
  "bird",
  "lion",
  "tiger",
  "bear",
  "wolf",
  "fox",
  "deer",
  "horse",
  "cow",
  "pig",
  "sheep",
  "goat",
  "duck",
  "frog",
  "snake",
  "monkey",
  "rabbit",
  "mouse",
  "zebra",
  "eagle",
  "shark",
  "whale",
  "dragon",
  "magic",
  "dream",
  "story",
  "king",
  "queen",
  "prince",
  "pirate",
  "hero",
  "angel",
  "ghost",
  "robot",
  "camera",
  "radio",
  "guitar",
  "piano",
  "drum",
  "football",
  "tennis",
  "soccer",
  "run",
  "jump",
  "swim",
  "sing",
  "read",
  "write",
  "walk",
  "talk",
  "play",
  "work",
  "sleep",
  "eat",
  "drink",
  "cook",
  "clean",
  "winter",
];

export const HANGMAN_STAGES = [
  "  +---+\n  |   |\n      |\n      |\n      |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n      |\n      |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n  |   |\n      |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n /|   |\n      |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n      |\n=========",
  "  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n      |\n=========",
];

export const pickWord = () => WORDS[Math.floor(Math.random() * WORDS.length)];

export const newGame = (word) => ({
  word: String(word || pickWord()).toLowerCase(),
  guessed: new Set(),
  wrong: 0,
});

export const blanksFor = (game) =>
  [...game.word].map((c) => (game.guessed.has(c) ? c : "_")).join(" ");

export const renderHangman = (game) =>
  `${HANGMAN_STAGES[game.wrong]}\nWord: ${blanksFor(game)}\nWrong guesses left: ${MAX_WRONG - game.wrong}`;

// Pure move logic, so tests can drive a game without a socket.
// status: "repeat" | "good" | "bad" | "win" | "lose"
export const guessLetter = (game, rawLetter) => {
  const letter = String(rawLetter || "").toLowerCase();
  if (!/^[a-z]$/.test(letter)) return { status: "invalid" };
  if (game.guessed.has(letter)) return { status: "repeat" };
  game.guessed.add(letter);
  if (game.word.includes(letter)) {
    const won = [...game.word].every((c) => game.guessed.has(c));
    return { status: won ? "win" : "good" };
  }
  game.wrong += 1;
  return { status: game.wrong >= MAX_WRONG ? "lose" : "bad" };
};

// chatId -> game
const games = new Map();

const send = (sock, chatId, text) =>
  sock.sendMessage(chatId, { text }).catch((e) => console.error("[hangman]", e.message));

const isActive = (chatId) => games.has(chatId);

const startGame = async (sock, chatId, lang = "en") => {
  if (games.has(chatId)) {
    return send(
      sock,
      chatId,
      t(
        "stage5.features.hangmanAlready",
        lang,
        {},
        "A hangman game is already running here. Reply with a letter to guess.",
      ),
    );
  }
  const game = newGame();
  games.set(chatId, game);
  return send(
    sock,
    chatId,
    t(
      "stage5.features.hangmanStart",
      lang,
      { board: renderHangman(game), blanks: blanksFor(game), left: String(MAX_WRONG) },
      `Hangman started!\n\n${renderHangman(game)}\nReply with one letter to guess.`,
    ),
  );
};

const stopGame = async (sock, chatId, lang = "en") => {
  const game = games.get(chatId);
  if (!game) {
    return send(
      sock,
      chatId,
      t(
        "stage5.features.hangmanNoGame",
        lang,
        {},
        "No hangman game is running here. Start one with -hangman",
      ),
    );
  }
  games.delete(chatId);
  return send(
    sock,
    chatId,
    t(
      "stage5.features.hangmanStopped",
      lang,
      { word: game.word },
      `Hangman stopped. The word was ${game.word}.`,
    ),
  );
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
const handleHangmanGuess = async (sock, msg) => {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId || !chatId.endsWith("@g.us")) return false;
    const game = games.get(chatId);
    if (!game) return false;
    if (wasSentByBot(msg.key)) return false;

    const text = String(extractText(msg) || "")
      .trim()
      .toLowerCase();
    if (!text || text.startsWith(PREFIX)) return false;
    // Only a single letter counts as a guess; anything else (words,
    // sentences, emojis, links) is left alone for normal chat.
    if (!/^[a-z]$/.test(text)) return false;

    const senderJid = msg.key.participant || msg.key.remoteJid;
    const lang = await getLang(chatId, senderJid).catch(() => "en");
    const result = guessLetter(game, text);

    if (result.status === "repeat") {
      await send(
        sock,
        chatId,
        t("stage5.features.hangmanRepeat", lang, { letter: text }, `You already guessed ${text}.`),
      );
      return true;
    }
    if (result.status === "good") {
      await send(
        sock,
        chatId,
        t(
          "stage5.features.hangmanGood",
          lang,
          {
            board: renderHangman(game),
            blanks: blanksFor(game),
            left: String(MAX_WRONG - game.wrong),
          },
          `Good guess!\n\n${renderHangman(game)}`,
        ),
      );
      return true;
    }
    if (result.status === "bad") {
      await send(
        sock,
        chatId,
        t(
          "stage5.features.hangmanBad",
          lang,
          {
            letter: text,
            board: renderHangman(game),
            blanks: blanksFor(game),
            left: String(MAX_WRONG - game.wrong),
          },
          `No ${text} in the word.\n\n${renderHangman(game)}`,
        ),
      );
      return true;
    }
    if (result.status === "win") {
      games.delete(chatId);
      await send(
        sock,
        chatId,
        t(
          "stage5.features.hangmanWin",
          lang,
          { word: game.word },
          `You got it! The word was ${game.word}.`,
        ),
      );
      return true;
    }
    // lose
    games.delete(chatId);
    await send(
      sock,
      chatId,
      t(
        "stage5.features.hangmanLose",
        lang,
        { word: game.word, board: renderHangman(game) },
        `Game over! The word was ${game.word}.\n\n${renderHangman(game)}`,
      ),
    );
    return true;
  } catch (err) {
    console.error("[hangman]", err.message);
    return false;
  }
};

export { isActive, startGame, stopGame, handleHangmanGuess, games as __gamesForTests };
