# Alphabolt WhatsApp Bot: User Guide

This is the guide for anyone running their own copy of the Alphabolt
WhatsApp bot: installing it, pairing a number, using the commands,
changing settings, and fixing the common problems. Plain English
throughout.

The bot runs on your own WhatsApp number. It answers commands in chats
and groups, plays group games, posts football news and live scores,
saves new contacts, downloads media, and gives you a web dashboard to
manage it all.

For the full list of commands at any time, send `-help` to the bot, or
open the dashboard Health page, which shows live command counts. This
guide lists the main commands only, so it does not go stale when new
commands are added.

## Where to read more

This guide is the short version. Each topic below has a longer guide
in this repo. Read the longer guide when you need the full detail.

- [SESSION-GUIDE.md](../SESSION-GUIDE.md): pairing, SESSION_ID, close
  codes, and session recovery.
- [DEPLOYMENT.md](../DEPLOYMENT.md): every supported host, every
  environment variable, and session storage rules.
- [PLUGIN-SYSTEM.md](../PLUGIN-SYSTEM.md): plugins, trusted sources,
  install, remove, and reload.
- [LANGUAGE-SYSTEM.md](../LANGUAGE-SYSTEM.md): the six languages and how
  language is resolved per group and per user.
- [DATABASE-AND-SESSION-STORAGE.md](../DATABASE-AND-SESSION-STORAGE.md):
  backups, guarded restore, database health, and the session stores.
- [DASHBOARD.md](../DASHBOARD.md): the dashboard panels and endpoints.

## 1. Installing the bot

### What you need

Every deployment needs the same four things, wherever it runs. Full
detail is in [DEPLOYMENT.md](../DEPLOYMENT.md).

1. **Bun 1.1 or newer.** The bot runs on Bun. It also starts under
   Node.js 22 or newer, but with limits: under Node.js the football
   news links stay long instead of short, because the link shortener
   uses `Bun.spawn`. Use Bun unless the host cannot provide it.
2. **MongoDB.** The WhatsApp login, groups, members, and stats all
   live in one database called `MyBotDataDB`. A free MongoDB Atlas
   cluster is enough. The bot will not start without MongoDB, even
   if you store the WhatsApp login in files, because groups, members,
   stats, and dashboard logins live there.
3. **ffmpeg and yt-dlp.** Needed for media and YouTube downloads.
4. **A host that stays awake.** The bot holds one long-lived WhatsApp
   connection. If the host puts the app to sleep, WhatsApp
   disconnects. Use an always-on plan or a small VPS for real use.

### Quick start on your own machine or VPS

```sh
git clone https://github.com/WealthFinanceT/alphabolt-whatsapp-bot.git
cd alphabolt-whatsapp-bot
cp .env.example .env   # fill in your values, see below
bun install
```

Download the word game dictionary, or the word game will not work:

```sh
curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
```

Start the bot:

```sh
bun index.js
```

In production the start command is `bun --smol index.js`. The
`--smol` flag only trims memory use. It does not change behaviour.

### The settings file

Copy `.env.example` to `.env` and fill it in. Never commit a filled
in `.env` to git. The required values are:

| Variable | What it is |
|---|---|
| `MONGODB_KEY` | Your MongoDB connection string. |
| `MY_NUMBER` | Your owner number, country code plus digits, no plus sign. More than one number is allowed, comma separated. |
| `BOT_NUMBER` | The number the bot runs on, same format. |
| `PREFIX` | The command prefix. Default `-`. Every command in this guide uses `-`. |
| `ADMIN_PASSWORD` | The dashboard password. You need it to log in to the dashboard and to pair your number. |

Optional but recommended: `GROQ_API_KEY`, a free Groq key for the AI
chatbot. Without it the bot falls back to a free public endpoint that
only handles short replies. Every other variable is listed with a
comment in `.env.example` and in [DEPLOYMENT.md](../DEPLOYMENT.md).

Two values deserve special care:

- `SESSION_SECRET` signs dashboard logins. Leave it blank locally
  and the bot generates one and saves it to `data/.session-secret`.
  On a host with an ephemeral filesystem, set it explicitly, or
  dashboard logins reset on every redeploy.
- `SESSION_ID` is one time only. See section 3 below. Remove it
  right after the first successful start.

### Other ways to deploy

You do not have to run the bot on your own machine. The supported
hosts are Render, Heroku, Koyeb, Railway (for other deployers, not
Alphabolt), a VPS with Docker, a VPS with systemd or pm2, and the
Bot Hosting and Katabump panels. Each one has a section in
[DEPLOYMENT.md](../DEPLOYMENT.md), including its limits. Two limits
matter most:

- **Render free tier:** free web services spin down when idle, and a
  sleeping service drops the WhatsApp connection. Use a paid
  instance that does not sleep for real use.
- **Vercel cannot run the bot.** Vercel runs short lived serverless
  functions. The bot needs one long lived process holding a
  persistent WhatsApp socket. Only the static website is hosted on
  Vercel. Do not try to deploy the bot there.

## 2. Pairing your number

Pairing links your WhatsApp number to the bot. You pair once. After
that the session is stored (in MongoDB by default) and survives
restarts and redeploys.

### Pair from your own dashboard (the normal way)

