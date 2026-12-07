# Database and session storage

Stage 6 design doc. It describes what is stored where today, how it can
break, and exactly what Stage 6 changes. Plain English throughout, no
jargon where a plain word works.

## 1. What is stored where today

Everything except a few small local files lives in one MongoDB database,
`MyBotDataDB`. The connection string is `MONGODB_KEY`. The only module
that imports the `mongodb` package is `db/client.js`; every other file
reads the client from there. The live data directory is
`~/workspace/mongo-data`, outside the repo but inside the home directory.

### 1a. The 20 application collections

| Collection | What it holds | How hot it is |
|---|---|---|
| `AuthState` | The WhatsApp login: Baileys creds plus every signal key, one document per key (`{_id, value}`) | Hottest. Read and written on every message |
| `Groups` | One document per group: feature flags, welcome text, blocked commands, member message counts, warnings, chat history | Hottest. Read and written on every group message |
| `Members` | One document per user: message counts, warnings, block state, username, language | Hot. Touched on most messages |
| `ChatLogs` | Logged chat messages per group (dashboard chat history) | Hot. Written on every message |
| `CmdStats` | Per-command usage counts | Hot. Written on every command |
| `Settings` | Small feature switches (`dmChatbot`, contact saver flag) | Warm. Read at startup and on toggle |
| `BotSettings` | Session-heal cooldown (`{_id:"sessionHeal", lastHealAt}`) | Cold. Written only when a heal fires |
| `AuthTable` | Bot-wide settings (`{_id:"bot", youtube_session, disabledGlobally, antiCall}`) | Warm |
| `QuizScores` / `QuizUsedQuestions` | Football quiz points and used questions | Warm during games |
| `NigeriaQuizScores` / `NigeriaQuizUsedQuestions` | Nigeria quiz points and used questions | Warm during games |
| `WhoAmIScores` / `WordGameScores` | Game leaderboards | Warm during games |
| `FootballNewsItems` / `FootballNewsSources` | News dedup and cluster store, per-source health and ETag state | Warm. Written on every poll cycle |
| `SavedContacts` | DM senders already saved to Google Contacts (dedup) | Cold |
| `TelegramGoalPosts` | Goal-video post tracking | Warm during matches |
| `Referrals` | Referral records (helpers exist, no command uses them today) | Cold, possibly unused |
| `Reminders` | Reminders with claim and requeue, plus a compound index | Warm when reminders exist |

One more collection exists but is not application data: `(sessions)`,
managed by `connect-mongo`, holds Express dashboard login sessions with
a 30 day TTL.

### 1b. Local files that hold state

- `data/news-seen.json`: legacy news seen-set, kept only as a migration
  source for the news engine. The live store is `FootballNewsItems`.
- `data/pending-clips.json`: pending goal-clip jobs for live scores.
- `data/.session-secret`: auto-generated dashboard session secret,
  written once at 0600 when `SESSION_SECRET` is unset.
- `data/bolt-voice/`, `data/sticker-reply/`, `data/telegram-goals/`:
  empty temp directories.
- `authstate-backup-*.json` in the repo root: old file dumps of the
  session, December 3 to 6. See section 2d: they are not all the same
  device, and that matters.
- `cache/`: code, not data. In-memory and Redis caches for group
  metadata and user devices. Losing them costs speed, never data.

## 2. How it can break

### 2a. Machine replacement

This VM has been replaced more than once. A replacement wipes `/etc`
(systemd units, service files, certificates) but not the home
directory. The MongoDB data directory lives in the home directory, so
the database itself survives a replacement; the services around it do
not and must be reinstalled (the watchdog reinstalls MongoDB, Redis
and the bot). Two lessons follow. First, anything that must survive a
replacement belongs in the home directory, never in `/etc` or
`/var/lib`. Second, a replacement is still a full restart of the bot,
so the session must be readable from cold storage on boot, with no
manual step, or the bot stays down until someone pairs it again.

### 2b. Accidental wipe

