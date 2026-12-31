import {
  EventKind,
  NodeKind,
  PropId,
  SizeMode,
  Surface2dOp,
  TOKEN_NAME_TO_ID,
  TypeTag,
  VideoFit,
  VideoQuality,
  type Surface2dCommand,
  type TlvEntry,
  type TlvValue,
} from "@mezon/capp-wire";
import { type DispatchedUiEvent, type CappRuntime } from "@mezon/capp-runtime";
import { expandStaticVNodes } from "./components.js";
import { createEffect } from "./signals.js";
import type { VNode } from "./jsx-runtime.js";
import type { InputHandle, Surface2dHandle, SurfaceFrameEvent } from "./types.js";

const NODE_KIND_MAP: Record<string, number> = {
  column: NodeKind.COLUMN,
  row: NodeKind.ROW,
  stack: NodeKind.STACK,
  spacer: NodeKind.SPACER,
  divider: NodeKind.DIVIDER,
  scrollList: NodeKind.SCROLL_LIST,
  text: NodeKind.TEXT,
  richText: NodeKind.RICH_TEXT,
  image: NodeKind.IMAGE,
  icon: NodeKind.ICON,
  button: NodeKind.BUTTON,
  input: NodeKind.INPUT,
  switch: NodeKind.SWITCH,
  modal: NodeKind.MODAL,
  popover: NodeKind.POPOVER,
  surface2d: NodeKind.SURFACE_2D,
  videoTile: NodeKind.VIDEO_TILE,
};

const PROP_NAME_MAP: Record<string, number> = {
  width: PropId.WIDTH,
  height: PropId.HEIGHT,
  weight: PropId.WEIGHT,
  gap: PropId.GAP,
  padding: PropId.PADDING,
  paddingX: PropId.PADDING_X,
  paddingY: PropId.PADDING_Y,
  paddingStart: PropId.PADDING_START,
  paddingEnd: PropId.PADDING_END,
  paddingTop: PropId.PADDING_TOP,
  paddingBottom: PropId.PADDING_BOTTOM,
  align: PropId.ALIGN,
  justify: PropId.JUSTIFY,
  overflow: PropId.OVERFLOW,
  minWidth: PropId.MIN_WIDTH,
  maxWidth: PropId.MAX_WIDTH,
  minHeight: PropId.MIN_HEIGHT,
  maxHeight: PropId.MAX_HEIGHT,
  surface: PropId.SURFACE,
  tone: PropId.TONE,
  border: PropId.BORDER,
  radius: PropId.RADIUS,
  variant: PropId.VARIANT,
  label: PropId.LABEL,
  placeholder: PropId.PLACEHOLDER,
  disabled: PropId.DISABLED,
  checked: PropId.CHECKED,
  maxLength: PropId.MAX_LENGTH,
  src: PropId.SRC,
  name: PropId.ICON_NAME,
  open: PropId.OPEN,
  itemCount: PropId.ITEM_COUNT,
  estimatedItemSize: PropId.ESTIMATED_ITEM_SIZE,
  overscanCount: PropId.OVERSCAN_COUNT,
  includeComposing: PropId.INCLUDE_COMPOSING,
  trackId: PropId.TRACK_ID,
  fit: PropId.VIDEO_FIT,
  mirror: PropId.MIRROR,
  quality: PropId.VIDEO_QUALITY,
  role: PropId.ROLE,
  accessibilityLabel: PropId.ACCESSIBILITY_LABEL,
  accessibilityHint: PropId.ACCESSIBILITY_HINT,
  liveRegion: PropId.LIVE_REGION,
  focusOrder: PropId.FOCUS_ORDER,
  enter: PropId.ENTER_MOTION,
  transition: PropId.TRANSITION_MOTION,
};

const EVENT_PROP_MAP: Record<string, number> = {
  onPress: EventKind.PRESS,
  onChange: EventKind.CHANGE,
  onSubmit: EventKind.SUBMIT,
  onVisibleRangeChange: EventKind.VISIBLE_RANGE_CHANGE,
  onFocus: EventKind.FOCUS,
  onBlur: EventKind.BLUR,
  onKey: EventKind.KEY,
  onDismiss: EventKind.DISMISS,
};

