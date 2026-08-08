// Generates build/icon.ico from scratch — a gold crosshair on the app's dark
// surface. Written by hand so the project carries no binary assets and no
// image dependencies; an ICO can wrap a PNG directly, and Node ships zlib.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const SIZE = 256;
const BG = [14, 17, 22];      // --page
const GOLD = [242, 176, 60];  // --gold
const CYAN = [56, 189, 248];  // --cyan

function render() {
  // RGBA canvas
  const px = Buffer.alloc(SIZE * SIZE * 4);
  const c = SIZE / 2;
  const put = (x, y, [r, g, b], a = 255) => {
    const i = (y * SIZE + x) * 4;
    const alpha = a / 255;
    px[i] = Math.round(px[i] * (1 - alpha) + r * alpha);
    px[i + 1] = Math.round(px[i + 1] * (1 - alpha) + g * alpha);
    px[i + 2] = Math.round(px[i + 2] * (1 - alpha) + b * alpha);
    px[i + 3] = 255;
  };

  const radius = SIZE * 0.46;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x - c + 0.5, y - c + 0.5);
      // rounded-square background with soft edge
      const edge = Math.min(1, Math.max(0, (radius + 1 - d) / 2));
      if (edge > 0) put(x, y, BG, edge * 255);
    }
  }

  // concentric rings + crosshair, antialiased by distance
  const ring = (r, width, color) => {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const d = Math.hypot(x - c + 0.5, y - c + 0.5);
        const a = Math.max(0, 1 - Math.abs(d - r) / width);
        if (a > 0) put(x, y, color, a * 255);
      }
    }
  };
  ring(SIZE * 0.30, 5, GOLD);
  ring(SIZE * 0.17, 4, CYAN);

  // center dot
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x - c + 0.5, y - c + 0.5);
      const a = Math.max(0, Math.min(1, (SIZE * 0.055 - d) / 2));
      if (a > 0) put(x, y, GOLD, a * 255);
    }
  }

  // crosshair ticks
  const tick = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) put(x, y, GOLD, 235);
  };
  const t = Math.round(SIZE * 0.028);
  tick(Math.round(c - t / 2), Math.round(SIZE * 0.10), Math.round(c + t / 2), Math.round(SIZE * 0.20));
  tick(Math.round(c - t / 2), Math.round(SIZE * 0.80), Math.round(c + t / 2), Math.round(SIZE * 0.90));
  tick(Math.round(SIZE * 0.10), Math.round(c - t / 2), Math.round(SIZE * 0.20), Math.round(c + t / 2));
  tick(Math.round(SIZE * 0.80), Math.round(c - t / 2), Math.round(SIZE * 0.90), Math.round(c + t / 2));

  return px;
}

function png(rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type RGBA
  // filter byte 0 per scanline
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0;
    rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let TABLE;
function crc32(buf) {
  if (!TABLE) {
    TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c;
    }
  }
  let c = -1;
  for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

function ico(pngBuf) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  const entry = Buffer.alloc(16);
  entry[0] = 0; // 0 means 256
  entry[1] = 0;
  entry[2] = 0; // palette
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);   // planes
  entry.writeUInt16LE(32, 6);  // bpp
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12); // offset
  return Buffer.concat([header, entry, pngBuf]);
}

const out = path.join(__dirname, "..", "build");
fs.mkdirSync(out, { recursive: true });
const pngBuf = png(render());
fs.writeFileSync(path.join(out, "icon.png"), pngBuf);
fs.writeFileSync(path.join(out, "icon.ico"), ico(pngBuf));
console.log("wrote build/icon.ico and build/icon.png");
