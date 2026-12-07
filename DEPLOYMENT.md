# Deploying the Alphabolt WhatsApp bot

This guide covers every supported way to run the bot. Plain English
throughout. If you only want the quick path, use the Render button in
the README and read the Render section below. Everything else here is
for people who want a different host or full control.

## What every deployment needs

The bot needs the same four things wherever it runs:

1. **Bun.** The bot runs on Bun 1.1 or newer. It also starts under
   Node.js 22 or newer, but with limits: the football news link
   shortener uses `Bun.spawn`, so under Node.js news links stay long
   instead of short. Use Bun unless the host cannot provide it.
2. **MongoDB.** The WhatsApp login, groups, members and stats all
   live in one database called `MyBotDataDB`. A free MongoDB Atlas
   cluster is enough. See "Session storage" below.
3. **Environment variables.** Listed in full below and in
   `.env.example`. The required ones are few; the rest add features.
4. **A host that stays awake.** The bot holds one long-lived
   WhatsApp connection. If the host puts the app to sleep, WhatsApp
   disconnects. Use an always-on plan or a small VPS for real use.

**Start command (production):**

```sh
bun --smol index.js
```

Local development uses `bun index.js` (the `start` script in
`package.json`). The `--smol` flag only trims memory use; it does not
change behaviour. Every config file in this repo uses the production
form.

**Port.** The bot listens on `PORT`, then `SERVER_PORT`, then 8000
(`index.js`). Cloud hosts inject `PORT` themselves. Bot Hosting
panels hand out `SERVER_PORT` instead, which is why the code accepts
both. Locally the default is 8000; the Docker examples use 8080.

## Config files in this repo

| File | What it does |
|---|---|
| `Dockerfile` | Builds the bot image: Bun 1-slim, ffmpeg, yt-dlp, dashboard build, word game dictionary download. Used by Render, Railway, Heroku and Koyeb. |
| `docker-compose.yml` | Runs the bot container plus an optional local MongoDB (`--profile local-db`). Publishes the dashboard on 127.0.0.1:8080 by default. |
| `render.yaml` | Render Blueprint: Docker web service, `/health` check, generated `SESSION_SECRET`, secret variables prompted at deploy time. |
| `railway.json` | Railway service config: Dockerfile build, `/health` check, `bun --smol index.js`. For other deployers, not Alphabolt (see Railway below). |
| `template.json` | Railway one-click template spec: the deploy form, every variable with a description, `SESSION_SECRET` auto-generated. For other deployers. |
| `heroku.yml` | Heroku Docker build: builds the web process from the `Dockerfile`, runs `bun --smol index.js`. |
| `app.json` | Heroku deploy button form: every variable pre-listed with descriptions. |
| `Procfile` | Fallback process file (`web: bun --smol index.js`). Heroku uses `heroku.yml` when it exists; the Procfile covers hosts that read one. |
| `ecosystem.config.cjs` | pm2 process file for a VPS without Docker: `pm2 start ecosystem.config.cjs`. Runs the bot under Bun. |
| `deploy/nginx/wabot.conf` | Example nginx reverse proxy for a VPS: TLS-ready, WebSocket upgrade, 1-hour timeouts for the QR and status streams. |
| `deploy/systemd/*.service` | Systemd units for the bot, MongoDB and Redis on a VPS. These are the reinstall source of truth (see VPS without Docker below). |
| `deploy/systemd/install.sh` | Installs those units to `/etc/systemd/system` and enables them. Run with sudo. It starts nothing. |
| `build.sh` | Docker helper: build, up, logs, monitor, health, nginx install, SSL via certbot, env check. Run `./build.sh help` for the list. |
| `.env.example` | Every environment variable, with comments. Copy it to `.env` and fill it in. Never commit a filled-in `.env`. |
| Koyeb | No config file. Koyeb needs none beyond the deploy button (see Koyeb below). The old `koyeb.yaml` Stacks format is retired and is not used. |

## Environment variables

Secret means: never paste it in a chat, an issue or a screenshot,
and never commit it to git. Optional means: the bot starts without
it and the feature it powers is skipped or falls back.

