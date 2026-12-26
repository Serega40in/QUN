import test from "node:test";
import assert from "node:assert/strict";
import { runAgentWorker } from "../src/worker.js";

const command = {
  command_id: "8a4c10a6-6b69-4f4d-8bc0-8d7c8b7f4df0",
  device_id: "cntrs-test-01",
  action: "system.get_info",
  args: {},
};

test("worker heartbeats, claims, executes and reports one read-only command", async () => {
  const calls = [];
  const controller = new AbortController();
  const client = {
    deviceId: command.device_id,
    heartbeat: async (info) => { calls.push(["heartbeat", info]); return { ok: true }; },
    peek: async () => { calls.push(["peek"]); return { command }; },
    claim: async (commandId) => { calls.push(["claim", commandId]); return { command }; },
    result: async (payload) => { calls.push(["result", payload]); controller.abort(); return { ok: true }; },
  };
  const result = await runAgentWorker({
    client,
    name: "CNTRS test",
    version: "0.1.0",
    platform: "win32",
    signal: controller.signal,
    executeAction: async () => ({ hostname: "TEST-PC" }),
    sleep: async () => {},
  });
  assert.deepEqual(result, { stopped: true });
  assert.equal(calls[0][0], "heartbeat");
  assert.equal(calls[1][0], "peek");
  assert.deepEqual(calls[2], ["claim", command.command_id]);
  assert.deepEqual(calls[3], ["result", {
    commandId: command.command_id,
    status: "succeeded",
    result: { hostname: "TEST-PC" },
  }]);
});

test("worker refuses non-Windows execution", async () => {
  await assert.rejects(() => runAgentWorker({
    client: {}, name: "test", platform: "linux",
  }), /only run on Windows/);
});
