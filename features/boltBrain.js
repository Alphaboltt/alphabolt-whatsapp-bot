// Bolt brain upgrades (Alphabolt, 2026-12-08): language detection for
// Nigerian languages, tag awareness helpers, live current-affairs
// context (date + fresh headlines), and light adaptive learning
// (per-member and per-group language profiles).
//
// Alphabolt's spec: "Let the chat bot adapt learn and able to read
// group tags like when they tag some he should know that not just
// giving unreasonable answers teach its all nigerian language reply
// enlish with english mix it with pidgin when neccesarry hausa yoruba
// igbo too also be updated with 2026 news nd all current stuff in
// 2026 while it adapts too"

import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// ---------- language detection ----------
// Keyword scoring. Short chat messages are ambiguous, so detection is
// only trusted when a language scores clearly; otherwise "english" (or
// the member's learned preference) wins.
const LANG_WORDS = {
  pidgin: [
    "abeg", "wahala", "wetin", "na", "dey", "don", "fit", "sabi", "sha",
    "sef", "abi", "oya", "jare", "commot", "make", "no be", "be like",
    "small small", "sharp sharp", "now now", "for where", "na wa", "e don",
    "e be", "no wahala", "chop", "sapa", "ginger", "vex", "no vex", "yarn",
    "gist", "omo", "guy", "boss", "chairman", "odogwu", "mumu", "ode",
    "werey", "olodo", "yeye", "shege", "vawulence", "cruise", "pepper dem",
    "urgent 2k", "aza", "alert", "japa", "hustle", "street", "levels",
    "packaging", "forming", "e choke", "mad o", "ment", "kolo", "craze",
    "na so", "how far", "how body", "i dey", "you dey", "we dey", "dem dey",
    "no try am", "gerrout", "shift", "mtcheew", "ehen", "ahn ahn",
  ],
  yoruba: [
    "bawo", "bawo ni", "se", "e ku", "e se", "oshe", "ese", "kaabo",
    "kaasan", "kaale", "kaaro", "o daabo", "jowo", "ma binu", "pe le",
    "pele", "mo fe", "mo ni", "mi o", "ko si", "nibo", "kini", "ta ni",
    "igba wo", "bawo lo se", "awa", "eyin", "won", "oun", "emi", "iwo",
    "ore mi", "egbon", "aburo", "iya", "baba", "omo mi", "ile", "owo",
    "ounje", "omi", "ise", "owo mi", "mogbe", "yawa", "wahala e",
    "alaye", "ma lo", "wa nibi", "joko", "dide", "sun", "jeun", "mu",
    "se o ti", "o ti", "ma se", "je ka", "e je", "a ma", "n lo",
  ],
  igbo: [
    "nno", "ndeewo", "daalu", "biko", "ndo", "kedu", "kedu ka", "i mere",
    "o di mma", "odimma", "nna", "nne", "nwanne", "enyi", "igwe", "odogwu",
    "chai", "ewo", "tufiakwa", "chineke", "chukwu", "biko nu", "daalu nu",
    "ka o di", "ka anyi", "anyi", "unu", "ha", "ya", "m na", "i na",
    "o na", "ga m", "choro m", "ahu", "isi", "aka", "ukwu", "ulo",
    "ego", "nri", "mmiri", "oru", "ahia", "ebe", "oge", "ubochi",
    "abali", "ututu", "mgbede", "nke a", "nke ahụ", "gini", "onye",
    "olee", "ebee", "mgbe", "maka", "n'ihi", "mana", "kama",
  ],
  hausa: [
    "sannu", "barka", "ina kwana", "ina wuni", "lafiya", "lafiya lau",
    "na gode", "nagode", "don allah", "dan allah", "yaya", "yaya dai",
    "ina", "kana", "kina", "yana", "tana", "muna", "kuna", "suna",
    "ni", "kai", "ke", "shi", "ita", "mu", "ku", "su", "gida", "kudi",
    "ruwa", "abinci", "aiki", "kasuwa", "gari", "yaro", "yarinya",
    "mutum", "mace", "namiji", "uba", "uwa", "dan uwa", "yar uwa",
    "aboki", "abokina", "gobe", "jiya", "yau", "gobe da safe", "dare",
    "safe", "rana", "yamma", "me", "menene", "wa", "wane", "wace",
    "ina ne", "yaya ake", "ban sani ba", "na sani", "wallahi", "kai jama'a",
    "haba", "to", "toh", "ai", "amma", "kuma", "ko", "idan", "saboda",
  ],
};

