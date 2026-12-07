import {
  AUTOMATION_SWITCHES,
  getAutomationSettings,
  setAutomationSwitch,
  setStatusReactEmoji,
  setStatusReplyText,
  startAlwaysOnline,
  stopAlwaysOnline,
} from "../../features/automation.js";
import { t } from "../../utils/i18n.js";

const LABELS = {
  autoread: "Auto-read",
  typing: "Auto-typing",
  record: "Auto-record",
  online: "Always online",
  statusreact: "Status react",
  statusreply: "Status reply",
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";

  try {
    const settings = await getAutomationSettings();
    const name = (args[0] || "").toLowerCase();

    if (!name) {
      const lines = AUTOMATION_SWITCHES.map(
        (key) => `${settings[key] ? "ON" : "OFF"} - ${LABELS[key]}`,
      );
      lines.push(
        t(
          "stage5.auto.statusReactEmojiLine",
          lang,
          { emoji: settings.statusReactEmoji },
          `Status react emoji: ${settings.statusReactEmoji}`,
        ),
        t(
          "stage5.auto.statusReplyTextLine",
          lang,
          { text: settings.statusReplyText || "-" },
          `Status reply text: ${settings.statusReplyText || "-"}`,
        ),
      );
      return sendMessageWTyping(
        from,
        {
          text:
            t("stage5.auto.listTitle", lang, {}, "Automation switches (all off by default)") +
            "\n\n" +
            lines.join("\n") +
            "\n\n" +
            t(
              "stage5.auto.listHint",
              lang,
              {},
              "Use -auto <switch> on|off, -auto statusreact <emoji>, or -auto statusreply <text>.",
            ),
        },
        { quoted: msg },
      );
    }

    if (name === "statusreact") {
      const emoji = args.slice(1).join(" ").trim();
      if (!emoji) {
        return sendMessageWTyping(
          from,
          {
            text: t(
              "stage5.auto.reactNeedEmoji",
              lang,
              {},
              "Give one emoji to react with. Example: -auto statusreact ❤️",
            ),
          },
          { quoted: msg },
        );
      }
      const saved = await setStatusReactEmoji(emoji);
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.reactSet",
            lang,
            { emoji: saved },
            `Status react emoji set to ${saved}.`,
          ),
        },
        { quoted: msg },
      );
    }

    if (name === "statusreply") {
      const text = args.slice(1).join(" ").trim();
      if (!text) {
        return sendMessageWTyping(
          from,
          {
            text: t(
              "stage5.auto.replyNeedText",
              lang,
              {},
              "Give some text to reply with. Example: -auto statusreply Thanks for the update.",
            ),
          },
          { quoted: msg },
        );
      }
      const saved = await setStatusReplyText(text);
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.replySet",
            lang,
            { text: saved },
            `Status reply text set to: ${saved}`,
          ),
        },
        { quoted: msg },
      );
    }

    if (!AUTOMATION_SWITCHES.includes(name)) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.unknown",
            lang,
            { name },
            `Unknown automation switch: ${name}. Use -auto to see the list.`,
          ),
        },
        { quoted: msg },
      );
    }

    const state = (args[1] || "").toLowerCase();
    if (state !== "on" && state !== "off") {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.needOnOff",
            lang,
            { name },
            `Use -auto ${name} on or -auto ${name} off.`,
          ),
        },
        { quoted: msg },
      );
    }
    await setAutomationSwitch(name, state === "on");
    // The always-online timer starts/stops right away; the other switches
    // are read live on every message, so no restart is needed for any of them.
    if (name === "online") {
      if (state === "on") startAlwaysOnline(sock);
      else stopAlwaysOnline();
    }
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.set",
          lang,
          { name: LABELS[name], state },
          `${LABELS[name]} turned ${state}.`,
        ),
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[auto]", err.message);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "common.error",
          lang,
          {},
          "Sorry, I encountered an error processing your message. Please try again.",
        ),
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["auto"],
  desc: "List and set bot-wide automation switches: autoread, typing, record, online, statusreact, statusreply.",
  usage: "auto | auto <switch> on|off | auto statusreact <emoji> | auto statusreply <text>",
  handler,
});
