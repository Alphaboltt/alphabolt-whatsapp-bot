# Queen-Riam → Alphabolt Bot: Merge Plan

**Date:** 2026-12-07
**Research only. No code was built, ported, or changed.**
**Sources:** `https://github.com/Dev-Kango/Queen-Riam` (cloned 2026-12-07, public repo, single commit `289cb42`, 2026-11-03) vs `~/workspace/whatsapp-bot-multidevice` (Alphabolt bot v4.1.0, read-only inspection).

---

## 1. What Queen-Riam is (30-second version)

- A general-purpose WhatsApp multi-device bot by Dev-Kango / Hector Manuel (Ghana). Node.js 20, **CommonJS**, Baileys **7.0.0-rc13**, plain `node index.js`.
- **155 plugin files** in `plugins/` + `eplugins/`, each file = one or more commands, registered through a global `bot({ command, description, category }, handler)` call in `lib/pluginLoader.js`.
- Default prefix `.` (configurable). Command mode public/private. Owner + sudo system.
- State lives in **JSON files under `data/`** by default (warnings, bans, welcome, quiz scores, per-session configs). Optional DB backends for the session only: SQLite / Postgres / MySQL / MongoDB / Supabase / Redis.
- Multi-language menus: EN, ES, PT, FR, HA (Hausa), HI.
- Deploy: Heroku / Railway / Render / Koyeb one-click, Docker, VPS.
- Repo is 18 MB. `git log` has **exactly one commit** ("Add files via upload") — no history to review.

## 2. What "section id stuff" means in Queen-Riam

There is **no literal `sectionId`** anywhere in Queen-Riam's code (searched the whole repo). What the user almost certainly means is the **menu-section / category system**. Plainly:

- Every plugin declares a `category` when it registers, e.g. `bot({ command: 'meme', description: '...', category: 'fun' }, handler)`.
- That category decides **which section of the `.help` menu the command appears under**. `plugins/help.js` has a fixed map (`CATEGORY_META`) and a fixed order (`CATEGORY_ORDER`):
  - `ai` 🤖 · `download` 📥 · `fun` 🎯 · `games` 🎮 · `group` 👥 · `general` 🌐 · `owner` 🔒 · `photo` 🎨 · `religion` ✝️ · `tools` 💻 · `text` 🔤 (plus `nsfw`, which is not in the help map)
- Current counts in the repo: group 31, owner 28, general 16, fun 14, tools 12, games 12, photo 8, download 8, ai 6, religion 3, text 1 (plus a few dynamic/utility ones).
- Two related knobs on the same registration: `menuCommands` (extra names shown in the menu for one command) and `hidden: true` (kept out of the menu). Event-style plugins register with `on: '<event>'` instead of a command.
- There is a second, different "section" idea in the same repo: **per-session data files**. Because Queen-Riam supports several linked numbers at once, its JSON state files are suffixed with the session number (`data/chatbot_<sid>.json`, `data/userGroupData_<session>.json`, `data/autoStatus_<sid>.json`). That is a session id, not a menu id.

### How it maps onto the Alphabolt bot

Alphabolt's bot has no category field at all. Its organisation today is:

| Queen-Riam | Alphabolt bot today |
|---|---|
| `category` string on each plugin | Nothing — grouping is by **folder**: `commands/public/`, `commands/group/members/`, `commands/group/admins/`, `commands/owner/` |
| `.help` renders sections from `CATEGORY_META` + `CATEGORY_ORDER` | `-help` renders buckets from `utils/commandLoader.js` `cmdToText()` (public / group / admin / owner), plus an AI "find a command" search (`-help <question>`) |
| `menugame` / `menugroup` equivalents | Hand-written sub-menus in `commands/public/subMenus.js` (`-menugame`, `-menugroup`), with the games list hard-coded |
| `hidden` flag | No equivalent — every loaded command shows in help |
| Per-session JSON files | Not needed — single number, state in MongoDB collections |

