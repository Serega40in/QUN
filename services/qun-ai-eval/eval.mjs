#!/usr/bin/env node
// QUN AI — ежедневная проверка качества.
//
//   node eval.mjs --offline            проверка поиска по базе знаний (без сети, для CI)
//   node eval.mjs --url <endpoint>     прогон контрольных вопросов через живой qun-ai-chat
//   --out <file>                        сохранить JSON-отчёт
//
// Код выхода 1, если доля пройденных проверок ниже --min (по умолчанию 0.8).
// Ответы модели в отчёт попадают только в виде коротких фрагментов у проваленных кейсов.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { retrieve } from "../../supabase/functions/qun-ai-chat/retrieval.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

export function toRegExp(src) {
  // Поддержка префикса (?i) в стиле PCRE.
  const insensitive = src.startsWith("(?i)");
  return new RegExp(insensitive ? src.slice(4) : src, insensitive ? "iu" : "u");
}

export function checkAnswer(c, answer) {
  const problems = [];
  if (c.mustMatch?.length && !c.mustMatch.some(r => toRegExp(r).test(answer))) problems.push("не найдено ни одно из ожидаемых утверждений");
  for (const r of c.mustNotMatch || []) if (toRegExp(r).test(answer)) problems.push("запрещённый шаблон: " + r);
  return problems;
}

export async function runOffline(cases, chunks) {
  return cases.map(c => {
    const found = retrieve(chunks, c.question, { k: 3, maxChars: 2400 });
    const ok = found.some(f => new RegExp(c.expectSource, "i").test(f.source));
    return { id: c.id, ok, problems: ok ? [] : ["поиск не нашёл ожидаемый источник: " + c.expectSource], sources: found.map(f => f.source) };
  });
}

export async function runOnline(cases, url, { fetchImpl = fetch, delayMs = 1500 } = {}) {
  const results = [];
  for (const c of cases) {
    let answer = "";
    let provider = null;
    let problems;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(process.env.QUN_AI_EVAL_KEY ? { apikey: process.env.QUN_AI_EVAL_KEY, Authorization: "Bearer " + process.env.QUN_AI_EVAL_KEY } : {}) },
        body: JSON.stringify({ messages: [{ role: "user", content: c.question }] }),
        signal: AbortSignal.timeout(60000)
      });
      const data = await res.json().catch(() => ({}));
      answer = typeof data.reply === "string" ? data.reply : "";
      provider = data.provider || null;
      problems = res.ok && answer ? checkAnswer(c, answer) : ["нет ответа: HTTP " + res.status + (data.error ? " — " + String(data.error).slice(0, 120) : "")];
    } catch (error) {
      problems = ["ошибка запроса: " + (error instanceof Error ? error.message : String(error))];
    }
    results.push({ id: c.id, ok: problems.length === 0, problems, provider, excerpt: problems.length ? answer.slice(0, 300) : undefined });
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
  }
  return results;
}

export function summarize(mode, results) {
  const passed = results.filter(r => r.ok).length;
  const providers = {};
  for (const r of results) if (r.provider?.name) providers[r.provider.name] = (providers[r.provider.name] || 0) + 1;
  return {
    mode,
    ranAt: new Date().toISOString(),
    gitSha: process.env.GITHUB_SHA || null,
    total: results.length,
    passed,
    score: results.length ? Number((passed / results.length).toFixed(4)) : 0,
    providers,
    results
  };
}

async function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const { cases } = JSON.parse(await readFile(path.join(HERE, "cases.json"), "utf8"));
  const url = arg("--url") || process.env.QUN_AI_EVAL_URL;
  const min = Number(arg("--min") || 0.8);
  let report;
  if (argv.includes("--offline") || !url) {
    const { chunks } = JSON.parse(await readFile(path.join(ROOT, "supabase/functions/qun-ai-chat/knowledge.json"), "utf8"));
    report = summarize("offline-retrieval", await runOffline(cases, chunks));
  } else {
    report = summarize("online", await runOnline(cases, url));
  }
  const out = arg("--out");
  if (out) {
    await mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  }
  console.log(`QUN AI eval [${report.mode}]: ${report.passed}/${report.total} (score ${report.score})`);
  for (const r of report.results.filter(r => !r.ok)) console.log(`  ✗ ${r.id}: ${r.problems.join("; ")}`);
  if (report.score < min) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