| Variable | Required | Secret | What it does |
|---|---|---|---|
| `MONGODB_KEY` | Yes | Yes | MongoDB connection string. Session, groups, members, stats. Free Atlas cluster works. |
| `MY_NUMBER` | Yes | No | Owner number(s), country code plus digits, no `+`, comma-separated. Example: `2348012345678` |
| `BOT_NUMBER` | Yes | No | The number the bot runs on, same format. |
| `PREFIX` | Yes | No | Command prefix, e.g. `-`. Default `-`. |
| `ADMIN_PASSWORD` | Yes for password login | Yes | Dashboard password, used to pair your number. Blank disables password login (Google login only). |
| `SESSION_SECRET` | Auto-generated if blank | Yes | Signs dashboard logins. Leave blank locally and the bot generates one and saves it to `data/.session-secret`. Set it explicitly on hosts with an ephemeral filesystem, or dashboard logins reset on every redeploy. |
| `SESSION_ID` | One-time only | Yes | A session ID (`ALPHABOLT~...`) from the pair page or a dashboard export. Imported once, only when the bot has no session yet, then never needed again. Remove it right after the first successful start. |
| `HOST_URL` | Needed for Google login | No | Public URL of the app, no trailing slash. The Google OAuth callback is `<HOST_URL>/auth/google/callback`. Leave unset if you do not use Google login. |
| `GROQ_API_KEY` | Recommended | Yes | Free Groq key for the AI chatbot. Without it the bot falls back to a free public endpoint that only handles short replies. |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | Optional | Yes | Gemini key. Backup AI if Groq is unset or fails. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional | Yes (secret) | Google OAuth for dashboard login and auto contact saving. |
| `GOOGLE_REFRESH_TOKEN` | Optional | Yes | Refresh token for auto contact saving to Google Contacts. |
| `GOOGLE_ALLOWED_EMAILS` | Optional | No | Google emails allowed to sign in to the dashboard, comma-separated. |
| `CONTACT_SAVER_ENABLED`, `CONTACT_TAG` | Optional | No | Auto contact saving switch and tag (default tag `SPM`). On when a refresh token is set. |
| `MODERATORS` | Optional | No | Extra moderator numbers, comma-separated. |
| `REDIS_URL` (or `REDIS_HOST` etc.) | Optional | Yes | Redis for the group metadata cache. Without it the bot uses in-memory caches. |
| `REMOVE_BG_KEY`, `GENIUS_ACCESS_SECRET`, `TWITTER_BEARER_TOKEN`, `SEARCH_ENGINE_KEY`, `GOOGLE_API_KEY_SEARCH` | Optional | Yes | Keys for single commands: removebg, lyric, twitter, image search. |
| `NVIDIA_API_KEY` | Optional | Yes | NVIDIA Build key for heavy one-shot AI tasks. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional | Yes | Telegram log alerts to the owner. |
| `SESSION_STORE`, `SESSION_STORE_PATH` | Optional | No | Where the WhatsApp login is stored: `mongodb` (default) or `file`. See "Session storage" below. |
| `PORT`, `SERVER_PORT` | Set by host | No | HTTP port. Default 8000 locally; Docker examples use 8080. |
| `CORS_ORIGINS` | Optional | No | Extra browser origins allowed to call the API. Leave empty: the dashboard is same-origin. |
| `USE_LOCAL_LLM` | Optional | No | Set false to skip the local Ollama model and use cloud AI only. |
| `ENABLE_EVAL` | Never in production | Yes | Owner-only remote eval (`-test` / `-code`) is full server access. Leave unset. |

The full list, with every football news, goal video, media tool and
forwarding variable, is in `.env.example`. `ENABLE_EVAL` is the only
variable that must never be set on a shared or public host.

## Session storage

The WhatsApp login (creds plus signal keys) lives in one of two
stores. Pick once per deployment; switching stores without migrating
the session logs the bot out.

- **`mongodb` (default, `SESSION_STORE` unset or `mongodb`).** The
  login lives in the `MyBotDataDB` database, `AuthState` collection.
  This is what the live bot uses. It survives restarts, redeploys and
  machine replacements, because the database is separate from the
  app. The dashboard session export and Clear Auth buttons only
  understand this store today.