**Mapping if we adopt it:** add an optional `section` (or `category`) field to each Alphabolt command export (`{ cmd, desc, usage, handler, section }`), default it from the folder when missing, add a `SECTION_META` + `SECTION_ORDER` table in `help.js`, and render `-help` grouped by section instead of (or under) the folder buckets. The football stuff would get its own sections (e.g. `football`, `games`), which Queen-Riam has no equivalent for. Effort: **S (small)** for the menu change itself; **M** if every existing command is re-tagged by hand. No change to how commands run — it is display-only.

## 3. Queen-Riam catalog (what it has)

### 3.1 Plugin system (the headline feature)
- **Live install from a link:** `.plugin <gist-or-raw-js-url>` / `.install <url>` downloads a plugin into `eplugins/`, loads it immediately with no restart, and can auto-`npm install` packages declared in a `// @dependencies:` header. `.remove <name>`, `.reloadplugins`, `.plugin list`, confirm/cancel flow. Registry file `eplugins-registry.json`.
- **Self-update:** `.update` downloads the latest GitHub zip, extracts it, and replaces core files (session + plugins kept).
- **Button mode:** `.buttonmode` toggles interactive quick-reply buttons via the author's own npm package `kango-wa` (`sendButtons`, nativeFlowMessage). Quiz/trivia/pair use it when on, plain text when off.
- **Multi-language:** `.language` switches EN/ES/PT/FR/HA/HI at runtime; all user-facing strings go through `lib/lang.js`.
- **Multi-session:** several numbers can run in one process; per-session config files; `.pair <number>` generates a pairing code in-chat; `SESSION_ID` env accepts `RIAM~<base64>` or `Queen~<MEGA file id>`; pairing site `https://pair.officialkango.online`.
- **Health server:** `lib/healthServer.js` serves a small status page.

### 3.1a Session ID and pairing site — https://pair.officialkango.online (verified live 2026-12-07)
- This is Queen-Riam's pairing site, called **KANGO PAIR**. It is a control panel where you choose Deploy, then QR Code or Pairing Code, and link WhatsApp under Settings → Linked Devices. You enter your number with country code to get a pairing code.
- The bot then runs from a `SESSION_ID` value in one of two forms: `RIAM~<base64>` or `Queen~<MEGA file id>`. That value is the bot's WhatsApp login session.
- **Why this matters:** pairing through that site means the WhatsApp session material passes through the author's server, not your own machine. Whoever holds a session ID can act as that WhatsApp number. The site itself warns never to share a QR or pairing code.
- **Alphabolt's bot is different:** pairing happens on his own dashboard (`/api/pair`, QR or code), and the session lives in his own MongoDB on his own machine. Nothing goes through a third party.
- **Decision for the merge: do not use pair.officialkango.online, do not paste Alphabolt's session anywhere, and do not adopt Queen-Riam's session flow.** Keep Alphabolt's own pairing exactly as it is.

### 3.2 AI (6 commands, all through the author's servers — see §6)
- `.gpt` (claims gpt-4.5), `.gemini`, `.deepseek` → all call `https://all-in-1-ais.officialhectormanuel.workers.dev/`.
- `.imagine` / `.flux` / `.dalle` → image generation (worker-backed).
- `.veo3` → text-to-video via `https://text2video.officialhectormanuel.workers.dev`.
- `.suno` / `.aisong` → AI song via aisong.io, logging in with a temp-mail OTP (fragile by design).
- `.character` / `.crush` → AI personality analysis of a user.
- `.qa` / `.answer` → chatbot with model choice; `.chatbot` → auto-reply AI with on/off, DM/group mode, text/voice reply mode, conversation history (20 msgs, 30 min), system prompt. Backed by `chatadmin.org` API.
- No API key needed for any of these — the author's workers pay the bill. That is also the risk (§6).

### 3.3 Games (12 files)
- `.quiz` — general knowledge, 10 questions, solo, categories bible / geography / science / history / sports / entertainment, small local bank (`data/quizQuestions.js`, ~157 lines), button support.
- `.trivia` — OpenTDB API questions.
- `.ttt` / `.tictactoe` — 2-player tic-tac-toe in chat.
- `.wcg` — word-chain game (`lib/wordChain.js`, dictionary-checked, timer).
- `.hangman` — 5-word list only (`javascript, bot, hangman, whatsapp, nodejs`).
- `.guess` — number guessing. `.8ball`, `.dare`, `.truth`, `.ship`, `.compliment`, `.flirt`, `.insult`, `.stupid`, `.simp`, `.goodnight`.

