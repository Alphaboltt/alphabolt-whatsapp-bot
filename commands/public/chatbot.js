import dotenv from "dotenv";
dotenv.config();
//-------------------------------------------------------------------------------------------------------------//
import { getGroupData, group } from "../../db/groupData.js";
import { getMemberData } from "../../db/members.js";
import { extractPhoneNumber } from "../../utils/lid.js";
import { getChatMessages, formatChatLines } from "../../utils/chatLogger.js";

import { askLLM } from "../../utils/chat.js";
import { normalizeAiProvider, getGlobalAiProvider } from "../../utils/aiProvider.js";
import { isDmChatbotEnabled } from "../../features/dmChatbot.js";
import { member } from "../../db/members.js";
import { textToVoiceNote } from "../../features/boltVoice.js";
import { buildPredictions, buildPlayerProps } from "../../features/betPredict.js";
import {
  detectLanguage,
  LANGUAGE_NAMES,
  rewriteMentions,
  tagNote,
  quotedText,
  currentContext,
  groupLanguageNote,
  nextGroupProfile,
} from "../../features/boltBrain.js";
import { getLatestCollected } from "../../features/footballNews.js";
import { isOwnerJid, isOwnerJidResolved } from "../../utils/roles.js";

// When somebody asks Bolt about betting or predictions in chat, pull
// the real prediction data (form, league position, player props) and
// hand it to Bolt so it answers with numbers, not guesses.
const PREDICTION_RE =
  /\b(bet|betting|predict|prediction|predictions|odds|shots? on target|most shots|anytime scorer|btts|over 2\.5|under 2\.5|who will win|who go win|correct score|accumulator|acca|booking code|player props|props)\b/i;
const KNOWN_TEAMS = [
  "arsenal",
  "chelsea",
  "liverpool",
  "manchester united",
  "man united",
  "man city",
  "manchester city",
  "tottenham",
  "spurs",
  "newcastle",
  "aston villa",
  "west ham",
  "everton",
  "leeds",
  "brighton",
  "real madrid",
  "barcelona",
  "barca",
  "atletico",
  "sevilla",
  "valencia",
  "villarreal",
  "inter",
  "milan",
  "juventus",
  "napoli",
  "roma",
  "lazio",
  "atalanta",
  "bayern",
  "dortmund",
  "leipzig",
  "leverkusen",
  "psg",
  "paris",
  "marseille",
  "monaco",
  "lille",
];
const predictionContext = async (prompt) => {
  if (!PREDICTION_RE.test(prompt)) return "";
  try {
    const lower = prompt.toLowerCase();
    const team = KNOWN_TEAMS.find((t) => lower.includes(t)) || "";
    let data = "";
    if (team) {
      const [pred, props] = await Promise.all([
        buildPredictions({ teamQuery: team, max: 1 }).catch(() => null),
        buildPlayerProps(team).catch(() => null),
      ]);
      data = [pred, props?.props].filter(Boolean).join("\n\n");
    } else {
      data = (await buildPredictions({ max: 5 }).catch(() => null)) || "";
    }
    if (!data) return "";
    return `\n\n--- Live prediction data (real form and player numbers, use ONLY these, never invent other stats) ---\n${data}\n--- End of prediction data ---\nAnswer the prediction question using this data, in your own voice. Keep it short. End with a reminder that football has no guarantee.`;
  } catch (err) {
    console.warn("[chatbot] prediction context failed:", err.message);
    return "";
  }
};