1. Open your deployed app URL and log in to the dashboard with your
   `ADMIN_PASSWORD`. The dashboard is at `/admin` on your app URL,
   for example `http://localhost:8000/admin` when running locally.
2. Pair your number, either way:
   - **QR code:** your QR code appears on the QR page of the
     dashboard. Scan it with WhatsApp: Settings, then Linked
     Devices, then Link a Device.
   - **Number code:** in the pairing section of that same dashboard,
     enter your WhatsApp number (country code plus digits). A code
     appears on screen. On your phone, go to WhatsApp, Settings,
     Linked Devices, Link a Device, Link with phone number instead,
     then enter the code.
3. Done. Send `-help` to the bot to test.

### Pair with a pairing code from the pair page

The pair page gives you a pairing code or a QR code, and then a
session ID. Use it when you are setting up a deployment that cannot
pair from its own dashboard, or when you need a SESSION_ID to move a
login. Full steps are in [SESSION-GUIDE.md](../SESSION-GUIDE.md).

1. Open the pair page and enter your WhatsApp number with the country
   code, digits only, no plus sign and no spaces.
2. Tap Get pairing code. An 8 character code appears, and a 10 minute
   countdown starts.
3. On your phone, open WhatsApp, go to Settings, then Linked Devices.
4. Tap Link a Device, then Link with phone number instead.
5. Type in the code. Keep the pair page open until it says connected.
6. Your session ID appears. It is shown once only. Copy it now, or
   tap Download session.txt. After this the server deletes it and
   cannot show it again. If you close the page without saving it,
   pair again for a fresh one.

To pair with a QR code instead, use the QR code tab on the same page
and scan it from WhatsApp, Settings, Linked Devices, Link a Device.
If the QR code does not load, use the pairing code tab.

### Safety rules for pairing

- Never share your pairing code or your session ID with anyone.
  Anyone holding the session ID can act as your WhatsApp number.
  Alphabolt will never ask you for it.
- Pair from your own deployment's dashboard where you can. Your
  session belongs to you and your deployment.
- A pairing code expires in 10 minutes. If it runs out, request a
  fresh code and start from step 1.

## 3. Moving a login with SESSION_ID

A SESSION_ID is a packed copy of a WhatsApp login, starting with
`ALPHABOLT~`. It is how you move a working login to another host or
another session store without pairing again.

### Getting a SESSION_ID

- From the pair page, after a fresh pairing, as in section 2 above.
- From the dashboard of a deployment that already has a working
  login: Health page, Get Session ID. Exporting never changes or
  clears the session on the bot it came from.

### Using a SESSION_ID

1. On the new deployment, add this environment variable, pasting the
   full value:

   `SESSION_ID=ALPHABOLT~...`

2. Start the bot. On its first start it reads SESSION_ID, checks
   that it is a valid registered session, and saves it into its own
   store. After that the bot no longer needs the variable.
3. Remove SESSION_ID from your deployment settings after that first
   successful start. Anyone holding that value can act as your
   WhatsApp number, so do not leave it lying around, and never share
   it with anyone.

The import only runs when the new store is empty, so it can never
overwrite a working login. The bot refuses a bad SESSION_ID instead
of crashing. If the value is not an `ALPHABOLT~` string, is
malformed, is for the wrong version, or is not a registered session,
the bot logs a clear line, leaves whatever session it already has
untouched, and carries on so you can pair normally.

A session belongs to one device identity. Never mix keys from
different devices, and never paste a session from another number.
An old session ID from a revoked login will be refused on startup,
and the bot will wait for a normal pairing instead.

### Session storage: MongoDB or files

The WhatsApp login lives in one of two stores, picked once per
deployment with `SESSION_STORE`. Full detail is in
[DATABASE-AND-SESSION-STORAGE.md](../DATABASE-AND-SESSION-STORAGE.md)
and [DEPLOYMENT.md](../DEPLOYMENT.md).

- `mongodb` (default, `SESSION_STORE` unset or `mongodb`). The login
  lives in the `MyBotDataDB` database, `AuthState` collection. It
  survives restarts, redeploys, and machine replacements, because
  the database is separate from the app. This is the tested path.
  Note the dashboard split: session export (Get Session ID) only
  works on the MongoDB store and answers 501 on a file store bot,
  while Clear Auth and Logout Bot work through the configured store
  on both. See [DASHBOARD.md](../DASHBOARD.md).
- `file` (`SESSION_STORE=file`). The login lives in files under
  `SESSION_STORE_PATH` (default `data/session/`), one file per key.
  Use it only where the directory sits on a disk that survives
  restarts and redeploys. Keep it out of git and out of any backup
  other people can read. MongoDB is still required: the file store
  only moves the WhatsApp login keys out of MongoDB, it does not
  remove the database.

Do not switch stores without migrating the session. The new store
starts empty and the bot waits for a pairing. To move between
stores, export a SESSION_ID from the old deployment, set
`SESSION_STORE` and `SESSION_ID` on the new one, start it once,
then remove `SESSION_ID`.

## 4. Commands

Every command starts with your prefix, `-` by default. Send `-help`
in any chat for the full list, grouped by section. Send `-help
<command>` for detail on one command, for example `-help quiz`.

