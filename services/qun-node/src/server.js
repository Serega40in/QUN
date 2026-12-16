import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { readFile, writeFile, statfs } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { LocalStorage, sha256 } from "./storage.js";
import { createComputeWorker } from "./compute.js";
import { createAiBridgeWorker } from "./ai-bridge-worker.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_FILE = path.resolve(MODULE_DIR, "../public/index.html");
const HOST = process.env.QUN_NODE_HOST || "127.0.0.1";
const PORT = Number(process.env.QUN_NODE_PORT || 8787);
const DATA_DIR = path.resolve(process.env.QUN_NODE_DATA_DIR || "./.qun-node-data");
const MAX_BODY_BYTES = 2 * 1024 * 1024;
// Owner-configured contribution limits. 0 / unset = no explicit cap.
const MAX_DISK_MB = Math.max(0, Number(process.env.QUN_NODE_MAX_DISK_MB || 0));
const MAX_DISK_BYTES = MAX_DISK_MB > 0 ? MAX_DISK_MB * 1024 * 1024 : Infinity;
const COMPUTE_CPU_PERCENT = Math.min(100, Math.max(0, Number(process.env.QUN_NODE_COMPUTE_CPU_PERCENT || 50)));
const PEERS = (process.env.QUN_NODE_PEERS || "").split(",").map(v => v.trim().replace(/\/$/, "")).filter(Boolean);
const SHARED_TOKEN = process.env.QUN_NODE_SHARED_TOKEN || "";
const REGISTRY_URL = process.env.QUN_NODE_REGISTRY_URL || "https://qdxjltqlnphvzafapncm.supabase.co/functions/v1/qun-node-registry";
const REGISTRY_KEY = process.env.QUN_NODE_REGISTRY_KEY || "sb_publishable_aCUwbGYj_kUU8nVUu1kWmQ_-d-8fp8L";
const REGISTRY_FILE = path.join(DATA_DIR, "registry.json");
const computeWorker = createComputeWorker({ credentialsFile: REGISTRY_FILE, base: new URL(REGISTRY_URL).origin, publishableKey: REGISTRY_KEY });
const aiBridgeWorker = createAiBridgeWorker({
  credentialsFile: REGISTRY_FILE,
  base: new URL(REGISTRY_URL).origin,
  publishableKey: REGISTRY_KEY,
  ollamaUrl: process.env.QUN_OLLAMA_BASE_URL || "http://127.0.0.1:11434",
  model: process.env.QUN_AI_BRIDGE_MODEL || process.env.OLLAMA_MODEL || ""
});
let registryState = null;
let registryHeartbeatState = { ok: false, lastAttemptAt: null, lastSuccessAt: null, error: null };
try { registryState = JSON.parse(await readFile(REGISTRY_FILE, "utf8")); } catch {}