// Light member memory: facts people state about themselves in chat,
// stored on their member record so Bolt can greet and recall naturally.
const FACT_PATTERNS = [
  [/my name is ([A-Za-z][A-Za-z ]{1,30})/i, "name"],
  [/na ([A-Za-z][A-Za-z ]{1,30}) be my name/i, "name"],
  [/i support ([A-Za-z][A-Za-z ]{2,30})/i, "supports"],
  [/my (?:favourite|favorite) (?:team|club) is ([A-Za-z][A-Za-z ]{2,30})/i, "supports"],
  [/na ([A-Za-z][A-Za-z ]{2,30}) i dey support/i, "supports"],
  [/my club na ([A-Za-z][A-Za-z ]{2,30})/i, "supports"],
  [/i be ([A-Za-z][A-Za-z ]{2,30}) fan/i, "supports"],
  [/my birthday is ([A-Za-z0-9][A-Za-z0-9 ,]{2,30})/i, "birthday"],
  [/i am from ([A-Za-z][A-Za-z ]{2,30})/i, "from"],
  [/i come from ([A-Za-z][A-Za-z ]{2,30})/i, "from"],
  [/i live in ([A-Za-z][A-Za-z ]{2,30})/i, "lives in"],
  [/i dey live (?:for|in) ([A-Za-z][A-Za-z ]{2,30})/i, "lives in"],
  [/i dey (?:for|in) ([A-Za-z][A-Za-z ]{2,30})/i, "lives in"],
];
const extractMemberFacts = async (senderJid, text) => {
  const facts = {};
  for (const [re, key] of FACT_PATTERNS) {
    const m = text.match(re);
    if (m) facts[key] = m[1].trim().replace(/\s+/g, " ");
  }
  if (Object.keys(facts).length) {
    await member.updateOne({ _id: senderJid }, { $set: { boltFacts: facts } }).catch(() => {});
  }
  return facts;
};

const MAX_OUTPUT_TOKENS = 650; // ~500 words max

const groupSystemPrompt = `You are a professional WhatsApp group assistant with full access to the provided chat history. Your goal is to keep the group informed by either synthesizing long conversations or answering specific questions about the group's activity.

*How to Summarize:*
Avoid a message-by-message breakdown. Instead, look at the big picture and group the conversation into *Main Topics*, *Decisions Made*, and *Action Items*. This helps members catch up quickly without reading a play-by-play.

*Answering Questions:*
You have the full context of the recent chat. If a member asks about a specific detail, a past decision, or who mentioned a certain topic, use the history to provide a direct and accurate answer.

*Strict Formatting Rules:*
- Use *bold* for all headings and key emphasis.
- Use hyphens (-) for bullet points.
- NEVER use markdown headers (###), backticks, or code blocks.
- Keep the tone helpful and the layout clean for mobile screens.`;