The sections below match the `-help` menu. Only the main commands
are listed here. The full list lives in the bot itself, so this
guide cannot go out of date when a command is added.

### General

Commands anyone can use in a chat or a group.

- `-help` (alias `-menu`): the full command list, grouped by
  section. `-help <command>` shows detail for one command.
- `-alive` (aliases `-a`, `-ping`): checks the bot is up.
- `-sticker` (alias `-s`): turn an image or video into a sticker.
  Send it with the image or video, or reply to one.
- `-audiosticker` (aliases `-as`, `-soundsticker`): stickers with
  sound, from a video.
- `-steal`: rebrand a sticker with your own pack name.
- `-attp`: animated text stickers.
- `-rank` (aliases `-level`, `-xp`): your rank and XP in the group.
- `-mycount` (alias `-total`): your message count in the group.
- `-remind` (alias `-reminder`): set a reminder.
- `-translate` (alias `-tr`): translate text.
- `-tts` (alias `-say`): text to speech.
- `-transcribe` (aliases `-totext`, `-voicetotext`): turn a voice
  note into text.
- `-weather` (alias `-w`): weather for a place.
- `-wiki` (alias `-wikipedia`): look something up on Wikipedia.
- `-lyric` (alias `-l`): song lyrics.
- `-joke`, `-fact`, `-quote`, `-advice`, `-compliment`, `-insult`,
  `-truth`, `-dare`: quick fun replies.
- `-meme`: a meme.
- `-dictionary` (alias `-dict`): word meanings.
- `-calc` (alias `-calculate`): a calculator.
- `-language` (alias `-lang`): see section 6.
- `-donate` (alias `-donation`): support link for the bot.
- `-dev` (alias `-developer`): about the bot and its author.

### Group

Commands for group members. Group admin commands are in the Admin
section below.

- `-rules`: the group rules, set with `-setrules`.
- `-groupinfo`: information about the group.
- `-count`: message counts in the group.
- `-topmembers` (aliases `-topmember`, `-top`): the most active
  members.
- `-getwarn`: your warnings in the group.
- `-getpp`: a member's profile picture.
- `-poll`: start a poll.
- `-ship` (alias `-shipit`): ship two members, for fun.
- `-love` (alias `-couple`): love calculator for two people.
- `-mostlikely` (alias `-mlt`): most likely to game.
- `-wordchain` (aliases `-wcg`, `-chain`): word chain game.
- `-summary` (aliases `-summarise`, `-summarize`): a summary of
  recent chat.

### Games

Group games. Each game has its own help: `-quiz help`,
`-wordgame help`, and similar.

- `-quiz` (aliases `-footballquiz`, `-trivia`): football quiz.
  Players join, pick the club they support, then take turns. Use
  `-quiz join` to play and `-quiz top` for the leaderboard.
- `-wordgame` (aliases `-words`, `-lettergame`): word game. The bot
  gives a random letter, you answer with a real word starting with
  it. Minimum length starts at 3 letters and rises every 3 rounds;
  longer word = more points, longest word of the game gets a bonus.
  Last one standing wins.
- `-naijaquiz` (aliases `-nigeriaquiz`, `-naija`): Nigeria quiz,
  with political, food, cultural, and random questions.
- `-gquiz` (aliases `-gq`, `-generalquiz`): general knowledge quiz.
- `-hangman`: hangman.
- `-whoami` (alias `-guesswho`): who am I game.
- `-tictactoe` (alias `-ttt`): tic tac toe.
- `-bet` (aliases `-predict`, `-prediction`, `-props`, `-players`):
  football bet predictions, for fun.

### Football

Live football, news, and tables.

- `-scores` (aliases `-livescore`, `-livescores`): today's matches
  and live scores for all 8 leagues (EPL, La Liga, Serie A,
  Bundesliga, Ligue 1, Champions League, Europa League, Saudi Pro
  League).
- `-fixtures` (alias `-fixture`): upcoming fixtures, next 3 days for
  all 8 leagues, or `-fixtures epl` for one league (next 7 days).
- `-fnews` (aliases `-footballnews`, `-footynews`): the latest
  football news.
- `-news` (aliases `-categories`, `-cate`): news by category.
- `-highlights` (aliases `-highlight`, `-goalvideo`,
  `-goalvideos`): goal videos and full time highlights from official
  club and league channels only.
- `-table` (aliases `-standings`, `-league`, `-epl`, `-laliga`,
  `-seriea`, `-bundesliga`, `-ligue1`): league tables.

### AI

- `-bolt` (aliases `-ai`, `-gemini`): chat with Bolt, the AI
  assistant. In groups Bolt replies only when tagged, replied to,
  or when the message starts with "bolt". In DMs the chatbot is
  controlled separately with `-dmchat` (owner only, see section 5).
- `-imagine`: generate an image from a text prompt.
- `-aiprov`: see which AI provider is answering.

### Media and downloads

