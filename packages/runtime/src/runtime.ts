import {
  CapId,
  CapStatus,
  ControlMsgType,
  CreditTracker,
  Direction,
  EventFieldId,
  EventKind,
  Opcode,
  ThemeTokenSet,
  TypeTag,
  ViewportClass,
  VisibilityState,
  decodeControlMessage,
  encodeCommit,
  encodeControlMessage,
  encodeSurface2dFrame,
  type PatchOpInput,
  type Surface2dCommand,
  type TlvEntry,
} from "@mezon/capp-wire";

export interface HostBridge {
  sendCommit(packet: Uint8Array): void;
  sendCapCall(packet: Uint8Array): void;
  sendSurfaceFrame?(packet: Uint8Array): void;
}

export interface SurfaceFrameTickPayload {
  nodeId: number;
  frameSeq: number;
  timestampMs: number;
  widthDp: number;
  heightDp: number;
}

export interface HostSnapshot {
  viewport: "compact" | "regular";
  widthDp: number;
  heightDp: number;
  safeArea: { top: number; right: number; bottom: number; left: number };
  theme: "light" | "dark" | "high-contrast";
  locale: string;
  dir: "ltr" | "rtl";
  visibility: "visible" | "hidden" | "suspended";
}

export interface DispatchedUiEvent {
  nodeId: number;
  handlerId: number;
  eventKind: number;
  eventSeq: number;
  gestureToken: string;
  value?: string;
  revision?: number;
  checked?: boolean;
  startIndex?: number;
  endIndex?: number;
  anchorKey?: string;
  key?: string;
}

export class CapabilityError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "CapabilityError";
  }
}

export interface HostUpdatePayload {
  host: HostSnapshot;
}

function viewportToName(v: number): "compact" | "regular" {
  return v === ViewportClass.COMPACT ? "compact" : "regular";
}

function themeToName(t: number): "light" | "dark" | "high-contrast" {
  if (t === ThemeTokenSet.DARK) return "dark";
  if (t === ThemeTokenSet.HIGH_CONTRAST) return "high-contrast";
  return "light";
}

function visibilityToName(v: number): "visible" | "hidden" | "suspended" {
  if (v === VisibilityState.HIDDEN) return "hidden";
  if (v === VisibilityState.SUSPENDED) return "suspended";
  return "visible";
}

export class CappRuntime {
  private nextNodeId = 1;
  private nextHandlerId = 1;
  private nextReqId = 1;
  private commitSeq = 0;
  private lastAckEventSeq = 0;
  private readonly credits = new CreditTracker(2);
  private pendingOps: PatchOpInput[] = [];
  private flushScheduled = false;

  // Reconciler key mappings live strictly in JS and never cross the wire.
  private readonly keyToNodeId = new Map<string, number>();
  private readonly nodeParent = new Map<number, number>();
  private readonly nodeChildren = new Map<number, number[]>([[0, []]]);
  private readonly handlers = new Map<number, (ev: DispatchedUiEvent) => void>();
  private readonly nodeHandlers = new Map<number, Map<number, number>>();
  private readonly inputRevisions = new Map<number, number>();

  private readonly pendingCapCalls = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private readonly streamListeners = new Map<number, (chunk: string, isFinal: boolean) => void>();
  private readonly surfaceFrameSeq = new Map<number, number>();
  private readonly surfaceFrameListeners = new Map<
    number,
    (tick: SurfaceFrameTickPayload) => void
  >();

  private mountHooks: Array<() => void | Promise<void>> = [];
  private hostUpdateHooks: Array<(host: HostSnapshot) => void> = [];
  private suspendHooks: Array<() => void | Promise<void>> = [];
  private resumeHooks: Array<() => void> = [];
  private unmountHooks: Array<() => void | Promise<void>> = [];

  private currentHost: HostSnapshot;

  constructor(
    private readonly bridge: HostBridge,
    initialHost?: Partial<HostSnapshot>
  ) {
    this.currentHost = {
      viewport: initialHost?.viewport ?? "regular",
      widthDp: initialHost?.widthDp ?? 800,
      heightDp: initialHost?.heightDp ?? 600,
      safeArea: initialHost?.safeArea ?? { top: 0, right: 0, bottom: 0, left: 0 },
      theme: initialHost?.theme ?? "light",
      locale: initialHost?.locale ?? "en-US",
      dir: initialHost?.dir ?? "ltr",
      visibility: initialHost?.visibility ?? "visible",
    };
  }

  get host(): HostSnapshot {
    return this.currentHost;
  }

  get availableCredits(): number {
    return this.credits.available;
  }

