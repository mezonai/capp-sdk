import {
  FLAG_HAS_STRING_TABLE,
  MAX_SURFACE2D_BYTES,
  MAX_SURFACE2D_COMMANDS,
  MAX_SURFACE2D_STACK_DEPTH,
  PROTOCOL_VERSION,
  PathVerb,
  SURFACE2D_HEADER_SIZE,
  SURFACE2D_MAGIC,
  Surface2dOp,
} from "./constants.js";
import { WireDecodeError } from "./decoder.js";
import { ByteWriter } from "./encoder.js";

export type Surface2dCommand =
  | { op: typeof Surface2dOp.CLEAR; colorRgba: number }
  | { op: typeof Surface2dOp.SAVE }
  | { op: typeof Surface2dOp.RESTORE }
  | {
      op: typeof Surface2dOp.TRANSFORM;
      a: number;
      b: number;
      c: number;
      d: number;
      tx: number;
      ty: number;
    }
  | { op: typeof Surface2dOp.CLIP_RECT; x: number; y: number; w: number; h: number }
  | {
      op: typeof Surface2dOp.FILL_RECT;
      x: number;
      y: number;
      w: number;
      h: number;
      radius: number;
      colorRgba: number;
    }
  | {
      op: typeof Surface2dOp.STROKE_PATH;
      strokeWidth: number;
      capJoin: number;
      colorRgba: number;
      verbs: number[];
      points: number[];
    }
  | {
      op: typeof Surface2dOp.DRAW_TEXT;
      x: number;
      y: number;
      sizeDp: number;
      colorRgba: number;
      text: string;
    }
  | {
      op: typeof Surface2dOp.BLIT_ASSET;
      assetId: number;
      sx: number;
      sy: number;
      sw: number;
      sh: number;
      dx: number;
      dy: number;
      dw: number;
      dh: number;
      alpha: number;
    };

