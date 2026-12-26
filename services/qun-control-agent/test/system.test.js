import test from "node:test";
import assert from "node:assert/strict";
import { getSystemInfo, listProcesses } from "../src/system.js";

const fakeOs = {
  hostname: () => "TEST-PC",
  type: () => "Windows_NT",
  release: () => "10.0.22631",
  arch: () => "x64",
  cpus: () => [{ model: "Test CPU" }, { model: "Test CPU" }],
  totalmem: () => 16_000,
  freemem: () => 4_000,
  uptime: () => 123.9,
};

test("system inventory contains bounded, non-secret host facts", () => {
  const info = getSystemInfo({
    osImpl: fakeOs,
    processImpl: { platform: "win32", version: "v24.0.0" },
    now: () => Date.UTC(2026, 11, 26),
  });
  assert.equal(info.hostname, "TEST-PC");
  assert.equal(info.cpu.logicalCores, 2);
  assert.equal(info.memory.totalBytes, 16_000);
  assert.equal(info.uptimeSeconds, 123);
  assert.equal("username" in info, false);
  assert.equal("environment" in info, false);
});

test("process inventory invokes only a fixed PowerShell script without shell expansion", async () => {
  let call;
  const result = await listProcesses({
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    limit: 2,
    execFileImpl: (file, args, options, callback) => {
      call = { file, args, options };
      callback(null, JSON.stringify([
        { name: "explorer", pid: 10, memoryBytes: 1000, cpuSeconds: 2 },
        { name: "chrome", pid: 20, memoryBytes: 2000, cpuSeconds: null },
      ]), "");
    },
  });
  assert.equal(call.file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.timeout, 8_000);
  assert.equal(call.options.shell, undefined);
  assert.equal(call.args.at(-1).includes("-First 2"), true);
  assert.equal(result.length, 2);
  assert.equal(result[0].name, "explorer");
  assert.equal("commandLine" in result[0], false);
});

test("process inventory refuses non-Windows platforms", async () => {
  await assert.rejects(() => listProcesses({ platform: "linux" }), /Windows only/);
});
