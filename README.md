<div align="center">

# ⚡ Alphabolt WhatsApp Bot

### Your WhatsApp, supercharged.

Stickers with sound. Group games nobody else has. Contacts that save themselves.
Downloads, tools, ranks, and a full admin dashboard, all from one bot.

**Made by Alphabolt. Owned by Alphabolt. Run by Alphabolt.**

</div>

---

## 🌟 Why this bot?

Most WhatsApp bots do the same old things. This one does things the others don't:

- 📇 **Auto Contact Saving** — someone new DMs you? Their number lands in your Google Contacts automatically, tagged and tidy. No more "who is this?" No more lost customers.
- ⚽ **Football Quiz** — a proper group game. Players join, pick the club they support, then take turns: 20 questions each, club questions first, career paths last. Live leaderboard included.
- 🔤 **Word Game** — last one standing wins. The bot throws you a random letter, you answer with a word. It starts at 3 letters and only gets harder when the bot sees you're finding it too easy.
- 🔊 **Sound Stickers** — stickers that actually make noise, straight from a video. The feature everyone asks for.
- 🎛️ **Admin Dashboard** — pair, monitor, broadcast, and manage groups from a clean web dashboard.

## ✨ Features

### 🎨 Stickers & Media
- `-sticker` — turn any image or video into a sticker
- `-soundsticker` — stickers with sound from videos
- `-steal` — rebrand a sticker with your own pack name
- `-attp` — animated text stickers

### 🎮 Group Games
- `-quiz` — Football Quiz: join, pick your club, 20 questions each, turn by turn
- `-wordgame` — Word Game: random letter, growing word length, last one standing
- `-quiz top` / `-wordgame top` — all-time group leaderboards

### 📇 Smart Contacts
- `-contactsave on` — new DM senders saved to Google Contacts automatically (owner only)

### 📥 Downloads
- YouTube, Instagram, Twitter/X, Reddit, and more, straight into the chat

### 🛠️ Everyday Tools
- Lyrics, translation, weather, reminders, Wikipedia, memes, text-to-speech, and plenty more

### 👥 Group Management
- Welcome messages, group rules, warnings, rank and XP system, message counts
- Per-group feature toggles, so every group runs the way its admins want

### 🤖 AI Assistant
- Smart chat replies when an AI key is configured

## 🚀 Quick Start

1. Copy `.env.example` to `.env` and set at minimum `MONGODB_KEY`, `MY_NUMBER`, `BOT_NUMBER`, `PREFIX`, `ADMIN_PASSWORD`, and `SESSION_SECRET`.
2. Install dependencies: `bun install`
3. Download the word game dictionary:
   ```
   curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
   ```
4. Start the bot: `bun index.js`
5. Open `http://localhost:8000` and pair your WhatsApp account (Linked devices, then Link a device, or use a pairing code). The session is stored in MongoDB, so you only pair once.
6. Send `-help` from your number to see everything the bot can do.

## ☁️ Deploy it yourself

Run your own copy on your own WhatsApp number, on any host you like. The bot needs three things wherever it runs:

1. **A MongoDB database** (free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster is enough). Your WhatsApp session lives there, so restarts and redeploys keep you paired. No re-pairing every deploy.
2. **Environment variables** (see the table below; `.env.example` explains every one).
3. **A host that stays awake 24/7.** If your host puts the app to sleep, WhatsApp disconnects. Use an always-on plan or a small VPS for real use.

### Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template?template=https%3A%2F%2Fgithub.com%2FWealthFinanceT%2Falphabolt-whatsapp-bot&envs=MONGODB_KEY%2CMY_NUMBER%2CBOT_NUMBER%2CPREFIX%2CSESSION_SECRET%2CADMIN_PASSWORD%2CGROQ_API_KEY&optionalEnvs=GROQ_API_KEY&MONGODB_KEYDesc=MongoDB%20connection%20string%20%28free%20MongoDB%20Atlas%20cluster%20works%29&MY_NUMBERDesc=Owner%20WhatsApp%20number%28s%29%2C%20country%20code%20%2B%20digits%2C%20comma-separated&BOT_NUMBERDesc=The%20WhatsApp%20number%20the%20bot%20runs%20on&PREFIXDesc=Command%20prefix%20%28default%20-%29&SESSION_SECRETDesc=Any%20long%20random%20string%20that%20signs%20dashboard%20logins&ADMIN_PASSWORDDesc=Dashboard%20password%20%28used%20to%20pair%20your%20number%29&GROQ_API_KEYDesc=Free%20Groq%20API%20key%20for%20the%20AI%20chatbot%20%28console.groq.com%20%3E%20API%20Keys%29)

Click the button, fill in the variables, and deploy. Railway builds from the `Dockerfile` (`railway.json` is already set up). Then generate a public domain under **Settings → Networking** and pair your number (steps below).

