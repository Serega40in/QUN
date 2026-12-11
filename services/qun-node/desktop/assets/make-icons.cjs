// Generates QUN Node tray/app icons as PNGs with zero external dependencies.
// Run: node assets/make-icons.cjs
const zlib = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// Deep-blue disc with an emerald/gold ring — the QUN mark, legible at 16px.
function render(size) {
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const rOuter = size * 0.46;
  const rRing = size * 0.34;
  const rInner = size * 0.26;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      let r = 0, g = 0, b = 0, a = 0;
      if (d <= rOuter) {
        a = 255;
        if (d >= rRing && d <= rRing + Math.max(1.4, size * 0.07)) {
          r = 232; g = 193; b = 112;              // gold ring
        } else if (d <= rInner) {
          r = 46; g = 196; b = 140;               // emerald core
        } else {
          r = 10; g = 37; b = 64;                 // deep blue field
        }
        // soft edge
        if (d > rOuter - 1.2) a = Math.max(0, Math.round(255 * (rOuter - d + 1.2) / 1.2));
      }
      const o = 1 + x * 4;
      row[o] = r; row[o + 1] = g; row[o + 2] = b; row[o + 3] = a;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  const idat = zlib.deflateSync(Buffer.concat(rows), { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

const dir = __dirname;
fs.writeFileSync(path.join(dir, "tray.png"), render(32));
fs.writeFileSync(path.join(dir, "icon.png"), render(256));
console.log("Wrote tray.png (32px) and icon.png (256px)");
