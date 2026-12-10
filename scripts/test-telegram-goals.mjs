// Tests for Telegram goal videos. Run: bun scripts/test-telegram-goals.mjs
import {
  parseChannelHtml,
  captionMinutes,
  captionScores,
  postMatchesGoal,
  postMatchesGoalLoose,
  scorerMatchesArabic,
  goalCaption,
  parseGoalCaption,
  channels,
  ONLY_CHANNEL,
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
// Route 3 (2026-12-05) matches on exact new score + team + goal word even
// without a scorer name, so "wrong scorer" alone no longer rejects when the
// snapshot is the true post-goal score. A wrong score still rejects.
check("wrong scorer, wrong minute and wrong score rejected", !postMatchesGoal(postMuniz, tottenhamFulham, { player: "Erling Haaland", minute: "45'" }, goalTimeMuniz, { home: 1, away: 0 }));
check("post 2h after goal rejected", !postMatchesGoal({ ...postMuniz, timeMs: goalTimeMuniz + 2 * 3600_000 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("post before goal rejected", !postMatchesGoal({ ...postMuniz, timeMs: goalTimeMuniz - 3600_000 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("no-video post rejected", !postMatchesGoal({ ...postMuniz, videoUrl: "" }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("long compilation rejected", !postMatchesGoal({ ...postMuniz, durationSec: 600 }, tottenhamFulham, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("wrong match teams rejected", !postMatchesGoal(postMuniz, bayernMatch, goalMuniz, goalTimeMuniz, { home: 0, away: 1 }));
check("wrong score and no scorer rejected", !postMatchesGoal(
  { ...postMuniz, text: "د 21 جووول فولهام توتنهام [3-0]" },
  tottenhamFulham, { player: "Unknown Player", minute: "21'" }, goalTimeMuniz, { home: 0, away: 1 },
));

console.log("== Caicedo case (real post 918, 2026-12-05) ==");
check("Caicedo matches كايسيدو (c/k fold)", scorerMatchesArabic("جووووووووووول 1-0 تشيلسي ضد ليفربول | كايسيدو", ["caicedo"]));
check("Haaland does not match كايسيدو", !scorerMatchesArabic("جووووووووووول 1-0 تشيلسي ضد ليفربول | كايسيدو", ["haaland"]));
const chelseaLiverpool = {
  home: "Chelsea", away: "Liverpool",
  homeFull: "Chelsea", awayFull: "Liverpool",
};
const goalCaicedo = { player: "Caicedo M.", minute: "17'" };
const goalTimeCaicedo = Date.parse("2026-12-05T12:45:00+00:00");
const post918 = {
  key: "Premierleague101/918", channel: "Premierleague101", postId: "918",
  timeMs: Date.parse("2026-12-05T12:50:20+00:00"),
  text: "جووووووووووول 1-0 تشيلسي ضد ليفربول | كايسيدو",
  videoUrl: "https://cdn1.telesco.pe/file/c.mp4", durationSec: 0,
};
check("post 918 matches Caicedo 1-0 (route 1 scorer)", postMatchesGoal(post918, chelseaLiverpool, goalCaicedo, goalTimeCaicedo, { home: 1, away: 0 }));
check("post 918 matches via route 3 (score+team+goal word, scorer unmatchable)", postMatchesGoal(post918, chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 1, away: 0 }));
check("route 3 rejects wrong score", !postMatchesGoal(post918, chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 2, away: 0 }));
check("route 3 rejects stale 0-0 snapshot", !postMatchesGoal({ ...post918, text: "جووووووووووول 0-0 تشيلسي ضد ليفربول" }, chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 0, away: 0 }));
check("route 3 rejects wrong teams", !postMatchesGoal(post918, bayernMatch, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 1, away: 0 }));
check("route 3 rejects caption without goal word", !postMatchesGoal({ ...post918, text: "1-0 تشيلسي ضد ليفربول | كايسيدو" }, chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 1, away: 0 }));
check("route 3 accepts Kurdish goal word", postMatchesGoal(
  { ...post918, key: "NRTGOAL/9999", channel: "NRTGOAL", postId: "9999", text: "گۆڵ 1-0 تشيلسي ليفربول" },
  chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 1, away: 0 },
));
check("route 3 accepts Latin goal word", postMatchesGoal(
  { ...post918, key: "x/1", channel: "x", postId: "1", text: "GOAL! Chelsea 1-0 Liverpool" },
  chelseaLiverpool, { player: "Unknown Player", minute: "17'" }, goalTimeCaicedo, { home: 1, away: 0 },
));

console.log("== Kudus case (real NRTGOAL post 7194, 2026-12-06) ==");
const tottenhamArsenal = {
  home: "Tottenham", away: "Arsenal",
  homeFull: "Tottenham Hotspur", awayFull: "Arsenal",
};
const goalKudus = { player: "Mohammed Kudus", minute: "38'" };
const goalTimeKudus = Date.parse("2026-12-06T17:08:00+00:00");
const post7194 = {
  key: "NRTGOAL/7194", channel: "NRTGOAL", postId: "7194",
  timeMs: Date.parse("2026-12-06T17:23:17+00:00"),
  text: "گۆڵە نایابەکەی تۆتنهام لە ئارسناڵ",
  videoUrl: "https://cdn1.telesco.pe/file/k.mp4", durationSec: 0,
};
check("strict routes miss Kurdish team+goalword caption (no score/scorer)", !postMatchesGoal(post7194, tottenhamArsenal, goalKudus, goalTimeKudus, { home: 1, away: 0 }));
check("loose route matches Kurdish team+goalword caption", postMatchesGoalLoose(post7194, tottenhamArsenal, goalKudus, goalTimeKudus, { home: 1, away: 0 }));
check("loose route rejects wrong teams", !postMatchesGoalLoose(post7194, bayernMatch, goalKudus, goalTimeKudus, { home: 1, away: 0 }));
check("loose route rejects stale 0-0 snapshot", !postMatchesGoalLoose(post7194, tottenhamArsenal, goalKudus, goalTimeKudus, { home: 0, away: 0 }));
check("loose route rejects caption without goal word", !postMatchesGoalLoose({ ...post7194, text: "تۆتنهام لە ئارسناڵ" }, tottenhamArsenal, goalKudus, goalTimeKudus, { home: 1, away: 0 }));

console.log("== @Futbol_Goals_Highlights only (2026-12-10) ==");
check("only channel is Futbol_Goals_Highlights", ONLY_CHANNEL === "Futbol_Goals_Highlights" && channels().length === 1 && channels()[0] === ONLY_CHANNEL);
const parsed902 = parseGoalCaption("Goal l Arsenal 0-1 Real Madrid l Kylian Mbappe");
check("structured caption parsed", parsed902?.home === "Arsenal" && parsed902?.away === "Real Madrid" && parsed902?.homeScore === 0 && parsed902?.awayScore === 1 && parsed902?.scorer === "Kylian Mbappe");
// Real posts from yesterday, 2026-12-09 (fetched live 2026-12-10).
const arsenalReal = { home: "Arsenal", away: "Real Madrid", homeFull: "Arsenal", awayFull: "Real Madrid" };
const post902 = { key: "Futbol_Goals_Highlights/902", channel: ONLY_CHANNEL, postId: "902", timeMs: Date.parse("2026-12-09T20:07:00Z"), text: "Goal l Arsenal 0-1 Real Madrid l Kylian Mbappe", videoUrl: "https://cdn1.telesco.pe/file/a.mp4", durationSec: 0 };
check("Mbappe 0-1 matches", postMatchesGoal(post902, arsenalReal, { player: "Kylian Mbappe", minute: "12'" }, post902.timeMs - 3*60000, { home: 0, away: 1 }));
check("structured route rejects wrong score", !postMatchesGoal(post902, arsenalReal, { player: "Unknown Player", minute: "12'" }, post902.timeMs - 3*60000, { home: 0, away: 2 }));
check("structured route rejects swapped teams", !postMatchesGoal(post902, { home: "Real Madrid", away: "Arsenal", homeFull: "Real Madrid", awayFull: "Arsenal" }, { player: "Unknown Player", minute: "12'" }, post902.timeMs - 3*60000, { home: 1, away: 0 }));
const post904 = { ...post902, key: "Futbol_Goals_Highlights/904", postId: "904", timeMs: Date.parse("2026-12-09T20:20:41Z"), text: "Goal l Arsenal 1-2 Real Madrid l Martin Ødegaard" };
check("Odegaard diacritic caption matches", postMatchesGoal(post904, arsenalReal, { player: "Martin Odegaard", minute: "31'" }, post904.timeMs - 3*60000, { home: 1, away: 2 }));
const post905 = { ...post902, key: "Futbol_Goals_Highlights/905", postId: "905", timeMs: Date.parse("2026-12-09T20:31:17Z"), text: "Goal l Arsenal 1-3 Real Madrid l Real Madrid" };
check("own-goal style scorer field still matches on teams+score", postMatchesGoal(post905, arsenalReal, { player: "William Saliba", minute: "40'" }, post905.timeMs - 3*60000, { home: 1, away: 3 }));
const dortmundInter = { home: "Dortmund", away: "Inter", homeFull: "Borussia Dortmund", awayFull: "Inter" };
const post921 = { ...post902, key: "Futbol_Goals_Highlights/921", postId: "921", timeMs: Date.parse("2026-12-09T22:02:57Z"), text: "Goal l Borussia Dortmund 2-1 Inter Milan l Maximilian Beier" };
check("Inter Milan caption matches Flashscore Inter", postMatchesGoal(post921, dortmundInter, { player: "Maximilian Beier", minute: "89'" }, post921.timeMs - 3*60000, { home: 2, away: 1 }));
const post903 = { ...post902, key: "Futbol_Goals_Highlights/903", postId: "903", timeMs: Date.parse("2026-12-09T20:16:03Z"), text: "Goal l Arsenal 0-2 Real Madrid l Yan Diomande", videoUrl: "" };
check("no-video post on the channel rejected", !postMatchesGoal(post903, arsenalReal, { player: "Yan Diomande", minute: "20'" }, post903.timeMs - 3*60000, { home: 0, away: 2 }));


console.log("== Caption text ==");
const cap = goalCaption(tottenhamFulham, goalMuniz, postMuniz, { home: 0, away: 1 });
check("caption names scorer and score", cap.includes("Rodrigo Muniz") && cap.includes("0-1"));
check("caption credits channel", cap.includes("@Premierleague101"));
check("caption has no em dash", !cap.includes("—"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