- **`file` (`SESSION_STORE=file`).** The login lives in files under
  `SESSION_STORE_PATH` (default `data/session/`), one file per key.
  Use it only where the directory sits on a disk that survives
  restarts and redeploys. Keep it out of git and out of any backup
  other people can read: it holds your WhatsApp login. MongoDB is
  still required: the bot will not start without it, because groups,
  members, stats and dashboard logins live there. The file store
  only moves the WhatsApp login keys out of MongoDB, it does not
  remove the database.

The rule per platform:

| Platform | Filesystem | What to use |
|---|---|---|
| Render, Railway, Heroku, Koyeb | Ephemeral: redeploys wipe local files | `mongodb` with hosted MongoDB (Atlas free tier). File store would lose the login on every redeploy. Also set `SESSION_SECRET` explicitly. |
| VPS with Docker | Persistent named volumes | `mongodb` (Atlas or the bundled `local-db` profile) is still the tested path. File store works only if `SESSION_STORE_PATH` is on a mounted volume. |
| VPS with systemd | Persistent local disk | Either store works. `mongodb` with local MongoDB is what the live bot runs. |
| Bot Hosting, Katabump | Files persist between restarts, but a lapsed free server deletes them | `mongodb` with Atlas. Do not trust the panel disk as the only home for your login. |

Moving a session between stores or hosts: export it as a
`SESSION_ID` from the dashboard (Health page) or the pair page on the
deployment that owns it, set `SESSION_STORE` and `SESSION_ID` on the
new deployment, start the bot once, then remove `SESSION_ID`. The
import only runs when the new store is empty, and it refuses a
session whose device identity does not match. Full steps are in
`DATABASE-AND-SESSION-STORAGE.md` and `SESSION-GUIDE.md`. A session
belongs to one device identity: never mix keys from different
devices, and never paste a session from another number.

## Render

Deploy button in the README, or Render Dashboard, New, Blueprint,
connect this repo. `render.yaml` sets up a Docker web service with
the `/health` check and a generated `SESSION_SECRET`. Fill in the
secret variables when asked, deploy, then open the app URL and pair
your number.

Limits: free web services spin down when idle, and a sleeping service
drops the WhatsApp connection. Use a paid instance that does not
sleep for real use. Set `HOST_URL` to your `onrender.com` URL after
the first deploy if you use Google login, or the OAuth callback will
point at `localhost:8000` and fail.

## Heroku

Deploy button in the README. `app.json` pre-lists every variable;
`heroku.yml` builds the web process from the `Dockerfile` and runs
`bun --smol index.js`. Fill in the required variables, deploy, then
open the app URL and pair your number.

Limits: Heroku has no free plan. A new deploy needs a paid dyno (Eco
starts at $5 a month) and a verified account with a card on file.

## Koyeb

Deploy button in the README. Koyeb builds from the `Dockerfile` in
the repo, so nothing else to configure: click the button, fill in the
variables, deploy, then open your app URL and pair your number. The
button declares port 8000, which matches the bot's default port.
There is no `koyeb.yaml` in this repo because Koyeb does not need
one: deployment is configured in the dashboard or the deploy button
URL, and the old `koyeb.yaml` Stacks format is retired.

Limits: pick an instance that stays awake; sleeping instances drop
the WhatsApp connection. Koyeb's free tier has changed over time, so
check the current pricing page before you rely on a free instance.

## Railway (for other deployers, not Alphabolt)

Alphabolt's own Railway account (Holu Tv) was banned on 2026-12-07
for multi-accounting. He does not use Railway, will not appeal, and
uses Render instead. The Railway button, `railway.json` and
`template.json` in this repo are for other people deploying their own
copy of the bot.

For those deployers: click the button, fill in the variables, and
deploy. Railway builds from the `Dockerfile` (`railway.json` is
already set up). Then generate a public domain under Settings,
Networking, and pair your number. `template.json` is the one-click
template spec for publishing your own marketplace template (`railway
templates create` plus `railway templates publish` from a linked CLI
session). If the Variables tab is empty after creating the project
from GitHub, use the Raw Editor (Variables, Raw Editor) and paste the
required variables from the table above (or from `.env.example`),
replacing the placeholder values with your own.

## VPS with Docker (recommended for full control)

```sh
git clone https://github.com/WealthFinanceT/alphabolt-whatsapp-bot.git
cd alphabolt-whatsapp-bot
cp .env.example .env   # fill in your values
docker compose up -d --build
```