const ALIGN_MAP: Record<string, number> = { start: 0, center: 1, end: 2, stretch: 3 };
const JUSTIFY_MAP: Record<string, number> = { start: 0, center: 1, end: 2, "space-between": 3 };
const OVERFLOW_MAP: Record<string, number> = { visible: 0, clip: 1 };
const VIDEO_FIT_MAP: Record<string, number> = { cover: VideoFit.COVER, contain: VideoFit.CONTAIN };
const VIDEO_QUALITY_MAP: Record<string, number> = {
  auto: VideoQuality.AUTO,
  low: VideoQuality.LOW,
  medium: VideoQuality.MEDIUM,
  high: VideoQuality.HIGH,
};

function encodePropToTlv(
  propName: string,
  propId: number,
  raw: unknown,
  nodeKind?: number
): TlvValue {
  if (raw === undefined || raw === null) {
    return { tag: TypeTag.UNSET };
  }

  // Size specs (width, height, min/max dimensions)
  if (
    propId === PropId.WIDTH ||
    propId === PropId.HEIGHT ||
    propId === PropId.MIN_WIDTH ||
    propId === PropId.MAX_WIDTH ||
    propId === PropId.MIN_HEIGHT ||
    propId === PropId.MAX_HEIGHT
  ) {
    if (raw === "hug") return { tag: TypeTag.SIZE_SPEC, mode: SizeMode.HUG };
    if (raw === "fill") return { tag: TypeTag.SIZE_SPEC, mode: SizeMode.FILL };
    if (typeof raw === "number") return { tag: TypeTag.SIZE_SPEC, mode: SizeMode.DP, dp: raw };
  }

  if (propId === PropId.ALIGN && typeof raw === "string") {
    return { tag: TypeTag.I32, value: ALIGN_MAP[raw] ?? 0 };
  }
  if (propId === PropId.JUSTIFY && typeof raw === "string") {
    return { tag: TypeTag.I32, value: JUSTIFY_MAP[raw] ?? 0 };
  }
  if (propId === PropId.OVERFLOW && typeof raw === "string") {
    return { tag: TypeTag.I32, value: OVERFLOW_MAP[raw] ?? 0 };
  }
  if (propId === PropId.VIDEO_FIT && typeof raw === "string") {
    return { tag: TypeTag.I32, value: VIDEO_FIT_MAP[raw] ?? VideoFit.COVER };
  }
  if (propId === PropId.VIDEO_QUALITY && typeof raw === "string") {
    return { tag: TypeTag.I32, value: VIDEO_QUALITY_MAP[raw] ?? VideoQuality.AUTO };
  }

  // Semantic token lookup for surface, tone, border, radius, gap, padding*, variant (text)
  if (typeof raw === "string") {
    if (
      propId === PropId.SURFACE ||
      propId === PropId.TONE ||
      propId === PropId.BORDER ||
      propId === PropId.RADIUS ||
      propId === PropId.GAP ||
      propId === PropId.PADDING ||
      propId === PropId.PADDING_X ||
      propId === PropId.PADDING_Y ||
      propId === PropId.PADDING_START ||
      propId === PropId.PADDING_END ||
      propId === PropId.PADDING_TOP ||
      propId === PropId.PADDING_BOTTOM ||
      (propName === "variant" && (nodeKind === NodeKind.TEXT || nodeKind === NodeKind.RICH_TEXT))
    ) {
      let lookupKey = raw;
      if (propId === PropId.RADIUS && !raw.startsWith("radius.")) lookupKey = `radius.${raw}`;
      if (propId === PropId.BORDER && !raw.startsWith("border.")) lookupKey = `border.${raw}`;
      const tokenId = TOKEN_NAME_TO_ID[lookupKey] ?? TOKEN_NAME_TO_ID[raw];
      if (tokenId !== undefined) {
        return { tag: TypeTag.TOKEN_ID, value: tokenId };
      }
    }
    return { tag: TypeTag.STRING_REF, value: raw };
  }

  if (typeof raw === "boolean") {
    return { tag: TypeTag.BOOL, value: raw };
  }

  if (typeof raw === "number") {
    if (
      propId === PropId.MAX_LENGTH ||
      propId === PropId.ITEM_COUNT ||
      propId === PropId.OVERSCAN_COUNT ||
      propId === PropId.FOCUS_ORDER
    ) {
      return { tag: TypeTag.I32, value: raw };
    }
    return { tag: TypeTag.F32, value: raw };
  }

  return { tag: TypeTag.STRING_REF, value: String(raw) };
}

interface MountedSlot {
  nodeId: number;
  type: string;
  kind: number;
  key?: string;
  props: Record<string, unknown>;
  text?: string;
  handlerFns: Map<number, (ev: DispatchedUiEvent) => void>;
  propCleanups: Array<() => void>;
  children: MountedSlot[];
  surfaceHandle?: Surface2dHandle;
  onFrameCb?: (ev: SurfaceFrameEvent) => void;
  lastSurfaceRef?: unknown;
  lastInputRef?: unknown;
}

