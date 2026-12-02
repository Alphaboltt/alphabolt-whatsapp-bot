# Alphabolt WhatsApp Bot

A multi-device WhatsApp bot owned and run by **Alphabolt**, built on [Baileys](https://github.com/WhiskeySockets/Baileys) and running on [Bun](https://bun.sh). It makes stickers and sound stickers, downloads media, manages groups, tracks activity and ranks, saves new contacts automatically, and ships with an admin dashboard.

Commands start with the `-` prefix. Send `-help` to see everything it can do.

## Features

- **Stickers**: turn images and videos into stickers (`-sticker`), sound stickers from videos (`-soundsticker`), steal stickers with your own pack name (`-steal`), text stickers (`-attp`).
- **Downloads**: YouTube, Instagram, Twitter/X, Reddit and more.
- **Everyday tools**: lyrics, translation, weather, reminders, Wikipedia, memes, text-to-speech.
- **Group tools**: welcome messages, rules, warnings, rank / XP, message counts, per-group feature toggles.
- **Auto contact saving**: new people who DM the bot number can be saved to Google Contacts automatically (owner command `-contactsave on`).
- **Admin dashboard** at `/admin`: status, pairing, groups, members, analytics, command stats, logs, broadcast and direct messages.
- **AI assistant**: Gemini-powered chat when a Gemini API key is configured.

## Quick start

1. Copy `.env.example` to `.env` and set at minimum `MONGODB_KEY`, `MY_NUMBER`, `BOT_NUMBER`, `PREFIX`, `ADMIN_PASSWORD` and `SESSION_SECRET`.
2. Install dependencies: `bun install`
3. Start the bot: `bun index.js`
4. Open `http://localhost:8000` and pair the WhatsApp account (Linked devices > Link a device, or use a pairing code). The session is stored in MongoDB, so you only pair once.
5. Send `-help` from your number to check it replies.

## Requirements

- [Bun](https://bun.sh) 1.x
- MongoDB
- ffmpeg
- yt-dlp (for YouTube downloads)

## Support

Enjoying the bot? Support Alphabolt here: https://buymeamalt.com/@alphabolt

## License

See [LICENSE](LICENSE).
