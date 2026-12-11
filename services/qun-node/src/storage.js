import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm, stat, readdir } from "node:fs/promises";
import path from "node:path";

const SAFE_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_OBJECT_BYTES = 1024 * 1024;

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export class LocalStorage {
  constructor(rootDir, { maxObjectBytes = MAX_OBJECT_BYTES, maxTotalBytes = Infinity } = {}) {
    this.rootDir = path.resolve(rootDir);
    this.objectsDir = path.join(this.rootDir, "objects");
    this.manifestsDir = path.join(this.rootDir, "manifests");
    this.maxObjectBytes = maxObjectBytes;
    // Total on-disk quota the owner has allowed this node to contribute.
    this.maxTotalBytes = maxTotalBytes > 0 ? maxTotalBytes : Infinity;
    this.usedBytes = 0;
  }

  async init() {
    await mkdir(this.objectsDir, { recursive: true });
    await mkdir(this.manifestsDir, { recursive: true });
    // Rebuild the live usage counter from whatever already exists on disk.
    this.usedBytes = 0;
    for (const name of await readdir(this.objectsDir)) {
      try {
        const info = await stat(path.join(this.objectsDir, name));
        if (info.isFile()) this.usedBytes += info.size;
      } catch {
        // Ignore entries that vanish between listing and stat.
      }
    }
  }

  validateId(id) {
    if (typeof id !== "string" || !SAFE_ID.test(id)) {
      throw Object.assign(new Error("Invalid object id"), { statusCode: 400 });
    }
  }

  objectPath(id) {
    this.validateId(id);
    return path.join(this.objectsDir, id + ".bin");
  }

  manifestPath(id) {
    this.validateId(id);
    return path.join(this.manifestsDir, id + ".json");
  }

  async put(data, id = randomUUID()) {
    this.validateId(id);
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    if (buffer.length > this.maxObjectBytes) {
      throw Object.assign(new Error("Object exceeds configured size limit"), { statusCode: 413 });
    }
    if (this.usedBytes + buffer.length > this.maxTotalBytes) {
      throw Object.assign(new Error("Storage quota exceeded for this node"), { statusCode: 507 });
    }

    const digest = sha256(buffer);
    const objectPath = this.objectPath(id);
    const manifestPath = this.manifestPath(id);
    const tempObject = objectPath + "." + randomUUID() + ".tmp";
    const tempManifest = manifestPath + "." + randomUUID() + ".tmp";
    const manifest = {
      schemaVersion: 1,
      objectId: id,
      sha256: digest,
      sizeBytes: buffer.length,
      createdAt: new Date().toISOString(),
      mode: "local-test-only"
    };

    try {
      await writeFile(tempObject, buffer, { flag: "wx", mode: 0o600 });
      await rename(tempObject, objectPath);
      await writeFile(tempManifest, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await rename(tempManifest, manifestPath);
    } catch (error) {
      await rm(tempObject, { force: true }).catch(() => {});
      await rm(tempManifest, { force: true }).catch(() => {});
      throw error;
    }

    this.usedBytes += buffer.length;
    return manifest;
  }

  async get(id) {
    const data = await readFile(this.objectPath(id));
    return { data, sha256: sha256(data) };
  }

  async readManifest(id) {
    return JSON.parse(await readFile(this.manifestPath(id), "utf8"));
  }

  async verify(id) {
    const [manifest, data] = await Promise.all([
      this.readManifest(id),
      readFile(this.objectPath(id))
    ]);
    const actual = sha256(data);
    return {
      objectId: id,
      valid: actual === manifest.sha256 && data.length === manifest.sizeBytes,
      expectedSha256: manifest.sha256,
      actualSha256: actual,
      expectedSizeBytes: manifest.sizeBytes,
      actualSizeBytes: data.length
    };
  }

  async listManifests() {
    const items = [];
    for (const name of await readdir(this.manifestsDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const manifest = JSON.parse(await readFile(path.join(this.manifestsDir, name), "utf8"));
        if (manifest && typeof manifest.objectId === "string" && SAFE_ID.test(manifest.objectId)) items.push(manifest);
      } catch {
        // Do not advertise malformed manifests.
      }
    }
    return items;
  }

  async stats() {
    let objectCount = 0;
    let bytes = 0;
    const { readdir } = await import("node:fs/promises");
    for (const name of await readdir(this.objectsDir)) {
      const info = await stat(path.join(this.objectsDir, name));
      if (info.isFile()) {
        objectCount++;
        bytes += info.size;
      }
    }
    const quotaBytes = Number.isFinite(this.maxTotalBytes) ? this.maxTotalBytes : null;
    return {
      objectCount,
      storedBytes: bytes,
      maxObjectBytes: this.maxObjectBytes,
      quotaBytes,
      freeQuotaBytes: quotaBytes === null ? null : Math.max(0, quotaBytes - bytes),
      quotaUsedPercent: quotaBytes ? Math.min(100, Math.round((bytes / quotaBytes) * 100)) : null
    };
  }
}
