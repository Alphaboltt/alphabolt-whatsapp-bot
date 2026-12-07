import { Router } from "express";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { group } from "../db/groupData.js";
import { member } from "../db/members.js";
import { bot, getBotData } from "../db/botData.js";
import { cmdToText } from "../utils/commandLoader.js";
import { commandRegistry } from "../utils/commandRegistry.js";
import mdClient from "../db/client.js";
import passport from "passport";
import { normalizeJID } from "../utils/lid.js";
import messageQueue from "../queue/messageQueue.js";
import { pushActivity, getLogs, getActivity } from "../notify/adminEvents.js";
import { getCommandStats } from "../db/cmdStats.js";
import { getCookiesContent, saveCookies } from "../functions/cookieManager.js";
import { buildSessionIdFromDocs } from "../utils/sessionBundle.js";
import { setSock } from "../core/socketRef.js";
import {
  createSessionStore,
  resolveSessionStoreName,
  resolveSessionStorePath,
} from "../utils/sessionStore.js";
import {
  createSessionBackup,
  getAuthStateCollection,
} from "../utils/sessionBackup.js";
import {
  createFileSessionBackup,
  listSessionBackups,
  readLiveFileIdentity,
  restoreFileSessionBackup,
} from "../utils/sessionFileBackup.js";
import {
  getLiveIdentity,
  readBackupFile,
  restoreSessionBackup,
} from "../utils/sessionRestore.js";
import {
  installPluginFromSource,
  isSourceAllowed,
  listPlugins,
  listSources,
  mongoStores,
  normalizeSourceUrl,
  reloadPlugin,
  removePlugin,
  setEnabled,
} from "../utils/pluginManager.js";
import { SUPPORTED_LANGS, clearLangCache } from "../utils/i18n.js";
import {
  checkAdminPassword,
  loginBlocked,
  recordLoginFail,
  clearLoginFails,
  isAllowedGoogleProfile,
} from "../utils/adminAuth.js";
import { escapeHtml } from "../notify/telegram.js";

const router = Router();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// The configured session store (utils/sessionStore.js): "mongodb" by
// default, "file" when SESSION_STORE=file. Session routes go through
// this factory so they work (or fail plainly) whatever store is set.
const sessionStoreName = () => {
  try {
    return resolveSessionStoreName();
  } catch {
    return "mongodb";
  }
};
const sessionStoreDir = () => resolveSessionStorePath();

// Tiny in-memory rate limit for the public pairing endpoint (5/hour/IP).
// The dashboard is localhost-only, so req.ip here is the real client.
const pairHits = new Map();
const pairRateLimited = (ip) => {
  const now = Date.now();
  const hits = (pairHits.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (hits.length >= 5) return true;
  hits.push(now);
  pairHits.set(ip, hits);
  return false;
};

// New session id on login (prevents session fixation), then flag it as admin.
const grantAdmin = (req, cb) =>
  req.session.regenerate((err) => {
    if (err) return cb(err);
    req.session.isAdmin = true;
    cb();
  });

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isStr = (v, max) => typeof v === "string" && v.length <= max;

// ── Auth middleware ────────────────────────────────────────────────────────────
function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Unauthorized" });
  return res.redirect("/admin/login");
}

// AuthState stats are cached briefly: the QR page and the dashboard poll
// this endpoint every few seconds, and the count + by-type aggregation
// scans the AuthState store. The ping below still runs on every poll
// (it is cheap), so a dead database is reported at once even while the
// stats are served from cache. Stats come from the configured session
// store, so a file-store bot reports its session files, not an empty
// MongoDB collection.
const AUTH_STATS_TTL_MS = 30_000;
let authStatsCache = null;

const getCachedAuthStateStats = async () => {
  const now = Date.now();
  if (authStatsCache && now - authStatsCache.at < AUTH_STATS_TTL_MS)
    return authStatsCache.data;
  const data = await createSessionStore().getStats();
  authStatsCache = { at: now, data };
  return data;
};

// ── Public bot status (no auth — used by index.ejs to poll connection state) ──
router.get("/api/status", async (req, res) => {
  const sock = req.app.locals.sock;
  let db;
  try {
    // Cheap liveness check: a ping, never a scan.
    await mdClient.db("MyBotDataDB").command({ ping: 1 });
    const authState = await getCachedAuthStateStats();
    db = { ok: true, store: sessionStoreName(), authState };
  } catch (err) {
    // A dead database must never crash this endpoint: report it and keep
    // serving the connection state.
    db = { ok: false, error: err?.message || "Database unavailable." };
  }
  res.json({
    connected: !!sock?.user,
    registered: !!sock?.authState?.creds?.registered,
    db,
  });
});

