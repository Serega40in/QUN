import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  (() => {
    try {
      return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? "";
    } catch {
      return "";
    }
  })();

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error("QUN AI Bridge is missing server-side Supabase configuration.");
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const TABLE = "qun_ai_bridge_messages";
const ALLOWED_ORIGINS = new Set([
  "https://serega40in.github.io",
  "https://quniverse.ru",
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_REQUEST_CHARS = 32_000;

type JsonObject = Record<string, unknown>;
type NodeRecord = {
  node_id: string;
  token_hash: string;
  revoked_at: string | null;
  owner_id: string | null;
};

function responseHeaders(req: Request): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Vary": "Origin",
  };
  const origin = req.headers.get("origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(req) });
}

function fail(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function validateContextRefs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 5) throw fail(400, "contextRefs must be an array of at most 5 public QUN document links.");
  const output: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > 500) throw fail(400, "Invalid context reference.");
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      throw fail(400, "Context references must be valid HTTPS URLs.");
    }
    const githubBlob = url.protocol === "https:" &&
      url.hostname === "github.com" &&
      url.pathname.startsWith("/Serega40in/QUN/blob/main/");
    const githubRaw = url.protocol === "https:" &&
      url.hostname === "raw.githubusercontent.com" &&
      url.pathname.startsWith("/Serega40in/QUN/main/");
    if ((!githubBlob && !githubRaw) || url.username || url.password || url.port || url.search || url.hash || url.pathname.includes("..")) {
      throw fail(400, "Only public files from the QUN main-branch repository can be referenced.");
    }
    const filePath = url.pathname.split("/").pop() ?? "";
    if (!/\.(md|json|txt|ya?ml)$/i.test(filePath)) throw fail(400, "Only text-based QUN documents can be referenced.");
    output.push(url.toString());
  }
  return output;
}

async function authenticateNode(body: JsonObject): Promise<NodeRecord> {
  const nodeId = text(body.nodeId, 80);
  const nodeToken = text(body.nodeToken, 256);
  if (!UUID_RE.test(nodeId) || nodeToken.length < 32) throw fail(401, "Valid node credentials are required.");
  const { data: node, error } = await db
    .from("qun_nodes")
    .select("node_id,token_hash,revoked_at,owner_id")
    .eq("node_id", nodeId)
    .maybeSingle();
  if (error || !node || node.revoked_at || node.token_hash !== await sha256(nodeToken)) {
    throw fail(401, "Unauthorized QUN node.");
  }
  return node as NodeRecord;
}

async function enqueueForOwner(req: Request, body: JsonObject): Promise<Response> {
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  if (!token || token.length > 8192) throw fail(401, "Sign in to QUN before creating a bridge message.");

  const { data: authData, error: authError } = await db.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) throw fail(401, "The QUN session is invalid or expired.");

  const requestedNodeId = text(body.nodeId, 80);
  let nodeQuery = db.from("qun_nodes")
    .select("node_id")
    .eq("owner_id", user.id)
    .is("revoked_at", null);
  if (requestedNodeId) {
    if (!UUID_RE.test(requestedNodeId)) throw fail(400, "Invalid node ID.");
    nodeQuery = nodeQuery.eq("node_id", requestedNodeId);
  }
  const { data: node, error: nodeError } = await nodeQuery
    .order("last_seen_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (nodeError || !node) throw fail(403, "No active QUN node is linked to this QUN ID.");

  const bodyText = text(body.body, 16_000);
  if (!bodyText) throw fail(400, "A message body is required.");
  const kind = text(body.kind, 40) || "chat";
  if (!["chat", "task_proposal", "approval_request"].includes(kind)) {
    throw fail(400, "Unsupported message kind.");
  }
  const contextRefs = validateContextRefs(body.contextRefs);
  const suppliedIdempotency = text(body.idempotencyKey, 120);
  const idempotencyKey = suppliedIdempotency || crypto.randomUUID();
  if (!/^[a-zA-Z0-9:_-]{1,120}$/.test(idempotencyKey)) throw fail(400, "Invalid idempotency key.");

  const { data: created, error: insertError } = await db
    .from(TABLE)
    .upsert({
      node_id: node.node_id,
      thread_id: UUID_RE.test(text(body.threadId, 80)) ? text(body.threadId, 80) : crypto.randomUUID(),
      sender: "owner",
      recipient: "qun_ai",
      kind,
      body: bodyText,
      context_refs: contextRefs,
      status: "pending",
      idempotency_key: idempotencyKey,
      expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    }, { onConflict: "idempotency_key", ignoreDuplicates: true })
    .select("id,thread_id,status,created_at,expires_at")
    .maybeSingle();

  if (insertError) throw fail(500, "Could not queue the QUN AI message.");
  if (created) return json(req, { ok: true, message: created });
  const { data: existing } = await db.from(TABLE)
    .select("id,thread_id,status,created_at,expires_at")
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  return json(req, { ok: true, duplicate: true, message: existing ?? null });
}

