/**
 * Minimal pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC level M, Versions 1..6).
 * Zero external dependencies so printable gym QR posters work offline on campus LAN.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewordsPerBlock: number;
  blocks: number;
  alignments: number[];
}

// ISO/IEC 18004 Table 9 (ECC level M) for versions 1..6 (max ~106 UTF-8 bytes)
const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecCodewordsPerBlock: 10, blocks: 1, alignments: [] },
  { version: 2, size: 25, dataCodewords: 28, ecCodewordsPerBlock: 16, blocks: 1, alignments: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecCodewordsPerBlock: 26, blocks: 1, alignments: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecCodewordsPerBlock: 18, blocks: 2, alignments: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecCodewordsPerBlock: 24, blocks: 2, alignments: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecCodewordsPerBlock: 16, blocks: 4, alignments: [6, 34] },
];

// GF(256) with primitive polynomial 0x11d (285)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function polyMul(p: number[], q: number[]): number[] {
  const out = new Array<number>(p.length + q.length - 1).fill(0);
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < q.length; j++) {
      out[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return out;
}

function rsGeneratorPoly(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    g = polyMul(g, [1, GF_EXP[i]]);
  }
  return g;
}

function rsEncode(data: number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const msg = [...data, ...new Array<number>(ecLen).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      msg[i + j] ^= gfMul(gen[j], coef);
    }
  }
  return msg.slice(data.length);
}

function utf8Bytes(text: string): number[] {
  const encoder = new TextEncoder();
  return Array.from(encoder.encode(text));
}

function pickVersion(byteLen: number): QrVersionSpec {
  // Byte mode overhead: 4 bits mode + 8 bits length (versions 1..9) + 4 bits terminator -> ceil((12+8*n)/8) = 2 + n
  const needed = byteLen + 2;
  const spec = VERSION_SPECS.find((s) => s.dataCodewords >= needed);
  if (!spec) {
    throw new Error(`QR payload too long (${byteLen} bytes; max 106 bytes)`);
  }
  return spec;
}

function buildCodewords(bytes: number[], spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // Char count (versions 1..9)
  for (const b of bytes) pushBits(b, 8);

  const maxDataBits = spec.dataCodewords * 8;
  const term = Math.min(4, maxDataBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < spec.dataCodewords) {
    data.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Split into equal blocks (versions 1..6 ECC M all divide evenly)
  const blockSize = spec.dataCodewords / spec.blocks;
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, spec.ecCodewordsPerBlock));
  }

  const out: number[] = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) out.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) out.push(ecBlocks[b][i]);
  }
  return out;
}

function makeMatrix(size: number): { modules: boolean[][]; reserved: boolean[][] } {
  return {
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    reserved: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
}

function setModule(
  modules: boolean[][],
  reserved: boolean[][],
  r: number,
  c: number,
  dark: boolean,
  markReserved = true
): void {
  if (r < 0 || c < 0 || r >= modules.length || c >= modules.length) return;
  modules[r][c] = dark;
  if (markReserved) reserved[r][c] = true;
}

function drawFinder(modules: boolean[][], reserved: boolean[][], top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || c < 0 || r >= modules.length || c >= modules.length) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark =
        inOuter &&
        (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setModule(modules, reserved, r, c, dark, true);
    }
  }
}

function drawAlignment(modules: boolean[][], reserved: boolean[][], cr: number, cc: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setModule(modules, reserved, cr + dr, cc + dc, dist !== 1, true);
    }
  }
}

function formatBits(eccLevelBits: number, mask: number): number {
  const data = (eccLevelBits << 3) | mask;
  let d = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((d >>> i) & 1) d ^= poly << (i - 10);
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function writeFormatInfo(modules: boolean[][], reserved: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = formatBits(0b00, mask); // 0b00 = ECC level M
  const bit = (i: number) => Boolean((bits >>> i) & 1);

  for (let i = 0; i <= 5; i++) setModule(modules, reserved, 8, i, bit(14 - i), true);
  setModule(modules, reserved, 8, 7, bit(8), true);
  setModule(modules, reserved, 8, 8, bit(7), true);
  setModule(modules, reserved, 7, 8, bit(6), true);
  for (let i = 9; i <= 14; i++) setModule(modules, reserved, 14 - i, 8, bit(14 - i), true);

  for (let i = 0; i <= 6; i++) setModule(modules, reserved, size - 1 - i, 8, bit(14 - i), true);
  for (let i = 0; i <= 7; i++) setModule(modules, reserved, 8, size - 8 + i, bit(7 - i), true);
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === modules[r][c - 1]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r][c] === modules[r - 1][c]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        score += 3;
      }
    }
  }
  return score;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = utf8Bytes(text);
  const spec = pickVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  const size = spec.size;
  const { modules: base, reserved } = makeMatrix(size);

  drawFinder(base, reserved, 0, 0);
  drawFinder(base, reserved, 0, size - 7);
  drawFinder(base, reserved, size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setModule(base, reserved, 6, i, i % 2 === 0, true);
    setModule(base, reserved, i, 6, i % 2 === 0, true);
  }

  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      if (reserved[r][c]) continue;
      drawAlignment(base, reserved, r, c);
    }
  }

  // Dark module
  setModule(base, reserved, 4 * spec.version + 9, 8, true, true);
  // Reserve format info slots
  writeFormatInfo(base, reserved, 0);

  // Place data bits in zig-zag order
  const bits: boolean[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push(Boolean((cw >>> i) & 1));
  }
  let bitIdx = 0;
  let goingUp = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const r = goingUp ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        base[r][c] = bitIdx < bits.length ? bits[bitIdx++] : false;
      }
    }
    goingUp = !goingUp;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix: boolean[][] = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row) => [...row]);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && maskCond(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    const fmtReserved = reserved.map((row) => [...row]);
    writeFormatInfo(candidate, fmtReserved, mask);
    const sc = penaltyScore(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  void bestMask;
  return bestMatrix;
}

export function renderQrSvg(text: string, sizePx = 220, quietZone = 4): string {
  const matrix = encodeQrMatrix(text);
  const n = matrix.length;
  const total = n + quietZone * 2;
  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + quietZone}" y="${r + quietZone}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#000000">${rects.join('')}</g></svg>`;
}
