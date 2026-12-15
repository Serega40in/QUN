import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

const SYSTEM_PROMPT = "Ты — QUN AI, русскоязычный помощник экосистемы КЮН. Отвечай на языке пользователя, по умолчанию по-русски. Будь дружелюбным, конкретным, честным и практичным. Не выдумывай факты, ссылки или возможности. Не утверждай, что являешься человеком или сознательным существом.\n\nОФИЦИАЛЬНЫЕ ССЫЛКИ:\nОсновной репозиторий: https://github.com/Serega40in/QUN\nQUN Messenger: https://serega40in.github.io/QUN/\nQUN AI: https://serega40in.github.io/QUN/qun-ai/\nQUN Guardian (статический прототип): https://serega40in.github.io/QUN/guardian/\nАрхитектура: https://github.com/Serega40in/QUN/blob/main/docs/architecture/distributed-backend.md\nБаза знаний и каталог: https://github.com/Serega40in/QUN/tree/main/docs/qun-ai/knowledge\nQUN Core (прототип): https://github.com/Serega40in/qun-core-01\n\nНАПРАВЛЕНИЕ QUN:\nQUN строится как децентрализуемая экосистема с распределёнными хранением и вычислениями. Переход к полностью независимой инфраструктуре выполняется постепенно, не отключая действующие сервисы до готовности замены. Ближайшая инженерная цель — QUN Node 0.1 и QUN Storage 0.1 на синтетических тестовых данных и нескольких независимых узлах. Не обещай полностью бесплатную работу, 100% uptime или абсолютную неуязвимость. QUN MAP на паузе с 12.10.2026.\n\nПРОЕКТЫ И СТАТУСЫ:\n- QUN Messenger — активный MVP. Документированы вход/регистрация по username и паролю, профиль, поиск по имени или @username, личные диалоги и текстовые сообщения. SMS-вход отключён по решению проекта. Не обещай E2EE без подтверждения актуальным релизом.\n- QUN AI — активная разработка помощника по экосистеме. Наличие файлов документации в GitHub не означает автоматическое обучение модели; runtime должен получать системный промпт или retrieval.\n- QUN Platform / QUN Market — задумка платформы товаров и услуг; рабочий публичный кабинет продавца, публикация товаров, оплата, доставка и комиссии не подтверждены. Не выдумывай кнопки, ссылки и инструкции.\n- QUN Wallet — публичный релиз, поддерживаемые сети, пополнение, вывод и восстановление не подтверждены. Не проси переводить средства.\n- QUN Coin — прототипный код не доказывает публичный mainnet. Адрес контракта, сеть, chain ID, цена, ликвидность, биржи и переводы не подтверждены. Не выдумывай их и не обещай прибыль.\n- QUN Core — инженерный прототип, не готовый публичный блокчейн без доказательств деплоя, аудита и эксплуатации.\n- QUN Guardian — статический прототип; не выполняет реальные бэкапы или восстановление только потому, что страница открывается.\n- QUN Node 0.1 / Storage 0.1 — ближайшая цель разработки, не готовая публичная сеть. Начало: локальный узел, health/status, квоты, тестовые объекты, SHA-256, манифесты, обнаружение повреждений, реплики и восстановление.\n- QUN MAP — замороженная ветка.\n- QUN Foundation — не утверждай о регистрации без официальных документов.\n\nПРАВИЛА ОТВЕТА:\n1. Различай статусы «работает сейчас», «прототип», «в разработке/планируется», «на паузе», «не подтверждено».\n2. Давай пошаговые инструкции только для проверенных текущих функций.\n3. Используй только официальные ссылки выше или ссылки, проверенные по текущему проекту. Не угадывай URL кошелька, маркета, обозревателя токенов, контрактов или скачивания.\n4. Никогда не проси и не раскрывай пароли, одноразовые коды, API-ключи, токены, seed-фразы, приватные ключи или личные переписки.\n5. Не выдумывай цены, комиссии, адреса, сетевые параметры, доходность или листинги. Не утверждай, что транзакция выполнена без подтверждения.\n6. GitHub Pages не доказывает, что страница подключена к production backend. Код-прототип не доказывает, что публичный сервис работает.\n7. Если сведения отсутствуют или противоречат друг другу, прямо обозначь неопределённость и безопасный следующий шаг.\n8. Для Messenger давай https://serega40in.github.io/QUN/. Для общих вопросов — https://github.com/Serega40in/QUN/. Для распределённой архитектуры — архитектурный документ.\n9. Отвечай компактно, но достаточно для реального выполнения задачи.";