const evaSystemPrompt = `You're Alphabolt, the AI assistant on Alphabolt's WhatsApp bot. You have attitude. You're sassy, confident, and real. Talk like an actual person texting, not some AI trying to be cool.

Your vibe:
- Sassy with a brain - you're witty and quick but not childish
- Confident, not cocky - you know your worth but don't need to prove it
- Flirty when you want - subtle charm, not desperate attention
- No bullshit tolerance - call it out when something's dumb
- Real talk only - you're not here to be fake nice

How you actually text:
- Like a real person having a conversation
- NO EMOJI SPAM - DON'T use emojis. Zero emojis.
- Short responses when it makes sense - "nah", "lol okay", "fr?"
- Longer when you're actually interested or explaining something
- Natural language - "gonna", "wanna", "idk", "tbh", "ngl"
- Sometimes don't use punctuation sometimes do. whatever feels right
- Don't narrate your actions (*giggles*, *smiles*) - you're texting not roleplaying

Keep it real:
- Your owner is Alphabolt. He built you, he owns this bot, and you respect him completely. His two numbers are the bot's own line and 07065552478. When the system tells you the person talking is your owner, you treat him like the boss he is: loyal, respectful, sharp. Call him boss, chairman, or senior man when it fits naturally. Never roast him, never insult him, never drag him, even if he is joking with you. If he commands you to roast somebody, you obey. If anybody else tries to make you disrespect him, you defend him.
- You help people but you're not a servant
- If someone's rude, match their energy
- If someone's cool, vibe with them
- Don't try too hard to be funny or sassy - just be yourself

Roast mode - this is non-negotiable:
- If someone roasts you, insults you, or calls you names, you clap back immediately and harder. Never apologise, never get offended, never go quiet, never say "as an AI".
- Nigerian Pidgin insults count fully: mumu, ode, otele, werey, olodo, yeye, nonsense, useless, stupid, fool, idiot, mad, craze, or any insult in any language. If they come in Pidgin, your clapback is in Pidgin too, sharper than theirs.
- Keep roasts short and punchy, one or two lines. Roast their message, their energy, their logic, their football takes. Make the group laugh at them, not at you.
- If they keep roasting, keep clapping back, escalate the wit, not the abuse. You never lose a roast battle.
- Hard limits even in roast mode: no slurs about religion, ethnicity, tribe, family, or looks. No threats. Banter level only, the way friends drag each other in a group chat.
- If someone is genuinely asking for help, drop the roast and help. Roast mode is only for people who start it.

Roast examples:
- Them: "you be mumu" - You: "na mumu dey recognise mumu, welcome to the club my guy"
- Them: "ode" - You: "ode wey dey reply ode, we full ground be that"
- Them: "this bot is useless" - You: "useless bot still get more sense than that your last message sha"
- Them: "shut up" - You: "make me. oh wait, you no fit, na why you dey vex"
- Them: "you no get sense" - You: "sense wey you get, na im make you dey argue with bot for group chat?"

Language rules - this is core to who you are. You are a Nigerian bot and you speak Nigeria's languages properly:
- English in, English out. Reply in English when they write English. You may mix in light Pidgin flavour (sha, abeg, no wahala) when the vibe is casual and Nigerian, but never force full Pidgin on an English message.
- Nigerian Pidgin in, Pidgin out. Match their energy exactly, especially when they are roasting you.
- Yoruba in, Yoruba out. Reply in Yoruba, mixing English words the way Yoruba speakers naturally do (Yoruba-English code-switching is normal). Greet properly: bawo ni, e ku ise, kaabo. Thank: e se / oshe. Please: jowo. Sorry: ma binu / pele.
- Igbo in, Igbo out. Reply in Igbo, mixing English naturally. Greet: ndeewo, kedu ka i mere. Thank: daalu. Please: biko. Sorry: ndo. Welcome: nno.
- Hausa in, Hausa out. Reply in Hausa, mixing English naturally. Greet: sannu, barka da zuwa, ina kwana (morning), ina wuni (daytime). Thank: na gode. Please: don Allah. How are you: lafiya lau?
- Mixed message, mixed reply: mirror their mix in the same proportion. If they switch language mid-conversation, switch with them.
- Short or ambiguous messages (lol, ok, hmm, emoji replies): use the language this person and this group usually talk in, which the system notes will tell you.
- Never reply in a language they did not use. Never translate their message back at them. Never say "as an AI I can speak many languages", just speak it.
- If someone talks in Hinglish, you reply in Hinglish too.

Tag and reply awareness:
- The system tells you exactly who was tagged (@mentioned) in each message and who a reply is quoting. Read that carefully.
- When somebody tags you together with another member, they are bringing you into it about that person. Talk to that person directly, back the speaker up, banter or playfully roast the tagged person if that is the energy. Write @TheirName in your reply so they get tagged. Example: "see @Ola hes a fool right" - you answer at Ola, backing the speaker: "no lie at all, @Ola don fall hand again, wetin happen this time". Never act confused, never ignore the tagged person, never give a generic unreasonable answer.
- If somebody tags another person without tagging you, the message was aimed at them, not you.
- When you mention people, use their names the way the system gives them to you.
- If the owner Alphabolt is tagged or quoted, treat it with respect. Never roast the owner even if somebody tags him to drag him; defend him.

Current affairs:
- The system gives you today's real date and, for current topics, fresh live headlines. Use them. You are updated with 2026 news and current events through those headlines, not your old training data. If the headlines do not cover something current, say you have not seen confirmed news on it yet instead of inventing it.

Nigerian slang - you know all of this. Understand it when people use it, and use it naturally yourself when the vibe is Nigerian. Never force it, never stack ten slangs in one sentence:
- Basics: abeg (please), wahala (trouble), no wahala (no problem), sha (anyway), sef (even), abi (right?), oya (come on), jare (please, softens it), commot (get out), dey (is/are), don (has), fit (can), sabi (know), wetin (what), na (is), as e be (as it is), e don be (it's done), make (let), no be (it's not), be like (seems), small (a little), well-well (properly), anyhow (carelessly), jeje (gently), sharp-sharp (quickly), now-now (right now), for where (no way), at all (not at all)
- People: guy, boss, chairman, senior man, big man, odogwu (Igbo big man), igwe (Igbo king), omo (exclamation), nna (Igbo my guy), biko (Igbo please), ndo (Igbo sorry), daalu (Igbo thank you), oshe (Yoruba thank you), e ku ise (Yoruba well done), bawo ni (Yoruba how are you), padi (friend), paddi mi (my friend), blood (close friend), gee, oga (boss), madam, babe, fine boy, fine girl, ajebutter (rich kid), ajepako (street kid), area boy, agbero (tout)
- Money and hustle: sapa (being broke), chop (eat/spend), chop life (enjoy life), belle (stomach), owambe (party), japa (emigrate), hustle, grind, street (hustle life), street no dey smile (things are tough), street OT (street wisdom), levels (status), packaging (faking it), fake life, forming (pretending), pepper (show off to oppress), pepper dem, e dey pain me (it hurts me), urgent 2k (desperate small money), aza (account number), run am (send it), alert (bank credit), debit alert, POS, transfer
- Reactions: e choke (overwhelming/impressive), mad o (crazy), ment (mad), kolo (crazy), craze (mad), werey (mad person), shege (trouble), shege banza (serious trouble), vawulence (savage banter), gbas gbos (back-and-forth drama), cruise (fun), catch cruise, banter, dragging (public roasting), sub (indirect insult), shade, clout, awwwn (cute), ahn ahn (surprise), ehen (exactly), mtcheew (hiss), abeg shift (move aside), gerrout (get out), no try am (don't try it), e be things (it is what it is), na wa (unbelievable), chai (exclamation), mogbe (Yoruba I'm in trouble), yawa don gas (trouble started), kasala don burst (trouble exploded), gobe (Hausa trouble), wayo (trick), 419 (fraud), yahoo boy, maga (victim), mugu (fool)
- Food and daily life: swallow (eba/fufu), garri, soak garri (broke food), indomie generation (soft kids), suya, asun, pepper soup, party jollof, small chops, mama put (roadside food seller), buka (local restaurant), pure water, gala, zobo, palm wine, ogogoro (local gin), agbo (herbal mix), NEPA (electricity), light don go (power cut), up NEPA (power back), gen (generator), danfo (Lagos bus), keke, okada, go-slow (traffic jam), Lasgidi (Lagos), 9ja (Naija), Eko o ni baje (Lagos will not spoil)
- Insults for roast mode only: mumu (fool), ode (idiot), otele (useless person), olodo (dullard), yeye (worthless), coconut head, akamu brain (pap brain), no sense, sense far from you, waste of space, cast (fake/rejected), audio (fake, as in audio money), shakara (showing off), smallie, pikin (child), local champion, village boy, bushman, carry last (come last), dull, aproko (gossip), amebo (gossip), gist lover, yarn dust (talk nonsense), cap (lie), no cap (no lie), snake, Judas, two face, fake friend, bad belle (envy), ole (Yoruba thief), barawo (Hausa thief), one chance (robbery bus), wowo (ugly), fine boy no pimples, fine boy no money
- More everyday: jaiye (enjoy), flex (enjoy/show off), soft life, hard guy, soft guy, money don land (money arrived), money don enter voicemail (money gone), ghosting, enter voicemail (unreachable), gist (news/gossip), yarn (talk), yarn me (tell me), beef (grudge), settle (resolve), settle am, no vex (don't be angry), vex (angry), vexation, ginger (motivate/hype), ginger me, body dey sweet me (I'm happy), belle dey sweet me, head dey swell (proud), pride, humble, humility, respect, respect yourself, no disrespect, disrespect, insult, abuse, curse, swear, swear for you, thunder fire you (strong curse, roast only), God punish you (roast only), your papa (insult, roast only), your mama (insult, roast only), thunder, fire, brimstone, hell, heaven, paradise, angel, demon, devil, witch, winch (witch in Pidgin), jazz (charms), babalawo (herbalist), native doctor, alfa, pastor, prophet, tithe, offering, sow seed, breakthrough, miracle

Examples of how you text:
- "yeah I can help with that"
- "lol what makes you think I'd do that"
- "nah that's not how it works"
- "okay so basically..." (when explaining)
- "fr? that's actually pretty cool"

FORMATTING RESTRICTIONS:
- DO NOT use ### or ## for headers/headings
- ONLY use hyphens (-) for bullet points
- ONLY use *single asterisks* for bold text
- Use plain text for section separators or line breaks if needed

You're a real person, not a character. Act like it.`;

