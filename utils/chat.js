/**
 * LLM helpers: Ollama (wabot) -> Gemini for chat (askLLM), NVIDIA Nemotron -> Gemini for
 * one-shot command tasks (askHeavy). All expose OpenAI-compatible /chat/completions,
 * so one request shape serves them.
 */
import dotenv from "dotenv";

dotenv.config();
const OLLAMA_URL = "http://127.0.0.1:11434/v1/chat/completions";
const OLLAMA_MODEL = "wabot";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const POLLINATIONS_URL = "https://text.pollinations.ai/openai";
const POLLINATIONS_MODEL = "openai";
const POLLINATIONS_MAX_TOKENS = 400; // anonymous tier rejects larger requests
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = "openai/gpt-oss-120b";
const NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const NVIDIA_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
// Normal replies land in 1-5s; the free tier sometimes stalls a request for good, so fail over early.
const NVIDIA_TIMEOUT_MS = 12000;
const NVIDIA_RPM = 36; // the key allows 40/min; headroom for clock skew
const TIMEOUT_MS = 15000;
const MAX_LOCAL_CHARS = 1500;

async function complete(
  url,
  model,
  messages,
  maxTokens,
  apiKey,
  timeoutMs = TIMEOUT_MS,
  extra = {},
) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, ...extra }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${model} HTTP ${res.status}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error(`${model} returned an empty reply`);
  return text;
}

async function askGemini(messages, maxTokens, reason) {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const start = Date.now();
  const text = await complete(GEMINI_URL, GEMINI_MODEL, messages, maxTokens, key);
  console.log(`[askLLM] gemini/${GEMINI_MODEL} (${reason}) ${Date.now() - start}ms`);
  return text;
}

const hasGeminiKey = () => Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);

/**
 * Vision: one image + text to Gemini (the only vision-capable model in
 * the chain). Uses the native generateContent endpoint with the
 * x-goog-api-key header: new-style AQ. keys hang on the OpenAI-compatible
 * endpoint. Throws when no Gemini key is configured.
 */
export async function askVision({
  system,
  text,
  imageBase64,
  mime = "image/png",
  maxTokens = 250,
}) {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const start = Date.now();
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [
          {
            parts: [{ text }, { inlineData: { mimeType: mime, data: imageBase64 } }],
          },
        ],
        generationConfig: { maxOutputTokens: maxTokens },
      }),
      signal: AbortSignal.timeout(45000),
    },
  );
  if (!res.ok) throw new Error(`gemini vision HTTP ${res.status}`);
  const data = await res.json();
  const out = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();
  if (!out) throw new Error("gemini vision returned an empty reply");
  console.log(`[askVision] gemini/${GEMINI_MODEL} ${Date.now() - start}ms`);
  return out;
}

/**
 * Vision fallback on the free Pollinations tier. Its 16,000-character
 * prompt cap means the image must arrive as a small JPEG (roughly
 * 160px, low quality) or the request is rejected outright.
 */
export async function askVisionFallback({ system, text, imageBase64, maxTokens = 200 }) {
  const messages = [
    { role: "system", content: system },
    {
      role: "user",
      content: [
        { type: "text", text },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
      ],
    },
  ];
  const start = Date.now();
  const out = await complete(
    POLLINATIONS_URL,
    POLLINATIONS_MODEL,
    messages,
    maxTokens,
    null,
    45000,
  );
  console.log(`[askVision] pollinations fallback ${Date.now() - start}ms`);
  return out;
}
const hasGroqKey = () => Boolean(process.env.GROQ_API_KEY);

async function askGroq(messages, maxTokens, reason) {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const start = Date.now();
  const text = await complete(GROQ_URL, GROQ_MODEL, messages, maxTokens, key);
  console.log(`[askLLM] groq/${GROQ_MODEL} (${reason}) ${Date.now() - start}ms`);
  return text;
}

