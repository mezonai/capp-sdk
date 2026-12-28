import {
  COMMIT_HEADER_SIZE,
  COMMIT_MAGIC,
  CONTROL_MAGIC,
  ControlMsgType,
  FLAG_HAS_STRING_TABLE,
  Opcode,
  PROTOCOL_VERSION,
  TypeTag,
} from "./constants.js";

export type TlvValue =
  | { tag: typeof TypeTag.UNSET }
  | { tag: typeof TypeTag.BOOL; value: boolean }
  | { tag: typeof TypeTag.I32; value: number }
  | { tag: typeof TypeTag.U32; value: number }
  | { tag: typeof TypeTag.F32; value: number }
  | { tag: typeof TypeTag.STRING_REF; value: string }
  | { tag: typeof TypeTag.TOKEN_ID; value: number }
  | { tag: typeof TypeTag.SIZE_SPEC; mode: number; dp?: number }
  | { tag: typeof TypeTag.INLINE_UTF8; value: string }
  | { tag: typeof TypeTag.TLV_STRUCT; fields: TlvEntry[] };

export interface TlvEntry {
  propId: number;
  value: TlvValue;
}

export interface DecodedTlvValue {
  propId: number;
  typeTag: number;
  rawBytes: Uint8Array;
  value?:
    | { tag: typeof TypeTag.UNSET }
    | { tag: typeof TypeTag.BOOL; value: boolean }
    | { tag: typeof TypeTag.I32; value: number }
    | { tag: typeof TypeTag.U32; value: number }
    | { tag: typeof TypeTag.F32; value: number }
    | { tag: typeof TypeTag.STRING_REF; index: number; text: string }
    | { tag: typeof TypeTag.TOKEN_ID; value: number }
    | { tag: typeof TypeTag.SIZE_SPEC; mode: number; dp?: number }
    | { tag: typeof TypeTag.INLINE_UTF8; value: string }
    | { tag: typeof TypeTag.TLV_STRUCT; fields: DecodedTlvValue[] };
}

export type PatchOpInput =
  | { op: typeof Opcode.CREATE_NODE; nodeId: number; kind: number; parentId: number; index: number }
  | { op: typeof Opcode.PATCH_PROPS; nodeId: number; props: TlvEntry[] }
  | { op: typeof Opcode.SET_TEXT; nodeId: number; text: string; expectedRevision: number }
  | { op: typeof Opcode.REORDER_CHILDREN; parentId: number; childIds: number[] }
  | { op: typeof Opcode.MOVE_NODE; nodeId: number; newParentId: number; newIndex: number }
  | { op: typeof Opcode.DESTROY_SUBTREE; nodeId: number }
  | { op: typeof Opcode.BIND_HANDLER; nodeId: number; eventKind: number; handlerId: number }
  | { op: typeof Opcode.UNBIND_HANDLER; nodeId: number; eventKind: number };

export type DecodedPatchOp =
  | { op: typeof Opcode.CREATE_NODE; nodeId: number; kind: number; parentId: number; index: number }
  | { op: typeof Opcode.PATCH_PROPS; nodeId: number; props: DecodedTlvValue[] }
  | { op: typeof Opcode.SET_TEXT; nodeId: number; runTableRef: number; text: string; expectedRevision: number }
  | { op: typeof Opcode.REORDER_CHILDREN; parentId: number; childIds: number[] }
  | { op: typeof Opcode.MOVE_NODE; nodeId: number; newParentId: number; newIndex: number }
  | { op: typeof Opcode.DESTROY_SUBTREE; nodeId: number }
  | { op: typeof Opcode.BIND_HANDLER; nodeId: number; eventKind: number; handlerId: number }
  | { op: typeof Opcode.UNBIND_HANDLER; nodeId: number; eventKind: number };

export interface CommitPacket {
  protocolVersion: number;
  flags: number;
  commitSeq: number;
  ackEventSeq: number;
  ops: DecodedPatchOp[];
  strings: string[];
}

export interface HostUpdateMessage {
  type: typeof ControlMsgType.HOST_UPDATE;
  viewportClass: number;
  widthDp: number;
  heightDp: number;
  safeTop: number;
  safeRight: number;
  safeBottom: number;
  safeLeft: number;
  themeTokenSet: number;
  dir: number;
  visibilityState: number;
  locale: string;
}

export interface AckCommitMessage {
  type: typeof ControlMsgType.ACK_COMMIT;
  commitSeq: number;
  grantedCredits: number;
  applyDurationUs: number;
}

export interface UiEventMessage {
  type: typeof ControlMsgType.UI_EVENT;
  handlerId: number;
  nodeId: number;
  eventKind: number;
  eventSeq: number;
  userGestureToken: bigint;
  fields: DecodedTlvValue[];
}

export interface CapCallMessage {
  type: typeof ControlMsgType.CAP_CALL;
  reqId: number;
  capId: number;
  methodId: number;
  userGestureToken: bigint;
  payload: string;
}

