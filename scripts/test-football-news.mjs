// Tests for the football news engine. Run: bun scripts/test-football-news.mjs
import {
  classifyCategory,
  classifyCredibility,
  headlineTokens,
  tokenSimilarity,
  sameStory,
  canonicalUrl,
  extractClub,
  extractPlayer,
  isTop5,
} from "../features/newsClassify.js";
import { parseTelegramChannel, isSpamPost, cleanPostText, TELEGRAM_CHANNELS, storySimilarity, articleId, buildTestCard } from "../features/footballNews.js";

let pass = 0;
let fail = 0;
const check = (name, cond) => {
  if (cond) {
    pass += 1;
    console.log(`  ok  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}`);
  }
};

console.log("== Telegram channel parsing (only sources, 2026-12-10) ==");
check("exactly 3 channels", TELEGRAM_CHANNELS.length === 3);
check("channel names", TELEGRAM_CHANNELS.map((c) => c.channel).join(",") === "vetland_sports_football1,FabrizioRomanoTG,David_Ornstein");
const fixture = `
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="FabrizioRomanoTG/69203">
<div class="tgme_widget_message_text">🟣🔵 Official, confirmed. Unai Emery signs new long term deal at Aston Villa valid until June 2031. https://t.co/3UVWd1Y2WB — Fabrizio Romano (@FabrizioRomano) Dec 10, 2026</div>
<time datetime="2026-12-10T11:08:22+00:00">11:08</time></div></div>
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="FabrizioRomanoTG/69204">
<div class="tgme_widget_message_text">🚨 Join our channel for betting tips and promo code WINNER, subscribe now for free bets every day!</div>
<time datetime="2026-12-10T11:10:00+00:00">11:10</time></div></div>
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="FabrizioRomanoTG/69205">
<div class="tgme_widget_message_text">⚽🔥🔥🔥</div>
<time datetime="2026-12-10T11:11:00+00:00">11:11</time></div></div>`;
const parsed = parseTelegramChannel(fixture, TELEGRAM_CHANNELS[1]);
check("parses 1 real post, skips ad + emoji-only", parsed.length === 1);
check("source label is channel", parsed[0].source === "@FabrizioRomanoTG");
check("link is original post", parsed[0].link === "https://t.me/FabrizioRomanoTG/69203");
check("guid is telegram post id", parsed[0].guid === "telegram:FabrizioRomanoTG/69203");
check("t.co and attribution stripped", !parsed[0].title.includes("t.co") && !parsed[0].title.includes("@FabrizioRomano"));
check("articleId prefers guid", articleId(parsed[0]) === "telegram:FabrizioRomanoTG/69203");
check("articleId falls back to canonical url", articleId({ link: "https://example.com/s/1?utm_medium=x#frag" }) === "https://example.com/s/1");
check("canonicalUrl strips tracking", canonicalUrl("https://example.com/a/?utm_source=x&fbclid=y") === "https://example.com/a");
check("spam: betting promo", isSpamPost("Join our channel for betting tips, promo code WINNER, subscribe now for free bets!"));
check("spam: emoji only", isSpamPost("⚽🔥🔥🔥"));
check("spam: full time score post", isSpamPost("FULL TIME: Arsenal 2-4 Real Madrid. Real Madrid beat Arsenal for the first time in history tonight."));
check("not spam: real news", !isSpamPost("Official, confirmed. Unai Emery signs new long term deal at Aston Villa valid until June 2031."));
check("cleanPostText strips signature", cleanPostText("Arsenal have failed to win in six games in all competitions this season. @vetland_sports_football1").endsWith("season."));

console.log("== Duplicate detection ==");
const t1 = headlineTokens("Arsenal confirm signing of striker Viktor Gyokeres");
const t2 = headlineTokens("Arsenal complete signing of striker Gyokeres");
const t3 = headlineTokens("Liverpool beat Chelsea in Premier League thriller");
check("same story, different wording -> similar", sameStory(t1, t2));
check("different stories -> not similar", !sameStory(t1, t3));
check("similarity is 0..1", tokenSimilarity(t1, t2) > 0.5 && tokenSimilarity(t1, t2) <= 1);
const emeryA = headlineTokens(cleanPostText("Official, confirmed. Unai Emery signs new long term deal at Aston Villa valid until June 2031."));
const emeryB = headlineTokens(cleanPostText("OFFICIAL | Unai Emery has signed a new long term contract with Aston Villa, the club have announced."));
check("same Emery story across channels dedupes at 0.38", storySimilarity(emeryA, emeryB) >= 0.38);
const emeryLiveA = headlineTokens(cleanPostText("🚨🇪🇸 OFFICIAL | Unai Emery (54) has signed a new long term contract with Aston Villa! Statement: Since arriving at Villa Park in 2022, Unai has transformed the Club"));
const emeryLiveB = headlineTokens(cleanPostText("Official, confirmed. Unai Emery signs new long term deal at Aston Villa valid until June 2031."));
check("live Emery long-vs-short dedupes by containment", storySimilarity(emeryLiveA, emeryLiveB) >= 0.38);
check("different stories stay separate", storySimilarity(headlineTokens("Arsenal confirm signing of striker Gyokeres"), headlineTokens("Liverpool beat Chelsea in Premier League thriller")) < 0.38);

