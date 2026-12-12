import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}")["default"];
if (!SERVICE_KEY) throw new Error("Missing server-side Supabase key");
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, authorization, x-client-info, x-supabase-api-version",
  "Vary": "Origin"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=15, stale-while-revalidate=30", "X-Content-Type-Options": "nosniff" }
});
function statusOf(lastSeenAt: string | null, now: number) {
  const seen = lastSeenAt ? Date.parse(lastSeenAt) : 0;
  if (seen && now - seen <= 90_000) return "online";
  if (seen && now - seen <= 300_000) return "stale";
  return "offline";
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "GET") return json({ error: "GET required" }, 405);
  try {
    const { data, error } = await db.from("qun_nodes")
      .select("last_seen_at,cpu_cores,cpu_percent_shared,ram_bytes,storage_bytes,revoked_at")
      .is("revoked_at", null).limit(5000);
    if (error || !data) return json({ error: "Network status temporarily unavailable" }, 503);
    const now = Date.now();
    const nodes = data.map(n => ({
      status: statusOf(n.last_seen_at as string | null, now),
      cores: Math.min(100_000, Math.max(0, Number(n.cpu_cores) || 0)),
      sharedPercent: Math.min(100, Math.max(0, Number(n.cpu_percent_shared) || 0)),
      ramBytes: Math.max(0, Number(n.ram_bytes) || 0),
      storageBytes: Math.max(0, Number(n.storage_bytes) || 0)
    }));
    const online = nodes.filter(n => n.status === "online");
    return json({
      service: "QUN Network",
      status: "monitoring",
      privacy: "aggregate-only",
      nodesOnline: online.length,
      nodesStale: nodes.filter(n => n.status === "stale").length,
      nodesRegistered: nodes.length,
      sharedCpuCores: Math.round(online.reduce((sum, n) => sum + n.cores * n.sharedPercent / 100, 0) * 100) / 100,
      reportedRamBytes: online.reduce((sum, n) => sum + n.ramBytes, 0),
      reportedStorageBytes: online.reduce((sum, n) => sum + n.storageBytes, 0),
      updatedAt: new Date(now).toISOString()
    });
  } catch {
    return json({ error: "Network status temporarily unavailable" }, 503);
  }
});
