# Dashboard (Stage 8)

The dashboard is the web panel for the bot. It runs on the same machine as
the bot at `http://localhost:8000/admin` and is protected by the admin
password (`ADMIN_PASSWORD`). It is a React app (`dashboard/src`, built with
Vite into `public/app/`). Every button below calls an API route in
`routes/admin.js` through the wrappers in `dashboard/src/lib/api.js`. All
API calls send the admin login cookie, and every admin route refuses the
request when that login is missing.

No page in the dashboard ever shows session keys, passwords, tokens, or
other secrets. The Get Session ID button is the one exception on purpose:
it shows the session string once so the owner can copy it into another
deploy, and the string is never logged or saved anywhere by the panel.

## What the dashboard shows today

### Dashboard page (`/`)

The overview. It shows whether the bot is connected to WhatsApp, how many
groups and members the bot knows, how long the bot has been running, and
the newest activity. It uses `GET /api/admin/stats` for the counts and
`GET /api/admin/activity` for the activity feed. Live log lines and status
changes arrive over the WebSocket connection.

### Commands page (`/commands`)

Every command the bot knows, grouped by who can use it: public, group
members, group admins, owner. Each command can be turned off for everyone
with one switch. It uses `GET /api/admin/commands` to list them and
`PATCH /api/admin/commands/:cmd` to turn one off or on.

### Groups page (`/groups`)

Every group the bot is in, with its name, message count, and whether the
bot is active there. Opening a group shows its members and its recent chat
history. Each group has switches for Bot Active, Chatbot, and (new in
Stage 8) Football News, Live Scores, and Language. It uses
`GET /api/admin/groups` to list groups,
`PATCH /api/admin/groups/:jid` to change a setting,
`GET /api/admin/groups/:jid/members` for members, and
`GET /api/admin/groups/:jid/chat-history` for recent messages.

### Members page (`/members`)

Every person the bot has seen, sorted by message count, with search and
pages. A member can be blocked or unblocked, and their warnings or message
counts can be reset. It uses `GET /api/admin/members` and
`PATCH /api/admin/members/:jid`.

### Analytics page (`/analytics`)

The ten most active groups, the ten most active members, a breakdown of
message types (text, image, video, sticker, PDF), and totals. It uses
`GET /api/admin/analytics`.

### Broadcast page (`/broadcast`)

Sends one message to every group where the bot is active, or to a chosen
list of chats. It uses `POST /api/admin/broadcast`.

### Direct Message page (`/dm`)

Sends one WhatsApp message to one chat from the bot. It uses
`POST /api/admin/dm`.

### Logs page (`/logs`)

The bot's recent log lines, live over the WebSocket connection, with a
filter by level (info, warning, error). It uses `GET /api/admin/logs`.

### Health page (`/health`)

The connection state in plain English (connected, not connected, or needs
pairing), uptime, memory use, and the buttons that manage the connection:
Reconnect, Restart, Logout Bot, Clear Auth, Request Pairing Code, and Get
Session ID (with download). It polls `GET /api/status` every few seconds
and uses `GET /api/admin/bot/health`,
`POST /api/admin/reconnect`, `POST /api/admin/restart`,
`POST /api/admin/logout-bot`, `POST /api/admin/clear-auth`,
`POST /api/admin/request-pair`, and `GET /api/admin/session-id`.

### Settings page (`/settings`)

Today this page only holds the YouTube download cookies. It uses
`GET /api/admin/yt-cookies` and `POST /api/admin/yt-cookies`.

### Login page (`/login`)

The login page shows the password form and, when Google login is
configured, a Sign in with Google button. It uses
`POST /api/admin/login` and `GET /api/admin/me`.

## What Stage 8 added

Stage 8 added backend support for three new panels, and the pages are
built: Session (`dashboard/src/pages/Session.jsx`) and Plugins
(`dashboard/src/pages/Plugins.jsx`), both routed in the dashboard.
This section documents them.

### Session panel

A panel for the WhatsApp login session: which store holds it, how many
session records exist, the list of session backups on disk, a button to
make a new backup, and a guarded restore with a confirm step. It does not
change the Get Session ID flow from Stage 3.

Endpoints:

- `GET /api/status` (already existed, extended): now also returns
  `db.store`, which is `mongodb` or `file`, and `db.authState` now comes
  from the configured store instead of always from MongoDB.
