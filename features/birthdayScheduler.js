// Birthday scheduler (2026-12-11, owner request).
//
// At 00:00 WAT (Africa/Lagos, midnight Nigeria time) on a birthday from
// the Group Birthday List, the bot posts a birthday flyer + prayerful wish
// to the group Alphabolt chose himself with -setbirthdaygroup.
//
// State is file-backed (data/birthday-groups.json, same pattern as
// data/send-queue.json and data/pending-clips.json) so it survives
// restarts and works even when Mongo is unreachable:
//   { groups: ["<group JID>", ...], sent: { "<name>|<year>": "<ISO date>" } }
// `sent` is the once-per-year dedupe: a birthday fires once per year,
// and a restart inside the midnight hour does not re-post it.
//
// Flyer: if a flyer image exists for that person next to the list file
// (e.g. lizz-nana-birthday-flyer.png), it is sent as the image with the
// wish as caption. Otherwise a simple template flyer is generated with
// @napi-rs/canvas (purple, name only, no photo of the person is ever
// invented); if canvas fails, a text wish is sent instead.
//
// The list is re-read from disk on every tick, so Alphabolt can edit
// group-birthday-list.md without a restart. Path is overridable with
// BIRTHDAY_LIST_FILE (default: the goal file).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getSock } from "../core/socketRef.js";

export const BIRTHDAY_TIMEZONE = "Africa/Lagos";
export const DEFAULT_LIST_FILE =
  process.env.BIRTHDAY_LIST_FILE ||
  "/home/hatch/workspace/goals/group-birthday-list-alerts/files/group-birthday-list.md";

const DEFAULT_STATE_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "birthday-groups.json",
);

let stateFile = process.env.BIRTHDAY_STATE_FILE || DEFAULT_STATE_FILE;
export const setStateFile = (p) => { stateFile = p; };
export const getStateFile = () => stateFile;

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

// --- Pure helpers (tested) ---------------------------------------------------

// List lines look like: "- GHOST — December 17" (em dash) or "- Name - March 9".
export const parseBirthdayList = (text) => {
  const out = [];
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("-")) continue;
    const m = line
      .replace(/^-\s*/, "")
      .match(/^(.+?)\s*[—–-]\s*([A-Za-z]+)\s+(\d{1,2})\s*$/);
    if (!m) continue;
    const month = MONTHS[m[2].toLowerCase()];
    const day = parseInt(m[3], 10);
    if (!month || day < 1 || day > 31) continue;
    out.push({ name: m[1].trim(), month, day });
  }
  return out;
};

export const slugifyName = (name) =>
  String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-");

// WAT calendar parts for a Date, via Intl (no date library in the bot).
export const watParts = (date = new Date()) => {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: BIRTHDAY_TIMEZONE,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    year: parseInt(parts.year, 10),
    month: parseInt(parts.month, 10),
    day: parseInt(parts.day, 10),
    hour: parseInt(parts.hour, 10) % 24, // Intl can return "24" at midnight
    minute: parseInt(parts.minute, 10),
  };
};

export const isBirthdayToday = (entry, date = new Date()) => {
  const w = watParts(date);
  return entry.month === w.month && entry.day === w.day;
};

// Midnight window: the 00:00-00:59 WAT hour. The tick runs every minute,
// so an exact 00:00-only check would miss the post if one tick was slow
// or the bot restarted at 00:02. `sent` still guarantees once per year.
export const isMidnightWindow = (date = new Date()) => watParts(date).hour === 0;

export const nextBirthday = (entries, date = new Date()) => {
  const w = watParts(date);
  const sorted = [...entries].sort((a, b) => a.month - b.month || a.day - b.day);
  for (const e of sorted) {
    if (e.month > w.month || (e.month === w.month && e.day >= w.day)) return e;
  }
  return sorted[0] || null;
};

export const findBirthday = (entries, name) => {
  const needle = String(name || "").trim().toLowerCase();
  if (!needle) return null;
  return (
    entries.find((e) => e.name.toLowerCase() === needle) ||
    entries.find((e) => e.name.toLowerCase().includes(needle)) ||
    null
  );
};

// Short prayerful wish, plain English, name only, no invented facts.
export const birthdayWish = (name) =>
  `🎂 Happy Birthday, ${name}! 🎉\n\n` +
  `May God bless you with good health, long life, peace and joy. ` +
  `May this new year bring you favour, open doors and everything you have been praying for. ` +
  `Have a beautiful birthday, ${name}. We celebrate you today! ❤️🙏`;

// Flyer file for a person, if one sits next to the list file:
// <slug>-birthday-flyer.png|jpg|jpeg|webp (e.g. lizz-nana-birthday-flyer.png)
export const flyerPathFor = (name, listDir) => {
  const slug = slugifyName(name);
  if (!slug || !listDir) return null;
  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const p = path.join(listDir, `${slug}-birthday-flyer.${ext}`);
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
};

