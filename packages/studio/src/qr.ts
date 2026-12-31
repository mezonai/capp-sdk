// Pure zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1..20).

export interface QrMatrix {
  version: number;
  size: number;
  mask: number;
  modules: boolean[][];
}

export interface QrSvgOptions {
  size?: number;
  margin?: number;
  fg?: string;
  bg?: string;
}

interface EccMVersionSpec {
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
}

// ISO/IEC 18004 Table 9 for Error Correction Level M (index 1..20)
export const ECC_M_TABLE: ReadonlyArray<EccMVersionSpec> = [
  { totalCodewords: 0, ecPerBlock: 0, g1Blocks: 0, g1Data: 0, g2Blocks: 0, g2Data: 0 }, // unused v0
  { totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
  { totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
  { totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  { totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
  { totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51 },
  { totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  { totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38 },
  { totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41 },
  { totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42 },
  { totalCodewords: 733, ecPerBlock: 28, g1Blocks: 7, g1Data: 45, g2Blocks: 3, g2Data: 46 },
  { totalCodewords: 815, ecPerBlock: 28, g1Blocks: 10, g1Data: 46, g2Blocks: 1, g2Data: 47 },
  { totalCodewords: 901, ecPerBlock: 26, g1Blocks: 9, g1Data: 43, g2Blocks: 4, g2Data: 44 },
  { totalCodewords: 991, ecPerBlock: 26, g1Blocks: 3, g1Data: 44, g2Blocks: 11, g2Data: 45 },
  { totalCodewords: 1085, ecPerBlock: 26, g1Blocks: 3, g1Data: 41, g2Blocks: 13, g2Data: 42 },
];

// ISO/IEC 18004 Table E.1 Alignment pattern coordinates (v1..v20)
export const ALIGNMENT_CENTERS: ReadonlyArray<ReadonlyArray<number>> = [
  [], // unused v0
  [], // v1
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

// Precompute GF(256) exp/log tables using primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let val = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = val;
    GF_EXP[i + 255] = val;
    GF_LOG[val] = i;
    val <<= 1;
    if (val & 0x100) {
      val ^= 0x11d;
    }
  }
}

export function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

export function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

export function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function appendBits(out: number[], val: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i--) {
    out.push((val >>> i) & 1);
  }
}

function selectVersionForBytePayload(byteLen: number): { version: number; spec: EccMVersionSpec; dataBytesCap: number } {
  for (let v = 1; v <= 20; v++) {
    const spec = ECC_M_TABLE[v]!;
    const dataBytesCap = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const countBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= dataBytesCap * 8) {
      return { version: v, spec, dataBytesCap };
    }
  }
  throw new Error(`QR payload too long (${byteLen} bytes > Version 20 Level M capacity)`);
}

function buildFinalCodewords(payloadBytes: Uint8Array): { version: number; codewords: Uint8Array } {
  const { version, spec, dataBytesCap } = selectVersionForBytePayload(payloadBytes.length);
  const bits: number[] = [];

  // Byte mode indicator (0100) + character count indicator
  appendBits(bits, 0b0100, 4);
  appendBits(bits, payloadBytes.length, version <= 9 ? 8 : 16);
  for (const b of payloadBytes) {
    appendBits(bits, b, 8);
  }

  const maxBits = dataBytesCap * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminatorLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(dataBytesCap);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) {
      val = (val << 1) | bits[i + j]!;
    }
    dataCodewords[byteIdx++] = val;
  }

  let padToggle = 0;
  while (byteIdx < dataBytesCap) {
    dataCodewords[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // Split data codewords into RS blocks and compute ECC
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let cursor = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = dataCodewords.subarray(cursor, cursor + spec.g1Data);
    cursor += spec.g1Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = dataCodewords.subarray(cursor, cursor + spec.g2Data);
    cursor += spec.g2Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }

  // Interleave data codewords, then ECC codewords
  const out = new Uint8Array(spec.totalCodewords);
  let outPos = 0;
  const maxDataBlockLen = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxDataBlockLen; col++) {
    for (const blk of dataBlocks) {
      if (col < blk.length) out[outPos++] = blk[col]!;
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const ecc of eccBlocks) {
      out[outPos++] = ecc[col]!;
    }
  }

  return { version, codewords: out };
}

function createFunctionGrid(version: number): {
  size: number;
  modules: boolean[][];
  isFunc: boolean[][];
} {
  const size = 17 + version * 4;
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, black: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = black;
    isFunc[r]![c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const black = i % 2 === 0;
    setFunc(6, i, black);
    setFunc(i, 6, black);
  }

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  const last = centers.length - 1;
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const cr = centers[i]!;
      const cc = centers[j]!;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(cr + dy, cc + dx, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Dark module
  setFunc(4 * version + 9, 8, true);

  // Reserve format info strips
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    if (i < 7) {
      setFunc(size - 1 - i, 8, false);
    }
  }

  // Version info blocks for version >= 7 (BCH 18,6, generator 0x1F25)
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(a, size - 11 + b, bit);
      setFunc(size - 11 + b, a, bit);
    }
  }

  return { size, modules, isFunc };
}

