// Shared guard for automated group sends (live scores, news, clips).
// WhatsApp returns "forbidden" (403) when the bot was removed from a
// group, or when the group is announcement-only and the bot is not an
// admin. Retrying every poll spams the journal and never succeeds, so a
// forbidden send triggers one groupMetadata probe (a query, not a
// message) and dead groups are skipped for the rest of the process run.
// Group data in MongoDB is never deleted here.

// Dead markings expire: a group that was unreachable for a moment, or
// that re-adds the bot later, gets retried after the TTL instead of
// being skipped until the next process restart.
const DEAD_TTL_MS = 30 * 60 * 1000;
const deadGroups = new Map(); // jid -> markedAt (ms)

const errorDetail = (err) => {
  const parts = [err?.message || String(err || "unknown error")];
  const code = err?.output?.statusCode || err?.statusCode || err?.data?.statusCode;
  if (code) parts.push(`status=${code}`);
  const data = err?.data && typeof err.data === "object" ? err.data : null;
  if (data && Object.keys(data).length) {
    try {
      parts.push(`data=${JSON.stringify(data).slice(0, 200)}`);
    } catch { /* ignore */ }
  }
  return parts.join(" ");
};

const isForbiddenError = (err) => {
  const code = err?.output?.statusCode || err?.statusCode || err?.data?.statusCode;
  if (code === 403) return true;
  return /forbidden|not-authorized|not authorized/i.test(err?.message || "");
};

const logSendError = (label, jid, err) => {
  console.error(`[${label} send] group=${jid} error: ${errorDetail(err)}`);
};

const isDeadGroup = (jid) => {
  const markedAt = deadGroups.get(jid);
  if (markedAt === undefined) return false;
  if (Date.now() - markedAt > DEAD_TTL_MS) {
    deadGroups.delete(jid);
    return false;
  }
  return true;
};
const markDeadGroup = (jid) => deadGroups.set(jid, Date.now());
const deadGroupList = () => [...deadGroups.keys()];

// Probe a group after a forbidden send. Returns { dead, reason }.
// dead=true only on positive evidence the bot cannot post there.
const probeGroup = async (sock, jid) => {
  let meta;
  try {
    meta = await sock.groupMetadata(jid);
  } catch (err) {
    const code = err?.output?.statusCode || err?.statusCode || err?.data?.statusCode;
    // A 500/408/429 or network/timeout failure is a server-side hiccup
    // (common seconds after a reconnect), not proof of removal. Only a
    // hard refusal (403/401/404) means the bot is out of the group.
    if (code === 403 || code === 401 || code === 404) {
      return { dead: true, reason: `groupMetadata refused (${errorDetail(err)}), bot likely removed` };
    }
    return { dead: false, reason: `groupMetadata transient failure (${errorDetail(err)}), will retry on a later send` };
  }
  const participants = meta?.participants || [];
  const botId = (sock.user?.id || "").split(":")[0].split("@")[0];
  const bot = participants.find((p) => (p.id || "").split(":")[0].split("@")[0] === botId);
  if (!bot) {
    return { dead: true, reason: `bot not in participants (${participants.length} members, subject=${JSON.stringify(meta?.subject || "")})` };
  }
  const botAdmin = bot.admin === "admin" || bot.admin === "superadmin";
  if (meta.announce && !botAdmin) {
    return { dead: true, reason: `announcement-only group and bot is not admin (subject=${JSON.stringify(meta?.subject || "")})` };
  }
  return {
    dead: false,
    reason: `metadata ok (${participants.length} members, announce=${!!meta.announce}, botAdmin=${botAdmin}), treating forbidden as transient`,
  };
};

// Handle a failed automated send: log with JID + detail, and on
// forbidden, probe once and skip the group if it is dead.
const handleSendError = async (sock, label, jid, err) => {
  logSendError(label, jid, err);
  if (!isForbiddenError(err) || isDeadGroup(jid)) return;
  const { dead, reason } = await probeGroup(sock, jid);
  if (dead) {
    markDeadGroup(jid);
    console.error(`[${label} send] group=${jid} marked dead, skipping future sends: ${reason}`);
  } else {
    console.error(`[${label} send] group=${jid} forbidden but ${reason}`);
  }
};

// Persistent transient failures (e.g. a group that keeps returning
// server 500s) back off instead of retrying every event and spamming
// the journal: after 3 consecutive failed sends the group is skipped
// for 10 minutes, then tried again. Any success resets the counter.
const BACKOFF_MS = 10 * 60 * 1000;
const failStreak = new Map(); // jid -> { count, until }
const inBackoff = (jid) => {
  const f = failStreak.get(jid);
  if (!f) return false;
  if (f.until && Date.now() < f.until) return true;
  if (f.until && Date.now() >= f.until) failStreak.delete(jid);
  return false;
};
const noteFailure = (label, jid) => {
  const f = failStreak.get(jid) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 3) {
    f.until = Date.now() + BACKOFF_MS;
    f.count = 0;
    console.error(`[${label} send] group=${jid} backing off for 10m after repeated transient failures`);
  }
  failStreak.set(jid, f);
};

// Send with retries: transient failures (server 500s, network blips,
// the seconds right after a reconnect) are retried instead of losing
// the update. A forbidden send probes the group once; only positive
// evidence of removal marks it dead. Returns true when delivered.
const guardedSend = async (sock, label, jid, payload, retries = 2) => {
  if (isDeadGroup(jid) || inBackoff(jid)) return false;
  const delays = [5_000, 20_000];
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await sock.sendMessage(jid, payload);
      failStreak.delete(jid);
      return true;
    } catch (err) {
      logSendError(label, jid, err);
      if (isForbiddenError(err)) {
        const { dead, reason } = await probeGroup(sock, jid);
        if (dead) {
          markDeadGroup(jid);
          console.error(`[${label} send] group=${jid} marked dead, skipping future sends: ${reason}`);
          return false;
        }
        console.error(`[${label} send] group=${jid} forbidden but ${reason}`);
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, delays[attempt] ?? 20_000));
      }
    }
  }
  console.error(`[${label} send] group=${jid} gave up after ${retries + 1} attempts`);
  noteFailure(label, jid);
  return false;
};

export {
  errorDetail,
  isForbiddenError,
  logSendError,
  isDeadGroup,
  markDeadGroup,
  deadGroupList,
  probeGroup,
  handleSendError,
  guardedSend,
};
