import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}")["default"];
if (!SERVICE_KEY) throw new Error("Missing Supabase server-side key");
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, authorization, x-client-info, x-supabase-api-version",
  "Vary": "Origin"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map(x => x.toString(16).padStart(2, "0")).join("");
}
async function authorizeNode(body: Record<string, unknown>) {
  const nodeId = typeof body.nodeId === "string" ? body.nodeId : "";
  const token = typeof body.nodeToken === "string" ? body.nodeToken : "";
  if (!nodeId || token.length !== 64) return null;
  const { data: node, error } = await db.from("qun_nodes")
    .select("node_id,token_hash,revoked_at").eq("node_id", nodeId).maybeSingle();
  if (error || !node || node.revoked_at || node.token_hash !== await hash(token)) return null;
  return node.node_id as string;
}

async function authenticatedUser(req: Request) {
  const bearer = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!bearer) return null;
  const { data, error } = await db.auth.getUser(bearer);
  return error ? null : data.user || null;
}

// ─── Награды QUN (proof-of-contribution, testnet) ────────────────
// Движок на координаторе: периодически (эпоха) начисляет QUN онлайн-узлам за
// вклад (аптайм + отданные ядра CPU + отданное хранилище). Начисление ленивое:
// происходит при запросе `network`, если с прошлого раза прошла хотя бы одна эпоха. Testnet:
// тестовые QUN без денежной стоимости; mainnet и выплаты — только после аудита. Параметры сети:
const QUN_DECIMALS = 8;
const QUN_UNIT = 10 ** QUN_DECIMALS;                 // 1 QUN = 100_000_000 ед.
const EPOCH_MS = 10 * 60 * 1000;                     // эпоха = 10 минут
const EPOCH_REWARD_UNITS = 10 * QUN_UNIT;            // 10 QUN на эпоху
const MAX_SUPPLY_UNITS = 21_000_000 * QUN_UNIT;      // потолок эмиссии
const MAX_CATCHUP_EPOCHS = 24;                       // не более 24 эпох за вызов
const ONLINE_MS = 90_000, STALE_MS = 300_000;
const W = { uptime: 0.4, cpu: 0.3, storage: 0.2 };   // веса вклада (compute позже)

// Ёмкость из heartbeat узла → колонки qun_nodes. Всё, что не проходит проверку, отбрасывается.
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:\/-]{0,99}$/;
function sanitizeCapacity(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const int = (v: unknown, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : null;
  };
  const models = Array.isArray(c.aiModels)
    ? [...new Set((c.aiModels as unknown[]).filter((m): m is string => typeof m === "string" && MODEL_RE.test(m)))].slice(0, 16)
    : [];
  return {
    cpu_cores: int(c.cpuCores, 4096),
    cpu_percent_shared: int(c.cpuPercentShared, 100),
    ram_bytes: int(c.ramBytes, Number.MAX_SAFE_INTEGER),
    storage_bytes: int(c.storageBytes, Number.MAX_SAFE_INTEGER),
    compute_completed: int(c.computeCompleted, Number.MAX_SAFE_INTEGER),
    ai_models: models
  };
}

