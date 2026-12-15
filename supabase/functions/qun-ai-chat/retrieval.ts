// QUN AI — простой RAG по базе знаний docs/qun-ai/knowledge.
// Без внешних зависимостей: работает и в Deno (Edge Function), и в Node (тесты, eval).
// Индекс собирает services/qun-ai-eval/build-knowledge.mjs → knowledge.json.

export type KnowledgeChunk = { id: string; source: string; title: string; text: string };

const STOP = new Set([
  "и", "в", "во", "на", "с", "со", "по", "к", "ко", "о", "об", "от", "до", "из", "за", "для", "не", "ни", "но",
  "а", "или", "что", "как", "это", "то", "же", "ли", "бы", "у", "я", "ты", "мы", "вы", "он", "она", "они",
  "мне", "меня", "есть", "где", "когда", "какой", "какая", "какие", "можно", "нужно", "the", "a", "an", "of",
  "to", "in", "on", "and", "or", "is", "are", "for", "how", "what", "with",
  // Название проекта встречается почти в каждом фрагменте и не помогает ранжированию.
  "qun", "кюн"
]);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().replace(/ё/g, "е").match(/[a-zа-я0-9]+/g) || [])
    .filter(t => t.length > 1 && !STOP.has(t))
    // Грубый стемминг: русские окончания → общая основа (кошелька/кошелёк → кошел).
    .map(t => (/[а-я]/.test(t) && t.length > 5 ? t.slice(0, Math.max(5, t.length - 2)) : t));
}

export function retrieve(chunks: KnowledgeChunk[], query: string, { k = 3, maxChars = 2400 } = {}) {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !chunks.length) return [] as (KnowledgeChunk & { score: number })[];
  const df = new Map<string, number>();
  const toks = chunks.map(c => {
    const set = new Set(tokenize(c.title + " " + c.text));
    for (const t of set) df.set(t, (df.get(t) || 0) + 1);
    return { all: set, title: new Set(tokenize(c.title)) };
  });
  const n = chunks.length;
  const scored = chunks.map((c, i) => {
    let score = 0;
    for (const t of q) {
      if (!toks[i].all.has(t)) continue;
      const idf = Math.log(1 + n / (df.get(t) || 1));
      score += toks[i].title.has(t) ? idf * 2 : idf; // совпадение в заголовке весит вдвое
    }
    return { ...c, score };
  }).filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const out: (KnowledgeChunk & { score: number })[] = [];
  let used = 0;
  for (const c of scored) {
    if (out.length >= k) break;
    const text = c.text.slice(0, Math.max(0, maxChars - used));
    if (text.length < 80) break;
    out.push({ ...c, text });
    used += text.length;
  }
  return out;
}

export function contextBlock(found: { source: string; title: string; text: string }[]) {
  if (!found.length) return "";
  return "\n\nВЫДЕРЖКИ ИЗ БАЗЫ ЗНАНИЙ QUN (используй как источник фактов; если ответа в них нет — так и скажи):\n" +
    found.map((c, i) => `[${i + 1}] ${c.title} (${c.source})\n${c.text}`).join("\n\n");
}