- `-yta`: download audio from YouTube.
- `-yt` (aliases `-ytv`, `-vs`): download video from YouTube.
- `-song` (alias `-play`): search and download a song.
- `-tiktok`: download a TikTok video.
- `-insta` (alias `-i`): download from Instagram.
- `-twitter` (aliases `-tw`, `-x`): download from Twitter/X.
- `-fb`: download from Facebook.
- `-reddit`: download from Reddit.
- `-image` (alias `-toimg`): image search and download.
- `-pinterest`: Pinterest images.
- `-wallpaper`: wallpapers.
- `-screenshot`: a screenshot of a web page.
- `-togif` (alias `-gif`): turn a video into a GIF.
- `-mp3` (aliases `-mp4audio`, `-tomp3`): convert video to audio.
- `-removebg` (alias `-bg`): remove the background from an image.
  Needs a remove.bg key.
- `-catbox`: upload media and get a share link.

### Tools

- `-search` (alias `-gs`): web search.
- `-googleSearch`: Google search.
- `-github`: search GitHub.
- `-imdb`: film and TV lookup.
- `-horo` (alias `-horoscope`): horoscope.
- `-bible`, `-quran`: verse lookup.
- `-font` (alias `-fancy`): fancy text styles.
- `-gender`: guess gender from a name.
- `-ud` (alias `-urban`): Urban Dictionary lookup.
- `-epicgames` (aliases `-epic`, `-freegames`): free games on Epic.
- `-delete` (aliases `-d`, `-dd`): delete the bot's own message.

### Admin (group admins)

These work in groups and need group admin rights. The bot also needs
to be a group admin for actions like adding, removing, or promoting
members.

- `-admin`: admin help.
- `-add`, `-remove` (aliases `-kick`, `-ban`), `-promote`,
  `-demote`: manage members. Note: `-remove` removes a member.
  Removing a plugin is a different command, `-removeplugin`
  (see section 7).
- `-tagall`: tag everyone in the group.
- `-mute` (alias `-unmute`): mute or unmute the group.
- `-close` (alias `-open`): close or open the group to admin only
  messages.
- `-pin` (alias `-unpin`): pin or unpin a message.
- `-warn` (alias `-unwarn`): warn a member.
- `-welcome`, `-setgoodbye`: welcome and goodbye messages.
- `-setrules`, `-setname` (alias `-setsubject`): group rules and
  group name.
- `-grplink`, `-resetlink`: the group invite link.
- `-antilink`, `-antibadword` (alias `-antibadwords`): link and bad
  word protection.
- `-protect` (aliases `-protection`, `-groupprotect`): group
  protection settings.
- `-cmdBlock`: block a command in this group.
- `-vcf`: export group contacts.
- `-randomTag`: tag a random member.
- `-move`: move members between groups (owner or admin use, see
  `-help move`).
- `-zero`: reset message counts.
- `-chat`: turn the bot chat on or off in the group.

### Owner

Only the owner number (or numbers) in `MY_NUMBER` can use these.

- `-owner` (aliases `-ownerhelp`, `-ownermenu`): owner help.
- `-toggle` (alias `-features`): see section 5.
- `-broadcast` (alias `-bb`): send one message to every group
  where the bot is active.
- `-newsletter`: send a message to a list of chats.
- `-hidetag`: tag everyone without showing the tag list.
- `-dmchat` (alias `-dmchatbot`): turn the Bolt chatbot on or off
  in DMs. `-dmchat on`, `-dmchat off`, `-dmchat status`.
- `-mode`: change the bot mode.
- `-setprefix`: change the command prefix. The change applies at
  once, with no restart.
- `-setpp`: change the bot's profile picture.
- `-poststatus`: post a WhatsApp status from the bot.
- `-block` (alias `-unblock`): block or unblock a user.
- `-sudo`: run a command as another user (owner testing).
- `-roast` (alias `-drag`): roast replies.
- `-boltinfo` (aliases `-boltstat`, `-boltstatus`): Bolt status.
- `-contactsave` (alias `-csave`): auto contact saving. `-contactsave
  on` saves new DM senders to Google Contacts automatically.
- `-automation`: automation settings.
- `-anticall`: anti call settings.
- `-backup`, `-restore`, `-dbcheck`: see section 8.
- `-install`, `-removeplugin`, `-reloadplugins`, `-plugins`,
  `-plugininfo`: see section 7.
- `-logout`: log the bot out of WhatsApp. You must reply `yes`
  within 60 seconds to confirm. Reply `no`, or send `-logout
  cancel`, to stop.
- `-cmdstats` (alias `-stats`): command usage statistics.
- `-clearcache` (alias `-flushcache`): clear caches.
- `-clearhistory` (aliases `-cleareva`, `-reseteva`, `-forgeteva`):
  clear chat history.
- `-dbControl`: database controls.
- `-removebot`: remove the bot from a group.
- `-jid` (alias `-lid`): show a chat or user JID.
- `-test` (alias `-code`): owner only remote eval. This is full
  server access. It is off unless `ENABLE_EVAL` is set, and that
  variable must never be set on a shared or public host.

## 5. Group toggles

Each group has its own feature switches. Group admins, moderators,
or the owner change them with `-toggle`. Send `-toggle` with no
arguments to see the list with the current state of each feature.

Usage: `-toggle <feature> on|off`. For example, `-toggle news on`.