const normalize = (s) =>
  ` ${(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9' ]/g, " ").replace(/\s+/g, " ")} `;

export const detectLanguage = (text) => {
  const t = normalize(text);
  const scores = { pidgin: 0, yoruba: 0, igbo: 0, hausa: 0 };
  for (const [lang, words] of Object.entries(LANG_WORDS)) {
    for (const w of words) {
      if (t.includes(` ${w} `)) scores[lang] += w.includes(" ") ? 2 : 1;
    }
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topLang, topScore] = ranked[0];
  const second = ranked[1][1];
  // Trust detection only on a clear signal; one stray slang word in an
  // English sentence should not flip the reply language.
  if (topScore >= 2 && topScore > second) return { lang: topLang, scores, confident: true };
  if (topScore >= 1 && second === 0 && (text || "").trim().split(/\s+/).length <= 6) {
    return { lang: topLang, scores, confident: true };
  }
  return { lang: "english", scores, confident: false };
};

export const LANGUAGE_NAMES = {
  english: "English",
  pidgin: "Nigerian Pidgin",
  yoruba: "Yoruba",
  igbo: "Igbo",
  hausa: "Hausa",
};

// ---------- tag awareness ----------
// Replace raw @234... mentions in the message text with @Name so the
// model reads who is being addressed, and build a plain note of who
// was tagged (including whether Bolt or the owner was tagged).
export const rewriteMentions = (text, mentions) => {
  let out = text || "";
  for (const m of mentions || []) {
    const num = (m.jid || "").split("@")[0];
    if (num) out = out.split(`@${num}`).join(`@${m.name}`);
  }
  return out;
};

export const tagNote = ({ senderName, mentions, botNames = [], ownerNames = [] }) => {
  if (!mentions?.length) return "";
  const names = mentions.map((m) => m.name);
  const taggedBot = mentions.some((m) => m.isBot);
  const taggedOwner = mentions.some((m) => m.isOwner);
  const others = mentions.filter((m) => !m.isBot).map((m) => m.name);
  let note = `\n(Tag awareness: ${senderName} tagged ${names.join(", ")} in this message. `;
  if (taggedBot && others.length) {
    note += `You (Bolt) were tagged together with ${others.join(", ")}. ${senderName} is bringing you into it about ${others.join(", ")}: they are talking to you about that person, or talking to that person through you. Recognise it and do your thing: address ${others.join(", ")} directly by name (write @${others[0]} so they get tagged in your reply), back ${senderName} up if they are making a point, banter or playfully roast ${others.join(", ")} if that is the energy, or answer the question about them. Never act confused about who is being talked about, never give a generic answer that ignores ${others.join(", ")}. Example: "${senderName}: see @Ola hes a fool right" means agree or banter at Ola directly, like "no lie, @Ola don fall hand again" - not a lecture about the word fool.`;
  } else if (taggedBot) {
    note += `You (Bolt) were tagged directly, so this message is for you.`;
  } else {
    note += `You were not tagged; ${others.join(", ")} was. If you reply, know the message was aimed at them, not at you. Do not answer as if it was said to you.`;
  }
  if (taggedOwner) note += ` Alphabolt, your owner, is one of the people tagged.`;
  note += `)`;
  return note;
};

// Clean text out of a quoted message object (never dump raw JSON at
// the model, that produced unreasonable answers).
export const quotedText = (quoted) => {
  if (!quoted) return "";
  return (
    quoted.conversation ||
    quoted.extendedTextMessage?.text ||
    quoted.imageMessage?.caption ||
    quoted.videoMessage?.caption ||
    (quoted.imageMessage ? "[photo]" : "") ||
    (quoted.videoMessage ? "[video]" : "") ||
    (quoted.audioMessage ? "[voice note]" : "") ||
    (quoted.stickerMessage ? "[sticker]" : "") ||
    ""
  );
};

