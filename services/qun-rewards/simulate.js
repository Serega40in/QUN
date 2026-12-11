// Демонстрация движка наград: несколько узлов разной мощности зарабатывают
// QUN за эпохи, затем журнал экспортируется и проходит аудит.
// Запуск: node simulate.js
import { RewardEngine, reportFromCapacity, qunToUnits, unitsToQun } from "./rewards.js";

const EPOCH_SECONDS = 3600; // час

// Узлы и их снимки /capacity (как присылает реальный узел).
const NODES = [
  { id: "home-pc",    address: "11".repeat(32), cap: { cpu: { cores: 8,  computeCpuPercentLimit: 60 }, disk: { quotaBytes: 100 * 1024 ** 3 }, compute: { completed: 0 } } },
  { id: "laptop",     address: "22".repeat(32), cap: { cpu: { cores: 4,  computeCpuPercentLimit: 30 }, disk: { quotaBytes: 20 * 1024 ** 3 },  compute: { completed: 0 } } },
  { id: "cloud-vps",  address: "33".repeat(32), cap: { cpu: { cores: 16, computeCpuPercentLimit: 90 }, disk: { quotaBytes: 500 * 1024 ** 3 }, compute: { completed: 0 } } },
];

const engine = new RewardEngine({
  epochSeconds: EPOCH_SECONDS,
  epochReward: qunToUnits(50),        // 50 QUN на эпох
  maxSupply: qunToUnits(21_000_000),  // потолок как у биткоина, для примера
  halvingEpochs: 0,
});

const EPOCHS = 24; // сутки по часу
for (let epoch = 0; epoch < EPOCHS; epoch++) {
  const reports = [];
  for (const node of NODES) {
    // Лёгкая вариация аптайма: laptop иногда офлайн.
    let uptime = EPOCH_SECONDS;
    if (node.id === "laptop" && epoch % 3 === 0) uptime = EPOCH_SECONDS * 0.2;
    node.cap.compute.completed += Math.floor(Math.random() * 5);
    reports.push(reportFromCapacity({ address: node.address, nodeId: node.id, capacity: node.cap, uptimeSeconds: uptime }));
  }
  engine.settleEpoch(reports, { timestamp: (epoch + 1) * EPOCH_SECONDS * 1000 });
}

console.log(`\nQUN Rewards — симуляция ${EPOCHS} эпох (по ${EPOCH_SECONDS / 3600} ч)\n`);
console.log("Таблица начислений (баланс в QUN):");
const rows = NODES
  .map((n) => ({ id: n.id, qun: unitsToQun(engine.getBalance(n.address)) }))
  .sort((a, b) => b.qun - a.qun);
for (const r of rows) console.log(`  ${r.id.padEnd(10)} ${r.qun.toFixed(4)} QUN`);

console.log(`\nВсего выпущено: ${unitsToQun(engine.totalMinted).toFixed(4)} QUN`);
console.log(`Из потолка:     ${unitsToQun(engine.maxSupply).toLocaleString()} QUN`);
console.log(`Высота журнала: ${engine.getTip().epoch + 1} эпох`);

const exported = engine.exportLog();
const audit = RewardEngine.verifyLog(exported);
console.log(`\nАудит журнала:  ${audit.valid ? "ОК ✓" : "ОШИБКА: " + audit.error}`);
console.log(`  проверено эпох: ${audit.epochs}, итог эмиссии сходится: ${audit.totalMinted === engine.totalMinted}`);
