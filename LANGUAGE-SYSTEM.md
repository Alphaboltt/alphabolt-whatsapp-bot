# Alphabolt Language System (Stage 5)

The bot's multi-language foundation. One lookup function, `t()`, for every
user-facing string the bot sends, six languages, and a per-group / per-user
language setting. Stage 5 wires the core surface only; later workers add
their own keys on top of this system without touching it.

## Supported languages

| Code | Language | Native name |
|------|----------|-------------|
| `en` | English | English |
| `ha` | Hausa | Hausa |
| `fr` | French | Français |
| `es` | Spanish | Español |
| `pt` | Portuguese | Português |
| `hi` | Hindi | हिन्दी |

English is the default and the fallback. A user who never sets a language
sees exactly the English the bot always showed.

## Files

- `utils/i18n.js`: `SUPPORTED_LANGS`, `t()`, `getLang()`, `setLang()`,
  `mergeTranslationManifest()`, `clearLangCache()`, `LANG_CACHE_TTL_MS`.
  It resolves the `Groups` / `Members` collections from the shared
  MongoDB client (`db/client.js`, database `MyBotDataDB`) via dynamic
  import, not from the db helpers' module-level bindings: `bun test`
  shares one module cache across test files, so another file may already
  have loaded those helpers bound to its own fake client. Resolving
  fresh always uses the client this caller sees, and it keeps the live
  database out of tests. In production the dispatcher has already
  loaded the real client, so this is just a registry lookup.
- `lang/en.json`, `lang/ha.json`, `lang/fr.json`, `lang/es.json`,
  `lang/pt.json`, `lang/hi.json`: nested JSON, dot-path keys.
- `lang/stage5-<area>.translations.json`: translation manifests delivered
  by later workers (see below). Loaded automatically at import time.
- `commands/public/language.js`: the `-language` / `-lang` command.

## The API contract (exact)

```js
import { SUPPORTED_LANGS, t, getLang, setLang } from "../utils/i18n.js";

// Look a string up. Never throws.
t(key, lang = "en", vars = {}, fallback = null)

// Resolve the language for one message. Never throws; fail-open to "en".
await getLang(chatJid, senderJid)

// Write a language setting. Throws on an invalid scope or code.
await setLang(scope, id, code)   // scope: "group" | "user"
```

### `t(key, lang, vars, fallback)`

- `key` is a dot path, e.g. `"common.error"` or `"stage5.games.quizTitle"`.
- `lang` is a language code. Anything unsupported falls back to English.
- `vars` replaces `{name}` style placeholders, e.g.
  `t("menu.hello", "en", { name: "Smar" })` gives `"Hello, Smar!"`.
  A placeholder with no matching var is left as-is, so a typo never eats
  the sentence.
- Lookup order: the requested language, then English, then `fallback`,
  then the key itself.
- **Never throws.** A broken lookup returns the key, never a crash. A
  feature that throws must fail alone and never take the bot down.

### `getLang(chatJid, senderJid)`

Resolution order, first hit wins:

1. **Per-group setting**: `Groups.<chatJid>.lang`, when the chat is a
   group (`@g.us`). The group language beats the sender's own language.
2. **Per-user setting**: `Members.<senderJid>.lang`.
3. **Default `"en"`**.

Results are cached in memory for **5 minutes** (`LANG_CACHE_TTL_MS`) under
the key `"chatJid|senderJid"`, so dispatch costs no database read per
message. `setLang()` invalidates every cached entry that could carry the
changed id. `clearLangCache()` drops the whole cache (tests, admin tooling).

Fail-open: any database error returns `"en"`. A stored value that is not a
supported code is ignored, exactly as if nothing was stored.

### `setLang(scope, id, code)`

- `scope` is `"group"` (writes `Groups.<id>.lang`) or `"user"` (writes
  `Members.<id>.lang`). Anything else throws.
- `code` must be in `SUPPORTED_LANGS`; anything else throws, so the caller
  can tell the user the code was wrong.
- A database error throws; the caller replies with a translated error
  instead of crashing.
- The target document is expected to exist already: the dispatcher creates
  the member document (upsert) and the group document (on first metadata
  fetch) before any command runs, exactly like the `-toggle` command
  assumes. If the document does not exist, the write matches nothing and
  the language stays English.

### The dispatcher hook

`core/messages.js` resolves the language **once per incoming message**
(`getLang(from, senderJid)`, wrapped so a failure falls back to `"en"`)
and attaches it as `msgInfoObj.lang`. Command handlers read
`msgInfoObj.lang` (falling back to `getLang()` themselves if it is absent)
and pass it to `t()`. No other dispatch behaviour changed.

## The `-language` command

Public bucket, in-handler role checks (anyone may run it; setting is
guarded):

- `-language`: lists the six languages, the current language for this
  chat/user, and which scope a set would affect.
- `-language <code>`: sets it. In a **group** this sets the GROUP
  language and only group admins, moderators or the owner may do it. In a
  **DM** anyone sets their OWN language.
- Alias: `-lang`.
- Every reply goes through `t()`, and the success reply is written in the
  language that was just set, so the user sees it work immediately.

## Key-naming convention (for feature workers)

All new keys added after Stage 5 live under one namespace:

```
stage5.<area>.<key>
```

- `<area>` is a short lowercase word for the feature area:
  `group`, `ai`, `downloads`, `games`, `utility`, `automation`, ...
- `<key>` is a short camelCase or snake name for the string:
  `quizTitle`, `noPermission`, `downloadStarted`, ...
- Examples: `stage5.games.quizTitle`, `stage5.group.moveDone`,
  `stage5.ai.imaginePrompt`.
- Core keys added in Stage 5 keep their existing names (`common.*`,
  `menu.*`, `help.*`, `language.*`, `toggle.*`). Do not rename them, and
  do not put new keys under those prefixes unless the string really
  belongs to that core surface.
- Keep keys stable once shipped: a key is an address other code reads. If
  the wording changes, change the value, not the key.
- Placeholders are `{name}` style and must be spelled the same in every
  language. If a translation drops a placeholder, the English value is
  used for that placeholder position only in the sense that the raw
  `{name}` text stays visible: check every language renders the
  placeholders it is given.

## How later workers add keys: the translation manifest

Feature workers do **not** edit `lang/<code>.json` directly. They
deliver one manifest file per feature area. Two manifests already
ship with the bot as examples: `lang/stage5-features.translations.json`
and `lang/stage5-groups.translations.json`.

```
lang/stage5-<area>.translations.json
```

Format: one JSON object. Top-level keys are language codes; each value is
a **flat map** from full dot-path key to translated string.

```json
{
  "en": {
    "stage5.games.quizTitle": "Football Quiz",
    "stage5.games.quizJoin": "Type {prefix}quiz join to play."
  },
  "ha": {
    "stage5.games.quizTitle": "Tambayar Kwallon Kafa",
    "stage5.games.quizJoin": "Rubuta {prefix}quiz join don yin wasa."
  },
  "fr": {
    "stage5.games.quizTitle": "Quiz de football",
    "stage5.games.quizJoin": "Tapez {prefix}quiz join pour jouer."
  },
  "es": { "...": "..." },
  "pt": { "...": "..." },
  "hi": { "...": "..." }
}
```

Rules:

- The file name must match `lang/stage5-<area>.translations.json`
  (`<area>` lowercase, no spaces). The loader picks it up automatically
  at import time; no code change is needed to load it.
- Every key in every language must start with `stage5.<area>.` and match
  the key in the other languages exactly (same spelling, same placeholders).
- English is required for every key. A key missing in another language
  falls back to English at runtime, so a partial translation is safe to
  ship, but the manifest should aim for all six.
- Only string values are merged. Numbers, objects and unknown language
  codes are ignored.
- A malformed manifest file is logged and skipped at startup; it never
  stops the bot from starting.
- In code, use the key through `t()` exactly as before:
  `t("stage5.games.quizTitle", msgInfoObj.lang)`.
- `mergeTranslationManifest(manifest)` (exported from `utils/i18n.js`)
  merges one manifest object into the loaded strings at runtime and
  returns how many keys were merged. Tests use it directly; production
  code does not need to call it.

## What is covered

Translated in all six languages in this stage:

- `common.*`: `ok`, `error`, `useInGroupOnly`, `onlyAdmin`, `onlyOwner`,
  `noPermission`, `loading`, `done`, plus the dispatcher strings
  `commandBlocked`, `globallyDisabled`, `didYouMean`, `botOff`.
- `menu.*`: the `-help` headings: title, greeting, prefix line, total
  commands, other-menus heading, help hint, support line, and all nine
  section titles.
- `help.*`: the `-help` detail view labels and the "no command found" /
  "try these" replies.
- `language.*`: every reply of the `-language` command itself.
- `toggle.*`: the 18 feature labels from `-toggle`, plus its title and
  hint. The keys are translated now so the toggle list can be wired
  later; `-toggle` itself is **not** rewired in this stage.

Wired into dispatch in this stage: the language is resolved once per
message (`msgInfoObj.lang`); the `-help` headings and detail labels; and
the common error replies in `core/messages.js` (group-only, not-admin,
not-owner, command blocked, globally disabled, "did you mean", bot-off,
and the generic error reply).

## What is NOT covered

- Every other command's strings. The other 120 command files still send
  hardcoded English. That is deliberate: Stage 5 is the foundation, and
  feature workers translate their own areas with manifests (above).
  Nothing was machine-translated in bulk.
- `-toggle` output (keys exist, wiring comes later).
- Bolt AI replies, football news, live scores, quizzes and games text.
- The dashboard (web UI): language settings are in-chat only for now.
- Right-to-left or locale-specific date/number formatting. Hindi strings
  use Devanagari script; everything else is Latin script.

## Honest note on the translations

The English strings are the bot's own existing words. The Hausa, French,
Spanish, Portuguese and Hindi translations were written by the agent that
built this stage, not by a native speaker and not by a professional
translator. They are short, plain sentences written carefully, but they
can be wrong: especially Hausa and Hindi, where a wrong word can change
the meaning. If a speaker of any of these languages reports a bad string,
fix the value in `lang/<code>.json` (or in the owning manifest); do not
change the key. The fallback chain means a corrected English value always
covers a missing translation, and a missing key never crashes the bot.
