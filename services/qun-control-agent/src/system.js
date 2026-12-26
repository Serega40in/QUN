import os from "node:os";
import { execFile } from "node:child_process";
import path from "node:path";

const PROCESS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$items = @(Get-Process -ErrorAction SilentlyContinue | Sort-Object -Property CPU -Descending | Select-Object -First 100)",
  "$result = @($items | ForEach-Object {",
  "  [pscustomobject]@{",
  "    name = [string]$_.ProcessName",
  "    pid = [int]$_.Id",
  "    memoryBytes = [int64]$_.WorkingSet64",
  "    cpuSeconds = if ($null -ne $_.CPU) { [math]::Round([double]$_.CPU, 2) } else { $null }",
  "  }",
  "})",
  "ConvertTo-Json -InputObject $result -Depth 3 -Compress"
].join("\r\n");

function execFileAsync(file, args, options, execFileImpl = execFile) {
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, options, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message || "PowerShell failed").slice(0, 500);
        reject(new Error("Could not read the process list: " + detail));
        return;
      }
      resolve(String(stdout ?? ""));
    });
  });
}

function getPowerShellPath(env = process.env) {
  const root = env.SystemRoot || env.WINDIR || "C:\\Windows";
  return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function getSystemInfo({ osImpl = os, processImpl = process, now = Date.now } = {}) {
  const cpus = osImpl.cpus();
  return {
    platform: processImpl.platform,
    hostname: osImpl.hostname(),
    osType: osImpl.type(),
    osRelease: osImpl.release(),
    architecture: osImpl.arch(),
    cpu: {
      model: cpus[0]?.model ?? "unknown",
      logicalCores: cpus.length,
    },
    memory: {
      totalBytes: osImpl.totalmem(),
      freeBytes: osImpl.freemem(),
    },
    uptimeSeconds: Math.floor(osImpl.uptime()),
    collectedAt: new Date(now()).toISOString(),
    runtime: {
      node: processImpl.version,
    },
  };
}

export async function listProcesses({
  platform = process.platform,
  env = process.env,
  execFileImpl = execFile,
  limit = 100,
} = {}) {
  if (platform !== "win32") throw new Error("system.list_processes is currently supported on Windows only.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError("limit must be an integer from 1 to 100.");

  // The script is a fixed constant. No model/user-controlled text is interpolated into PowerShell.
  const script = PROCESS_SCRIPT.replace("-First 100", "-First " + limit);
  const stdout = await execFileAsync(
    getPowerShellPath(env),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 8_000, maxBuffer: 128 * 1024, encoding: "utf8" },
    execFileImpl,
  );

  if (Buffer.byteLength(stdout, "utf8") > 128 * 1024) throw new RangeError("Process list output is too large.");
  let parsed;
  try { parsed = JSON.parse(stdout.trim() || "[]"); }
  catch { throw new Error("Windows returned an invalid process list."); }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.slice(0, limit).map((item) => ({
    name: String(item.name ?? "unknown").slice(0, 120),
    pid: Number.isInteger(Number(item.pid)) ? Number(item.pid) : null,
    memoryBytes: Number.isFinite(Number(item.memoryBytes)) ? Number(item.memoryBytes) : null,
    cpuSeconds: item.cpuSeconds === null || item.cpuSeconds === undefined ? null : Number(item.cpuSeconds),
  }));
}

export async function executeReadOnlyAction(action, args = {}, deps = {}) {
  switch (action) {
    case "system.get_info":
      return getSystemInfo(deps);
    case "system.list_processes":
      return { processes: await listProcesses({ ...deps, limit: args.limit ?? 100 }) };
    default:
      throw new TypeError("Unsupported read-only system action.");
  }
}