No Atlas? Use the bundled database instead:

```sh
# in .env set: MONGODB_KEY=mongodb://mongo:27017/whatsappbot
docker compose --profile local-db up -d --build
```

The dashboard is published on `127.0.0.1:8080` by default. Put
nginx or Caddy in front of it for a public HTTPS URL (an example
nginx config is in `deploy/nginx/wabot.conf`), or change the port
mapping in `docker-compose.yml`. The compose file sets `PORT=8080`
inside the container, which is why the nginx example proxies to
`127.0.0.1:8080`. Check health with `./build.sh health`, follow logs
with `./build.sh logs`.

The word game dictionary is downloaded during the image build, so
the word game works out of the box in Docker. The image never
contains your secrets: `.dockerignore` keeps `.env`, `data/`,
session backups and the dashboard password file out of it.

## VPS without Docker (systemd)

Install Bun, MongoDB, ffmpeg and yt-dlp, then follow the Quick Start
in the README and keep the bot alive with systemd (or pm2, below).

The unit files live in `deploy/systemd/` and are the reinstall
source of truth:

```sh
sudo ./deploy/systemd/install.sh
sudo systemctl start mongod-wa redis-wa whatsapp-bot
journalctl -u whatsapp-bot -f
```

Why the repo copies matter: on Alphabolt's live machine the units
live in `/etc/systemd/system`, and a machine replacement wipes `/etc`
but not the home directory. The MongoDB data directory lives in the
home directory, so the database survives a replacement, but the
services around it do not and must be reinstalled. The watchdog
reinstalls MongoDB, Redis and the bot from these files (see
`DATABASE-AND-SESSION-STORAGE.md`, section 2a). After a replacement,
re-clone the repo and run `install.sh` again instead of recreating
the units by hand. Edit the units in the repo, never only in `/etc`.

The units are Alphabolt's live setup, so they carry his machine's
paths. Each file has a header comment saying what to change on
another machine: the repo folder, the bun binary path, the MongoDB
and Redis paths, and the egress-proxy lines, which only apply to his
host. Skip `redis-wa.service` if you do not want Redis. Skip
`mongod-wa.service` if you use Atlas, and remove the
`Requires=mongod-wa.service` line from `whatsapp-bot.service`.

pm2 alternative (`ecosystem.config.cjs` is included for it):

```sh
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```

The pm2 file runs the bot under Bun, like every other path. (pm2
defaults to Node.js; without the Bun interpreter setting, the news
link shortener would stop working, because it needs Bun.)

## Bot Hosting and Katabump (free panels)

These two have no one-click button. They are panels where you create
a server, upload the code, and start it by hand. The flow is the same
on both:

1. Create a free MongoDB Atlas cluster and copy its connection
   string. Panels do not provide a database.
2. Fork this repo (or download it as a zip from GitHub).
3. Create your server:
   - **Bot Hosting:** sign in at bot-hosting.net, create a new
     Node.js deployment, pick GitHub as the source, and import this
     repo. Set the runtime to Bun and the entry file to `index.js`.
     The Bun runtime runs `bun install` and then `bun run` on the
     entry file.
   - **Katabump:** sign in at dashboard.katabump.com, create a new
     Node.js server, then upload the repo zip (or connect your GitHub
     fork) and extract it. Set the startup command to
     `node index.js`. Do not rely on `npm start` here: the
     `package.json` start script calls `bun`, which the panel's
     Node.js image does not provide.
4. Add your variables in the panel (same list as the table above).
   If the panel gives you a port, set `PORT` to it. The bot also
   accepts `SERVER_PORT`, which is what Bot Hosting hands out.
5. Start the server, open the URL the panel gives you, and pair your
   number from the dashboard.
6. After the first start, run the word game dictionary download in
   the panel console, or the word game will not work (same command as
   Quick Start step 3 in the README):

   ```sh
   curl -sL https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt | tr -d '\r' | awk 'length($0) >= 3 && length($0) <= 15 && $0 ~ /^[a-z]+$/' > features/wordlist.txt
   ```

