import os from "node:os";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = process.env.QUN_WORKSPACE || path.resolve(SCRIPT_DIR, "../..");
const NODE_DIR = path.join(WORKSPACE, "services", "qun-node");
const DATA_ROOT = process.env.QUN_DATA_ROOT ||
  process.env.LOCALAPPDATA ||
  path.join(os.homedir(), ".local", "share", "QUN");
const REPORT_DIR = path.join(DATA_ROOT, "Egg", "reports");
const LOG_DIR = path.join(DATA_ROOT, "Egg", "logs");
const FREE_RAM_FOR_TESTS = 2.5 * 1024 ** 3;
const MODEL_SIZE_GB = Math.max(0, Number(process.env.QUN_MODEL_SIZE_GB || 14.7));

function localDate(d = new Date()) {
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function run(exe, args, cwd, timeout = 90000) {
  const r = spawnSync(exe, args, {
    cwd, encoding: "utf8", timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024
  });
  return { code: r.status, output: (r.stdout || "") + (r.stderr || ""), error: r.error?.message || null };
}
async function audit() {
  await mkdir(REPORT_DIR, { recursive: true });
  await mkdir(LOG_DIR, { recursive: true });
  const now = new Date();
  const day = localDate(now);
  const freeRam = os.freemem();
  let health = null, healthError = null;
  try {
    const response = await fetch("http://127.0.0.1:8787/health", { signal: AbortSignal.timeout(2500) });
    health = await response.json();
    if (!response.ok) healthError = "HTTP " + response.status;
  } catch (e) { healthError = e.message; }

  const gitStatus = run("git", ["status", "--short"], WORKSPACE, 10000);
  const lastCommit = run("git", ["log", "-1", "--oneline"], WORKSPACE, 10000);
  let tests = { code: null, output: "SKIPPED: свободной RAM меньше 2.5 GiB; тесты отложены, чтобы не перегружать компьютер." };
  if (freeRam >= FREE_RAM_FOR_TESTS) {
    tests = run(process.execPath, ["--test",
      "test/bidirectional-replication.test.js",
      "test/peer-auth.test.js",
      "test/peer-observability.test.js",
      "test/persistence.test.js",
      "test/replication.test.js",
      "test/storage.test.js"
    ], NODE_DIR, 120000);
  }

  const testSummary = tests.output.split(/\r?\n/)
    .filter(x => /tests |pass |fail |duration_ms|SKIPPED|ERR!|error/i.test(x))
    .slice(-8).join("\n");
  const lines = [
    "# QUN Egg — ежедневная проверка",
    "",
    "- Время: " + now.toLocaleString("ru-RU"),
    "- Режим: аудит и подготовка предложений; автоматические изменения кода, публикация и управление деньгами отключены.",
    "",
    "## Главный узел",
    health ? [
      "- Статус: " + health.status,
      "- Режим: " + health.mode,
      "- Версия: " + health.version,
      "- Узел: " + health.nodeId,
      "- Объекты: " + (health.storage?.objectCount ?? "n/a"),
      "- Целостность: " + (health.integrity?.ok ? "OK" : "ПРОБЛЕМА"),
      "- Репликация: " + (health.replicationEnabled ? "настроена" : "не настроена"),
      "- Регистрация: " + (health.registry?.registered ? "да" : "нет"),
      "- Вознаграждения: " + (health.safety?.rewardsEnabled ? "включены — нужна проверка" : "выключены")
    ].join("\n") : "- Недоступен: " + healthError,
    "",
    "## Ресурсы",
    "- RAM всего: " + (os.totalmem() / 1024 ** 3).toFixed(2) + " GiB",
    "- RAM свободно: " + (freeRam / 1024 ** 3).toFixed(2) + " GiB",
    "- CPU-потоков: " + (os.cpus()?.length ?? "n/a"),
    "- Оценочный размер модели: " + MODEL_SIZE_GB.toFixed(1) + " GiB; автоматический запуск модели отключён.",
    "",
    "## Тесты",
    "- Результат: " + (tests.code === 0 ? "PASS" : tests.code === null ? "пропущены" : "FAIL"),
    testSummary || tests.error || tests.output,
    "",
    "## Репозиторий",
    "- Последний коммит: " + (lastCommit.output.trim() || lastCommit.error || "недоступен"),
    "- Локальные изменения: " + (gitStatus.output.trim() || "нет"),
    "",
    "## Предлагаемые следующие улучшения",
    "1. Усилить атомарность записи объекта и манифеста при внезапном отключении питания.",
    "2. Подготовить безопасную идентичность узлов и TLS для удалённых peers.",
    "3. Проверить обнаружение peers/NAT traversal на нескольких физических устройствах.",
    "4. Выбирать локальную модель только после измерения RAM и CPU и задавать лимиты.",
    "5. Не включать начисление QUN до проверяемой экономики и защиты от злоупотреблений.",
    "",
    "## Границы безопасности",
    "- Агент не редактирует исходники, не устанавливает пакеты, не открывает порты, не публикует код и не управляет деньгами.",
    "- Будущие изменения должны проходить в отдельной рабочей копии с тестами и возможностью отката."
  ];
  const report = lines.join("\n") + "\n";
  await writeFile(path.join(REPORT_DIR, day + ".md"), report, "utf8");
  await writeFile(path.join(LOG_DIR, "last-run.txt"),
    now.toISOString() + " | " + (health?.status || healthError) + " | tests=" +
    (tests.code === 0 ? "PASS" : tests.code === null ? "SKIPPED" : "FAIL") + "\n", "utf8");
  console.log("QUN Egg audit saved: " + path.join(REPORT_DIR, day + ".md"));
  console.log("Node: " + (health?.status || healthError) + "; tests: " +
    (tests.code === 0 ? "PASS" : tests.code === null ? "SKIPPED" : "FAIL"));
}
function msUntilNextMorning() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(9, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
const daemon = process.argv.includes("--daemon");
await audit();
if (daemon) {
  while (true) {
    await new Promise(resolve => setTimeout(resolve, msUntilNextMorning()));
    await audit();
  }
}
