# ALPHABOLT WHATSAPP BOT — STAGE 1 TRANSFORMATION AUDIT

**Repo:** `WealthFinanceT/alphabolt-whatsapp-bot`
**Code:** `~/workspace/whatsapp-bot-multidevice`
**Date:** 2026-12-07
**Stage:** 1 of 10 — full repository audit and existing-functionality inventory
**Method:** Read-only. No code, file, config or data was changed. Nothing was pushed, deployed or restarted. The live MongoDB was not queried. Live behaviour is marked **unverified** wherever the code alone cannot prove it. Queen-Riam was studied from its public README and readable files only; its obfuscated core was not read, its pairing server was never visited, and no session or secret was pasted anywhere.

**How to use this document:** Stage 2 starts here. Section 2 is the architecture. Section 3 is the complete command inventory (all 112 files). Section 4 is the status lists. Section 6 is the feature inventory. Sections 7 to 9 cover dashboard, data and dependencies. Section 10 is the Queen-Riam gap map, mapped to transformation stages. Section 11 is the risks and must-not-change list. Nothing in this audit authorises changing any listed item; every change is a Stage 2+ decision.

**Status legend:**
- **working** — the code reads as complete and its dependencies exist.
- **unverified** — the code reads as complete but depends on an external API or key, so live working order cannot be confirmed from reading alone.
- **incomplete** — stub, half-implemented, missing handler, or missing confirmation/reply.
- **broken** — dead upstream, invalid key recorded in the 2026-12-03 audit, an uncaught error path in the code, or a logic error found by reading.
- **duplicated** — the same command name or alias registered in more than one file.

## 1. Executive summary

| Count | Number |
|---|---|
| Command files inventoried | 112 |
| Distinct command / alias keys registered | 236 |
| Working | 66 |
| Unverified (code complete, live behaviour unproven) | 34 |
| Broken | 7 |
| Incomplete | 5 |
| Duplicated command names / aliases | 0 |
| Syntax check (`node --check`) | 112 / 112 pass |
| Feature files in `features/` | 28 |
| MongoDB collections referenced | 20 |
| Dependencies in `package.json` | 40+ (5 dead, see section 9) |
| Queen-Riam plugin files (reference only) | 155 |

**Headline findings:**

1. The bot is large and mostly working. 66 of 112 commands read as working, and the architecture is coherent: Baileys socket, MongoDB AuthState, Express dashboard, per-group settings, and a long list of custom features (football news engine, live scores, quizzes, games, Bolt AI) that Queen-Riam does not have.
2. There is **no plugin system at all**. No `.install`, `.remove`, `.plugins`, `.reloadplugins` or `.plugininfo`. This is the largest structural gap against Queen-Riam and the core of Stage 4.
3. There is **no multi-language system**. All user-facing text is hardcoded English. Queen-Riam ships six languages. This is a Stage 5 gap.
4. Session storage is **MongoDB-only**. Queen-Riam documents file, Supabase, PostgreSQL, MySQL, Redis and SQLite backends. Alphabolt has Redis only as a cache, not as a session store. This is a Stage 6 gap.
5. Seven commands are broken and five are incomplete (section 5). Three are dead upstreams, three are invalid keys recorded on 2026-12-03, one is a logic error in `-dbcontrol`, one is an uncaught error path in `-lyrics`. These should be fixed or removed in Stage 2, not carried silently into the transformation.
6. Two security items need attention before any deploy work: an **unauthenticated `POST /send`** endpoint in `index.js`, and a **remote-eval command** (`-test` / `-code`) gated only by `ENABLE_EVAL`. Both are contained today only because the port is localhost-only and the eval flag is unset.
7. Deployment coverage is already good (Railway, Heroku, Render, Koyeb, Bot Hosting, Katabump, VPS, Docker, docker-compose). The gaps are Pterodactyl (no config), a Windows install guide, and stale branding leftovers (`eva-bot` in PM2, `eva.jacktheboss220.com` in nginx).

## 2. Architecture summary

**Stack:** ESM (`"type": "module"`), runtime Bun 1.1+ / Node 22+, Baileys 7.0.0-rc14, MongoDB 6, Express 4, React/Vite dashboard. Version 4.1.0. Single entry point `index.js` (469 lines).

**Startup sequence:** `index.js` wires a global egress proxy (axios + Node http/https agents), installs a console interceptor that feeds admin-event ring buffers and counts Bad MAC / decrypt failures for self-heal, starts Express (session, Passport Google login, static dashboard, QR page), then `startServer()` calls `startSock("start")` and `startReminderScheduler()`.

**Socket:** `connection.js` (`startSock`) guards reconnects (minimum 10 s between attempts, max 5 then 1-minute backoff, never gives up permanently). `core/socket.js` builds the Baileys socket: `fetchLatestBaileysVersion()` raced against a 20 s timeout, floor-pinned to `[2, 3000, 1056491763]`; proxy agent when configured; pino silent logger; `makeCacheableSignalKeyStore`; `markOnlineOnConnect`; `syncFullHistory: false`; browser `["Ubuntu", "Chrome", "20.0.04"]`; `emitOwnEvents: true` (required for self-bot mode, because owner commands arrive as `fromMe`). Outgoing messages are cached (NodeCache, 600 s, 500 keys) so WhatsApp retries work.

**Auth / session:** `core/auth.js` (273 lines). `useMongoDBAuthState()` uses database `MyBotDataDB`, collection `AuthState`, docs `{_id, value}` with Baileys JSON via `BufferJSON`. **SESSION_ID import is applied:** if `SESSION_ID` starts with `ALPHABOLT~`, it base64url-decodes `{v:1, creds, keys}` and bulk-upserts them only when no `creds` doc exists; it never overwrites an existing session, and a bad bundle only logs. Critical keys (`creds`, `session*`, `pre-key*`, `sender-key*`) are written immediately; other keys are buffered and flushed every 5 s or at 500 entries. `clearMongoDBAuthState()` (delete all) and `getAuthStateStats()` exist; the latter is exported but no route or dashboard page uses it.

**Self-heal:** `features/sessionHeal.js` counts decrypt failures from the console interceptor. Window 120 s, threshold 5, 90 s startup grace, 30-minute cooldown persisted in `BotSettings {_id:"sessionHeal"}`. On trigger it deletes `session-*` and `sender-key-*` docs (creds kept, no re-pairing), writes the cooldown, and exits so systemd restarts the bot. Never observed firing live (unverified).

**Message flow:** `core/events.js` handles `messages.upsert` (type `notify` only), filters to messages with content and a `remoteJid`, and does **not** filter `fromMe` (self-bot requirement). Per message it fires game-answer handlers (quiz, Nigeria quiz, word game, Who Am I, Most Likely, trivia, tic-tac-toe, word chain) and then dispatches to `getCommand` in `core/messages.js` (943 lines). `connection.update` goes to `core/connectionUpdate.js`: a 401 close without "conflict" is a true logout (owner notified, no reconnect); anything else reconnects after 5 s. On `open` it warms group metadata and starts live scores and football news (once-guarded). `group-participants.update` goes to `core/groupEvent.js` (welcome messages, `is91Only` removal of non-Indian joiners, join/leave/promote/demote notices). Calls go to `core/callEvents.js` (anti-call modes `off` / `decline` default / `block`).

**Command dispatch (`core/messages.js`):** prefix is `process.env.PREFIX` (no default here; features default to `"-"`). A message is a command when it starts with the prefix followed by `[a-z0-9]`. Non-command path: member counting and ranks, auto-sticker, blocked-sender early return, Bolt sticker/photo/voice replies (tag-gated in groups), Bolt text trigger (message starts with "bolt", or @mention, or reply). Command path: reads the message, then checks global disable list, per-group `cmdBlocked`, and group bot-off state (which blocks all known commands except those starting with `group`/`dev` or `toggle`). Lookup order is `commandsPublic` then `commandsMembers` then `commandsAdmins` then `commandsOwners` — a single flat namespace, so a cross-bucket name collision would be silently shadowed (none exists today). Every command is logged (`[COMMAND]`) and recorded in `CmdStats`, and chat is saved via `chatLogger` into `ChatLogs`. **Rate limiting exists but is commented out** in the dispatcher; the per-command 3-per-5-seconds guard does not run.

**Command loading (`utils/commandLoader.js`, 118 lines):** scans `commands/{public, group/members, group/admins, owner}/*.js` at import time, dynamic-imports each, requires a default export returning `{cmd: [...], desc, usage, section?, handler}`. Builds four alias-to-handler maps plus detail arrays for help menus. A bad file warns and is skipped. A later file in the same bucket would silently overwrite the same key; there is no duplicate warning. Only 33 of 112 files declare a `section` field; the rest are categorised by folder. Unknown near-miss commands get a Levenshtein "Did you mean...?" reply.

**Queues and notifications:** `queue/messageQueue.js` (per-chat queues, max 10 concurrent sends, 50 ms DM / 100–200 ms group delays; batch sends are fire-and-forget, so per-chat ordering is not guaranteed). `notify/adminEvents.js` (in-memory ring buffers: 500 logs, 50 activity, command usage map, WebSocket pub/sub). `notify/telegram.js` (owner alerts via Telegram bot token/chat id). `core/sendGuard.js` (2 retries, dead-group detection, 10-minute backoff after 3 transient failures; used by live scores and news, not by the general command path).