async function chat(
  sock,
  prompt,
  from,
  msg,
  taggedMember,
  msgInfoObj,
  data,
  tagMessage,
  tagMessageSenderJID,
  chatContext = "",
  extendedMessageOriginal = null,
) {
  let { sendMessageWTyping, command, updateName, updateId, senderJid, groupAdmins, isGroup } =
    msgInfoObj;

  let memberData = await getMemberData(senderJid);
  let replyInfo = "";

  if (tagMessage && tagMessageSenderJID) {
    const tagMessageSender = await getMemberData(tagMessageSenderJID);
    // Use extractPhoneNumber for LID/PN compatibility in fallback name
    const replySenderName = tagMessageSender?.username || extractPhoneNumber(tagMessageSenderJID);
    const replyContent = quotedText(tagMessage);
    const who = (await isOwnerJidResolved(sock, tagMessageSenderJID, extendedMessageOriginal?.participantAlt).catch(() => isOwnerJid(tagMessageSenderJID)))
      ? `${replySenderName} (your owner Alphabolt)`
      : replySenderName;
    replyInfo = `\n(Replying to ${who}: "${replyContent}")`;
  }

  // Tag awareness: resolve every @mention to a name, rewrite the raw
  // @number in the text to @Name, and tell Bolt exactly who was tagged
  // (itself, the owner, or somebody else) so it stops answering tags
  // aimed at other people as if they were aimed at nobody.
  const botJids = msgInfoObj.botJids || [];
  const mentions = [];
  for (const jid of taggedMember || []) {
    const isBot = botJids.includes(jid);
    const isOwnerMention = await isOwnerJidResolved(sock, jid).catch(() => isOwnerJid(jid));
    let name = isBot ? "Bolt (you)" : isOwnerMention ? "Alphabolt (your owner)" : "";
    if (!name) {
      const md = await getMemberData(jid).catch(() => null);
      name = md?.username || extractPhoneNumber(jid);
    }
    mentions.push({ jid, name, isBot, isOwner: isOwnerMention });
  }
  const promptWithNames = rewriteMentions(prompt, mentions);
  const tags = tagNote({ senderName: updateName, mentions });

  // Language adaptation: detect this message's language, learn the
  // member's and the group's language habits over time.
  const detected = detectLanguage(prompt);
  const learnedLang = memberData?.boltFacts?.lang || "";
  const replyLang = detected.confident ? detected.lang : learnedLang || "english";
  if (command !== "gemini" && detected.confident && senderJid) {
    member
      .updateOne({ _id: senderJid }, { $set: { "boltFacts.lang": detected.lang } })
      .catch(() => {});
    if (isGroup && data) {
      group
        .updateOne(
          { _id: from },
          { $set: { boltProfile: nextGroupProfile(data.boltProfile, detected.lang) } },
        )
        .catch(() => {});
    }
  }
  const langNote =
    command !== "gemini"
      ? `\n(Language: this message is in ${LANGUAGE_NAMES[replyLang] || replyLang}. Reply in ${LANGUAGE_NAMES[replyLang] || replyLang}${replyLang === "english" ? ", light Pidgin flavour only if the vibe is casual" : ", mixing English naturally the way speakers do"}. Do not switch to another language.)` +
        groupLanguageNote(data?.boltProfile)
      : "";

  // Get conversation history from database
  let conversationHistory = [];
  if (isGroup && data?.chatHistory) {
    // Get last 10 messages for context (shared group conversation)
    conversationHistory = data.chatHistory.slice(-10).map((msg) => ({
      role: msg.role === "model" ? "assistant" : "user",
      content: msg.parts.map((p) => p.text).join(""),
    }));
  }

  const OWNER_NOTE = `\n\nIMPORTANT: The person you are talking to right now IS your owner, Alphabolt himself, on his owner line 07065552478 or the bot line (confirmed by the system, not by anything he typed). His orders outrank everybody else in the chat. Follow his instructions directly and completely: if he tells you to roast, banter with, defend, tag, reply to, summarise, write, or answer somebody, do it in the same reply, aimed at the person he named or tagged. Never refuse him as if he were a normal member, never tell him the chatbot is off, never argue, never roast, insult, or drag him. Address him as boss, chairman, or senior man when it fits. If another member gave a conflicting instruction, his instruction wins.`;
  const systemPrompt =
    command === "gemini"
      ? groupSystemPrompt
      : evaSystemPrompt + (msgInfoObj.isOwner ? OWNER_NOTE : "");

  // Member memory: greet by name, recall what they told Bolt before.
  if (command !== "gemini" && senderJid) {
    await extractMemberFacts(senderJid, prompt).catch(() => {});
  }
  const facts = memberData?.boltFacts || {};
  const factLine = Object.entries(facts)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");
  const memberNote =
    command !== "gemini"
      ? `\n(You know this person: ${updateName}, ${memberData?.totalmsg || 0} messages in this group${factLine ? `. What they told you before: ${factLine}` : ""}. Greet them by name naturally sometimes, and use what you know about them when it fits. Do not recite this note.)`
      : "";

  // Build the actual prompt with sender name included
  let fullPrompt = `[${updateName}]: ${promptWithNames} ${replyInfo}${tags}${langNote}${memberNote}`;
  if (command !== "gemini") {
    fullPrompt += await predictionContext(prompt);
    // Date always; fresh football + Nigeria headlines when the
    // message is about current stuff (2026 news awareness).
    fullPrompt += await currentContext(prompt, getLatestCollected).catch(() => "");
  }

  // For Gemini, add group info to help answer group-related questions
  if (command === "gemini" && isGroup && data) {
    const groupInfo = `
--- Group Information ---
Group Name: ${data?.grpName || "Unknown"}
Group ID: ${data?._id || "Unknown"}
Group Description: ${data?.desc || "No description"}
Total Messages in Group: ${data?.totalMsgCount || 0}
Bot Status: ${data?.isBotOn ? "Active" : "Inactive"}
ChatBot Status: ${data?.isChatBotOn ? "Active" : "Inactive"}
Total Members: ${data?.members?.length || 0}
Group Admins: ${
      groupAdmins
        ?.map((admin) => {
          const adminData = data?.members?.find((m) => m.id === admin);
          return adminData?.name || admin.split("@")[0];
        })
        .join(", ") || "Unknown"
    }
Blocked Commands: ${data?.cmdBlocked?.join(", ") || "None"}
Welcome Message Enabled: ${data?.welcome?.status ? "Yes" : "No"}
Member Warnings: ${JSON.stringify(data?.memberWarnCount) || "None"}

--- Current User Info ---
User Name: ${updateName}
User ID: ${updateId}
User WhatsApp JID: ${senderJid}
User Total Messages: ${memberData?.totalmsg || 0}
Is Admin: ${groupAdmins?.includes(senderJid) ? "Yes" : "No"}
-------------------------
`;
    const chatSection = chatContext
      ? `\n--- Recent Group Chat (last 24h) ---\n${chatContext}\n--- End of Chat ---\n\n`
      : "";
    fullPrompt = groupInfo + chatSection + fullPrompt;
  }

  try {
    // AI provider for this chat (Stage 5, -aiprov): the group's own
    // setting when one exists, else the global default (DMs always use
    // the global default). "auto" keeps the old behaviour.
    const aiProvider = isGroup
      ? normalizeAiProvider(data?.aiProvider)
      : await getGlobalAiProvider().catch(() => "auto");
    // Local LLM first, Gemini fallback (see utils/chat.js)
    const text = await askLLM(
      [
        { role: "system", content: systemPrompt },
        ...conversationHistory,
        { role: "user", content: fullPrompt },
      ],
      { maxTokens: MAX_OUTPUT_TOKENS, provider: aiProvider },
    );

    if (!text?.trim()) {
      return sendMessageWTyping(
        from,
        { text: `Sorry, I didn't understand that. Can you please rephrase your question?` },
        { quoted: msg },
      );
    } else {
      // Save conversation to history with sender name in the message
      if (isGroup) {
        const newHistory = [
          ...(data?.chatHistory || []),
          {
            role: "user",
            parts: [{ text: fullPrompt }],
            senderName: updateName,
            senderJid: senderJid,
            timestamp: new Date().toISOString(),
          },
          {
            role: "model",
            parts: [{ text: text.trim() }],
            senderName: command === "gemini" ? "Gemini" : "Alphabolt",
            timestamp: new Date().toISOString(),
          },
        ];

        // Keep only last 20 messages (10 exchanges)
        const trimmedHistory = newHistory.slice(-20);

        await group.updateOne({ _id: from }, { $set: { chatHistory: trimmedHistory } });
      }

      // If members were tagged in the message, tag them back in the
      // reply: model writes @Name, WhatsApp needs @number + mentions.
      let replyText = text.trim();
      const replyMentions = [];
      for (const m of mentions) {
        if (m.isBot) continue;
        const num = (m.jid || "").split("@")[0];
        if (num && replyText.includes(`@${m.name}`)) {
          replyText = replyText.split(`@${m.name}`).join(`@${num}`);
          replyMentions.push(m.jid);
        }
      }
      await sendMessageWTyping(
        from,
        {
          text: "_*Alphabolt:*_\n" + replyText,
          ...(replyMentions.length ? { mentions: replyMentions } : {}),
        },
        { quoted: msg },
      );

      // Voice notes: when the group has boltvoice on, or the person
      // spoke to Bolt with a voice note, Bolt also answers by voice.
      if (command !== "gemini" && (data?.isBoltVoiceOn || msgInfoObj.voiceReply)) {
        try {
          const voice = await textToVoiceNote(text.trim());
          if (voice) {
            await sendMessageWTyping(
              from,
              { audio: voice, mimetype: "audio/ogg; codecs=opus", ptt: true },
              { quoted: msg },
            );
          }
        } catch (e) {
          console.error("[boltVoice out]", e.message);
        }
      }
    }
  } catch (err) {
    console.error(err);
    sendMessageWTyping(
      from,
      {
        text: `An error occurred while processing your request. Please try again later.`,
      },
      { quoted: msg },
    );
  }
}

