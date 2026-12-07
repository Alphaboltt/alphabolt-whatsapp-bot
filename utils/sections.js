// Menu sections (Queen-Riam merge, Phase 1, 2026-12-07).
// Every command may declare an optional `section` in its export; the
// command loader defaults it from the folder when missing. `-help` renders
// commands grouped by these sections instead of by folder buckets.
const SECTION_META = {
  football: "⚽ FOOTBALL",
  games: "🎮 GAMES",
  group: "👥 GROUP",
  admin: "🛡️ ADMIN",
  owner: "👑 OWNER",
  public: "🌐 PUBLIC",
  ai: "🤖 AI",
  media: "📸 MEDIA",
  tools: "💻 TOOLS",
};

const SECTION_ORDER = [
  "football",
  "games",
  "group",
  "admin",
  "owner",
  "public",
  "ai",
  "media",
  "tools",
];

// Folder the loader found the command in -> default section.
const FOLDER_SECTIONS = {
  public: "public",
  members: "group",
  admins: "admin",
  owner: "owner",
};

const sectionFor = (explicit, folder) => {
  if (explicit && SECTION_META[explicit]) return explicit;
  return FOLDER_SECTIONS[folder] || "public";
};

export { SECTION_META, SECTION_ORDER, sectionFor };
