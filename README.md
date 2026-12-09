![Alphabolt banner](assets/banner.svg)

# Alphabolt WhatsApp Bot

**Your WhatsApp, supercharged.** A free, open-source WhatsApp bot with group games, football live scores and news, an AI chatbot that speaks your language, stickers, downloads, and a full admin dashboard. It runs on your own WhatsApp number, from your own deployment. Alphabolt built it, owns it, and runs the live copy on his own number every day.

[![GitHub stars](https://img.shields.io/github/stars/WealthFinanceT/alphabolt-whatsapp-bot?style=for-the-badge&color=7C3AED)](https://github.com/WealthFinanceT/alphabolt-whatsapp-bot/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/WealthFinanceT/alphabolt-whatsapp-bot?style=for-the-badge&color=A855F7)](https://github.com/WealthFinanceT/alphabolt-whatsapp-bot/forks)
[![License](https://img.shields.io/github/license/WealthFinanceT/alphabolt-whatsapp-bot?style=for-the-badge&color=25D366)](LICENSE)

![What the bot does in your group](assets/showcase.svg)

161 command files, 291 command names including aliases. Send `-help` to the bot for the full list. The test suite checks these counts, so this number stays honest.

**Deploy your own copy in minutes** (details and every host in [DEPLOYMENT.md](DEPLOYMENT.md)):

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/WealthFinanceT/alphabolt-whatsapp-bot)
[![Deploy](https://www.herokucdn.com/deploy/button.svg)](https://heroku.com/deploy?template=https://github.com/WealthFinanceT/alphabolt-whatsapp-bot)
[![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?type=git&builder=dockerfile&repository=github.com/WealthFinanceT/alphabolt-whatsapp-bot&branch=main&name=alphabolt-whatsapp-bot&ports=8000%3Bhttp%3B%2F&env[MONGODB_KEY]=&env[MY_NUMBER]=&env[BOT_NUMBER]=&env[PREFIX]=-&env[ADMIN_PASSWORD]=&env[GROQ_API_KEY]=)

If this bot runs your group, star the repo so other people can find it. ⭐

## Why people deploy Alphabolt

- **Football groups run themselves.** Live goal, card, half-time and full-time posts across 8 leagues, football news as it lands, goal videos, and a football quiz with club picks and leaderboards.
- **Games keep groups alive.** Word game, Nigeria quiz, trivia, tic-tac-toe, word chain, Who Am I, Most Likely To, love calculator, all with per-group leaderboards.
- **Bolt actually understands the chat.** Tag Bolt and a member together and he knows who you are talking about, backs you up, and banters the tagged person by name. He replies in English, Pidgin, Yoruba, Igbo or Hausa, reads stickers, sends voice notes, and roasts back when roasted.
- **It is honest software.** No fake claims in this README, counts checked by tests, limits stated plainly below.

## Features

### Football
- Live scores for **8 leagues**: Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Champions League, Europa League and Saudi Pro League
- Kickoff, goal and scorer, yellow and red cards, missed penalties, half-time, full-time and disallowed goals, posted to your groups as they happen
- `-scores` for today's matches, `-fixtures` for the next 3 days (or 7 days for one league)
- Football news from BBC, Sky and ESPN, plus Fabrizio Romano, David Ornstein and Ben Jacobs, posted as new stories land
- Goal videos and full-time highlights from official club and league channels only

### Group games
- `-quiz` football quiz: players join, pick the club they support, then take turns. Abbreviations count (CR7, Man Utd, PSG, Barca), spelling must be right, questions never repeat in your group
- `-naijaquiz` Nigeria quiz: 100 questions, 25 each on politics, food, culture and general knowledge
- `-wordgame` word game: random letter, minimum length rises as rounds go on, points for length, bonus for the longest word
- `-wordchain`, `-trivia`, `-gquiz`, `-ttt` tic-tac-toe, `-whoami`, `-mostlikely`, `-love` love calculator
- `-quiz top` and `-wordgame top` show the all-time group leaderboards

### Bolt, the AI chatbot
- Answers in DMs, and in groups when tagged, replied to, or when a message starts with "bolt"
- Tag awareness: tag Bolt and a member together and he addresses that member by name
- Language aware: English in, English out; Pidgin, Yoruba, Igbo or Hausa in, same language back, and he learns each person's language over time
- Knows today's date and pulls fresh headlines when you ask about news, instead of inventing them
- Reads stickers, sends voice notes, and `-roast` is a proper Pidgin roast battle, not a compliment
- Runs on a free Groq key, with Gemini and other fallbacks. See `.env.example`

### Stickers and media
- `-sticker` turns any image or video into a sticker
- `-audiosticker` (alias `-soundsticker`) makes stickers with sound, from videos
- `-steal` rebrands a sticker with your own pack name
- `-attp` makes animated text stickers, `-emojimix` mixes two emojis into one sticker
- `-vv` reveals view-once media for the owner, anti-delete re-posts deleted messages where the group turns it on

### Downloads and everyday tools
- YouTube, Instagram, Twitter/X and Reddit downloads, straight into the chat
- `-apk` app downloads, `-hymn` with 367 hymns, `-truecaller` number lookup, lyrics, translation, weather, reminders, Wikipedia, memes, text to speech, and more

### Smart contacts
- `-contactsave on` saves new DM senders to Google Contacts automatically, tagged so you know where they came from (owner only)

### Group management
- Welcome messages, group rules, warnings, anti-link and anti-badword protection, rank and XP, message counts
- Per-group feature toggles, so every group runs the way its admins want

### Languages
The bot replies in English, Hausa, French, Spanish, Portuguese or Hindi. Set it per group or per person with `-language`. See [LANGUAGE-SYSTEM.md](LANGUAGE-SYSTEM.md).

### Plugins
Add your own commands without touching core code and without restarting. Install from a trusted source only, with an owner confirm step and a checksum check on every load. See [PLUGIN-SYSTEM.md](PLUGIN-SYSTEM.md).

### Admin dashboard
Pair, monitor, broadcast, and manage groups, members, plugins, session backups and languages from a web panel. See [DASHBOARD.md](DASHBOARD.md).

## Quick start

1. Copy `.env.example` to `.env` and fill in at least `MONGODB_KEY`, `MY_NUMBER`, `BOT_NUMBER`, `PREFIX`, `ADMIN_PASSWORD` and `SESSION_SECRET`.
2. Install dependencies: `bun install`
3. Download the word game dictionary:
   ```
   curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
   ```
4. Start the bot: `bun index.js`
5. Open `http://localhost:8000` and pair your WhatsApp number (steps below).
6. Send `-help` from your number to see everything the bot can do.

## Pairing your number

Pair from your own dashboard, or use the pair page. Either way, you pair
once: the session is saved and survives restarts and redeploys.

### From the dashboard

1. Open your deployed app URL and log in with your `ADMIN_PASSWORD`.
2. Pair with a QR code or a number code:
   - **QR code:** the code appears on the QR page of your dashboard. Scan it with WhatsApp (Settings, then Linked Devices, then Link a Device).
   - **Number code:** enter your WhatsApp number (country code plus digits) in the pairing section. A code appears on screen. On your phone, go to WhatsApp, Settings, Linked Devices, Link a Device, Link with phone number instead, then enter the code.
3. Done. Send `-help` to test.

### From the pair page

The pair page gives you a pairing code or a QR code, then a session ID
you paste into your bot deployment. It runs on Alphabolt's own server,
never on a third party author's server, and it deletes your session the
moment you download it once, or after 10 minutes. You can also deploy
the pair backend yourself: the code is in the lyric video generator
repo under `pair-backend/`.

Live pair page: https://lyric-video-generator-frontend.vercel.app/pair.html

Full steps, including what to do when a session expires, live in
[SESSION-GUIDE.md](SESSION-GUIDE.md).

## Session ID

If you already have a session on another deployment, move it instead of
pairing again. Get a session ID from the pair page above, or export one
from the dashboard Health page, then:

1. Set `SESSION_ID` to the full value (`ALPHABOLT~...`) on the new deployment.
2. Start the bot once. It reads the value, checks it, and saves it to its own session store. It never overwrites a session that is already saved.
3. Remove `SESSION_ID` from your deployment settings right after that first successful start. Anyone holding that value can act as your WhatsApp number, so never share it with anyone.

The dashboard Health page can also export your live session as a
session ID, and the Session panel can back it up and restore it with a
guard that refuses backups from a different device. Full detail is in
[DATABASE-AND-SESSION-STORAGE.md](DATABASE-AND-SESSION-STORAGE.md).

## Deploy it yourself

These buttons deploy your own copy on your own WhatsApp number.
Alphabolt runs the live bot on his own server. Full detail for every host,
including VPS and free panels, lives in [DEPLOYMENT.md](DEPLOYMENT.md).
Do not deploy the bot on Vercel: Vercel runs short lived serverless
functions, and the bot needs one long lived process holding a persistent
WhatsApp connection. Only the static website runs on Vercel.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template?template=https%3A%2F%2Fgithub.com%2FWealthFinanceT%2Falphabolt-whatsapp-bot&envs=MONGODB_KEY%2CMY_NUMBER%2CBOT_NUMBER%2CPREFIX%2CSESSION_SECRET%2CADMIN_PASSWORD%2CGROQ_API_KEY&optionalEnvs=GROQ_API_KEY&MONGODB_KEYDesc=MongoDB%20connection%20string%20%28free%20MongoDB%20Atlas%20cluster%20works%29&MY_NUMBERDesc=Owner%20WhatsApp%20number%28s%29%2C%20country%20code%20%2B%20digits%2C%20comma-separated&BOT_NUMBERDesc=The%20WhatsApp%20number%20the%20bot%20runs%20on&PREFIXDesc=Command%20prefix%20%28default%20-%29&SESSION_SECRETDesc=Any%20long%20random%20string%20that%20signs%20dashboard%20logins&ADMIN_PASSWORDDesc=Dashboard%20password%20%28used%20to%20pair%20your%20number%29&GROQ_API_KEYDesc=Free%20Groq%20API%20key%20for%20the%20AI%20chatbot%20%28console.groq.com%20%3E%20API%20Keys%29)

Every deployment needs the same four things: Bun, a MongoDB database
(a free MongoDB Atlas cluster is enough), the environment variables
below, and a host that stays awake. If the host puts the app to sleep,
WhatsApp disconnects, so use an always on plan or a small VPS for real
use.

## Environment variables

Every variable is explained in [.env.example](.env.example). Copy it to
`.env` and fill it in. Never commit a filled in `.env`, and never paste a
secret value in a chat, an issue or a screenshot.

| Variable | Required | What it does |
|---|---|---|
| `MONGODB_KEY` | Yes | MongoDB connection string: session, groups, members, stats |
| `MY_NUMBER` | Yes | Owner number(s), country code plus digits, no `+`, comma-separated |
| `BOT_NUMBER` | Yes | The number the bot runs on, same format |
| `PREFIX` | Yes | Command prefix (default `-`) |
| `ADMIN_PASSWORD` | Yes | Dashboard password, used to pair your number |
| `SESSION_SECRET` | Auto-generated if blank | Signs dashboard logins; set it explicitly on hosts with an ephemeral filesystem |
| `SESSION_ID` | One-time only | A session ID (`ALPHABOLT~...`) from the pair page or a dashboard export; remove it after the first start |
| `GROQ_API_KEY` | Recommended | Free key from console.groq.com for the AI chatbot |

## Requirements

- Bun 1.x (Node.js 22 also starts the bot, with limits: the football news link shortener needs Bun)
- MongoDB
- ffmpeg
- yt-dlp (for YouTube downloads)

## Guides

- User guide: [docs/USER-GUIDE.md](docs/USER-GUIDE.md)
- Connecting your WhatsApp: [SESSION-GUIDE.md](SESSION-GUIDE.md)
- Deploying: [DEPLOYMENT.md](DEPLOYMENT.md)
- Plugins: [PLUGIN-SYSTEM.md](PLUGIN-SYSTEM.md)
- Languages: [LANGUAGE-SYSTEM.md](LANGUAGE-SYSTEM.md)
- Database and session storage: [DATABASE-AND-SESSION-STORAGE.md](DATABASE-AND-SESSION-STORAGE.md)
- Dashboard: [DASHBOARD.md](DASHBOARD.md)

## FAQ

**Is it free?**
Yes. The bot is open source and free to deploy. You need a host that stays awake and a free MongoDB Atlas cluster. Some hosts have free tiers that sleep when idle, which disconnects WhatsApp, so an always-on plan or a small VPS is better for real use.

**Will my number get banned?**
It can. This bot connects through WhatsApp's linked-device system, which WhatsApp does not officially support for bots. Alphabolt runs it on his own number and accepts that risk. Use a number you can afford to lose, do not spam, and do not message people who have not contacted you.

**Do I need to know how to code?**
No. Use a deploy button above, fill in the environment variables, pair your number from the dashboard or pair page, and send `-help`.

**How do I update my copy?**
Pull the latest code from this repo and restart. Your session and group data live in MongoDB, so updates do not unpair your number.

**Where do I get help?**
Open an issue on this repo, or check the guides below. Never paste your session ID, `.env` values or pairing codes in an issue or screenshot.

## Support

Enjoying the bot? Star the repo, share it with a group admin, or support Alphabolt here: https://buymeamalt.com/@alphabolt

## License

Copyright Alphabolt. See [LICENSE](LICENSE) for the licence terms.
