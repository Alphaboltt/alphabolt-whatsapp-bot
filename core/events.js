import getConnectionUpdate from "./connectionUpdate.js";
import getCommand from "./messages.js";
import { handleContactSaverDM } from "../features/contactSaver.js";
import { handleQuizAnswer } from "../features/footballQuiz.js";
import { handleNigeriaQuizAnswer } from "../features/nigeriaQuiz.js";
import { handleWordGameAnswer } from "../features/wordGame.js";
import { handleWhoAmIAnswer } from "../features/whoAmI.js";
import { handleMostLikelyVote } from "../features/mostLikely.js";
import { handleTriviaAnswer } from "../features/triviaGame.js";
import { handleTicTacToeMove } from "../features/ticTacToe.js";
import { handleWordChainMove } from "../features/wordChain.js";
import { handleLogoutConfirm } from "../commands/owner/logout.js";
import { startLiveScores } from "../features/liveScores.js";
import { startFootballNews } from "../features/footballNews.js";
import getGroupEvent from "./groupEvent.js";
import getCallEvent from "./callEvents.js";
import groupMetaStore from "../cache/groupMetaStore.js";
import { setGroupMeta, delGroupMeta, isRedisEnabled } from "../cache/redisCache.js";

// Group metadata entries live 1h; warming only once at connect meant every group expired together
// ~1h later and the next message in each (worst: 900-member groups) paid a live fetch. Re-warm just
// before expiry. Module-level so a reconnect replaces the timer instead of stacking another.
const WARM_EVERY_MS = 50 * 60 * 1000;
let warmTimer = null;

const warmGroups = (sock, cache) =>
  sock
    .groupFetchAllParticipating()
    .then((groups) => {
      // Groups the bot left / was removed from must not stay cached (sends to them 406)
      for (const jid of groupMetaStore.keys()) {
        if (!groups[jid]) {
          groupMetaStore.del(jid);
          cache.del(jid + ":groupMetadata");
          delGroupMeta(jid);
        }
      }
      for (const [jid, meta] of Object.entries(groups)) {
        groupMetaStore.set(jid, meta);
        if (isRedisEnabled) setGroupMeta(jid, meta); // survives restarts; never rejects
        cache.set(jid + ":groupMetadata", meta, 60 * 60);
      }
      console.log(`⚡ Warmed metadata for ${Object.keys(groups).length} groups`);
    })
    .catch((e) => console.error("Group warm-up failed:", e.message));

const events = async (sock, startSock, cache) => {
  sock.ev.process(async (event) => {
    try {
      if (event["messages.upsert"]) {
        const { type, messages } = event["messages.upsert"];
        if (type === "notify") {
          const validMessages = messages.filter(
            (msg) =>
              msg &&
              msg.message &&
              msg.key?.remoteJid &&
              // Self-bot mode: owner and bot share one number, so commands
              // arrive as fromMe. They must not be filtered out here.
              Object.keys(msg.message).length > 0,
          );

          // Auto contact saving (DMs only, fire-and-forget)
          for (const msg of validMessages) {
            handleContactSaverDM(sock, msg).catch((err) =>
              console.error("[contactSaver]", err.message)
            );
            // Football quiz answers (groups only, fire-and-forget)
            handleQuizAnswer(sock, msg).catch((err) =>
              console.error("[footballQuiz]", err.message)
            );
            // Nigeria quiz answers (groups only, fire-and-forget)
            handleNigeriaQuizAnswer(sock, msg).catch((err) =>
              console.error("[nigeriaQuiz]", err.message)
            );
            // Word game answers (groups only, fire-and-forget)
            handleWordGameAnswer(sock, msg).catch((err) =>
              console.error("[wordGame]", err.message)
            );
            // Who Am I guesses (groups only, fire-and-forget)
            handleWhoAmIAnswer(sock, msg).catch((err) =>
              console.error("[whoAmI]", err.message)
            );
            // Most Likely To votes (groups only, fire-and-forget)
            handleMostLikelyVote(sock, msg).catch((err) =>
              console.error("[mostLikely]", err.message)
            );
            // Trivia answers (groups only, fire-and-forget; Queen-Riam merge Phase 1)
            handleTriviaAnswer(sock, msg).catch((err) =>
              console.error("[trivia]", err.message)
            );
            // Tic-tac-toe moves (groups only, fire-and-forget; Queen-Riam merge Phase 1)
            handleTicTacToeMove(sock, msg).catch((err) =>
              console.error("[ttt]", err.message)
            );
            // Word Chain moves (groups only, fire-and-forget; Queen-Riam merge Phase 1)
            handleWordChainMove(sock, msg).catch((err) =>
              console.error("[wordChain]", err.message)
            );
            // Owner "yes"/"no" reply confirming -logout (fire-and-forget;
            // Stage 3: only consumes the message while a logout is pending)
            handleLogoutConfirm(sock, msg).catch((err) =>
              console.error("[logout]", err.message)
            );
          }

          await Promise.all(
            validMessages.map((msg) =>
              getCommand(sock, msg, cache).catch((err) => {
                console.error("Error processing message:", err);
                console.error("Message key:", msg.key);
              }),
            ),
          );
        }
      }

      if (event["connection.update"]) {
        await getConnectionUpdate(startSock, event["connection.update"], sock);
        if (event["connection.update"].connection === "open") {
          // Pre-load every group so the first message after a restart isn't slow (not awaited)
          warmGroups(sock, cache);
          clearInterval(warmTimer);
          warmTimer = setInterval(() => warmGroups(sock, cache), WARM_EVERY_MS).unref();
          // Live football score updates for groups that turned them on (starts once)
          startLiveScores();
          // Daily 8am football news digest scheduler (starts once)
          startFootballNews();
        }
      }

      if (event["group-participants.update"]) {
        await getGroupEvent(sock, event["group-participants.update"], cache);
      }

      if (event["call"]) {
        await getCallEvent(sock, event["call"]);
      }
    } catch (err) {
      console.error("Error processing event:", err);
      console.error("Event type:", Object.keys(event));
    }
  });
};

export default events;
