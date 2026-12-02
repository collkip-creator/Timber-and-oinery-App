import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderLogoRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const pad = size * 0.08;
  const radius = size * 0.22;

  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Rounded rectangle mask
      const rx = Math.max(pad + radius - x, 0, x - (size - pad - radius));
      const ry = Math.max(pad + radius - y, 0, y - (size - pad - radius));
      const dist = Math.hypot(rx, ry);
      if (dist > radius) {
        setPixel(x, y, 0, 0, 0, 0);
        continue;
      }

      // Normalized coordinates 0..1 inside the icon
      const nx = x / size;
      const ny = y / size;

      // Subtle emerald-slate gradient background
      const bgR = Math.round(15 + nx * 8);
      const bgG = Math.round(92 + (1 - ny) * 32);
      const bgB = Math.round(68 + (1 - ny) * 20);
      setPixel(x, y, bgR, bgG, bgB, 255);

      // Border highlight
      if (dist > radius - Math.max(1.5, size * 0.025)) {
        setPixel(x, y, 16, 185, 129, 255);
        continue;
      }

      // Stylized timber beams & joinery emblem (3 stacked planks + diagonal cut/saw line)
      const inTopBeam = nx >= 0.24 && nx <= 0.76 && ny >= 0.27 && ny <= 0.37;
      const inMidBeam = nx >= 0.24 && nx <= 0.76 && ny >= 0.44 && ny <= 0.54;
      const inBotBeam = nx >= 0.24 && nx <= 0.76 && ny >= 0.61 && ny <= 0.71;
      const inPillar = nx >= 0.44 && nx <= 0.56 && ny >= 0.27 && ny <= 0.75;

      if (inTopBeam || inMidBeam) {
        setPixel(x, y, 255, 255, 255, 255);
      } else if (inBotBeam) {
        // Warm timber gold/amber accent plank
        setPixel(x, y, 251, 191, 36, 255);
      } else if (inPillar) {
        setPixel(x, y, 226, 232, 240, 255);
      }
    }
  }
  return buf;
}

function encodePng(size) {
  const rgba = renderLogoRgba(size);
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(sizes) {
  const images = sizes.map((size) => ({
    size,
    png: encodePng(size),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(img.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += img.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...images.map((i) => i.png)]);
}

const iconsDir = path.resolve(process.cwd(), 'src-tauri', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

fs.writeFileSync(path.join(iconsDir, '32x32.png'), encodePng(32));
fs.writeFileSync(path.join(iconsDir, '128x128.png'), encodePng(128));
fs.writeFileSync(path.join(iconsDir, '128x128@2x.png'), encodePng(256));
fs.writeFileSync(path.join(iconsDir, 'icon.png'), encodePng(512));
fs.writeFileSync(path.join(iconsDir, 'icon.ico'), encodeIco([16, 32, 48, 256]));

console.log('Generated Tauri Windows & Desktop icons in', iconsDir);