| Feature | What it does |
|---|---|
| `bot` | The bot replies in this group at all. Turn it off and the bot stays silent there. |
| `bolt` | Bolt AI chat in the group. |
| `boltvoice` | Bolt replies with voice notes too. |
| `img` | Image search in the group. |
| `autosticker` | Auto sticker from images sent in the group. |
| `ranknotif` | Rank up notifications. |
| `only91` | Only +91 numbers can join. |
| `livescore` | Live football score updates (8 leagues: EPL, La Liga, Serie A, Bundesliga, Ligue 1, Champions League, Europa League, Saudi Pro League). |
| `news` | Automated football news (Vetland, Fabrizio Romano, David Ornstein on Telegram only). |
| `antispam` | Anti spam. 8 or more messages in 10 seconds get deleted. |
| `antimedia` | Anti media. All images, videos, audio, stickers, and files are blocked. |
| `antiimage` | Anti image. |
| `antivideo` | Anti video. |
| `antiaudio` | Anti audio, voice notes included. |
| `antisticker` | Anti sticker. |
| `antibot` | Anti bot. Messages sent by other bots are blocked. |
| `antivirus` | Anti virus. Dangerous files such as .apk, .exe, and .bat are blocked. |
| `anticontact` | Anti contact. Shared contacts are blocked. |
| `antidelete` | Anti delete. Deleted messages are re-posted in the group. |

The same switches for football news, live scores, chatbot, and
language are also on the dashboard Groups page, so the owner can
change them from the web instead of from chat.

The DM chatbot is separate from the group chatbot. The owner turns
it on or off with `-dmchat on` or `-dmchat off`, and checks it with
`-dmchat status`. The group chatbot is the `bolt` toggle above.

## 6. Languages

The bot replies in six languages:

| Code | Language | Native name |
|---|---|---|
| `en` | English | English |
| `ha` | Hausa | Hausa |
| `fr` | French | Français |
| `es` | Spanish | Español |
| `pt` | Portuguese | Português |
| `hi` | Hindi | हिन्दी |

English is the default and the fallback. A user who never sets a
language sees exactly the English the bot always showed.

- `-language` with no argument lists the six languages, the current
  language for this chat or user, and which scope a set would affect.
- `-language <code>` sets it, for example `-language ha`.
  In a group this sets the GROUP language, and only group admins,
  moderators, or the owner may do it. In a DM anyone sets their OWN
  language.
- Alias: `-lang`.
- The success reply is written in the language that was just set, so
  you see it work at once.

The group language beats the sender's own language. If nothing is
set, the bot uses English. A language you set is remembered for 5
minutes in memory and then read fresh from the database.

The translations cover the core bot surface: common replies, the
help menu, the language command itself, and the toggle labels. Not
every command is translated yet. Commands that are not translated
still reply in English. That is deliberate: the foundation is
translated, and each feature area adds its own translations over
time. The dashboard is in English only for now.

A note on translation quality, from
[LANGUAGE-SYSTEM.md](../LANGUAGE-SYSTEM.md): the Hausa, French,
Spanish, Portuguese, and Hindi translations were written by the
agent that built the language system, not by a native speaker and
not by a professional translator. They are short, plain sentences
written carefully, but they can be wrong, especially Hausa and
Hindi, where a wrong word can change the meaning. If a speaker of
any of these languages reports a bad string, the fix is to correct
the value in the language file, never to change the key. A missing
translation falls back to English and never crashes the bot.

## 7. Plugins

Plugins add new commands to the bot without touching the core code
and without restarting the bot. A plugin is one JavaScript file that
exports one command, in the same shape as a core command file.
Full detail is in [PLUGIN-SYSTEM.md](../PLUGIN-SYSTEM.md).

### The trust rules

Read these before installing anything. They are the whole point of
the plugin system.

