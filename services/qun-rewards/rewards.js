// QUN Rewards — proof-of-contribution emission engine (testnet).
//
// Что это и чем НЕ является.
//   Это детерминированный движок начисления вознаграждений QUN узлам сети за
//   реальный вклад: аптайм + отданные ядра CPU + отданное место на диске +
//   выполненные вычислительные задания. Каждый "эпох" — это как блок: он
//   подписан хэшем, ссылается на предыдущий и полностью воспроизводим
//   (аудируется повторным проигрыванием через RewardEngine.verifyLog).
//
//   Это TESTNET. Начисляются тестовые QUN, у которых НЕТ денежной стоимости.
//   Отчёты узлов здесь ПРИНИМАЮТСЯ НА ДОВЕРИИ — криптографические доказательства
//   хранения/вычислений (чтобы узел не мог приписать себе лишнее) — это
//   отдельный этап (см. ENGINEERING_GATES). Mainnet и реальные выплаты — только
//   после независимого аудита.
//
// Единицы.
//   Все суммы — целые числа в наименьших единицах (как "сатоши"). 1 QUN =
//   QUN_DECIMALS_FACTOR наименьших единиц. Так мы избегаем ошибок float.

import { createHash } from "node:crypto";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => JSON.stringify(value);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export const QUN_DECIMALS = 8;
export const QUN_DECIMALS_FACTOR = 10 ** QUN_DECIMALS; // 1 QUN = 100_000_000 ед.

// Веса вклада. Сумма = 1. Настраиваются владельцем сети при запуске.
export const DEFAULT_WEIGHTS = Object.freeze({
  uptime: 0.4,   // доступность узла — основа "всегда включённой" сети
  cpu: 0.3,      // отданная вычислительная мощность
  storage: 0.2,  // отданное хранилище
  compute: 0.1,  // фактически выполненные задания
});

const HEX64 = /^[a-f0-9]{64}$/;

function isSafePositive(x) {
  return Number.isFinite(x) && x >= 0;
}

// Нормализует и валидирует отчёт узла о вкладе за эпоху.
// report: { address, nodeId?, uptimeSeconds, cpuCores, cpuPercentShared,
//           storageBytesContributed, computeJobsCompleted }
export function normalizeReport(report) {
  if (!report || typeof report !== "object") throw new Error("report must be an object");
  const address = String(report.address || "").toLowerCase();
  if (!HEX64.test(address)) throw new Error("report.address must be a 64-hex QUN address");

  const uptimeSeconds = Number(report.uptimeSeconds);
  const cpuCores = Number(report.cpuCores);
  const cpuPercentShared = Number(report.cpuPercentShared);
  const storageBytesContributed = Number(report.storageBytesContributed);
  const computeJobsCompleted = Number(report.computeJobsCompleted ?? 0);

  for (const [k, v] of Object.entries({
    uptimeSeconds, cpuCores, cpuPercentShared, storageBytesContributed, computeJobsCompleted,
  })) {
    if (!isSafePositive(v)) throw new Error(`report.${k} must be a finite number >= 0`);
  }
  if (cpuPercentShared > 100) throw new Error("report.cpuPercentShared must be 0..100");

  return {
    address,
    nodeId: report.nodeId != null ? String(report.nodeId) : null,
    uptimeSeconds,
    cpuCores,
    cpuPercentShared,
    storageBytesContributed,
    computeJobsCompleted,
  };
}