function nodeStatus(lastSeenAt: string | null, now: number) {
  const seen = lastSeenAt ? Date.parse(lastSeenAt) : 0;
  if (seen && now - seen <= ONLINE_MS) return "online";
  if (seen && now - seen <= STALE_MS) return "stale";
  return "offline";
}
function scoreOf(n: Record<string, unknown>) {
  const cores = Number(n.cpu_cores) || 0;
  const pct = Number(n.cpu_percent_shared) || 0;
  const storageGiB = (Number(n.storage_bytes) || 0) / (1024 ** 3);
  // Онлайн-узел всегда получает uptime-долю; ёмкость добавляет сверху.
  return W.uptime * 1 + W.cpu * (cores * pct / 100) + W.storage * storageGiB;
}
// Распределение пула целыми единицами методом наибольшего остатка (пул
// раздаётся целиком, без потери единиц на округлении).
function distribute(pool: number, scored: { id: string; score: number }[]) {
  const total = scored.reduce((s, x) => s + x.score, 0);
  const alloc = new Map<string, number>();
  if (pool <= 0 || total <= 0) return { alloc, distributed: 0 };
  const items = scored.map(x => {
    const exact = pool * x.score / total;
    const base = Math.floor(exact);
    return { id: x.id, base, frac: exact - base };
  });
  let used = items.reduce((s, i) => s + i.base, 0);
  let left = pool - used;
  if (left > 0) {
    items.sort((a, b) => (b.frac - a.frac) || a.id.localeCompare(b.id));
    for (let i = 0; i < left && i < items.length; i++) items[i].base += 1;
  } else if (left < 0) {
    items.sort((a, b) => (a.frac - b.frac) || a.id.localeCompare(b.id));
    let over = -left;
    for (let i = 0; i < items.length && over > 0; i++) {
      const t = Math.min(items[i].base, over); items[i].base -= t; over -= t;
    }
  }
  let distributed = 0;
  for (const i of items) if (i.base > 0) { alloc.set(i.id, i.base); distributed += i.base; }
  return { alloc, distributed };
}
// Ленивое закрытие эпох с прошлого расчёта. Безопасно при гонке: продвижение
// состояния идёт compare-and-swap по last_epoch; балансы пишет только победитель.
async function settleRewards(now: number) {
  const { data: st } = await db.from("qun_reward_state").select("*").eq("id", 1).maybeSingle();
  if (!st) return; // миграция наград ещё не применена
  const lastSettled = st.last_settled_at ? Date.parse(st.last_settled_at) : 0;
  if (!lastSettled) {
    // Первый вызов: задаём базовую точку, без начисления.
    await db.from("qun_reward_state").update({ last_settled_at: new Date(now).toISOString() })
      .eq("id", 1).eq("last_epoch", st.last_epoch);
    return;
  }
  let epochsDue = Math.floor((now - lastSettled) / EPOCH_MS);
  if (epochsDue <= 0) return;
  epochsDue = Math.min(epochsDue, MAX_CATCHUP_EPOCHS);

  const { data: nodes } = await db.from("qun_nodes")
    .select("node_id,last_seen_at,cpu_cores,cpu_percent_shared,storage_bytes").is("revoked_at", null);
  const scored = (nodes || [])
    .filter(n => nodeStatus(n.last_seen_at as string | null, now) === "online")
    .map(n => ({ id: n.node_id as string, score: scoreOf(n) }))
    .filter(x => x.score > 0);

  let totalMinted = Number(st.total_minted) || 0;
  let carryDust = Number(st.carry_dust) || 0;
  let lastEpoch = Number(st.last_epoch);
  let prevHash = st.prev_hash || "";
  const increments = new Map<string, number>();

  for (let e = 0; e < epochsDue; e++) {
    const epoch = lastEpoch + 1;
    const remaining = MAX_SUPPLY_UNITS - totalMinted;
    const pool = Math.max(0, Math.min(EPOCH_REWARD_UNITS + carryDust, remaining));
    const { alloc, distributed } = distribute(pool, scored);
    for (const [id, amt] of alloc) increments.set(id, (increments.get(id) || 0) + amt);
    totalMinted += distributed;
    carryDust = pool - distributed;
    prevHash = await hash(`${prevHash}:${epoch}:${distributed}:${totalMinted}`);
    lastEpoch = epoch;
  }

  const newSettledAt = new Date(lastSettled + epochsDue * EPOCH_MS).toISOString();
  const { data: cas } = await db.from("qun_reward_state").update({
    last_epoch: lastEpoch, last_settled_at: newSettledAt, total_minted: totalMinted,
    carry_dust: carryDust, prev_hash: prevHash,
  }).eq("id", 1).eq("last_epoch", Number(st.last_epoch)).select("id");
  if (!cas || cas.length === 0) return; // другой запрос уже закрыл эпоху

  if (increments.size) {
    const ids = [...increments.keys()];
    const { data: existing } = await db.from("qun_node_rewards").select("node_id,balance_units").in("node_id", ids);
    const cur = new Map((existing || []).map((r: Record<string, unknown>) => [r.node_id as string, Number(r.balance_units) || 0]));
    const rows = ids.map(id => ({
      node_id: id, balance_units: (cur.get(id) || 0) + (increments.get(id) || 0), updated_at: new Date().toISOString(),
    }));
    await db.from("qun_node_rewards").upsert(rows, { onConflict: "node_id" });
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const action = body.action;
  try {
    if (action === "create_enrollment") {
      const user = await authenticatedUser(req);
      if (!user) return json({ error: "Войдите в QUN, чтобы создать код подключения." }, 401);
      await db.from("qun_node_enrollment_codes").delete()
        .eq("owner_id", user.id).is("used_at", null).lt("expires_at", new Date().toISOString());
      const { count, error: countError } = await db.from("qun_node_enrollment_codes")
        .select("code_hash", { count: "exact", head: true })
        .eq("owner_id", user.id).is("used_at", null).gt("expires_at", new Date().toISOString());
      if (countError) return json({ error: "Could not check active enrollment codes." }, 500);
      if ((count || 0) >= 5) return json({ error: "У тебя уже есть 5 активных кодов. Используй или дождись истечения существующего." }, 429);
      const enrollmentCode = randomToken();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const { error } = await db.from("qun_node_enrollment_codes").insert({
        code_hash: await hash(enrollmentCode),
        owner_id: user.id,
        expires_at: expiresAt
      });
      if (error) return json({ error: "Не удалось создать код подключения." }, 500);
      return json({ enrollmentCode, expiresAt, ttlSeconds: 900 });
    }
    if (action === "my_nodes") {
      const user = await authenticatedUser(req);
      if (!user) return json({ error: "Sign-in required" }, 401);
      const { data, error } = await db.from("qun_nodes")
        .select("node_id,node_name,platform,registered_at,last_seen_at,revoked_at")
        .eq("owner_id", user.id).is("revoked_at", null)
        .order("registered_at", { ascending: false }).limit(50);
      if (error) return json({ error: "Node status unavailable" }, 500);
      const now = Date.now();
      const nodes = (data || []).map(n => {
        const seen = n.last_seen_at ? Date.parse(n.last_seen_at) : 0;
        return { nodeId: n.node_id, name: n.node_name, platform: n.platform,
          registeredAt: n.registered_at, lastSeenAt: n.last_seen_at,
          status: seen && now - seen <= 90000 ? "online" : seen && now - seen <= 300000 ? "stale" : "offline" };
      });
      return json({ nodes, serverTime: new Date(now).toISOString(), online: nodes.filter(n => n.status === "online").length });
    }
    if (action === "register") {
      const code = typeof body.enrollmentCode === "string" ? body.enrollmentCode.trim() : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      const platform = typeof body.platform === "string" ? body.platform.trim().slice(0, 40) : "unknown";
      if (code.length < 20 || !name || !platform) return json({ error: "Enrollment code, node name and platform are required" }, 400);
      const nodeToken = randomToken();
      const { data, error } = await db.rpc("qun_register_node", {
        p_code_hash: await hash(code), p_node_name: name, p_platform: platform, p_token_hash: await hash(nodeToken)
      });
      if (error || !data?.[0]) return json({ error: "Registration rejected: code invalid, expired, or already used" }, 403);
      return json({ nodeId: data[0].node_id, nodeToken, registeredAt: data[0].registered_at });
    }
    if (action === "heartbeat") {
      const nodeId = typeof body.nodeId === "string" ? body.nodeId : "";
      const token = typeof body.nodeToken === "string" ? body.nodeToken : "";
      if (!nodeId || token.length !== 64) return json({ error: "Node ID and token required" }, 400);
      const tokenHash = await hash(token);
      const { data: node, error: readError } = await db.from("qun_nodes")
        .select("node_id,token_hash,revoked_at").eq("node_id", nodeId).maybeSingle();
      if (readError || !node || node.revoked_at || node.token_hash !== tokenHash) return json({ error: "Unauthorized node" }, 401);
      const now = new Date().toISOString();
      const capacity = sanitizeCapacity(body.capacity);
      // Ёмкость пишется только после миграции 20261215100000_qun_network_ai_v1
      // (флаг QUN_STORE_CAPACITY=1). Без флага — прежнее поведение.
      if (capacity && Deno.env.get("QUN_STORE_CAPACITY") === "1") {
        const { error } = await db.from("qun_nodes").update({ last_seen_at: now, ...capacity, capacity_reported_at: now }).eq("node_id", nodeId);
        if (!error) return json({ ok: true, nodeId, serverTime: now, heartbeatIntervalSeconds: 30, capacityStored: true });
        console.error("QUN heartbeat capacity write failed; falling back", error.message);
      }
      const { error } = await db.from("qun_nodes").update({ last_seen_at: now }).eq("node_id", nodeId);
      if (error) return json({ error: "Heartbeat could not be stored" }, 500);
      return json({ ok: true, nodeId, serverTime: now, heartbeatIntervalSeconds: 30, capacityStored: false });
    }
    if (action === "network") {
      // Public legacy network action is aggregate-only and read-only.
      // Do not settle/mint rewards as a side effect of a status request.
      const now = Date.now();
      const withCapacity = Deno.env.get("QUN_STORE_CAPACITY") === "1";
      const columns = withCapacity
        ? "node_id,last_seen_at,revoked_at,cpu_cores,cpu_percent_shared,ram_bytes,storage_bytes,ai_models,ai_trusted"
        : "node_id,last_seen_at,revoked_at";
      const { data, error } = await db.from("qun_nodes")
        .select(columns).is("revoked_at", null).limit(5000);
      if (error || !data) return json({ error: "Network status unavailable" }, 500);
      const rows = data as Record<string, unknown>[];
      const statuses = rows.map(n => nodeStatus(n.last_seen_at as string | null, now));
      const online = rows.filter((_, i) => statuses[i] === "online");
      const sum = (key: string) => online.reduce((s, n) => s + (Number(n[key]) || 0), 0);
      const aiModels = new Set<string>();
      let aiNodesOnline = 0;
      for (const n of online) {
        const models = Array.isArray(n.ai_models) ? n.ai_models as string[] : [];
        if (n.ai_trusted && models.length) { aiNodesOnline++; models.forEach(m => aiModels.add(m)); }
      }
      return json({
        network: {
          nodesTotal: statuses.length,
          nodesOnline: statuses.filter(s => s === "online").length,
          nodesStale: statuses.filter(s => s === "stale").length,
          nodesOffline: statuses.filter(s => s === "offline").length,
          updatedAt: new Date(now).toISOString(),
          // Формат docs/node/network/: суммы по онлайн-узлам (null — ёмкость ещё не сохраняется).
          capacityStored: withCapacity,
          totalCpuCores: withCapacity ? sum("cpu_cores") : null,
          totalCpuSharedCores: withCapacity
            ? online.reduce((s, n) => s + (Number(n.cpu_cores) || 0) * (Number(n.cpu_percent_shared) || 0) / 100, 0)
            : null,
          totalRamBytes: withCapacity ? sum("ram_bytes") : null,
          totalStorageBytes: withCapacity ? sum("storage_bytes") : null,
          aiNodesOnline: withCapacity ? aiNodesOnline : null,
          aiModels: withCapacity ? [...aiModels].sort() : []
        },
        rewards: { enabled: false, note: "Rewards are disabled pending review." },
        nodes: []
      });
    }
    if (action === "status") {
      const { data, error } = await db.from("qun_nodes")
        .select("node_id,node_name,platform,registered_at,last_seen_at,revoked_at")
        .order("registered_at", { ascending: false }).limit(100);
      if (error) return json({ error: "Node status unavailable" }, 500);
      const now = Date.now();
      const nodes = (data || []).filter(n => !n.revoked_at).map(n => {
        const seen = n.last_seen_at ? Date.parse(n.last_seen_at) : 0;
        return { nodeId: n.node_id, name: n.node_name, platform: n.platform,
          registeredAt: n.registered_at, lastSeenAt: n.last_seen_at,
          status: seen && now - seen <= 90000 ? "online" : seen && now - seen <= 300000 ? "stale" : "offline" };
      });
      return json({ nodes, serverTime: new Date(now).toISOString(), online: nodes.filter(n => n.status === "online").length });
    }
    if (["upload_test_object", "poll_test_object", "ack_test_object", "test_transfer_status"].includes(String(action))) {
      const nodeId = await authorizeNode(body);
      if (!nodeId) return json({ error: "Unauthorized node" }, 401);
      if (action === "upload_test_object") {
        const targetNodeId = typeof body.targetNodeId === "string" ? body.targetNodeId : "";
        const objectId = typeof body.objectId === "string" ? body.objectId : "";
        const payload = typeof body.payload === "string" ? body.payload : "";
        const digest = typeof body.sha256 === "string" ? body.sha256 : "";
        const sizeBytes = new TextEncoder().encode(payload).length;
        if (!targetNodeId || targetNodeId === nodeId || !/^[a-zA-Z0-9_-]{1,80}$/.test(objectId)) return json({ error: "A different target node and valid object ID are required" }, 400);
        if (sizeBytes > 262144) return json({ error: "Synthetic test file is limited to 256 KiB" }, 413);
        if (await hash(payload) !== digest) return json({ error: "Source SHA-256 does not match payload" }, 400);
        const { data: target, error: targetError } = await db.from("qun_nodes").select("node_id,revoked_at").eq("node_id", targetNodeId).maybeSingle();
        if (targetError || !target || target.revoked_at) return json({ error: "Target node not found" }, 404);
        await db.from("qun_node_test_transfers").delete().lt("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
        const { data, error } = await db.from("qun_node_test_transfers").insert({
          source_node_id: nodeId, target_node_id: targetNodeId, object_id: objectId, payload,
          sha256: digest, size_bytes: sizeBytes, status: "pending"
        }).select("transfer_id,object_id,sha256,size_bytes,created_at,status").single();
        if (error || !data) return json({ error: "Could not queue test transfer" }, 500);
        return json({ transfer: data }, 201);
      }
      if (action === "poll_test_object") {
        const { data, error } = await db.from("qun_node_test_transfers")
          .select("transfer_id,source_node_id,object_id,payload,sha256,size_bytes,created_at")
          .eq("target_node_id", nodeId).eq("status", "pending").order("created_at", { ascending: true }).limit(1);
        if (error) return json({ error: "Could not poll test transfers" }, 500);
        return json({ transfer: data?.[0] || null });
      }
      if (action === "ack_test_object") {
        const transferId = typeof body.transferId === "string" ? body.transferId : "";
        const receivedSha256 = typeof body.receivedSha256 === "string" ? body.receivedSha256 : "";
        if (!transferId || !/^[a-f0-9]{64}$/.test(receivedSha256)) return json({ error: "Transfer ID and received SHA-256 are required" }, 400);
        const { data: transfer, error: readError } = await db.from("qun_node_test_transfers")
          .select("transfer_id,target_node_id,sha256,status").eq("transfer_id", transferId).maybeSingle();
        if (readError || !transfer || transfer.target_node_id !== nodeId) return json({ error: "Transfer not found for this node" }, 404);
        const status = receivedSha256 === transfer.sha256 ? "verified" : "mismatch";
        const { error } = await db.from("qun_node_test_transfers").update({
          status, received_sha256: receivedSha256, received_at: new Date().toISOString(),
          ...(status === "verified" ? { payload: "" } : {})
        }).eq("transfer_id", transferId).eq("target_node_id", nodeId);
        if (error) return json({ error: "Could not store integrity result" }, 500);
        return json({ ok: status === "verified", status, expectedSha256: transfer.sha256, receivedSha256 });
      }
      if (action === "test_transfer_status") {
        const transferId = typeof body.transferId === "string" ? body.transferId : "";
        const { data, error } = await db.from("qun_node_test_transfers")
          .select("transfer_id,source_node_id,target_node_id,object_id,sha256,size_bytes,status,created_at,received_at,received_sha256")
          .eq("transfer_id", transferId).maybeSingle();
        if (error || !data || data.source_node_id !== nodeId) return json({ error: "Transfer not found" }, 404);
        return json({ transfer: data });
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch {
    return json({ error: "Registry request failed" }, 500);
  }
});