1. Plugins come only from HTTPS URLs on an allowlist of trusted
   sources. The allowlist lives in the database. The default entry
   is the bot's own repo. The owner adds more with `-plugins allow
   add <url-prefix>` and removes them with `-plugins allow remove
   <url-prefix>`.
2. Installing is a two step confirm. `-install <url>` shows a
   warning first: the source URL, the file it will become, what the
   plugin will be able to do, and that the owner should only install
   code they trust. The owner confirms with `-install confirm`
   within 60 seconds. No confirmation, no fetch.
3. At install the file is downloaded (maximum 200 KB), scanned for
   banned patterns, checked for missing packages (the install is
   refused until they exist), validated as a command, and stored
   with its SHA-256 checksum recorded.
4. On every load the checksum is checked. A file that changed after
   install is refused. Reinstall to accept a new version.
5. Dependencies are never installed automatically. If a plugin needs
   a package that is not already installed, install the package
   first, then install the plugin.

The scan is a tripwire, not a sandbox. A plugin file is JavaScript
run in the bot process, so a malicious file could still do damage.
The protections are the source allowlist, the owner's eyes on the
warning, the static scan, the checksum check, and the fact that only
the owner can install. Do not install code you do not trust, from a
source you do not trust.

### Plugin commands (owner only, except where noted)

- `-install <url> [name]`: show the warning, then `-install
  confirm` within 60 seconds to fetch and install.
- `-removeplugin <name>`: remove a plugin. This unregisters its
  commands, deletes its file, and deletes its saved settings. It is
  called `-removeplugin` because `-remove` already exists as the
  group admin command that removes a member.
- `-reloadplugins [name]`: reload one plugin or all. Reload
  re-checks the checksum and re-registers the commands. A plugin
  that fails to load fails alone and never takes the bot down.
  Reload cannot undo timers or listeners a plugin started. A
  restart is still needed for a full clean reload.
- `-plugins`: list installed plugins with name, status, commands,
  and version. The owner sees sources and failure reasons. Anyone
  else sees a safe public summary (names and command counts only).
  `-plugins allow|config|enable|disable ...` manages the source
  allowlist, plugin config, and enable or disable (owner only).
- `-plugininfo <name>`: detail for one plugin. The owner sees
  everything, including source URL, checksum, and config. Anyone
  else sees name, description, version, and commands only.

Plugins can also be managed from the dashboard Plugins panel. See
section 9.

## 8. Backups, restore, and database health

### Backing up the session

The WhatsApp login is the one thing that is painful to lose. Back
it up before any risky change, and keep backups private. Full
detail is in
[DATABASE-AND-SESSION-STORAGE.md](../DATABASE-AND-SESSION-STORAGE.md).

- `-backup` (owner only): saves a backup of the live session to a
  file in the repo root, with the device identity and document count
  recorded in the file header. It refuses when the session identity
  cannot be read, so a backup is never written without knowing which
  device it belongs to.
- The dashboard Session panel also makes backups. See section 9.

### The identity rule

A backup only restores into the same device session. A session
belongs to one device identity, for example a phone number and a
device number. Restoring a backup from a different device onto the
live login would replace working keys with keys from a different
device, break the login, and could log the number out elsewhere.
The restore tool checks the identity first and refuses a mismatch.
That refusal is the safety net working, not a bug. Never mix keys
between devices, and never paste a session from another number.

### Restoring a backup

- `-restore <file>` (owner only): asks for confirmation first, so
  it can never fire by accident. The owner must then send
  `-restore yes` within 60 seconds. `-restore cancel` or
  `-restore no` stops it. The identity check runs before asking
  for confirmation, so a wrong device backup is refused up front
  with a plain message instead of after a yes.
- The restore only adds documents that are missing from the live
  session. It never overwrites anything, never touches the live
  creds, and checks the live creds before and after. A restart
  cancels any pending restore, which is the safe default.
- The dashboard Session panel offers the same guarded restore with
  a preview step and a confirm step. See section 9.

### Database health

- `-dbcheck` (owner only): a read only database health report. It
  shows document counts for the main collections plus the session
  collection breakdown (total and by key type). It never writes,
  deletes, or modifies anything. A collection that fails to answer
  is reported as unknown instead of breaking the report.
- The dashboard Health page shows the same kind of status, plus
  reconnect, restart, logout, and clear auth actions. See section 9.

## 9. Dashboard

The dashboard is the web panel for the bot. It runs on the same
machine as the bot at `/admin` on your app URL, for example
`http://localhost:8000/admin` when running locally. It is protected
by the admin password (`ADMIN_PASSWORD`). Every button calls an
admin API route, and every admin route refuses the request when the
login is missing. Full detail is in [DASHBOARD.md](../DASHBOARD.md).

No page in the dashboard ever shows session keys, passwords,
tokens, or other secrets. The Get Session ID button is the one
exception on purpose: it shows the session string once so the owner
can copy it into another deployment, and the string is never logged
or saved anywhere by the panel.

| Page | What it does |
|---|---|
| Dashboard (`/`) | Overview. Whether the bot is connected to WhatsApp, how many groups and members it knows, how long it has been running, and the newest activity. |
| Commands (`/commands`) | Every command the bot knows, grouped by who can use it. Each command can be turned off for everyone with one switch. |
| Groups (`/groups`) | Every group the bot is in, with name, message count, and whether the bot is active there. Opening a group shows its members and recent chat history. Each group has switches for Bot Active, Chatbot, Football News, Live Scores, and Language. |
| Members (`/members`) | Every person the bot has seen, sorted by message count, with search and pages. A member can be blocked or unblocked, and their warnings or message counts can be reset. |
| Analytics (`/analytics`) | The ten most active groups, the ten most active members, a breakdown of message types (text, image, video, sticker, PDF), and totals. |
| Broadcast (`/broadcast`) | Send one message to every group where the bot is active, or to a chosen list of chats. |
| Direct Message (`/dm`) | Send one WhatsApp message to one chat from the bot. |
| Logs (`/logs`) | Recent log lines, live, with a filter by level (info, warning, error). |
| Health (`/health`) | Connection state in plain English (connected, not connected, or needs pairing), uptime, memory use, and the buttons that manage the connection: Reconnect, Restart, Logout Bot, Clear Auth, Request Pairing Code, and Get Session ID (with download). |
| Settings (`/settings`) | Today this page only holds the YouTube download cookies. |
| Session panel | Which store holds the login (MongoDB or file), how many session records exist, the list of session backups on disk, a button to make a new backup, and a guarded restore with a confirm step. |
| Plugins panel | Installed plugins with their status, the trusted source list, install from a URL with a warning and a confirm step, remove, reload, and turn on or off. |
| Login (`/login`) | The admin password login. Google sign in exists on the server, but the login page only shows the password form. |

### Health checks

- `GET /health` returns `{"ok": true}`. This only proves the
  process is up. It says nothing about WhatsApp.
