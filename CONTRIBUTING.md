# Contributing to Alphabolt WhatsApp Bot

Thanks for wanting to help make the bot better. This guide explains how to set
the bot up on your own machine, how the code is organised, and how to send in
a change.

Before you start, please read the [Code of Conduct](CODE_OF_CONDUCT.md). Be
kind, be clear, and keep it constructive.

## Ways to contribute

- **Report a bug** using the bug report template.
- **Suggest a feature** using the feature request template.
- **Fix or build something** and open a pull request.
- **Improve the docs** (README, guides, this file).

## Run the bot locally

You need [Bun](https://bun.sh) and a MongoDB database (a free
[MongoDB Atlas](https://www.mongodb.com/atlas) cluster works fine).

```bash
git clone https://github.com/WealthFinanceT/alphabolt-whatsapp-bot
cd alphabolt-whatsapp-bot
bun install
cp .env.example .env
```

Fill in `.env` (the README explains every variable), then start the bot:

```bash
bun index.js
```

Open the dashboard at `http://localhost:8000`, log in with your
`ADMIN_PASSWORD`, and pair your number with the QR code or the number code.

**Never commit your `.env` file or share your keys.** If you ever paste logs
anywhere, remove passwords, tokens and API keys first.

## How the code is organised

| Folder | What lives there |
|---|---|
| `commands/public/` | Commands anyone can use in DMs |
| `commands/group/members/` | Group commands for every member |
| `commands/group/admins/` | Group commands for admins |
| `commands/owner/` | Commands only the bot owner can use |
| `features/` | Bigger systems: games, contact saving, quizzes |
| `core/` | The bot engine: socket, message handling, events |
| `db/` | MongoDB models and helpers |
| `dashboard/` | The web dashboard (React) |
| `utils/` | Shared helpers: roles, chat AI, media tools |
| `website/` | The project landing page |

## Add a new command

1. Create a file in the right `commands/` folder. Look at an existing command
   first, for example `commands/group/members/wordGame.js`, and follow its
   shape: a `handler` function plus the command metadata (name, description,
   aliases).
2. Keep the handler small. If the logic grows (a game, a lookup, anything with
   state), put the engine in `features/` and keep the command file as the
   front door, the same way the games do it.
3. Reply with `sendMessageWTyping` so users see the typing indicator.
4. Write clear help text. Every command should explain itself when someone
   sends it with `help`, for example `-wordgame help`.
5. Test it in a real chat before you send it in.

## Style notes

- Plain, friendly English in every user-facing message.
- No em dashes in bot messages. Use commas, full stops or line breaks.
- Keep messages short. Long walls of text get skipped in WhatsApp.
- Guard owner-only and admin-only actions with the role helpers in
  `utils/roles.js`. Never trust a sender's display name.
- Respect rate limits. If a feature calls an outside API, handle failures
  gracefully and never retry in a tight loop.

## Test your change

There is no automated test suite yet, so test by hand:

1. Start the bot locally and pair a test number.
2. Run your command in a DM and in a group (whichever applies).
3. Try the edge cases: wrong input, empty input, using it twice in a row.
4. Check the dashboard still loads and the bot stays connected.

## Send in your change

1. Fork the repo and create a branch with a clear name, for example
   `fix-quiz-timer` or `add-weather-command`.
2. Make your change, test it, and commit with a short, clear message.
3. Open a pull request and explain what you changed and why. Screenshots or a
   short screen recording of the command working help a lot.
4. Alphabolt reviews every pull request. You may get feedback or change
   requests. That is normal, and it keeps the bot stable for everyone.

## Questions

Stuck, or not sure where something belongs? Ask before you build:

- WhatsApp: +234 706 555 2478
- Telegram: @alphaboltarts or @alphaboltt
- Website: https://alphabolt-whatsapp-bot.vercel.app

Happy building.