### 3.4 Downloads (8 files)
- `.play` / `.song` / `.mp3` — yt-search + audio via `lib/media.js` (**obfuscated**, §6).
- `.video` / `.ytmp4`, `.ytplay` — YouTube video.
- `.tiktok`, `.twitter` / `.x`, `.facebook` / `.fb`, `.instagram` / `.ig` (ruhend-scraper), `.pinterest` / `.pin` (via obfuscated `lib/pinterestDownloader.js`), `.snapchat` / `.snap`, `.apkmirror` / `.apksearch`, `.github` / `.git` / `.repo` + `.repozip` (GitHub repo as zip), `.tgsearch` / `.tgsticker` (Telegram sticker search).
- `.vv` / `.vv2` — view-once message reveal (**obfuscated**).

### 3.5 Group management & protection (31 files — the biggest section)
- Anti: `.antilink`, `.antibadword`, `.antidelete` (**obfuscated**, 491 KB), `.antiedit` (via event handler), `.antigrouptag`, `.anticall`, plus `groupProtection.js` toggles: antispam (8 msgs / 10 s), anticontact, antiaudio, antiimage, antivideo, antisticker, antimedia, antibot, antivirus.
- Admin: `.kick`, `.promote`, `.demote`, `.mute` / `.unmute`, `.warn` / `.warnings` (3-strike file `data/warnings.json`), `.ban` / `.unban`, `.block` / `.unblock`, `.close` / `.open`, `.resetlink` / `.revoke`, `.tagall`, `.tag` (tag one), `.tagadmins`, `.groupinfo`, `.groupjid`, `.vcf` (export members as contacts), `.topmembers`, `.poll`, `.welcome` / `.setwelcome` / `.setgoodbye` / `.goodbye`, `.saveppgc` (save group pic), `.setpp` (set bot pic), `.getpp`, `.join`, `.leave`, `.move`, `.staff` / `.admins`.

### 3.6 Status / presence automation
- `.autoviewstatus`, `.autoreactstatus` (auto-react to statuses), `.autoread`, `.autotype` / `.autorecord`, `.alwaysonline`, `.poststatus` / `.pstatus` (post a status), `.gstatus`, `.statusmsg`, `.anticall` (reject calls).