- `GET /api/status` is public and reports the real state:
  `connected` (WhatsApp linked), `registered` (number registered),
  and `db` (MongoDB ping plus session stats). Use this to tell
  whether the bot is actually online.
- If `/health` answers but `/api/status` says `connected: false`,
  the web server is fine and the WhatsApp link is down. Check the
  logs, then reconnect or re-pair from the dashboard.

## 10. Troubleshooting

### The bot is not replying in a group

Check these in order:

1. Is the bot in the group, and is it switched on there? Send
   `-toggle` in the group and look at the `bot` line. If it says
   off, a group admin, moderator, or the owner turns it on with
   `-toggle bot on`.
2. Is the command blocked in that group? A group admin may have
   blocked it with `-cmdBlock`. The dashboard Commands page can
   also turn a command off for everyone.
3. Is the bot a group admin? Admin actions like adding, removing,
   or promoting members need the bot to be an admin. Make the bot
   an admin from the group settings on your phone.
4. Is the bot actually connected? Open the dashboard Health page
   or `GET /api/status`. If `connected` is false, the WhatsApp link
   is down. See "Session lost" below.
5. Is the chatbot the problem, or the bot? Bolt AI replies in
   groups only when tagged, replied to, or when the message starts
   with "bolt". If plain commands work but Bolt stays quiet, check
   the `bolt` toggle with `-toggle bolt on`, and check the AI key
   (`GROQ_API_KEY`) is set. DMs use `-dmchat`, not the group
   toggle.

### Session lost (the bot stops answering everywhere)

You will know the link is gone when the bot stops answering, the
dashboard Health page shows the bot as unregistered or needing
pairing, or the owner gets a "Bot Logged Out" notice. This happens
when you log the number out from your phone (WhatsApp, Settings,
Linked Devices), when WhatsApp drops the device, or when the saved
session is cleared.

Recover in this order:

1. Clear the dead session. Any one of these does it, and each one
   only wipes the saved login. Groups, settings, scores, logs, and
   everything else are untouched.
   - Dashboard: Health page, Connection Management, Logout Bot.
     This logs the bot out of WhatsApp and clears the saved session.
   - Dashboard: Health page, Clear Auth. This clears the saved
     session without a WhatsApp logout call, for when the session is
     already dead on WhatsApp's side.
   - WhatsApp: send `-logout` from the owner number, then reply
     `yes` within 60 seconds. Reply `no`, or send `-logout cancel`,
     to stop. Only the owner can do this.
2. Pair again from scratch. Use the dashboard QR code or pairing
   code, or get a fresh session ID from the pair page and set it as
   `SESSION_ID` before the next start.
3. If you reuse SESSION_ID, use a fresh one from a new pairing. An
   old session ID from a revoked login will be refused on startup,
   and the bot will wait for a normal pairing instead.

Do not restore an old backup to fix a lost session unless its
identity matches the live session. A backup from a different device
will be refused, and that refusal is protecting the login. See
section 8.

### Pairing fails with 401 or 428 (or another close code)

When a pairing attempt fails, the pair page shows a plain message,
not just a code. Each one says what happened and what to do next.
Full list is in [SESSION-GUIDE.md](../SESSION-GUIDE.md).

- **401, WhatsApp refused this pairing.** Request a fresh code and
  try again. The 401 fix in the pair backend waits for the first QR
  update before asking WhatsApp for the code, so a 401 after that
  fix usually means the code itself was refused. A fresh code is
  the fix.
- **428, the connection to WhatsApp dropped before linking.** Try
  again. The server fetches the current WhatsApp app version each
  time, so an out of date version is handled on retry.
- **403, WhatsApp blocked this pairing attempt.** Wait a few
  minutes, then request a fresh code.
- **405, WhatsApp rejected this connection because the app version
  is out of date.** Try again, the server fetches the current
  version each time.
- **408, WhatsApp took too long to respond.** Check your
  connection, then request a fresh code.
- **440, your WhatsApp session expired before linking.** Request a
  fresh code and try again.
- **500 or 503, WhatsApp had a server error or is temporarily
  unavailable.** Wait a moment, then request a fresh code.
- **515, WhatsApp needs a moment to restart the connection.** Wait
  a few seconds, then request a fresh code.

Codes expire in 10 minutes. If a code runs out, or an error above
tells you to try again, request a fresh code from the pair page and
start from step 1. Repeated failures with the same number can mean
WhatsApp is rate limiting that number, so wait a while before trying
again.

### Messages fail to open (Bad MAC / decrypt errors)

WhatsApp sessions rot. A key can go stale, a message can fail to
open with a Bad MAC or decrypt error, and the signal state can drift
from what WhatsApp expects. The bot watches for this and heals
itself:

- On repeated decrypt failures it deletes the `session-*` and
  `sender-key-*` documents, keeps the creds, writes a 30 minute
  cooldown, and exits so the service restarts the bot. Keys then
  re-negotiate. No re-pairing is needed.
- If the failures keep coming after a heal, check the logs and the
  dashboard Health page. A half healed state, creds from one
  generation paired with keys from another, is the failure mode to
  respect. Do not try to fix it by mixing in keys from another
  session or another device. If the login is truly broken, clear
  the dead session and pair again, as in "Session lost" above.

### Dashboard login fails