function drawCodewords(
  size: number,
  modules: boolean[][],
  isFunc: boolean[][],
  codewords: Uint8Array
): void {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing strip
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFunc[row]![col]! && bitIndex < totalBits) {
          const byteVal = codewords[bitIndex >>> 3]!;
          const bit = ((byteVal >>> (7 - (bitIndex & 7))) & 1) === 1;
          modules[row]![col] = bit;
          bitIndex += 1;
        }
      }
    }
  }
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(size: number, modules: boolean[][], isFunc: boolean[][], mask: number): void {
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r]![c]! && maskBit(mask, r, c)) {
        modules[r]![c] = !modules[r]![c]!;
      }
    }
  }
}

export function computeFormatBitsLevelM(mask: number): number {
  const data = mask & 0x7; // Level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function writeFormatBits(size: number, modules: boolean[][], mask: number): void {
  const bits = computeFormatBitsLevelM(mask);

  // Copy 1: top-left (bits 0..5 vertical, bit 6..8 corner, bits 9..14 horizontal)
  for (let i = 0; i <= 5; i++) {
    modules[8]![i] = ((bits >>> (14 - i)) & 1) === 1;
  }
  modules[8]![7] = ((bits >>> 8) & 1) === 1;
  modules[8]![8] = ((bits >>> 7) & 1) === 1;
  modules[7]![8] = ((bits >>> 6) & 1) === 1;
  for (let i = 0; i <= 5; i++) {
    modules[5 - i]![8] = ((bits >>> (5 - i)) & 1) === 1;
  }

  // Copy 2: bottom-left (bits 14..8) and top-right (bits 7..0)
  for (let i = 0; i < 7; i++) {
    modules[size - 1 - i]![8] = ((bits >>> (14 - i)) & 1) === 1;
  }
  for (let i = 0; i < 8; i++) {
    modules[8]![size - 8 + i] = ((bits >>> (7 - i)) & 1) === 1;
  }
}

function scoreLineRunsAndFinder(line: boolean[]): { runScore: number; finderHits: number } {
  let runScore = 0;
  let runColor = line[0]!;
  let runLen = 1;
  for (let i = 1; i < line.length; i++) {
    if (line[i] === runColor) {
      runLen += 1;
    } else {
      if (runLen >= 5) runScore += 3 + (runLen - 5);
      runColor = line[i]!;
      runLen = 1;
    }
  }
  if (runLen >= 5) runScore += 3 + (runLen - 5);

  // 1:1:3:1:1 finder-like ratio preceded or followed by 4 light modules
  let finderHits = 0;
  const n = line.length;
  for (let i = 0; i <= n - 11; i++) {
    const a =
      !line[i] &&
      !line[i + 1] &&
      !line[i + 2] &&
      !line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      line[i + 7] &&
      line[i + 8] &&
      !line[i + 9] &&
      line[i + 10];
    const b =
      line[i] &&
      !line[i + 1] &&
      line[i + 2] &&
      line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      !line[i + 7] &&
      !line[i + 8] &&
      !line[i + 9] &&
      !line[i + 10];
    if (a || b) finderHits += 1;
  }

  return { runScore, finderHits };
}

function evaluatePenalty(size: number, modules: boolean[][]): number {
  let penalty = 0;

  // Rule 1 & Rule 3 on rows
  for (let r = 0; r < size; r++) {
    const res = scoreLineRunsAndFinder(modules[r]!);
    penalty += res.runScore + res.finderHits * 40;
  }

  // Rule 1 & Rule 3 on columns
  const colLine = new Array<boolean>(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colLine[r] = modules[r]![c]!;
    const res = scoreLineRunsAndFinder(colLine);
    penalty += res.runScore + res.finderHits * 40;
  }

  // Rule 2: 2x2 blocks of identical color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const m = modules[r]![c]!;
      if (m === modules[r]![c + 1] && m === modules[r + 1]![c] && m === modules[r + 1]![c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module percentage balance
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) darkCount += 1;
    }
  }
  const pct = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const payloadBytes = new TextEncoder().encode(text);
  const { version, codewords } = buildFinalCodewords(payloadBytes);
  const { size, modules, isFunc } = createFunctionGrid(version);
  drawCodewords(size, modules, isFunc, codewords);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(size, modules, isFunc, mask);
    writeFormatBits(size, modules, mask);
    const p = evaluatePenalty(size, modules);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
    }
    applyMask(size, modules, isFunc, mask); // undo mask
  }

  applyMask(size, modules, isFunc, bestMask);
  writeFormatBits(size, modules, bestMask);

  return { version, size, mask: bestMask, modules };
}

function sanitizeSvgColor(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) || /^[a-zA-Z]{1,32}$/.test(trimmed)) {
    return trimmed;
  }
  throw new Error(`Invalid SVG color value: ${raw}`);
}

export function renderQrSvg(text: string, opts: QrSvgOptions = {}): string {
  const matrix = encodeQrMatrix(text);
  const margin = Math.max(0, Math.floor(opts.margin ?? 4));
  const totalUnits = matrix.size + margin * 2;
  const pxSize = Math.max(64, Math.floor(opts.size ?? 280));
  const fg = sanitizeSvgColor(opts.fg, "#111827");
  const bg = sanitizeSvgColor(opts.bg, "#ffffff");

  const pathParts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r]!;
    for (let c = 0; c < matrix.size; c++) {
      if (row[c]) {
        pathParts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pxSize}" height="${pxSize}" ` +
    `viewBox="0 0 ${totalUnits} ${totalUnits}" shape-rendering="crispEdges" role="img" aria-label="QR Code">` +
    `<rect width="100%" height="100%" fill="${bg}"/>` +
    `<path d="${pathParts.join("")}" fill="${fg}"/>` +
    `</svg>`
  );
}
