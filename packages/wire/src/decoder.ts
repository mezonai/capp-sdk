import {
  COMMIT_HEADER_SIZE,
  COMMIT_MAGIC,
  CONTROL_MAGIC,
  ControlMsgType,
  FLAG_HAS_STRING_TABLE,
  Opcode,
  PROTOCOL_VERSION,
  STANDARD_LIMITS,
  TypeTag,
  type WireLimits,
} from "./constants.js";
import type {
  CommitPacket,
  ControlMessage,
  DecodedPatchOp,
  DecodedTlvValue,
} from "./encoder.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export class WireDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireDecodeError";
  }
}

class ByteReader {
  private readonly view: DataView;
  private pos = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.bytes.byteLength - this.pos;
  }

  seek(pos: number): void {
    if (pos < 0 || pos > this.bytes.byteLength) {
      throw new WireDecodeError(`Seek out of bounds: ${pos}`);
    }
    this.pos = pos;
  }

  private need(n: number): void {
    if (this.pos + n > this.bytes.byteLength) {
      throw new WireDecodeError(`Unexpected EOF: need ${n} bytes at offset ${this.pos}`);
    }
  }

  readU8(): number {
    this.need(1);
    const v = this.view.getUint8(this.pos);
    this.pos += 1;
    return v;
  }

  readU16(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  readU32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  readI32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  readF32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  readF64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  readU64(): bigint {
    this.need(8);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  readSlice(n: number): Uint8Array {
    this.need(n);
    const s = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return s;
  }

  readUtf8(n: number): string {
    const slice = this.readSlice(n);
    try {
      return utf8Decoder.decode(slice);
    } catch {
      throw new WireDecodeError("Invalid UTF-8 string");
    }
  }
}

const MAX_TLV_DEPTH = 16;

function decodeTlvList(
  reader: ByteReader,
  count: number,
  strings: string[],
  depth = 0
): DecodedTlvValue[] {
  if (depth > MAX_TLV_DEPTH) {
    throw new WireDecodeError(`TLV_STRUCT nesting exceeds max depth ${MAX_TLV_DEPTH}`);
  }
  const out: DecodedTlvValue[] = [];
  for (let i = 0; i < count; i++) {
    const propId = reader.readU16();
    const typeTag = reader.readU8();
    const byteLen = reader.readU16();
    const rawBytes = reader.readSlice(byteLen);
    const sub = new ByteReader(rawBytes);

    let value: DecodedTlvValue["value"] | undefined;
    switch (typeTag) {
      case TypeTag.UNSET:
        if (byteLen !== 0) throw new WireDecodeError("UNSET TLV must have byte_len 0");
        value = { tag: TypeTag.UNSET };
        break;
      case TypeTag.BOOL:
        if (byteLen !== 1) throw new WireDecodeError("BOOL TLV must be 1 byte");
        value = { tag: TypeTag.BOOL, value: sub.readU8() !== 0 };
        break;
      case TypeTag.I32:
        if (byteLen !== 4) throw new WireDecodeError("I32 TLV must be 4 bytes");
        value = { tag: TypeTag.I32, value: sub.readI32() };
        break;
      case TypeTag.U32:
        if (byteLen !== 4) throw new WireDecodeError("U32 TLV must be 4 bytes");
        value = { tag: TypeTag.U32, value: sub.readU32() };
        break;
      case TypeTag.F32:
        if (byteLen !== 4) throw new WireDecodeError("F32 TLV must be 4 bytes");
        value = { tag: TypeTag.F32, value: sub.readF32() };
        break;
      case TypeTag.STRING_REF: {
        if (byteLen !== 4) throw new WireDecodeError("STRING_REF TLV must be 4 bytes");
        const idx = sub.readU32();
        const text = strings[idx];
        if (text === undefined) {
          throw new WireDecodeError(`String table index out of bounds: ${idx}`);
        }
        value = { tag: TypeTag.STRING_REF, index: idx, text };
        break;
      }
      case TypeTag.TOKEN_ID:
        if (byteLen !== 2) throw new WireDecodeError("TOKEN_ID TLV must be 2 bytes");
        value = { tag: TypeTag.TOKEN_ID, value: sub.readU16() };
        break;
      case TypeTag.SIZE_SPEC: {
        if (byteLen < 1) throw new WireDecodeError("SIZE_SPEC TLV truncated");
        const mode = sub.readU8();
        if (mode === 2) {
          if (byteLen !== 5) throw new WireDecodeError("SIZE_SPEC dp mode must be 5 bytes");
          value = { tag: TypeTag.SIZE_SPEC, mode, dp: sub.readF32() };
        } else if (mode === 0 || mode === 1) {
          if (byteLen !== 1) throw new WireDecodeError("SIZE_SPEC hug/fill mode must be 1 byte");
          value = { tag: TypeTag.SIZE_SPEC, mode };
        } else {
          throw new WireDecodeError(`Invalid SIZE_SPEC mode: ${mode}`);
        }
        break;
      }
      case TypeTag.INLINE_UTF8:
        value = { tag: TypeTag.INLINE_UTF8, value: sub.readUtf8(byteLen) };
        break;
      case TypeTag.TLV_STRUCT: {
        const nestedCount = sub.readU16();
        const fields = decodeTlvList(sub, nestedCount, strings, depth + 1);
        if (sub.remaining !== 0) {
          throw new WireDecodeError("Trailing bytes in TLV_STRUCT");
        }
        value = { tag: TypeTag.TLV_STRUCT, fields };
        break;
      }
      default:
        // Unknown type tag: preserve rawBytes without losing framing!
        value = undefined;
        break;
    }

    out.push({ propId, typeTag, rawBytes, value });
  }
  return out;
}

export function decodeCommit(
  bytes: Uint8Array,
  limits: WireLimits = STANDARD_LIMITS
): CommitPacket {
  if (bytes.byteLength > limits.maxPatchBytesPerCommit) {
    throw new WireDecodeError(
      `Commit size ${bytes.byteLength} exceeds limit ${limits.maxPatchBytesPerCommit}`
    );
  }
  if (bytes.byteLength < COMMIT_HEADER_SIZE) {
    throw new WireDecodeError("Commit packet shorter than 24-byte header");
  }

  const r = new ByteReader(bytes);
  const magic = r.readU32();
  if (magic !== COMMIT_MAGIC) {
    throw new WireDecodeError(`Invalid commit magic: 0x${magic.toString(16)}`);
  }
  const protocolVersion = r.readU16();
  if (protocolVersion !== PROTOCOL_VERSION) {
    throw new WireDecodeError(`Unsupported protocol version: ${protocolVersion}`);
  }
  const flags = r.readU16();
  const commitSeq = r.readU32();
  const ackEventSeq = r.readU32();
  const stringTableOffset = r.readU32();
  const opCount = r.readU32();

  if (stringTableOffset < COMMIT_HEADER_SIZE || stringTableOffset > bytes.byteLength) {
    throw new WireDecodeError(`Invalid string_table_offset: ${stringTableOffset}`);
  }

  const strings: string[] = [];
  if ((flags & FLAG_HAS_STRING_TABLE) !== 0) {
    const strTableBytes = bytes.byteLength - stringTableOffset;
    if (strTableBytes > limits.maxStringTableBytes) {
      throw new WireDecodeError(
        `String table size ${strTableBytes} exceeds limit ${limits.maxStringTableBytes}`
      );
    }
    const sr = new ByteReader(bytes);
    sr.seek(stringTableOffset);
    const entryCount = sr.readU32();
    for (let i = 0; i < entryCount; i++) {
      const slen = sr.readU32();
      if (slen > limits.maxStringBytes) {
        throw new WireDecodeError(`String entry ${slen} exceeds limit ${limits.maxStringBytes}`);
      }
      strings.push(sr.readUtf8(slen));
    }
    if (sr.remaining !== 0) {
      throw new WireDecodeError("Trailing bytes after string table");
    }
  } else if (stringTableOffset !== bytes.byteLength) {
    throw new WireDecodeError("Expected string_table_offset == packet length when flag unset");
  }

  const opEnd = stringTableOffset;
  const ops: DecodedPatchOp[] = [];
  for (let i = 0; i < opCount; i++) {
    if (r.offset >= opEnd) {
      throw new WireDecodeError("op_count exceeds opcode section length");
    }
    const opCode = r.readU8();
    const opByteLen = r.readU16();
    if (r.offset + opByteLen > opEnd) {
      throw new WireDecodeError("Opcode payload crosses string_table_offset");
    }
    const opReader = new ByteReader(r.readSlice(opByteLen));

    switch (opCode) {
      case Opcode.CREATE_NODE: {
        if (opByteLen !== 14) throw new WireDecodeError("Invalid CREATE_NODE length");
        ops.push({
          op: Opcode.CREATE_NODE,
          nodeId: opReader.readU32(),
          kind: opReader.readU16(),
          parentId: opReader.readU32(),
          index: opReader.readU32(),
        });
        break;
      }
      case Opcode.PATCH_PROPS: {
        const nodeId = opReader.readU32();
        const propCount = opReader.readU16();
        const props = decodeTlvList(opReader, propCount, strings);
        if (opReader.remaining !== 0) {
          throw new WireDecodeError("Trailing bytes in PATCH_PROPS");
        }
        ops.push({ op: Opcode.PATCH_PROPS, nodeId, props });
        break;
      }
      case Opcode.SET_TEXT: {
        if (opByteLen !== 12) throw new WireDecodeError("Invalid SET_TEXT length");
        const nodeId = opReader.readU32();
        const runTableRef = opReader.readU32();
        const expectedRevision = opReader.readU32();
        const text = strings[runTableRef];
        if (text === undefined) {
          throw new WireDecodeError(`SET_TEXT string ref out of bounds: ${runTableRef}`);
        }
        ops.push({ op: Opcode.SET_TEXT, nodeId, runTableRef, text, expectedRevision });
        break;
      }
      case Opcode.REORDER_CHILDREN: {
        const parentId = opReader.readU32();
        const count = opReader.readU32();
        if (opReader.remaining !== count * 4) {
          throw new WireDecodeError("REORDER_CHILDREN count does not match byte length");
        }
        const childIds: number[] = [];
        for (let c = 0; c < count; c++) {
          childIds.push(opReader.readU32());
        }
        ops.push({ op: Opcode.REORDER_CHILDREN, parentId, childIds });
        break;
      }
      case Opcode.MOVE_NODE: {
        if (opByteLen !== 12) throw new WireDecodeError("Invalid MOVE_NODE length");
        ops.push({
          op: Opcode.MOVE_NODE,
          nodeId: opReader.readU32(),
          newParentId: opReader.readU32(),
          newIndex: opReader.readU32(),
        });
        break;
      }
      case Opcode.DESTROY_SUBTREE: {
        if (opByteLen !== 4) throw new WireDecodeError("Invalid DESTROY_SUBTREE length");
        ops.push({ op: Opcode.DESTROY_SUBTREE, nodeId: opReader.readU32() });
        break;
      }
      case Opcode.BIND_HANDLER: {
        if (opByteLen !== 10) throw new WireDecodeError("Invalid BIND_HANDLER length");
        ops.push({
          op: Opcode.BIND_HANDLER,
          nodeId: opReader.readU32(),
          eventKind: opReader.readU16(),
          handlerId: opReader.readU32(),
        });
        break;
      }
      case Opcode.UNBIND_HANDLER: {
        if (opByteLen !== 6) throw new WireDecodeError("Invalid UNBIND_HANDLER length");
        ops.push({
          op: Opcode.UNBIND_HANDLER,
          nodeId: opReader.readU32(),
          eventKind: opReader.readU16(),
        });
        break;
      }
      default:
        throw new WireDecodeError(`Unknown opcode: 0x${opCode.toString(16)}`);
    }
  }

  if (r.offset !== opEnd) {
    throw new WireDecodeError("Opcode section has unconsumed trailing bytes");
  }

  return { protocolVersion, flags, commitSeq, ackEventSeq, ops, strings };
}

export function decodeControlMessage(bytes: Uint8Array): ControlMessage {
  const r = new ByteReader(bytes);
  const magic = r.readU32();
  if (magic !== CONTROL_MAGIC) {
    throw new WireDecodeError(`Invalid control message magic: 0x${magic.toString(16)}`);
  }
  const msgType = r.readU8();

  switch (msgType) {
    case ControlMsgType.UI_EVENT: {
      const handlerId = r.readU32();
      const nodeId = r.readU32();
      const eventKind = r.readU16();
      const eventSeq = r.readU32();
      const userGestureToken = r.readU64();
      const fieldCount = r.readU16();
      const fields = decodeTlvList(r, fieldCount, []);
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in UI_EVENT");
      return {
        type: ControlMsgType.UI_EVENT,
        handlerId,
        nodeId,
        eventKind,
        eventSeq,
        userGestureToken,
        fields,
      };
    }
    case ControlMsgType.HOST_UPDATE: {
      const viewportClass = r.readU8();
      const widthDp = r.readF32();
      const heightDp = r.readF32();
      const safeTop = r.readF32();
      const safeRight = r.readF32();
      const safeBottom = r.readF32();
      const safeLeft = r.readF32();
      const themeTokenSet = r.readU8();
      const dir = r.readU8();
      const visibilityState = r.readU8();
      const localeLen = r.readU16();
      const locale = r.readUtf8(localeLen);
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in HOST_UPDATE");
      return {
        type: ControlMsgType.HOST_UPDATE,
        viewportClass,
        widthDp,
        heightDp,
        safeTop,
        safeRight,
        safeBottom,
        safeLeft,
        themeTokenSet,
        dir,
        visibilityState,
        locale,
      };
    }
    case ControlMsgType.ACK_COMMIT: {
      const commitSeq = r.readU32();
      const grantedCredits = r.readU8();
      const applyDurationUs = r.readU32();
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in ACK_COMMIT");
      return { type: ControlMsgType.ACK_COMMIT, commitSeq, grantedCredits, applyDurationUs };
    }
    case ControlMsgType.CAP_CALL: {
      const reqId = r.readU32();
      const capId = r.readU16();
      const methodId = r.readU16();
      const userGestureToken = r.readU64();
      const payloadLen = r.readU32();
      const payload = r.readUtf8(payloadLen);
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in CAP_CALL");
      return { type: ControlMsgType.CAP_CALL, reqId, capId, methodId, userGestureToken, payload };
    }
    case ControlMsgType.CAP_RESULT: {
      const reqId = r.readU32();
      const status = r.readU16();
      const payloadLen = r.readU32();
      const payload = r.readUtf8(payloadLen);
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in CAP_RESULT");
      return { type: ControlMsgType.CAP_RESULT, reqId, status, payload };
    }
    case ControlMsgType.CAP_STREAM_CHUNK: {
      const reqId = r.readU32();
      const seq = r.readU32();
      const isFinal = r.readU8() !== 0;
      const payloadLen = r.readU32();
      const payload = r.readUtf8(payloadLen);
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in CAP_STREAM_CHUNK");
      return { type: ControlMsgType.CAP_STREAM_CHUNK, reqId, seq, isFinal, payload };
    }
    case ControlMsgType.CAP_CANCEL: {
      const reqId = r.readU32();
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in CAP_CANCEL");
      return { type: ControlMsgType.CAP_CANCEL, reqId };
    }
    case ControlMsgType.SURFACE_FRAME_TICK: {
      const nodeId = r.readU32();
      const frameSeq = r.readU32();
      const timestampMs = r.readF64();
      const widthDp = r.readF32();
      const heightDp = r.readF32();
      if (r.remaining !== 0) throw new WireDecodeError("Trailing bytes in SURFACE_FRAME_TICK");
      return {
        type: ControlMsgType.SURFACE_FRAME_TICK,
        nodeId,
        frameSeq,
        timestampMs,
        widthDp,
        heightDp,
      };
    }
    default:
      throw new WireDecodeError(`Unknown control message type: 0x${msgType.toString(16)}`);
  }
}
