// AI provider selection (Stage 5).
//   -aiprov                  show the AI provider in use here
//   -aiprov <gemini|groq|auto>  set it
// In a group this sets the GROUP provider (group admins, moderators or the
// owner only). In a DM the owner sets the GLOBAL default, used everywhere
// no group has its own setting. Default is "auto" everywhere: Gemini
// first, Groq fallback, Pollinations last, exactly like before.
// GPT and DeepSeek are not offered: they need API keys Alphabolt has not
// provided.
//
// Placement note: this lives in the public bucket (like -language) with
// in-handler role checks, not in group/admins, because the dispatcher
// refuses admin-bucket commands in DMs, so the DM half of this command
// would be unreachable from the admins bucket.
import { t } from "../../utils/i18n.js";
import { isModeratorJid } from "../../utils/roles.js";
import {
  AI_PROVIDERS,
  getGlobalAiProvider,
  getGroupAiProvider,
  setAiProvider,
} from "../../utils/aiProvider.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, isGroupAdmin, isOwner, senderJid } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  const lang = msgInfoObj.lang || "en";

  // Same guard shape as -language: group settings need a group admin,
  // moderator or the owner; the global default in a DM needs the owner.
  if (isGroup) {
    const isModerator = await isModeratorJid(sock, senderJid).catch(() => false);
    if (!isGroupAdmin && !isOwner && !isModerator) {
      return reply(t("common.noPermission", lang));
    }
  } else if (!isOwner) {
    return reply(t("common.onlyOwner", lang));
  }

  const choice = (args[0] || "").toLowerCase().trim();

  // Plain -aiprov: report the provider in use here.
  if (!choice) {
    const current = isGroup
      ? await getGroupAiProvider(from).catch(() => "auto")
      : await getGlobalAiProvider().catch(() => "auto");
    return reply(
      t(
        "stage5.features.aiprovCurrent",
        lang,
        { provider: current },
        `AI provider here: ${current}. Change it with -aiprov <gemini|groq|auto>.`,
      ),
    );
  }

  if (!AI_PROVIDERS.includes(choice)) {
    return reply(
      t(
        "stage5.features.aiprovInvalid",
        lang,
        { provider: choice },
        `Unknown provider "${choice}". Use gemini, groq or auto.`,
      ),
    );
  }

  try {
    if (isGroup) {
      await setAiProvider("group", from, choice);
      return reply(
        t(
          "stage5.features.aiprovSetGroup",
          lang,
          { provider: choice },
          `AI provider for this group is now ${choice}.`,
        ),
      );
    }
    await setAiProvider("global", null, choice);
    return reply(
      t(
        "stage5.features.aiprovSetGlobal",
        lang,
        { provider: choice },
        `Default AI provider is now ${choice}. Groups with their own setting are not affected.`,
      ),
    );
  } catch (err) {
    console.error("[aiprov] set provider failed:", err.message);
    return reply(
      t("stage5.features.aiprovError", lang, {}, "Could not save the AI provider. Try again."),
    );
  }
};

export default () => ({
  cmd: ["aiprov"],
  desc: "Show or set the AI provider for this group, or the global default in DM.",
  usage: "aiprov | aiprov <gemini|groq|auto>",
  section: "ai",
  handler,
});
