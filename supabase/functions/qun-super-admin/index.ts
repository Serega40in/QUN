import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}")["default"];
if (!SERVICE_KEY) throw new Error("Missing server-side Supabase key");
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const ALLOWED_ADMINS = new Set((Deno.env.get("QUN_SUPER_ADMIN_USER_IDS") || "").split(",").map(x => x.trim()).filter(Boolean));
const cors = {
  "Access-Control-Allow-Origin": "https://serega40in.github.io",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, authorization, x-client-info, x-supabase-api-version",
  "Vary": "Origin"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
});
function statusOf(lastSeenAt: string | null, now: number) {
  const seen = lastSeenAt ? Date.parse(lastSeenAt) : 0;
  if (seen && now - seen <= 90_000) return "online";
  if (seen && now - seen <= 300_000) return "stale";
  return "offline";
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);
  try {
    const origin = req.headers.get("Origin");
    if (origin && origin !== "https://serega40in.github.io") return json({ error: "Origin not allowed" }, 403);
    const bearer = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!bearer) return json({ error: "Sign-in required" }, 401);
    const { data: auth, error: authError } = await db.auth.getUser(bearer);
    const user = auth?.user;
    if (authError || !user) return json({ error: "Invalid session" }, 401);
    if (!ALLOWED_ADMINS.has(user.id)) return json({ error: "Super-admin access is not enabled for this account" }, 403);
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json({ error: "JSON body required" }, 400); }
    const action = body.action;
    if (action !== "overview" && action !== "nodes") return json({ error: "Unknown or unsupported admin action" }, 400);
    const { data, error } = await db.from("qun_nodes")
      .select("node_id,node_name,platform,registered_at,last_seen_at,cpu_cores,cpu_percent_shared,ram_bytes,storage_bytes,compute_completed,revoked_at")
      .order("registered_at", { ascending: false }).limit(500);
    if (error || !data) return json({ error: "Admin data unavailable" }, 503);
    const now = Date.now();
    const nodes = data.filter(n => !n.revoked_at).map(n => ({
      nodeId: n.node_id, name: n.node_name, platform: n.platform, registeredAt: n.registered_at,
      lastSeenAt: n.last_seen_at, status: statusOf(n.last_seen_at as string | null, now),
      cpuCores: Number(n.cpu_cores) || 0, cpuPercentShared: Number(n.cpu_percent_shared) || 0,
      ramBytes: Number(n.ram_bytes) || 0, storageBytes: Number(n.storage_bytes) || 0,
      computeCompleted: Number(n.compute_completed) || 0
    }));
    if (action === "nodes") return json({ nodes, serverTime: new Date(now).toISOString() });
    const online = nodes.filter(n => n.status === "online");
    return json({
      network: {
        nodesRegistered: nodes.length, nodesOnline: online.length,
        nodesStale: nodes.filter(n => n.status === "stale").length,
        nodesOffline: nodes.filter(n => n.status === "offline").length,
        sharedCpuCores: online.reduce((s, n) => s + n.cpuCores * n.cpuPercentShared / 100, 0),
        reportedRamBytes: online.reduce((s, n) => s + n.ramBytes, 0),
        reportedStorageBytes: online.reduce((s, n) => s + n.storageBytes, 0),
        computeCompleted: online.reduce((s, n) => s + n.computeCompleted, 0),
        updatedAt: new Date(now).toISOString()
      },
      nodes, access: { role: "super-admin", mode: "read-only-bootstrap" }
    });
  } catch {
    return json({ error: "Admin request failed" }, 500);
  }
});