export class RetainedReconciler {
  private rootChildren: MountedSlot[] = [];

  constructor(private readonly runtime: CappRuntime) {}

  mount(renderFn: () => VNode): () => void {
    return createEffect(() => {
      const rootVNode = renderFn();
      const expanded = expandStaticVNodes([rootVNode]);
      this.rootChildren = this.reconcileList(0, this.rootChildren, expanded);
    });
  }

  private reconcileList(
    parentId: number,
    oldList: MountedSlot[],
    newVNodes: Array<{
      type: string;
      key?: string;
      props: Record<string, unknown>;
      children: VNode[];
    }>
  ): MountedSlot[] {
    const oldByKey = new Map<string, MountedSlot>();
    const unkeyedByType = new Map<string, MountedSlot[]>();
    const reused = new Set<MountedSlot>();

    for (const slot of oldList) {
      if (slot.key !== undefined) {
        oldByKey.set(`${slot.type}:${slot.key}`, slot);
      } else {
        const list = unkeyedByType.get(slot.type) ?? [];
        list.push(slot);
        unkeyedByType.set(slot.type, list);
      }
    }

    const nextList: MountedSlot[] = [];
    for (let i = 0; i < newVNodes.length; i++) {
      const vn = newVNodes[i]!;
      let matched: MountedSlot | undefined;
      if (vn.key !== undefined) {
        const keyToken = `${vn.type}:${vn.key}`;
        matched = oldByKey.get(keyToken);
        if (matched) {
          oldByKey.delete(keyToken);
        }
      } else {
        const queue = unkeyedByType.get(vn.type);
        if (queue && queue.length > 0) {
          matched = queue.shift();
        }
      }

      if (matched) {
        reused.add(matched);
        this.updateSlot(matched, vn);
        nextList.push(matched);
      } else {
        const created = this.createSlot(parentId, i, vn);
        nextList.push(created);
      }
    }

    // Destroy unused old slots first
    for (const oldSlot of oldList) {
      if (!reused.has(oldSlot)) {
        this.disposeSlot(oldSlot);
        this.runtime.destroySubtree(oldSlot.nodeId);
      }
    }

    // Check if host children order matches nextList; if not, emit REORDER_CHILDREN using numeric node IDs.
    const currentOrder = this.runtime.getChildren(parentId);
    const targetOrder = nextList.map((s) => s.nodeId);
    const needsReorder =
      currentOrder.length !== targetOrder.length ||
      currentOrder.some((id, idx) => id !== targetOrder[idx]);

    if (needsReorder && targetOrder.length > 1) {
      // Wait: newly created slots were inserted at `i`, which might displace existing indices if insertions happened mid-list.
      // Reordering by exact numeric nodeId list guarantees exact final order on host!
      if (currentOrder.length === targetOrder.length) {
        this.runtime.reorderChildren(parentId, targetOrder);
      }
    }

    return nextList;
  }

  private createSlot(
    parentId: number,
    index: number,
    vn: { type: string; key?: string; props: Record<string, unknown>; children: VNode[] }
  ): MountedSlot {
    const kind = NODE_KIND_MAP[vn.type];
    if (kind === undefined) {
      throw new Error(`Unknown primitive <${vn.type}>`);
    }
    const clampedIndex = Math.min(index, this.runtime.getChildren(parentId).length);
    const nodeId = this.runtime.createNode(kind, parentId, clampedIndex, vn.key);
    const slot: MountedSlot = {
      nodeId,
      type: vn.type,
      kind,
      key: vn.key,
      props: {},
      handlerFns: new Map(),
      propCleanups: [],
      children: [],
    };
    this.applySlotPropsAndEvents(slot, vn.props);
    const expandedChildren = expandStaticVNodes(vn.children);
    slot.children = this.reconcileList(nodeId, [], expandedChildren);
    return slot;
  }

  private updateSlot(
    slot: MountedSlot,
    vn: { type: string; key?: string; props: Record<string, unknown>; children: VNode[] }
  ): void {
    this.applySlotPropsAndEvents(slot, vn.props);
    const expandedChildren = expandStaticVNodes(vn.children);
    slot.children = this.reconcileList(slot.nodeId, slot.children, expandedChildren);
  }