function isLoopbackHost(hostname) {
  const host = hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

// Приватный адрес локальной сети (RFC1918 + link-local + .local). Только такие
// пиры допускаются по HTTP без TLS, и только при явном QUN_NODE_ALLOW_LAN_HTTP=1:
// доверенная домашняя/офисная сеть, секреты не уходят в интернет.
function isPrivateLanHost(hostname) {
  const host = hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  if (/^10(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^192\.168(?:\.\d{1,3}){2}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(host)) return true;
  if (/^169\.254(?:\.\d{1,3}){2}$/.test(host)) return true;
  if (host.endsWith(".local")) return true;
  return false;
}

if (!isLoopbackHost(HOST) && process.env.QUN_NODE_ALLOW_REMOTE !== "1") {
  throw new Error("QUN Node refuses a non-local bind by default. Keep QUN_NODE_HOST at 127.0.0.1; remote binding requires explicit QUN_NODE_ALLOW_REMOTE=1 and a separately secured deployment.");
}

// Shared bearer secrets must never travel over plaintext HTTP to a non-local peer.
for (const peer of PEERS) {
  let parsed;
  try { parsed = new URL(peer); } catch { throw new Error("Invalid QUN_NODE_PEERS URL: " + peer); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("QUN_NODE_PEERS must contain valid HTTP(S) URLs without embedded credentials.");
  }
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    const lanOk = process.env.QUN_NODE_ALLOW_LAN_HTTP === "1" && isPrivateLanHost(parsed.hostname);
    if (!lanOk) {
      throw new Error("Refusing non-local HTTP peer because replication secrets would be sent without TLS: " + peer + " (on a trusted private LAN set QUN_NODE_ALLOW_LAN_HTTP=1 with a private 10./172.16-31./192.168. address, otherwise use HTTPS).");
    }
  }
}

const storage = new LocalStorage(DATA_DIR, { maxTotalBytes: MAX_DISK_BYTES });
await storage.init();

// Report what this machine is willing and able to contribute, with owner limits.
async function capacitySnapshot() {
  const cpus = os.cpus() || [];
  let diskFreeBytes = null;
  let diskTotalBytes = null;
  try {
    const fs = await statfs(DATA_DIR);
    diskFreeBytes = fs.bsize * fs.bavail;
    diskTotalBytes = fs.bsize * fs.blocks;
  } catch {
    // statfs is unavailable on some platforms/older runtimes; omit disk figures.
  }
  return {
    checkedAt: new Date().toISOString(),
    cpu: {
      cores: cpus.length,
      model: cpus[0]?.model?.trim() || "unknown",
      loadAverage1m: os.loadavg()[0] ?? null,
      computeCpuPercentLimit: COMPUTE_CPU_PERCENT
    },
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem()
    },
    disk: {
      dataDir: DATA_DIR,
      freeBytes: diskFreeBytes,
      totalBytes: diskTotalBytes,
      quotaBytes: Number.isFinite(MAX_DISK_BYTES) ? MAX_DISK_BYTES : null
    },
    storage: await storage.stats(),
    compute: computeWorker.snapshot(),
    limits: {
      maxDiskMb: MAX_DISK_MB || null,
      computeCpuPercent: COMPUTE_CPU_PERCENT,
      note: "Лимиты задаёт владелец устройства через переменные окружения или панель. Нода работает в этих границах."
    }
  };
}

// Ёмкость, которую узел ОТДАЁТ сети, в формате действия heartbeat координатора.
// Нужна для живого мониторинга мощности сети и взвешивания наград QUN.
async function buildRegistryCapacity() {
  try {
    const cap = await capacitySnapshot();
    const n = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    const storageBytes = cap.storage?.quotaBytes ?? cap.disk?.quotaBytes ?? cap.disk?.totalBytes ?? cap.storage?.storedBytes ?? 0;
    return {
      cpuCores: n(cap.cpu?.cores),
      cpuPercentShared: n(cap.cpu?.computeCpuPercentLimit),
      ramBytes: n(cap.memory?.totalBytes),
      storageBytes: n(storageBytes),
      computeCompleted: n(cap.compute?.jobsCompleted)
    };
  } catch {
    return undefined; // ёмкость необязательна — координатор примет heartbeat и без неё
  }
}

function tokenMatches(req) {
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!SHARED_TOKEN || supplied.length !== SHARED_TOKEN.length) return false;
  try { return timingSafeEqual(Buffer.from(supplied), Buffer.from(SHARED_TOKEN)); } catch { return false; }
}

async function replicateToPeers(id, data) {
  if (!PEERS.length) return [];
  if (SHARED_TOKEN.length < 32) return PEERS.map(peer => ({ peer, ok: false, error: "Replication disabled: configure a shared token of at least 32 characters." }));
  return await Promise.all(PEERS.map(async peer => {
    try {
      const parsed = new URL(peer);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Unsupported peer protocol");
      const response = await fetch(peer + "/internal/replicas", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SHARED_TOKEN },
        body: JSON.stringify({ id, data }),
        signal: AbortSignal.timeout(5000)
      });
      const result = await response.json().catch(() => ({}));
      return response.ok ? { peer, ok: true, status: response.status, sha256: result.manifest?.sha256 || result.sha256 || null } : { peer, ok: false, status: response.status, error: result.error || "Peer rejected replica" };
    } catch (error) {
      return { peer, ok: false, error: error instanceof Error ? error.message : "Peer unavailable" };
    }
  }));
}

