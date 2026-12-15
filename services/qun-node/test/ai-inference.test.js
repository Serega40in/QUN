import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLocalInference, parseModelList } from "../src/inference.js";
import { createComputeWorker, supportedJobs } from "../src/compute.js";

function listen(handler) {
  return new Promise(resolve => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, url: "http://127.0.0.1:" + server.address().port }));
  });
}

function readJson(req) {
  return new Promise(resolve => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => resolve(raw ? JSON.parse(raw) : {}));
  });
}

async function fakeOllama({ installed = ["qwen2.5:3b"] } = {}) {
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: installed.map(name => ({ name })) }));
      return;
    }
    if (req.url === "/api/chat") {
      const body = await readJson(req);
      calls.push(body);
      res.end(JSON.stringify({ message: { role: "assistant", content: "Ответ узла: " + body.messages.at(-1).content }, prompt_eval_count: 7, eval_count: 5 }));
      return;
    }
    res.statusCode = 404; res.end("{}");
  });
  return { server, url, calls };
}

test("parseModelList keeps only valid names", () => {
  assert.deepEqual(parseModelList(" qwen2.5:3b, bad name!, llama3.2:1b ,"), ["qwen2.5:3b", "llama3.2:1b"]);
  assert.deepEqual(parseModelList(""), []);
});

test("inference refuses non-loopback Ollama endpoints", () => {
  assert.throws(() => createLocalInference({ endpoint: "http://192.168.1.5:11434", allowedModels: ["qwen2.5:3b"] }), /loopback/);
  assert.throws(() => createLocalInference({ endpoint: "https://example.com", allowedModels: ["qwen2.5:3b"] }), /loopback/);
});

test("inference is disabled by default and advertises nothing", async () => {
  const inf = createLocalInference({ allowedModels: [] });
  assert.equal(inf.enabled(), false);
  assert.deepEqual(await inf.availableModels(), []);
  assert.deepEqual(await supportedJobs(inf), { jobTypes: ["health_check"], aiModels: [] });
  await assert.rejects(inf.run({ model: "qwen2.5:3b", prompt: "hi" }), /disabled/);
});

test("inference runs only allowed AND installed models with limits", async t => {
  const ollama = await fakeOllama({ installed: ["qwen2.5:3b"] });
  t.after(() => ollama.server.close());
  const inf = createLocalInference({ endpoint: ollama.url, allowedModels: ["qwen2.5:3b", "llama3.2:1b"], maxOutputTokens: 100, maxPromptChars: 50 });

  assert.deepEqual(await inf.availableModels(), ["qwen2.5:3b"]);
  const result = await inf.run({ model: "qwen2.5:3b", prompt: "Привет", maxTokens: 5000, temperature: 9 });
  assert.equal(result.model, "qwen2.5:3b");
  assert.equal(result.output, "Ответ узла: Привет");
  assert.match(result.outputSha256, /^[0-9a-f]{64}$/);
  assert.equal(ollama.calls[0].options.num_predict, 100, "maxTokens is capped by the owner limit");
  assert.equal(ollama.calls[0].options.temperature, 1.5, "temperature is clamped");
  assert.equal(ollama.calls[0].stream, false);

  await assert.rejects(inf.run({ model: "llama3.2:1b", prompt: "x" }), /not installed/);
  await assert.rejects(inf.run({ model: "mistral:7b", prompt: "x" }), /not allowed/);
  await assert.rejects(inf.run({ model: "qwen2.5:3b", prompt: "x".repeat(51) }), /exceeds/);
  await assert.rejects(inf.run({ model: "qwen2.5:3b" }), /messages or prompt/);
  assert.equal(inf.snapshot().completed, 1);
});

test("compute worker advertises ai_inference and completes an AI job", async t => {
  const ollama = await fakeOllama();
  t.after(() => ollama.server.close());
  const inference = createLocalInference({ endpoint: ollama.url, allowedModels: ["qwen2.5:3b"] });

  const seen = [];
  let handedOut = false;
  let completed = null;
  const { server, url } = await listen(async (req, res) => {
    const body = await readJson(req);
    seen.push(body);
    if (body.action === "claim_job") {
      if (!handedOut && body.jobTypes?.includes("ai_inference")) {
        handedOut = true;
        res.end(JSON.stringify({ job: { job_id: "job-1", job_type: "ai_inference", payload: { model: "qwen2.5:3b", messages: [{ role: "user", content: "2+2?" }] } } }));
        return;
      }
      res.end(JSON.stringify({ job: null }));
      return;
    }
    if (body.action === "complete_job") completed = body;
    res.end(JSON.stringify({ ok: true }));
  });
  t.after(() => server.close());

  const dir = await mkdtemp(path.join(tmpdir(), "qun-ai-"));
  const credentialsFile = path.join(dir, "registry.json");
  await writeFile(credentialsFile, JSON.stringify({ nodeId: "node-a", nodeToken: "a".repeat(64) }));

  const worker = createComputeWorker({ credentialsFile, base: url, publishableKey: "test", pollMs: 20, inference });
  await worker.start();
  for (let i = 0; i < 100 && !completed; i++) await new Promise(r => setTimeout(r, 20));
  await worker.stop();

  const hb = seen.find(b => b.action === "node_heartbeat");
  assert.deepEqual(hb.capabilities, { jobTypes: ["health_check", "ai_inference"], aiModels: ["qwen2.5:3b"] });
  assert.ok(completed, "AI job was completed");
  assert.equal(completed.jobId, "job-1");
  assert.equal(completed.result.output, "Ответ узла: 2+2?");
  assert.equal(completed.result.nodeId, "node-a");
  const snap = worker.snapshot();
  assert.equal(snap.aiJobsCompleted, 1);
  assert.equal(snap.inference.enabled, true);
});

test("compute worker rejects ai_inference when inference is disabled", async t => {
  let failed = null;
  let handedOut = false;
  const { server, url } = await listen(async (req, res) => {
    const body = await readJson(req);
    if (body.action === "claim_job" && !handedOut) {
      handedOut = true;
      res.end(JSON.stringify({ job: { job_id: "job-2", job_type: "ai_inference", payload: { model: "qwen2.5:3b", prompt: "x" } } }));
      return;
    }
    if (body.action === "fail_job") failed = body;
    res.end(JSON.stringify({ ok: true, job: null }));
  });
  t.after(() => server.close());
  const dir = await mkdtemp(path.join(tmpdir(), "qun-ai-"));
  const credentialsFile = path.join(dir, "registry.json");
  await writeFile(credentialsFile, JSON.stringify({ nodeId: "node-b", nodeToken: "b".repeat(64) }));
  const worker = createComputeWorker({ credentialsFile, base: url, publishableKey: "test", pollMs: 20 });
  await worker.start();
  for (let i = 0; i < 100 && !failed; i++) await new Promise(r => setTimeout(r, 20));
  await worker.stop();
  assert.ok(failed);
  assert.match(failed.error, /выключен/);
});