  get pendingOpCount(): number {
    return this.pendingOps.length;
  }

  onMount(cb: () => void | Promise<void>): void {
    this.mountHooks.push(cb);
  }

  onHostUpdate(cb: (host: HostSnapshot) => void): void {
    this.hostUpdateHooks.push(cb);
  }

  onSuspend(cb: () => void | Promise<void>): void {
    this.suspendHooks.push(cb);
  }

  onResume(cb: () => void): void {
    this.resumeHooks.push(cb);
  }

  onUnmount(cb: () => void | Promise<void>): void {
    this.unmountHooks.push(cb);
  }

  createNode(kind: number, parentId = 0, index?: number, localKey?: string): number {
    const nodeId = this.nextNodeId++;
    const siblings = this.nodeChildren.get(parentId);
    if (!siblings) {
      throw new Error(`Parent node ${parentId} does not exist in runtime`);
    }
    const insertIdx = index === undefined ? siblings.length : index;
    siblings.splice(insertIdx, 0, nodeId);
    this.nodeChildren.set(nodeId, []);
    this.nodeParent.set(nodeId, parentId);
    if (localKey !== undefined) {
      this.keyToNodeId.set(localKey, nodeId);
    }
    this.enqueue({ op: Opcode.CREATE_NODE, nodeId, kind, parentId, index: insertIdx });
    return nodeId;
  }

  getNodeIdByKey(localKey: string): number | undefined {
    return this.keyToNodeId.get(localKey);
  }

  getChildren(parentId: number): readonly number[] {
    return this.nodeChildren.get(parentId) ?? [];
  }

  patchProps(nodeId: number, props: TlvEntry[]): void {
    if (props.length === 0) return;
    this.enqueue({ op: Opcode.PATCH_PROPS, nodeId, props });
  }

  setText(nodeId: number, text: string, expectedRevision?: number): void {
    const rev = expectedRevision ?? this.inputRevisions.get(nodeId) ?? 0;
    this.enqueue({ op: Opcode.SET_TEXT, nodeId, text, expectedRevision: rev });
  }

  reorderChildren(parentId: number, childIds: number[]): void {
    this.nodeChildren.set(parentId, [...childIds]);
    this.enqueue({ op: Opcode.REORDER_CHILDREN, parentId, childIds: [...childIds] });
  }

  moveNode(nodeId: number, newParentId: number, newIndex: number): void {
    const oldParentId = this.nodeParent.get(nodeId);
    if (oldParentId !== undefined) {
      const oldSibs = this.nodeChildren.get(oldParentId);
      if (oldSibs) {
        const idx = oldSibs.indexOf(nodeId);
        if (idx !== -1) oldSibs.splice(idx, 1);
      }
    }
    const newSibs = this.nodeChildren.get(newParentId);
    if (!newSibs) throw new Error(`New parent ${newParentId} missing`);
    newSibs.splice(newIndex, 0, nodeId);
    this.nodeParent.set(nodeId, newParentId);
    this.enqueue({ op: Opcode.MOVE_NODE, nodeId, newParentId, newIndex });
  }