async function reconcilePeer(peer) {
  if (SHARED_TOKEN.length < 32) return { peer, ok: false, error: "Replication disabled: configure a shared token of at least 32 characters." };
  const headers = { "Authorization": "Bearer " + SHARED_TOKEN };
  const listResponse = await fetch(peer + "/internal/replicas/manifests", { headers, signal: AbortSignal.timeout(5000) });
  if (!listResponse.ok) throw new Error("Peer manifest request returned HTTP " + listResponse.status);
  const peerManifests = (await listResponse.json()).manifests;
  if (!Array.isArray(peerManifests)) throw new Error("Peer returned an invalid manifest list");
  let repairedFromPeer = 0;
  let sentToPeer = 0;
  let conflicts = 0;

  for (const remoteManifest of peerManifests) {
    if (!remoteManifest || typeof remoteManifest.objectId !== "string") continue;
    let local = null;
    try { local = await storage.verify(remoteManifest.objectId); } catch {}
    if (local?.valid) {
      if (local.actualSha256 !== remoteManifest.sha256) conflicts++;
      continue;
    }
    const objectResponse = await fetch(peer + "/internal/replicas/" + encodeURIComponent(remoteManifest.objectId), {
      headers, signal: AbortSignal.timeout(5000)
    });
    if (!objectResponse.ok) continue;
    const remote = await objectResponse.json();
    if (typeof remote.data !== "string" || !remote.manifest) continue;
    const bytes = Buffer.from(remote.data, "utf8");
    if (sha256(bytes) !== remote.manifest.sha256 || bytes.length !== remote.manifest.sizeBytes) continue;
    if (remote.manifest.objectId !== remoteManifest.objectId) continue;
    await storage.put(remote.data, remoteManifest.objectId);
    repairedFromPeer++;
  }

  for (const localManifest of await storage.listManifests()) {
    try {
      const local = await storage.verify(localManifest.objectId);
      if (!local.valid) continue;
      const data = (await storage.get(localManifest.objectId)).data.toString("utf8");
      const response = await fetch(peer + "/internal/replicas", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ id: localManifest.objectId, data }),
        signal: AbortSignal.timeout(5000)
      });
      if (response.ok) sentToPeer++;
      else if (response.status === 409) conflicts++;
    } catch {}
  }
  return { peer, ok: true, repairedFromPeer, sentToPeer, conflicts, checkedAt: new Date().toISOString() };
}

let reconciliationRunning = false;
let lastReconciliation = null;
async function reconcileAllPeers() {
  if (reconciliationRunning || PEERS.length === 0) return;
  reconciliationRunning = true;
  try {
    const peers = await Promise.all(PEERS.map(async peer => {
      try { return await reconcilePeer(peer); }
      catch (error) { return { peer, ok: false, error: error instanceof Error ? error.message : "Peer unavailable", checkedAt: new Date().toISOString() }; }
    }));
    lastReconciliation = { checkedAt: new Date().toISOString(), peers };
  } finally {
    reconciliationRunning = false;
  }
}

function send(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  res.end(JSON.stringify(body));
}