// Строит отчёт о вкладе из снимка /capacity узла (capacitySnapshot) и аптайма.
// Берём то, что узел РЕАЛЬНО отдаёт (квота диска, если задана, иначе занято
// хранилищем), а не всё железо машины.
export function reportFromCapacity({ address, nodeId, capacity, uptimeSeconds }) {
  const cap = capacity || {};
  const cpuCores = cap.cpu?.cores ?? 0;
  const cpuPercentShared = cap.cpu?.computeCpuPercentLimit ?? cap.limits?.computeCpuPercent ?? 0;
  const quota = cap.disk?.quotaBytes;
  const usedByStorage = cap.storage?.usedBytes ?? cap.storage?.totalBytes ?? 0;
  const storageBytesContributed = Number.isFinite(quota) && quota > 0 ? quota : usedByStorage;
  const computeJobsCompleted = cap.compute?.completed ?? cap.compute?.jobsCompleted ?? 0;
  return normalizeReport({
    address, nodeId, uptimeSeconds,
    cpuCores, cpuPercentShared, storageBytesContributed, computeJobsCompleted,
  });
}

// Прозрачная функция вклада. Чем больше — тем больше доля из пула эпохи.
// Абсолютный масштаб не важен: распределение пропорционально, поэтому значимы
// только ОТНОСИТЕЛЬНЫЕ вклады узлов.
export function contributionScore(report, { weights = DEFAULT_WEIGHTS, epochSeconds } = {}) {
  const r = normalizeReport(report);
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) throw new Error("epochSeconds must be > 0");
  const uptimeRatio = clamp(r.uptimeSeconds / epochSeconds, 0, 1);
  const cpuUnits = r.cpuCores * (r.cpuPercentShared / 100);
  const storageGiB = r.storageBytesContributed / (1024 ** 3);
  const jobs = r.computeJobsCompleted;
  const score =
    weights.uptime * uptimeRatio +
    weights.cpu * cpuUnits +
    weights.storage * storageGiB +
    weights.compute * jobs;
  return score > 0 ? score : 0;
}

export class RewardEngine {
  // epochSeconds   — длительность эпохи (сек), для расчёта uptimeRatio.
  // epochReward    — базовый пул на эпоху (целое, в наименьших единицах).
  // maxSupply      — потолок эмиссии (целое, в наименьших единицах).
  // halvingEpochs  — через сколько эпох пул делится пополам (0 = без халвинга).
  // weights        — веса вклада.
  // networkId      — метка сети (в хэш genesis).
  constructor({ epochSeconds, epochReward, maxSupply, halvingEpochs = 0, weights = DEFAULT_WEIGHTS, networkId = "qun-testnet-1" } = {}) {
    if (!Number.isSafeInteger(epochReward) || epochReward <= 0) throw new Error("epochReward must be a positive safe integer");
    if (!Number.isSafeInteger(maxSupply) || maxSupply <= 0) throw new Error("maxSupply must be a positive safe integer");
    if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) throw new Error("epochSeconds must be > 0");
    if (!Number.isInteger(halvingEpochs) || halvingEpochs < 0) throw new Error("halvingEpochs must be a non-negative integer");
    const wsum = weights.uptime + weights.cpu + weights.storage + weights.compute;
    if (Math.abs(wsum - 1) > 1e-9) throw new Error("weights must sum to 1");

    this.epochSeconds = epochSeconds;
    this.baseEpochReward = epochReward;
    this.maxSupply = maxSupply;
    this.halvingEpochs = halvingEpochs;
    this.weights = { ...weights };
    this.networkId = networkId;

    this.balances = new Map();   // address -> amount (целое)
    this.totalMinted = 0;
    this.lastEpoch = -1;         // индекс последнего рассчитанного эпоха
    this.carryDust = 0;          // нераспределённый остаток от округления