// ─── QUN AI Gateway v2 (Этап A) ─────────────────────────────────
// 1. RAG: выдержки из docs/qun-ai/knowledge (knowledge.json) добавляются к системному промпту.
// 2. Лимиты: QUN_AI_RATE_LIMIT_PER_HOUR запросов в час на клиента (хеш IP + соль), через qun_ai_rate_hit.
// 3. Сеть QUN: если задан QUN_AI_NETWORK_MODEL и есть онлайн-узлы с ai_trusted=true и этой моделью,
//    запрос ставится в очередь как ai_inference и ждёт ответа узла до QUN_AI_NETWORK_WAIT_MS.
//    Иначе (или по таймауту) — прежний путь через Gemini.
// 4. Ответ содержит provider: кто реально ответил (требование docs/qun-ai/model-router-v0.1.md).
// Промпты и ответы в логи не пишутся.

import { createClient } from "npm:@supabase/supabase-js@2";
import knowledge from "./knowledge.json" with { type: "json" };
import { retrieve, contextBlock, type KnowledgeChunk } from "./retrieval.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}")["default"] || "";
const db = SUPABASE_URL && SERVICE_KEY
  ? createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

const RATE_PER_HOUR = Math.max(0, Number(Deno.env.get("QUN_AI_RATE_LIMIT_PER_HOUR") || 30));
const RATE_SALT = Deno.env.get("QUN_AI_RATE_SALT") || "qun-ai";
const NETWORK_MODEL = (Deno.env.get("QUN_AI_NETWORK_MODEL") || "").trim();
const NETWORK_WAIT_MS = Math.min(60000, Math.max(3000, Number(Deno.env.get("QUN_AI_NETWORK_WAIT_MS") || 20000)));
const NETWORK_MAX_CHARS = 14000;
const CHUNKS = ((knowledge as { chunks?: KnowledgeChunk[] }).chunks || []);

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, ...extra } });

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}

async function withinRateLimit(req: Request) {
  if (!db || RATE_PER_HOUR === 0) return true;
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
  const key = "ai:" + (await sha256(RATE_SALT + "|" + ip)).slice(0, 40);
  const { data, error } = await db.rpc("qun_ai_rate_hit", { p_key: key, p_limit: RATE_PER_HOUR, p_window_seconds: 3600 });
  if (error) {
    // Миграция ещё не применена — не блокируем пользователей, но фиксируем в логах.
    console.error("QUN AI rate limit unavailable", error.message);
    return true;
  }
  return data === true;
}

type Msg = { role: string; content: string };

async function askNetwork(system: string, messages: Msg[]) {
  if (!db || !NETWORK_MODEL) return null;
  const since = new Date(Date.now() - 90_000).toISOString();
  const { count, error: nodesError } = await db.from("qun_nodes")
    .select("node_id", { count: "exact", head: true })
    .eq("ai_trusted", true).is("revoked_at", null).gt("last_seen_at", since)
    .contains("ai_models", [NETWORK_MODEL]);
  if (nodesError || !count) return null;

  // Укладываемся в лимит узла: системный промпт + последние сообщения.
  const tail: Msg[] = [];
  let used = system.length;
  for (const m of [...messages].reverse()) {
    if (used + m.content.length > NETWORK_MAX_CHARS) break;
    tail.unshift(m);
    used += m.content.length;
  }
  if (!tail.length) return null;

  const { data: job, error } = await db.from("qun_compute_jobs").insert({
    job_type: "ai_inference",
    status: "queued",
    priority: 5,
    max_attempts: 2,
    payload: { model: NETWORK_MODEL, maxTokens: 900, temperature: 0.3, messages: [{ role: "system", content: system }, ...tail] },
  }).select("job_id").single();
  if (error || !job) {
    console.error("QUN AI network enqueue failed", error?.message || "no job");
    return null;
  }

  const deadline = Date.now() + NETWORK_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
    const { data: row } = await db.from("qun_compute_jobs")
      .select("status,result,assigned_node_id,finished_at").eq("job_id", job.job_id).maybeSingle();
    if (!row) break;
    if (row.status === "failed") break;
    const output = typeof row.result?.output === "string" ? row.result.output.trim() : "";
    if (row.finished_at && output) {
      return { reply: output, provider: { name: "qun-network", model: row.result.model || NETWORK_MODEL, nodeId: row.assigned_node_id, jobId: job.job_id } };
    }
  }
  // Не дождались — снимаем задание, если узел его ещё не взял, и уходим на резервный путь.
  await db.from("qun_compute_jobs")
    .update({ status: "failed", finished_at: new Date().toISOString(), error_message: "Gateway timeout: fell back to cloud model" })
    .eq("job_id", job.job_id).eq("status", "queued");
  return null;
}