On 2026-12-07 a test called the real `clearMongoDBAuthState()` against
the live database and deleted about 10,020 `AuthState` documents. The
live bot stayed connected from memory and its creds were re-saved (one
document), so the login survived, but the signal keys were gone and
had to be re-negotiated. Root cause: the test mocked the `mongodb`
package, which Bun does not intercept for the bare specifier, so the
real client loaded anyway. The rule since then is absolute: tests mock
`../db/client.js` itself, the one module the code actually reads the
client from, and a guard test proves the fake is active
(`__mockDbClient: true`). Any test that touches session storage and
lacks that guard is a live wipe waiting to happen. `clearAuthState`
and the dashboard Clear Auth button are the same loaded gun in
production: they delete the whole login with one call and no undo.

### 2c. Key desync

WhatsApp sessions rot. A key can go stale, a message can fail to open
with a Bad MAC or decrypt error, and the signal state can drift from
what WhatsApp expects. `features/sessionHeal.js` watches for this: on
repeated decrypt failures it deletes the `session-*` and `sender-key-*`
documents (creds kept, no re-pairing), writes a 30 minute cooldown,
and exits so systemd restarts the bot. Keys then re-negotiate. The
failure mode to respect is a half-healed state: creds from one
generation paired with keys from another. That is why a restore must
never mix keys from different sessions, and why the buffered
non-critical writes in `core/auth.js` are read back from the buffer
first: a get within 5 seconds of a set must see the new value.

### 2d. Backups must match the device

The live bot is WhatsApp device 3, identity
`15519003377:3@s.whatsapp.net`. A first device-3 backup was made on
2026-12-07 (see section 3b), and new ones are made with `-backup` or
from the dashboard Session panel. The old backup files on disk are
from device 1 (December 3) and device 2 (December 6). Restoring a
device-1 or device-2 backup onto the live login would not restore
anything: it would replace working keys with keys from a different
device, break the login, and could log the number out elsewhere.
Rule: a session belongs to one device identity. Backups, restores,
exports and migrations must all check that identity, and refuse when
it does not match. The restore tool enforces this; the rule is
restated wherever a session moves.

### 2e. MongoDB is a single point of failure

Today the login exists in exactly one place: the `AuthState`
collection of one MongoDB database. If that database is lost, corrupt
or unreachable, the bot cannot start as a linked device and someone
must pair it again from scratch. Nothing in the repo before Stage 6
offered a second home for the session.

## 3. What Stage 6 changes

Stage 6 has three workers. This section is the contract between them:
what each one builds, and what it promises the others.

### 3a. This worker: pluggable session storage (done)

The WhatsApp login no longer has to live in MongoDB. A store factory
(`utils/sessionStore.js`) picks the store from the environment, and
both stores expose the exact interface Baileys expects:

```js
useAuthState() -> { state: { creds, keys: { get, set } }, saveCreds, cleanup }
```

plus `clear()` and `getStats()` helpers with the same result shapes.

**The two stores.**

- `mongodb` (default). The code that used to live in `core/auth.js`,
  moved into the factory unchanged in behaviour. Database
  `MyBotDataDB`, collection `AuthState`, documents `{_id, value}`,
  values serialised with Baileys `BufferJSON`. When `SESSION_STORE`
  is unset, the bot behaves exactly as before.
- `file`. New backend (`utils/fileSessionStore.js`). One directory,
  default `data/session/`, configurable with `SESSION_STORE_PATH`.
  One file per key: `creds.json` for the login, `<key>.json` for each
  signal key (`pre-key-1.json`, `session-<id>.json`, and so on). This
  matches the layout Baileys' own `useMultiFileAuthState` writes, so
  the same tooling can pack a session directory into a `SESSION_ID`.

**Why one file per key, not one big JSON file.** A write touches only
the key that changed, never the whole session. A torn or corrupt file
can only ever lose one key, never the login. The creds file is the
only irreplaceable piece, and it gets its own file. A single file
would need a full rewrite on every key change, and one bad write
would destroy every key at once.