### 3.7 Tools & fun (rest)
- Tools: `.screenshot` (renders a fake WhatsApp chat-bubble image with canvas), `.truecaller` / `.tc` (reverse phone lookup), `.translate`, `.tts`, `.transcribe` (**obfuscated**), `.removebg` (**obfuscated**), `.textfx`, `.font` / `.fonts`, `.attp`, `.emojimix`, `.blur`, `.wanted`, `.wasted`, `.wallpaper`, `.gif`, `.meme`, `.lyrics`, `.imdb`, `.news`, `.weather`, `.tomp3`, `.trim`, `.catbox` / `.cb` (upload to Catbox), `.save` / `.sendme` (save media), `.simage` (sticker → image), `.take` (rebrand sticker), `.enc` (**obfuscated**, encode/encrypt tool), `.ss` (web screenshot).
- Fun/religion: `.bible`, `.quran`, `.hymn`, `.joke`, `.quote`, `.fact`, `.ngl` (sends an NGL message — **username hard-coded to the author's `officialkango`**), `.wcg` (see games).
- Owner: `.sudo` (multi-sudo system), `.mode` (public/private), `.setprefix`, `.owner`, `.ownerinfo`, `.alive`, `.ping`, `.script` (repo link), `.reportbug`, `.newsletter` (broadcast), `.clearsession`, `.cleartmp`, `.clear`, `.delete` / `.del`, `.update`, `.reloadplugins`, `.plugin`.

### 3.8 What Queen-Riam does NOT have
- No football at all: no live scores, no news engine, no league tables, no goal videos, no bet predictions.
- No Nigeria/football quizzes, no word game with a real dictionary, no Who Am I, no Most Likely To, no love calculator beyond `.ship`.
- No contact saving, no dashboard, no admin web UI, no pairing web UI (pairing is a third-party site or in-chat code).
- No session self-heal, no watchdog, no message queue / send guard, no LID handling, no rank/XP system, no reminders, no command stats, no Telegram integration, no voice-note AI, no sticker/photo reading.
- No tests (its `test` script is literally `echo "Error: no test specified"`).

## 4. What Alphabolt's bot has that Queen-Riam lacks (must not lose)

| Area | Alphabolt-only capability |
|---|---|
| Football live | Live scores, top 5 leagues, Flashscore (30 s poll) + ESPN fallback, kickoff/goal/red/HT/FT/disallowed; per-goal **real video files** from Telegram channels (@Premierleague101, @NRTGOAL); FT highlights (official channels only); `-scores`, `-table`, `-highlights`, `-bet` predictions |
| Football news | Automated news engine v3: 11 publications + 18 journalists (Romano, Ornstein, Jacobs…), credibility scoring, dedup, Groq summaries, 20 categories, `-fnews`, `-toggle news` |
| Games | Football quiz (club pick, turn-by-turn, shared no-repeat decks, per-player difficulty, Mongo leaderboards), Nigeria quiz (100-Q bank, race + join modes, per-group no-repeat), word game (358,612-word local dictionary), Who Am I, Most Likely To, love calculator |
| AI chatbot "Bolt" | Groq `openai/gpt-oss-120b` + Pollinations fallback (own keys, not a stranger's worker); roast/clapback in character; reads stickers (Gemini vision) and photos; voice notes in/out (Google TTS + Groq Whisper); DM switch (`-dmchat`), group trigger rules (tag/reply/"bolt") |
| Contacts | Auto contact saving to Google Contacts as `Name (SPM)` for new DM senders |
| Ops | Admin dashboard (Vite/React: pairing, broadcast, groups, monitoring); session in **MongoDB** (survives restarts + machine swaps); session self-heal (Bad MAC key clearing); systemd watchdog (15-min checks, reinstalls units); message queue + send guard; LID→phone-number resolution; admin event notifications to Telegram; reminder scheduler; rank/XP + message counts + command stats |
| Stack | ESM + **Bun**, oxlint/oxfmt, pino logging, Redis optional cache, Railway template + Dockerfile, public GitHub repo with real history |
| Identity | Self-bot on Alphabolt's own number, prefix `-`, second owner number, moderators, per-group feature toggles (9 features: bot, bolt, boltvoice, img, autosticker, ranknotif, only91, livescore, news) |

## 5. Feature-by-feature: what Queen-Riam has that Alphabolt lacks

Effort scale: **S** < 1 day · **M** 1–3 days · **L** 3–7 days · **XL** 1–2 weeks. Effort means porting readable code into Alphabolt's ESM/Bun/Mongo architecture (CJS→ESM, JSON files→Mongo, prefix `-`, Alphabolt command format), not copy-paste. "Obfuscated" means the file cannot be audited and cannot be ported — it would have to be re-implemented.

| # | Queen-Riam feature | Alphabolt today | Port? | Effort | Notes |
|---|---|---|---|---|---|
| 1 | Live plugin install (`.plugin`/`.install` from Gist/raw URL, `.remove`, `.reloadplugins`, auto npm install) | None (deploy via git push) | **No — see §7** | XL + security review | Arbitrary remote code execution by design. Recommend a curated allowlist instead, or nothing. |
| 2 | Self-update (`.update` from GitHub zip) | Manual deploy | No | M | Conflicts with Alphabolt's "no production deploy without my word" rule. |
| 3 | Menu sections (`category` → `.help` sections) | Folder buckets only | **Yes** | S–M | The "section id stuff". Display-only; see §2. |
| 4 | Button mode (quick-reply buttons via `kango-wa`) | Text menus only | Maybe | M | Needs the `kango-wa` package (author's own npm). Buttons are nicer for quiz/games. |
| 5 | Multi-language menus (EN/ES/PT/FR/HA/HI) | English only (+ Pidgin roasts) | Low value | M | Hausa pack exists and Alphabolt's users are Nigerian, but the bot's audience is his groups, not the public. Park unless he asks. |
| 6 | Group protection: antilink, antibadword, antispam, anti-media/contact/audio/image/video/sticker/bot/virus | Only welcome/rules/warn/counts; no link/bad-word/spam guards | **Yes** | M | Readable (`antilink.js`, `antibadword.js`, `groupProtection.js`). High value for his football groups. |
| 7 | Anti-delete / anti-edit (resend deleted/edited msgs) | None | Maybe | L | `antidelete.js` is **obfuscated** — re-implement from scratch using a message store. Alphabolt's core has no getMessage store yet. |
| 8 | Anti-call (reject calls) | None | Yes | S | Small, readable. |
| 9 | Mute/unmute, close/open group, reset link, groupjid, vcf export, topmembers, tagadmins, groupinfo, poll, saveppgc, setpp, getpp | Partial (warn, kick, promote/demote, tagall, welcome, rules) | **Yes** | S–M | All readable, standard admin tools. |
| 10 | Sudo system + public/private mode + setprefix | MY_NUMBER + MODERATORS; fixed `-` prefix | Maybe | S–M | Sudo adds little over moderators. Mode/prefix are decisions, not code. Keep `-`. |
| 11 | Status automation: autoviewstatus, autoreactstatus, autoread, autotype/autorecord, alwaysonline, poststatus | None | **His call** | S–M | Easy to port, but the most ban-risky automation WhatsApp detects. Recommend off by default, his explicit opt-in per feature. |
| 12 | General-knowledge quiz (10 Q, 6 categories) + trivia (OpenTDB) | Football quiz + Nigeria quiz only | **Yes, renamed** | S–M | Must be renamed (`-gquiz`) — see §6 conflict. Bank is small (~157 lines); OpenTDB is free, no key. |
| 13 | Tic-tac-toe, word-chain game, hangman, guess, 8ball, dare/truth, ship, compliment/flirt/insult/stupid/simp | No equivalents | **Yes, pick** | S each | All readable. Hangman word list is only 5 words — needs a real list. Word-chain is the best of these (dictionary-checked, timed). |
| 14 | AI image gen (`.imagine`), AI video (`.veo3`), AI song (`.suno`) | AI tools exist on TimtixHub, not in the bot | Maybe | M–L | QR's versions run on the **author's workers** (or temp-mail OTP for Suno). Port only by replacing the backend with Alphabolt's own keys (Gemini image, Pollinations, etc.). Suno: skip, too fragile. Veo3: paid API, skip unless he pays. |
| 15 | AI chat via author's workers (`.gpt`, `.gemini`, `.deepseek`) | Bolt (Groq, own key) already better | No | — | Do not adopt. Bolt already does this with his own key and no third-party dependency. |
| 16 | Chatbot config (model choice, voice/text reply mode, DM/group mode) | Bolt has on/off + DM switch + voice | Partial | S | Borrow the *config surface* (voice reply toggle already exists as `boltvoice`); model choice is a small add. |
| 17 | Downloads: TikTok, Twitter/X, Facebook, Instagram, Pinterest, Snapchat, APK Mirror, GitHub zip, Telegram stickers | YouTube/IG/Twitter/Reddit via yt-dlp + snapsave (Twitter + lyrics keys currently broken) | **Re-implement, don't port** | L–XL | TikTok, Twitter, Facebook core, Pinterest downloader and `lib/media.js` are all **obfuscated**. Instagram (ruhend-scraper) and APK Mirror are readable. |
| 18 | View-once reveal (`.vv` / `.vv2`) | None | Maybe | M | Both files **obfuscated** — re-implement (Baileys can download view-once media; needs care with the "view once" flag). |
| 19 | Transcribe (voice → text) | Already in Bolt voice (Groq Whisper) but no standalone command | **Yes** | S | Expose existing Whisper path as `-transcribe`. QR's file is obfuscated; don't use it. |
| 20 | Remove background | Command exists, key invalid (403) | — | — | QR's `removebg.js` is **obfuscated** and its backend is unknown. Fix = a valid remove.bg key, not QR code. |
| 21 | Screenshot (fake WhatsApp chat-bubble image), truecaller lookup, textfx, fonts, attp, emojimix, blur, wanted/wasted, wallpaper, gif, meme, lyrics, imdb, bible/quran/hymn, news, weather, translate, tts, tomp3, trim, catbox upload, save media, simage, take | Most exist in some form; screenshot/truecaller/wanted/wasted/catbox do not | **Yes, pick** | S each | All readable. Truecaller needs its API/key verified before promising it. Screenshot is a fun one (canvas-rendered chat bubble). |
| 22 | Multi-session (several numbers, one process) | Single number by design | No | XL | Alphabolt's bot is a personal self-bot. Multi-session adds complexity and ban surface for no benefit. |
| 23 | NSFW (`.xnxx` + claimed 20 commands, owner-toggled) | None | **No** | — | Only implementation is **obfuscated** `xnxx.js`; no readable toggle/gating code exists in the repo. Recommend not porting. |
| 24 | NGL sender (`.ngl`) | None | No | — | Username hard-coded to the author's `officialkango`. Would message as/with the author's account if ported blindly. |
| 25 | Health/status web page | Full admin dashboard already | No | — | Dashboard already covers this and more. |
| 26 | DB backends for session (sqlite/postgres/mysql/mongo/supabase/redis) | MongoDB already | No | — | Alphabolt's Mongo session storage is the better setup and already works. |

## 6. Overlaps / conflicts (same name, different behaviour)

| Command | Queen-Riam | Alphabolt bot | Resolution |
|---|---|---|---|
| Prefix | `.` | `-` | **Keep `-`.** Everything Alphabolt's groups know is `-`. Changing prefix would break every group habit. |
| `.help` / `-help` | Category sections, static text | Folder buckets + AI "find a command" | Adopt QR's section rendering (§2), keep Alphabolt's AI find. |
| `.quiz` / `-quiz` | General knowledge, solo, 10 Q | **Football quiz**, group game, club pick, 20 Q each | **Do not overwrite.** Port QR's as `-gquiz` (general quiz) and keep `-quiz` football. |
| `.play` / `-song` | yt-search + obfuscated audio fetch | `-song`/`-play` via yt-dlp | Same name `-play` already an alias of `-song` in Alphabolt. No change; QR's audio path is obfuscated anyway. |
| `.sticker` / `-sticker` | webpmux + ffmpeg | wa-sticker-formatter | Same behaviour, different internals. Keep Alphabolt's. |
| `.tts` / `-say` | gTTS | google-tts-api | Same. Keep Alphabolt's. |
| `.chatbot` / `-bolt` | Config command (model, mode, voice/text) | `-bolt` chat + `-toggle bolt` + `-dmchat` | Different config models. Borrow QR's *options* (model pick, voice reply) into Bolt's toggles; do not replace Bolt. |
| `.mode` | public/private global mode | No global mode (self-bot) | Not applicable. Skip. |
| `.suno`, `.veo3`, `.imagine` | Author-worker backends | Nothing in-bot | Replace backend with own keys if wanted; do not keep worker URLs. |
| `.trivia` | OpenTDB | `-quiz` alias includes "trivia" | Alphabolt's `-quiz` already claims the alias `trivia`. Port QR trivia as `-gtrivia` or fold into `-gquiz`. |
| `.tictactoe` / `.ttt` | 2-player | None | No conflict; port as `-ttt`. |
| `.update` | Self-update from GitHub zip | Manual deploy | Conflicts with "no deploy without my word". Skip. |
| `.pair` | In-chat pairing code | Dashboard pairing | Dashboard pairing is better (no code in chat). Skip. |
| `.translate`, `.weather`, `.news`, `.joke`, `.fact`, `.quote`, `.meme`, `.lyrics`, `.attp`, `.emojimix`, `.font`, `.tomp3`, `.delete`, `.tagall`, `.warn`, `.promote`, `.demote`, `.block`, `.mute`, `.groupinfo`, `.resetlink`, `.close`, `.open`, `.welcome`, `.poll`, `.vcf`, `.alive`, `.ping`, `.owner`, `.dev`, `.donate`, `.rank`, `.remind`, `.calc`, `.reddit`, `.wiki`, `.dictionary`, `.horoscope`, `.advice`, `.gender`, `.ud`, `.summary`, `.steal`, `.hidetag`, `.broadcast`, `.roast`, `.jid`, `.toggle` | Same names as Alphabolt commands | Same names | Same *names*, mostly same *behaviour*. These are the "standard bot" overlap: no conflict to resolve, just don't duplicate. Where both exist, Alphabolt's version stays. |

## 7. Recommended approach: port features INTO the Alphabolt bot (do not adopt Queen-Riam as the base)

**Do not switch the bot to Queen-Riam's codebase.** Reasons, in order:

1. **The core is unauditable.** `index.js` (1.3 MB, 8 lines), `main.js` (1.23 MB, 0 lines) and 13 more files (`lib/media.js`, `lib/pinterestDownloader.js`, `lib/reddit.js`, `lib/status.js`, `plugins/antidelete.js`, `enc.js`, `removebg.js`, `tiktok.js`, `transcribe.js`, `twitter.js`, `vv.js`, `vv2.js`, `xnxx.js`) are js-confuser-obfuscated. The message handler itself — the code that sees every message and holds the session — cannot be read. Running it on Alphabolt's number would mean trusting an unreadable blob with his WhatsApp session.
2. **Wrong stack.** Queen-Riam is CommonJS on Node 20; Alphabolt's bot is ESM on Bun with MongoDB, a React dashboard, a watchdog, session self-heal and LID handling. A rebase would throw away a year of fixes (Bad MAC self-heal, LID→PN fix, session-in-Mongo surviving machine swaps) and reintroduce solved problems.
3. **Older Baileys.** Queen-Riam pins rc13; Alphabolt is on rc14.
4. **Third-party dependencies on the author's infrastructure:** AI workers (`officialhectormanuel.workers.dev`), pairing site (`pair.officialkango.online`), `kango-wa` npm package, `chatadmin.org` API. If the author turns any of those off, those features die — and session material would have passed through his pairing site.
5. **Credential hygiene in the repo:** a real `.env` file is **tracked in git** (checked with `git ls-files`; contents not opened), and `plugins/chatbot.js` contains a hard-coded Firebase API key in plain text. Do not reuse either.
6. **Single-commit repo, no history, no tests.** Nothing to `git blame`; nothing verifies behaviour.
7. **The most attractive parts are the obfuscated ones.** TikTok/Twitter/Facebook download core, anti-delete, view-once reveal, removebg and transcribe cannot be ported — only re-implemented.

**Porting order (recommended):**

- **Phase 1 — quick wins, readable, low risk (1–2 weeks of spare-time work):** menu sections (§2); group protection (antilink, antibadword, antispam, anti-media toggles); admin tools (mute/unmute, close/open, resetlink, vcf, topmembers, tagadmins, groupinfo, poll, getpp/saveppgc/setpp); anti-call; general quiz as `-gquiz` + trivia; tic-tac-toe, word-chain, guess, 8ball, dare/truth; `-transcribe` (expose existing Whisper); screenshot, wanted/wasted, fonts/textfx/emojimix, catbox upload.
- **Phase 2 — medium (needs backend decisions):** button mode for quiz/games; anti-delete/anti-edit re-implemented with a message store; AI image gen via Alphabolt's own Gemini key (not the author's worker); view-once reveal re-implemented; chatbot model-choice option for Bolt.
- **Phase 3 — only if he asks:** status automation (ban risk — his explicit opt-in per feature); multi-language menus; plugin-install system (only as a curated allowlist, never open Gist URLs); Suno/Veo3 (paid/fragile — skip by default).
- **Never:** NSFW, NGL (hard-coded author account), self-update, multi-session, adopting QR's session/pairing flow, running QR's obfuscated core.

## 8. Risks

| Risk | Detail |
|---|---|
| Ban risk (higher) | Queen-Riam's status automation (auto-view, auto-react, auto-read, auto-type, always-online) and anti-delete are exactly the behaviours WhatsApp flags fastest. Alphabolt already accepted the ban risk for his own number ("that is my cross to bare"), but these add risk on top. Keep them off unless he explicitly opts in. |
| Session theft (if QR base were adopted) | Obfuscated core + third-party pairing site + author's workers = session material outside his control. Mitigation: don't adopt the base; port readable plugins only. |
| Remote code execution | `.plugin`/`.install` downloads and runs arbitrary JS from any URL, and auto-installs npm packages. Owner-only, but one compromised gist = full bot takeover. Mitigation: don't port it, or port as an allowlist of URLs he approves. |
| Dependency on the author | AI commands, pairing, buttons (`kango-wa`) all route through the author's domains/packages. If he abandons them, features break silently. Mitigation: replace backends with Alphabolt's own keys (Groq/Gemini) when porting. |
| Baileys version drift | QR rc13 vs Alphabolt rc14. Ported plugins use only stable Baileys calls (`sock.sendMessage`, `downloadMediaMessage`), so this is low risk, but verify each port against rc14. |
| State model mismatch | QR stores state in JSON files (lost on machine swap — the exact failure Alphabolt's watchdog/Mongo setup was built to survive). Every ported feature must store state in MongoDB collections, not `data/*.json`. |
| Prefix collision | QR uses `.`, Alphabolt `-`. Ported commands must register under `-` and avoid the name clashes in §6. |
| NSFW / ToS | The NSFW plugin is obfuscated and its gating is unverifiable; porn in groups also risks group reports and bans. Recommend leaving it out. |
| Suno fragility | Temp-mail OTP login to a third-party Suno frontend; breaks whenever they change their flow. Not worth porting. |
| No tests upstream | Queen-Riam has no test suite. Every ported feature needs a smoke test in Alphabolt's repo before it goes live (same rule as all bot work: test in a group, then push). |

## 9. What needs Alphabolt's keys, accounts, or decisions

**Decisions (his call, no code until he answers):**
1. Go ahead with porting at all? (Recommended: yes, Phase 1 only to start.)
2. Menu sections — adopt the `category` system? (Recommend: yes.)
3. Prefix stays `-`? (Recommend: yes. Confirm.)
4. Status automation (auto-view status, auto-react, auto-read, always-online) — on or off? (Recommend: off by default; opt in per feature if he wants it.)
5. NSFW — in or out? (Recommend: out.)
6. Plugin install from links — in or out? (Recommend: out; curated allowlist only if he insists.)
7. Keep `-quiz` as football and add `-gquiz` for general knowledge? (Recommend: yes.)
8. AI image/video in the bot — use his own Gemini key (already exists) instead of the author's worker? Veo3/Suno are paid/fragile — skip unless he says otherwise.
9. Multi-language menus — worth it? (Recommend: skip for now.)

**Keys / accounts (only if the matching feature is approved):**
- None strictly new for Phase 1 — most Phase 1 features use free public APIs (OpenTDB, etc.) or no API at all.
- Truecaller: verify what `truecaller.js` needs (API key / account) before promising it.
- GIPHY key (optional, only if the `.gif` command needs it; Alphabolt already has a meme/gif path).
- AI image gen: his existing Gemini key covers it; no new key needed.
- No new accounts, no new paid services, no pairing-site account. Do **not** create an account on `pair.officialkango.online` and do **not** paste his session anywhere.

## 10. Bottom line

Queen-Riam is a big, friendly, general-purpose bot with 155 plugins, a live plugin installer, menu sections, group protection, status automation and a lot of small games and tools. Alphabolt's bot is narrower but deeper where it matters to him: football (live scores, news, goal videos), his own games (football quiz, Nigeria quiz, word game), Bolt AI on his own keys, contact saving, and an ops setup (Mongo session, dashboard, watchdog, self-heal) that survives the machine swaps that kept killing it.

The right merge is **take the readable parts, leave the base**: port the menu-section system, group protection, admin tools, a few games and tools into Alphabolt's bot, re-implement the downloaders and anti-delete from scratch instead of trusting obfuscated files, and leave NSFW, the plugin installer, the author's AI workers, and Queen-Riam's session/pairing flow behind.