- `GET /api/admin/session/backups`: the backup files on disk, newest
  first. Each entry has `fileName`, `identity` (the phone number and
  device, for example `15519003377:3@s.whatsapp.net`), `documentCount`,
  `createdAt`, `storeType`, and `format`. `identity` and `documentCount`
  are null when a file cannot be read. No backup contents are ever
  returned.
- `POST /api/admin/session/backups`: makes a new backup of the live
  session. Returns `fileName`, `identity`, `documentCount`, and
  `createdAt`. It refuses with a plain English error when the session
  identity cannot be read, so a backup is never written without knowing
  which device it belongs to. Old backups are rotated the same way as
  the `-backup` command.
- `POST /api/admin/session/restore/preview` with `{ fileName }`: reads
  the backup and the live session identity and checks them against each
  other. Nothing is written. When the identities match it returns a
  one use token (good for 60 seconds) plus `backupIdentity`,
  `documentCount`, `createdAt`, and `liveIdentity` for the confirm
  screen. When they do not match it returns `matches: false` with both
  identities and a plain English reason, and no token.
- `POST /api/admin/session/restore/confirm` with `{ token }`: runs the
  restore. Only documents missing from the live session are added. The
  live creds are never touched, and the creds are checked before and
  after. Returns `insertedCount`, `skippedCount`, `totalInBackup`,
  `liveTotalAfter`, `credsUnchanged`, and a plain English `message`.

### Plugins panel

A panel for the plugin system from Stage 4: the installed plugins with
their status, the trusted source list, install from a URL with a warning
and a confirm step, remove, reload, and turn on or off.

Endpoints:

- `GET /api/admin/plugins`: installed plugins and the trusted source
  list. Each plugin has `name`, `version`, `description`, `category`,
  `author`, `commands`, `status` (`loaded`, `disabled`, or `failed`),
  `enabled`, `sourceUrl`, `installedAt`, and `failureReason` when it
  failed to load.
- `POST /api/admin/plugins/install/preview` with `{ url, name }`:
  checks the URL and the allowlist and works out the plugin name.
  Nothing is downloaded. Returns a one use token (good for 60 seconds)
  plus `url`, `name`, `file`, and the `warning` text the panel must show
  before confirming. The warning says what a plugin can and cannot do,
  and that the checks are a tripwire, not a sandbox.
- `POST /api/admin/plugins/install/confirm` with `{ token }`: downloads
  and installs the plugin. The same rules apply as the `-install`
  command: the source must be on the allowlist, the file is scanned for
  banned patterns, missing packages refuse the install, and the checksum
  is recorded. Returns the installed plugin.
- `POST /api/admin/plugins/:name/remove`: unregisters the plugin,
  deletes its file, and removes its saved settings. Returns `{ ok: true,
  name }`.
- `POST /api/admin/plugins/:name/reload`: reloads the plugin from its
  file and checks the checksum again. Returns `{ ok: true, name,
  commands }`, or a plain English error when the file changed or cannot
  load.
- `POST /api/admin/plugins/:name/enabled` with `{ enabled }`: turns a
  plugin on or off. Returns the updated plugin.

### Health page extras

`GET /api/admin/bot/health` now also returns:

- `commandCounts`: `files` (one entry per registered command file,
  plugins included) and `keys` (the total number of registered command
  names), plus `byBucket` with the count for public, members, admins,
  and owner. Both numbers are computed live from the registry, never
  hardcoded.
- `recentErrors`: the newest 20 error level log lines, each with `ts`
  and `message`, taken from the same ring buffer that feeds the Logs
  page. No new log store was added.

### Language and feature toggles (Groups page)

- `GET /api/admin/languages`: the six languages the bot can reply in
  (`en`, `ha`, `fr`, `es`, `pt`, `hi`) with their display names, plus
  the default `en`.
- `PATCH /api/admin/groups/:jid` now also accepts `lang` (one of the six
  codes, checked on the server), `isNewsOn` (football news for the
  group), and `isLiveScoreOn` (live score updates for the group). The
  chatbot switch (`isChatBotOn`) already existed. A language change
  takes effect at once; the server clears the language cache when it
  saves.

## Endpoint reference for the new and changed endpoints