**Write behaviour, identical in both stores.** Critical keys
(`creds`, `session*`, `pre-key*`, `sender-key*`) are written
immediately. Other keys are buffered and flushed every 5 seconds or
at 500 entries, and a get first checks the buffer so a read within 5
seconds of a write sees the new value. A null value from Baileys
means delete: the buffered write is dropped first so it cannot
resurrect the key, then the key is removed. `saveCreds` writes the
creds immediately. `cleanup` stops the flush timer and flushes what
is left.

**Atomic writes in the file store.** Every file write goes to a temp
file in the same directory, is fsynced, then renamed over the target.
A rename is atomic on the filesystems this bot runs on, so the target
file is always either the old complete value or the new complete
value, never half a write. A crash mid-write leaves only a temp file
behind; the next start deletes stale temp files and never reads them.
Key names are validated before use (letters, digits, dot, dash,
underscore only), so a crafted key name can never escape the session
directory.

**Failure behaviour in the file store.** A storage failure fails
loudly: it throws, it never silently drops session data. One
exception is deliberate: a corrupt non-creds key file is quarantined
aside (renamed to `<name>.corrupt-<timestamp>`, never deleted) and
treated as missing, because WhatsApp can re-negotiate that one key.
A corrupt creds file is fatal and throws at startup, because the
login is irreplaceable and starting with fresh creds would silently
throw the login away.

**SESSION_ID import, identical in both stores.** When the store has
no creds yet and `SESSION_ID` is set, the value is decoded and
validated (`utils/sessionBundle.js`) before anything is written. A
malformed, wrong-version, unregistered or non-`ALPHABOLT~` value is
refused with a clear log line and the bot carries on so it can pair
normally. An existing session is never overwritten. The import logic
is one shared helper (`importSessionIdIfNeeded`) so the two stores
cannot drift apart.

**Wiring.** `core/auth.js` is now a thin layer over the factory. Its
exports are unchanged: `useMongoDBAuthState`, `useSessionAuthState`,
`clearMongoDBAuthState`, `getAuthStateStats`. The socket calls
`useMongoDBAuthState()`, which now routes through the factory, so
setting `SESSION_STORE=file` takes effect on the next restart with
no socket change. `clearMongoDBAuthState` and `getAuthStateStats`
stay MongoDB-only by design; the file store has its own equivalents
(`clearFileAuthState`, `getFileAuthStateStats`) and the factory
dispatches `clear()` and `getStats()` to whichever store is
configured. No command file was touched, and every existing command
works as before.

**Tests.** `tests/sessionStore.test.js`, 29 tests, all using temp
dirs and a fake `db/client.js`, never the live database: env
selection (mongodb default, file when set, unknown values fail
loudly), file-store round trip across fresh instances, interface
parity between the two stores against the same scenario, atomic
writes (no temp files left, a torn temp file from a simulated crash
is ignored and cleaned up, concurrent writes never leave a partial
file), `SESSION_ID` import into the file store (valid import,
existing session never overwritten, invalid and non-`ALPHABOLT~`
values refused with nothing written), the `core/auth.js` wiring, and
the mock guard test proving the fake database client is active.

**What this worker deliberately does not change.** The other 19
collections stay in MongoDB. The dashboard session export still reads
the MongoDB `AuthState` collection directly, so export only works
while the store is MongoDB: a file-store bot gets a plain 501 saying
to use the session backup instead. Clear Auth and Logout Bot now
clear the session through the configured store, so they work for both
stores. Making the export store-aware is still follow-up work. No
restart, deploy or GitHub push was done, and the live database was
never touched.

### 3b. Sibling worker: backup and restore system (done)

The backup and restore tools are built and live. The backup tool
takes a scheduled and on-demand snapshot of the session, stores it
where a machine replacement cannot take it with it, and records
which device identity the snapshot belongs to. The restore tool puts
a snapshot back only after checking that identity: a migrated or
restored session keeps its device identity, a snapshot from a
different device is refused rather than applied, and keys from two
devices are never mixed into one store. Restore is explicit and
logged, never automatic, and it refuses to run while the bot is
connected with a live session unless the operator confirms the bot
is stopped. Migration between stores goes through these tools:
export from the old store, import into the new one, with the
identity check in the middle.