console.log("== Credibility ==");
check("confirmed language", classifyCredibility({ title: "Arsenal confirm signing of striker", desc: "" }) === "confirmed");
check("here we go", classifyCredibility({ title: "Done deal, here we go!", desc: "" }) === "confirmed");
check("journalist -> report", classifyCredibility({ title: "United in talks for midfielder", desc: "", journalist: "Fabrizio Romano" }) === "report");
check("rumour language", classifyCredibility({ title: "Chelsea linked with move for winger", desc: "" }) === "rumour");
check("plain news", classifyCredibility({ title: "Liverpool beat Chelsea 2-0", desc: "" }) === "news");
check("2 outlets -> developing", classifyCredibility({ title: "Manager under pressure after defeat", desc: "" }, 2) === "developing");

console.log("== Categories ==");
check("confirmed signing", classifyCategory({ title: "Arsenal confirm signing of striker", desc: "" }, "confirmed").primary === "confirmed-signing");
check("rumour", classifyCategory({ title: "Chelsea linked with winger", desc: "" }, "rumour").primary === "rumour");
check("injury", classifyCategory({ title: "Star striker ruled out with hamstring injury", desc: "" }, "news").primary === "injury");
check("manager", classifyCategory({ title: "Club sack manager after defeat", desc: "" }, "news").primary === "manager");
check("nigerian tag", classifyCategory({ title: "Osimhen scores again for Nigeria", desc: "" }, "news").tags.includes("nigerian"));
check("champions league tag", classifyCategory({ title: "Champions League draw: full fixtures", desc: "" }, "news").tags.includes("champions-league"));
check("spanish confirmed", classifyCategory({ title: "El Real Madrid anuncia el fichaje oficial", desc: "" }, "confirmed").tags.includes("confirmed-signing"));

console.log("== Extraction ==");
check("club extracted", extractClub("Arsenal confirm signing of striker") === "Arsenal");
check("no club -> empty", extractClub("Transfer window dates confirmed") === "");
check("player extracted", extractPlayer("Viktor Gyokeres signs for Arsenal") === "Viktor Gyokeres");
check("no player pattern -> empty", extractPlayer("Arsenal confirm signing of striker") === "");

console.log("== Top 5 filter ==");
check("PL club passes", isTop5({ title: "Arsenal confirm signing of striker" }, classifyCategory({ title: "Arsenal confirm signing of striker", desc: "" }, "confirmed")));
check("La Liga club passes", isTop5({ title: "Real Madrid agree deal for midfielder" }, classifyCategory({ title: "Real Madrid agree deal for midfielder", desc: "" }, "news")));
check("UCL tag passes", isTop5({ title: "Champions League draw: full fixtures" }, classifyCategory({ title: "Champions League draw: full fixtures", desc: "" }, "news")));
check("Turkish club filtered", !isTop5({ title: "Galatasaray agree deal for striker" }, classifyCategory({ title: "Galatasaray agree deal for striker", desc: "" }, "news")));
check("MLS filtered", !isTop5({ title: "MLS to replace conferences with five divisions" }, classifyCategory({ title: "MLS to replace conferences with five divisions", desc: "" }, "news")));
check("generic filtered", !isTop5({ title: "Fifpro calls for post-season rest period" }, classifyCategory({ title: "Fifpro calls for post-season rest period", desc: "" }, "news")));

console.log("== Formatting ==");
const card = await buildTestCard();
check("card has header", card.includes("FOOTBALL NEWS"));
check("card has source + status", card.includes("*Source:*") && card.includes("*Status:*"));
check("card has original post link + footer", card.includes("Original post") && card.includes("t.me/FabrizioRomanoTG") && card.includes("FOOTBALL NEWS UPDATE"));
check("card under caption limit", card.length <= 1000);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