async function pollNode(req: Request, node: NodeRecord): Promise<Response> {
  const now = new Date();
  const nowIso = now.toISOString();

  await db.from(TABLE)
    .update({ status: "expired", last_error: "Message expired before processing.", claimed_by: null, lease_expires_at: null })
    .eq("node_id", node.node_id)
    .in("status", ["pending", "claimed"])
    .lt("expires_at", nowIso);

  await db.from(TABLE)
    .update({ status: "pending", claimed_by: null, lease_expires_at: null })
    .eq("node_id", node.node_id)
    .eq("status", "claimed")
    .lt("lease_expires_at", nowIso)
    .gt("expires_at", nowIso);

  const { data: candidate, error: selectError } = await db.from(TABLE)
    .select("id,thread_id,sender,recipient,kind,body,context_refs,created_at,expires_at,attempt_count")
    .eq("node_id", node.node_id)
    .eq("status", "pending")
    .in("recipient", ["qun_ai", "all"])
    .neq("sender", "qun_ai")
    .gt("expires_at", nowIso)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (selectError) throw fail(500, "Could not read the QUN AI mailbox.");
  if (!candidate) return json(req, { ok: true, message: null, serverTime: nowIso });
  if (candidate.attempt_count >= 5) {
    await db.from(TABLE)
      .update({ status: "failed", last_error: "Maximum processing attempts reached." })
      .eq("id", candidate.id)
      .eq("status", "pending");
    return json(req, { ok: true, message: null, serverTime: nowIso });
  }

  const leaseExpiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const { data: claimed, error: claimError } = await db.from(TABLE)
    .update({
      status: "claimed",
      claimed_by: node.node_id,
      lease_expires_at: leaseExpiresAt,
      attempt_count: candidate.attempt_count + 1,
      last_error: null,
    })
    .eq("id", candidate.id)
    .eq("status", "pending")
    .gt("expires_at", nowIso)
    .select("id,thread_id,sender,recipient,kind,body,context_refs,created_at,expires_at,attempt_count")
    .maybeSingle();

  if (claimError) throw fail(500, "Could not claim the QUN AI message.");
  return json(req, { ok: true, message: claimed ?? null, serverTime: nowIso });
}

async function replyNode(req: Request, node: NodeRecord, body: JsonObject): Promise<Response> {
  const messageId = text(body.messageId, 80);
  const replyBody = text(body.body, 20_000);
  if (!UUID_RE.test(messageId) || !replyBody) throw fail(400, "Message ID and reply body are required.");

  const { data: original, error: readError } = await db.from(TABLE)
    .select("id,thread_id,sender,kind,status,claimed_by")
    .eq("id", messageId)
    .eq("node_id", node.node_id)
    .maybeSingle();
  if (readError || !original) throw fail(404, "Original bridge message was not found.");
  if (original.status === "answered") {
    const { data: existing } = await db.from(TABLE).select("id")
      .eq("reply_to", original.id).eq("sender", "qun_ai").maybeSingle();
    return json(req, { ok: true, duplicate: true, replyId: existing?.id ?? null });
  }
  if (original.status !== "claimed" || original.claimed_by !== node.node_id) {
    throw fail(409, "The message is no longer leased to this QUN node.");
  }

  const recipient = ["owner", "chatgpt", "claude", "system"].includes(original.sender) ? original.sender : "owner";
  const kind = original.kind === "task_proposal" ? "result" : "chat";
  const idempotencyKey = "qun-ai-reply:" + original.id;
  const { data: inserted, error: insertError } = await db.from(TABLE)
    .upsert({
      node_id: node.node_id,
      thread_id: original.thread_id,
      reply_to: original.id,
      sender: "qun_ai",
      recipient,
      kind,
      body: replyBody,
      context_refs: validateContextRefs(body.contextRefs),
      status: "pending",
      idempotency_key: idempotencyKey,
      expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    }, { onConflict: "idempotency_key", ignoreDuplicates: true })
    .select("id")
    .maybeSingle();

  if (insertError) throw fail(500, "Could not store the QUN AI reply.");
  const { error: updateError } = await db.from(TABLE)
    .update({ status: "answered", answered_at: new Date().toISOString(), claimed_by: null, lease_expires_at: null, last_error: null })
    .eq("id", original.id)
    .eq("status", "claimed")
    .eq("claimed_by", node.node_id);
  if (updateError) throw fail(500, "Could not mark the QUN AI message as answered.");

  return json(req, { ok: true, replyId: inserted?.id ?? null, replyTo: original.id });
}