Limits: the Bot Hosting free plan gives 256 MB of memory and needs a
renewal click every 4 days, or the server stops. Katabump's free plan
is also small (a few hundred MB of RAM) and also needs a renewal
click every 4 days; if it lapses, the server stops at once and its
files are deleted for good a day later, which is another reason to
keep the session in Atlas, not on the panel disk. On Katabump the bot
runs under plain Node.js, which works, but Bun is preferred where the
panel offers it (the football news link shortener needs Bun, so news
links stay long under Node.js).

## Vercel: website only, never the bot

The bot cannot run on Vercel. Vercel runs short-lived serverless
functions; the bot needs one long-lived process holding a persistent
WhatsApp socket. Only the static website (`website/index.html`) is
hosted on Vercel. Do not try to deploy the bot there.

## Pairing your number (all platforms)

1. Open your deployed app URL and log in to the dashboard with your
   `ADMIN_PASSWORD`.
2. Pair your number, either way:
   - **QR code:** your QR code appears on the QR page of your
     deployed dashboard (your app URL). Open it and scan the code
     with WhatsApp (Settings, Linked Devices, Link a Device).
   - **Number code:** in the pairing section of that same dashboard,
     enter your WhatsApp number (country code plus digits). A code
     appears on screen. On your phone: WhatsApp, Settings, Linked
     Devices, Link a Device, Link with phone number instead, then
     enter the code.
3. Done. The session is stored in MongoDB, so you pair once. Send
   `-help` to test.

If you already have a session on another deployment, use the
`SESSION_ID` one-time import instead of pairing again (see "Session
storage" above). Full steps live in `SESSION-GUIDE.md`. If the
session ever expires, clear it from the dashboard (Logout Bot or
Clear Auth) or send `-logout` and reply `yes`, then pair again.

## Health checks

- `GET /health` returns `{"ok": true}`. This only proves the process
  is up. It says nothing about WhatsApp. Render, Railway and the
  Docker healthcheck all use this path.
- `GET /api/status` is public and reports the real state:
  `connected` (WhatsApp linked), `registered` (number registered),
  and `db` (MongoDB ping plus session stats). Use this to tell
  whether the bot is actually online.
- The dashboard Health page (admin login) shows the same status plus
  reconnect, restart, logout, clear-auth, request-pair and get
  session ID actions.

If `/health` answers but `/api/status` says `connected: false`, the
web server is fine and the WhatsApp link is down: check the logs,
then reconnect or re-pair from the dashboard.

## Known limits

- **Render free tier:** services spin down when idle, which drops
  the WhatsApp connection. Use a paid always-on instance.
- **Heroku:** no free plan. Paid dyno and a verified account with a
  card on file are required.
- **Koyeb:** the free tier has changed over time. Check the current
  pricing page before relying on a free instance.
- **Railway:** Alphabolt's account is banned; the Railway files are
  for other deployers. Railway itself needs a paid plan for sustained
  use.
- **Bot Hosting and Katabump:** free plans are small and need a
  renewal click every 4 days. Katabump deletes a lapsed server's
  files a day after expiry.
- **Ephemeral filesystems (Render, Railway, Heroku, Koyeb):** local
  files do not survive redeploys. Use MongoDB session storage and
  set `SESSION_SECRET` explicitly.
- **Vercel:** website only. The bot itself can never run there.
- **Pterodactyl:** no config in this repo yet. The audit flagged it
  as a gap; a panel egg is not included in this release.
- **Windows:** no install guide in this repo yet. Use WSL or Docker
  Desktop on Windows for now.
- **Dashboard session tools:** the session export and Clear Auth
  buttons only understand the MongoDB store today. On a file-store
  deployment they do not work; use the backup tools instead.

## Secrets hygiene

- Never commit `.env`, `data/`, `authstate-backup-*.json`,
  `.admin-password.txt` or a `SESSION_ID` value to git. All of them
  are gitignored. Env vars in `app.json`, `render.yaml`,
  `template.json` and `.env.example` are placeholders and
  descriptions only, never real values.
- The Docker image contains no secrets: `.dockerignore` excludes the
  files above, plus the systemd units and local runtime folders.
- A `SESSION_ID` value can act as the WhatsApp number. Treat it like
  a password: paste it once, remove it after the first start, and
  never send it to anyone.
- Back up the live session before any store move or risky change, and
  check the backup belongs to the same device identity before you
  restore it (see `DATABASE-AND-SESSION-STORAGE.md`, section 2d).
