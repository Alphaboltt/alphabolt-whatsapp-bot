// Tic-tac-toe (Queen-Riam merge, Phase 1, 2026-12-07).
// Ported from Queen-Riam's lib/tictactoe.js (readable bitboard game) +
// plugins/tictactoe.js (readable room logic), rewritten for this bot:
// one game per chat (Queen-Riam's rooms could span chats, which made no
// sense for Alphabolt's groups), state in memory, moves are plain
// messages handled by handleTicTacToeMove in core/events.js.
import { wasSentByBot } from "../core/socket.js";

const PREFIX = process.env.PREFIX || "-";

// Bitboard game, same as Queen-Riam's lib/tictactoe.js.
class TicTacToe {
  constructor(playerX = "x", playerO = "o") {
    this.playerX = playerX;
    this.playerO = playerO;
    this._currentTurn = false;
    this._x = 0;
    this._o = 0;
    this.turns = 0;
  }

  get board() {
    return this._x | this._o;
  }

  get currentTurn() {
    return this._currentTurn ? this.playerO : this.playerX;
  }

  get winner() {
    const winningPatterns = [
      0b111000000, 0b000111000, 0b000000111, // rows
      0b100100100, 0b010010010, 0b001001001, // columns
      0b100010001, 0b001010100, // diagonals
    ];
    for (const pattern of winningPatterns) {
      if ((this._x & pattern) === pattern) return this.playerX;
      if ((this._o & pattern) === pattern) return this.playerO;
    }
    return null;
  }

  turn(player, pos) {
    if (this.winner || pos < 0 || pos > 8) return -1;
    if ((this._x | this._o) & (1 << pos)) return 0;
    const value = 1 << pos;
    if (this._currentTurn) this._o |= value;
    else this._x |= value;
    this._currentTurn = !this._currentTurn;
    this.turns++;
    return 1;
  }

  render() {
    return [...Array(9)].map((_, i) => {
      const bit = 1 << i;
      return this._x & bit ? "X" : this._o & bit ? "O" : i + 1;
    });
  }
}

// chatId -> { game, state: 'WAITING' | 'PLAYING' }
const games = new Map();

const EMOJI = {
  X: "❎",
  O: "⭕",
  1: "1️⃣",
  2: "2️⃣",
  3: "3️⃣",
  4: "4️⃣",
  5: "5️⃣",
  6: "6️⃣",
  7: "7️⃣",
  8: "8️⃣",
  9: "9️⃣",
};

const renderBoard = (game) => {
  const arr = game.render().map((v) => EMOJI[v]);
  return `${arr.slice(0, 3).join("")}\n${arr.slice(3, 6).join("")}\n${arr.slice(6).join("")}`;
};

const send = (sock, chatId, text, mentions) =>
  sock.sendMessage(chatId, { text, mentions }).catch((e) => console.error("[ttt]", e.message));

const isActive = (chatId) => games.has(chatId);

const startOrJoin = async (sock, chatId, senderJid, senderName) => {
  const existing = games.get(chatId);
  if (existing) {
    if (existing.state === "WAITING") {
      if (existing.game.playerX === senderJid) {
        return send(sock, chatId, "⚠️ You started this game. Waiting for someone else to join with `-ttt`.");
      }
      existing.game.playerO = senderJid;
      existing.state = "PLAYING";
      const board = renderBoard(existing.game);
      return send(
        sock,
        chatId,
        `🎮 *TicTacToe Game Started!*\n\n@${existing.game.playerX.split("@")[0]} (❎) vs @${senderJid.split("@")[0]} (⭕)\n\nWaiting for @${existing.game.currentTurn.split("@")[0]} to play...\n\n${board}\n\n▢ *Rules:*\n• Make 3 in a row, vertically, horizontally or diagonally to win\n• Type a number (1-9) to place your symbol\n• Type *surrender* to give up`,
        [existing.game.playerX, senderJid, existing.game.currentTurn],
      );
    }
    return send(sock, chatId, "⚠️ A TicTacToe game is already running here. Wait for it to finish, or ask the players to surrender.");
  }

  games.set(chatId, { game: new TicTacToe(senderJid, "o"), state: "WAITING" });
  return send(
    sock,
    chatId,
    `🎮 *TicTacToe*\n\n@${senderJid.split("@")[0]} is waiting for an opponent!\n\nSomeone else type \`-ttt\` to join the game.`,
    [senderJid],
  );
};

const stopGame = async (sock, chatId, senderJid, isOwner, isGroupAdmin) => {
  const room = games.get(chatId);
  if (!room) return send(sock, chatId, "⚠️ No TicTacToe game running here.");
  const isPlayer = [room.game.playerX, room.game.playerO].includes(senderJid);
  if (!isPlayer && !isOwner && !isGroupAdmin) {
    return send(sock, chatId, "❌ Only a player, a group admin or the owner can stop the game.");
  }
  games.delete(chatId);
  return send(sock, chatId, "🛑 TicTacToe game stopped.");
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

const handleTicTacToeMove = async (sock, msg) => {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId || !chatId.endsWith("@g.us")) return;
    const room = games.get(chatId);
    if (!room || room.state !== "PLAYING") return;
    if (wasSentByBot(msg.key)) return;

    const text = extractText(msg).trim();
    const senderJid = msg.key.participant || msg.key.remoteJid;
    if (![room.game.playerX, room.game.playerO].includes(senderJid)) return;
    if (text.startsWith(PREFIX)) return;

    const isSurrender = /^(surrender|give up)$/i.test(text);
    if (!isSurrender && !/^[1-9]$/.test(text)) return;

    if (senderJid !== room.game.currentTurn && !isSurrender) {
      return send(sock, chatId, "⏳ Not your turn yet.");
    }

    if (isSurrender) {
      const winner = senderJid === room.game.playerX ? room.game.playerO : room.game.playerX;
      games.delete(chatId);
      return send(
        sock,
        chatId,
        `🏳️ @${senderJid.split("@")[0]} surrendered!\n\n🏆 @${winner.split("@")[0]} wins the game!`,
        [senderJid, winner],
      );
    }

    const pos = Number(text) - 1;
    const ok = room.game.turn(senderJid, pos);
    if (ok === 0) {
      return send(sock, chatId, "❌ That square is already taken. Pick another number.");
    }
    if (ok === -1) return;

    const board = renderBoard(room.game);
    const winner = room.game.winner;
    if (winner) {
      games.delete(chatId);
      return send(
        sock,
        chatId,
        `🎮 *TicTacToe*\n\n${board}\n\n🏆 @${winner.split("@")[0]} wins the game! 🎉`,
        [winner],
      );
    }
    if (room.game.turns >= 9) {
      games.delete(chatId);
      return send(sock, chatId, `🎮 *TicTacToe*\n\n${board}\n\n🤝 It's a draw! Nobody wins this time.`);
    }
    return send(
      sock,
      chatId,
      `🎮 *TicTacToe*\n\n${board}\n\nWaiting for @${room.game.currentTurn.split("@")[0]} to play...`,
      [room.game.currentTurn],
    );
  } catch (err) {
    console.error("[ttt]", err.message);
  }
};

export { TicTacToe, isActive, startOrJoin, stopGame, handleTicTacToeMove, renderBoard };