Note: this button is for other deployers. Alphabolt himself cannot use Railway, his account was banned, so he deploys on Render instead.

Already created the project from GitHub and the Variables tab is empty? Use the **Raw Editor** (Variables → Raw Editor) and paste the block below, replacing the four `CHANGE_ME` values (SESSION_SECRET can stay blank — the bot generates one itself). Every other variable is optional and can be added later.

```env
MONGODB_KEY=CHANGE_ME_mongodb_connection_string
MY_NUMBER=CHANGE_ME_owner_number_country_code_digits
BOT_NUMBER=CHANGE_ME_bot_number_country_code_digits
ADMIN_PASSWORD=CHANGE_ME_dashboard_password
SESSION_SECRET=
SESSION_ID=
PREFIX=-
GROQ_API_KEY=
MODERATORS=
CONTACT_SAVER_ENABLED=false
CONTACT_TAG=SPM
GOOGLE_API_KEY=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REFRESH_TOKEN=
GOOGLE_ALLOWED_EMAILS=
REMOVE_BG_KEY=
GENIUS_ACCESS_SECRET=
TWITTER_BEARER_TOKEN=
NVIDIA_API_KEY=
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
```

Publishing your own one-click template: `template.json` in this repo is the deploy-form spec (every variable with a default and description, `SESSION_SECRET` auto-generated). Deploy once, then run `railway templates create` + `railway templates publish` from a linked CLI session to get a marketplace deploy button.

Prefer doing it manually?