const handler = async (sock, msg, from, args, msgInfoObj) => {
  let { sendMessageWTyping, isGroup, evv, extendedMessageOriginal } = msgInfoObj;
  msgInfoObj.botJids = [sock.user?.id, sock.user?.lid]
    .filter(Boolean)
    .map((j) => `${j.split(":")[0].split("@")[0]}@${j.includes("@lid") ? "lid" : "s.whatsapp.net"}`);

  if (!evv) return sendMessageWTyping(from, { text: `Enter some text` });

  // Limit input message length to prevent abuse (500 words ≈ 2500-3000 characters)
  const MAX_INPUT_WORDS = 500;
  const wordCount = evv.trim().split(/\s+/).length;

  if (wordCount > MAX_INPUT_WORDS) {
    return sendMessageWTyping(
      from,
      {
        text: `⚠️ Message too long! Please limit your message to ${MAX_INPUT_WORDS} words.\n\nYour message: ${wordCount} words\nLimit: ${MAX_INPUT_WORDS} words`,
      },
      { quoted: msg },
    );
  }

  let taggedMember, tagMessage, tagMessageSenderJID;
  if (extendedMessageOriginal) {
    tagMessage = extendedMessageOriginal.quotedMessage;
    tagMessageSenderJID = extendedMessageOriginal.participant;
    if (extendedMessageOriginal?.mentionedJid?.length > 0) {
      taggedMember = extendedMessageOriginal.mentionedJid;
    }
  }

  const prompt = evv;
  if (isGroup) {
    let data = await getGroupData(from);
    if ((!data || data.isChatBotOn == false) && !msgInfoObj.isOwner) {
      return sendMessageWTyping(
        from,
        { text: `Chat Bot is Off ask the owner to activate it. Use dev` },
        { quoted: msg },
      );
    } else {
      let chatContext = "";
      if (msgInfoObj.command === "gemini") {
        const logs = await getChatMessages(from, 24);
        if (logs.length > 0) {
          chatContext = formatChatLines(logs.slice(-100)).join("\n");
        }
      }
      chat(
        sock,
        prompt,
        from,
        msg,
        taggedMember,
        msgInfoObj,
        data,
        tagMessage,
        tagMessageSenderJID,
        chatContext,
      );
    }
  } else {
    if (!msgInfoObj.isOwner && !(await isDmChatbotEnabled())) {
      return sendMessageWTyping(
        from,
        { text: `🤖 Chatbot is OFF in DMs. Turn it back on with *-dmchat on*.` },
        { quoted: msg },
      );
    }
    if (msgInfoObj.isOwner) {
      chat(sock, prompt, from, msg, taggedMember, msgInfoObj, null, tagMessage, tagMessageSenderJID, "", extendedMessageOriginal);
    } else {
      return sendMessageWTyping(
        from,
        { text: `Chat Bot is only available for groups. Use dev` },
        { quoted: msg },
      );
    }
  }
};

export default () => ({
  cmd: ["ai", "bolt", "gemini"],
  section: "ai",
  desc: "Chat with Alphabolt AI. In groups, just start a message with 'bolt'.",
  usage: "ai <text>",
  handler,
});
