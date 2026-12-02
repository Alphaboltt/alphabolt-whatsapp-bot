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
