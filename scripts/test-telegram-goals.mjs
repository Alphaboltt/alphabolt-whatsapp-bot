// Tests for Telegram goal videos. Run: bun scripts/test-telegram-goals.mjs
import {
  parseChannelHtml,
  captionMinutes,
  captionScores,
  postMatchesGoal,
  scorerMatchesArabic,
  goalCaption,
} from "../features/telegramGoals.js";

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

console.log("== Preview parsing ==");
const fixture = `
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="Premierleague101/905">
<div class="tgme_widget_message_text">د 21 جووووووووووول أول فولهام في مرمى توتنهام هوتسبر. [0-1] ⚽️ رودريغو مونيز.</div>
<video src="https://cdn1.telesco.pe/file/abc.mp4?token=x" class="tgme_widget_message_video"></video>
<span class="tgme_widget_message_video_duration">0:14</span>
<time datetime="2026-12-03T20:25:19+00:00">20:25</time></div></div>
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="Premierleague101/907">
<div class="tgme_widget_message_text">نهاية المباراة توتنهام 1-1 فولهام</div>
<time datetime="2026-12-03T21:52:26+00:00">21:52</time></div></div>`;
const posts = parseChannelHtml(fixture, "Premierleague101");
check("parses 2 posts", posts.length === 2);
check("post key built", posts[0].key === "Premierleague101/905");
check("video url extracted", posts[0].videoUrl.includes("telesco.pe"));
check("duration parsed 14s", posts[0].durationSec === 14);
check("text post has no video", posts[1].videoUrl === "");
check("time parsed", posts[0].timeMs === Date.parse("2026-12-03T20:25:19+00:00"));

console.log("== Caption minutes and scores ==");
check("arabic minute د 21", captionMinutes("د 21 جووول").includes(21));
check("arabic minute د60", captionMinutes("د60 جووول التعادل").includes(60));
check("bracket minute [90+4']", captionMinutes("GOAL [90+4']").includes(90));
check("bracket score [0-1]", captionScores("[0-1] goal").some(([h, a]) => h === 0 && a === 1));
check("plain score 2-1", captionScores("Chelsea 2-1 Palace").some(([h, a]) => h === 2 && a === 1));

console.log("== Arabic scorer transliteration ==");
check("Muniz matches مونيز", scorerMatchesArabic("⚽️ رودريغو مونيز", ["muniz"]));
check("Bergvall matches بيرغفال", scorerMatchesArabic("لوكاس بيرغفال", ["bergvall"]));
check("Haaland does not match مونيز", !scorerMatchesArabic("⚽️ رودريغو مونيز", ["haaland"]));

console.log("== Goal matching (real captions, 2026-12-03/04) ==");
const tottenhamFulham = {
  home: "Tottenham", away: "Fulham",
  homeFull: "Tottenham Hotspur", awayFull: "Fulham",
};
const goalMuniz = { player: "Rodrigo Muniz", minute: "21'" };
const goalTimeMuniz = Date.parse("2026-12-03T20:23:00+00:00");
const postMuniz = {
  key: "Premierleague101/905", channel: "Premierleague101", postId: "905",
  timeMs: Date.parse("2026-12-03T20:25:19+00:00"),
  text: "د 21 جووووووووووول أول فولهام في مرمى توتنهام هوتسبر. [0-1] ⚽️ رودريغو مونيز. 🅰️ أنتوني روبنسون.",
  videoUrl: "https://cdn1.telesco.pe/file/x.mp4", durationSec: 14,
};
check("Muniz Arabic post matches", postMatchesGoal(postMuniz, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));

const goalBergvall = { player: "Lucas Bergvall", minute: "60'" };
const goalTimeBergvall = Date.parse("2026-12-03T21:18:00+00:00");
const postBergvall = {
  key: "Premierleague101/906", channel: "Premierleague101", postId: "906",
  timeMs: Date.parse("2026-12-03T21:20:43+00:00"),
  text: "د60 جوووووووووول التعادل لـ توتنهام هوتسبير ضد فولهام. [1-1] لوكاس بيرغفال 🎯 عمر مرموش.",
  videoUrl: "https://cdn1.telesco.pe/file/y.mp4", durationSec: 0,
};
check("Bergvall Arabic post matches", postMatchesGoal(postBergvall, tottenhamFulham, goalBergvall, goalTimeBergvall, { home: 1, away: 1 }));

const bayernMatch = {
  home: "Bayern", away: "Paderborn",
  homeFull: "Bayern Munich", awayFull: "SC Paderborn 07",
};
const goalOlise = { player: "Michael Olise", minute: "11'" };
const postOlise = {
  key: "NRTGOAL/7184", channel: "NRTGOAL", postId: "7184",
  timeMs: Date.parse("2026-12-04T19:44:42+00:00"),
  text: "گۆڵی یەکەم بۆ بایرن میونشن ئۆلیسێ تۆماریکرد",
  videoUrl: "https://cdn4.telesco.pe/file/z.mp4", durationSec: 0,
};
check("Olise Kurdish post matches", postMatchesGoal(postOlise, bayernMatch, goalOlise, Date.parse("2026-12-04T19:42:00+00:00"), { home: 1, away: 0 }));

const englishPost = {
  key: "skysportsgoal/928", channel: "skysportsgoal", postId: "928",
  timeMs: Date.parse("2026-09-20T14:51:24+00:00"),
  text: "ALEXANDER ISAK OPENS THE SCORING FOR LIVERPOOL! Bournemouth 0-1 Liverpool.",
  videoUrl: "https://cdn1.telesco.pe/file/e.mp4", durationSec: 20,
};
const liverpoolMatch = {
  home: "Bournemouth", away: "Liverpool",
  homeFull: "AFC Bournemouth", awayFull: "Liverpool",
};
check("English Isak post matches", postMatchesGoal(englishPost, liverpoolMatch, { player: "Alexander Isak", minute: "12'" }, Date.parse("2026-09-20T14:49:00+00:00"), { home: 0, away: 1 }));

console.log("== Negative cases must NOT match ==");
check("wrong scorer and wrong minute rejected", !postMatchesGoal(postMuniz, tottenhamFulham, { player: "Erling Haaland", minute: "45'" }, goalTimeMuniz, { home: 0, away: 1 }));
check("post 2h after goal rejected", !postMatchesGoal({ ...postMuniz, timeMs: goalTimeMuniz + 2 * 3600_000 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("post before goal rejected", !postMatchesGoal({ ...postMuniz, timeMs: goalTimeMuniz - 3600_000 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("no-video post rejected", !postMatchesGoal({ ...postMuniz, videoUrl: "" }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("long compilation rejected", !postMatchesGoal({ ...postMuniz, durationSec: 600 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("wrong match teams rejected", !postMatchesGoal(postMuniz, bayernMatch, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("wrong score and no scorer rejected", !postMatchesGoal(
  { ...postMuniz, text: "د 21 جووول فولهام توتنهام [3-0]" },
  tottenhamFulham, { player: "Unknown Player", minute: "21'" }, goalTimeMuniz, { home: 0, away: 1 },
));

console.log("== Caption text ==");
const cap = goalCaption(tottenhamFulham, goalMuniz, postMuniz, { home: 0, away: 1 });
check("caption names scorer and score", cap.includes("Rodrigo Muniz") && cap.includes("0-1"));
check("caption credits channel", cap.includes("@Premierleague101"));
check("caption has no em dash", !cap.includes("—"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