// ---------- current affairs context ----------
export const watNowLine = (now = new Date()) => {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `Today is ${fmt.format(now)} WAT (Nigeria time). The current year is ${now.getFullYear()}. Answer with this date in mind; your training data is older than today, so for anything current use the live headlines below when provided and never present old information as today's news.`;
};

const NEWS_RE =
  /\b(news|latest|today|current|happening|happen|update|score|scores|match|matches|result|results|president|tinubu|naira|dollar|exchange rate|price|prices|fuel|petrol|election|government|minister|trending|gist|wetin dey happen|wetin happen|kini o n sele|gini na-eme|me ke faruwa|transfer|signing|injury|lineup|fixtures?)\b/i;

const decodeEntities = (s) =>
  (s || "")
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

let newsCache = { at: 0, headlines: [] };
const fetchNigeriaHeadlines = async () => {
  if (Date.now() - newsCache.at < 15 * 60_000 && newsCache.headlines.length) {
    return newsCache.headlines;
  }
  const url =
    "https://news.google.com/rss/search?q=Nigeria&hl=en-US&gl=US&ceid=US:en";
  const { stdout } = await execFileAsync(
    "curl",
    ["-sL", "--max-time", "12", "-A", "Mozilla/5.0", url],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const headlines = [];
  for (const m of String(stdout).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const rawTitle = decodeEntities(m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
    const pubDate = decodeEntities(m[1].match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || "");
    if (!rawTitle) continue;
    const splitAt = rawTitle.lastIndexOf(" - ");
    const title = splitAt > 0 ? rawTitle.slice(0, splitAt) : rawTitle;
    const source = splitAt > 0 ? rawTitle.slice(splitAt + 3) : "Google News";
    headlines.push({ title, source, pubDate });
    if (headlines.length >= 6) break;
  }
  if (headlines.length) newsCache = { at: Date.now(), headlines };
  return headlines;
};

// Live context block appended to the prompt: always the date, plus
// fresh football + Nigeria headlines when the message is about
// current stuff. Football headlines come from the bot's own news
// engine store; Nigeria headlines from Google News RSS (15-min cache).
export const currentContext = async (prompt, getFootballHeadlines) => {
  let block = `\n\n--- Current date ---\n${watNowLine()}`;
  if (!NEWS_RE.test(prompt || "")) return block;
  const lines = [];
  try {
    const football = (await getFootballHeadlines?.(5)) || [];
    for (const item of football) {
      if (item?.title) lines.push(`- [Football] ${item.title} (${item.source || "football news"})`);
    }
  } catch {}
  try {
    const nigeria = await fetchNigeriaHeadlines();
    for (const h of nigeria) lines.push(`- [Nigeria] ${h.title} (${h.source})`);
  } catch {}
  if (lines.length) {
    block += `\n\n--- Live headlines right now (real, fresh; use these for anything current, do not invent news beyond them) ---\n${lines.join("\n")}\n--- End of headlines ---`;
  }
  return block;
};

// ---------- adaptive learning ----------
// Per-group language profile: counts of confidently detected
// languages, so Bolt adapts to how each group actually talks.
export const groupLanguageNote = (profile) => {
  const counts = profile?.languages || {};
  const ranked = Object.entries(counts)
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return "";
  const top = ranked.slice(0, 2).map(([l]) => LANGUAGE_NAMES[l] || l);
  return `\n(Group vibe learned over time: this group mostly talks in ${top.join(" and ")}. Match that energy when the message itself is short or ambiguous.)`;
};

export const nextGroupProfile = (profile, lang) => {
  const languages = { ...(profile?.languages || {}) };
  if (lang && lang !== "english") languages[lang] = (languages[lang] || 0) + 1;
  else languages.english = (languages.english || 0) + 1;
  return { languages, updatedAt: new Date().toISOString() };
};
