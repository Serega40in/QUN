import { readFile } from "node:fs/promises";

const DEFAULT_BASE = "https://qdxjltqlnphvzafapncm.supabase.co";
const DEFAULT_KEY = "sb_publishable_aCUwbGYj_kUU8nVUu1kWmQ_-d-8fp8L";

// Типы заданий, которые узел умеет выполнять. ai_inference появляется только если
// владелец включил локальный инференс (QUN_NODE_AI_MODELS) и модели установлены.
export async function supportedJobs(inference) {
  const aiModels = inference && inference.enabled() ? await inference.availableModels() : [];
  return { jobTypes: aiModels.length ? ["health_check", "ai_inference"] : ["health_check"], aiModels };
}

export function createComputeWorker({ credentialsFile, base = DEFAULT_BASE, publishableKey = DEFAULT_KEY, pollMs = 20000, inference = null } = {}) {
  let running = false;
  let loopPromise = null;
  let wakeTimer = null;
  let wakeResolve = null;
  let state = {
    running: false,
    mode: "idle",
    nodeId: null,
    startedAt: null,
    lastHeartbeatAt: null,
    lastJobAt: null,
    lastJobId: null,
    jobsCompleted: 0,
    jobsFailed: 0,
    aiJobsCompleted: 0,
    jobTypes: ["health_check"],
    aiModels: [],
    lastError: null,
    message: "Вычисления выключены. Запустите их вручную."
  };

  async function credentials() {
    if (!credentialsFile) throw new Error("Не задан путь к учётным данным ноды.");
    let data;
    try {
      data = JSON.parse(await readFile(credentialsFile, "utf8"));
    } catch {
      throw new Error("Сначала зарегистрируйте QUN Node в основном приложении.");
    }
    if (typeof data.nodeId !== "string" || typeof data.nodeToken !== "string" || !data.nodeId || !data.nodeToken) {
      throw new Error("В файле регистрации ноды нет действительных учётных данных.");
    }
    return data;
  }

  async function api(action, creds, extra = {}) {
    const response = await fetch(base.replace(/\/$/, "") + "/functions/v1/qun-compute-node", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": publishableKey,
        "Authorization": "Bearer " + publishableKey
      },
      body: JSON.stringify({ action, nodeId: creds.nodeId, nodeToken: creds.nodeToken, ...extra }),
      signal: AbortSignal.timeout(25000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) throw new Error(result.error || ("Compute API HTTP " + response.status));
    return result;
  }

  const sleep = ms => new Promise(resolve => {
    wakeResolve = resolve;
    wakeTimer = setTimeout(() => { wakeTimer = null; wakeResolve = null; resolve(); }, ms);
  });

  async function processJob(job, creds) {
    const jobId = job.job_id || job.id;
    if (!jobId) throw new Error("Сервер вернул задание без ID.");
    state.lastJobId = jobId;
    state.lastJobAt = new Date().toISOString();
    state.message = "Выполняется задание " + jobId;
    const leaseTimer = setInterval(() => {
      api("heartbeat_job", creds, { jobId }).catch(error => {
        state.lastError = "Не удалось продлить аренду задания: " + (error instanceof Error ? error.message : "API error");
      });
    }, 45000);
    try {
      const type = job.job_type || job.type;
      if (type === "ai_inference") {
        if (!inference || !inference.enabled()) {
          throw new Error("Задание ai_inference отклонено: локальный инференс на этом узле выключен.");
        }
        const payload = job.payload || job.input || job.params || {};
        const result = { ...(await inference.run(payload)), nodeId: creds.nodeId, completedAt: new Date().toISOString() };
        await api("complete_job", creds, { jobId, result });
        state.jobsCompleted += 1;
        state.aiJobsCompleted += 1;
        state.lastError = null;
        state.message = "AI-задание " + jobId + " выполнено моделью " + result.model + ".";
        return;
      }
      if (type !== "health_check") {
        throw new Error("Задание безопасно отклонено: тип «" + String(type).slice(0, 40) + "» не поддерживается этим узлом.");
      }
      const result = {
        provider: "qun-node-compute",
        health_check: true,
        nodeId: creds.nodeId,
        host: process.env.COMPUTERNAME || process.env.HOSTNAME || "QUN Node",
        platform: process.platform,
        architecture: process.arch,
        checkedAt: new Date().toISOString(),
        capabilities: { storage: true, computeQueue: true, comfyui: false, aiInference: state.aiModels.length > 0, aiModels: state.aiModels },
        note: "Проверка очереди и вычислительного агента; генерация медиа пока не включена."
      };
      await api("complete_job", creds, { jobId, result });
      state.jobsCompleted += 1;
      state.lastError = null;
      state.message = "Задание " + jobId + " выполнено.";
    } catch (error) {
      const message = (error instanceof Error ? error.message : "Ошибка задания").slice(0, 1200);
      try { await api("fail_job", creds, { jobId, error: message }); } catch (reportError) {
        state.lastError = "Не удалось сообщить об ошибке задания: " + (reportError instanceof Error ? reportError.message : "API error");
      }
      state.jobsFailed += 1;
      if (!state.lastError) state.lastError = message;
      state.message = "Задание отклонено или завершилось ошибкой.";
    } finally {
      clearInterval(leaseTimer);
    }
  }

  async function loop(creds) {
    while (running) {
      try {
        // jobTypes/aiModels — дополнительные поля; старый координатор их игнорирует
        // и продолжает выдавать только health_check (обратная совместимость).
        const caps = await supportedJobs(inference);
        state.jobTypes = caps.jobTypes;
        state.aiModels = caps.aiModels;
        await api("node_heartbeat", creds, { capabilities: caps });
        state.lastHeartbeatAt = new Date().toISOString();
        state.lastError = null;
        const response = await api("claim_job", creds, caps);
        const job = response.job || null;
        if (job) await processJob(job, creds);
        else state.message = "Вычислительный узел онлайн; ожидает задания.";
      } catch (error) {
        state.lastError = error instanceof Error ? error.message : "Compute API error";
        state.message = "Ошибка связи с вычислительной очередью.";
      }
      if (running) await sleep(pollMs);
    }
  }

  async function start() {
    if (running) return snapshot();
    const creds = await credentials();
    state.nodeId = creds.nodeId;
    state.startedAt = new Date().toISOString();
    state.lastError = null;
    state.message = "Запускаем вычислительный модуль…";
    running = true;
    state.running = true;
    state.mode = "running";
    loopPromise = loop(creds).finally(() => {
      state.running = false;
      state.mode = "idle";
      loopPromise = null;
    });
    return snapshot();
  }

  async function stop() {
    running = false;
    if (wakeTimer) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
      const resolve = wakeResolve;
      wakeResolve = null;
      if (resolve) resolve();
    }
    if (loopPromise) await Promise.race([loopPromise, new Promise(resolve => setTimeout(resolve, 3000))]);
    state.running = false;
    state.mode = "idle";
    state.message = "Вычисления остановлены. Основная нода продолжает работать.";
    return snapshot();
  }

  function snapshot() {
    return { ...state, inference: inference ? inference.snapshot() : { enabled: false } };
  }

  return { start, stop, snapshot };
}
