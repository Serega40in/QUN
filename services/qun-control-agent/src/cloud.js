const DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const TOKEN_RE = /^[a-f0-9]{64}$/i;
const MAX_RESPONSE_BYTES = 64 * 1024;

export class PultClient {
  constructor({ baseUrl, deviceId, deviceToken, fetchImpl = fetch, timeoutMs = 8_000 }) {
    let parsed;
    try { parsed = new URL(baseUrl); } catch { throw new TypeError("A valid QUN Agent Core URL is required."); }
    if (parsed.protocol !== "https:") throw new TypeError("QUN Agent Core must use HTTPS.");
    if (!DEVICE_ID_RE.test(deviceId)) throw new TypeError("Invalid QUN device ID.");
    if (!TOKEN_RE.test(deviceToken)) throw new TypeError("Invalid per-device token.");
    if (typeof fetchImpl !== "function") throw new TypeError("A Fetch-compatible transport is required.");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 30_000) throw new TypeError("Invalid request timeout.");

    this.baseUrl = parsed.toString().replace(/\/+$/, "");
    this.deviceId = deviceId;
    this.deviceToken = deviceToken;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(route, payload = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("QUN request timed out.")), this.timeoutMs);
    try {
      const response = await this.fetchImpl(this.baseUrl + "/pult/" + route, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + this.deviceToken,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify({ ...payload, deviceId: this.deviceId }),
        signal: controller.signal,
        redirect: "error",
      });
      const bodyText = await response.text();
      if (Buffer.byteLength(bodyText, "utf8") > MAX_RESPONSE_BYTES) throw new RangeError("QUN response exceeds the 64 KB limit.");
      let body;
      try { body = JSON.parse(bodyText || "{}"); }
      catch { throw new Error("QUN Agent Core returned invalid JSON."); }
      if (!response.ok) {
        const message = typeof body.error === "string" ? body.error : "QUN request failed with HTTP " + response.status;
        const error = new Error(message);
        error.status = response.status;
        throw error;
      }
      return body;
    } finally {
      clearTimeout(timeout);
    }
  }

  heartbeat({ name, version }) {
    return this.request("heartbeat", { name, version });
  }

  peek() {
    return this.request("peek");
  }

  claim(commandId) {
    return this.request("claim", { commandId });
  }

  result({ commandId, status, result, error }) {
    return this.request("result", { commandId, status, result, error });
  }

  disconnect() {
    return this.request("disconnect");
  }
}
