// Database indexes for MyBotDataDB (Stage 6).
//
// ensureIndexes(db) creates every index the bot's hot queries need. It is
// called once at startup from db/client.js, next to the existing Groups
// "members.id" index. createIndex is idempotent and every index is created
// with background: true, so calling this twice (or restarting the bot) is
// safe: MongoDB returns the existing index instead of creating a duplicate.
// A single index that fails (for example a conflicting definition left over
// from an older build) is logged and skipped, so one bad index never blocks
// the rest or the bot startup.
//
// AuthState needs nothing beyond its default _id index: every read is a
// lookup by _id (creds, signal keys) or a full count / aggregation for the
// status page, and no extra index would speed either of those up.
//
// AuthTable, BotSettings, Settings, PluginSources, PluginConfig,
// QuizUsedQuestions, NigeriaQuizUsedQuestions, FootballNewsSources and
// TelegramGoalPosts are also _id lookups (or tiny full scans of a handful
// of docs), so they need no extra index either.

const INDEXES = [
  // Groups: broadcast targets and the active-group count read every group
  // with the bot switched on (routes/admin.js broadcast + analytics).
  {
    collection: "Groups",
    spec: { isBotOn: 1 },
    options: { background: true },
    why: "find({ isBotOn: true }) for broadcasts and active-group counts",
  },
  // Groups: the football news engine polls every group with news switched
  // on (features/footballNews.js).
  {
    collection: "Groups",
    spec: { isNewsOn: 1 },
    options: { background: true },
    why: "find({ isNewsOn: true }) for the football news engine",
  },
  // Members: the dashboard members list sorts by total messages by
  // default, paged (routes/admin.js /api/admin/members).
  {
    collection: "Members",
    spec: { totalmsg: -1 },
    options: { background: true },
    why: "dashboard members list, default sort by totalmsg desc",
  },
  // ChatLogs: chat history for one group over a time window
  // (utils/chatLogger.js getChatMessages, routes/admin.js chat-history).
  // utils/chatLogger.js already creates this same index on import; the
  // identical spec here is idempotent and keeps every index in one place.
  {
    collection: "ChatLogs",
    spec: { groupJid: 1, timestamp: 1 },
    options: { background: true },
    why: "find({ groupJid, timestamp: { $gte: since } }) for chat history",
  },
  // ChatLogs: time-to-live expiry of old chat logs (7 days). Same note as
  // above: utils/chatLogger.js creates this identical index on import.
  {
    collection: "ChatLogs",
    spec: { timestamp: 1 },
    options: { background: true, expireAfterSeconds: 7 * 24 * 60 * 60 },
    why: "TTL expiry of chat logs older than 7 days",
  },
  // CmdStats: per-group usage rollup (db/cmdStats.js getCommandStats
  // aggregates $match { group } then $group by cmd).
  {
    collection: "CmdStats",
    spec: { group: 1, cmd: 1 },
    options: { background: true },
    why: "aggregate $match { group } + $group by cmd for command stats",
  },
  // Quiz leaderboards: top 10 per group, sorted by points then correct
  // answers (db/quizScores.js, db/nigeriaQuizScores.js,
  // db/whoAmIScores.js, db/wordGameScores.js).
  {
    collection: "QuizScores",
    spec: { groupJid: 1, points: -1, correct: -1 },
    options: { background: true },
    why: "find({ groupJid }).sort({ points: -1, correct: -1 }) leaderboard",
  },
  {
    collection: "NigeriaQuizScores",
    spec: { groupJid: 1, points: -1, correct: -1 },
    options: { background: true },
    why: "find({ groupJid }).sort({ points: -1, correct: -1 }) leaderboard",
  },
  {
    collection: "WhoAmIScores",
    spec: { groupJid: 1, points: -1, correct: -1 },
    options: { background: true },
    why: "find({ groupJid }).sort({ points: -1, correct: -1 }) leaderboard",
  },
  {
    collection: "WordGameScores",
    spec: { groupJid: 1, points: -1, correct: -1 },
    options: { background: true },
    why: "find({ groupJid }).sort({ points: -1, correct: -1 }) leaderboard",
  },
  // Reminders: the due-reminder scan (db/reminders.js). db/reminders.js
  // already creates this same index on import; identical spec, idempotent.
  {
    collection: "Reminders",
    spec: { reminded: 1, remindAt: 1 },
    options: { background: true },
    why: "find({ reminded: false, remindAt: { $lte: now } }) due scan",
  },
  // Reminders: upcoming reminders for one chat (db/reminders.js).
  {
    collection: "Reminders",
    spec: { jid: 1, reminded: 1, remindAt: 1 },
    options: { background: true },
    why: "find({ jid, reminded: false, remindAt: { $gt: now } }) per chat",
  },
  // FootballNewsItems: recent items and the old-item cleanup
  // (features/footballNews.js).
  {
    collection: "FootballNewsItems",
    spec: { time: -1 },
    options: { background: true },
    why: "find({ time: { $gte: since } }).sort({ time: -1 }) + old cleanup",
  },
  // SavedContacts: saved / already-known counts and lists
  // (features/contactSaver.js).
  {
    collection: "SavedContacts",
    spec: { status: 1 },
    options: { background: true },
    why: "countDocuments({ status }) + find({ status: 'saved' })",
  },
  // Referrals: find which company a user already belongs to
  // (db/referrals.js findOne({ 'users.jid': userJid })).
  {
    collection: "Referrals",
    spec: { "users.jid": 1 },
    options: { background: true },
    why: "findOne({ 'users.jid': userJid }) referral lookup",
  },
  // Plugins: list installed plugins in install order
  // (utils/pluginManager.js find({}).sort({ installedAt: 1 })).
  {
    collection: "Plugins",
    spec: { installedAt: 1 },
    options: { background: true },
    why: "find({}).sort({ installedAt: 1 }) installed plugin list",
  },
];

// Create every index in INDEXES on the given db handle. Returns the list
// of indexes that were created (or already existed). Never throws: a
// single failing index is logged and skipped.
export const ensureIndexes = async (db) => {
  const created = [];
  for (const { collection, spec, options } of INDEXES) {
    try {
      await db.collection(collection).createIndex(spec, options);
      created.push({ collection, spec, options });
    } catch (err) {
      console.error(
        `[indexes] could not create index on ${collection} ${JSON.stringify(spec)}: ${err.message}`,
      );
    }
  }
  return created;
};