  private disposeSlot(slot: MountedSlot): void {
    if (slot.kind === NodeKind.SURFACE_2D) {
      this.runtime.unbindSurfaceFrameTick(slot.nodeId);
    }
    for (const cleanup of slot.propCleanups) cleanup();
    slot.propCleanups.length = 0;
    for (const child of slot.children) this.disposeSlot(child);
  }

  private createSurface2dHandle(nodeId: number): Surface2dHandle {
    const queue: Surface2dCommand[] = [];
    const handle: Surface2dHandle = {
      clear(colorRgba) {
        queue.push({ op: Surface2dOp.CLEAR, colorRgba });
        return handle;
      },
      save() {
        queue.push({ op: Surface2dOp.SAVE });
        return handle;
      },
      restore() {
        queue.push({ op: Surface2dOp.RESTORE });
        return handle;
      },
      transform(a, b, c, d, tx, ty) {
        queue.push({ op: Surface2dOp.TRANSFORM, a, b, c, d, tx, ty });
        return handle;
      },
      clipRect(x, y, w, h) {
        queue.push({ op: Surface2dOp.CLIP_RECT, x, y, w, h });
        return handle;
      },
      fillRect(x, y, w, h, radius, colorRgba) {
        queue.push({ op: Surface2dOp.FILL_RECT, x, y, w, h, radius, colorRgba });
        return handle;
      },
      strokePath(opts) {
        queue.push({
          op: Surface2dOp.STROKE_PATH,
          strokeWidth: opts.strokeWidth,
          capJoin: opts.capJoin ?? 0,
          colorRgba: opts.colorRgba,
          verbs: opts.verbs,
          points: opts.points,
        });
        return handle;
      },
      drawText(opts) {
        queue.push({ op: Surface2dOp.DRAW_TEXT, ...opts });
        return handle;
      },
      blitAsset(opts) {
        queue.push({
          op: Surface2dOp.BLIT_ASSET,
          assetId: opts.assetId,
          sx: opts.sx,
          sy: opts.sy,
          sw: opts.sw,
          sh: opts.sh,
          dx: opts.dx,
          dy: opts.dy,
          dw: opts.dw,
          dh: opts.dh,
          alpha: opts.alpha ?? 1,
        });
        return handle;
      },
      flush: () => this.runtime.submitSurface2dFrame(nodeId, queue.splice(0, queue.length)),
    };
    return handle;
  }

