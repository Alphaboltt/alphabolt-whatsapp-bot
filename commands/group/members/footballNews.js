import {
  getNewsText,
  getNewsStatus,
  getSourceStatus,
  getLatestCollected,
  refreshNewsNow,
  buildTestCard,
  groupSettings,
  CATEGORIES,
  CATEGORY_LABELS,
  watTime,
} from "../../../features/footballNews.js";
import { getGroupData, group } from "../../../db/groupData.js";

// -fnews = latest headlines (unchanged). Admin subcommands control the
// automated football news engine for this group. Control actions are
// owner-only (same rule as -toggle); status views are open to everyone.
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix, isOwner, isGroup } = msgInfoObj;
  const sub = (args[0] || "").toLowerCase();
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const helpText =
    `📰 *Football News Engine*\n━━━━━━━━━━━━━━━━\n` +
    `${prefix}fnews — latest headlines right now\n` +
    `${prefix}fnews status — engine status\n` +
    `${prefix}fnews sources — all sources and their health\n` +
    `${prefix}fnews latest — last stories collected\n` +
    `${prefix}fnews category — news categories\n` +
    `${prefix}fnews settings — this group's news settings\n\n` +
    `*Owner controls:*\n` +
    `${prefix}fnews on | off — automatic news in this group\n` +
    `${prefix}fnews rumour on | off\n` +
    `${prefix}fnews breaking on | off\n` +
    `${prefix}fnews category <name> on | off\n` +
    `${prefix}fnews limit <1-50> — max posts per hour\n` +
    `${prefix}fnews test — send a test card here\n` +
    `${prefix}fnews refresh — check sources now`;

  if (!sub) {
    const text = await getNewsText(6);
    return reply(text);
  }
  if (sub === "help") return reply(helpText);

  if (sub === "status") {
    const s = getNewsStatus();
    const last = s.lastPublished
      ? `\nLast posted: *${s.lastPublished.title}* (${s.lastPublished.source}, ${watTime(s.lastPublished.at)} WAT, ${s.lastPublished.groups} group(s))`
      : "";
    const failing = s.sourcesFailing.length
      ? `\n⚠️ Failing: ${s.sourcesFailing.map((f) => `${f.name} (${f.failures}x)`).join(", ")}`
      : "";
    return reply(
      `⚽ *Football News Engine*\n━━━━━━━━━━━━━━━━\n` +
        `Status: ${s.enabled ? "✅ ON" : "❌ OFF"}\n` +
        `Sources: ${s.sourcesOk}/${s.sourcesTotal} healthy\n` +
        `Polling: publications every ${s.pollMs / 1000}s, journalists every ${s.journalistMs / 60000}min\n` +
        `Last check: ${s.lastPollAt ? watTime(s.lastPollAt) + " WAT" : "not yet"}\n` +
        `Posted today: ${s.postedToday}\n` +
        `X API (journalists): ${s.xApi}${last}${failing}`,
    );
  }

  if (sub === "sources" || sub === "source-status") {
    const s = getSourceStatus();
    const pubs = s.active.filter((x) => x.kind === "publication");
    const journos = s.active.filter((x) => x.kind === "journalist");
    const line = (x) => `${x.ok ? "✅" : x.failures ? "❌" : "⏳"} ${x.name}${x.failures ? ` (${x.failures} fails)` : ""}`;
    return reply(
      `📰 *News Sources*\n━━━━━━━━━━━━━━━━\n*Publications (${pubs.length}):*\n${pubs.map(line).join("\n")}\n\n` +
        `*Journalists (${journos.length}, via Google News${s.xApi === "active" ? " + X API" : ""}):*\n${journos.map(line).join("\n")}\n\n` +
        `*Pending (no public feed):*\n${s.inactive.map((x) => `⏸️ ${x.name} — ${x.reason}`).join("\n")}`,
    );
  }

  if (sub === "latest") {
    const items = await getLatestCollected(5);
    if (!items.length) return reply("📰 Nothing collected yet. The engine seeds on first run and posts only new stories.");
    const lines = items.map(
      (it, i) => `${i + 1}. *${it.title}* (${it.source}) — ${it.credibility || "news"}, ${watTime(it.time instanceof Date ? it.time.getTime() : it.time)} WAT${it.posted ? "" : " (not posted)"}`,
    );
    return reply(`📰 *Latest collected*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}`);
  }

  if (sub === "category" && !args[1]) {
    return reply(
      `🏷️ *News Categories*\n━━━━━━━━━━━━━━━━\n${CATEGORIES.map((c) => `• ${c} — ${CATEGORY_LABELS[c]}`).join("\n")}\n\nOwner: ${prefix}fnews category <name> on|off to filter this group (none selected = all).`,
    );
  }

  if (sub === "settings") {
    if (!isGroup) return reply("Use in a group to see its news settings.");
    const data = await getGroupData(from);
    const s = groupSettings(data);
    return reply(
      `⚙️ *News settings for this group*\n━━━━━━━━━━━━━━━━\n` +
        `Automatic news: ${data?.isNewsOn ? "✅ ON" : "❌ OFF"}\n` +
        `Rumours: ${s.rumours ? "✅ ON" : "❌ OFF"}\n` +
        `Breaking: ${s.breaking ? "✅ ON" : "❌ OFF"}\n` +
        `Max posts/hour: ${s.maxPerHour}\n` +
        `Quiet hours: ${s.quietFrom}:00–${s.quietUntil}:00 WAT\n` +
        `Categories: ${s.categories.length ? s.categories.join(", ") : "all"}`,
    );
  }

  // Everything below changes settings: owner only, group only.
  const controlSubs = ["on", "off", "group", "rumour", "breaking", "category", "limit", "test", "refresh"];
  if (!controlSubs.includes(sub)) return reply(helpText);
  if (!isOwner) return reply("🚫 Only the bot owner can change news settings.");
  if (!isGroup && sub !== "refresh") return reply("Use in a group.");

  const setSettings = async (patch) => {
    const data = await getGroupData(from);
    const current = groupSettings(data);
    await group.updateOne({ _id: from }, { $set: { newsSettings: { ...current, ...patch } } });
    return { ...current, ...patch };
  };

  if (sub === "on" || sub === "off" || sub === "group") {
    const on = sub !== "off";
    await group.updateOne({ _id: from }, { $set: { isNewsOn: on } });
    return reply(`${on ? "✅" : "❌"} Automatic football news turned *${on ? "on" : "off"}* for this group.`);
  }

  if (sub === "rumour" || sub === "breaking") {
    const state = (args[1] || "").toLowerCase();
    if (!["on", "off"].includes(state)) return reply(`Usage: ${prefix}fnews ${sub} on|off`);
    const key = sub === "rumour" ? "rumours" : "breaking";
    await setSettings({ [key]: state === "on" });
    return reply(`${state === "on" ? "✅" : "❌"} *${sub}* turned *${state}* for this group.`);
  }

  if (sub === "category") {
    const name = (args[1] || "").toLowerCase();
    const state = (args[2] || "").toLowerCase();
    if (!CATEGORIES.includes(name) || !["on", "off"].includes(state)) {
      return reply(`Usage: ${prefix}fnews category <name> on|off\nNames: ${CATEGORIES.join(", ")}`);
    }
    const data = await getGroupData(from);
    const current = groupSettings(data);
    let cats = [...current.categories];
    if (state === "on" && !cats.includes(name)) cats.push(name);
    if (state === "off") cats = cats.filter((c) => c !== name);
    await setSettings({ categories: cats });
    return reply(`🏷️ Categories for this group: ${cats.length ? cats.join(", ") : "all (filter cleared)"}`);
  }

  if (sub === "limit") {
    const n = parseInt(args[1], 10);
    if (!Number.isFinite(n) || n < 1 || n > 50) return reply(`Usage: ${prefix}fnews limit <1-50>`);
    await setSettings({ maxPerHour: n });
    return reply(`⏱️ Max news posts per hour for this group: *${n}*`);
  }

  if (sub === "test") {
    const text = await buildTestCard();
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "refresh") {
    await reply("🔄 Checking all sources now…");
    const s = await refreshNewsNow();
    return reply(`✅ Refresh done. Sources healthy: ${s.sourcesOk}/${s.sourcesTotal}. Posted today: ${s.postedToday}.`);
  }

  return reply(helpText);
};

export default () => ({
  cmd: ["fnews", "footballnews", "footynews"],
  section: "football",
  desc: "Football news engine: latest headlines, engine status/sources, and owner controls for automatic news in this group (on/off, rumours, categories, limits).",
  usage: "fnews [status|sources|latest|category|settings|on|off|rumour on|off|breaking on|off|limit <n>|test|refresh]",
  handler,
});