    const genesis = {
      version: 1, networkId, epochSeconds, epochReward, maxSupply, halvingEpochs,
      weights: this.weights,
    };
    this.genesisHash = sha256(canonical(genesis));
    this.genesis = genesis;
    this.log = [{ version: 1, epoch: -1, previousHash: "0".repeat(64), hash: this.genesisHash, genesis }];
  }

  // Плановый пул на данный эпох с учётом халвинга.
  rewardForEpoch(epochIndex) {
    if (!this.halvingEpochs) return this.baseEpochReward;
    const halvings = Math.floor(epochIndex / this.halvingEpochs);
    const reward = Math.floor(this.baseEpochReward / 2 ** halvings);
    return reward;
  }

  remainingSupply() {
    return this.maxSupply - this.totalMinted;
  }

  getBalance(address) {
    return this.balances.get(String(address).toLowerCase()) ?? 0;
  }

  getTip() {
    const last = this.log[this.log.length - 1];
    return { epoch: this.lastEpoch, hash: last.hash };
  }

  // Рассчитать и начислить вознаграждения за эпоху.
  // reports — массив отчётов узлов. timestamp — время закрытия эпохи (мс).
  // Возвращает запись эпоха (детерминированную, с хэшем).
  settleEpoch(reports, { timestamp = Date.now() } = {}) {
    if (!Array.isArray(reports)) throw new Error("reports must be an array");
    const epoch = this.lastEpoch + 1;

    // Пул = план на эпох + перенесённая пыль, но не больше остатка эмиссии.
    const planned = this.rewardForEpoch(epoch) + this.carryDust;
    const pool = Math.max(0, Math.min(planned, this.remainingSupply()));

    // Нормализуем отчёты, агрегируем по адресу (узел мог прислать несколько),
    // считаем вклад. Сортировка по адресу — для детерминизма.
    const byAddress = new Map();
    for (const raw of reports) {
      const r = normalizeReport(raw);
      const score = contributionScore(r, { weights: this.weights, epochSeconds: this.epochSeconds });
      if (score <= 0) continue;
      const prev = byAddress.get(r.address) || { address: r.address, score: 0 };
      prev.score += score;
      byAddress.set(r.address, prev);
    }
    const entries = [...byAddress.values()].sort((a, b) => a.address.localeCompare(b.address));
    const totalScore = entries.reduce((s, e) => s + e.score, 0);

    // Распределение методом наибольшего остатка (Hamilton): каждому —
    // floor(доля), затем нераспределённые единицы раздаются по одной узлам с
    // наибольшей дробной частью (детерминированно, при равенстве — по адресу).
    // Так пул при наличии вкладчиков раздаётся ЦЕЛИКОМ, без потери единиц на
    // округлении. Пыль остаётся только у пустого эпоха (вкладчиков нет) и
    // переносится на следующий — ничего не теряется и не создаётся сверх пула.
    const rewards = [];
    let distributed = 0;
    if (totalScore > 0 && pool > 0) {
      const alloc = entries.map((e) => {
        const exact = (pool * e.score) / totalScore;
        const base = Math.floor(exact);
        return { address: e.address, score: e.score, base, frac: exact - base };
      });
      let used = alloc.reduce((s, a) => s + a.base, 0);
      let leftover = pool - used;
      if (leftover > 0) {
        const order = [...alloc].sort((a, b) => (b.frac - a.frac) || a.address.localeCompare(b.address));
        for (let i = 0; i < leftover && i < order.length; i++) order[i].base += 1;
      } else if (leftover < 0) {
        // Крайне маловероятная float-погрешность: снимаем лишнее с наименьших
        // дробных частей, чтобы раздача не превысила пул.
        const order = [...alloc].sort((a, b) => (a.frac - b.frac) || a.address.localeCompare(b.address));
        let over = -leftover;
        for (let i = 0; i < order.length && over > 0; i++) {
          const take = Math.min(order[i].base, over);
          order[i].base -= take;
          over -= take;
        }
      }
      for (const a of alloc) {
        if (a.base > 0) {
          this.balances.set(a.address, this.getBalance(a.address) + a.base);
          distributed += a.base;
        }
        rewards.push({ address: a.address, score: round12(a.score), amount: a.base });
      }
    } else {
      for (const e of entries) rewards.push({ address: e.address, score: round12(e.score), amount: 0 });
    }

    this.totalMinted += distributed;
    this.carryDust = pool - distributed; // переносим неразданный остаток
    this.lastEpoch = epoch;

    const previousHash = this.log[this.log.length - 1].hash;
    const body = {
      version: 1,
      epoch,
      timestamp,
      previousHash,
      pool,
      distributed,
      carryDust: this.carryDust,
      totalScore: round12(totalScore),
      totalMinted: this.totalMinted,
      rewards,
    };
    const hash = sha256(canonical(body));
    const record = { ...body, hash };
    this.log.push(record);
    return JSON.parse(JSON.stringify(record));
  }

  exportLog() {
    return JSON.parse(JSON.stringify({ genesis: this.genesis, records: this.log.slice(1) }));
  }

  // Аудит журнала: проверяет внутреннюю целостность без исходных отчётов —
  // цепочку хэшей, непрерывность эпох, арифметику распределения, перенос пыли и
  // потолок эмиссии. Заодно восстанавливает балансы из записей.
  static verifyLog(exported) {
    try {
      if (!exported || !exported.genesis || !Array.isArray(exported.records)) {
        return { valid: false, error: "invalid log structure" };
      }
      const g = exported.genesis;
      const genesisHash = sha256(canonical(g));

      const probe = new RewardEngine({
        epochSeconds: g.epochSeconds, epochReward: g.epochReward, maxSupply: g.maxSupply,
        halvingEpochs: g.halvingEpochs, weights: g.weights, networkId: g.networkId,
      });
      if (probe.genesisHash !== genesisHash) return { valid: false, error: "genesis mismatch" };

      const balances = new Map();
      let previousHash = genesisHash;
      let expectedEpoch = 0;
      let totalMinted = 0;
      let carryDust = 0;

      for (const rec of exported.records) {
        if (rec.epoch !== expectedEpoch) throw new Error(`epoch gap: expected ${expectedEpoch}, got ${rec.epoch}`);
        if (rec.previousHash !== previousHash) throw new Error(`previousHash mismatch at epoch ${rec.epoch}`);

        const { hash, ...body } = rec;
        if (sha256(canonical(body)) !== hash) throw new Error(`hash mismatch at epoch ${rec.epoch}`);

        // Повторяем расчёт пула: план(эпоха)+пыль, но не больше остатка эмиссии.
        const planned = probe.rewardForEpoch(rec.epoch) + carryDust;
        const pool = Math.max(0, Math.min(planned, g.maxSupply - totalMinted));
        if (rec.pool !== pool) throw new Error(`pool mismatch at epoch ${rec.epoch}`);

        let distributed = 0;
        for (const r of rec.rewards) {
          if (!HEX64.test(r.address)) throw new Error("bad reward address");
          if (!Number.isSafeInteger(r.amount) || r.amount < 0) throw new Error("bad reward amount");
          balances.set(r.address, (balances.get(r.address) ?? 0) + r.amount);
          distributed += r.amount;
        }
        if (distributed !== rec.distributed) throw new Error(`distributed mismatch at epoch ${rec.epoch}`);
        if (distributed > pool) throw new Error(`over-distribution at epoch ${rec.epoch}`);
        if (rec.carryDust !== pool - distributed) throw new Error(`carryDust mismatch at epoch ${rec.epoch}`);

        totalMinted += distributed;
        if (totalMinted > g.maxSupply) throw new Error("maxSupply exceeded");
        if (rec.totalMinted !== totalMinted) throw new Error(`totalMinted mismatch at epoch ${rec.epoch}`);

        carryDust = rec.carryDust;
        previousHash = hash;
        expectedEpoch += 1;
      }

      return { valid: true, epochs: exported.records.length, totalMinted, tipHash: previousHash, balances: Object.fromEntries(balances) };
    } catch (error) {
      return { valid: false, error: error instanceof Error ? error.message : "verification failed" };
    }
  }
}

function round12(x) {
  return Math.round(x * 1e12) / 1e12;
}

export function qunToUnits(qun) {
  return Math.round(Number(qun) * QUN_DECIMALS_FACTOR);
}
export function unitsToQun(units) {
  return Number(units) / QUN_DECIMALS_FACTOR;
}