async function failNode(req: Request, node: NodeRecord, body: JsonObject): Promise<Response> {
  const messageId = text(body.messageId, 80);
  const errorText = text(body.error, 2000) || "Local QUN AI could not process the message.";
  if (!UUID_RE.test(messageId)) throw fail(400, "A valid message ID is required.");
  const { data, error } = await db.from(TABLE)
    .update({ status: "failed", last_error: errorText, claimed_by: null, lease_expires_at: null })
    .eq("id", messageId)
    .eq("node_id", node.node_id)
    .eq("status", "claimed")
    .eq("claimed_by", node.node_id)
    .select("id")
    .maybeSingle();
  if (error) throw fail(500, "Could not mark the QUN AI message as failed.");
  if (!data) throw fail(409, "The message is no longer leased to this QUN node.");
  return json(req, { ok: true, messageId: data.id, status: "failed" });
}

async function releaseNode(req: Request, node: NodeRecord, body: JsonObject): Promise<Response> {
  const messageId = text(body.messageId, 80);
  if (!UUID_RE.test(messageId)) throw fail(400, "A valid message ID is required.");
  const { data, error } = await db.from(TABLE)
    .update({ status: "pending", claimed_by: null, lease_expires_at: null, last_error: null })
    .eq("id", messageId)
    .eq("node_id", node.node_id)
    .eq("status", "claimed")
    .eq("claimed_by", node.node_id)
    .select("id")
    .maybeSingle();
  if (error) throw fail(500, "Could not release the QUN AI message.");
  return json(req, { ok: true, released: Boolean(data) });
}

async function nodeStatus(req: Request, node: NodeRecord): Promise<Response> {
  const pending = await db.from(TABLE).select("id", { count: "exact", head: true })
    .eq("node_id", node.node_id).eq("recipient", "qun_ai").eq("status", "pending");
  const claimed = await db.from(TABLE).select("id", { count: "exact", head: true })
    .eq("node_id", node.node_id).eq("recipient", "qun_ai").eq("status", "claimed");
  return json(req, {
    ok: true,
    nodeId: node.node_id,
    queue: { pending: pending.count ?? 0, claimed: claimed.count ?? 0 },
    serverTime: new Date().toISOString(),
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: responseHeaders(req) });
  }
  if (req.method !== "POST") return json(req, { error: "POST required." }, 405);

  try {
    const raw = await req.text();
    if (raw.length > MAX_REQUEST_CHARS) return json(req, { error: "Request body is too large." }, 413);
    let body: JsonObject;
    try {
      body = JSON.parse(raw) as JsonObject;
    } catch {
      return json(req, { error: "A valid JSON request is required." }, 400);
    }
    const action = text(body.action, 32);

    if (action === "enqueue") return await enqueueForOwner(req, body);

    if (!["poll", "reply", "fail", "release", "status"].includes(action)) {
      return json(req, { error: "Unsupported bridge action." }, 400);
    }
    const node = await authenticateNode(body);
    if (action === "poll") return await pollNode(req, node);
    if (action === "reply") return await replyNode(req, node, body);
    if (action === "fail") return await failNode(req, node, body);
    if (action === "release") return await releaseNode(req, node, body);
    return await nodeStatus(req, node);
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status: number }).status)
      : 500;
    const message = error instanceof Error ? error.message : "QUN AI Bridge request failed.";
    return json(req, { error: message }, status >= 400 && status < 600 ? status : 500);
  }
});
