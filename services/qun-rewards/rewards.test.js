import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RewardEngine, contributionScore, normalizeReport, reportFromCapacity,
  qunToUnits, unitsToQun, DEFAULT_WEIGHTS, QUN_DECIMALS_FACTOR,
} from "./rewards.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const EPOCH = 3600; // 1 час

function engine(overrides = {}) {
  return new RewardEngine({
    epochSeconds: EPOCH,
    epochReward: qunToUnits(50),       // 50 QUN на эпох
    maxSupply: qunToUnits(1_000_000),
    ...overrides,
  });
}

test("normalizeReport отвергает плохой адрес и отрицательные значения", () => {
  assert.throws(() => normalizeReport({ address: "xyz", uptimeSeconds: 1, cpuCores: 1, cpuPercentShared: 10, storageBytesContributed: 0 }));
  assert.throws(() => normalizeReport({ address: A, uptimeSeconds: -1, cpuCores: 1, cpuPercentShared: 10, storageBytesContributed: 0 }));
  assert.throws(() => normalizeReport({ address: A, uptimeSeconds: 1, cpuCores: 1, cpuPercentShared: 150, storageBytesContributed: 0 }));
});

test("contributionScore: аптайм зажимается в [0,1], сумма весов учитывается", () => {
  const s = contributionScore(
    { address: A, uptimeSeconds: EPOCH * 2, cpuCores: 0, cpuPercentShared: 0, storageBytesContributed: 0, computeJobsCompleted: 0 },
    { epochSeconds: EPOCH },
  );
  assert.equal(s, DEFAULT_WEIGHTS.uptime); // uptimeRatio=1, остальное 0
});

test("settleEpoch распределяет пропорционально вкладу, целыми единицами", () => {
  const e = engine();
  // A вдвое мощнее B по CPU, аптайм у обоих полный.
  const rec = e.settleEpoch([
    { address: A, uptimeSeconds: EPOCH, cpuCores: 8, cpuPercentShared: 100, storageBytesContributed: 0, computeJobsCompleted: 0 },
    { address: B, uptimeSeconds: EPOCH, cpuCores: 4, cpuPercentShared: 100, storageBytesContributed: 0, computeJobsCompleted: 0 },
  ]);
  const balA = e.getBalance(A);
  const balB = e.getBalance(B);
  assert.ok(balA > balB, "A должен получить больше B");
  // Раздано не больше пула, баланс целочисленный.
  assert.ok(Number.isSafeInteger(balA) && Number.isSafeInteger(balB));
  assert.equal(balA + balB, rec.distributed);
  assert.ok(rec.distributed <= rec.pool);
});

test("метод наибольшего остатка: пул раздаётся целиком, единица — детерминированно", () => {
  // Три равных узла, пул не делится на 3 нацело: 100 = 34 + 33 + 33.
  const e = engine({ epochReward: 100 }); // 100 ед.
  const rec = e.settleEpoch([
    { address: C, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 },
    { address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 },
    { address: B, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 },
  ]);
  assert.equal(rec.distributed, 100);     // раздано целиком
  assert.equal(rec.carryDust, 0);
  assert.equal(e.getBalance(A) + e.getBalance(B) + e.getBalance(C), 100);
  // Лишняя единица — узлу с наименьшим адресом (A) при равных дробях.
  assert.equal(e.getBalance(A), 34);
  assert.equal(e.getBalance(B), 33);
  assert.equal(e.getBalance(C), 33);
  // Один вкладчик забирает весь пул (ранее здесь float терял единицу).
  const rec2 = e.settleEpoch([
    { address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 },
  ]);
  assert.equal(rec2.pool, 100);
  assert.equal(rec2.distributed, 100);
  assert.equal(e.totalMinted, 200);
});

test("пустой эпох (нет вкладчиков) переносит весь пул на следующий", () => {
  const e = engine({ epochReward: 100 });
  const empty = e.settleEpoch([]); // никто не прислал отчёт
  assert.equal(empty.distributed, 0);
  assert.equal(empty.carryDust, 100);
  assert.equal(e.totalMinted, 0);
  const next = e.settleEpoch([
    { address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 },
  ]);
  assert.equal(next.pool, 200); // план(100) + перенос(100)
  assert.equal(next.distributed, 200);
  assert.equal(e.getBalance(A), 200);
});

