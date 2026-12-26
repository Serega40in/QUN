import test from "node:test";
import assert from "node:assert/strict";
import { actionPolicy, boundResult, validateCommand } from "../src/operations.js";

const base = {
  command_id: "8a4c10a6-6b69-4f4d-8bc0-8d7c8b7f4df0",
  device_id: "cntrs-test-01",
};

test("accepts the two explicitly allow-listed read-only actions", () => {
  assert.equal(validateCommand({ ...base, action: "system.get_info", args: {} }).action, "system.get_info");
  assert.deepEqual(validateCommand({ ...base, action: "system.list_processes", args: { limit: 25 } }).args, { limit: 25 });
});

test("rejects arbitrary shell, file writes and unknown actions", () => {
  for (const action of ["shell.exec", "terminal.run", "filesystem.write", "process.kill", "unknown"]) {
    assert.throws(() => validateCommand({ ...base, action, args: {} }), /Unsupported action/);
  }
});

test("rejects malformed command identity and unsafe arguments", () => {
  assert.throws(() => validateCommand({ ...base, command_id: "bad", action: "system.get_info", args: {} }), /command_id/);
  assert.throws(() => validateCommand({ ...base, action: "system.get_info", args: { path: "C:\\\\" } }), /does not accept arguments/);
  assert.throws(() => validateCommand({ ...base, action: "system.list_processes", args: { limit: 1000 } }), /limit/);
  assert.throws(() => validateCommand({ ...base, action: "system.list_processes", args: { filter: "powershell" } }), /Unsupported/);
});

test("bounds result serialization", () => {
  assert.deepEqual(boundResult({ ok: true }, 32), { ok: true });
  assert.throws(() => boundResult({ value: "x".repeat(128) }, 32), /output limit/);
  assert.equal(actionPolicy("system.get_info").permission, "system.read");
});
