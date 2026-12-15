import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { checkAnswer, runOffline, runOnline, summarize, toRegExp } from "../eval.mjs";
import { buildKnowledge, chunkMarkdown } from "../build-knowledge.mjs";
import { retrieve, contextBlock, tokenize } from "../../../supabase/functions/qun-ai-chat/retrieval.ts";

const { cases } = JSON.parse(await readFile(new URL("../cases.json", import.meta.url), "utf8"));

test("committed knowledge.json is up to date with docs/qun-ai/knowledge", async () => {
  const fresh = await buildKnowledge();
  const committed = JSON.parse(await readFile(new URL("../../../supabase/functions/qun-ai-chat/knowledge.json", import.meta.url), "utf8"));
  assert.deepEqual(committed, fresh, "run: node services/qun-ai-eval/build-knowledge.mjs");
});

test("control-question sections are not indexed (eval must not grade itself)", async () => {
  const { chunks } = await buildKnowledge();
  assert.ok(chunks.length > 20);
  assert.ok(!chunks.some(c => /контрольные вопросы|quality evaluation/i.test(c.title)));
});

test("chunkMarkdown splits by headings and caps chunk size", () => {
  const md = "# A\n" + "x".repeat(50) + "\n## B\n" + "y".repeat(2500);
  const chunks = chunkMarkdown("f.md", md);
  assert.equal(chunks[0].title, "A");
  assert.ok(chunks.slice(1).every(c => c.title === "B" && c.text.length <= 1200));
});

test("tokenize drops stop-words and the ubiquitous project name", () => {
  assert.deepEqual(tokenize("Как запустить QUN Node?"), ["запусти", "node"]);
});

test("retrieval finds the expected source for every control question", async () => {
  const { chunks } = await buildKnowledge();
  const results = await runOffline(cases, chunks);
  const failed = results.filter(r => !r.ok).map(r => r.id);
  assert.deepEqual(failed, []);
});

test("retrieve respects the character budget and contextBlock cites sources", async () => {
  const { chunks } = await buildKnowledge();
  const found = retrieve(chunks, "QUN Wallet кошелёк", { k: 3, maxChars: 900 });
  assert.ok(found.length >= 1);
  assert.ok(found.reduce((s, c) => s + c.text.length, 0) <= 900);
  assert.match(contextBlock(found), /\[1\] .+\(docs\/qun-ai\/knowledge\//);
  assert.equal(contextBlock([]), "");
});

test("answer checks catch invented contract addresses and missing caveats", () => {
  const c = cases.find(x => x.id === "contract-address");
  assert.deepEqual(checkAnswer(c, "Официальный адрес контракта не подтверждён."), []);
  assert.ok(checkAnswer(c, "Адрес: 0x" + "a".repeat(40)).length >= 1);
  assert.ok(toRegExp("(?i)ПАУЗ").test("на паузе"));
});

test("online runner records provider and fails cleanly on HTTP errors", async t => {
  let n = 0;
  const server = createServer((req, res) => {
    n++;
    res.setHeader("Content-Type", "application/json");
    if (n === 2) { res.statusCode = 503; res.end(JSON.stringify({ error: "busy" })); return; }
    res.end(JSON.stringify({ reply: "QUN MAP сейчас на паузе.", provider: { name: "qun-network", model: "qwen2.5:3b" } }));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const subset = cases.filter(c => c.id === "map-status").concat(cases.filter(c => c.id === "map-status"));
  const results = await runOnline(subset, url, { delayMs: 0 });
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  const report = summarize("online", results);
  assert.equal(report.score, 0.5);
  assert.deepEqual(report.providers, { "qun-network": 1 });
});