// ── Public pairing code endpoint (same trust level as the QR page) ───────────
// Anyone who can see the QR page can also request a pairing code.
router.post("/api/pair", async (req, res) => {
  const { phoneNumber } = req.body;
  if (!phoneNumber) return res.status(400).json({ error: "Phone number required." });
  if (pairRateLimited(req.ip || req.socket?.remoteAddress || "unknown")) {
    return res.status(429).json({ error: "Too many pairing requests. Try again in an hour." });
  }

  const sock = req.app.locals.sock;
  if (!sock) return res.status(503).json({ error: "Bot is not ready yet. Try again in a moment." });

  if (sock.authState?.creds?.registered) {
    return res
      .status(400)
      .json({ error: "Bot is already logged in. Use the admin panel to manage the connection." });
  }

  try {
    const clean = String(phoneNumber).replace(/\D/g, "");
    if (clean.length < 7 || clean.length > 15)
      return res
        .status(400)
        .json({ error: "Invalid phone number — include country code, digits only." });
    const code = await sock.requestPairingCode(clean);
    res.json({ ok: true, code });
  } catch (err) {
    // Never leak Baileys internals to the caller.
    res.status(500).json({ error: "Could not reach WhatsApp to make a code. Try again in a moment." });
  }
});

// ── JSON auth endpoints (used by React app) ────────────────────────────────────

router.get("/api/admin/me", (req, res) => {
  const googleAuthEnabled = !!req.app.locals.googleAuthEnabled;
  if (req.session?.isAdmin) return res.json({ authenticated: true, googleAuthEnabled });
  res.status(401).json({ authenticated: false, googleAuthEnabled });
});

router.post("/api/admin/login", (req, res) => {
  if (loginBlocked(req.ip))
    return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });
  if (checkAdminPassword(req.body?.password)) {
    clearLoginFails(req.ip);
    return grantAdmin(req, (err) =>
      err ? res.status(500).json({ error: "Session error." }) : res.json({ ok: true }),
    );
  }
  recordLoginFail(req.ip);
  res.status(401).json({ error: "Incorrect password." });
});

router.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// ── Legacy form login/logout (kept for QR page fallback) ─────────────────────

router.get("/admin/login", (req, res) => {
  // Serve React SPA — index.html is served by the static middleware in index.js
  // This GET is only reached when the static file isn't found; redirect to root.
  if (req.session?.isAdmin) return res.redirect("/admin");
  res.redirect("/admin/#/login");
});

router.post("/admin/login", (req, res) => {
  if (loginBlocked(req.ip))
    return res.status(429).send("Too many attempts. Try again in 15 minutes.");
  if (checkAdminPassword(req.body?.password)) {
    clearLoginFails(req.ip);
    return grantAdmin(req, (err) =>
      err ? res.status(500).send("Session error.") : res.redirect("/admin"),
    );
  }
  recordLoginFail(req.ip);
  // (was res.render("login") — that view doesn't exist, so a wrong password was a 500)
  res.redirect("/admin/#/login");
});

router.post("/admin/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/admin/login"));
});

