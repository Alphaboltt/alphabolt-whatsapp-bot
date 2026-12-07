# Stage 5 — Missing automation, group management, AI features, multi-language

Status: built and tested locally. Not pushed, not live. Goes live at the next
bot restart, which must not be forced (live session keys are still rebuilding
after the 2026-12-07 test wipe).

## Counts

- 151 command files, 279 distinct command/alias keys, 0 duplicates
  (was 119 files / 244 keys before Stage 5; +32 files, +35 keys).
- Full test suite: 251 pass, 0 fail, 5,480 expect() calls, 9 files (`bun test`).
- Every changed/created JS file passes `bun build --target bun`.

## 1. Multi-language system (Worker A)

- `utils/i18n.js`: `t(key, lang, vars, fallback)`, `getLang(chatJid, senderJid)`,
  `setLang(scope, id, code)`, `SUPPORTED_LANGS` (en, ha, fr, es, pt, hi).
  Lookup falls back language → English → fallback/key, never throws.
  Language is stored per group (`Groups.lang`) and per user (`Members.lang`),
  English default, 5-minute in-memory cache, fail-open.
- `lang/en.json`, `lang/ha.json`, `lang/fr.json`, `lang/es.json`,
  `lang/pt.json`, `lang/hi.json`: core surface (`common.*`, `menu.*`,
  `help.*`, `language.*`, `toggle.*`). Help headings and dispatcher common
  replies are wired through `t()`; every other command's strings are not
  translated in this stage.
- `-language` / `-lang` (public, in-handler role checks): lists the six
  languages and the current one; sets the group language (group admins /
  moderators / owner) or your own language in DM.
- New strings use keys under `stage5.<area>.<key>` and ship in
  `lang/stage5-<area>.translations.json` manifests, auto-loaded at import.
  Non-English translations are agent-written, not native-speaker reviewed.
- Design doc: `LANGUAGE-SYSTEM.md`.
- Tests: `tests/i18n.test.js` (35 tests).

## 2. Group management (Worker B)

- `-setgoodbye` (group admins): set/clear goodbye text; sent on leave/remove
  with an @mention of the leaver (`core/groupEvent.js`).
- `-groupinfo` (group admins): name, description, member/admin counts,
  creation date, invite link.
- `-resetlink` (group admins): revoke and regenerate the group invite link.
- `-move` (group admins): move a member to another group by invite link or
  JID; the bot must be admin in both groups.
- Anti-delete: `-toggle antidelete` (per group, OFF by default). Deleted
  messages are re-posted into the SAME group only, from an in-memory cache
  (max 100 messages, 10-minute TTL, never persisted). Media bytes are never
  cached; media deletes get a short note. Nothing is forwarded to DM or
  another group.
- View-once reveal was NOT built: it defeats a sender privacy control and
  invites bans (audit section 12c). Documented here, not hidden.

## 3. Automation (Worker B)

All bot-wide, owner-only, OFF by default, stored in
`Settings {_id:"automation"}`:

- `-auto` lists and sets: `autoread`, `typing`, `record`, `online`,
  `statusreact`, `statusreply`. Reaction emoji and reply text are settable.
- `-poststatus <text>` (owner): post a text status; reply to an image to
  post it as an image status.
- Auto-read marks incoming messages read; typing/record send composing /
  recording presence on non-command messages; always-online sends
  `available` presence on connect and every 30 s; status react/reply only
  act on statuses from known senders, never strangers.
- `-sudo add|remove|list <number>` (owner): MongoDB-backed sudo list in
  `Settings {_id:"sudo"}`; sudo users pass the owner gate (`utils/roles.js`).
- `-newsletter <text>` (owner): DM the text to owner numbers + sudo users.
- `-mode public|private` (owner): private mode lets only owner/sudo run
  commands; everyone else gets one short refusal.
- `-setprefix <char>` (owner): runtime prefix stored in
  `Settings {_id:"botPrefix"}`; one printable non-alphanumeric, non-space
  character; env `PREFIX` remains the fallback; default stays `-`.

## 4. AI, downloads, games, utility (Worker C)

- `-aiprov <gemini|groq|auto>` (public bucket, in-handler role checks:
  group admins set the group provider, owner sets the global default in DM).
  `utils/chat.js` `askLLM` takes `{ provider }`; `auto` is Gemini, then
  Groq, then Pollinations. Bolt reads the setting per chat. GPT/DeepSeek
  need API keys Alphabolt has not provided, so they are not added. Note:
  the brief defined `auto` as Gemini-first; the old code tried Groq first.
  The brief's order is now the code.
- `-imagine <prompt>` (members): Pollinations image API, 1024x1024, nologo,
  prompt capped at 200 chars.
- Downloads via `utils/ytdlp.js` (allowlist extended only with the exact
  hosts below; same 30-min / 60 MB limits as `-yt`): `-fb`, `-tiktok`,
  `-pinterest` (refuses plainly when a pin has no video).
