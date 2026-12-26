import test from "node:test";
import assert from "node:assert/strict";
import { PultClient } from "../src/cloud.js";

const config = {
  baseUrl: "https://example.supabase.co/functions/v1/qun-agent-core",
  deviceId: "cntrs-test-01",
  deviceToken: "a".repeat(64),
};

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
}

test("PULT client sends per-device bearer auth and a bounded JSON request", async () => {
  let request;
  const client = new PultClient({
    ...config,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response({ ok: true });
    },
  });
  const result = await client.heartbeat({ name: "CNTRS test", version: "0.1.0" });
  assert.equal(result.ok, true);
  assert.equal(request.url, config.baseUrl + "/pult/heartbeat");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer " + config.deviceToken);
  assert.deepEqual(JSON.parse(request.options.body), { name: "CNTRS test", version: "0.1.0", deviceId: config.deviceId });
  assert.equal(request.options.redirect, "error");
});

test("PULT client rejects invalid endpoint, token and device IDs", () => {
  assert.throws(() => new PultClient({ ...config, baseUrl: "http://example.test" }), /HTTPS/);
  assert.throws(() => new PultClient({ ...config, deviceToken: "bad" }), /token/);
  assert.throws(() => new PultClient({ ...config, deviceId: "../other" }), /device ID/);
});

test("PULT client exposes only bounded server errors", async () => {
  const client = new PultClient({
    ...config,
    fetchImpl: async () => response({ error: "Revoked device" }, 401),
  });
  await assert.rejects(() => client.peek(), (error) => error.status === 401 && /Revoked device/.test(error.message));
});