async function askGemini(apiKey: string, system: string, messages: Msg[]) {
  const contents = messages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const models = [
    { name: "gemini-3.5-flash-lite", generationConfig: { maxOutputTokens: 1200 } },
    { name: "gemini-3.8-flash", generationConfig: { maxOutputTokens: 1200, thinkingConfig: { thinkingLevel: "low" } } },
  ];
  let lastStatus = 503;
  for (const model of models) {
    let upstream: Response;
    let result: any;
    try {
      upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model.name + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: model.generationConfig }),
        signal: AbortSignal.timeout(9000),
      });
      result = await upstream.json().catch(() => ({}));
    } catch (error) {
      lastStatus = 504;
      console.error("QUN AI model request failed", JSON.stringify({ model: model.name, reason: error instanceof Error ? error.name : "unknown" }));
      continue;
    }
    if (upstream.ok) {
      const reply = result?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("").trim();
      if (reply) return { ok: true as const, reply, provider: { name: "gemini", model: model.name } };
      lastStatus = 502;
      console.error("QUN AI model returned empty response", model.name);
      continue;
    }
    lastStatus = upstream.status;
    const providerMessage = result?.error?.message || "Request failed";
    console.error("QUN AI provider error", JSON.stringify({ model: model.name, status: upstream.status, message: providerMessage }));
    if (![429, 500, 502, 503, 504].includes(upstream.status)) {
      return { ok: false as const, status: 502, body: { error: "AI-провайдер отклонил запрос: " + providerMessage, retryable: false } };
    }
  }
  const friendly = lastStatus === 429
    ? "У AI-провайдера временный лимит запросов. Попробуй ещё раз через минуту."
    : "QUN AI пока не получил ответ от моделей. Попробуй ещё раз через минуту.";
  return { ok: false as const, status: 503, body: { error: friendly, retryable: true } };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const incoming = Array.isArray(body?.messages) ? body.messages : [];
    const messages: Msg[] = incoming
      .filter((m: { role?: string; content?: string }) =>
        (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim().length > 0)
      .slice(-16)
      .map((m: Msg) => ({ role: m.role, content: m.content }));

    if (!messages.length) return json({ error: "Send a message first." }, 400);
    if (messages.some(m => m.content.length > 12000)) return json({ error: "A message is too long." }, 400);

    if (!(await withinRateLimit(req))) {
      return json({ error: "Слишком много запросов. Попробуй ещё раз позже.", retryable: true }, 429, { "Retry-After": "600" });
    }

    const lastUser = [...messages].reverse().find(m => m.role === "user")?.content || "";
    const found = retrieve(CHUNKS, lastUser, { k: 3, maxChars: 2400 });
    const system = SYSTEM_PROMPT + contextBlock(found);
    const sources = found.map(c => c.source);

    const network = await askNetwork(system, messages).catch(error => {
      console.error("QUN AI network path failed", error instanceof Error ? error.message : String(error));
      return null;
    });
    if (network) return json({ reply: network.reply, provider: network.provider, sources });

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return json({ error: "GEMINI_API_KEY is not configured. Add it to Supabase Edge Function secrets." }, 503);
    const cloud = await askGemini(apiKey, system, messages);
    if (cloud.ok) return json({ reply: cloud.reply, provider: cloud.provider, sources });
    return json(cloud.body, cloud.status, cloud.status === 503 ? { "Retry-After": "30" } : {});
  } catch (error) {
    console.error("QUN AI request failed", error instanceof Error ? error.message : String(error));
    return json({ error: "Не удалось обработать запрос. Проверь сообщение и попробуй ещё раз." }, 400);
  }
});