**Other core files:** `core/socketRef.js` (socket singleton), `core/groupMetaStore.js` (group metadata cache), `core/connectionUpdate.js`, `core/groupEvent.js`, `core/callEvents.js`, `core/sendGuard.js`, `core/messages.js`, `core/events.js`, `core/auth.js`, `core/socket.js`. `utils/` holds the loader, roles, chat helpers, ranks, reminder scheduler, admin auth, session bundle packer (`utils/sessionBundle.js`), and cookie manager. `db/` holds per-collection helpers (see section 8).

## 3. Command inventory (all 112 files)

Every command file in the repo. Permission is enforced by the dispatcher bucket, not per file: **public** = anyone; **members** = group-only (or `fromMe`); **admins** = group + group-admin / owner / moderator; **owner** = owner / moderator (`MODERATORS` in `utils/roles.js` also passes owner and admin gates).

### 3a. Group admin commands (24 files, `commands/group/admins/`)

| Command | Aliases | File | Permission | What it does | Status |
|---|---|---|---|---|---|
| add | — | add.js | admin | Add a person to the group by number or reply | working |
| admin | — | adminHelp.js | admin | Show all admin commands | working |
| antibadword | antibadwords | antiBadword.js | admin | Bad-word filter: delete/warn/kick, add/remove/list words | working |
| antilink | — | antiLink.js | admin | Block links: delete/warn/kick or off | working |
| chat | — | chat_On_Off.js | admin | Group chat on (everyone) / off (admins only) | working |
| close | open | closeGroup.js | admin | Close/open group (admins-only sending) | working |
| blockc | emptyc, getblockc, removec | cmdBlock.js | admin | Block/unblock/list/clear commands in this group | working |
| count | — | count.js | admin | Message counts per member | working |
| demote | — | demote.js | admin | Remove admin rights (tag/reply) | working |
| setname | setsubject | groupName.js | admin | Change group name | incomplete |
| link | — | grplink.js | admin | Get group invite link | working |
| mute | unmute | mute.js | admin | Mute group, optional timed auto-unmute (in-memory timer; restart cancels it) | working |
| pin | unpin | pin.js | admin | Pin/unpin replied message (24h/7d/30d) | unverified |
| promote | — | promote.js | admin | Make a member admin (tag/reply) | working |
| protect | protection, groupprotect | protection.js | admin | View/toggle protection switches (antispam, antimedia, antibot, antivirus, etc.) | working |
| rn | rt | randomTag.js | admin | Tag one random member | working |
| ranknotif | rkn | ranknotif.js | admin | Rank-up notifications on/off | working |
| remove | kick, ban | remove.js | admin | Remove a member (tag/reply) | working |
| setrules | — | setrules.js | admin | Set/clear group rules shown by `-rules` | working |
| tagall | — | tagall.js | admin | Mention every member, optional message | working |
| vcf | — | vcf.js | admin | Export group members as a .vcf file (LID to phone resolved, unresolvable skipped) | working |
| warn | unwarn | warning.js | admin | Warn/unwarn a member; 3 warns = kicked | working |
| welcome | — | welcome.js | admin | Set/reset welcome message for new members | working |
| zero | — | zeroCount.js | admin | List members with zero/low message counts, by type | working |

### 3b. Group member commands (47 files, `commands/group/members/`)

| Command | Aliases | File | Permission | What it does | Status |
|---|---|---|---|---|---|
| advice | — | advice.js | group-only | Random advice from adviceslip API | unverified |
| bet | predict, prediction, props, players | betPredict.js | group-only | Bet predictions / player props from ESPN data | unverified |
| un | — | courseAPI.js | group-only | "Free Udemy courses" from real.discount API | broken |
| dictionary | dict | dictionary.js | group-only | Word meaning (dictionaryapi.dev, LLM fallback for Hindi/slang) | unverified |
| fact | — | fact.js | group-only | Random fun fact from nekos.life API | unverified |
| fnews | footballnews, footynews | footballNews.js | group-only; controls owner-only | Football headlines + auto-news engine controls for the group | unverified |
| quiz | footballquiz, trivia | footballQuiz.js | group-only | Football quiz game (join, club pick, turn-by-turn) | working |
| gender | — | gender.js | group-only | Guess gender of a name (genderize.io) | unverified |
| gquiz | gq, ganswer, endgquiz, generalquiz | generalQuiz.js | group-only | Solo general-knowledge quiz, 10 questions, by category | working |
| getwarn | — | getwarn.js | group-only | Check a member's warning status | working |
| img | — | googleImgSearch.js | group-only | Image search (actually Bing scrape), gated by `isImgOn` | unverified |
| text | txt, texmeme | headerfooter.js | group-only | Top/bottom text meme on a replied image | working |
| highlights | highlight, goalvideo, goalvideos | highlights.js | group-only | Official highlights link for a match (two teams) | unverified |
| horo | horoscope | horo.js | group-only | Daily horoscope, scraped from horoscope.com (cheerio selector) | unverified |
| image | toimg | image.js | group-only | Convert a sticker back to an image (ffmpeg) | working |
| insta | i | insta.js | group-only | Download Instagram post/reel via snapsave-downloader | unverified |
| joke | — | joke.js | group-only | Joke by category or topic (jokeapi.dev, LLM fallback) | unverified |
| love | couple | love.js | group-only | Love-compatibility score for two names/tags/reply | working |
| l | lyric | lyrics.js | group-only | Song lyrics via Genius | broken |
| meme | — | meme.js | group-only | Random meme from meme-api.com (code notes HTTP 530 seen 2026-12-03) | unverified |
| mostlikely | mlt | mostLikely.js | group-only | "Most Likely To" voting game | working |
| mp3 | mp4audio, tomp3 | mp3convt.js | group-only | Convert replied video to MP3 (ffmpeg) | working |
| totalg | — | myGrpCount.js | group-only | Your message count across all groups | working |
| mycount | total | mycount.js | group-only | Your message count in this group | working |
| news | categories, cate | news.js | group-only | Latest news by category via Google News RSS | unverified |
| naijaquiz | nigeriaquiz, naija | nigeriaQuiz.js | group-only | Nigeria quiz (100-Q bank; race and join modes) | working |
| poll | — | poll.js | group-only | Create a native group poll (max 12 options) | working |
| proquote | pqoute | programing-quote.js | group-only | Random programming quote | broken |
| qpt | qpoetry | qpoetry.js | group-only | Poem by author via poetrydb.org | incomplete |
| quote | — | quote.js | group-only | Random quote from zenquotes.io | unverified |
| removebg | bg | removebg.js | group-only | Remove background from replied image (remove.bg API) | broken |
| rules | — | rules.js | group-only | Show group rules set by `-setrules` | working |
| scores | livescore, livescores | scores.js | group-only | Today's top-5-league matches with live scores | unverified |
| song | play | song.js | group-only | Download a song by name (YouTube search scrape + yt-dlp) | unverified |
| summary | summarise, summarize | summary.js | group-only | Summarise group chat (1h to 7d) via chat history + LLM | unverified |
| table | standings, league, epl, laliga, seriea, bundesliga, ligue1 | table.js | group-only | League tables, Europe top 5 (ESPN) | unverified |
| ttt | tictactoe | ticTacToe.js | group-only | Tic-tac-toe, two players, moves 1-9 | working |
| togif | gif | togif.js | group-only | Convert animated sticker to GIF (ffmpeg/webpmux) | working |
| topmembers | topmember, top | topmembers.js | group-only | Top 10 most active members | working |
| gtrivia | gtriv | trivia.js | group-only | Trivia question (OpenTDB); first correct answer wins | unverified |
| twitter | tw, x | twitter.js | group-only | Download video from a Twitter/X link (twitter-api-v2) | broken |
| ud | urban | ud.js | group-only | Urban Dictionary meaning (direct API) | unverified |
| whoami | guesswho | whoAmI.js | group-only | "Who Am I" guessing game (footballer/famous person) | working |
| wcg | wordchain, chain | wordChain.js | group-only | Word Chain game (local wordlist) | working |
| wordgame | words, lettergame | wordGame.js | group-only | Word game: random letter, last one standing wins | working |
| yta | — | yta.js | group-only | Download audio of a YouTube video (yt-dlp) | unverified |
| yt | ytv, vs | ytdl.js | group-only | Download YouTube video by link (`yt`/`ytv`) or search (`vs`) | unverified |

### 3c. Owner commands (17 files, `commands/owner/`)

| Command | Aliases | File | Permission | What it does | Status |
|---|---|---|---|---|---|
| anticall | — | antiCall.js | owner | Set incoming-call handling: off/decline/block (enforced in `core/callEvents.js`) | working |
| block | unblock | blockUser.js | owner | Block/unblock a user from the bot (`member.isBlock`) | working |
| boltinfo | boltstat, boltstatus | boltinfo.js | owner | Bolt/chatbot status details for this group | working |
| bb | broadcast | broadcast.js | owner | Send a message to all groups | working |
| clearcache | flushcache | clearcache.js | owner | Clear group-metadata + device caches (memory + Redis) | working |
| clearhistory | cleareva, reseteva, forgeteva | clearhistory.js | owner | Clear Bolt chat history for the group | working |
| stats | cmdstats | cmdStats.js | owner | Most-used and never-used commands | working |
| test | code | cmdTest.js | owner (+`ENABLE_EVAL=true` gate) | `eval()` a code snippet (full server access; gated) | working |
| contactsave | csave | contactSave.js | owner | Auto-save new DM senders to Google Contacts on/off/status | unverified |
| group | member, bot | dbControl.js | owner (in-handler check) | Read/write arbitrary DB fields for group/member/bot records | broken |
| dmchat | dmchatbot | dmChat.js | owner | Bolt chatbot in DMs on/off/status | working |
| hidetag | — | hiddenTag.js | owner | Send a message silently mentioning everyone | working |
| jid | lid | jid.js | owner | Show your JID/LID | incomplete |
| owner | ownerhelp, ownermenu | ownerHelp.js | owner | Show all owner commands | working |
| removebot | — | removebot.js | owner | Make the bot leave this group | working |
| roast | drag | roast.js | owner | Bolt roasts a replied-to/tagged person (LLM; never roasts owner) | unverified |
| toggle | features | toggle.js | owner | View/toggle 18 group features (bot, bolt, livescore, news, antispam, etc.) | working |

