// -lyric: get the lyrics of a song. Source: lyrics.ovh (free, no key).
// The old Genius route is gone: the Genius token is suspect and the
// Genius search API returned 403 from this VM when tested 2026-12-11,
// while lyrics.ovh returned real lyrics for Coldplay "Yellow" and Adele
// "Hello" the same day. Flow: resolve the query via the suggest endpoint
// (or "artist - title" typed directly), then fetch /v1/{artist}/{title}.
import { fetchText } from "../../../utils/curlFetch.js";

const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

const SUGGEST_URL = "https://api.lyrics.ovh/suggest/";
const LYRICS_URL = "https://api.lyrics.ovh/v1/";

// First suggest hit: { artist, title } or null.
export const parseSuggest = (text) => {
  try {
    const data = JSON.parse(text);
    const hit = data?.data?.[0];
    if (!hit?.title || !hit?.artist?.name) return null;
    return { artist: hit.artist.name, title: hit.title };
  } catch {
    return null;
  }
};

// Lyrics response: the lyrics string or null.
export const parseLyrics = (text) => {
  try {
    const data = JSON.parse(text);
    if (typeof data?.lyrics === "string" && data.lyrics.trim()) return data.lyrics;
  } catch {}
  return null;
};

// Split "artist - title" typed by the user, or null.
export const splitArtistTitle = (query) => {
  const parts = query.split(/\s+-\s+/);
  if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() };
  }
  return null;
};

const fetchLyricsFor = async (artist, title) => {
  const text = await fetchText(
    `${LYRICS_URL}${encodeURIComponent(artist)}/${encodeURIComponent(title)}`,
  );
  return parseLyrics(text);
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv } = msgInfoObj;

  if (!args[0]) return sendMessageWTyping(from, { text: "Enter the song name." }, { quoted: msg });

  try {
    let track = splitArtistTitle(evv);
    if (!track) {
      const suggestText = await fetchText(`${SUGGEST_URL}${encodeURIComponent(evv)}`);
      track = parseSuggest(suggestText);
    }
    if (!track) {
      return sendMessageWTyping(
        from,
        { text: `No lyrics found for "${evv}". Check the song name and try again.` },
        { quoted: msg },
      );
    }

    const lyric = await fetchLyricsFor(track.artist, track.title);
    if (!lyric) {
      return sendMessageWTyping(
        from,
        { text: `No lyrics found for "${track.title}" by ${track.artist}. Try another song.` },
        { quoted: msg },
      );
    }

    const mess = `🎵 *${track.title}*\n🎤 *Artist:* ${track.artist}\n\n*Lyrics:*${readMore}${lyric}`;
    sendMessageWTyping(from, { text: mess }, { quoted: msg });
  } catch (error) {
    console.error("[lyrics] lyrics.ovh lookup failed:", error?.message || error);
    return sendMessageWTyping(
      from,
      { text: "Sorry, I could not fetch the lyrics right now. The lyrics service may be down. Please try again later." },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["l", "lyric"],
  desc: "Get the lyrics of a song.",
  usage: "lyric <song name>",
  handler,
});