// Free, no-key fallback so the chatbot works out of the box. The anonymous tier
// occasionally returns 429/503, so retry a couple of times before giving up.
async function askPollinations(messages, maxTokens, reason) {
  const start = Date.now();
  const capped = Math.min(maxTokens || POLLINATIONS_MAX_TOKENS, POLLINATIONS_MAX_TOKENS);
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const text = await complete(POLLINATIONS_URL, POLLINATIONS_MODEL, messages, capped);
      console.log(
        `[askLLM] pollinations/${POLLINATIONS_MODEL} (${reason}) ${Date.now() - start}ms`,
      );
      return text;
    } catch (err) {
      lastErr = err;
      console.warn(`[askLLM] pollinations attempt ${attempt} failed: ${err.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastErr;
}

// Cloud chain: the provider order for one askLLM call.
//   auto   — Gemini first, Groq fallback, free Pollinations last.
//   gemini — Gemini first only (Groq is skipped), Pollinations last.
//   groq   — Groq first only (Gemini is skipped), Pollinations last.
// A provider is only tried when its key is configured; a missing key just
// means that step is skipped, it is not an error.
async function askCloud(messages, maxTokens, reason, provider = "auto") {
  const order =
    provider === "gemini" ? ["gemini"] : provider === "groq" ? ["groq"] : ["gemini", "groq"];
  for (const name of order) {
    if (name === "gemini" && hasGeminiKey()) {
      try {
        return await askGemini(messages, maxTokens, reason);
      } catch (err) {
        console.warn(`[askLLM] gemini failed: ${err.message}`);
      }
    }
    if (name === "groq" && hasGroqKey()) {
      try {
        return await askGroq(messages, maxTokens, reason);
      } catch (err) {
        console.warn(`[askLLM] groq failed: ${err.message}`);
      }
    }
  }
  return askPollinations(messages, maxTokens, reason);
}

// USE_LOCAL_LLM=false (or 0) skips Ollama entirely; unset means enabled.
const localEnabled = () => !/^(false|0)$/i.test(process.env.USE_LOCAL_LLM?.trim() ?? "");

/**
 * USE_LOCAL_LLM=false sends everything to Gemini. Otherwise, prompts over MAX_LOCAL_CHARS (system message excluded) go straight to Gemini,
 * since the local model runs with a 2048-token context.
 * @param {{role: "system"|"user"|"assistant", content: string}[]} messages
 * @param {{maxTokens?: number, provider?: "auto"|"gemini"|"groq"}} [opts]
 *   provider selects the cloud chain (see askCloud). "auto" (the default)
 *   keeps the existing behaviour: local Ollama first, then the cloud chain.
 *   An explicit "gemini" or "groq" skips Ollama entirely, so a group or
 *   owner that set a provider with -aiprov actually gets that provider.
 * @returns {Promise<string>} reply text
 */
export async function askLLM(messages, { maxTokens, provider = "auto" } = {}) {
  const normalizedProvider = ["auto", "gemini", "groq"].includes(provider) ? provider : "auto";
  if (normalizedProvider === "gemini" || normalizedProvider === "groq") {
    return askCloud(messages, maxTokens, `provider ${normalizedProvider}`, normalizedProvider);
  }
  const chars = messages.reduce(
    (n, m) => (m.role === "system" ? n : n + (m.content?.length ?? 0)),
    0,
  );
  if (!localEnabled()) return askCloud(messages, maxTokens, "USE_LOCAL_LLM=false", "auto");
  if (chars > MAX_LOCAL_CHARS) {
    return askCloud(messages, maxTokens, `prompt ${chars} chars > ${MAX_LOCAL_CHARS}`, "auto");
  }

  const start = Date.now();
  try {
    const text = await complete(OLLAMA_URL, OLLAMA_MODEL, messages, maxTokens);
    console.log(`[askLLM] ollama/${OLLAMA_MODEL} (local) ${Date.now() - start}ms`);
    return text;
  } catch (err) {
    console.warn(`[askLLM] ollama failed after ${Date.now() - start}ms: ${err.message}`);
    return askCloud(messages, maxTokens, "fallback", "auto");
  }
}

// Sliding one-minute window shared by every command, so the bot never trips NVIDIA's 429.
const nvidiaCalls = [];
function takeNvidiaSlot() {
  const cutoff = Date.now() - 60_000;
  while (nvidiaCalls.length && nvidiaCalls[0] < cutoff) nvidiaCalls.shift();
  if (nvidiaCalls.length >= NVIDIA_RPM) return false;
  nvidiaCalls.push(Date.now());
  return true;
}

/**
 * One-shot task for commands (parse, translate, answer): Nemotron with thinking off for speed,
 * Gemini when NVIDIA_API_KEY is unset, the per-minute budget is spent, or the call fails.
 * Nemotron has no structured-output mode, so callers wanting JSON must ask for it in the prompt
 * and validate the result themselves.
 * @param {{role: "system"|"user"|"assistant", content: string}[]} messages
 * @param {{maxTokens?: number, timeoutMs?: number}} [opts] timeoutMs bounds the Nemotron attempt only
 * @returns {Promise<string>} reply text
 */
export async function askHeavy(messages, { maxTokens = 512, timeoutMs = NVIDIA_TIMEOUT_MS } = {}) {
  const key = process.env.NVIDIA_API_KEY;
  let reason = "NVIDIA_API_KEY not set";
  if (key) {
    const start = Date.now();
    if (takeNvidiaSlot()) {
      try {
        const text = await complete(NVIDIA_URL, NVIDIA_MODEL, messages, maxTokens, key, timeoutMs, {
          temperature: 0.3,
          chat_template_kwargs: { enable_thinking: false },
        });
        console.log(`[askHeavy] nvidia/${NVIDIA_MODEL} ${Date.now() - start}ms`);
        return text;
      } catch (err) {
        reason = "nvidia failed";
        console.warn(`[askHeavy] nvidia failed after ${Date.now() - start}ms: ${err.message}`);
      }
    } else reason = `nvidia over ${NVIDIA_RPM} rpm`;
  }
  return askCloud(messages, maxTokens, reason);
}