### 3d. Public commands (24 files, `commands/public/`)

| Command | Aliases | File | Permission | What it does | Status |
|---|---|---|---|---|---|
| a | alive, ping | alive.js | anyone | Bot online check: uptime, response time, Mongo/Redis status | working |
| audiosticker | as, soundsticker | audiosticker.js | anyone | Video-with-sound to WhatsApp sound sticker | working |
| calc | calculate | calc.js | anyone | Math expression (local safe eval) or plain-English calc (LLM to expression) | working |
| ai | bolt, gemini | chatbot.js | anyone | Chat with Bolt (Groq/Gemini/Pollinations via `utils/chat.js`; prediction context, member facts) | unverified |
| sets | stealText | customStealText.js | anyone | Set/show your own pack/author text for stolen stickers | working |
| delete | d, dd | delete.js | anyone | Delete a bot message (reply to it) | working |
| dev | developer | dev.js | anyone | Show who owns the bot | working |
| donate | donation | donation.js | anyone | Donation card (image + buymeamalt link) | incomplete |
| epicgames | epic, freegames | epicGames.js | anyone | Currently-free Epic Games Store games | unverified |
| search | gs | googleSearch.js | anyone | Web search, top 5 results + LLM short answer (actually Bing scrape) | unverified |
| help | menu | help.js | anyone | Menu, per-command details, find-by-description | working |
| idp | dp | idp.js | anyone | Instagram profile picture from username | broken |
| rank | level, xp | rank.js | anyone | Your rank/XP in this group (tag someone for theirs) | working |
| reddit | — | reddit.js | anyone | Download a Reddit post via redditsave.com scraper | unverified |
| remind | reminder | remind.js | anyone | Reminders up to 1 week, optional repeat, plain-English times | incomplete |
| steal | stealn | steal.js | anyone | Copy a sticker into your pack (custom/default pack+author) | working |
| sticker | s | sticker.js | anyone | Image/video to sticker (pack/author/crop options) | working |
| menugame | menugroup | subMenus.js | anyone | Games menu / group-commands menu | working |
| say | tts | textToSpeech.js | anyone | Text to voice message, English or Hindi (google-tts-api) | unverified |
| transcribe | totext, voicetotext | transcribe.js | anyone | Transcribe a voice note/audio (Groq Whisper via `features/boltVoice.js`) | unverified |
| tr | translate | translate.js | anyone | Translate text (LLM first, Google translate fallback) | unverified |
| attp | — | tts.js | anyone | Text to sticker (canvas-rendered text, local) | working |
| weather | w | weather.js | anyone | Current weather for a city (wttr.in + LLM tip) | unverified |
| wiki | wikipedia | wiki.js | anyone | Short Wikipedia summary | unverified |

## 4. Status lists

### 4a. Broken (7)

1. `commands/group/members/lyrics.js:18-21` — `const firstSong = searches[0]` sits **outside** the `try`; a search with no results throws an uncaught `TypeError`. Separately, the Genius token was recorded invalid/suspect in the 2026-12-03 audit (key present in `.env` by name, validity not re-tested live here).
2. `commands/group/members/twitter.js:36-40` — when the tweet has no video, the handler does a bare `return` with **no reply** (silent). Separately, `TWITTER_BEARER_TOKEN` was recorded invalid in the 2026-12-03 audit.
3. `commands/group/members/removebg.js` — handler is complete (with a missing-key guard), but `REMOVE_BG_KEY` was recorded invalid in the 2026-12-03 audit, so the remove.bg call fails.
4. `commands/group/members/courseAPI.js:8` — dead upstream `real.discount` API recorded dead 2026-12-03; also `arg_free = 0` while the description promises "free" courses.
5. `commands/group/members/programing-quote.js:5` — dead upstream `programming-quotesapi.vercel.app` recorded dead 2026-12-03. (Alias `pqoute` is itself a typo of `pquote`.)
6. `commands/public/idp.js:21` — Instagram `web_profile_info` endpoint recorded dead 2026-12-03.
7. `commands/owner/dbControl.js:37` — the `member` branch sets `id = extractPhoneNumber(participant)` (bare digits), but member docs are keyed by full JID (`senderJid`, see `core/messages.js`); reads return null and writes create orphan docs. The `group`/`bot` branches are fine.

### 4b. Incomplete (5)

1. `commands/public/donation.js` — reads `./assets/donate.png`, which **does not exist in the repo** (verified); only the text-link fallback works.
2. `commands/public/remind.js:39,47,49` — all times are hardcoded to **IST / `Asia/Kolkata`** although the user is in WAT (Nigeria); reminder times will be about 4.5 hours off user expectation.
3. `commands/owner/jid.js:3` — sends `from` (the chat JID) as the text, so in a group it returns the **group JID**, not the user's JID/LID.
4. `commands/group/admins/groupName.js` — on success it awaits `groupUpdateSubject` and returns nothing; no confirmation message (errors do reply).
5. `commands/group/members/qpoetry.js:8` — `if (!args)` is a dead check (`args` is always an array); the description says "random poem" but the handler requires an author; the `authors` list failure path only `console.log`s with no user reply (silent failure).

### 4c. Duplicated (0)

No command name or alias is registered in more than one file. 236 distinct keys across 112 files, checked programmatically. Near-collisions worth knowing (not duplicates):

- `chat` / `close` / `mute` all set the same WhatsApp announcement setting — three ways to do the same thing.
- `footballQuiz` registers the alias `trivia`, while `trivia.js` registers `gtrivia`/`gtriv` — `-trivia` starts the football quiz, not general trivia.
- `textToSpeech.js` registers the `tts` alias while `tts.js` registers only `attp` — confusing file/alias naming, no collision.
- `dbControl` registers `group`/`member`/`bot` as commands; `toggle` has a *feature* named `bot` — different namespaces, no collision.
- Dispatch priority (public, then members, then admins, then owners) would silently shadow a cross-bucket collision if one were ever added; none exists today.

### 4d. Smaller code-vs-description mismatches (not counted as broken)

- `googleImgSearch` description says "Google Images" but the code scrapes Bing (Google whole-web search is dead for new engines; noted in a code comment).
- `gender` description claims reply-to-sender support the handler does not implement.
- `vcf` description is truncated ("Export this group").
- `headerfooter` alias is `texmeme` while usage text says `textmeme`.

### 4e. Working (66) and unverified (34)

**Working (66):** add, admin, antibadword, antilink, chat, close, blockc, count, demote, link, mute, promote, protect, rn, ranknotif, remove, setrules, tagall, vcf, warn, welcome, zero, quiz, gquiz, getwarn, text, image, love, mostlikely, mp3, totalg, mycount, naijaquiz, poll, rules, ttt, togif, topmembers, whoami, wcg, wordgame, anticall, block, boltinfo, bb, clearcache, clearhistory, stats, test, dmchat, hidetag, owner, removebot, toggle, a, audiosticker, calc, sets, delete, dev, help, rank, steal, sticker, menugame, attp.

**Unverified (34):** pin, advice, bet, dictionary, fact, fnews, gender, img, highlights, horo, insta, joke, meme, news, quote, scores, song, summary, table, gtrivia, ud, yta, yt, contactsave, roast, ai, epicgames, search, reddit, say, transcribe, tr, weather, wiki. These read as complete but depend on an external API, key or feed, so live working order cannot be confirmed from reading alone.

## 6. Feature inventory

### 6a. Features in `features/` (28 files)

