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
import { parseRss, articleId, buildTestCard } from "../features/footballNews.js";
import { PUBLICATIONS, JOURNALISTS, journalistFeeds } from "../features/newsSources.js";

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

console.log("== RSS parsing ==");
const fixture = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Arsenal confirm signing of striker]]></title>
<link>https://example.com/story/1?utm_source=rss</link>
<guid isPermaLink="false">abc-123</guid>
<pubDate>Fri, 04 Dec 2026 09:00:00 GMT</pubDate>
<description><![CDATA[Arsenal have completed the signing of the striker on a long-term deal, the club confirmed.]]></description>
<media:thumbnail width="240" url="https://img.example.com/a.jpg"/></item>
<item><title>Broken item without link</title></item>
</channel></rss>`;
const parsed = parseRss(fixture, { name: "Test", id: "test" });
check("parses 1 valid item, skips broken one", parsed.length === 1);
check("title decoded", parsed[0].title === "Arsenal confirm signing of striker");
check("image extracted", parsed[0].image === "https://img.example.com/a.jpg");
check("guid extracted", parsed[0].guid === "abc-123");
check("articleId prefers guid", articleId(parsed[0]) === "abc-123");
check("articleId falls back to canonical url", articleId({ link: "https://example.com/s/1?utm_medium=x#frag" }) === "https://example.com/s/1");
check("canonicalUrl strips tracking", canonicalUrl("https://example.com/a/?utm_source=x&fbclid=y") === "https://example.com/a");

console.log("== Duplicate detection ==");
const t1 = headlineTokens("Arsenal confirm signing of striker Viktor Gyokeres");
const t2 = headlineTokens("Arsenal complete signing of striker Gyokeres");
const t3 = headlineTokens("Liverpool beat Chelsea in Premier League thriller");
check("same story, different wording -> similar", sameStory(t1, t2));
check("different stories -> not similar", !sameStory(t1, t3));
check("similarity is 0..1", tokenSimilarity(t1, t2) > 0.5 && tokenSimilarity(t1, t2) <= 1);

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

console.log("== Sources ==");
check("14 publications", PUBLICATIONS.length === 14);
check("18 journalists", JOURNALISTS.length === 18);
check("journalist feeds built", journalistFeeds().length === 18 && journalistFeeds()[0].url.includes("news.google.com"));
check("all publication urls https", PUBLICATIONS.every((p) => p.url.startsWith("https://")));

console.log("== Formatting ==");
const card = await buildTestCard();
check("card has header", card.includes("FOOTBALL NEWS"));
check("card has source + status", card.includes("*Source:*") && card.includes("*Status:*"));
check("card has link + footer", card.includes("Read Full Story") && card.includes("FOOTBALL NEWS UPDATE"));
check("card under caption limit", card.length <= 1000);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