1. Fork this repo (or use it directly) and create a [MongoDB Atlas](https://www.mongodb.com/atlas) free cluster. Copy its connection string.
2. On [Railway](https://railway.com): **New Project → Deploy from GitHub repo** → pick this repo.
3. In the service **Variables**, add the required variables from the table below (`MONGODB_KEY`, `MY_NUMBER`, `BOT_NUMBER`, `PREFIX`, `ADMIN_PASSWORD`, `SESSION_SECRET`, plus `GROQ_API_KEY` for the chatbot).
4. Deploy, then open the generated public URL and pair your number (steps below).

### Heroku

[![Deploy](https://www.herokucdn.com/deploy/button.svg)](https://heroku.com/deploy?template=https://github.com/WealthFinanceT/alphabolt-whatsapp-bot)

The button opens Heroku with every variable pre-listed. Fill in the required ones, deploy, then open the app URL and pair your number. Heroku builds from the `Dockerfile` via `heroku.yml`, so nothing else to configure. Note that Heroku has no free plan: a new deploy needs a paid dyno (Eco starts at $5 a month) and a verified account with a card on file.

### Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/WealthFinanceT/alphabolt-whatsapp-bot)

1. Click the button (or on [Render](https://render.com): **New → Blueprint** → connect this repo). `render.yaml` sets everything up (Docker service, `/health` check, generated `SESSION_SECRET`).
2. Fill in the secret variables when asked, deploy, then pair your number from the app URL.
3. Use an instance that does not sleep; free web services that spin down will drop the WhatsApp connection.

### Koyeb

[![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?type=git&builder=dockerfile&repository=github.com/WealthFinanceT/alphabolt-whatsapp-bot&branch=main&name=alphabolt-whatsapp-bot&ports=8000%3Bhttp%3B%2F&env[MONGODB_KEY]=&env[MY_NUMBER]=&env[BOT_NUMBER]=&env[PREFIX]=-&env[ADMIN_PASSWORD]=&env[GROQ_API_KEY]=)

Click the button, fill in the variables, and deploy. Koyeb builds from the `Dockerfile` in the repo, so nothing else to configure. Then open your app URL and pair your number (steps below). Pick an instance that stays awake; sleeping instances drop the WhatsApp connection.

### Bot Hosting and Katabump (free panels)

These two have no one-click button. They are panels where you create a server, upload the code, and start it by hand. The flow is the same on both:

1. Create a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster and copy its connection string. Panels do not provide a database.
2. Fork this repo (or download it as a zip from GitHub).
3. Create your server:
   - **Bot Hosting:** sign in at [bot-hosting.net](https://bot-hosting.net), create a new Node.js deployment, pick GitHub as the source, and import this repo. Set the runtime to Bun and the entry file to `index.js`.
   - **Katabump:** sign in at [dashboard.katabump.com](https://dashboard.katabump.com), create a new Node.js server, then upload the repo zip (or connect your GitHub fork) and extract it. Set the start command to `node index.js`.
4. Add your variables in the panel (same list as the table below). If the panel gives you a port, set `PORT` to it. Bot Hosting already hands the bot its port as `SERVER_PORT`, so there is nothing to set there.
5. Start the server, open the URL the panel gives you, and pair your number from the dashboard (steps below).
6. After the first start, run the word game dictionary download in the panel console, or the word game will not work (same command as Quick Start step 3):
   ```
   curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
   ```

Notes: the Bot Hosting free plan gives 256 MB of memory and needs a renewal click every 4 days, or the server stops. On Katabump the bot runs under plain Node.js, which works, but Bun is preferred where the panel offers it (the football news link shortener and image download need Bun, so news links stay long and news images are skipped under Node.js).

### VPS with Docker (recommended for full control)

```bash
git clone https://github.com/WealthFinanceT/alphabolt-whatsapp-bot.git
cd alphabolt-whatsapp-bot
cp .env.example .env   # fill in your values
docker compose up -d --build
```

No Atlas? Use the bundled database instead:

```bash
# in .env set: MONGODB_KEY=mongodb://mongo:27017/whatsappbot
docker compose --profile local-db up -d --build
```

The dashboard is published on `127.0.0.1:8080` by default. Put nginx or Caddy in front of it for a public HTTPS URL (an example nginx config is in `deploy/nginx`), or change the port mapping in `docker-compose.yml` if you know what you are doing.

### VPS without Docker

Install [Bun](https://bun.sh), MongoDB, ffmpeg and yt-dlp, then follow the Quick Start above and keep it alive with systemd or pm2 (`ecosystem.config.cjs` is included for pm2):

```bash
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```

### Pairing your number (all platforms)

1. Open your deployed app URL and log in to the dashboard with your `ADMIN_PASSWORD`.
2. Pair your number, either way:
   - **QR code:** your QR code appears on the QR page of your deployed dashboard (your app URL). Open it and scan the code with WhatsApp (**Settings → Linked Devices → Link a Device**).
   - **Number code:** in the pairing section of that same dashboard, enter your WhatsApp number (country code + digits). A code appears on screen. On your phone: **WhatsApp → Settings → Linked Devices → Link a Device → Link with phone number instead**, then enter the code.
3. Done. The session is stored in MongoDB, so you pair once. Send `-help` to test.

### Connect your WhatsApp (session)

Full steps live in [SESSION-GUIDE.md](SESSION-GUIDE.md). Short version:
get a session ID from the pair page
(https://lyric-video-generator-frontend.vercel.app/pair.html), set it as
`SESSION_ID` on your deployment, start the bot once, then remove the
variable. The bot reads it on first start, validates it, saves it to
MongoDB, and ignores it after that. If the session ever expires, clear
it from the dashboard (Logout Bot or Clear Auth) or send `-logout` and
reply `yes`, then pair again.

### Environment variables

| Variable | Required | What it does |
|---|---|---|
| `MONGODB_KEY` | ✅ | MongoDB connection string (session, groups, stats) |
| `MY_NUMBER` | ✅ | Owner number(s), country code + digits, comma-separated |
| `BOT_NUMBER` | ✅ | The number the bot runs on |
| `PREFIX` | ✅ | Command prefix (default `-`) |
| `SESSION_SECRET` | Auto-generated if blank | Signs dashboard logins (any long random string). The bot generates and saves one itself if you leave it blank. |
| `ADMIN_PASSWORD` | ✅ | Dashboard password (used for pairing) |
| `SESSION_ID` | Optional | A session ID from the pair page (`ALPHABOLT~...`). Read on startup, validated before anything is written, and saved to your session store (MongoDB by default). Remove it from your settings after the first successful start. See [SESSION-GUIDE.md](SESSION-GUIDE.md). |
| `GROQ_API_KEY` | Recommended | Free key from [console.groq.com](https://console.groq.com) for the AI chatbot |
| `MODERATORS` | Optional | Extra moderator numbers |
| `GOOGLE_REFRESH_TOKEN` + `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` | Optional | Auto contact saving to Google Contacts |
| `GOOGLE_API_KEY` / `NVIDIA_API_KEY` | Optional | Backup AI providers |
| `REMOVE_BG_KEY`, `GENIUS_ACCESS_SECRET`, `TWITTER_BEARER_TOKEN`, `SEARCH_ENGINE_KEY` | Optional | Keys for specific commands (removebg, lyric, twitter, image search) |
| `PORT` | Set by host | Cloud hosts inject this automatically; locally defaults to 8000 |

## 📋 Requirements

- Bun 1.x
- MongoDB
- ffmpeg
- yt-dlp (for YouTube downloads)

## 💬 Commands

Every command starts with the `-` prefix. Send `-help` in any chat for the full list, or `-wordgame help` and `-quiz help` for the games.

## ❤️ Support

Enjoying the bot? Support Alphabolt here: **https://buymeamalt.com/@alphabolt**

## 📄 License

See [LICENSE](LICENSE).

---

<div align="center">

**Alphabolt Bot** — built different.

</div>