| File | What it does / triggers | External dependencies | Status |
|---|---|---|---|
| `footballNews.js` (830 lines) + `newsSources.js` + `newsClassify.js` | News engine v3. Starts on connect; ticks every 15 s; publications polled every 60 s, journalists every 5 min (env-tunable). 14 publication RSS feeds (BBC x3, Sky, ESPN, Guardian, Athletic, CBS, 90min, Football Italia; Spanish MARCA/AS/Mundo/Relevo dropped when `ENGLISH_ONLY` default true) + 18 journalists via Google News RSS name search; optional X API v2 recent-search per handle if a valid bearer token is set. ETag/Last-Modified, backoff, health tracking, concurrency 4. Dedup/clustering in Mongo `FootballNewsItems` + `FootballNewsSources`, in-memory 24 h index, similarity 0.5, max age 24 h; legacy `data/news-seen.json` still referenced as a migration source. Credibility levels (Confirmed/Report/Developing/Rumour/News), categories (transfer/injury/PL/UCL/Nigerian, etc.), top-5-only + English-only defaults true, per-group settings (`Groups.newsSettings`: categories, rumours, breaking, maxPerHour default 10, quiet 23:00-07:00 WAT), is.gd shortening via `Bun.spawn curl`, optional Groq AI summary with deterministic fallback. Commands: `-fnews` (on-demand, incl. `sources` subcommand), `-toggle news`. First run seeds silently. | RSS feeds, Google News RSS, X API, is.gd, Groq | Working by design; unverified live (polling/dedup logic reads coherent; `tmp/news-hdr-*.txt` files dated 2026-12-07 show recent fetches happened on disk, but that is not proof of posting) |
| `liveScores.js` (1,402 lines) | Top-5 leagues only: eng.1/esp.1/ita.1/ger.1/fra.1. Flashscore feed polled every 30 s (primary); ESPN scoreboard API alongside (half-time flag, scorer fallback, per-league fallback). Posts kickoff/goal+scorer/red card/half-time/full-time to groups with `Groups.isLiveScoreOn` (`-toggle livescore`, `-scores` for today's matches in WAT). Goal clips via `telegramGoals.js`; full-time highlights via YouTube search (Bun fetch + `ytInitialData` parse, not the `yt-search` package), official club/league channels only, retry 5 times every 30 min starting 20 min after full-time. Pending clips persisted to `data/pending-clips.json` (currently `[]`). | Flashscore (unofficial feed, no key), ESPN public API, YouTube HTML | Working by design; unverified live. Flashscore feed format is the fragility point (the code acknowledges the fallback) |
| `telegramGoals.js` (630 lines) | After a goal, scrapes public Telegram web previews `https://t.me/s/<channel>` (default `Premierleague101,NRTGOAL` via `TELEGRAM_GOAL_CHANNELS`), finds `.mp4` on the Telegram CDN, downloads the real file and sends it to livescore groups; YouTube is last resort only. No Telegram session/key. Baseline-seed on start so old posts are not sent. | t.me/s scraping, Telegram CDN | Working by design; unverified live |
| `footballQuiz.js` + `quizQuestions.js` + `clubQuestions.js` | `-quiz` (aliases `footballquiz`, `trivia`). Join/turn-based group quiz, club pick (5 club-specific questions), shared per-group used-question memory, partial answers OK, spelling must be correct, abbreviations allowed. Scores to `QuizScores` + `QuizUsedQuestions`. In-memory game state (restart loses the game). | None (local banks) | Working by design; unverified live |
| `nigeriaQuiz.js` + `nigeriaQuizQuestions.js` | `-naijaquiz`: 100-question bank (25 each political/food/cultural/random). Race mode (4 rounds, first correct wins) and turn mode (90 s join, tag-all every 10 s, 50 questions turn-by-turn). Per-player difficulty hardcoded by phone last-10-digits (07065552478 always simple, 07060454849 always hard). Scores to `NigeriaQuizScores` + `NigeriaQuizUsedQuestions`. | None | Working by design; unverified live |
| `generalQuiz.js` + `generalQuizQuestions.js` | `-gquiz` / `-gq`: solo, 10 questions, one category, 138-question bank. Ported from Queen-Riam (Phase 1, 2026-12-07). Answers via `-gq` command (not plain chat, to avoid clashing with other quiz handlers). In-memory session. | None | Appears complete; unverified |
| `triviaGame.js` | `-gtrivia`: one question per game from OpenTDB, first correct plain-message answer wins. Ported from Queen-Riam. | opentdb.com (free, no key) | Appears complete; unverified |
| `wordGame.js` + `wordlist.txt` (~358k words) | `-wordgame`: random letter, any real dictionary word starting with it counts (exact-length levels removed 2026-12-03). Scores to `WordGameScores`. | Local `wordlist.txt` (Dockerfile downloads it; present in repo) | Working by design; unverified |
| `wordChain.js` | `-wcg` / `-wordchain`: reply with a word starting with the last letter of the previous word, real words only, 3+ letters, no repeats, 30 s per word. Same local `wordlist.txt`. Ported from Queen-Riam. | Local dictionary | Appears complete; unverified |
| `ticTacToe.js` | `-ttt`: one game per chat, bitboard logic, moves are plain messages via `handleTicTacToeMove`. Ported from Queen-Riam. In-memory. | None | Appears complete; unverified |
| `whoAmI.js` + `whoAmIQuestions.js` | `-whoami`: 3 clues (hard to easy, 30/20/10 pts), same partial-answer/spelling rule as football quiz. Scores to `WhoAmIScores`. | None | Working by design; unverified |
| `mostLikely.js` | `-mostlikely` / `-mlt`: prompt + votes via plain messages, timer to close. Scores via `db/members.js`. | None | Working by design; unverified |
| `betPredict.js` | `-bet` / `-predict`: ESPN fixtures + standings + last-5 form to a simple 1X2 / goals / BTTS lean model. Header comment: opinions, never guarantees. | ESPN public APIs | Appears complete; unverified |
| `leagueTables.js` | `-table` (+ league aliases): top-5 standings, ESPN API, 5-minute in-memory cache per league. | ESPN standings API | Appears complete; unverified |
| `groupProtection.js` | Enforcement called from `core/messages.js`. Checks in order: anti-spam (in-memory buckets, restart clears), anti-link (regex incl. `chat.whatsapp.com`/`wa.me`), anti-badword (curated list, per-group add/remove), anti-media kinds (image/video/audio/sticker/contact/document), anti-virus (dangerous files), anti-bot (other bots' messages). State in `Groups` doc (all off by default); admins/owner/moderators exempt; bot must be group admin to delete/kick. Ported from Queen-Riam Phase 1. | None | Appears complete; unverified (no evidence the toggles are wired to every check in live groups) |
| `contactSaver.js` | `handleContactSaverDM` on every DM: if enabled + Google configured + sender not already in `SavedContacts`, saves to Google Contacts as `Name (TAG)` (default tag `SPM`, `CONTACT_TAG`; phone key = digits, last 10). OAuth2 refresh-token flow, People API search then create. Owner toggle `-contactsave`, `CONTACT_SAVER_ENABLED` default true (when token set). | Google People API | Working by design; unverified live |
| `dmChatbot.js` | DM Bolt on/off switch persisted in `Settings {_id:"dmChatbot"}` (cached in-memory, default true when no doc). Owner toggles via `-dmchat`. Group Bolt (`-toggle bolt`) is separate. | Mongo `Settings` | Complete; logic matches the 2026-12-07 decision to turn it back on |
| `sessionHeal.js` | See section 2. Deletes `session-*` and `sender-key-*` AuthState docs (creds kept), 30-minute cooldown, exits for systemd restart. | Mongo `AuthState` / `BotSettings` | Complete; unverified live (never observed firing) |
| `newsClassify.js` / `newsSources.js` | Pure helpers for the news engine (categories, credibility, club/player extraction, dedup) + source lists (14 publications, 4 inactive with reasons, 18 journalists). Test script `scripts/test-football-news.mjs` exists. | None | Complete |

**AI core (not in `features/`, but the AI implementation):** `utils/chat.js` (`askLLM()`): Gemini first (`GEMINI_API_KEY` or `GOOGLE_API_KEY`, model `gemini-3.5-flash-lite` via raw fetch to `generativelanguage.googleapis.com`), Groq fallback (`GROQ_API_KEY`, `openai/gpt-oss-120b`); `USE_LOCAL_LLM` default true (local Ollama path, endpoint not fully verified); `askHeavy()` via `NVIDIA_API_KEY`; `askVision()` / `askVisionFallback()` Gemini-only. Commands: `-bolt` / `-ai` / `-gemini`. Group rule: replies only when @tagged, replied to, or the message starts with "bolt". DM rule: owner-only + DM switch. `features/boltVoice.js`: voice note to text via Groq Whisper, text to voice note via `google-tts-api` + ffmpeg to ogg/opus. `features/stickerReply.js` / `photoReply.js`: stickers (first frame if animated) and tagged photos go to Gemini vision, which names the emotion, then Bolt replies in character. Same tag/DM gating as Bolt text.

### 6b. Other capability areas (implemented in `commands/`, not `features/`)

- **Downloads:** `-yta` / `-yt` / `-song` / `-play` / `-insta` (snapsave), `-ytdl` (yt-dlp via `utils/ytdlp.js`, cookies from dashboard / `YTDLP_COOKIES` / `YTDLP_COOKIES_BROWSER`).
- **Media:** `-sticker`, `-togif`, `-mp3`, `-image` / `-img`, `-meme` (`@erickwendel/meme-maker`), `-removebg` (remove.bg; key recorded invalid), `-lyrics` (Genius; token recorded suspect), `-twitter` (twitter-api-v2; bearer recorded invalid), `-ud` (direct Urban Dictionary API; the `urban-dictionary` library is unused), `-news` (Google News RSS; `inshorts-api` returned zero items, library unused), `-advice` / `-dictionary` / `-joke` / `-wiki` / `-reddit` / `-fact` / `-gender` / `-horo` (public APIs via axios, proxy-routed), `-transcribe` (Groq Whisper), `-tts` / `-say` (Google TTS), `-translate`, `-weather`, `-calc`, `-remind` (scheduler, `db/reminders.js`), `-poll`, `-love`, `-rank`, `-topmembers`, `-mycount`, `-table` / `-scores` / `-highlights` (football, above), `-epicgames`, `-idp` (Instagram DP; upstream recorded dead), `-courseAPI` / `-programing-quote` (upstreams recorded dead).
- **Owner tools:** `-toggle` (feature flags), `-broadcast`, `-block`, `-anticall`, `-roast`, `-dmchat`, `-contactsave`, `-test` / `-code` (remote eval, gated by `ENABLE_EVAL`, high risk if ever enabled), `-dbControl`, `-clearcache`, `-clearhistory`, `-cmdstats`, `-hidetag`, `-jid`, `-removebot`.
- **Group admin tools:** `-add` / `-remove` / `-promote` / `-demote` / `-mute` / `-tagall` / `-warn` / `-welcome` / `-antilink` / `-antibadword` / `-protect` / `-close` / `-pin` / `-vcf` / `-count` / `-ranknotif` / `-chat` (on/off) and more (full list in section 3a).

### 6c. Not wired / gaps found by reading

- Rate limiting is implemented but commented out in `messages.js`; the per-command 3-per-5-seconds guard does not run.
- `getAuthStateStats` / `clearMongoDBAuthState` are exported but no route uses them.
- `VIDEO_FORWARD_*` env vars have no code reader.
- No plugin system (`.install` / `.reloadplugins`) exists yet. The Queen-Riam transformation spec (`queen-riam-merge-plan.md`, 30 KB) is a plan document; only Phase 1 ports (generalQuiz, trivia, ticTacToe, wordChain, groupProtection, antiCall) are in code.
- In-memory game/quiz state (football quiz, word game, Who Am I, tic-tac-toe, word chain, trivia, generalQuiz) is lost on restart; only scores and used-questions survive in MongoDB.
- `db/referrals.js` (168 lines, referral helpers) has no command referencing it in this pass; possibly dead/unused.

## 7. Dashboard and routes

**Server routes (`routes/admin.js`, 717 lines, mounted at `/` in `index.js`; Express serves the React build at `/admin`, the EJS QR page at `/`, `/health` for liveness):**

| Method + path | Auth | Purpose |
|---|---|---|
| `GET /api/status` | Public | `{connected, registered}` from the live socket; polled by QR page + Health page |
| `POST /api/pair` | Public (same trust as QR page) | Pairing code for a phone number; refuses if already registered |
| `GET /api/admin/me` | Session check | Returns 401 + `googleAuthEnabled` flag when not logged in |
| `POST /api/admin/login` | Password, rate-limited (`utils/adminAuth.js`: block after failures, 15 min) | `ADMIN_PASSWORD` login, session regenerate (anti-fixation) |
| `POST /api/admin/logout`, `GET/POST /admin/login`, `POST /admin/logout` | — | Legacy form login/logout |
| `GET /auth/google`, `GET /auth/google/callback` | Passport Google OAuth20 | Google login; allow-list `GOOGLE_ALLOWED_EMAILS`; disabled if client id/secret unset |
| `GET /api/admin/stats` | Admin | Counts (groups/members/messages) |
| `GET /api/admin/analytics` | Admin | Top-10 groups/members/commands, message-type aggregation |
| `GET /api/admin/bot/health` | Admin | Process stats (uptime, heap; Health page auto-refreshes every 10 s) |
| `POST /api/admin/broadcast` | Admin | Message (max 4096 chars) to listed JIDs via `messageQueue` |
| `POST /api/admin/reconnect` | Admin | Fresh socket, no process restart |
| `POST /api/admin/restart` | Admin | Spawns a new process copy, then `process.exit(0)` |
| `POST /api/admin/logout-bot` | Admin | `sock.logout()` |
| `POST /api/admin/request-pair` | Admin | Pairing code (admin variant of `/api/pair`) |
| `GET /api/admin/session-id` | Admin | Builds the `ALPHABOLT~...` string from `AuthState` docs via `utils/sessionBundle.js` (read-only, never logged) |
| `POST /api/admin/clear-auth` | Admin | `AuthState.deleteMany({})` — forces re-login |
| `GET /api/admin/commands` / `PATCH /api/admin/commands/:cmd` | Admin | List + globally disable/enable + aliases (`AuthTable.bot.disabledGlobally`) |
| `GET /api/admin/groups` / `PATCH /api/admin/groups/:jid` | Admin | List groups; patch flags/text fields incl. `newsSettings`, `cmdBlocked`, welcome |
| `GET /api/admin/groups/:jid/members`, `GET /api/admin/groups/:jid/chat-history?hours=` | Admin | Members array; chat history from `ChatLogs` |
| `GET /api/admin/members` / `PATCH /api/admin/members/:jid` | Admin | Paginated/searchable members; actions block/unblock/clear warnings |
| `GET /api/admin/logs`, `GET /api/admin/activity`, `GET /api/admin/command-stats` | Admin | In-memory ring buffers + `CmdStats` |
| `GET/POST /api/admin/yt-cookies` | Admin | Read/save yt-dlp cookies (stored in DB via `functions/cookieManager.js`) |
| `POST /api/admin/dm` | Admin | Send one DM by JID via queue |
| `POST /send` (defined in `index.js`, not `routes/admin.js`) | **None — unauthenticated** | Send text to one JID or an array of JIDs via queue. Anyone who can reach the port can send WhatsApp messages as the bot. Contained only while the port stays localhost-only. Flagged, not fixed (read-only audit). |

**Dashboard (`dashboard/src/`, Vite + React Router, `basename /admin`):** pages Dashboard, Commands, Groups, Members, Analytics, Broadcast, Health, Logs, DirectMessage, Settings, Login (routes `/`, `/commands`, `/groups`, `/members`, `/analytics`, `/broadcast`, `/health`, `/logs`, `/dm`, `/settings`, `/login`). `lib/api.js` wraps every endpoint above with `credentials: 'include'`. Capabilities today: live status/logs/activity over WebSocket (server: QR + `status` are public WebSocket events, logs/activity/DM-send are admin-only, origin-checked, 30 s ping); stats/analytics; enable/disable commands; group flags + chat history; member block/unblock; broadcast; DM; Health page: reconnect / restart / logout-bot / clear-auth / request-pair / get-session-ID (with download) / `/api/status` poll; Settings page: **only** yt-dlp cookies — no other settings UI. **No orphan dashboard calls found:** every `api.js` function maps to an existing route (including `getSessionId`, `requestPair`, `clearAuth`). Caveat: `Login.jsx` only calls password login; the Google OAuth routes exist server-side but no Google sign-in button was seen in the Login page (not exhaustively read — unverified whether the SPA exposes it). `dashboard/package.json` is a workspace member (`"workspaces": ["dashboard"]` in root).

**Session pairing experience today (already built, not part of the gap):** QR page (EJS, public) + `POST /api/pair` + admin `POST /api/admin/request-pair` + `GET /api/admin/session-id` (dashboard GET SESSION ID button) + `SESSION_ID` import in `core/auth.js` + standalone pairing page `website/pair.html` and Render pair-backend (live version fetch fix, first-QR-then-code fix; retest pending). What is missing against the transformation spec: a polished self-hosted session-generator page inside the bot repo with validation feedback, session recovery/reconnection UI, and clear connection-status/error messaging in one place.

## 8. Data and config

### 8a. MongoDB — database `MyBotDataDB` everywhere (`db/client.js`: `MongoClient`, `ServerApiVersion.v1`, connects on import, auto-creates `AuthTable` if missing, creates sparse index `Groups."members.id"`)

| Collection | Used by | Contents |
|---|---|---|
| `AuthState` | `core/auth.js`, `routes/admin.js` (session-id, clear-auth), `features/sessionHeal.js`, `scripts/*` | Baileys creds + signal keys, `{_id, value}` |
| `AuthTable` | `db/botData.js` (`{_id:"bot", youtube_session, disabledGlobally:[], antiCall}`), `routes/admin.js` | Bot-wide settings; connect-mongo session store uses the same DB (different collection, managed by `connect-mongo`) |
| `BotSettings` | `features/sessionHeal.js` (`{_id:"sessionHeal", lastHealAt}`) | Heal cooldown |
| `Settings` | `features/dmChatbot.js` (`{_id:"dmChatbot"}`), `features/contactSaver.js` (enable flag) | Feature switches |
| `Groups` | `db/groupData.js` | Per-group doc: flags (`isBotOn/isChatBotOn/isBoltVoiceOn/isLiveScoreOn/isNewsOn/is91Only/isRankNotifOn`, anti-link/badword/spam/media/bot/virus/contact), `newsSettings`, `welcome`, `cmdBlocked`, `members[]` (counts by type), `memberWarnCount[]`, `chatHistory[]`, `grpName/desc` |
| `Members` | `db/members.js` | Per-user doc: counts, warnings, `isBlock`, username |
| `ChatLogs` | `utils/chatLogger.js`, `routes/admin.js` (chat-history) | Logged chat messages per group |
| `CmdStats` | `db/cmdStats.js` | Per-command usage counts |
| `QuizScores` / `QuizUsedQuestions` | `db/quizScores.js`, `features/footballQuiz.js` | Football quiz points + used questions |
| `NigeriaQuizScores` / `NigeriaQuizUsedQuestions` | `db/nigeriaQuizScores.js`, `features/nigeriaQuiz.js` | As above, Nigeria quiz |
| `WhoAmIScores` / `WordGameScores` | `db/whoAmIScores.js`, `db/whoAmIScores.js` | Game leaderboards |
| `FootballNewsItems` / `FootballNewsSources` | `features/footballNews.js` | Dedup/cluster store + per-source health/ETag state |
| `SavedContacts` | `features/contactSaver.js` | Already-saved DM senders (dedup) |
| `TelegramGoalPosts` | Referenced in collection grep (1 hit) | Goal-video post tracking (exact writer not pinned down in this pass; likely `features/telegramGoals.js`) |
| `Referrals` | `db/referrals.js` (168 lines, referral helpers) | Referral records — no command found referencing it in this pass; possibly dead/unused |
| `Reminders` | `db/reminders.js` (+ `utils/reminderScheduler.js`, `-remind` command) | Reminders with claim/requeue (at-least-once) + compound index |
| (sessions) | `connect-mongo` via `MONGODB_KEY`, TTL 30 days | Express dashboard sessions |

### 8b. Local files used for state

- `data/news-seen.json` (10.7 KB, 2026-12-04) — legacy v1/v2 seen-set, still referenced by `footballNews.js` as `LEGACY_SEEN_FILE` (migration source, not the live store anymore).
- `data/pending-clips.json` (2 bytes, `[]`, 2026-12-07) — pending goal-clip jobs (liveScores).
- `data/.session-secret` — auto-generated `SESSION_SECRET` persisted at 0600 when env is unset (created by `index.js`).
- `data/bolt-voice/`, `data/sticker-reply/`, `data/telegram-goals/` — empty temp dirs.
- `temp/` (empty), `tmp/` — scratch: `tmp/news-hdr-*.txt` (RSS fetch headers, 2026-12-07 — evidence of recent news-engine polling on disk) + one large `tmp/sticker*-enc` file (720 KB, 2026-12-02).
- `cache/` — code, not data: `groupMetaStore.js` (in-memory Map), `memoryCache.js` (NodeCache group-meta 1 h + rate-limit buckets), `redisCache.js` (switch: Redis impl vs memory impl), `redisCacheImpl.js`, `redisClient.js`, `userDevicesCache.js` (24 h device cache).
- `authstate-backup-*.json` (7 files, 0.8–3.2 MB, Dec 3–6) — old file-based auth dumps in repo root; `backups/footballNews.v2.js`, `backups/footballNewsCommand.v2.js`; `scripts/` — `backupDb.js`, `clearAuthState.js`, `migrateLIDs.js`, `viewAuthStats.js`, `google-consent.mjs`, `test-football-news.mjs`, `test-live-scores.mjs`, `test-telegram-goals.mjs`.
- `~/workspace/mongo-data` (outside repo, per `mongod-wa.service`) is the live MongoDB data dir — not touched.

### 8c. Environment variables

Required / no default (bot degraded or will not start without): `MONGODB_KEY`, `MY_NUMBER` (owner, comma-separated phone/LID), `BOT_NUMBER`, `PREFIX` (no default in `messages.js`; features default `"-"`), `ADMIN_PASSWORD` (if blank, password login disabled, Google-only). With defaults: `PORT` or `SERVER_PORT` or 8000; `HOST_URL` default `http://localhost:8000`; `SESSION_SECRET` auto-generated + persisted; `CORS_ORIGINS` default none (same-origin only); `CONTACT_TAG` default `SPM`; `CONTACT_SAVER_ENABLED` default true (when token set); `REMOVE_BG_URL` default `https://api.remove.bg/v1.0/removebg`; `REDIS_PORT` 6379, `REDIS_USERNAME` default, `REDIS_TLS` false, `USE_REDIS` default on when `REDIS_URL`/`REDIS_HOST` set; `TELEGRAM_GOAL_CHANNELS` default `Premierleague101,NRTGOAL`, `TELEGRAM_GOALS_ENABLED` default true, `TELEGRAM_GOALS_DRY_RUN` default false; football-news envs all defaulted (enabled true, poll 60 s, journalist 5 min, max/hour 10, rumours/breaking/AI-summary/top5/English-only true); `USE_LOCAL_LLM` default true; `https_proxy`/`HTTPS_PROXY`, `SSL_CERT_FILE`/`NODE_EXTRA_CA_CERTS` (set in the systemd unit, not `.env`). Keys with no default (feature skipped or falls back when unset): `GROQ_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY` (Gemini; either accepted), `NVIDIA_API_KEY`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REFRESH_TOKEN`/`GOOGLE_ALLOWED_EMAILS`, `GENIUS_ACCESS_SECRET`, `TWITTER_BEARER_TOKEN`/`X_BEARER_TOKEN`, `REMOVE_BG_KEY`, `INSTAGRAM_COOKIE`, `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID`, `YTDLP_PATH`/`YTDLP_COOKIES`/`YTDLP_COOKIES_BROWSER`/`FFMPEG_PATH`, `ENABLE_EVAL` (danger zone: owner remote eval). **Dead/orphaned envs (in `.env.example` but no `process.env` read found):** `GOOGLE_API_KEY_SEARCH`, `SEARCH_ENGINE_KEY` (Google image search keys), `VIDEO_FORWARD_FROM_JID` / `VIDEO_FORWARD_TO_JID` (video auto-forward). `MODERATORS` is read in `utils/roles.js`.

## 9. Dependencies

`bun.lock` is Bun's text lockfile (not JSON); it pins `baileys 7.0.0-rc14` with deps incl. `libsignal ^6`, `whatsapp-rust-bridge 0.5.4`, `pino ^9`. Import usage below is `from`/`require` grep over `*.js`/`*.jsx`/`*.mjs` excluding `node_modules`/`.git` (counts are files, not call sites).

| Dependency | Used? | Notes |
|---|---|---|
| `baileys 7.0.0-rc14` | Yes (19 files) | Core. Release-candidate, not a stable release — the single biggest dependency risk; also brings `libsignal` + rust bridge. |
| `axios ^1.21` | Yes (27) | Overridden to `^1.18` via `overrides` — version skew worth noting. |
| `mongodb ^6.22` | Yes (1 file, `db/client.js`, re-exported everywhere) | |
| `express ^4.22`, `cors`, `body-parser`, `express-session`, `connect-mongo`, `ejs` | Yes | Dashboard/API stack. `ejs` only for the QR page (`public/index.ejs`). |
| `passport`, `passport-google-oauth20` | Yes | Google dashboard login. |
| `ws ^8.23` | Yes | WebSocket server + dashboard hooks. |
| `dotenv` | Yes (18) | Note: Bun also loads `.env` natively; double-loading is harmless but redundant. |
| `pino` | Yes (1, `core/socket.js`, level silent) | Baileys logger only. |
| `node-cache` | Yes (5) | Group meta, message cache, rate-limit buckets. |
| `redis ^6.4` | Yes (11) | Optional cache; `redisClient.js` never awaits connect (fail-fast fallback to memory — deliberate). |
| `https-proxy-agent` | Yes | Egress proxy for axios/https + Baileys socket. |
| `fluent-ffmpeg` + `ffmpeg-static` | Yes (6 / 1) | Audio/sticker transcoding. |
| `file-type`, `form-data`, `mime` | `file-type` yes (1), `form-data` yes (1), **`mime` NO import found (0)** | `mime` appears unused — candidate for removal. |
| `wa-sticker-formatter`, `node-webpmux`, `@napi-rs/canvas` | Yes (3 / 2 / 2) | Stickers + meme/canvas rendering. |
| `@erickwendel/meme-maker` | Yes (1) | Meme command. |
| `google-tts-api` | Yes (2) | TTS/voice. |
| `cheerio`, `jsdom` | Yes (1 each) | Scraping (Telegram previews / YouTube parse). Duplication: two HTML parsers for overlapping jobs. |
| `yt-search` | **NO import found (0)** | Reimplemented via Bun fetch + `ytInitialData` in `liveScores.js` + `song.js`/`ytdl.js` (comments say Node-https breaks through the proxy). Dead dep. |
| `youtube-dl-exec` | Yes (1, via `utils/ytdlp.js`) | yt-dlp wrapper; Dockerfile also installs a standalone yt-dlp binary. |
| `genius-lyrics` + `genius-lyrics-api` | `genius-lyrics-api` yes (`lyrics.js`); `genius-lyrics` matched 2 files in a loose grep but no clean import was confirmed | Two Genius clients for one command — likely duplication; verify before removing. |
| `twitter-api-v2` | Yes (1, `twitter.js`) | Key recorded invalid — code present, live-broken per the 2026-12-03 record. |
| `snapsave-downloader` | Yes (1, `insta.js`) | **GitHub-sourced** (`github:jacktheboss220/insta-downloader`) — unversioned, upstream-controlled. |
| `inshorts-api` | **NO import (0)** | Comment in `news.js`: returned zero items. Dead dep. |
| `urban-dictionary` | **NO import (0)** | Comment in `ud.js`: library times out, direct API used instead. Dead dep. |
| `@google/generative-ai` | **NO import (0)** | Gemini is called via raw `fetch` in `utils/chat.js`, not this SDK. Dead dep. |
| `oxlint` / `oxfmt` (dev) | `oxlint` in scripts; `oxfmt` 0 hits | Lint/format tooling. |

**Flags:** dead deps `mime`, `yt-search`, `inshorts-api`, `urban-dictionary`, `@google/generative-ai` (5); duplicated jobs: `cheerio`+`jsdom`, `genius-lyrics`+`genius-lyrics-api`, `axios`+native `fetch` (both used heavily); risky: `baileys` RC + GitHub-sourced `snapsave-downloader` (and the dead `inshorts-api`/`urban-dictionary`, all `github:jacktheboss220/*` — same upstream author as the bot's fork origin, unpinned). No `node_modules` audit was done (size/scope); `trustedDependencies` lists `baileys`, `youtube-dl-exec`, `ffmpeg-static`.

## 10. Deployment configs present

- **`Dockerfile`** — `oven/bun:1-slim`, installs python3/ffmpeg/webp/git/curl + cairo/pango (canvas), downloads latest yt-dlp from GitHub releases (cache-busted via API call), `bun install --frozen-lockfile`, builds dashboard, downloads wordlist, runs as `bun` user via `setpriv` (falls back to root), `EXPOSE 8080`, `CMD bun --smol index.js`.
- **`docker-compose.yml`** — `whatsapp-bot` (build Dockerfile, `127.0.0.1:${PORT:-8080}`, `.env`, volumes `bot-temp` + `bot-metrics`, 1 GB mem limit, `/health` healthcheck) + optional `mongo:8` under profile `local-db`.
- **`render.yaml`** — Render Blueprint, Docker web service `alphabolt-whatsapp-bot`, `bun --smol index.js`, healthcheck `/health`, env vars listed with `sync:false` (incl. a stale `SEARCH_ENGINE_KEY`); comment warns free sleeping instances drop the WhatsApp connection.
- **`railway.json`** — Railway: Dockerfile builder, `/health` healthcheck, 120 s timeout, restart ON_FAILURE max 10, start `bun --smol index.js`.
- **`app.json`** — Heroku "Deploy to Heroku" button manifest: required `ADMIN_PASSWORD` / `BOT_NUMBER` / `MONGODB_KEY` / `MY_NUMBER`, optional rest incl. `SEARCH_ENGINE_KEY`.
- **`heroku.yml`** — Heroku Docker: `web: Dockerfile`, run `bun --smol index.js`.
- **`Procfile`** — `web: bun index.js` (non-`--smol`, differs from Docker/Render/Railway).
- **`ecosystem.config.cjs`** — PM2, app name **`eva-bot`** (stale pre-rebrand name), `autorestart`, `max_restarts 20`, sets `DBUS_SESSION_BUS_ADDRESS` for yt-dlp Brave-cookie reading.
- **`deploy/`** — only `deploy/nginx/wabot.conf`: nginx reverse proxy to `127.0.0.1:8080`, WebSocket upgrade, 3600 s timeouts, `client_max_body_size 50m`, **stale `server_name eva.jacktheboss220.com`** (pre-rebrand domain), HTTP-only with certbot instructions.
- **`template.json`** — Railway template for repo `WealthFinanceT/alphabolt-whatsapp-bot`, same Docker deploy as `railway.json`, `CONTACT_SAVER_ENABLED` default `false` (differs from code default true-when-token-set).
- **Live (unit files in repo root, not deployed by git):** `whatsapp-bot.service` (`bun index.js`, `Restart=always`, proxy + `SSL_CERT_FILE`/`NODE_EXTRA_CA_CERTS` env, `TMPDIR=.../tmp`), `mongod-wa.service` (local mongod, `--dbpath ~/workspace/mongo-data`, 127.0.0.1:27017), `redis-wa.service` (local redis-server). `build.sh` — Docker helper (build/up/logs/monitor/health/shell/update/nginx/ssl/env-check).
- **Website deploy buttons (`website/index.html`):** Railway, Heroku, Render, Koyeb, Bot Hosting, Katabump, VPS — 7 cards, added 2026-12-07. The bot site itself cannot redeploy until the Olumi Vercel pause lifts 2027-01-06, so the new buttons are in code but not live yet.
- **Missing:** Pterodactyl config (no egg/server config), Windows install guide, Linux install guide as a standalone doc. Heroku is paid-only since 2022 (no free dynos); the README notes this.

## 11. Queen-Riam gap map

How Queen-Riam's public capabilities (README + readable `lib/pluginLoader.js` + plugin filenames/categories, 155 plugin files) compare with Alphabolt. **Has** = an equivalent exists and reads as working. **Partial** = something exists but is narrower, unwired, or unverified. **Lacks** = nothing equivalent exists. Do-not-copy items are in section 12, not here. Category counts for Queen-Riam are grep occurrences across plugin files, not verified behaviour.

| Queen-Riam capability | Alphabolt status | Notes | Stage |
|---|---|---|---|
| Auto-read | Partial | Alphabolt reads messages on the command path only; no global auto-read toggle | 5 |
| Auto-typing / auto-record | Lacks | No auto-typing or auto-record feature | 5 |
| Auto status react / reply | Lacks | Alphabolt has only command status reactions (running / success / failure), no automatic status reactions or replies | 5 |
| Status posting (`poststatus`) | Lacks | No status-posting feature | 5 |
| Always online | Lacks | `markOnlineOnConnect` is set, but there is no always-online toggle | 5 |
| Chatbot / auto-reply | Has | Bolt (Groq/Gemini/Pollinations), per-group and DM toggles, tag-gated in groups | — |
| Anti-delete / anti-edit | Lacks | No anti-delete or anti-edit feature | 5 |
| Anti-call | Has | Modes off / decline (default) / block | — |
| Anti-link | Has | Delete/warn/kick/off, per group | — |
| Anti-bad-word | Has | Curated list, per-group add/remove | — |
| Anti-spam / anti-media / anti-bot / anti-virus | Has | All in `groupProtection.js` (Phase 1) | — |
| Welcome messages | Has | Settable per-group welcome text | — |
| Goodbye messages | Partial | Join/leave notices exist in `groupEvent.js`, but there is no settable goodbye-message text like `-setgoodbye` | 5 |
| Warn system | Has | Warn/unwarn, 3 warns = kick | — |
| Admin tools (kick/promote/demote/mute/tagall/poll/topmembers/open/close) | Has | All present; `move` (move member between groups) lacks | 5 (move only) |
| Group info / invite-link reset | Partial | `-count`, `-link` exist; no `-groupinfo` command and no reset-link command | 5 |
| AI: Gemini / GPT / DeepSeek | Partial | Gemini + Groq only, with automatic fallback; no GPT/DeepSeek provider and no user-selectable provider | 5 |
| AI: image generation (`imagine`, `aiart`) | Lacks | No image-generation command | 5 |
| AI: transcribe / TTS / translate | Has | `-transcribe` (Groq Whisper), `-say`/`-tts` (Google TTS), `-tr` (LLM + Google fallback) | — |
| AI: image understanding | Has | Sticker/photo replies via Gemini vision | — |
| AI: character / video / music (veo3, suno) | Lacks | Out of scope for a WhatsApp bot core; do not add unless Alphabolt asks | — |
| Downloads: YouTube / song / video | Has | `-yt`, `-yta`, `-song`, `-play` | — |
| Downloads: Instagram / Twitter / Reddit | Has | `-insta` (snapsave), `-twitter` (broken, invalid key), `-reddit` (scraper) | 2 (fix `-twitter`) |
| Downloads: Facebook / TikTok / Pinterest / APK / GitHub / screenshot | Lacks | No equivalent commands | 5 |
| Downloads: lyrics | Broken | `-lyrics` broken (Genius token recorded invalid + uncaught error path) | 2 |
| Games: quiz / trivia | Has | Football quiz, Nigeria quiz, general quiz, general trivia | — |
| Games: tic-tac-toe / word chain | Has | Ported in Phase 1 | — |
| Games: hangman / 8-ball / dare / truth / ship / insult / compliment / emojimix / font | Lacks | No equivalent commands | 5 |
| Games: word game / Who Am I / Most Likely | Has | Alphabolt originals; Queen-Riam has no Nigeria quiz equivalent | — |
| Utility: weather / news / translate / sticker / vcf / ping / alive / help / delete / calc / remind | Has | All present (see section 3) | — |
| Utility: IMDB / bible / quran / hymn / truecaller / setpp / getpp / wallpaper / catbox | Lacks | No equivalent commands | 5 |
| Utility: language selection | Lacks | No language system at all; all text is hardcoded English | 5 |
| Utility: set prefix | Lacks | Prefix is env-only (`PREFIX`); no `-setprefix` command | 5 |
| Utility: button mode / public-private mode | Partial | No button mode; public/private behaviour exists via per-group bot-off and owner gates, but no `COMMAND_MODE` switch | 5 |
| Owner: sudo / newsletter | Lacks | No sudo list, no newsletter/broadcast-to-owners feature (`-broadcast` to groups exists) | 5 |
| Owner: plugin management (`.install` / `.remove` / `.reloadplugins`) | Lacks | **No plugin system at all** — the largest structural gap | 4 |
| Owner: clearsession | Partial | Dashboard `clear-auth` + `scripts/clearAuthState.js` exist; no in-chat clearsession command | 3 |
| Owner: self-update (`.update`) | Lacks | Deliberately do-not-copy (unverifiable auto-update of a credential-holding bot) | — |
| Session: QR code + pairing code | Has | QR page, `POST /api/pair`, admin request-pair, standalone pair-backend + pair.html | — |
| Session: session-ID generation + retrieval | Has | Dashboard GET SESSION ID + `SESSION_ID` import in `core/auth.js` | — |
| Session: session validation / recovery / reconnection | Partial | Self-heal exists; no validation feedback or recovery UI in one place; pairing retest pending | 3 |
| Session: logout / disconnect | Has | Dashboard logout-bot + clear-auth + restart/reconnect | — |
| Session: storage backends (file / Supabase / Postgres / MySQL / Redis / SQLite) | Partial | MongoDB only (Redis is cache, not a session store); no other backends | 6 |
| Session: persistence after restart/redeploy | Has | MongoDB AuthState survives restarts; ephemeral-host warning documented in `render.yaml` | — |
| Plugins: live install from URL/Gist, no restart | Lacks | Nothing equivalent; loader is static at import time | 4 |
| Plugins: dependency detection + install | Lacks | Nothing equivalent | 4 |
| Plugins: plugin list / info / remove / reload | Lacks | Nothing equivalent | 4 |
| Languages: EN / ES / PT / FR / HA / HI | Lacks | No `lang/` system, no language command, no per-group language | 5 |
| Storage: app state in files vs DB | Partial | Alphabolt keeps state in MongoDB collections (better than Queen-Riam's committed `data/*.json`); local files only for legacy seen-set, pending clips, session secret | 6 |
| Deployment: Heroku / Railway / Render / Koyeb | Has | `app.json`, `heroku.yml`, `railway.json`, `template.json`, `render.yaml`, Dockerfile, site buttons | — |
| Deployment: Bot Hosting / Katabump | Has | Site cards + README sections (added 2026-12-07); no platform-owned config files, which is correct for panel hosts | — |
| Deployment: VPS / Docker / docker-compose | Has | Dockerfile, docker-compose.yml, systemd units, nginx config | — |
| Deployment: Pterodactyl | Lacks | No egg or server config | 7 |
| Deployment: Windows / Linux install guides | Lacks | No standalone install guides | 7 |
| Dashboard: status / session / commands / groups / members / analytics / logs / broadcast / DM / health | Has | All present (section 7) | — |
| Dashboard: plugin management | Lacks | No plugin UI (depends on Stage 4) | 8 |
| Dashboard: automation / AI / news config UI | Lacks | Settings page only has yt-dlp cookies; toggles live in-chat only | 8 |
| Dashboard: game stats / DB status | Lacks | No game-statistics or database-status views | 8 |
| README / branding: banner, logo, badges, screenshots, FAQ, troubleshooting | Partial | README exists with a deploy section; no original banner/logo, no real screenshots, no FAQ/troubleshooting | 9 |

**What Alphabolt has that Queen-Riam does not (keep and protect):** football news engine with 14 publications + 18 journalists and credibility scoring; live scores for Europe's top 5 leagues with goal videos and official highlights; football quiz, Nigeria quiz, word game, Who Am I, Most Likely To; contact saving to Google Contacts; Bolt AI with Groq/Gemini/Pollinations fallback and sticker/photo/voice understanding; per-group news settings and quiet hours; session self-heal; dashboard with command enable/disable, group management, chat history, and analytics.

## 12. Risks, constraints and do-not-copy list

### 12a. Risks to manage during the transformation

1. **Unauthenticated `POST /send` (`index.js`).** Anyone who can reach the port can send WhatsApp messages as the bot. Safe only while the port stays localhost-only. Fix in Stage 2 (require admin auth or remove it); never expose the port publicly before it is fixed.
2. **Remote eval (`-test` / `-code`, `commands/owner/cmdTest.js`).** Full server access if `ENABLE_EVAL=true` is ever set. Confirm it stays unset in every deploy, and consider removing the command in Stage 2.
3. **Live session fragility.** The bot is live on Alphabolt's own number +1 551 900 3377. Any change to `core/auth.js`, the `AuthState` document shape, or the `ALPHABOLT~` v1 bundle format risks breaking the live session and forcing a re-pair. Session changes need a backup first and a tested rollback.
4. **Baileys 7.0.0-rc14 is a release candidate, not stable.** It is the single biggest dependency risk. Do not upgrade Baileys casually mid-transformation; pin the version and test any upgrade separately.
5. **Unofficial feeds.** Flashscore feed, YouTube HTML scraping and `t.me/s` scraping can break without notice. The news engine and live scores have fallbacks; new features should not add more unscraped-source dependencies without one.
6. **In-memory game state.** All quiz/game sessions are lost on restart. A plugin system or dashboard restart feature must warn about this, and Stage 6 should consider persisting active games.
7. **Rate limiting is commented out.** The dispatcher has no working rate limit. Spam or a runaway plugin could flood groups during transformation testing. Re-enable it in Stage 2.
8. **No tests in the repo.** There is no test script; only ad-hoc scripts (`scripts/test-football-news.mjs`, `test-live-scores.mjs`, `test-telegram-goals.mjs`). Stage 10 cannot rely on a suite that does not exist; build one in Stage 2.
9. **Auth-state backups in the repo root.** Seven `authstate-backup-*.json` files (0.8–3.2 MB, Dec 3–6) sit in the repo directory. Verify they are gitignored and never pushed; they contain live session material. (The push-files route only pushes named paths, but a plain `git push` would include anything tracked.)
10. **Ban risk.** The bot runs on a personal (non-Business) WhatsApp account. Aggressive automation (auto-reply everywhere, anti-delete, mass tagging) increases the chance WhatsApp bans the number. The user accepted this risk for his own number; deployers must be warned in the README, and aggressive features must default off.
11. **Stale branding.** PM2 app name `eva-bot`, nginx `server_name eva.jacktheboss220.com`, `template.json` contact-saver default differing from code, `Procfile` using `bun index.js` while Docker/Render/Railway use `bun --smol index.js`. Clean these in Stage 2, not in the Stage 9 rebrand.
12. **Dashboard Google login may not be exposed.** The server has Google OAuth routes, but the SPA login page only shows password login (not exhaustively verified). Password login is the working path; do not assume Google login works for deployers until checked.

### 12b. Must not change (transformation constraints)

- Prefix `-` (env `PREFIX`, default `-`) and all 236 command/alias keys and their behaviour. New commands must not collide with existing keys.
- MongoDB `AuthState` document shape `{_id, value}` and the `ALPHABOLT~` v1 session bundle format.
- Live number +1 551 900 3377 and second owner number 07065552478 (+2347065552478).
- Football news engine sources, journalist list, credibility rules, and the games with their scoring and leaderboards.
- The existing dashboard's working endpoints and the GET SESSION ID flow.
- Never copy Queen-Riam code, identity, artwork, or session formats, and never use its servers.

### 12c. Do-not-copy (from Queen-Riam)

1. Author-controlled pairing server (`pair.officialkango.online`) — a deployer's full WhatsApp session is generated on a third party's server. Alphabolt must keep its own pairing (QR/code, first-QR-then-code) and never route sessions through an author's server.
2. Author-controlled Docker base image (`quay.io/officialkango/queen-riam-runtime:latest`) and a Dockerfile that re-clones the repo at build time. Pin and build Alphabolt's own image instead.
3. Obfuscated core (`index.js` 1.30 MB, `main.js` 1.23 MB, js-confuser). Connection, auth, session handling and pairing cannot be audited. Keep Alphabolt's core readable.
4. `.env` tracked in git. Queen-Riam's own `.env.example` says not to commit `.env`; the repo violates its own rule. Never repeat this.
5. Session-ID formats that invite sharing (`RIAM~` base64 JSON, `Queen~` MEGA file id). Keep Alphabolt's `ALPHABOLT~` bundle server-side only.
6. Unsigned, unsandboxed remote code execution as a feature. `.install` fetches any raw `.js` URL or Gist and requires it with full bot access; `installMissingDependencies()` runs `npm install` for whatever a plugin declares; a startup registry auto-downloads external code. No signature, hash, allowlist or sandbox exists. Alphabolt's plugin system must be trusted-sources-only with review, as specified.
7. NSFW category. The README claims it, but no plugin file carries the category; the only related file is `plugins/xnxx.js`. Unsuitable regardless — do not copy.
8. View-once / anti-delete bypasses and spam-adjacent tools (`vv.js`, `vv2.js`, `antidelete.js`, `antiedit.js`). These defeat sender privacy controls and invite WhatsApp bans.
9. Shipped user/state data in the public repo (`data/*.json`: banned, owner, sudo, premium, warnings, userGroupData). Do not ship state or personal data in Alphabolt's repo.
10. Self-update from GitHub (`.update`). Pulls and applies core files while preserving session/plugins, with the updater in obfuscated code. Updates must be explicit, reviewed deploys.
11. Deploy buttons with no in-repo config. Heroku/Railway/Koyeb/Bot-Hosting/KataBump badges have no corresponding config in the Queen-Riam repo, so a one-click deploy runs a flow the repo cannot vouch for. Alphabolt must ship real, reviewable configs.
12. No tests. Queen-Riam's test script is `echo "Error: no test specified"`. Do not treat feature count as quality evidence.

## 13. Stage readiness

**Stage 2 can start immediately with:** fix the 7 broken and 5 incomplete commands (section 4); fix the unauthenticated `POST /send`; decide the fate of `-test`/`-code` eval; re-enable dispatcher rate limiting; remove the 5 dead dependencies (after verifying `genius-lyrics` duplication); remove orphaned env vars from `.env.example`/`render.yaml`/`app.json`; clean stale branding (`eva-bot`, `eva.jacktheboss220.com`, Procfile/`--smol` mismatch, `template.json` default); add a minimal test script and smoke tests for the command loader and the news/live-score parsers; verify the 7 `authstate-backup-*.json` files are gitignored.

**Stage 3 (session system)** builds on what exists (QR page, pairing code, SESSION_ID import/export, pair-backend) and needs: a single polished in-repo session-generator page with validation feedback, session recovery/reconnection UI, clear error messages, and a live retest of the pairing flow (428 and 401 fixes are deployed; the retest is still pending).

**Stage 4 (plugin system)** is a greenfield build: nothing exists today. Design it from Queen-Riam's readable `lib/pluginLoader.js` architecture (two directories, `bot()` registration, live load, dependency detection) with the security controls Queen-Riam lacks (trusted-source allowlist, no auto-install of dependencies, no startup registry downloads, permission metadata).

**Stages 5–9** follow the gap map in section 11. Multi-language (Stage 5) needs a central `lang/` system before any new user-facing text is written, or every new string will need a second pass. Storage backends (Stage 6) must not change the `AuthState` shape or the live MongoDB session; new backends are additive. Deployment (Stage 7) needs Pterodactyl and install guides; the existing configs are valid. Dashboard (Stage 8) needs plugin, automation, AI, news and game-stats views. README/branding (Stage 9) needs original Alphabolt art and real screenshots, not placeholders.

**Stage 10 (testing)** needs a test suite built in Stage 2, plus a live verification checklist: every command in section 3 exercised, pairing end to end, session persistence across a restart and a redeploy, plugin install/remove/reload, and a fresh deploy from the README on at least one platform.

---

*End of Stage 1 audit. All findings are from reading the code and the public Queen-Riam README/readable files on 2026-12-07. Live behaviour marked unverified was not tested in this pass.*
