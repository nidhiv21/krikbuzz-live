// Draws the app icon (a cricket ball on scoreboard green) as PNG. Run once: node scripts/make-icons.js
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function png(size) {
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [u, v] = [(x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5];
    const [a, b] = [(u + v) * Math.SQRT1_2, (v - u) * Math.SQRT1_2]; // seam runs diagonally
    let color = [13, 59, 46];
    if (Math.hypot(u, v) < 0.31) {
      color = [196, 18, 47];
      const off = Math.abs(a);
      if (off < 0.008) color = [250, 246, 235];
      else if (off > 0.028 && off < 0.044 && Math.floor((b + 1) * 34) % 2) color = [250, 246, 235];
    }
    rows.set(color, y * (size * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
for (const size of [180, 192, 512]) writeFileSync(new URL(`../web/public/icon-${size}.png`, import.meta.url), png(size));
