import test from "node:test";
import assert from "node:assert/strict";
import { ALIGNMENT_CENTERS, ECC_M_TABLE, computeFormatBitsLevelM, encodeQrMatrix, gfMul, renderQrSvg, rsGeneratorPoly } from "../src/qr.js";

// Independent ISO/IEC 18004 verifier + Reed-Solomon decoder for Byte-mode ECC-M matrices
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v;
    GF_EXP[i + 255] = v;
    GF_LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
}

function gfPow(exp: number): number {
  const m = ((exp % 255) + 255) % 255;
  return GF_EXP[m]!;
}

function evalPoly(coeffs: Uint8Array, x: number): number {
  let y = 0;
  for (const c of coeffs) {
    y = gfMul(y, x) ^ c;
  }
  return y;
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
    default: throw new Error(`Bad mask ${mask}`);
  }
}

function buildFunctionMask(version: number, size: number): boolean[][] {
  const isFunc: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const markFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = top + dy;
        const c = left + dx;
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r]![c] = true;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  const last = centers.length - 1;
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          isFunc[centers[i]! + dy]![centers[j]! + dx] = true;
        }
      }
    }
  }
  isFunc[4 * version + 9]![8] = true;
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      isFunc[8]![i] = true;
      isFunc[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8]![size - 1 - i] = true;
    if (i < 7) isFunc[size - 1 - i]![8] = true;
  }
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = i % 3;
      isFunc[a]![size - 11 + b] = true;
      isFunc[size - 11 + b]![a] = true;
    }
  }
  return isFunc;
}

function verifyAndDecodeMatrix(text: string): string {
  const qr = encodeQrMatrix(text);
  const { version, size, mask, modules } = qr;
  assert.equal(modules.length, size);
  assert.equal(size, 17 + version * 4);

  // Verify dark module
  assert.equal(modules[4 * version + 9]![8], true);

  // Verify both format info copies match expected BCH(15,5)
  const expectedFmt = computeFormatBitsLevelM(mask);
  let copy1 = 0;
  for (let i = 0; i <= 5; i++) copy1 = (copy1 << 1) | (modules[8]![i] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8]![7] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8]![8] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[7]![8] ? 1 : 0);
  for (let i = 5; i >= 0; i--) copy1 = (copy1 << 1) | (modules[i]![8] ? 1 : 0);
  assert.equal(copy1, expectedFmt);

  let copy2 = 0;
  for (let i = 0; i < 7; i++) copy2 = (copy2 << 1) | (modules[size - 1 - i]![8] ? 1 : 0);
  for (let i = 0; i < 8; i++) copy2 = (copy2 << 1) | (modules[8]![size - 8 + i] ? 1 : 0);
  assert.equal(copy2, expectedFmt);

  // Verify version info BCH(18,6) when version >= 7
  if (version >= 7) {
    let ver1 = 0;
    let ver2 = 0;
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = i % 3;
      if (modules[a]![size - 11 + b]) ver1 |= 1 << i;
      if (modules[size - 11 + b]![a]) ver2 |= 1 << i;
    }
    assert.equal(ver1, ver2);
    assert.equal(ver1 >>> 12, version);
  }

  // Extract raw unmasked data bits in zigzag order
  const isFunc = buildFunctionMask(version, size);
  const spec = ECC_M_TABLE[version]!;
  const rawCodewords = new Uint8Array(spec.totalCodewords);
  let bitIdx = 0;
  const maxBits = rawCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFunc[row]![col]! && bitIdx < maxBits) {
          const val = modules[row]![col]! !== maskBit(mask, row, col);
          if (val) rawCodewords[bitIdx >>> 3]! |= 1 << (7 - (bitIdx & 7));
          bitIdx += 1;
        }
      }
    }
  }
  assert.equal(bitIdx, maxBits);

  // De-interleave blocks and verify Reed-Solomon zero syndromes for every block
  const numBlocks = spec.g1Blocks + spec.g2Blocks;
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  for (let i = 0; i < spec.g1Blocks; i++) {
    dataBlocks.push(new Uint8Array(spec.g1Data));
    eccBlocks.push(new Uint8Array(spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    dataBlocks.push(new Uint8Array(spec.g2Data));
    eccBlocks.push(new Uint8Array(spec.ecPerBlock));
  }

  let cursor = 0;
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxDataLen; col++) {
    for (const blk of dataBlocks) {
      if (col < blk.length) blk[col] = rawCodewords[cursor++]!;
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < numBlocks; b++) {
      eccBlocks[b]![col] = rawCodewords[cursor++]!;
    }
  }
  assert.equal(cursor, spec.totalCodewords);

  for (let b = 0; b < numBlocks; b++) {
    const fullBlock = new Uint8Array(dataBlocks[b]!.length + spec.ecPerBlock);
    fullBlock.set(dataBlocks[b]!, 0);
    fullBlock.set(eccBlocks[b]!, dataBlocks[b]!.length);
    for (let rootIdx = 0; rootIdx < spec.ecPerBlock; rootIdx++) {
      assert.equal(evalPoly(fullBlock, gfPow(rootIdx)), 0, `Non-zero RS syndrome at block ${b}, root ${rootIdx}`);
    }
  }

  // Reassemble data bitstream and decode Byte-mode UTF-8 payload
  const streamBytes = new Uint8Array(spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data);
  let sPos = 0;
  for (const blk of dataBlocks) {
    streamBytes.set(blk, sPos);
    sPos += blk.length;
  }

  let bitPos = 0;
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteVal = streamBytes[bitPos >>> 3]!;
      const bit = (byteVal >>> (7 - (bitPos & 7))) & 1;
      val = (val << 1) | bit;
      bitPos += 1;
    }
    return val;
  };

  assert.equal(readBits(4), 0b0100, "Expected byte mode indicator");
  const len = readBits(version <= 9 ? 8 : 16);
  const outBytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) outBytes[i] = readBits(8);
  return new TextDecoder().decode(outBytes);
}

test("QR encoder generates standard ISO/IEC 18004 matrices and SVG across Versions 1..14", () => {
  const gen = rsGeneratorPoly(10);
  assert.equal(gen.length, 11);

  const payloads = [
    "hello",
    "https://mezon.ai/app/install/1840654321098765",
    "https://mezon.ai/capp/install?url=http%3A%2F%2F192.168.1.42%3A4330%2Fbundles%2Fai.mezon.chess-match-1.0.0.signed.mza&name=Mezon%20Chess&sha256=" +
      "a1b2c3d4".repeat(8),
    "https://mezon.ai/capp/install?url=" +
      encodeURIComponent("https://studio.example.com/bundles/very-long-application-bundle-name.signed.mza") +
      "&name=" +
      encodeURIComponent("Mezon Chess UTF-8 ★") +
      "&extra=" +
      "x".repeat(180),
  ];

  for (const payload of payloads) {
    const decoded = verifyAndDecodeMatrix(payload);
    assert.equal(decoded, payload);
    const svg = renderQrSvg(payload, { size: 300 });
    assert.ok(svg.startsWith("<svg "));
    assert.ok(svg.includes('width="300"'));
    assert.ok(svg.includes("<path d="));
  }
});

test("QR encoder rejects payloads exceeding Version 20 Level M capacity", () => {
  assert.throws(() => encodeQrMatrix("x".repeat(700)), /too long/i);
});