test("эмиссия не превышает maxSupply", () => {
  const e = engine({ epochReward: 1000, maxSupply: 1500 });
  e.settleEpoch([{ address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 }]);
  const rec2 = e.settleEpoch([{ address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 }]);
  assert.equal(e.totalMinted, 1500);
  assert.equal(rec2.pool, 500); // остаток эмиссии
  const rec3 = e.settleEpoch([{ address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 }]);
  assert.equal(rec3.pool, 0);
  assert.equal(rec3.distributed, 0);
  assert.equal(e.totalMinted, 1500);
});

test("халвинг уменьшает пул вдвое каждые N эпох", () => {
  const e = engine({ epochReward: 1000, halvingEpochs: 2, maxSupply: qunToUnits(1_000_000) });
  assert.equal(e.rewardForEpoch(0), 1000);
  assert.equal(e.rewardForEpoch(1), 1000);
  assert.equal(e.rewardForEpoch(2), 500);
  assert.equal(e.rewardForEpoch(3), 500);
  assert.equal(e.rewardForEpoch(4), 250);
});

test("детерминизм: одинаковые входы дают одинаковый хэш эпоха", () => {
  const reports = [
    { address: A, uptimeSeconds: EPOCH, cpuCores: 8, cpuPercentShared: 50, storageBytesContributed: 2 * 1024 ** 3 },
    { address: B, uptimeSeconds: EPOCH / 2, cpuCores: 4, cpuPercentShared: 100, storageBytesContributed: 10 * 1024 ** 3 },
  ];
  const r1 = engine().settleEpoch(reports, { timestamp: 1000 });
  const r2 = engine().settleEpoch(reports, { timestamp: 1000 });
  assert.equal(r1.hash, r2.hash);
});

test("verifyLog подтверждает честный журнал и восстанавливает балансы", () => {
  const e = engine();
  for (let i = 0; i < 5; i++) {
    e.settleEpoch([
      { address: A, uptimeSeconds: EPOCH, cpuCores: 8, cpuPercentShared: 100, storageBytesContributed: 0 },
      { address: B, uptimeSeconds: EPOCH, cpuCores: 2, cpuPercentShared: 100, storageBytesContributed: 0 },
    ], { timestamp: 1000 + i });
  }
  const exported = e.exportLog();
  const res = RewardEngine.verifyLog(exported);
  assert.equal(res.valid, true);
  assert.equal(res.epochs, 5);
  assert.equal(res.totalMinted, e.totalMinted);
  assert.equal(res.balances[A], e.getBalance(A));
  assert.equal(res.balances[B], e.getBalance(B));
});

test("verifyLog ловит подделку суммы вознаграждения", () => {
  const e = engine();
  e.settleEpoch([{ address: A, uptimeSeconds: EPOCH, cpuCores: 1, cpuPercentShared: 100, storageBytesContributed: 0 }], { timestamp: 1 });
  const exported = e.exportLog();
  exported.records[0].rewards[0].amount += 1000; // кто-то пытается приписать себе
  const res = RewardEngine.verifyLog(exported);
  assert.equal(res.valid, false);
});

test("reportFromCapacity берёт квоту диска и лимит CPU из снимка /capacity", () => {
  const capacity = {
    cpu: { cores: 12, computeCpuPercentLimit: 40 },
    memory: { totalBytes: 16 * 1024 ** 3 },
    disk: { quotaBytes: 50 * 1024 ** 3 },
    storage: { usedBytes: 3 * 1024 ** 3 },
    compute: { completed: 7 },
  };
  const r = reportFromCapacity({ address: A, nodeId: "node-1", capacity, uptimeSeconds: 1800 });
  assert.equal(r.cpuCores, 12);
  assert.equal(r.cpuPercentShared, 40);
  assert.equal(r.storageBytesContributed, 50 * 1024 ** 3); // квота приоритетнее used
  assert.equal(r.computeJobsCompleted, 7);
});

test("конвертация QUN ↔ единицы", () => {
  assert.equal(qunToUnits(1), QUN_DECIMALS_FACTOR);
  assert.equal(unitsToQun(QUN_DECIMALS_FACTOR), 1);
  assert.equal(qunToUnits(0.5), QUN_DECIMALS_FACTOR / 2);
});
