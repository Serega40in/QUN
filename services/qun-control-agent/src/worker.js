import { executeClaimedCommand } from "./agent.js";

const HEARTBEAT_INTERVAL_MS = 10_000;
const POLL_INTERVAL_MS = 1_500;
const MAX_BACKOFF_MS = 30_000;

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let timer;
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function isAborted(signal) {
  return Boolean(signal?.aborted);
}

/**
 * Run the outbound-only PULT worker. The caller supplies a securely configured
 * PultClient; this module never reads tokens from files or logs credentials.
 */
export async function runAgentWorker({
  client,
  name,
  version = "0.1.0",
  platform = process.platform,
  signal,
  executeAction,
  audit = () => {},
  sleep = defaultSleep,
  now = Date.now,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
  maxBackoffMs = MAX_BACKOFF_MS,
}) {
  if (platform !== "win32") throw new Error("QUN Control Windows worker can only run on Windows.");
  if (!client || typeof client.heartbeat !== "function" || typeof client.peek !== "function" ||
      typeof client.claim !== "function" || typeof client.result !== "function") {
    throw new TypeError("A configured PULT client is required.");
  }

  let heartbeatDueAt = 0;
  let backoffMs = 1_000;
  audit({ event: "agent.started", deviceId: client.deviceId, at: new Date(now()).toISOString() });

  while (!isAborted(signal)) {
    try {
      if (now() >= heartbeatDueAt) {
        await client.heartbeat({ name, version });
        heartbeatDueAt = now() + heartbeatIntervalMs;
        audit({ event: "agent.heartbeat", deviceId: client.deviceId, at: new Date(now()).toISOString() });
      }

      const peeked = await client.peek();
      const command = peeked?.command;
      if (!command) {
        await sleep(pollIntervalMs, signal);
        continue;
      }

      const claimed = await client.claim(command.command_id);
      if (!claimed?.command) {
        audit({ event: "agent.claim_skipped", commandId: command.command_id, at: new Date(now()).toISOString() });
        await sleep(pollIntervalMs, signal);
        continue;
      }

      const claimedCommand = claimed.command;
      let outcome;
      try {
        if (claimedCommand.device_id !== client.deviceId || claimedCommand.command_id !== command.command_id) {
          throw new Error("Claim response does not match the requested device command.");
        }
        outcome = await executeClaimedCommand(claimedCommand, { executeAction, audit });
      } catch (error) {
        outcome = {
          commandId: command.command_id,
          status: "failed",
          error: String(error?.message ?? error).slice(0, 1000),
        };
      }

      await client.result({
        commandId: outcome.commandId,
        status: outcome.status,
        ...(outcome.status === "succeeded" ? { result: outcome.result } : { error: outcome.error }),
      });
      heartbeatDueAt = now() + heartbeatIntervalMs;
      backoffMs = 1_000;
    } catch (error) {
      audit({
        event: "agent.connection_error",
        deviceId: client.deviceId,
        reason: String(error?.message ?? error).slice(0, 300),
        at: new Date(now()).toISOString(),
      });
      await sleep(backoffMs, signal);
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
    }
  }

  audit({ event: "agent.stopped", deviceId: client.deviceId, at: new Date(now()).toISOString() });
  return { stopped: true };
}
