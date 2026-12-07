# Queen-Riam pairing method vs Alphabolt pairing

Research only. No code was copied from Queen-Riam, no Queen-Riam server
was visited, and no session, key, or secret is pasted in this file.

Sources: the public repo https://github.com/Dev-Kango/Queen-Riam
(cloned to /tmp for reading only), its README, .env.example,
settings.js, lib/sessionManager.js, lib/authState.js, and
plugins/pair.js. The repo's main files (index.js, main.js) are
obfuscated, so they were not read. Where the readable files do not
say something, this file says so instead of guessing.

Alphabolt side sources: ~/workspace/alphabolt-pair-site/pair-backend/lib/sessionBundle.js
and ~/workspace/alphabolt-pair-site/bot-integration/SESSION_ID-IMPORT.md.

## 1. Queen-Riam deployer pairing flow, step by step

1. Deploy the bot. README offers one-click buttons for Heroku, Railway,
   Render, Koyeb, Bot-Hosting, and KataBump, plus VPS or Pterodactyl
   with git clone, npm install, copy .env.example to .env, npm start.
2. Get a session ID. The README has a "Get Session ID" button that
   points to the author's pairing site, pair.officialkango.online.
   (Per the task rules, that site was not visited, used, or signed
   into. What follows about it comes only from the repo docs.)
3. On the pairing site the deployer enters their WhatsApp number and
   gets an 8 digit pairing code, shown grouped as XXXX-XXXX. They type
   that code into WhatsApp under Linked Devices to link the bot.
4. The site hands back a session string. The deployer copies it.
5. The deployer pastes the session string into the SESSION_ID variable
   in .env or in the hosting platform's environment settings, then
   starts or redeploys the bot. The bot connects as their number.

Alternative paths that need no pairing site:

- Leave SESSION_ID blank and set OWNER_NUMBER. On first boot the bot
  generates a pairing code itself in the terminal using Baileys
  requestPairingCode, and the deployer types that code into WhatsApp.
- From an already linked bot, the owner can send the in-chat command
  `.pair <number>` and the bot generates a pairing code for that extra
  number. Queen-Riam can run several numbers in one bot instance, one
  session folder per number under ./session/<number>/.

Pairing code mechanics, from lib/sessionManager.js: wait 3 seconds for
the connection handshake to settle, request the code, retry up to 3
times with a fresh socket on failure, 30 second timeout per attempt.
Once the number links, the bot sends it a WhatsApp welcome message
saying the number is now linked and to try .ping or .menu.

## 2. Session formats Queen-Riam produces

Two formats are accepted in SESSION_ID, stated in settings.js and
.env.example:

- `RIAM~<base64-encoded-session-json>` : the session data as base64 JSON.
- `Queen~<MEGA-file-id>` : a file id on MEGA. The bot downloads the
  session file from MEGA (the repo depends on the megajs package) and
  uses it. The exact inner JSON layout of the RIAM~ payload is not
  described in any readable file, so it is not documented here.

Session storage after linking: by default a folder on disk
(./session/<number>/ with creds.json and key files). On hosts that wipe
files on restart (Render free, Heroku, Railway) the deployer sets
DB_TYPE to sqlite, postgres, mysql, mongodb, supabase, or redis, with
the matching connection variable. A saved database session always wins
over a SESSION_ID import, so the string is only used on first boot.

## 3. What Alphabolt's setup already matches

- Pairing code: same Baileys pairing code method. The deployer enters
  their number, gets a code, types it into WhatsApp.
- QR fallback: Alphabolt's bot also offers QR scan or pairing code on
  its own dashboard when no SESSION_ID is set.
- One-time session string: after linking, Alphabolt's pair-backend packs
  the throwaway Baileys auth folder into one string,
  `ALPHABOLT~<base64url of JSON { v: 1, creds, keys }>`, where creds is
  the parsed creds.json and keys holds every other auth JSON file.
  The page shows it once and the deployer copies it.
- SESSION_ID env var boot: the deployer pastes the string as SESSION_ID
  (Railway example in SESSION_ID-IMPORT.md), redeploys, and the bot
  imports it into MongoDB AuthState only if no session exists yet. It
  can never overwrite a live session, and it is ignored after the first
  successful boot. After that the session lives in MongoDB, which is
  the same job Queen-Riam's DB_TYPE backends do.
- Own server: Alphabolt's pairing page and pair-backend run on his own
  services (pair-backend on Render), not on a third party author's
  server. Queen-Riam's pairing site belongs to its author, so a
  deployer's session creds pass through the author's server. Alphabolt
  keeping this on his own server is the safer arrangement.

## 4. What is still different or missing

- Two formats vs one. Queen-Riam accepts RIAM~ and Queen~. Alphabolt
  accepts only ALPHABOLT~. A RIAM~ or Queen~ string will not work in
  Alphabolt's bot. That is expected, since the formats are not
  compatible, but a deployer coming from Queen-Riam may try pasting one.
- No MEGA file id format. Alphabolt has no equivalent of Queen~. This
  is a difference, not a loss: it avoids depending on a third party
  file host for session delivery.
- No welcome message. Queen-Riam sends the linked number a WhatsApp
  message confirming the link. Alphabolt's flow shows the session
  string on the page, but nothing in the docs says the deployer gets a
  WhatsApp confirmation that the link worked.
- No in-bot extra-number pairing. Queen-Riam's `.pair` command links
  extra numbers without redeploying. Alphabolt's bot is single number:
  one SESSION_ID, one MongoDB session. This is a design difference,
  not a bug, but it is worth stating on the pair page so deployers do
  not expect multi-number support.
- No documented fallback wording for a bad string. Queen-Riam's docs
  state plainly what happens with a blank SESSION_ID (auto pairing
  code from OWNER_NUMBER). Alphabolt's docs state a missing or malformed
  SESSION_ID falls back to QR or pairing code on the dashboard, which
  matches. No gap here.
- Pair page availability. The pairing page itself is the deployer front
  door. At the time of writing, the page lives on the bot site and the
  alphalogs.site address is not attached until a transfer lock lifts.
  That is a deployment status point, not a method difference, but if
  the page is down, deployers have no pairing path at all.

## 5. Small safe proposals (proposal only, nothing implemented)

1. Send a short WhatsApp confirmation to the deployer once their number
   links on the pair page, like Queen-Riam's welcome message, so they
   know the link worked before they copy the session string.
2. Add one line on the pair page: "Session strings from other bots
   (RIAM~ or Queen~) do not work here. Pair fresh on this page to get
   an ALPHABOLT~ string." This prevents support questions from
   deployers who arrive with a Queen-Riam string.
3. Add one line on the pair page stating the bot links one WhatsApp
   number only, so deployers do not expect Queen-Riam style
   multi-number pairing.
4. No change to the session format. The versioned ALPHABOLT~ bundle
   (v: 1, creds plus keys, base64url) is already cleaner than the
   unversioned RIAM~ base64 JSON described in Queen-Riam's docs, and
   the one-time import rule is already safer than re-importing on
   every boot.