  private applySlotPropsAndEvents(slot: MountedSlot, nextProps: Record<string, unknown>): void {
    for (const cleanup of slot.propCleanups) cleanup();
    slot.propCleanups.length = 0;

    // Handle inputRef for host-owned imperative updates
    if (
      slot.kind === NodeKind.INPUT &&
      typeof nextProps.inputRef === "function" &&
      slot.lastInputRef !== nextProps.inputRef
    ) {
      slot.lastInputRef = nextProps.inputRef;
      const handle: InputHandle = {
        setValue: (text: string) => {
          this.runtime.setText(slot.nodeId, text, this.runtime.getInputRevision(slot.nodeId));
        },
        getRevision: () => this.runtime.getInputRevision(slot.nodeId),
      };
      (nextProps.inputRef as (h: InputHandle) => void)(handle);
    }

    if (slot.kind === NodeKind.SURFACE_2D) {
      const surfaceHandle = (slot.surfaceHandle ??= this.createSurface2dHandle(slot.nodeId));
      if (typeof nextProps.surfaceRef === "function" && slot.lastSurfaceRef !== nextProps.surfaceRef) {
        slot.lastSurfaceRef = nextProps.surfaceRef;
        (nextProps.surfaceRef as (h: Surface2dHandle) => void)(surfaceHandle);
      }
      if (typeof nextProps.onFrame === "function") {
        const hadFrameCb = Boolean(slot.onFrameCb);
        slot.onFrameCb = nextProps.onFrame as (ev: SurfaceFrameEvent) => void;
        if (!hadFrameCb) {
          this.runtime.bindSurfaceFrameTick(slot.nodeId, (tick) => {
            slot.onFrameCb?.({ ...tick, surface: surfaceHandle });
          });
        }
      } else if (slot.onFrameCb) {
        slot.onFrameCb = undefined;
        this.runtime.unbindSurfaceFrameTick(slot.nodeId);
      }
    }

    const tlvPatch: TlvEntry[] = [];
    const seenKeys = new Set<string>();
    const seenEventKinds = new Set<number>();

    for (const [k, rawVal] of Object.entries(nextProps)) {
      if (k === "children" || k === "key" || k === "inputRef" || k === "surfaceRef" || k === "onFrame") continue;
      seenKeys.add(k);

      // Event handlers
      const eventKind = EVENT_PROP_MAP[k];
      if (eventKind !== undefined) {
        if (typeof rawVal === "function") {
          seenEventKinds.add(eventKind);
          const userFn = rawVal as (arg: any) => void;
          const wrapped = (ev: DispatchedUiEvent) => {
            if (eventKind === EventKind.PRESS || eventKind === EventKind.SUBMIT) {
              userFn({ nodeId: ev.nodeId, gestureToken: ev.gestureToken });
            } else if (eventKind === EventKind.CHANGE) {
              if (slot.kind === NodeKind.SWITCH) {
                userFn({ nodeId: ev.nodeId, checked: ev.checked ?? false });
              } else {
                userFn({
                  nodeId: ev.nodeId,
                  value: ev.value ?? "",
                  revision: ev.revision ?? 0,
                });
              }
            } else if (eventKind === EventKind.VISIBLE_RANGE_CHANGE) {
              userFn({
                nodeId: ev.nodeId,
                startIndex: ev.startIndex ?? 0,
                endIndex: ev.endIndex ?? 0,
                anchorKey: ev.anchorKey,
              });
            } else {
              userFn(ev);
            }
          };
          const hadHandler = slot.handlerFns.has(eventKind);
          slot.handlerFns.set(eventKind, wrapped);
          if (!hadHandler) {
            this.runtime.bindHandler(slot.nodeId, eventKind, (ev) => {
              slot.handlerFns.get(eventKind)?.(ev);
            });
          }
        } else if (slot.handlerFns.has(eventKind)) {
          slot.handlerFns.delete(eventKind);
          this.runtime.unbindHandler(slot.nodeId, eventKind);
        }
        continue;
      }

      // Text value on text/richText
      if (k === "value" && (slot.kind === NodeKind.TEXT || slot.kind === NodeKind.RICH_TEXT)) {
        if (typeof rawVal === "function") {
          const stop = createEffect(() => {
            const valStr = String((rawVal as () => unknown)() ?? "");
            if (slot.text !== valStr) {
              slot.text = valStr;
              this.runtime.setText(slot.nodeId, valStr, 0);
            }
          });
          slot.propCleanups.push(stop);
        } else {
          const valStr = rawVal === undefined ? "" : String(rawVal);
          if (slot.text !== valStr) {
            slot.text = valStr;
            this.runtime.setText(slot.nodeId, valStr, 0);
          }
        }
        continue;
      }

      const propId = PROP_NAME_MAP[k];
      if (propId === undefined) continue;

      if (typeof rawVal === "function") {
        const stop = createEffect(() => {
          const resolved = (rawVal as () => unknown)();
          if (!Object.is(slot.props[k], resolved)) {
            slot.props[k] = resolved;
            this.runtime.patchProps(slot.nodeId, [
              { propId, value: encodePropToTlv(k, propId, resolved, slot.kind) },
            ]);
          }
        });
        slot.propCleanups.push(stop);
      } else if (!Object.is(slot.props[k], rawVal)) {
        slot.props[k] = rawVal;
        tlvPatch.push({ propId, value: encodePropToTlv(k, propId, rawVal, slot.kind) });
      }
    }

    // Unbind any previously bound event handlers that disappeared from nextProps
    for (const prevKind of Array.from(slot.handlerFns.keys())) {
      if (!seenEventKinds.has(prevKind)) {
        slot.handlerFns.delete(prevKind);
        this.runtime.unbindHandler(slot.nodeId, prevKind);
      }
    }

    // Reset text value on text/richText if value prop disappeared
    if (
      !seenKeys.has("value") &&
      (slot.kind === NodeKind.TEXT || slot.kind === NodeKind.RICH_TEXT) &&
      slot.text !== undefined &&
      slot.text !== ""
    ) {
      slot.text = "";
      this.runtime.setText(slot.nodeId, "", 0);
    }

    // Unset any previously set prop that disappeared
    for (const prevKey of Object.keys(slot.props)) {
      if (!seenKeys.has(prevKey)) {
        const propId = PROP_NAME_MAP[prevKey];
        delete slot.props[prevKey];
        if (propId !== undefined) {
          tlvPatch.push({ propId, value: { tag: TypeTag.UNSET } });
        }
      }
    }

    if (tlvPatch.length > 0) {
      this.runtime.patchProps(slot.nodeId, tlvPatch);
    }
  }
}
