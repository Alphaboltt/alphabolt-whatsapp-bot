// GitHub repo info (Stage 5). Public GitHub API, no key.
//   -github <owner/repo>
// Sends a small info card (name, description, stars, language) plus a
// codeload zip link for the default branch. The zip itself is never
// downloaded or sent (size). Unauthenticated rate limit applies, so
// responses are cached in memory for 10 minutes and kept small.
import axios from "axios";
import { t } from "../../../utils/i18n.js";

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // "owner/repo" -> { data, expiresAt }

export const __clearGithubCacheForTests = () => cache.clear();

export const parseRepoArg = (arg) => {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(String(arg || "").trim());
  return m ? { owner: m[1], repo: m[2] } : null;
};

export const buildZipUrl = (owner, repo, branch) =>
  `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${branch}`;

export const fetchRepoInfo = async (owner, repo, httpGet = axios.get) => {
  const key = `${owner}/${repo}`.toLowerCase();
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.data;

  const res = await httpGet(`https://api.github.com/repos/${owner}/${repo}`, {
    timeout: 15000,
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Alphabolt-WhatsApp-Bot" },
    validateStatus: () => true,
  });
  if (res.status === 404) {
    const err = new Error("repo not found");
    err.status = 404;
    throw err;
  }
  if (res.status !== 200) throw new Error(`GitHub API HTTP ${res.status}`);
  const d = res.data || {};
  const info = {
    fullName: d.full_name || key,
    description: d.description || "",
    stars: typeof d.stargazers_count === "number" ? d.stargazers_count : 0,
    language: d.language || "Unknown",
    branch: d.default_branch || "main",
    url: d.html_url || `https://github.com/${owner}/${repo}`,
  };
  info.zipUrl = buildZipUrl(owner, repo, info.branch);
  cache.set(key, { data: info, expiresAt: Date.now() + CACHE_TTL_MS });
  return info;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const parsed = parseRepoArg(args[0]);
  if (!parsed) {
    return reply(
      t("stage5.features.githubUsage", lang, {}, "Send a repo like this: -github owner/repo"),
    );
  }

  try {
    const info = await fetchRepoInfo(parsed.owner, parsed.repo);
    return reply(
      t(
        "stage5.features.githubCard",
        lang,
        {
          name: info.fullName,
          description: info.description || "No description.",
          stars: String(info.stars),
          language: info.language,
          zip: info.zipUrl,
          url: info.url,
        },
        `${info.fullName}\n${info.description || "No description."}\nStars: ${info.stars} | Language: ${info.language}\nRepo: ${info.url}\nDownload zip: ${info.zipUrl}`,
      ),
    );
  } catch (err) {
    console.error("[github] failed:", err.message);
    if (err.status === 404) {
      return reply(
        t(
          "stage5.features.githubNotFound",
          lang,
          { repo: `${parsed.owner}/${parsed.repo}` },
          `Could not find repo ${parsed.owner}/${parsed.repo}. Check the name and try again.`,
        ),
      );
    }
    return reply(
      t("stage5.features.githubFailed", lang, {}, "GitHub did not answer. Try again in a bit."),
    );
  }
};

export default () => ({
  cmd: ["github"],
  desc: "Show info about a GitHub repo, with a zip download link.",
  usage: "github <owner/repo>",
  section: "tools",
  handler,
});