// Simple template flyer (no photo of the person): purple card, gold text,
// name only. Reuses the @napi-rs/canvas pattern from commands/public/tts.js.
export const generateTemplateFlyer = async (name) => {
  try {
    const { createCanvas } = await import("@napi-rs/canvas");
    const W = 1080, H = 1350;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, "#7C3AED");
    grad.addColorStop(1, "#2E1065");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#F5C518";
    ctx.lineWidth = 10;
    ctx.strokeRect(40, 40, W - 80, H - 80);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const stack = '"Noto Sans", "DejaVu Sans", "Liberation Sans", "Noto Color Emoji", Arial, sans-serif';
    ctx.fillStyle = "#F5C518";
    ctx.font = `bold 90px ${stack}`;
    ctx.fillText("🎂 Happy Birthday 🎂", W / 2, 300);
    // Shrink the name until it fits the card.
    let size = 110;
    const display = String(name || "").slice(0, 40);
    for (; size > 36; size -= 6) {
      ctx.font = `bold ${size}px ${stack}`;
      if (ctx.measureText(display).width <= W - 160) break;
    }
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(display, W / 2, 620);
    ctx.fillStyle = "#E9D5FF";
    ctx.font = `48px ${stack}`;
    ctx.fillText("God bless your new year", W / 2, 820);
    ctx.fillText("with health, joy and favour 🙏", W / 2, 900);
    ctx.fillStyle = "#F5C518";
    ctx.font = `bold 44px ${stack}`;
    ctx.fillText("— Alphabolt Bot —", W / 2, 1120);
    return canvas.toBuffer("image/png");
  } catch (err) {
    console.error("[birthday] template flyer failed:", err.message);
    return null;
  }
};

// --- Persistent state (file-backed, atomic tmp+rename) -----------------------

const readState = () => {
  try {
    if (!fs.existsSync(stateFile)) return { groups: [], sent: {} };
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    return {
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      sent: parsed.sent && typeof parsed.sent === "object" ? parsed.sent : {},
    };
  } catch {
    return { groups: [], sent: {} };
  }
};

const writeState = (state) => {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, stateFile);
  } catch (err) {
    console.error("[birthday] state write failed:", err.message);
  }
};

export const getBirthdayGroups = () => readState().groups;
export const isBirthdayGroup = (jid) => readState().groups.includes(jid);

export const addBirthdayGroup = (jid) => {
  const state = readState();
  if (!state.groups.includes(jid)) {
    state.groups.push(jid);
    writeState(state);
    return true;
  }
  return false;
};

export const removeBirthdayGroup = (jid) => {
  const state = readState();
  const next = state.groups.filter((g) => g !== jid);
  if (next.length === state.groups.length) return false;
  state.groups = next;
  writeState(state);
  return true;
};

export const sentKey = (name, year) => `${name}|${year}`;
export const hasSentBirthday = (name, year) => Boolean(readState().sent[sentKey(name, year)]);
export const markBirthdaySent = (name, year) => {
  const state = readState();
  state.sent[sentKey(name, year)] = new Date().toISOString();
  writeState(state);
};

// --- Sending -----------------------------------------------------------------

export const sendBirthday = async (sock, groupJid, name, listDir) => {
  const wish = birthdayWish(name);
  const flyer = flyerPathFor(name, listDir);
  try {
    if (flyer) {
      const buf = fs.readFileSync(flyer);
      await sock.sendMessage(groupJid, { image: buf, caption: wish });
      return { sent: true, flyer: "file", path: flyer };
    }
    const template = await generateTemplateFlyer(name);
    if (template) {
      await sock.sendMessage(groupJid, { image: template, caption: wish });
      return { sent: true, flyer: "template" };
    }
    await sock.sendMessage(groupJid, { text: wish });
    return { sent: true, flyer: "text" };
  } catch (err) {
    console.error(`[birthday] send failed for ${name} to ${groupJid}:`, err.message);
    return { sent: false, error: err.message };
  }
};

// One tick: at midnight WAT, post today's birthdays once per year to every
// configured group. `now` and list overrides exist so tests can drive it
// without the live bot, list file or network.
export const checkBirthdays = async ({
  now = new Date(),
  sock = null,
  listText = null,
  listDir = null,
} = {}) => {
  const liveSock = sock || getSock();
  if (!liveSock?.user) return { fired: [] };
  if (!isMidnightWindow(now)) return { fired: [] };

  let text = listText;
  let dir = listDir;
  if (text === null) {
    try {
      text = fs.readFileSync(DEFAULT_LIST_FILE, "utf8");
      dir = path.dirname(DEFAULT_LIST_FILE);
    } catch (err) {
      console.error("[birthday] cannot read list:", err.message);
      return { fired: [] };
    }
  }
  const entries = parseBirthdayList(text);
  const { year } = watParts(now);
  const todays = entries.filter((e) => isBirthdayToday(e, now));
  const groups = getBirthdayGroups();
  if (!todays.length || !groups.length) return { fired: [] };

  const fired = [];
  for (const entry of todays) {
    if (hasSentBirthday(entry.name, year)) continue;
    let ok = false;
    for (const groupJid of groups) {
      const r = await sendBirthday(liveSock, groupJid, entry.name, dir);
      if (r.sent) ok = true;
    }
    if (ok) {
      markBirthdaySent(entry.name, year);
      fired.push(entry.name);
    }
  }
  if (fired.length) console.log(`[birthday] posted ${fired.join(", ")} at midnight WAT`);
  return { fired };
};

let _interval = null;
let _running = false;

export const startBirthdayScheduler = () => {
  if (_interval) return;
  _interval = setInterval(async () => {
    if (_running) return;
    _running = true;
    try {
      await checkBirthdays();
    } catch (err) {
      console.error("[birthday] tick:", err.message);
    } finally {
      _running = false;
    }
  }, 60_000).unref();
  checkBirthdays().catch((err) => console.error("[birthday] tick:", err.message));
  console.log("[birthday] Scheduler started (midnight WAT, every minute)");
};