What exists now: the `-backup` and `-restore` owner commands, the
dashboard Session panel (`dashboard/src/pages/Session.jsx`) with
backup list, new backup, and a guarded restore with a confirm step,
and the tests `tests/sessionBackup.test.js` (15 tests) and
`tests/sessionRestore.test.js` (18 tests). The first device-3 backup
was made on 2026-12-07, and a guarded restore later added back
missing documents without touching the live creds.

### 3c. Sibling worker: database health (done, dashboard wiring open)

The database health checks are built and live as the `-dbcheck`
owner command (`commands/owner/dbcheck.js`, 7 tests in
`tests/dbHealth.test.js`). They are read-only checks over
`MyBotDataDB` that report, never mutate. They cover whether the
database answers at all, how many documents each collection holds
and how fast the hot ones are growing, whether the `Groups`
`members.id` index is present and being used, and whether the
`AuthState` collection looks sane (one creds document, key counts in
the expected range, no orphaned generations). The checks never write
to `AuthState` and never log session material. What is still open:
the results do not yet reach the dashboard health page or the owner
as an alert; today they are only available by running `-dbcheck`.

## 4. Choosing a store and moving between stores

### 4a. How a deployer chooses

- Pick `mongodb` (or leave `SESSION_STORE` unset) when the deployment
  already has MongoDB, which is every deployment today, including the
  live bot. It is the default, the tested path, and the only store
  the dashboard session tools understand today.
- Pick `file` when the deployment has no database, or when the
  deployer wants the login on disk next to the bot, for example a
  small VPS or a container with a mounted volume. Set
  `SESSION_STORE=file` and, if the default `data/session/` is wrong
  for that host, `SESSION_STORE_PATH` to a directory that survives
  restarts and redeploys. Keep that directory out of git and out of
  any backup other people can read: it holds the WhatsApp login.
- Do not pick a store per restart. The store is chosen once per
  deployment. Switching stores without migrating the session logs
  the bot out: the new store starts empty and the bot waits for a
  pairing.

### 4b. Moving a session between stores

1. Back up the live session first with `-backup` or from the
   dashboard Session panel, and keep the backup somewhere safe and
   private.
2. Export the session as a `SESSION_ID` from the deployment that
   owns it. The exported value belongs to that device identity.
3. On the new deployment, set `SESSION_STORE` to the new store and
   paste the `SESSION_ID` value once, then start the bot. It imports
   the session only when the new store is empty, then never needs
   the variable again.
4. Remove `SESSION_ID` from the deployment settings right after that
   first successful start. Anyone holding that value can act as the
   WhatsApp number.
5. Check the dashboard shows the bot connected as the same number
   before deleting the old store. If the identity does not match,
   stop: the restore step refuses a mismatched identity, and that
   refusal is the safety net working, not a bug.

Rules that never bend: a migrated session keeps its device identity;
never mix keys between devices; never paste a session from another
number; never commit a session directory, a backup file or a
`SESSION_ID` value to git.

## 5. What still needs Alphabolt

- A live test after the next restart: set nothing, confirm the bot
  starts on MongoDB exactly as before, then in a test deployment set
  `SESSION_STORE=file`, pair once, restart, and confirm the login
  survives. Do not force a restart of the live bot for this; wait for
  a natural restart window.
- Fresh device-3 backups on a regular basis. The first one was made
  on 2026-12-07 with the backup tool; keep making them with
  `-backup` or from the dashboard Session panel, and keep them
  somewhere a machine replacement cannot take.
- A decision on the dashboard: its session export still assumes
  MongoDB (a file-store bot gets a plain 501). Clear Auth and Logout
  Bot already work through the configured store. Either the export
  learns the configured store, or it keeps saying so plainly when
  the store is `file`.