export interface CapResultMessage {
  type: typeof ControlMsgType.CAP_RESULT;
  reqId: number;
  status: number;
  payload: string;
}

export interface CapStreamChunkMessage {
  type: typeof ControlMsgType.CAP_STREAM_CHUNK;
  reqId: number;
  seq: number;
  isFinal: boolean;
  payload: string;
}

export interface CapCancelMessage {
  type: typeof ControlMsgType.CAP_CANCEL;
  reqId: number;
}

export interface SurfaceFrameTickMessage {
  type: typeof ControlMsgType.SURFACE_FRAME_TICK;
  nodeId: number;
  frameSeq: number;
  timestampMs: number;
  widthDp: number;
  heightDp: number;
}

export type ControlMessage =
  | UiEventMessage
  | HostUpdateMessage
  | AckCommitMessage
  | SurfaceFrameTickMessage
  | CapCallMessage
  | CapResultMessage
  | CapStreamChunkMessage
  | CapCancelMessage;

const utf8Encoder = new TextEncoder();

export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  private len = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  writeU8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.len, v & 0xff);
    this.len += 1;
  }

  writeU16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xffff, true);
    this.len += 2;
  }

  writeU32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }

  writeI32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.len, v | 0, true);
    this.len += 4;
  }

  writeF32(v: number): void {
    this.ensure(4);
    this.view.setFloat32(this.len, v, true);
    this.len += 4;
  }

  writeF64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.len, v, true);
    this.len += 8;
  }

  writeU64(v: bigint): void {
    this.ensure(8);
    this.view.setBigUint64(this.len, v, true);
    this.len += 8;
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.byteLength);
    this.buf.set(bytes, this.len);
    this.len += bytes.byteLength;
  }

  writeRawAtU32(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0, true);
  }

  writeRawAtU16(offset: number, v: number): void {
    this.view.setUint16(offset, v & 0xffff, true);
  }

  get length(): number {
    return this.len;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

export function encodeTlvEntry(
  writer: ByteWriter,
  entry: TlvEntry,
  internString?: (s: string) => number
): void {
  writer.writeU16(entry.propId);
  writer.writeU8(entry.value.tag);
  const lenOffset = writer.length;
  writer.writeU16(0);
  const start = writer.length;

  const val = entry.value;
  switch (val.tag) {
    case TypeTag.UNSET:
      break;
    case TypeTag.BOOL:
      writer.writeU8(val.value ? 1 : 0);
      break;
    case TypeTag.I32:
      writer.writeI32(val.value);
      break;
    case TypeTag.U32:
      writer.writeU32(val.value);
      break;
    case TypeTag.F32:
      writer.writeF32(val.value);
      break;
    case TypeTag.STRING_REF: {
      if (!internString) {
        throw new Error("STRING_REF requires a string table");
      }
      writer.writeU32(internString(val.value));
      break;
    }
    case TypeTag.TOKEN_ID:
      writer.writeU16(val.value);
      break;
    case TypeTag.SIZE_SPEC:
      writer.writeU8(val.mode);
      if (val.mode === 2) {
        writer.writeF32(val.dp ?? 0);
      }
      break;
    case TypeTag.INLINE_UTF8: {
      const encoded = utf8Encoder.encode(val.value);
      writer.writeBytes(encoded);
      break;
    }
    case TypeTag.TLV_STRUCT:
      writer.writeU16(val.fields.length);
      for (const f of val.fields) {
        encodeTlvEntry(writer, f, internString);
      }
      break;
  }

  const byteLen = writer.length - start;
  if (byteLen > 0xffff) {
    throw new Error(`TLV payload too large: ${byteLen}`);
  }
  writer.writeRawAtU16(lenOffset, byteLen);
}

export function encodeCommit(
  commitSeq: number,
  ackEventSeq: number,
  ops: PatchOpInput[]
): Uint8Array {
  const strings: string[] = [];
  const stringMap = new Map<string, number>();

  const internString = (s: string): number => {
    const existing = stringMap.get(s);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    strings.push(s);
    stringMap.set(s, idx);
    return idx;
  };

  const w = new ByteWriter(512);
  w.writeU32(COMMIT_MAGIC);
  w.writeU16(PROTOCOL_VERSION);
  const flagsOffset = w.length;
  w.writeU16(0);
  w.writeU32(commitSeq);
  w.writeU32(ackEventSeq);
  const strOffsetPos = w.length;
  w.writeU32(0);
  w.writeU32(ops.length);

  for (const op of ops) {
    w.writeU8(op.op);
    const lenPos = w.length;
    w.writeU16(0);
    const payloadStart = w.length;

    switch (op.op) {
      case Opcode.CREATE_NODE:
        w.writeU32(op.nodeId);
        w.writeU16(op.kind);
        w.writeU32(op.parentId);
        w.writeU32(op.index);
        break;
      case Opcode.PATCH_PROPS:
        w.writeU32(op.nodeId);
        w.writeU16(op.props.length);
        for (const p of op.props) {
          encodeTlvEntry(w, p, internString);
        }
        break;
      case Opcode.SET_TEXT:
        w.writeU32(op.nodeId);
        w.writeU32(internString(op.text));
        w.writeU32(op.expectedRevision);
        break;
      case Opcode.REORDER_CHILDREN:
        w.writeU32(op.parentId);
        w.writeU32(op.childIds.length);
        for (const cid of op.childIds) {
          w.writeU32(cid);
        }
        break;
      case Opcode.MOVE_NODE:
        w.writeU32(op.nodeId);
        w.writeU32(op.newParentId);
        w.writeU32(op.newIndex);
        break;
      case Opcode.DESTROY_SUBTREE:
        w.writeU32(op.nodeId);
        break;
      case Opcode.BIND_HANDLER:
        w.writeU32(op.nodeId);
        w.writeU16(op.eventKind);
        w.writeU32(op.handlerId);
        break;
      case Opcode.UNBIND_HANDLER:
        w.writeU32(op.nodeId);
        w.writeU16(op.eventKind);
        break;
    }

    const opLen = w.length - payloadStart;
    if (opLen > 0xffff) {
      throw new Error(`Opcode payload exceeds 65535 bytes: ${opLen}`);
    }
    w.writeRawAtU16(lenPos, opLen);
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
    w.writeRawAtU32(strOffsetPos, COMMIT_HEADER_SIZE === w.length ? COMMIT_HEADER_SIZE : w.length);
  }

  return w.toUint8Array();
}

export function encodeControlMessage(msg: {
  type: typeof ControlMsgType.UI_EVENT;
  handlerId: number;
  nodeId: number;
  eventKind: number;
  eventSeq: number;
  userGestureToken: bigint;
  fields: TlvEntry[];
} | HostUpdateMessage | AckCommitMessage | SurfaceFrameTickMessage | CapCallMessage | CapResultMessage | CapStreamChunkMessage | CapCancelMessage): Uint8Array {
  const w = new ByteWriter(128);
  w.writeU32(CONTROL_MAGIC);
  w.writeU8(msg.type);

  switch (msg.type) {
    case ControlMsgType.UI_EVENT:
      w.writeU32(msg.handlerId);
      w.writeU32(msg.nodeId);
      w.writeU16(msg.eventKind);
      w.writeU32(msg.eventSeq);
      w.writeU64(msg.userGestureToken);
      w.writeU16(msg.fields.length);
      for (const f of msg.fields) {
        encodeTlvEntry(w, f);
      }
      break;
    case ControlMsgType.HOST_UPDATE: {
      w.writeU8(msg.viewportClass);
      w.writeF32(msg.widthDp);
      w.writeF32(msg.heightDp);
      w.writeF32(msg.safeTop);
      w.writeF32(msg.safeRight);
      w.writeF32(msg.safeBottom);
      w.writeF32(msg.safeLeft);
      w.writeU8(msg.themeTokenSet);
      w.writeU8(msg.dir);
      w.writeU8(msg.visibilityState);
      const loc = utf8Encoder.encode(msg.locale);
      w.writeU16(loc.byteLength);
      w.writeBytes(loc);
      break;
    }
    case ControlMsgType.ACK_COMMIT:
      w.writeU32(msg.commitSeq);
      w.writeU8(msg.grantedCredits);
      w.writeU32(msg.applyDurationUs);
      break;
    case ControlMsgType.CAP_CALL: {
      w.writeU32(msg.reqId);
      w.writeU16(msg.capId);
      w.writeU16(msg.methodId);
      w.writeU64(msg.userGestureToken);
      const payload = utf8Encoder.encode(msg.payload);
      w.writeU32(payload.byteLength);
      w.writeBytes(payload);
      break;
    }
    case ControlMsgType.CAP_RESULT: {
      w.writeU32(msg.reqId);
      w.writeU16(msg.status);
      const payload = utf8Encoder.encode(msg.payload);
      w.writeU32(payload.byteLength);
      w.writeBytes(payload);
      break;
    }
    case ControlMsgType.CAP_STREAM_CHUNK: {
      w.writeU32(msg.reqId);
      w.writeU32(msg.seq);
      w.writeU8(msg.isFinal ? 1 : 0);
      const payload = utf8Encoder.encode(msg.payload);
      w.writeU32(payload.byteLength);
      w.writeBytes(payload);
      break;
    }
    case ControlMsgType.CAP_CANCEL:
      w.writeU32(msg.reqId);
      break;
    case ControlMsgType.SURFACE_FRAME_TICK:
      w.writeU32(msg.nodeId);
      w.writeU32(msg.frameSeq);
      w.writeF64(msg.timestampMs);
      w.writeF32(msg.widthDp);
      w.writeF32(msg.heightDp);
      break;
  }

  return w.toUint8Array();
}