| Endpoint | Method | Returns |
| --- | --- | --- |
| `/api/status` | GET | `connected`, `registered`, `db` with `ok`, `store`, `authState` (`total`, `byType`) |
| `/api/admin/session/backups` | GET | `store`, `backups` list with file name, identity, document count, created date |
| `/api/admin/session/backups` | POST | `fileName`, `identity`, `documentCount`, `createdAt` |
| `/api/admin/session/restore/preview` | POST | token and identities when they match, or `matches: false` with both identities |
| `/api/admin/session/restore/confirm` | POST | `insertedCount`, `skippedCount`, `liveTotalAfter`, `credsUnchanged`, `message` |
| `/api/admin/plugins` | GET | `plugins` list with status, `sources` allowlist |
| `/api/admin/plugins/install/preview` | POST | token, `url`, `name`, `file`, `warning` |
| `/api/admin/plugins/install/confirm` | POST | the installed plugin |
| `/api/admin/plugins/:name/remove` | POST | `{ ok: true, name }` |
| `/api/admin/plugins/:name/reload` | POST | `{ ok: true, name, commands }` |
| `/api/admin/plugins/:name/enabled` | POST | the updated plugin |
| `/api/admin/languages` | GET | `languages` with display names, `default` |
| `/api/admin/bot/health` | GET | now also `commandCounts` and `recentErrors` |
| `/api/admin/groups/:jid` | PATCH | now also accepts `lang`, `isNewsOn`, `isLiveScoreOn` |

## What degrades gracefully when an endpoint is unavailable

Every new endpoint needs the admin login. When the login is missing or
expired, the server answers 401 and the panel should send the owner back
to the login page, exactly like the existing pages do.

- Session backups list fails: the panel should show "Could not load the
  backups." and keep the rest of the page working. A missing backup
  directory is not an error: it means there are no backups yet, and the
  list comes back empty.
- Making a backup fails: the panel should show the server's plain
  English error. The usual cause is that the live session has no saved
  creds, so its identity is unknown.
- Restore preview fails: the panel should show the server's plain
  English error and offer no confirm button. A wrong device backup is
  not an error page: the preview answers with `matches: false`, both
  identities, and a reason, and the panel should show that.
- Restore confirm fails or the token expired: the panel should show the
  server's error and ask the owner to preview the backup again. Nothing
  is half restored: the identity check runs before any write, and the
  restore itself only adds missing documents.
- Session export on a file store bot: `GET /api/admin/session-id`
  answers 501 with a plain English error saying export needs MongoDB
  and to use the session backup instead. The Get Session ID button
  should be disabled with that message when `db.store` is `file`. On a
  MongoDB bot the flow is unchanged from Stage 3.
- Plugins list fails: the panel should show "Could not load the
  plugins." and keep the rest of the page working. An empty list means
  no plugins are installed, which is normal.
- Plugin install preview fails: the panel should show the server's
  plain English error. The usual causes are a bad URL, a source that is
  not on the allowlist, or a name that cannot be worked out.
- Plugin install confirm fails: the panel should show the server's
  plain English error. A plugin that installed but failed to load is
  still listed, with status `failed` and the reason in `failureReason`.
- Plugin remove, reload, or enable fails: the panel should show the
  server's plain English error and refresh the list, since the list is
  the source of truth.
- Health extras missing: `commandCounts` and `recentErrors` are extra
  fields on an existing endpoint. If they are absent (for example an old
  server build), the Health page should hide those two blocks and keep
  showing uptime, memory, and connection state.
- Languages list fails: the Groups page should keep its existing
  switches working and hide the language picker. The language codes are
  still checked on the server, so a bad code can never be saved.
- Any endpoint returns 500: the panel should show the server's plain
  English error text. A failing endpoint never crashes the server, and
  the other panels keep working.

## Notes for Worker B

- The restore and install confirm tokens live only in server memory and
  last 60 seconds. A server restart cancels any pending confirm, so the
  panel should treat a 400 on confirm as "preview again".
- Backup and plugin file names come from the server. The panel must send
  back exactly the `fileName` or `name` it received, never a path typed
  by hand.
- The Session panel should show the store (`db.store` from
  `/api/status`) next to the session counts, so the owner can see at a
  glance whether the session lives in MongoDB or in files.
- Clear Auth and Logout Bot now clear the session through the configured
  store, so they work for both MongoDB and file store bots. Their
  buttons and messages are unchanged.
