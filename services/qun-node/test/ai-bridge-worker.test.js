import test from "node:test";
import assert from "node:assert/strict";
import { createAiBridgeWorker, toRawGitHubUrl } from "../src/ai-bridge-worker.js";

const NODE_ID = "cbdad2f8-7236-4f4b-9466-707b4a1a1c0c";
const MESSAGE_ID = "24ef2c61-63ab-4bd3-908e-93cf4cfa70df";
const THREAD_ID = "79ab3f5b-1e4e-4e31-b0a2-32dc1c1e1ea3";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function makeWorker({ fetchImpl, model = "qwen2.5:1.5b", credentials = { nodeId: NODE_ID, nodeToken: "a".repeat(64) } }) {
  return createAiBridgeWorker({
    credentialsFile: "/virtual/registry.json",
    readFileImpl: async () => JSON.stringify(credentials),
    fetchImpl,
    model,
    pollMs: 1,
    logger: { warn() {} }
  });
}

test("QUN AI Bridge only accepts public text files from the QUN main branch", () => {
  assert.equal(
    toRawGitHubUrl("https://github.com/Serega40in/QUN/blob/main/docs/qun-ai/README.md"),
    "https://raw.githubusercontent.com/Serega40in/QUN/main/docs/qun-ai/README.md"
  );
  assert.equal(
    toRawGitHubUrl("https://raw.githubusercontent.com/Serega40in/QUN/main/README.md"),
    "https://raw.githubusercontent.com/Serega40in/QUN/main/README.md"
  );
  assert.equal(toRawGitHubUrl("https://example.com/README.md"), null);
  assert.equal(toRawGitHubUrl("https://github.com/other/repo/blob/main/README.md"), null);
  assert.equal(toRawGitHubUrl("http://raw.githubusercontent.com/Serega40in/QUN/main/README.md"), null);
  assert.equal(toRawGitHubUrl("https://raw.githubusercontent.com/Serega40in/QUN/main/.env"), null);
});

test("local QUN AI receives a queued message and writes an idempotent reply", async () => {
  const calls = [];
  let polled = false;
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith("/functions/v1/qun-ai-bridge")) {
      const body = JSON.parse(init.body);
      calls.push({ type: "bridge", body });
      if (body.action === "poll") {
        if (polled) return jsonResponse({ ok: true, message: null });
        polled = true;
        return jsonResponse({
          ok: true,
          message: {
            id: MESSAGE_ID,
            thread_id: THREAD_ID,
            sender: "chatgpt",
            recipient: "qun_ai",
            kind: "chat",
            body: "Коротко объясни назначение QUN Node.",
            context_refs: [],
            attempt_count: 1
          }
        });
      }
      if (body.action === "reply") return jsonResponse({ ok: true, replyId: "e174060b-52c4-48b0-b022-6a1274600a04" });
      if (body.action === "fail") return jsonResponse({ ok: true });
      if (body.action === "release") return jsonResponse({ ok: true });
      return jsonResponse({ error: "Unexpected action" }, 400);
    }
    if (url.endsWith("/api/chat")) {
      const body = JSON.parse(init.body);
      calls.push({ type: "ollama", body });
      return jsonResponse({ message: { content: "QUN Node — локальный узел сети для проверяемого хранения и разрешённых вычислений." } });
    }
    throw new Error("Unexpected URL: " + url);
  };
  const worker = makeWorker({ fetchImpl });
  const result = await worker.pollOnce();
  assert.equal(result.ok, true);
  assert.equal(result.processed, true);
  assert.equal(result.model, "qwen2.5:1.5b");

  const ollama = calls.find((call) => call.type === "ollama");
  assert.ok(ollama);
  assert.equal(ollama.body.model, "qwen2.5:1.5b");
  assert.equal(ollama.body.messages[0].role, "system");
  assert.match(ollama.body.messages[1].content, /Коротко объясни назначение QUN Node/);

  const reply = calls.find((call) => call.type === "bridge" && call.body.action === "reply");
  assert.ok(reply);
  assert.equal(reply.body.messageId, MESSAGE_ID);
  assert.match(reply.body.body, /локальный узел сети/);
  assert.equal(worker.snapshot().messagesAnswered, 1);
});

test("Ollama failures are reported to the bridge without logging the message content", async () => {
  const actions = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith("/functions/v1/qun-ai-bridge")) {
      const body = JSON.parse(init.body);
      actions.push(body.action);
      if (body.action === "poll") {
        return jsonResponse({
          message: {
            id: MESSAGE_ID,
            thread_id: THREAD_ID,
            sender: "chatgpt",
            recipient: "qun_ai",
            kind: "chat",
            body: "test message",
            context_refs: []
          }
        });
      }
      return jsonResponse({ ok: true });
    }
    if (url.endsWith("/api/chat")) return jsonResponse({ error: "model not installed" }, 404);
    throw new Error("Unexpected URL: " + url);
  };
  const worker = makeWorker({ fetchImpl });
  const result = await worker.pollOnce();
  assert.equal(result.ok, false);
  assert.ok(actions.includes("fail"));
  assert.equal(worker.snapshot().messagesFailed, 1);
  assert.match(worker.snapshot().lastError, /HTTP 404/);
});

test("worker refuses a non-loopback Ollama URL", () => {
  assert.throws(
    () => createAiBridgeWorker({ ollamaUrl: "http://192.168.1.10:11434" }),
    /loopback/
  );
});

test("missing node credentials prevent polling", async () => {
  const worker = createAiBridgeWorker({
    credentialsFile: "/missing/registry.json",
    readFileImpl: async () => { throw new Error("missing"); },
    fetchImpl: async () => { throw new Error("fetch must not run"); },
    logger: { warn() {} }
  });
  await assert.rejects(worker.pollOnce(), /не найден файл регистрации/i);
});
