import { createHash } from "node:crypto";

// QUN Node — локальный AI-инференс через Ollama.
//
// Безопасность по умолчанию:
// - выключено, пока владелец явно не перечислит модели в QUN_NODE_AI_MODELS;
// - Ollama вызывается только по loopback-адресу (127.0.0.1 / localhost / ::1);
// - модель должна быть и разрешена владельцем, и реально установлена;
// - жёсткие лимиты на длину запроса, число токенов ответа и время выполнения;
// - промпты и ответы не пишутся в логи.

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:\/-]{0,99}$/;

export function parseModelList(value) {
  return String(value || "")
    .split(",")
    .map(v => v.trim())
    .filter(v => MODEL_RE.test(v))
    .slice(0, 16);
}

export function createLocalInference({
  endpoint = "http://127.0.0.1:11434",
  allowedModels = [],
  maxPromptChars = 16000, // шлюз qun-ai-chat отправляет не больше 14 000 символов
  maxMessages = 16,
  maxOutputTokens = 512,
  timeoutMs = 120000,
  fetchImpl = globalThis.fetch
} = {}) {
  const url = new URL(endpoint);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Ollama endpoint must be HTTP(S).");
  if (!LOOPBACK.has(url.hostname.toLowerCase())) {
    throw new Error("QUN Node calls Ollama only on a loopback address (127.0.0.1/localhost).");
  }
  const base = url.origin;
  const allowed = new Set(allowedModels.filter(m => MODEL_RE.test(m)));
  let cache = { at: 0, models: [] };
  const stats = { completed: 0, failed: 0, lastModel: null, lastDurationMs: null, lastError: null };

  const enabled = () => allowed.size > 0;

  async function installedModels() {
    const response = await fetchImpl(base + "/api/tags", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Ollama /api/tags HTTP " + response.status);
    const data = await response.json();
    return (Array.isArray(data?.models) ? data.models : [])
      .map(m => (typeof m?.name === "string" ? m.name : typeof m?.model === "string" ? m.model : ""))
      .filter(Boolean);
  }

  // Модели, которые узел может обслуживать прямо сейчас: разрешены владельцем ∩ установлены.
  async function availableModels({ maxAgeMs = 60000 } = {}) {
    if (!enabled()) return [];
    if (Date.now() - cache.at < maxAgeMs) return cache.models;
    try {
      const installed = new Set(await installedModels());
      const names = [...allowed].filter(m => installed.has(m) || installed.has(m + ":latest"));
      cache = { at: Date.now(), models: names };
    } catch {
      cache = { at: Date.now(), models: [] };
    }
    return cache.models;
  }

  function normalizePayload(payload) {
    if (!payload || typeof payload !== "object") throw new Error("ai_inference: payload required");
    const model = typeof payload.model === "string" ? payload.model : "";
    if (!MODEL_RE.test(model)) throw new Error("ai_inference: invalid model name");
    let messages = [];
    if (Array.isArray(payload.messages)) {
      messages = payload.messages
        .filter(m => m && ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string")
        .slice(-maxMessages)
        .map(m => ({ role: m.role, content: m.content }));
    } else if (typeof payload.prompt === "string") {
      messages = [{ role: "user", content: payload.prompt }];
    }
    if (!messages.length) throw new Error("ai_inference: messages or prompt required");
    const chars = messages.reduce((s, m) => s + m.content.length, 0);
    if (chars > maxPromptChars) throw new Error("ai_inference: prompt exceeds " + maxPromptChars + " characters");
    const requested = Number(payload.maxTokens);
    const numPredict = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), maxOutputTokens) : maxOutputTokens;
    const t = Number(payload.temperature);
    const temperature = Number.isFinite(t) ? Math.min(Math.max(t, 0), 1.5) : 0.3;
    return { model, messages, numPredict, temperature };
  }

  async function run(payload) {
    const req = normalizePayload(payload);
    if (!enabled()) throw new Error("ai_inference is disabled on this node (QUN_NODE_AI_MODELS is empty).");
    if (!allowed.has(req.model)) throw new Error("ai_inference: model is not allowed by the node owner");
    const models = await availableModels({ maxAgeMs: 0 });
    if (!models.includes(req.model)) throw new Error("ai_inference: model is not installed in local Ollama");
    const started = Date.now();
    try {
      const response = await fetchImpl(base + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          stream: false,
          options: { num_predict: req.numPredict, temperature: req.temperature }
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error("Ollama HTTP " + response.status);
      const output = typeof data?.message?.content === "string" ? data.message.content.trim() : "";
      if (!output) throw new Error("Ollama returned an empty answer");
      const durationMs = Date.now() - started;
      stats.completed += 1;
      stats.lastModel = req.model;
      stats.lastDurationMs = durationMs;
      stats.lastError = null;
      return {
        provider: "qun-node-ollama",
        model: req.model,
        output: output.slice(0, 16000),
        outputSha256: createHash("sha256").update(output).digest("hex"),
        promptTokens: Number(data?.prompt_eval_count) || null,
        outputTokens: Number(data?.eval_count) || null,
        durationMs
      };
    } catch (error) {
      stats.failed += 1;
      stats.lastError = error instanceof Error ? error.message : "inference error";
      throw error;
    }
  }

  function snapshot() {
    return { enabled: enabled(), allowedModels: [...allowed], availableModels: cache.models, ...stats };
  }

  return { enabled, availableModels, run, snapshot, normalizePayload };
}