  destroySubtree(nodeId: number): void {
    if (nodeId === 0) throw new Error("Cannot destroy root node 0");
    const parentId = this.nodeParent.get(nodeId);
    if (parentId !== undefined) {
      const sibs = this.nodeChildren.get(parentId);
      if (sibs) {
        const idx = sibs.indexOf(nodeId);
        if (idx !== -1) sibs.splice(idx, 1);
      }
    }
    const stack = [nodeId];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const children = this.nodeChildren.get(cur) ?? [];
      for (const c of children) stack.push(c);
      this.nodeChildren.delete(cur);
      this.nodeParent.delete(cur);
      this.inputRevisions.delete(cur);
      this.surfaceFrameListeners.delete(cur);
      this.surfaceFrameSeq.delete(cur);
      const hm = this.nodeHandlers.get(cur);
      if (hm) {
        for (const hid of hm.values()) this.handlers.delete(hid);
        this.nodeHandlers.delete(cur);
      }
    }
    for (const [k, id] of this.keyToNodeId.entries()) {
      if (!this.nodeChildren.has(id)) {
        this.keyToNodeId.delete(k);
      }
    }
    this.enqueue({ op: Opcode.DESTROY_SUBTREE, nodeId });
  }

  bindHandler(
    nodeId: number,
    eventKind: number,
    fn: (ev: DispatchedUiEvent) => void
  ): number {
    let nodeMap = this.nodeHandlers.get(nodeId);
    if (!nodeMap) {
      nodeMap = new Map();
      this.nodeHandlers.set(nodeId, nodeMap);
    }
    const existing = nodeMap.get(eventKind);
    if (existing !== undefined) {
      this.handlers.set(existing, fn);
      return existing;
    }
    const handlerId = this.nextHandlerId++;
    nodeMap.set(eventKind, handlerId);
    this.handlers.set(handlerId, fn);
    this.enqueue({ op: Opcode.BIND_HANDLER, nodeId, eventKind, handlerId });
    return handlerId;
  }

  unbindHandler(nodeId: number, eventKind: number): void {
    const nodeMap = this.nodeHandlers.get(nodeId);
    if (!nodeMap) return;
    const existing = nodeMap.get(eventKind);
    if (existing !== undefined) {
      nodeMap.delete(eventKind);
      this.handlers.delete(existing);
      this.enqueue({ op: Opcode.UNBIND_HANDLER, nodeId, eventKind });
    }
  }

  getInputRevision(nodeId: number): number {
    return this.inputRevisions.get(nodeId) ?? 0;
  }

  submitSurface2dFrame(nodeId: number, commands: Surface2dCommand[]): Uint8Array {
    const nextSeq = (this.surfaceFrameSeq.get(nodeId) ?? 0) + 1;
    this.surfaceFrameSeq.set(nodeId, nextSeq);
    const packet = encodeSurface2dFrame({ nodeId, frameSeq: nextSeq, commands });
    this.bridge.sendSurfaceFrame?.(packet);
    return packet;
  }

  bindSurfaceFrameTick(
    nodeId: number,
    fn: (tick: SurfaceFrameTickPayload) => void
  ): void {
    this.surfaceFrameListeners.set(nodeId, fn);
  }

  unbindSurfaceFrameTick(nodeId: number): void {
    this.surfaceFrameListeners.delete(nodeId);
    this.surfaceFrameSeq.delete(nodeId);
  }

  private enqueue(op: PatchOpInput): void {
    this.pendingOps.push(op);
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flushScheduled = false;
        this.flushNow();
      });
    }
  }

  flushNow(): Uint8Array | null {
    if (this.pendingOps.length === 0 || !this.credits.canSend()) {
      return null;
    }
    const packet = encodeCommit(this.commitSeq + 1, this.lastAckEventSeq, this.pendingOps);
    this.credits.consume();
    this.commitSeq += 1;
    this.pendingOps = [];
    this.bridge.sendCommit(packet);
    return packet;
  }

  callCapability<T = unknown>(
    capId: number,
    methodId: number,
    payload: unknown,
    gestureToken?: string
  ): Promise<T> {
    const reqId = this.nextReqId++;
    const tokenBig = gestureToken ? BigInt(gestureToken) : 0n;
    const msg = encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId,
      capId,
      methodId,
      userGestureToken: tokenBig,
      payload: JSON.stringify(payload ?? {}),
    });

    return new Promise<T>((resolve, reject) => {
      this.pendingCapCalls.set(reqId, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      this.bridge.sendCapCall(msg);
    });
  }

  subscribeStream(
    capId: number,
    methodId: number,
    payload: unknown,
    onChunk: (chunk: string, isFinal: boolean) => void
  ): { reqId: number; cancel: () => void } {
    const reqId = this.nextReqId++;
    this.streamListeners.set(reqId, onChunk);
    const msg = encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId,
      capId,
      methodId,
      userGestureToken: 0n,
      payload: JSON.stringify(payload ?? {}),
    });
    this.bridge.sendCapCall(msg);
    return {
      reqId,
      cancel: () => {
        this.streamListeners.delete(reqId);
        this.bridge.sendCapCall(
          encodeControlMessage({ type: ControlMsgType.CAP_CANCEL, reqId })
        );
      },
    };
  }

  receiveHostMessage(bytes: Uint8Array): void {
    const msg = decodeControlMessage(bytes);
    switch (msg.type) {
      case ControlMsgType.ACK_COMMIT:
        this.credits.ack(msg.grantedCredits);
        if (this.pendingOps.length > 0 && this.credits.canSend()) {
          this.flushNow();
        }
        break;

      case ControlMsgType.HOST_UPDATE:
        this.currentHost = {
          viewport: viewportToName(msg.viewportClass),
          widthDp: msg.widthDp,
          heightDp: msg.heightDp,
          safeArea: {
            top: msg.safeTop,
            right: msg.safeRight,
            bottom: msg.safeBottom,
            left: msg.safeLeft,
          },
          theme: themeToName(msg.themeTokenSet),
          locale: msg.locale,
          dir: msg.dir === Direction.RTL ? "rtl" : "ltr",
          visibility: visibilityToName(msg.visibilityState),
        };
        for (const cb of this.hostUpdateHooks) cb(this.currentHost);
        break;

      case ControlMsgType.UI_EVENT: {
        this.lastAckEventSeq = msg.eventSeq;
        const ev: DispatchedUiEvent = {
          nodeId: msg.nodeId,
          handlerId: msg.handlerId,
          eventKind: msg.eventKind,
          eventSeq: msg.eventSeq,
          gestureToken:
            msg.userGestureToken === 0n ? "" : `0x${msg.userGestureToken.toString(16)}`,
        };
        for (const f of msg.fields) {
          if (!f.value) continue;
          if (f.propId === EventFieldId.VALUE && f.value.tag === TypeTag.INLINE_UTF8) {
            ev.value = f.value.value;
          } else if (f.propId === EventFieldId.REVISION && f.value.tag === TypeTag.U32) {
            ev.revision = f.value.value;
          } else if (f.propId === EventFieldId.CHECKED && f.value.tag === TypeTag.BOOL) {
            ev.checked = f.value.value;
          } else if (f.propId === EventFieldId.START_INDEX && f.value.tag === TypeTag.I32) {
            ev.startIndex = f.value.value;
          } else if (f.propId === EventFieldId.END_INDEX && f.value.tag === TypeTag.I32) {
            ev.endIndex = f.value.value;
          } else if (f.propId === EventFieldId.ANCHOR_KEY && f.value.tag === TypeTag.INLINE_UTF8) {
            ev.anchorKey = f.value.value;
          } else if (f.propId === EventFieldId.KEY && f.value.tag === TypeTag.INLINE_UTF8) {
            ev.key = f.value.value;
          }
        }
        if (msg.eventKind === EventKind.CHANGE && ev.revision !== undefined) {
          this.inputRevisions.set(msg.nodeId, ev.revision);
        }
        const fn = this.handlers.get(msg.handlerId);
        if (fn) fn(ev);
        break;
      }

      case ControlMsgType.CAP_RESULT: {
        const pending = this.pendingCapCalls.get(msg.reqId);
        if (!pending) {
          if (msg.status !== CapStatus.OK) {
            this.streamListeners.delete(msg.reqId);
          }
          break;
        }
        this.pendingCapCalls.delete(msg.reqId);
        let parsed: unknown = null;
        try {
          parsed = msg.payload ? JSON.parse(msg.payload) : null;
        } catch {
          parsed = msg.payload;
        }
        if (msg.status === CapStatus.OK) {
          pending.resolve(parsed);
        } else {
          const errMsg =
            parsed && typeof parsed === "object" && "error" in parsed
              ? String((parsed as { error: unknown }).error)
              : `Capability call failed with status ${msg.status}`;
          pending.reject(new CapabilityError(msg.status, errMsg));
        }
        break;
      }

      case ControlMsgType.CAP_STREAM_CHUNK: {
        const listener = this.streamListeners.get(msg.reqId);
        if (listener) {
          listener(msg.payload, msg.isFinal);
          if (msg.isFinal) this.streamListeners.delete(msg.reqId);
        }
        break;
      }

      case ControlMsgType.CAP_CANCEL:
        this.streamListeners.delete(msg.reqId);
        break;

      case ControlMsgType.SURFACE_FRAME_TICK: {
        const listener = this.surfaceFrameListeners.get(msg.nodeId);
        if (listener) {
          listener({
            nodeId: msg.nodeId,
            frameSeq: msg.frameSeq,
            timestampMs: msg.timestampMs,
            widthDp: msg.widthDp,
            heightDp: msg.heightDp,
          });
        }
        break;
      }
    }
  }

  async triggerMount(): Promise<void> {
    for (const h of this.mountHooks) {
      await h();
    }
    this.flushNow();
  }

  async triggerSuspend(deadlineMs = 200): Promise<void> {
    const work = Promise.all(this.suspendHooks.map((h) => Promise.resolve(h())));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deadlineMs);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    this.flushNow();
  }

  triggerResume(): void {
    for (const h of this.resumeHooks) h();
  }

  async triggerUnmount(): Promise<void> {
    const work = Promise.all(this.unmountHooks.map((h) => Promise.resolve(h())));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 100);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    this.flushNow();
  }

  log(level: "debug" | "info" | "warn" | "error", message: string, meta?: Record<string, unknown>): void {
    const msg = encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 0,
      capId: CapId.LOG,
      methodId: 1,
      userGestureToken: 0n,
      payload: JSON.stringify({ level, message, meta }),
    });
    this.bridge.sendCapCall(msg);
  }
}