- Check you are using the `ADMIN_PASSWORD` from your deployment's
  environment, not the password of any other account. The dashboard
  password is set by you when you deploy. Nobody else knows it.
- If `ADMIN_PASSWORD` is blank, password login is disabled and only
  Google login works. Set a password and restart.
- If the page answers 401 and sends you back to the login page, the
  login cookie is missing or expired. Log in again.
- If the dashboard loads but the bot looks offline, check
  `/api/status`. The dashboard and the WhatsApp link are separate.
  See "Health checks" in section 9.
- On a host with an ephemeral filesystem, set `SESSION_SECRET`
  explicitly. If it is blank, the bot generates one on each start,
  and dashboard logins reset on every redeploy.

### The word game does not work

The word game needs the dictionary file `features/wordlist.txt`.
It is downloaded during the Docker image build, so it works out of
the box in Docker. On other installs, run the download command from
section 1 step 3. On Bot Hosting and Katabump, run it in the panel
console after the first start.

### News links are long, or news images are missing

Under plain Node.js (no Bun), the football news link shortener does
not work, so news links stay long. The image download also needs
Bun. Run the bot under Bun where the host offers it.

## 11. Frequently asked questions

**Can I run the bot without MongoDB?**

No. The bot will not start without MongoDB. Groups, members,
stats, and dashboard logins live there. The file session store
only moves the WhatsApp login keys out of MongoDB. It does not
remove the database. A free MongoDB Atlas cluster is enough.

**Why does the bot go offline on Render free tier?**

Free web services spin down when idle, and a sleeping service drops
the WhatsApp connection. The session itself is safe in MongoDB, so
the bot reconnects when the service wakes, but it is offline while
asleep. Use a paid instance that does not sleep for real use. The
same applies to any host that sleeps idle apps.

**Why can't the bot run on Vercel?**

Vercel runs short lived serverless functions. The bot needs one
long lived process holding a persistent WhatsApp socket. Only the
static website is hosted on Vercel. Do not try to deploy the bot
there.

**Where do I get a pairing code?**

From your own deployment's dashboard (Health page, Request Pairing
Code, or the QR page), or from the pair page when you need a
SESSION_ID. The pair page is covered in section 2 and in
[SESSION-GUIDE.md](../SESSION-GUIDE.md). Never accept a pairing code
or a session ID from anyone else, and never send yours to anyone.

**What happens if I restart the bot?**

The bot reconnects with the saved session. No re-pairing is needed
after a restart, a redeploy, or a machine replacement, as long as
the session store is readable: MongoDB for the default store, or a
surviving disk directory for the file store. On a host with an
ephemeral filesystem, use MongoDB session storage and set
`SESSION_SECRET` explicitly, or dashboard logins reset on every
redeploy. A restart cancels any pending restore or plugin install
confirm, which is the safe default.

**Do I need to pair again after a redeploy?**

No, when the session lives in MongoDB. The database is separate
from the app, so redeploys do not touch it. If you use the file
store on an ephemeral filesystem, the login is lost on redeploy.
That is why the guides say to use MongoDB on Render, Railway,
Heroku, and Koyeb.

**Can I run the bot on two numbers at once?**

One deployment runs one number. To run a second number, deploy a
second copy with its own database (or its own database name) and
its own owner number, and pair the second number to it. Never paste
a session from one number into another number's deployment.

**Can I change the command prefix?**

Yes. Set `PREFIX` in your environment, or send `-setprefix
<character>` from the owner number. The change applies at once,
with no restart.

**Can group admins change the bot language for the whole group?**

Yes. In a group, `-language <code>` sets the group language, and
group admins, moderators, or the owner may do it. In a DM, anyone
sets their own language. See section 6.

**Can anyone install a plugin?**

No. Only the owner can install, remove, reload, or enable and
disable plugins. Anyone can list plugins and see basic info. See
section 7.

**What if I install a plugin and it breaks?**

A plugin that fails to load fails alone and never takes the bot
down. It is listed with status `failed` and the reason. Remove it
with `-removeplugin <name>` or from the dashboard Plugins panel.
Reload cannot undo timers or listeners a plugin started, so a
restart is still needed for a full clean reload.

**The bot was removed from a group, or the group removed the bot.
What now?**

Add the bot back to the group like any member, then send `-help`
to check it answers. Group settings are stored per group, so the
old settings for that group are still there.

**Where does the bot keep my data?**

In your own MongoDB database (`MyBotDataDB`): groups, members,
message counts, scores, settings, and the session. Chat history is
logged per group for the dashboard. Nothing is sent to Alphabolt's
servers. The bot never shares your session, your contacts, or your
messages with anyone.

**How do I back up everything?**

Back up the session with `-backup` or the dashboard Session panel
(see section 8). Back up the database itself with your MongoDB
provider's own backup: Atlas has scheduled backups on paid tiers,
and you can export collections by hand on the free tier. Keep
backups private. A session backup only restores into the same
device session.

**Who do I ask when something is not covered here?**

Check the longer guides linked at the top of this page first.
For a bug, open an issue on the repo with the log lines and the
steps to reproduce. Never paste a session ID, a pairing code, a
password, or an API key into an issue, a chat, or a screenshot.

## Support

Enjoying the bot? Support Alphabolt here:
https://buymeamalt.com/@alphabolt
