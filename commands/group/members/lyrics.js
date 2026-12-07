import dotenv from "dotenv";
dotenv.config();
const GENIUS_ACCESS_SECRET = process.env.GENIUS_ACCESS_SECRET || "";

const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

import Genius from "genius-lyrics";
import { getLyrics } from "genius-lyrics-api";
const Client = new Genius.Client(GENIUS_ACCESS_SECRET);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv } = msgInfoObj;

  if (!GENIUS_ACCESS_SECRET)
    return sendMessageWTyping(
      from,
      { text: "```Genius Access Secret is Missing```" },
      { quoted: msg },
    );

  if (!args[0]) return sendMessageWTyping(from, { text: "Enter the song name." }, { quoted: msg });

  let firstSong;
  let lyric;
  try {
    const searches = await Client.songs.search(evv);
    firstSong = searches[0];
    if (!firstSong) {
      return sendMessageWTyping(
        from,
        { text: `No lyrics found for "${evv}". Check the song name and try again.` },
        { quoted: msg },
      );
    }
    lyric = await firstSong.lyrics(true);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    if (lyric == null || lyric == undefined || lyric == "") {
      lyric = await getLyrics({
        apiKey: GENIUS_ACCESS_SECRET,
        title: firstSong.title,
        artist: firstSong.artist.name,
        optimizeQuery: true,
      });
    }
  } catch (error) {
    console.error("[lyrics] Genius lookup failed:", error?.message || error);
    return sendMessageWTyping(
      from,
      {
        text: "Sorry, I could not fetch the lyrics right now. The lyrics service needs a valid Genius key, or it may be down. Please try again later.",
      },
      { quoted: msg },
    );
  }

  const mess = `🎵 *${firstSong.title}*\n🎤 *Artist:* ${firstSong.artist.name}\n\n*Lyrics:*${readMore}${lyric}`;

  if (lyric) {
    sendMessageWTyping(from, { text: mess }, { quoted: msg });
  } else {
    sendMessageWTyping(from, { text: "Lyrics not found." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["l", "lyric"],
  desc: "Get the lyrics of a song.",
  usage: "lyric <song name>",
  handler,
});