- `-screenshot <url>` (members): thum.io fullpage; two-layer SSRF guard
  (syntactic check + DNS-level `assertPublicUrl`).
- `-github <owner/repo>` (members): public GitHub API info card + codeload
  zip link; the zip itself is never downloaded.
- Games, local banks only: `-hangman` (200 words, 6 wrong guesses, plain-
  message letter guesses), `-8ball` (alias `8b`), `-dare`, `-truth`,
  `-ship` (alias `shipit`, deterministic FNV-1a hash), `-insult`,
  `-compliment` (light only, no slurs), `-font <bold|italic|mono|script>`
  (alias `fancy`, pure Unicode mapping).
- Utility: `-imdb`, `-bible` (bible-api.com), `-quran` (alquran.cloud,
  Asad English translation), `-setpp` (owner, reply to an image),
  `-getpp` (tag/reply), `-wallpaper` (Bing scrape path), `-catbox`
  (reply to media, catbox.moe free API, 50 MB cap).
- Not built, with reasons: `-apk` (no reliable keyless source), `-hymn`
  (no reliable free API), `-truecaller` (needs a key/account, plus
  privacy), `-emojimix` (no reliable no-key path found).
- `-wallpaper` does not check the `isImgOn` group setting that `-img` uses;
  it works in every group as-is.

## i18n manifests

- `lang/stage5-groups.translations.json`: 60 keys x 6 languages.
- `lang/stage5-features.translations.json`: 70 framework keys x 6
  languages; 128 game/content-bank keys English-only by design (they fall
  back to English, like existing quiz/game content).

## What still needs Alphabolt

1. Push approval (bot repo, `main`, via push-files) — paths listed in the
   coordinator's report; includes all files below plus the count update in
   `tests/commandLoader.test.js`.
2. Live tests after the next restart (do not force it): `-language ha` then
   `-help`; `-setgoodbye`, `-groupinfo`, `-resetlink`, `-move`;
   `-toggle antidelete` in a test group; `-auto` switches; `-poststatus`;
   `-sudo`, `-newsletter`, `-mode`, `-setprefix`; `-aiprov gemini` then ask
   Bolt something; `-imagine`, `-fb` / `-tiktok` / `-pinterest` on real
   links; `-screenshot`, `-github`, `-hangman` in a group; `-setpp`
   (changes the bot's own picture); `-getpp`, `-catbox`, `-wallpaper`.
3. Decisions for the skipped items (APK source, hymn source, Truecaller key,
   GPT/DeepSeek keys) only if he wants them.

## Files changed/created (Stage 5)

- i18n: `utils/i18n.js`, `lang/en.json`, `lang/ha.json`, `lang/fr.json`,
  `lang/es.json`, `lang/pt.json`, `lang/hi.json`,
  `commands/public/language.js`, `LANGUAGE-SYSTEM.md`,
  `tests/i18n.test.js`.
- Groups/automation: `commands/group/admins/setgoodbye.js`,
  `commands/group/admins/groupinfo.js`,
  `commands/group/admins/resetlink.js`, `commands/group/admins/move.js`,
  `commands/owner/automation.js`, `commands/owner/poststatus.js`,
  `commands/owner/sudo.js`, `commands/owner/newsletter.js`,
  `commands/owner/mode.js`, `commands/owner/setprefix.js`,
  `features/antiDelete.js`, `features/automation.js`,
  `lang/stage5-groups.translations.json`, `tests/stage5Groups.test.js`.
- Features: `utils/aiProvider.js`, `utils/socialDownload.js`,
  `commands/public/aiprov.js`, `commands/owner/setpp.js`,
  `commands/group/members/imagine.js`, `fb.js`, `tiktok.js`,
  `pinterest.js`, `screenshot.js`, `github.js`, `hangman.js`,
  `eightball.js`, `dare.js`, `truth.js`, `ship.js`, `insult.js`,
  `compliment.js`, `font.js`, `imdb.js`, `bible.js`, `quran.js`,
  `getpp.js`, `wallpaper.js`, `catbox.js`, `features/hangman.js`,
  `lang/stage5-features.translations.json`, `tests/stage5Features.test.js`.
- Changed core/shared: `core/messages.js` (language hook, private-mode gate,
  runtime prefix, sudo gate), `core/events.js` (anti-delete, automation,
  hangman hooks), `core/groupEvent.js` (goodbye),
  `core/connectionUpdate.js` (always-online wiring),
  `commands/owner/toggle.js` (antidelete), `commands/public/help.js`
  (translated headings), `commands/public/chatbot.js` (provider wiring),
  `utils/chat.js` (provider param), `utils/ytdlp.js` (host allowlist),
  `utils/roles.js` (sudo), `db/groupData.js` (goodbye + antidelete fields),
  `tests/commandLoader.test.js` (counts: 151 files, 279 keys).