export interface Surface2dFrame {
  nodeId: number;
  frameSeq: number;
  commands: Surface2dCommand[];
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function assertFinite(vals: number[], ctx: string): void {
  for (const v of vals) {
    if (!Number.isFinite(v)) {
      throw new WireDecodeError(`Non-finite float in surface2d ${ctx}`);
    }
  }
}

export function validateSurface2dCommands(commands: Surface2dCommand[]): void {
  if (commands.length > MAX_SURFACE2D_COMMANDS) {
    throw new WireDecodeError(
      `surface2d command count ${commands.length} exceeds ${MAX_SURFACE2D_COMMANDS}`
    );
  }
  let stackDepth = 0;
  for (const cmd of commands) {
    switch (cmd.op) {
      case Surface2dOp.CLEAR:
        break;
      case Surface2dOp.SAVE:
        stackDepth += 1;
        if (stackDepth > MAX_SURFACE2D_STACK_DEPTH) {
          throw new WireDecodeError(
            `surface2d stack depth exceeds ${MAX_SURFACE2D_STACK_DEPTH}`
          );
        }
        break;
      case Surface2dOp.RESTORE:
        if (stackDepth === 0) {
          throw new WireDecodeError("surface2d RESTORE underflow");
        }
        stackDepth -= 1;
        break;
      case Surface2dOp.TRANSFORM:
        assertFinite([cmd.a, cmd.b, cmd.c, cmd.d, cmd.tx, cmd.ty], "TRANSFORM");
        break;
      case Surface2dOp.CLIP_RECT:
        assertFinite([cmd.x, cmd.y, cmd.w, cmd.h], "CLIP_RECT");
        if (cmd.w < 0 || cmd.h < 0) {
          throw new WireDecodeError("surface2d CLIP_RECT negative dimension");
        }
        break;
      case Surface2dOp.FILL_RECT:
        assertFinite([cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius], "FILL_RECT");
        if (cmd.w < 0 || cmd.h < 0 || cmd.radius < 0) {
          throw new WireDecodeError("surface2d FILL_RECT negative dimension");
        }
        break;
      case Surface2dOp.STROKE_PATH: {
        assertFinite([cmd.strokeWidth, ...cmd.points], "STROKE_PATH");
        if (
          cmd.strokeWidth < 0 ||
          cmd.points.length % 2 !== 0 ||
          cmd.verbs.length > 0xffff ||
          cmd.points.length > 0xffff
        ) {
          throw new WireDecodeError("Invalid surface2d STROKE_PATH geometry");
        }
        let expectedPoints = 0;
        for (const v of cmd.verbs) {
          switch (v) {
            case PathVerb.MOVE_TO:
            case PathVerb.LINE_TO:
              expectedPoints += 2;
              break;
            case PathVerb.QUAD_TO:
              expectedPoints += 4;
              break;
            case PathVerb.CUBIC_TO:
              expectedPoints += 6;
              break;
            case PathVerb.CLOSE:
              break;
            default:
              throw new WireDecodeError(`Invalid surface2d PathVerb: ${v}`);
          }
        }
        if (expectedPoints !== cmd.points.length) {
          throw new WireDecodeError("surface2d STROKE_PATH point count does not match verbs");
        }
        break;
      }
      case Surface2dOp.DRAW_TEXT:
        assertFinite([cmd.x, cmd.y, cmd.sizeDp], "DRAW_TEXT");
        if (cmd.sizeDp <= 0) {
          throw new WireDecodeError("surface2d DRAW_TEXT sizeDp must be > 0");
        }
        break;
      case Surface2dOp.BLIT_ASSET:
        assertFinite(
          [cmd.sx, cmd.sy, cmd.sw, cmd.sh, cmd.dx, cmd.dy, cmd.dw, cmd.dh, cmd.alpha],
          "BLIT_ASSET"
        );
        if (cmd.sw < 0 || cmd.sh < 0 || cmd.dw < 0 || cmd.dh < 0) {
          throw new WireDecodeError("surface2d BLIT_ASSET negative rect dimension");
        }
        break;
      default:
        throw new WireDecodeError(`Unknown surface2d op ${(cmd as { op: number }).op}`);
    }
  }
  if (stackDepth !== 0) {
    throw new WireDecodeError("surface2d unbalanced SAVE/RESTORE");
  }
}

export function encodeSurface2dFrame(frame: Surface2dFrame): Uint8Array {
  validateSurface2dCommands(frame.commands);
  const w = new ByteWriter(256);
  const strings: string[] = [];
  const strMap = new Map<string, number>();

  const intern = (s: string): number => {
    const existing = strMap.get(s);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    strings.push(s);
    strMap.set(s, idx);
    return idx;
  };

  w.writeU32(SURFACE2D_MAGIC);
  w.writeU16(PROTOCOL_VERSION);
  const flagsOffset = w.length;
  w.writeU16(0);
  w.writeU32(frame.nodeId);
  w.writeU32(frame.frameSeq);
  w.writeU32(frame.commands.length);
  const strOffsetPos = w.length;
  w.writeU32(0);

  for (const cmd of frame.commands) {
    w.writeU8(cmd.op);
    switch (cmd.op) {
      case Surface2dOp.CLEAR:
        w.writeU32(cmd.colorRgba >>> 0);
        break;
      case Surface2dOp.SAVE:
      case Surface2dOp.RESTORE:
        break;
      case Surface2dOp.TRANSFORM:
        w.writeF32(cmd.a);
        w.writeF32(cmd.b);
        w.writeF32(cmd.c);
        w.writeF32(cmd.d);
        w.writeF32(cmd.tx);
        w.writeF32(cmd.ty);
        break;
      case Surface2dOp.CLIP_RECT:
        w.writeF32(cmd.x);
        w.writeF32(cmd.y);
        w.writeF32(cmd.w);
        w.writeF32(cmd.h);
        break;
      case Surface2dOp.FILL_RECT:
        w.writeF32(cmd.x);
        w.writeF32(cmd.y);
        w.writeF32(cmd.w);
        w.writeF32(cmd.h);
        w.writeF32(cmd.radius);
        w.writeU32(cmd.colorRgba >>> 0);
        break;
      case Surface2dOp.STROKE_PATH:
        w.writeF32(cmd.strokeWidth);
        w.writeU8(cmd.capJoin & 0xff);
        w.writeU32(cmd.colorRgba >>> 0);
        w.writeU16(cmd.verbs.length);
        for (const v of cmd.verbs) w.writeU8(v);
        w.writeU16(cmd.points.length);
        for (const p of cmd.points) w.writeF32(p);
        break;
      case Surface2dOp.DRAW_TEXT:
        w.writeF32(cmd.x);
        w.writeF32(cmd.y);
        w.writeF32(cmd.sizeDp);
        w.writeU32(cmd.colorRgba >>> 0);
        w.writeU32(intern(cmd.text));
        break;
      case Surface2dOp.BLIT_ASSET:
        w.writeU16(cmd.assetId);
        w.writeF32(cmd.sx);
        w.writeF32(cmd.sy);
        w.writeF32(cmd.sw);
        w.writeF32(cmd.sh);
        w.writeF32(cmd.dx);
        w.writeF32(cmd.dy);
        w.writeF32(cmd.dw);
        w.writeF32(cmd.dh);
        w.writeF32(cmd.alpha);
        break;
    }
  }

  if (strings.length > 0) {
    w.writeRawAtU16(flagsOffset, FLAG_HAS_STRING_TABLE);
    w.writeRawAtU32(strOffsetPos, w.length);
    w.writeU32(strings.length);
    for (const s of strings) {
      const encoded = utf8Encoder.encode(s);
      w.writeU32(encoded.byteLength);
      w.writeBytes(encoded);
    }
  } else {
    w.writeRawAtU32(strOffsetPos, w.length);
  }

  const out = w.toUint8Array();
  if (out.byteLength > MAX_SURFACE2D_BYTES) {
    throw new WireDecodeError(`surface2d frame exceeds ${MAX_SURFACE2D_BYTES} bytes`);
  }
  return out;
}

export function decodeSurface2dFrame(bytes: Uint8Array): Surface2dFrame {
  if (bytes.byteLength < SURFACE2D_HEADER_SIZE || bytes.byteLength > MAX_SURFACE2D_BYTES) {
    throw new WireDecodeError(`Invalid surface2d frame size ${bytes.byteLength}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > bytes.byteLength) {
      throw new WireDecodeError(`Unexpected EOF reading surface2d (${n}B at ${pos})`);
    }
  };
  const readU8 = () => {
    need(1);
    return view.getUint8(pos++);
  };
  const readU16 = () => {
    need(2);
    const v = view.getUint16(pos, true);
    pos += 2;
    return v;
  };
  const readU32 = () => {
    need(4);
    const v = view.getUint32(pos, true);
    pos += 4;
    return v;
  };
  const readF32 = () => {
    need(4);
    const v = view.getFloat32(pos, true);
    pos += 4;
    return v;
  };

  const magic = readU32();
  if (magic !== SURFACE2D_MAGIC) {
    throw new WireDecodeError(`Invalid surface2d magic: 0x${magic.toString(16)}`);
  }
  const version = readU16();
  if (version !== PROTOCOL_VERSION) {
    throw new WireDecodeError(`Unsupported surface2d version ${version}`);
  }
  const flags = readU16();
  const nodeId = readU32();
  const frameSeq = readU32();
  const cmdCount = readU32();
  const strOffset = readU32();

  if (cmdCount > MAX_SURFACE2D_COMMANDS) {
    throw new WireDecodeError(`surface2d command count ${cmdCount} exceeds limit`);
  }
  if (strOffset < SURFACE2D_HEADER_SIZE || strOffset > bytes.byteLength) {
    throw new WireDecodeError(`Invalid surface2d string offset ${strOffset}`);
  }

  const strings: string[] = [];
  if ((flags & FLAG_HAS_STRING_TABLE) !== 0) {
    let sPos = strOffset;
    const sNeed = (n: number) => {
      if (sPos + n > bytes.byteLength) {
        throw new WireDecodeError("Truncated surface2d string table");
      }
    };
    const sU32 = () => {
      sNeed(4);
      const v = view.getUint32(sPos, true);
      sPos += 4;
      return v;
    };
    const count = sU32();
    for (let i = 0; i < count; i++) {
      const len = sU32();
      sNeed(len);
      strings.push(utf8Decoder.decode(bytes.subarray(sPos, sPos + len)));
      sPos += len;
    }
    if (sPos !== bytes.byteLength) {
      throw new WireDecodeError("Trailing bytes in surface2d string table");
    }
  } else if (strOffset !== bytes.byteLength) {
    throw new WireDecodeError("Unexpected trailing bytes without surface2d string table");
  }

  const commands: Surface2dCommand[] = [];
  for (let i = 0; i < cmdCount; i++) {
    if (pos >= strOffset) {
      throw new WireDecodeError("surface2d command stream truncated");
    }
    const op = readU8();
    switch (op) {
      case Surface2dOp.CLEAR:
        commands.push({ op, colorRgba: readU32() });
        break;
      case Surface2dOp.SAVE:
        commands.push({ op });
        break;
      case Surface2dOp.RESTORE:
        commands.push({ op });
        break;
      case Surface2dOp.TRANSFORM:
        commands.push({
          op,
          a: readF32(),
          b: readF32(),
          c: readF32(),
          d: readF32(),
          tx: readF32(),
          ty: readF32(),
        });
        break;
      case Surface2dOp.CLIP_RECT:
        commands.push({
          op,
          x: readF32(),
          y: readF32(),
          w: readF32(),
          h: readF32(),
        });
        break;
      case Surface2dOp.FILL_RECT:
        commands.push({
          op,
          x: readF32(),
          y: readF32(),
          w: readF32(),
          h: readF32(),
          radius: readF32(),
          colorRgba: readU32(),
        });
        break;
      case Surface2dOp.STROKE_PATH: {
        const strokeWidth = readF32();
        const capJoin = readU8();
        const colorRgba = readU32();
        const verbCount = readU16();
        const verbs: number[] = [];
        for (let v = 0; v < verbCount; v++) verbs.push(readU8());
        const ptCount = readU16();
        const points: number[] = [];
        for (let p = 0; p < ptCount; p++) points.push(readF32());
        commands.push({ op, strokeWidth, capJoin, colorRgba, verbs, points });
        break;
      }
      case Surface2dOp.DRAW_TEXT: {
        const x = readF32();
        const y = readF32();
        const sizeDp = readF32();
        const colorRgba = readU32();
        const strRef = readU32();
        const text = strings[strRef];
        if (text === undefined) {
          throw new WireDecodeError(`surface2d DRAW_TEXT string ref OOB: ${strRef}`);
        }
        commands.push({ op, x, y, sizeDp, colorRgba, text });
        break;
      }
      case Surface2dOp.BLIT_ASSET:
        commands.push({
          op,
          assetId: readU16(),
          sx: readF32(),
          sy: readF32(),
          sw: readF32(),
          sh: readF32(),
          dx: readF32(),
          dy: readF32(),
          dw: readF32(),
          dh: readF32(),
          alpha: readF32(),
        });
        break;
      default:
        throw new WireDecodeError(`Unknown surface2d op: ${op}`);
    }
  }

  if (pos !== strOffset) {
    throw new WireDecodeError("Unconsumed bytes in surface2d command stream");
  }

  validateSurface2dCommands(commands);
  return { nodeId, frameSeq, commands };
}