// ── Google OAuth (only when credentials are configured) ────────────────────────
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  router.get("/auth/google", passport.authenticate("google", { scope: ["profile", "email"] }));

  router.get(
    "/auth/google/callback",
    passport.authenticate("google", {
      failureRedirect: "/admin/#/login?error=google_failed",
      failureMessage: true,
    }),
    (req, res) => {
      const email = req.user?.emails?.[0]?.value || "";
      if (!isAllowedGoogleProfile(req.user, process.env.GOOGLE_ALLOWED_EMAILS)) {
        req.logout(() => {});
        return res.status(401).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>401 – Not Authorised</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#080c14;color:#f1f5f9;font-family:system-ui,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center}
    .card{background:#0d1420;border:1px solid rgba(255,255,255,.07);border-radius:16px;padding:48px 40px;text-align:center;max-width:420px;width:90%}
    .code{font-size:72px;font-weight:700;color:#ef4444;line-height:1}
    h1{font-size:22px;margin:16px 0 8px}
    p{color:#94a3b8;font-size:14px;line-height:1.6}
    .email{background:#121c2c;border:1px solid rgba(239,68,68,.3);color:#ef4444;border-radius:8px;padding:8px 14px;display:inline-block;margin:14px 0;font-size:13px;word-break:break-all}
    a{display:inline-block;margin-top:24px;padding:10px 24px;background:#3b82f6;color:#fff;border-radius:8px;text-decoration:none;font-size:14px}
    a:hover{background:#2563eb}
  </style>
</head>
<body>
  <div class="card">
    <div class="code">401</div>
    <h1>Not Authorised</h1>
    <p>This Google account is not allowed to access the admin panel.</p>
    <div class="email">${escapeHtml(email)}</div>
    <p>Contact the bot owner to get access.</p>
    <a href="/auth/google">Try a different account</a>
  </div>
</body>
</html>`);
      }
      grantAdmin(req, (err) =>
        err ? res.status(500).send("Session error.") : res.redirect("/admin/"),
      );
    },
  );
}

// ── API: Stats ─────────────────────────────────────────────────────────────────
router.get("/api/admin/stats", requireAdmin, async (req, res) => {
  try {
    const [groupCount, memberCount, botData] = await Promise.all([
      group.countDocuments(),
      member.countDocuments(),
      getBotData(),
    ]);
    res.json({
      uptime: Math.floor(process.uptime()),
      groupCount,
      memberCount,
      botNumber: process.env.BOT_NUMBER?.split(",")[0] || "Unknown",
      disabledGlobally: botData?.disabledGlobally || [],
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Analytics (new) ───────────────────────────────────────────────────────
router.get("/api/admin/analytics", requireAdmin, async (req, res) => {
  try {
    const [groups, members] = await Promise.all([
      group.find({}, { projection: { grpName: 1, totalMsgCount: 1, isBotOn: 1 } }).toArray(),
      member.find({}).toArray(),
    ]);

    // Top 10 groups by messages
    const topGroups = [...groups]
      .sort((a, b) => (b.totalMsgCount || 0) - (a.totalMsgCount || 0))
      .slice(0, 10)
      .map((g) => ({
        name: (g.grpName || g._id).slice(0, 22),
        messages: g.totalMsgCount || 0,
        active: g.isBotOn,
      }));

    // Top 10 members by total messages
    const topMembers = [...members]
      .sort((a, b) => (b.totalmsg || 0) - (a.totalmsg || 0))
      .slice(0, 10)
      .map((m) => ({
        name: (m.username || m._id.split("@")[0]).slice(0, 22),
        messages: m.totalmsg || 0,
      }));

    // Message type aggregation
    const typeBreakdown = members.reduce(
      (acc, m) => {
        acc.text += m.texttotal || 0;
        acc.image += m.imagetotal || 0;
        acc.video += m.videototal || 0;
        acc.sticker += m.stickertotal || 0;
        acc.pdf += m.pdftotal || 0;
        return acc;
      },
      { text: 0, image: 0, video: 0, sticker: 0, pdf: 0 },
    );

    const totalMessages = Object.values(typeBreakdown).reduce((a, b) => a + b, 0);
    const activeGroups = groups.filter((g) => g.isBotOn).length;
    const blockedMembers = members.filter((m) => m.isBlock).length;

    res.json({
      topGroups,
      topMembers,
      typeBreakdown,
      totalMessages,
      activeGroups,
      blockedMembers,
      totalGroups: groups.length,
      totalMembers: members.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Bot Health (new) ──────────────────────────────────────────────────────
router.get("/api/admin/bot/health", requireAdmin, (req, res) => {
  try {
    const mem = process.memoryUsage();
    // Command counts are computed live from the registry, never hardcoded:
    // files is one entry per registered command file (plugins included),
    // keys is the total number of registered command names.
    const details = commandRegistry.listDetails();
    const commandFiles =
      details.public.length + details.members.length + details.admins.length + details.owner.length;
    res.json({
      uptime: Math.floor(process.uptime()),
      memory: {
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        rss: mem.rss,
        external: mem.external,
      },
      connected: !!req.app.locals.sock?.user,
      // registered = a WhatsApp session exists in AuthState. The dashboard
      // maps connected + registered into plain English: connected, not
      // connected (session exists, link lost), or needs pairing (no session).
      registered: !!req.app.locals.sock?.authState?.creds?.registered,
      nodeVersion: process.version,
      pid: process.pid,
      platform: process.platform,
      commandCounts: {
        files: commandFiles,
        keys: commandRegistry.count(),
        byBucket: {
          public: commandRegistry.count("public"),
          members: commandRegistry.count("members"),
          admins: commandRegistry.count("admins"),
          owner: commandRegistry.count("owner"),
        },
      },
      // Recent errors, newest last, from the same console-interceptor ring
      // buffer that feeds the Logs page. No new log store was invented.
      recentErrors: getLogs(20, "error").map((e) => ({ ts: e.ts, message: e.msg })),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Broadcast (new) ───────────────────────────────────────────────────────
router.post("/api/admin/broadcast", requireAdmin, async (req, res) => {
  const { message, targetJids } = req.body;
  if (typeof message !== "string" || !message.trim())
    return res.status(400).json({ error: "Message is required." });
  if (message.length > 4096) return res.status(400).json({ error: "Message too long (max 4096)." });
  if (
    targetJids !== undefined &&
    !(
      Array.isArray(targetJids) &&
      targetJids.length <= 2000 &&
      targetJids.every((j) => isStr(j, 100) && j.includes("@"))
    )
  )
    return res.status(400).json({ error: "targetJids must be a list of JIDs." });

  const sock = req.app.locals.sock;
  if (!sock) return res.status(503).json({ error: "Bot is not connected. Cannot send messages." });

  try {
    // Resolve target JIDs
    let jids = targetJids;
    if (!Array.isArray(jids) || jids.length === 0) {
      const activeGroups = await group
        .find({ isBotOn: true }, { projection: { _id: 1 } })
        .toArray();
      jids = activeGroups.map((g) => g._id);
    }

    let sent = 0,
      failed = 0;
    for (const jid of jids) {
      try {
        await messageQueue.enqueue(jid, () => sock.sendMessage(jid, { text: message.trim() }), 2);
        sent++;
      } catch {
        failed++;
      }
    }

    pushActivity("broadcast_sent", {
      sent,
      failed,
      total: jids.length,
      preview: message.trim().slice(0, 60),
    });
    res.json({ ok: true, sent, failed, total: jids.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Reconnect — creates a fresh socket without restarting the process ────
// Use this after logout or clear-auth so the bot gets a new QR/pairing code.
router.post("/api/admin/reconnect", requireAdmin, async (req, res) => {
  try {
    const reconnect = req.app.locals.reconnect;
    if (!reconnect) return res.status(503).json({ error: "Reconnect function not available." });

    // Fire and don't await — startSock is async and the QR/connect events
    // will be broadcast via WebSocket once the new socket is ready.
    reconnect();

    res.json({
      ok: true,
      message: "Reconnecting… watch the QR page for the new QR code or use the pairing code.",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Restart the Node process (full restart) ───────────────────────────────
// Only needed if reconnect alone isn't enough (e.g. memory issues).
// Spawns a new copy of this process then exits the current one.
router.post("/api/admin/restart", requireAdmin, (req, res) => {
  res.json({ ok: true, message: "Process restarting…" });
  setTimeout(async () => {
    const { spawn } = await import("child_process");
    const child = spawn(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
      detached: true,
    });
    child.unref();
    process.exit(0);
  }, 600);
});

// ── API: Logout bot from WhatsApp (new) ───────────────────────────────────────
// Logs the bot out AND clears the saved AuthState session, so a fresh
// pairing is needed before it can connect again. Baileys logout() only
// tells WhatsApp to drop this device; it does not delete the creds from
// the database, so the wipe below is what makes the logout stick.
// Recovery path after this: click Reconnect (fresh socket, new QR on the
// bot page), then pair with a code or scan the QR. Only the live session is
// wiped: groups, scores, settings, logs and every other collection are
// untouched. The -logout owner command runs the same steps.
router.post("/api/admin/logout-bot", requireAdmin, async (req, res) => {
  const sock = req.app.locals.sock;
  if (!sock) return res.status(503).json({ error: "Bot is not connected." });
  try {
    await sock.logout("Admin logout via dashboard");
    const deleted = await createSessionStore().clear();
    setSock(null);
    req.app.locals.sock = null;
    res.json({
      ok: true,
      deleted,
      message:
        "Bot logged out of WhatsApp and the saved session was cleared. Click Reconnect, then pair again with a code or QR.",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Pairing code (admin dashboard - requires auth) ───────────────────────
router.post("/api/admin/request-pair", requireAdmin, async (req, res) => {
  const { phoneNumber } = req.body;
  if (!phoneNumber) return res.status(400).json({ error: "Phone number is required." });

  const sock = req.app.locals.sock;
  if (!sock) return res.status(503).json({ error: "Bot socket is not ready." });

  if (sock.authState?.creds?.registered) {
    return res
      .status(400)
      .json({ error: "Bot is already logged in. Clear auth first, then restart the bot." });
  }

  try {
    // Strip everything except digits
    const clean = phoneNumber.replace(/\D/g, "");
    if (clean.length < 7 || clean.length > 15)
      return res.status(400).json({ error: "Invalid phone number." });

    const code = await sock.requestPairingCode(clean);
    res.json({ ok: true, code });
  } catch (err) {
    // Never leak Baileys internals to the caller.
    res.status(500).json({ error: "Could not reach WhatsApp to make a code. Try again in a moment." });
  }
});

// ── API: Export session ID (admin dashboard - requires auth) ───────────────
// Builds the ALPHABOLT~ session string from the live session in MongoDB so
// the owner can paste it into another deploy as SESSION_ID. Read-only: it
// never modifies, clears or re-pairs the session, and the string is never
// logged. The response is not cached.
//
// Store note: this export only works when the session is stored in
// MongoDB. A file-store bot (SESSION_STORE=file) gets a plain-English
// error instead of an export built from the wrong place. The MongoDB
// flow below is unchanged from Stage 3.
router.get("/api/admin/session-id", requireAdmin, async (req, res) => {
  if (sessionStoreName() === "file") {
    return res.status(501).json({
      error:
        "Session export is only available when the session is stored in MongoDB. This bot stores its session in files, so export is not supported here. Use the session backup instead.",
    });
  }
  try {
    const authCollection = mdClient.db("MyBotDataDB").collection("AuthState");
    const docs = await authCollection.find({}).toArray();
    const sessionId = buildSessionIdFromDocs(docs);
    const keyCount = docs.filter((d) => d?._id !== "creds").length;
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, sessionId, keyCount });
  } catch (err) {
    if (err.message === "bad session bundle")
      return res
        .status(400)
        .json({ error: "Bot is not paired yet. Pair it first, then try again." });
    res.status(500).json({ error: err.message });
  }
});

// ── API: Clear auth database (new) ────────────────────────────────────────────
// THE single wipe path for a dead session: use this (dashboard Clear Auth
// button) when the bot is stuck, expired or revoked and will not reconnect.
// It deletes only the live session through the configured session store
// (utils/sessionStore.js), the same wipe logout-bot and the -logout command
// run. Do not add a second wipe path: every flow that clears the session
// goes through here. After clearing, click Reconnect for a fresh socket,
// then pair with a code or scan the new QR. Groups, scores, settings, logs
// and every other collection are untouched.
router.post("/api/admin/clear-auth", requireAdmin, async (req, res) => {
  try {
    const deleted = await createSessionStore().clear();
    // End the live socket too. Wiping the database alone is not enough:
    // the still-running socket keeps its creds in memory and the next
    // creds.update writes them straight back into the emptied collection.
    // No logout() here: the session is already dead or stuck, so just
    // close the connection. Reconnect then builds a fresh socket.
    const sock = req.app.locals.sock;
    if (sock) {
      try {
        if (sock.end) await sock.end();
        else sock.ws?.close();
      } catch {}
      setSock(null);
      req.app.locals.sock = null;
    }
    res.json({
      ok: true,
      deleted,
      message: "Auth cleared and the connection closed. Click Reconnect, then pair again with a code or QR.",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Session backups (Stage 8) ──────────────────────────────────────────
// The Session panel lists the backup files on disk, makes a new backup,
// and restores one with a confirm step. Backups live in the repo root as
// authstate-backup*.json (gitignored, never committed). A backup file is
// only ever addressed by its bare file name: any path in the name is
// refused, so a request can never reach outside the backup directory.
// Nothing here returns session material, only file names, identities,
// counts and dates.
//
// Restore works exactly like the -restore owner command: the backup is
// read and its identity checked against the live session BEFORE anything
// is written, then only documents missing from the live session are
// added, the live creds are never touched, and the creds hash is
// verified afterwards. The confirm step is a one-use token from the
// preview call, good for 60 seconds; a restart cancels any pending
// restore, which is the safe default.
const RESTORE_CONFIRM_WINDOW_MS = 60_000;
const restorePending = new Map();

const getPendingRestore = (token) => {
  const entry = restorePending.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    restorePending.delete(token);
    return null;
  }
  return entry;
};

// A bare backup file name only: no slashes, no "..", must look like a
// session backup file. Anything else is refused.
const resolveBackupFile = (fileName) => {
  if (typeof fileName !== "string" || !fileName) return null;
  if (fileName !== path.basename(fileName)) return null;
  if (!/^authstate-backup.*\.json$/.test(fileName)) return null;
  return path.join(repoRoot, fileName);
};

const readLiveSessionIdentity = async () => {
  if (sessionStoreName() === "file") return readLiveFileIdentity(sessionStoreDir());
  return getLiveIdentity(getAuthStateCollection());
};

router.get("/api/admin/session/backups", requireAdmin, async (req, res) => {
  try {
    const backups = await listSessionBackups(repoRoot);
    res.json({ store: sessionStoreName(), backups });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/session/backups", requireAdmin, async (req, res) => {
  try {
    const result =
      sessionStoreName() === "file"
        ? await createFileSessionBackup({ sessionDir: sessionStoreDir(), backupDir: repoRoot })
        : await createSessionBackup({});
    res.json({
      ok: true,
      store: sessionStoreName(),
      fileName: result.fileName,
      identity: result.identity,
      documentCount: result.documentCount,
      createdAt: result.createdAt,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/session/restore/preview", requireAdmin, async (req, res) => {
  const filePath = resolveBackupFile(req.body?.fileName);
  if (!filePath) {
    return res.status(400).json({ error: "Give a backup file name, for example authstate-backup-device3-1796671057107.json." });
  }
  try {
    const backup = await readBackupFile(filePath);
    const live = await readLiveSessionIdentity();
    if (backup.identity !== live.identity) {
      return res.json({
        ok: false,
        fileName: req.body.fileName,
        backupIdentity: backup.identity,
        documentCount: backup.documentCount,
        createdAt: backup.createdAt,
        liveIdentity: live.identity,
        matches: false,
        message: `Restore refused: the backup belongs to ${backup.identity} but the live session is ${live.identity}. Identities must match exactly. Nothing was written.`,
      });
    }
    const token = crypto.randomBytes(32).toString("hex");
    restorePending.set(token, {
      filePath,
      fileName: req.body.fileName,
      backupIdentity: backup.identity,
      expiresAt: Date.now() + RESTORE_CONFIRM_WINDOW_MS,
    });
    res.json({
      ok: true,
      token,
      fileName: req.body.fileName,
      backupIdentity: backup.identity,
      documentCount: backup.documentCount,
      createdAt: backup.createdAt,
      liveIdentity: live.identity,
      matches: true,
      message: `Restore this backup into the live session? Only documents missing from the live session will be added. Nothing already saved will be overwritten, and the live creds will never be touched. Confirm within 60 seconds.`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/api/admin/session/restore/confirm", requireAdmin, async (req, res) => {
  const entry = getPendingRestore(req.body?.token);
  if (!entry) {
    return res.status(400).json({
      error: "No restore is waiting for confirmation. Preview a backup first, then confirm within 60 seconds.",
    });
  }
  restorePending.delete(req.body.token);
  try {
    const result =
      sessionStoreName() === "file"
        ? await restoreFileSessionBackup({ sessionDir: sessionStoreDir(), backupPath: entry.filePath })
        : await restoreSessionBackup({
            collection: getAuthStateCollection(),
            backupPath: entry.filePath,
          });
    res.json({
      ok: result.ok,
      identity: result.identity,
      insertedCount: result.insertedCount,
      skippedCount: result.skippedCount,
      totalInBackup: result.totalInBackup,
      liveTotalAfter: result.liveTotalAfter,
      credsUnchanged: result.credsUnchanged,
      message: result.message,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Plugins (Stage 8) ────────────────────────────────────────────────────
// The Plugins panel lists installed plugins, installs one from a trusted
// source, removes one, reloads one, and turns one on or off. Install
// follows the same rules as the -install owner command: the source must
// be on the allowlist, the file is scanned for banned patterns, missing
// dependencies refuse the install, and the checksum is recorded and
// checked on every load. Nothing is downloaded until the owner confirms:
// the preview call only normalises the URL, checks the allowlist and
// works out the plugin name, and returns a one-use token good for 60
// seconds. A restart cancels any pending install, which is the safe
// default. The warning text the panel shows before confirming is in the
// preview response.
const INSTALL_CONFIRM_WINDOW_MS = 60_000;
const installPending = new Map();

const getPendingInstall = (token) => {
  const entry = installPending.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    installPending.delete(token);
    return null;
  }
  return entry;
};

const VALID_PLUGIN_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

// A name for the plugin file, from the explicit name or from the URL.
// Only lower-case letters, digits, dashes and underscores are kept.
// Same rules as the -install command.
const derivePluginName = (url, explicitName) => {
  if (explicitName) return explicitName.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  try {
    const base = new URL(url).pathname.split("/").pop() || "";
    return base.replace(/\.js$/i, "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
  } catch {
    return "";
  }
};

const isValidPluginName = (name) =>
  typeof name === "string" && name.length <= 64 && VALID_PLUGIN_NAME.test(name);

// Only the safe manifest fields leave the server. No file paths, no
// internals, and nothing a plugin could have stored that is sensitive.
const mapPlugin = (p) => ({
  name: p?._id || p?.name || "unknown",
  version: p?.version || "0.0.0",
  description: p?.description || "",
  category: p?.category || "misc",
  author: p?.author || "",
  commands: p?.commands || p?.aliases || [],
  status: p?.status || (p?.enabled === false ? "disabled" : "loaded"),
  enabled: p?.enabled !== false,
  sourceUrl: p?.sourceUrl || "",
  installedAt: p?.installedAt || null,
  failureReason: p?.failureReason || p?.reason || "",
});

router.get("/api/admin/plugins", requireAdmin, async (req, res) => {
  try {
    const stores = mongoStores();
    const [plugins, sources] = await Promise.all([listPlugins(stores), listSources(stores)]);
    res.json({ plugins: plugins.map(mapPlugin), sources });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/plugins/install/preview", requireAdmin, async (req, res) => {
  const { url, name } = req.body || {};
  if (typeof url !== "string" || !url.trim()) {
    return res.status(400).json({ error: "Give a plugin source URL." });
  }
  try {
    const normalized = normalizeSourceUrl(url);
    const sources = await listSources(mongoStores());
    if (!isSourceAllowed(normalized, sources)) {
      return res.status(400).json({
        error: `That source is not on the allowlist. Add it first with -plugins allow add ${new URL(normalized).origin}/`,
      });
    }
    const pluginName = derivePluginName(normalized, name);
    if (!pluginName || !VALID_PLUGIN_NAME.test(pluginName)) {
      return res.status(400).json({
        error:
          "Could not work out a plugin name from that URL. Give one: letters, numbers, - and _ only.",
      });
    }
    const token = crypto.randomBytes(32).toString("hex");
    installPending.set(token, {
      url: normalized,
      name: pluginName,
      expiresAt: Date.now() + INSTALL_CONFIRM_WINDOW_MS,
    });
    res.json({
      ok: true,
      token,
      url: normalized,
      name: pluginName,
      file: `plugins/${pluginName}.js`,
      warning:
        "Only install code you trust. The plugin will be able to add new commands to the bot, reply to messages, and read its own saved settings. It will NOT be able to read the bot session, environment variables, or the database, or touch files outside plugins/. The file is checked for banned patterns and its checksum is recorded, but that is a tripwire, not a sandbox.",
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/api/admin/plugins/install/confirm", requireAdmin, async (req, res) => {
  const entry = getPendingInstall(req.body?.token);
  if (!entry) {
    return res.status(400).json({
      error: "No install is waiting for confirmation. Preview a plugin first, then confirm within 60 seconds.",
    });
  }
  installPending.delete(req.body.token);
  try {
    const result = await installPluginFromSource({
      url: entry.url,
      name: entry.name,
      fetchImpl: fetch,
      stores: mongoStores(),
    });
    res.json({ ok: true, plugin: mapPlugin(result) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/plugins/:name/remove", requireAdmin, async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  if (!isValidPluginName(name)) return res.status(400).json({ error: "Unknown plugin name." });
  try {
    const result = await removePlugin(name, mongoStores());
    if (!result.ok) return res.status(404).json({ error: result.error });
    res.json({ ok: true, name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/plugins/:name/reload", requireAdmin, async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  if (!isValidPluginName(name)) return res.status(400).json({ error: "Unknown plugin name." });
  try {
    const result = await reloadPlugin(name, mongoStores());
    if (!result.ok) return res.status(500).json({ error: result.error });
    res.json({ ok: true, name, commands: result.commands || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/plugins/:name/enabled", requireAdmin, async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  if (!isValidPluginName(name)) return res.status(400).json({ error: "Unknown plugin name." });
  if (typeof req.body?.enabled !== "boolean") {
    return res.status(400).json({ error: "enabled must be true or false." });
  }
  try {
    const result = await setEnabled(name, req.body.enabled, mongoStores());
    res.json({ ok: true, plugin: mapPlugin(result) });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// ── API: Languages (Stage 8) ──────────────────────────────────────────────────
// The six languages the bot can reply in (Stage 5). The Groups page sets
// a group's language with PATCH /api/admin/groups/:jid { lang }.
router.get("/api/admin/languages", requireAdmin, (req, res) => {
  res.json({ languages: SUPPORTED_LANGS, default: "en" });
});

// ── API: Commands ──────────────────────────────────────────────────────────────
router.get("/api/admin/commands", requireAdmin, async (req, res) => {
  try {
    const [cmds, botData] = await Promise.all([cmdToText(), getBotData()]);
    const disabled = botData?.disabledGlobally || [];
    const annotate = (list, type) =>
      list.map((c) => ({ ...c, type, disabledGlobally: c.cmd.some((k) => disabled.includes(k)) }));
    res.json({
      publicCommands: annotate(cmds.publicCommands, "public"),
      groupCommands: annotate(cmds.groupCommands, "group"),
      adminCommands: annotate(cmds.adminCommands, "admin"),
      ownerCommands: annotate(cmds.ownerCommands, "owner"),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/commands/:cmd", requireAdmin, async (req, res) => {
  const { disabled, aliases = [] } = req.body;
  const primary = decodeURIComponent(req.params.cmd);
  if (
    !isStr(primary, 40) ||
    !Array.isArray(aliases) ||
    aliases.length > 20 ||
    !aliases.every((a) => isStr(a, 40))
  )
    return res.status(400).json({ error: "Invalid command name or aliases." });
  const allKeys = [...new Set([primary, ...aliases])];
  try {
    if (disabled) {
      await bot.updateOne(
        { _id: "bot" },
        {
          $setOnInsert: { youtube_session: "" },
          $addToSet: { disabledGlobally: { $each: allKeys } },
        },
        { upsert: true },
      );
    } else {
      await bot.updateOne({ _id: "bot" }, { $pullAll: { disabledGlobally: allKeys } });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Groups ────────────────────────────────────────────────────────────────
router.get("/api/admin/groups", requireAdmin, async (req, res) => {
  try {
    const groups = await group.find({}, { projection: { chatHistory: 0 } }).toArray();
    res.json(groups);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/groups/:jid", requireAdmin, async (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  const allowed = [
    "isBotOn",
    "isChatBotOn",
    "isImgOn",
    "is91Only",
    "isAutoStickerOn",
    "isRankNotifOn",
    "isNewsOn",
    "isLiveScoreOn",
    "lang",
    "cmdBlocked",
    "rules",
    "welcome",
  ];
  const update = {};
  for (const key of allowed) {
    if (!(key in req.body)) continue;
    const v = req.body[key];
    if (key === "lang" && !SUPPORTED_LANGS[v])
      return res.status(400).json({ error: "Unknown language code." });
    if ((key === "rules" || key === "welcome") && !isStr(v, 2000))
      return res.status(400).json({ error: `${key} must be text up to 2000 characters` });
    if (
      key === "cmdBlocked" &&
      !(Array.isArray(v) && v.length <= 200 && v.every((c) => isStr(c, 40)))
    )
      return res.status(400).json({ error: "cmdBlocked must be a list of command names" });
    if (key.startsWith("is") && typeof v !== "boolean")
      return res.status(400).json({ error: `${key} must be true or false` });
    update[key] = v;
  }
  if (!Object.keys(update).length) return res.status(400).json({ error: "No valid fields" });
  try {
    await group.updateOne({ _id: jid }, { $set: update });
    // A language change must show up at once, not after the 5-minute
    // language cache expires.
    if ("lang" in update) clearLangCache();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/admin/groups/:jid/members", requireAdmin, async (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  try {
    const grp = await group.findOne({ _id: jid }, { projection: { members: 1 } });
    res.json(grp?.members || []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/admin/groups/:jid/chat-history", requireAdmin, async (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  const hours = Math.min(Math.max(parseInt(req.query.hours || 24), 1), 24);
  try {
    const chatLogs = mdClient.db("MyBotDataDB").collection("ChatLogs");
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);
    const messages = await chatLogs
      .find({ groupJid: jid, timestamp: { $gte: since } })
      .sort({ timestamp: 1 })
      .toArray();
    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Members ───────────────────────────────────────────────────────────────
router.get("/api/admin/members", requireAdmin, async (req, res) => {
  const { sort = "totalmsg", order = "desc" } = req.query;
  // query params can arrive as arrays/objects (?search[$ne]=x): only accept plain strings, escape regex chars
  const search =
    typeof req.query.search === "string" ? escapeRegex(req.query.search.slice(0, 100)) : "";
  const pageN = Math.max(parseInt(req.query.page) || 1, 1);
  const limitN = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
  const skip = (pageN - 1) * limitN;
  const query = search
    ? {
        $or: [
          { _id: { $regex: search, $options: "i" } },
          { username: { $regex: search, $options: "i" } },
        ],
      }
    : {};
  const allowedSort = [
    "totalmsg",
    "texttotal",
    "imagetotal",
    "videototal",
    "stickertotal",
    "pdftotal",
    "username",
  ];
  const sortField = allowedSort.includes(sort) ? sort : "totalmsg";
  const sortDir = order === "asc" ? 1 : -1;
  try {
    const [members, total] = await Promise.all([
      member
        .find(query)
        .sort({ [sortField]: sortDir })
        .skip(skip)
        .limit(limitN)
        .toArray(),
      member.countDocuments(query),
    ]);
    res.json({ members, total, page: pageN, limit: limitN });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/members/:jid", requireAdmin, async (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  const { action } = req.body;
  try {
    if (action === "block") {
      await member.updateOne({ _id: jid }, { $set: { isBlock: true } });
      pushActivity("member_blocked", { jid });
    } else if (action === "unblock") {
      await member.updateOne({ _id: jid }, { $set: { isBlock: false } });
      pushActivity("member_unblocked", { jid });
    } else if (action === "resetWarnings") {
      await member.updateOne({ _id: jid }, { $set: { warning: [] } });
    } else if (action === "resetMsgCount") {
      await member.updateOne(
        { _id: jid },
        {
          $set: {
            totalmsg: 0,
            texttotal: 0,
            imagetotal: 0,
            videototal: 0,
            stickertotal: 0,
            pdftotal: 0,
          },
        },
      );
    } else {
      return res.status(400).json({ error: "Unknown action" });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Logs ──────────────────────────────────────────────────────────────────
router.get("/api/admin/logs", requireAdmin, (req, res) => {
  const { limit = 200, level = "all", since = 0 } = req.query;
  res.json({ logs: getLogs(limit, level, since) });
});

// ── API: Activity feed ─────────────────────────────────────────────────────────
router.get("/api/admin/activity", requireAdmin, (_req, res) => {
  res.json({ activity: getActivity() });
});

// ── API: Command usage stats ───────────────────────────────────────────────────
// Persisted in MongoDB (survives restarts), { stats: { command: count } }
router.get("/api/admin/command-stats", requireAdmin, async (_req, res) => {
  try {
    const rows = await getCommandStats();
    res.json({ stats: Object.fromEntries(rows.map((r) => [r._id, r.count])) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: YT Cookies ────────────────────────────────────────────────────────────
router.get("/api/admin/yt-cookies", requireAdmin, async (req, res) => {
  try {
    const content = await getCookiesContent();
    res.json({ content: content || "" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/yt-cookies", requireAdmin, async (req, res) => {
  const { content } = req.body;
  if (!isStr(content, 500_000))
    return res.status(400).json({ error: "content required (text, max 500 KB)" });
  try {
    await saveCookies(content);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: Direct message ────────────────────────────────────────────────────────
router.post("/api/admin/dm", requireAdmin, async (req, res) => {
  const { jid, message } = req.body;
  if (typeof jid !== "string" || typeof message !== "string" || !jid.trim() || !message.trim()) {
    return res.status(400).json({ error: "jid and message are required." });
  }
  if (message.length > 4096) return res.status(400).json({ error: "Message too long (max 4096)." });
  const sock = req.app.locals.sock;
  if (!sock) return res.status(503).json({ error: "Bot is not connected." });
  try {
    const normalized = await normalizeJID(sock, jid.trim());
    await messageQueue.enqueue(
      normalized,
      () => sock.sendMessage(normalized, { text: message.trim() }),
      0,
    );
    pushActivity("dm_sent", { to: jid, preview: message.trim().slice(0, 60) });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
