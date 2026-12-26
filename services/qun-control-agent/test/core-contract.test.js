import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../supabase/functions/qun-agent-core/index.ts", import.meta.url), "utf8");

test("Windows system capabilities are present in the owner-bound Core action allowlist", () => {
  const match = source.match(/const ALLOWED_ACTIONS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(match, "ALLOWED_ACTIONS should exist");
  assert.match(match[1], /"system\.get_info"/);
  assert.match(match[1], /"system\.list_processes"/);
  assert.match(source, /device\.capabilities\.includes\(action\)/);
  assert.match(source, /device\.capabilities\.includes\(candidate\.action\)/);
});

test("legacy shared-key agent remains browser-only", () => {
  const capabilities = source.match(/const ALLOWED_CAPABILITIES = new Set\(\[([\s\S]*?)\]\);/);
  const legacyActions = source.match(/const ALLOWED_AGENT_ACTIONS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(capabilities);
  assert.ok(legacyActions);
  assert.doesNotMatch(capabilities[1], /system\./);
  assert.doesNotMatch(legacyActions[1], /system\./);
  assert.match(source, /ALLOWED_AGENT_ACTIONS\.has\(candidate\.action\)/);
});

test("Windows pairing grants only the two read-only system capabilities", () => {
  assert.match(source, /platform === "windows"\s*\?\s*\["system\.get_info", "system\.list_processes"\]/);
  assert.match(source, /"windows" && platform !== "browser" && platform !== "android"/);
  assert.match(source, /!\["browser", "android", "windows"\]\.includes\(device\.platform\)/);
});

test("Core exposes distinct system inventory MCP tools", () => {
  assert.match(source, /"qun_system_get_info"/);
  assert.match(source, /"qun_system_list_processes"/);
  assert.match(source, /function validateSystemActionArgs/);
});
