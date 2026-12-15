# QUN Network AI — запуск, подключение, управление и мониторинг (Этап A)

Статус: код в репозитории, **не задеплоено**. Включается поэтапно флагами, старое поведение сохраняется, пока флаги выключены.

## Как это работает

```
Пользователь ─► qun-ai-chat (Edge Function, шлюз)
                 ├─ лимит запросов (qun_ai_rate_hit)
                 ├─ RAG: выдержки из docs/qun-ai/knowledge (knowledge.json)
                 ├─ есть доверенный онлайн-узел с моделью QUN_AI_NETWORK_MODEL?
                 │     да ─► задание ai_inference в qun_compute_jobs ─► QUN Node (Ollama на 127.0.0.1) ─► ответ
                 │     нет / таймаут ─► Gemini (как раньше)
                 └─ в ответе: provider (кто ответил) и sources (какие разделы базы знаний использованы)

Каждый день 06:00 МСК (GitHub Actions «QUN AI daily improvement»):
  пересборка knowledge.json ─► офлайн-проверка поиска ─► контрольные вопросы к живому QUN AI ─► PR с отчётом
  └─ человек смотрит провалы, дополняет базу знаний/промпт, мержит, деплоит qun-ai-chat
```

**Безопасность**
- Промпты пользователей уходят только на узлы с `ai_trusted = true`. Этот флаг ставит администратор вручную, сами узлы его не меняют.
- Узел вызывает Ollama только на loopback-адресе. Модели разрешает владелец узла.
- Лимиты узла: длина запроса, число токенов, тайм-аут.
- Клиенты не могут сами ставить в очередь `ai_inference`: это запрещено политикой RLS, задание создаёт только шлюз.
- Промпты и ответы не пишутся в логи. В ежедневный отчёт попадают только фрагменты проваленных ответов на контрольные вопросы.
- «Самоулучшение» значит, что каждый день улучшаются знания и измеряется качество, а каждое изменение проходит ревью в PR. Автоматической правки собственного кода без человека нет.

## 1. Деплой (администратор, один раз)

1. **Сверить живую функцию.** Исходник `qun-compute-node` до сих пор не лежит в репозитории. Перед миграцией его нужно скачать и проверить, что `claim_job` вызывает `qun_claim_compute_job(p_node_id)`, а `complete_job` сохраняет `result` и `finished_at`:
   ```
   supabase functions download qun-compute-node
   ```
   После проверки закоммитить исходник в `supabase/functions/qun-compute-node/`.
2. **Миграция.**
   ```
   supabase db push
   ```
   Применяется `20261215100000_qun_network_ai_v1.sql`: колонки ёмкости и AI в `qun_nodes`, `payload` в `qun_compute_jobs`, выдача `ai_inference` доверенным узлам, лимиты, журнал eval.
3. **Секреты функций:**
   ```
   supabase secrets set QUN_STORE_CAPACITY=1
   supabase secrets set QUN_AI_RATE_LIMIT_PER_HOUR=30 QUN_AI_RATE_SALT=<случайная строка>
   supabase secrets set QUN_AI_NETWORK_MODEL=qwen2.5:3b QUN_AI_NETWORK_WAIT_MS=20000
   ```
   Без `QUN_AI_NETWORK_MODEL` шлюз работает только через Gemini, но с RAG и лимитами.
4. **Деплой функций.**
   ```
   supabase functions deploy qun-node-registry
   supabase functions deploy qun-ai-chat
   ```
5. **Секреты GitHub для онлайн-eval:**
   - `QUN_AI_EVAL_URL` = `https://<project>.supabase.co/functions/v1/qun-ai-chat`;
   - `QUN_AI_EVAL_KEY` = publishable key.

   Без них ежедневно идёт только офлайн-проверка.

> Если у задания в `qun_compute_jobs` поле `owner_id` обязательное (NOT NULL), постановка `ai_inference` не пройдёт. Шлюз тогда сам уйдёт на Gemini, а ошибка появится в логах как `QUN AI network enqueue failed`. Решение: служебный пользователь для owner_id или `alter column owner_id drop not null`.

## 2. Подключить свой компьютер как AI-узел (владелец узла)

1. Установить [Ollama](https://ollama.com) и скачать модель:
   ```
   ollama pull qwen2.5:3b
   ```
2. Запустить QUN Node с разрешёнными моделями.

   Windows (PowerShell):
   ```
   $env:QUN_NODE_AI_MODELS = "qwen2.5:3b"
   npm start
   ```
   Linux/macOS:
   ```
   QUN_NODE_AI_MODELS=qwen2.5:3b npm start
   ```
   Дополнительные настройки:
   - `QUN_NODE_AI_MAX_TOKENS` — по умолчанию 1024, максимум 2048;
   - `QUN_NODE_AI_TIMEOUT_MS` — по умолчанию 120000;
   - `QUN_NODE_OLLAMA_URL` — только loopback.
3. Зарегистрировать узел кодом из QUN, если это ещё не сделано, и в панели узла нажать «Запустить вычисления».
4. Проверить на `http://127.0.0.1:8787/capacity`: в блоке `ai` должны быть `enabled: true` и `availableModels: ["qwen2.5:3b"]`.

## 3. Управление (администратор)

**Допустить узел к запросам пользователей** (после проверки владельца и машины):
```sql
update public.qun_nodes set ai_trusted = true where node_id = '<uuid>';
```

**Снять доверие:**
```sql
update public.qun_nodes set ai_trusted = false where node_id = '<uuid>';
```

**Полностью отключить узел:**
```sql
update public.qun_nodes set revoked_at = now() where node_id = '<uuid>';
```

**Выключить сеть для QUN AI** — вернуть всё на Gemini за минуту:
```
supabase secrets unset QUN_AI_NETWORK_MODEL
```

**Тестовое задание вручную:**
```sql
insert into public.qun_compute_jobs (job_type, status, priority, payload)
values ('ai_inference', 'queued', 5, '{"model":"qwen2.5:3b","prompt":"Скажи «узел работает»."}');
```

## 4. Мониторинг

- **Публичная панель** `docs/node/network/`: узлы онлайн, суммарные CPU, RAM, хранилище, число AI-узлов онлайн и модели. Работает после шага 3 деплоя (`QUN_STORE_CAPACITY=1`).
- **Панель узла** `http://127.0.0.1:8787/`. В `GET /compute/status` видно:
  - `aiJobsCompleted`;
  - `inference.completed`, `inference.failed`;
  - `lastDurationMs`, `lastError`.
- **Качество QUN AI:**
  - `docs/qun-ai/eval/history.jsonl` — история баллов;
  - ежедневный PR «QUN AI: ежедневный отчёт качества»;
  - RPC `qun_ai_eval_history()` — агрегаты из БД, если записывать их туда.
- **Кто ответил пользователю:** поле `provider` в каждом ответе `qun-ai-chat`. Варианты: `qun-network` + `nodeId`, либо `gemini` + модель.

## 5. Проверка локально

```
cd services/qun-node
node --test
```

```
cd services/qun-ai-eval
node --test test/
node eval.mjs --offline
node build-knowledge.mjs
```

## Что дальше (не входит в этот этап)

- Перекрёстная проверка ответов на двух узлах и репутация узлов. После этого можно снимать ручной `ai_trusted`.
- Шифрование канала узел ↔ координатор сверх HTTPS и отказ от общего publishable key для узлов.
- Включать награды за AI-задания только после proof-of-compute.
- Запись eval-итогов в `qun_ai_eval_runs` из CI. Это требует отдельного секрета service-role, поэтому сознательно не включено.
