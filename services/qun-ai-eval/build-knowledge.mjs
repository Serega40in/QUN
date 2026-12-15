#!/usr/bin/env node
// Собирает индекс базы знаний QUN AI из docs/qun-ai/knowledge/*.md
// в supabase/functions/qun-ai-chat/knowledge.json (детерминированно, без сети).
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = path.join(ROOT, "docs/qun-ai/knowledge");
const OUT = path.join(ROOT, "supabase/functions/qun-ai-chat/knowledge.json");
const MAX_CHUNK = 1200;
// Разделы с контрольными вопросами не индексируются: иначе eval проверял бы сам себя.
const EXCLUDED_TITLES = /контрольные вопросы|quality evaluation/i;

export function chunkMarkdown(source, md) {
  const chunks = [];
  let title = source;
  let buf = [];
  const flush = () => {
    const text = buf.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    buf = [];
    if (text.length < 40 || EXCLUDED_TITLES.test(title)) return;
    for (let i = 0; i < text.length; i += MAX_CHUNK) {
      chunks.push({ id: `${source}#${chunks.length + 1}`, source, title, text: text.slice(i, i + MAX_CHUNK) });
    }
  };
  for (const line of md.split(/\r?\n/)) {
    const h = /^#{1,3}\s+(.+)$/.exec(line);
    if (h) { flush(); title = h[1].trim(); continue; }
    buf.push(line);
  }
  flush();
  return chunks;
}

export async function buildKnowledge() {
  const files = (await readdir(SRC)).filter(f => f.endsWith(".md") && f.toLowerCase() !== "readme.md").sort();
  const chunks = [];
  for (const f of files) chunks.push(...chunkMarkdown("docs/qun-ai/knowledge/" + f, await readFile(path.join(SRC, f), "utf8")));
  return { version: 1, files: files.length, chunks };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = await buildKnowledge();
  await writeFile(OUT, JSON.stringify(index) + "\n");
  console.log(`knowledge.json: ${index.files} files, ${index.chunks.length} chunks → ${path.relative(ROOT, OUT)}`);
}