const DASHBOARD_ORIGIN = "https://serega40in.github.io";
function dashboardCors(req) {
  const origin = req.headers.origin;
  if (origin !== DASHBOARD_ORIGIN) return {};
  return {
    "Access-Control-Allow-Origin": DASHBOARD_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
    "Access-Control-Allow-Private-Network": "true"
  };
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body too large"), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Expected a valid JSON body"), { statusCode: 400 });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  try {
    if (["/health", "/capacity", "/enroll", "/test-transfer", "/test-transfer/status", "/compute/status", "/compute/start", "/compute/stop", "/ai-bridge/status", "/ai-bridge/start", "/ai-bridge/stop"].includes(url.pathname) && req.method === "OPTIONS") {
      const headers = dashboardCors(req);
      if (!headers["Access-Control-Allow-Origin"]) return send(res, 403, { error: "Origin not allowed" });
      res.writeHead(204, headers);
      return res.end();
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
      const html = await readFile(DASHBOARD_FILE, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
      });
      return res.end(html);
    }

    if (url.pathname.startsWith("/compute/")) {
      const origin = req.headers.origin;
      const allowedOrigins = new Set(["http://" + HOST + ":" + PORT, "http://localhost:" + PORT, ...DASHBOARD_ORIGINS]);
      if (origin && !allowedOrigins.has(origin)) return send(res, 403, { error: "Origin not allowed" });
      const cors = dashboardCors(req);
      if (req.method === "GET" && url.pathname === "/compute/status") {
        return send(res, 200, computeWorker.snapshot(), cors);
      }
      if (req.method === "POST" && url.pathname === "/compute/start") {
        try {
          const state = await computeWorker.start();
          return send(res, 200, state, cors);
        } catch (error) {
          return send(res, 409, { ...computeWorker.snapshot(), error: error instanceof Error ? error.message : "Could not start compute worker" }, cors);
        }
      }
      if (req.method === "POST" && url.pathname === "/compute/stop") {
        return send(res, 200, await computeWorker.stop(), cors);
      }
      return send(res, 404, { error: "Unknown compute endpoint" }, cors);
    }

    if (url.pathname.startsWith("/ai-bridge/")) {
      const origin = req.headers.origin;
      const allowedOrigins = new Set(["http://" + HOST + ":" + PORT, "http://localhost:" + PORT, ...DASHBOARD_ORIGINS]);
      if (origin && !allowedOrigins.has(origin)) return send(res, 403, { error: "Origin not allowed" });
      const cors = dashboardCors(req);
      if (req.method === "GET" && url.pathname === "/ai-bridge/status") {
        return send(res, 200, aiBridgeWorker.snapshot(), cors);
      }
      if (req.method === "POST" && url.pathname === "/ai-bridge/start") {
        try {
          const state = await aiBridgeWorker.start();
          return send(res, 200, state, cors);
        } catch (error) {
          return send(res, 409, { ...aiBridgeWorker.snapshot(), error: error instanceof Error ? error.message : "Could not start QUN AI bridge" }, cors);
        }
      }
      if (req.method === "POST" && url.pathname === "/ai-bridge/stop") {
        return send(res, 200, await aiBridgeWorker.stop(), cors);
      }
      return send(res, 404, { error: "Unknown QUN AI bridge endpoint" }, cors);
    }

    if (req.method === "POST" && url.pathname === "/enroll") {
      const cors = dashboardCors(req);
      if (!cors["Access-Control-Allow-Origin"]) return send(res, 403, { error: "Origin not allowed" });
      if (registryState?.nodeId && registryState?.nodeToken) return send(res, 409, { error: "This node is already registered." }, cors);
      const body = await readJson(req);
      if (typeof body.enrollmentCode !== "string" || typeof body.name !== "string") return send(res, 400, { error: "Enrollment code and node name are required" }, cors);
      const response = await fetch(REGISTRY_URL, {
        method: "POST", headers: { "Content-Type": "application/json", "apikey": REGISTRY_KEY },
        body: JSON.stringify({ action: "register", enrollmentCode: body.enrollmentCode, name: body.name, platform: os.platform() }),
        signal: AbortSignal.timeout(10000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.nodeId || !result.nodeToken) return send(res, response.status === 403 ? 403 : 502, { error: result.error || "Registration service unavailable" }, cors);
      registryState = { nodeId: result.nodeId, nodeToken: result.nodeToken, registeredAt: result.registeredAt, name: body.name };
      await writeFile(REGISTRY_FILE, JSON.stringify(registryState, null, 2) + "\n", { mode: 0o600 });
      await sendRegistryHeartbeat();
      return send(res, 201, { nodeId: registryState.nodeId, registeredAt: registryState.registeredAt, heartbeat: registryHeartbeatState }, cors);
    }

    if (req.method === "GET" && url.pathname === "/capacity") {
      return send(res, 200, await capacitySnapshot(), dashboardCors(req));
    }

    if (req.method === "GET" && url.pathname === "/health") {
      const storageStats = await storage.stats();
      const manifests = await storage.listManifests();
      let integrityVerified = 0;
      let integrityFailed = 0;
      for (const manifest of manifests) {
        try {
          const check = await storage.verify(manifest.objectId);
          if (check.valid) integrityVerified++; else integrityFailed++;
        } catch { integrityFailed++; }
      }
      const integrity = { checkedAt: new Date().toISOString(), total: manifests.length, verified: integrityVerified, failed: integrityFailed, ok: integrityFailed === 0 };
      return send(res, 200, {
        service: "qun-node",
        version: "0.1.1",
        status: "ok",
        mode: "local-test-only",
        nodeId: process.env.QUN_NODE_ID || "local-dev-node",
        platform: os.platform(),
        storage: storageStats,
        resources: {
          cpuCores: (os.cpus() || []).length,
          totalMemoryBytes: os.totalmem(),
          freeMemoryBytes: os.freemem(),
          computeCpuPercentLimit: COMPUTE_CPU_PERCENT,
          storageQuotaBytes: Number.isFinite(MAX_DISK_BYTES) ? MAX_DISK_BYTES : null
        },
        peerCount: PEERS.length,
        replicationEnabled: PEERS.length > 0 && SHARED_TOKEN.length >= 32,
        reconciliation: lastReconciliation,
        aiBridge: aiBridgeWorker.snapshot(),
        integrity,
        registry: { registered: Boolean(registryState?.nodeId), nodeId: registryState?.nodeId || null, registeredAt: registryState?.registeredAt || null, heartbeat: registryHeartbeatState },
        uptimeSeconds: Math.floor(process.uptime()),
        safety: { localOnlyByDefault: HOST === "127.0.0.1" || HOST === "::1" || HOST === "localhost", publicEnrollment: false, controlledEnrollment: true, rewardsEnabled: false, rewardsNetwork: "testnet" },
        timestamp: new Date().toISOString()
      }, dashboardCors(req));
    }


    if (req.method === "POST" && url.pathname === "/test-transfer") {
      const cors = dashboardCors(req);
      if (!cors["Access-Control-Allow-Origin"]) return send(res, 403, { error: "Origin not allowed" });
      if (!registryState?.nodeId || !registryState?.nodeToken) return send(res, 401, { error: "Register this computer first." }, cors);
      const body = await readJson(req);
      if (typeof body.targetNodeId !== "string" || typeof body.payload !== "string") return send(res, 400, { error: "Target node and synthetic payload are required" }, cors);
      const objectId = typeof body.objectId === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(body.objectId) ? body.objectId : "qun-synthetic-" + Date.now();
      const payload = body.payload;
      const digest = sha256(Buffer.from(payload, "utf8"));
      const response = await fetch(REGISTRY_URL, {
        method: "POST", headers: { "Content-Type": "application/json", "apikey": REGISTRY_KEY },
        body: JSON.stringify({ action: "upload_test_object", nodeId: registryState.nodeId, nodeToken: registryState.nodeToken, targetNodeId: body.targetNodeId, objectId, payload, sha256: digest }),
        signal: AbortSignal.timeout(10000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.transfer) return send(res, response.status, { error: result.error || "Could not queue test transfer" }, cors);
      return send(res, 201, { transfer: result.transfer, sourceNodeId: registryState.nodeId, sourceSha256: digest }, cors);
    }

    if (req.method === "POST" && url.pathname === "/test-transfer/status") {
      const cors = dashboardCors(req);
      if (!cors["Access-Control-Allow-Origin"]) return send(res, 403, { error: "Origin not allowed" });
      if (!registryState?.nodeId || !registryState?.nodeToken) return send(res, 401, { error: "Register this computer first." }, cors);
      const body = await readJson(req);
      if (typeof body.transferId !== "string") return send(res, 400, { error: "Transfer ID is required" }, cors);
      const response = await fetch(REGISTRY_URL, {
        method: "POST", headers: { "Content-Type": "application/json", "apikey": REGISTRY_KEY },
        body: JSON.stringify({ action: "test_transfer_status", nodeId: registryState.nodeId, nodeToken: registryState.nodeToken, transferId: body.transferId }),
        signal: AbortSignal.timeout(8000)
      });
      const result = await response.json().catch(() => ({}));
      return send(res, response.status, result, cors);
    }

    if (req.method === "POST" && url.pathname === "/objects") {
      const body = await readJson(req);
      if (typeof body.data !== "string") {
        return send(res, 400, { error: "Field 'data' must be a UTF-8 string. Use synthetic test data only." });
      }
      const objectId = body.id || randomUUID();
      try {
        const existing = await storage.verify(objectId);
        const incomingHash = sha256(Buffer.from(body.data, "utf8"));
        if (existing.valid && existing.actualSha256 !== incomingHash) {
          return send(res, 409, { error: "Object ID already exists with different valid content" });
        }
        if (existing.valid && existing.actualSha256 === incomingHash) {
          const replicas = await replicateToPeers(objectId, body.data);
          return send(res, 200, { manifest: await storage.readManifest(objectId), alreadyPresent: true, replication: { configuredPeers: PEERS.length, succeeded: replicas.filter(r => r.ok).length, peers: replicas } });
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const manifest = await storage.put(body.data, objectId);
      const replicas = await replicateToPeers(manifest.objectId, body.data);
      return send(res, 201, { manifest, replication: { configuredPeers: PEERS.length, succeeded: replicas.filter(r => r.ok).length, peers: replicas } });
    }

    if (req.method === "GET" && url.pathname === "/internal/replicas/manifests") {
      if (!tokenMatches(req)) return send(res, 401, { error: "Unauthorized peer replication request" });
      return send(res, 200, { manifests: await storage.listManifests() });
    }

    const internalObjectMatch = url.pathname.match(/^\/internal\/replicas\/([a-zA-Z0-9_-]{1,80})$/);
    if (req.method === "GET" && internalObjectMatch) {
      if (!tokenMatches(req)) return send(res, 401, { error: "Unauthorized peer replication request" });
      const id = internalObjectMatch[1];
      const verification = await storage.verify(id);
      if (!verification.valid) return send(res, 409, { error: "Peer object failed integrity verification" });
      const [object, manifest] = await Promise.all([storage.get(id), storage.readManifest(id)]);
      return send(res, 200, { data: object.data.toString("utf8"), manifest });
    }

    if (req.method === "POST" && url.pathname === "/internal/replicas") {
      if (!tokenMatches(req)) return send(res, 401, { error: "Unauthorized peer replication request" });
      const body = await readJson(req);
      if (typeof body.data !== "string" || typeof body.id !== "string") {
        return send(res, 400, { error: "Expected object id and UTF-8 test data" });
      }
      const incomingHash = sha256(Buffer.from(body.data, "utf8"));
      try {
        const existing = await storage.verify(body.id);
        if (existing.valid && existing.actualSha256 === incomingHash) {
          return send(res, 200, { alreadyPresent: true, sha256: existing.actualSha256 });
        }
        if (existing.valid && existing.actualSha256 !== incomingHash) {
          return send(res, 409, { error: "Object ID already exists with different valid content" });
        }
      } catch (error) {
        if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      }
      const manifest = await storage.put(body.data, body.id);
      return send(res, 201, { manifest });
    }

    const objectMatch = url.pathname.match(/^\/objects\/([a-zA-Z0-9_-]{1,80})(?:\/(verify|manifest))?$/);
    if (objectMatch && req.method === "GET") {
      const [, id, action] = objectMatch;
      if (action === "verify") return send(res, 200, await storage.verify(id));
      if (action === "manifest") return send(res, 200, await storage.readManifest(id));
      const result = await storage.get(id);
      return send(res, 200, { objectId: id, data: result.data.toString("utf8"), sha256: result.sha256 });
    }

    return send(res, 404, { error: "Not found" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : (error?.code === "ENOENT" ? 404 : 500);
    if (status >= 500) console.error("QUN Node request failed:", error instanceof Error ? error.message : "unknown error");
    return send(res, status, { error: status >= 500 ? "Internal node error" : error.message });
  }
});

async function sendRegistryHeartbeat() {
  if (!registryState?.nodeId || !registryState?.nodeToken) return;
  const attemptedAt = new Date().toISOString();
  try {
    const capacity = await buildRegistryCapacity();
    const response = await fetch(REGISTRY_URL, {
      method: "POST", headers: { "Content-Type": "application/json", "apikey": REGISTRY_KEY },
      body: JSON.stringify({ action: "heartbeat", nodeId: registryState.nodeId, nodeToken: registryState.nodeToken, capacity }),
      signal: AbortSignal.timeout(8000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || "HTTP " + response.status);
    registryHeartbeatState = { ok: true, lastAttemptAt: attemptedAt, lastSuccessAt: result.serverTime, error: null };
  } catch (error) {
    registryHeartbeatState = { ok: false, lastAttemptAt: attemptedAt, lastSuccessAt: registryHeartbeatState.lastSuccessAt, error: error instanceof Error ? error.message : "Registry unavailable" };
  }
}

server.listen(PORT, HOST, () => {
  console.log(`QUN Node 0.1 listening on http://${HOST}:${PORT}`);
  console.log(`Test storage directory: ${DATA_DIR}`);
  console.log("WARNING: local test prototype; do not store private or production data.");
  void reconcileAllPeers();
  void sendRegistryHeartbeat();
});
const registryTimer = setInterval(() => { void sendRegistryHeartbeat(); }, 30000);
registryTimer.unref();
const reconcileTimer = setInterval(() => { void reconcileAllPeers(); }, Number(process.env.QUN_NODE_RECONCILE_INTERVAL_MS || 5000));
reconcileTimer.unref();

function shutdown() {
  void computeWorker.stop();
  clearInterval(reconcileTimer);
  clearInterval(registryTimer);
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
