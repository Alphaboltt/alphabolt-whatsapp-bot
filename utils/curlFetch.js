// Fetch a text page via curl subprocess, Bun fetch fallback.
// Same approach as features/footballNews.js: axios through the egress
// proxy hangs on some hosts (apkcombo.com, openhymnal.org tested
// 2026-12-08), while curl through the same proxy answers in ~1s.
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";

export const fetchText = async (url, { timeoutSec = 25 } = {}) => {
  try {
    const proc = Bun.spawn(
      ["curl", "-s", "-L", "--max-time", String(timeoutSec), "-A", UA, url],
      { stdout: "pipe", stderr: "pipe" },
    );
    const text = await new Response(proc.stdout).text();
    const code = await proc.exited;
    if (code !== 0 || !text) throw new Error(`curl exit ${code}`);
    return text;
  } catch (curlErr) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutSec * 1000),
      headers: { "User-Agent": UA },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${curlErr.message})`);
    return res.text();
  }
};
