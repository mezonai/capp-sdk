import {
  NodeKind,
  Opcode,
  PropId,
  STANDARD_LIMITS,
  TypeTag,
  type WireLimits,
} from "./constants.js";
import { decodeCommit } from "./decoder.js";
import type { DecodedTlvValue } from "./encoder.js";

export interface HostNode {
  id: number;
  kind: number;
  parentId: number | null;
  children: number[];
  props: Map<number, DecodedTlvValue>;
  text: string;
  inputRevision: number;
  imeComposing: boolean;
  handlers: Map<number, number>;
}

export class HostValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostValidationError";
  }
}

export interface CommitDiff {
  created: number[];
  updatedProps: number[];
  updatedText: number[];
  reorderedParents: number[];
  moved: Array<{ nodeId: number; oldParentId: number; newParentId: number }>;
  destroyed: number[];
}

const KNOWN_PROP_IDS = new Set<number>(Object.values(PropId));
const NON_NEGATIVE_FLOAT_PROPS = new Set<number>([
  PropId.WEIGHT,
  PropId.GAP,
  PropId.PADDING,
  PropId.PADDING_X,
  PropId.PADDING_Y,
  PropId.PADDING_START,
  PropId.PADDING_END,
  PropId.PADDING_TOP,
  PropId.PADDING_BOTTOM,
  PropId.MIN_WIDTH,
  PropId.MAX_WIDTH,
  PropId.MIN_HEIGHT,
  PropId.MAX_HEIGHT,
  PropId.ESTIMATED_ITEM_SIZE,
]);

const SIZE_PROPS = new Set<number>([
  PropId.WIDTH,
  PropId.HEIGHT,
  PropId.MIN_WIDTH,
  PropId.MAX_WIDTH,
  PropId.MIN_HEIGHT,
  PropId.MAX_HEIGHT,
]);

function cloneNode(node: HostNode): HostNode {
  return {
    id: node.id,
    kind: node.kind,
    parentId: node.parentId,
    children: [...node.children],
    props: new Map(node.props),
    text: node.text,
    inputRevision: node.inputRevision,
    imeComposing: node.imeComposing,
    handlers: new Map(node.handlers),
  };
}

function validatePropValue(tlv: DecodedTlvValue): void {
  if (!KNOWN_PROP_IDS.has(tlv.propId)) {
    // Unknown prop_id: cleanly skipped for forward compatibility.
    return;
  }
  const v = tlv.value;
  if (!v) return;
  if (v.tag === TypeTag.F32) {
    if (!Number.isFinite(v.value)) {
      throw new HostValidationError(`Non-finite float in prop ${tlv.propId}`);
    }
    if (NON_NEGATIVE_FLOAT_PROPS.has(tlv.propId) && v.value < 0) {
      throw new HostValidationError(`Negative float in prop ${tlv.propId}: ${v.value}`);
    }
  } else if (v.tag === TypeTag.SIZE_SPEC) {
    if (v.mode === 2) {
      const dp = v.dp ?? NaN;
      if (!Number.isFinite(dp) || dp < 0) {
        throw new HostValidationError(`Invalid SIZE_SPEC dp in prop ${tlv.propId}: ${dp}`);
      }
    }
    if (!SIZE_PROPS.has(tlv.propId) && v.mode !== 2) {
      // Allow hug/fill/dp on size props cleanly; reject non-finite dp above.
    }
  } else if (v.tag === TypeTag.I32) {
    if (
      (tlv.propId === PropId.ITEM_COUNT ||
        tlv.propId === PropId.OVERSCAN_COUNT ||
        tlv.propId === PropId.MAX_LENGTH ||
        tlv.propId === PropId.VIDEO_FIT ||
        tlv.propId === PropId.VIDEO_QUALITY) &&
      v.value < 0
    ) {
      throw new HostValidationError(`Negative count in prop ${tlv.propId}: ${v.value}`);
    }
  }
}

export class HostTree {
  private nodes = new Map<number, HostNode>();
  private lastCommitSeq = 0;
  private consecutiveFailures = 0;
  private quarantined = false;

  constructor(public readonly limits: WireLimits = STANDARD_LIMITS) {
    this.nodes.set(0, {
      id: 0,
      kind: NodeKind.ROOT,
      parentId: null,
      children: [],
      props: new Map(),
      text: "",
      inputRevision: 0,
      imeComposing: false,
      handlers: new Map(),
    });
  }

  get isQuarantined(): boolean {
    return this.quarantined;
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  get commitSeq(): number {
    return this.lastCommitSeq;
  }

  getNode(id: number): HostNode | undefined {
    return this.nodes.get(id);
  }

  setInputState(nodeId: number, text: string, revision: number, imeComposing: boolean): void {
    const node = this.nodes.get(nodeId);
    if (!node || node.kind !== NodeKind.INPUT) return;
    node.text = text;
    node.inputRevision = revision;
    node.imeComposing = imeComposing;
  }

  private countHandlers(map: Map<number, HostNode>): number {
    let total = 0;
    for (const n of map.values()) total += n.handlers.size;
    return total;
  }

  private depthOf(map: Map<number, HostNode>, nodeId: number): number {
    let depth = 0;
    let cur: number | null = nodeId;
    while (cur !== null && cur !== 0) {
      depth += 1;
      if (depth > this.limits.maxTreeDepth) {
        throw new HostValidationError(`Tree depth exceeds ${this.limits.maxTreeDepth}`);
      }
      cur = map.get(cur)?.parentId ?? null;
    }
    return depth;
  }

  private validateSubtreeDepths(map: Map<number, HostNode>, nodeId: number, baseDepth: number): void {
    if (baseDepth > this.limits.maxTreeDepth) {
      throw new HostValidationError(`Tree depth exceeds ${this.limits.maxTreeDepth}`);
    }
    const n = map.get(nodeId);
    if (!n) return;
    for (const cid of n.children) {
      this.validateSubtreeDepths(map, cid, baseDepth + 1);
    }
  }

  applyCommitBytes(packetBytes: Uint8Array): CommitDiff {
    if (this.quarantined) {
      throw new HostValidationError("HostTree instance is quarantined after repeated invalid commits");
    }

    try {
      const packet = decodeCommit(packetBytes, this.limits);
      if (packet.commitSeq !== this.lastCommitSeq + 1) {
        throw new HostValidationError(
          `Expected commit_seq ${this.lastCommitSeq + 1}, got ${packet.commitSeq}`
        );
      }

      // Stage into a cloned node table so any validation error leaves live state intact.
      const staged = new Map<number, HostNode>();
      for (const [id, node] of this.nodes) {
        staged.set(id, cloneNode(node));
      }

      const diff: CommitDiff = {
        created: [],
        updatedProps: [],
        updatedText: [],
        reorderedParents: [],
        moved: [],
        destroyed: [],
      };

      let handlerCount = this.countHandlers(staged);
      let videoTileCount = 0;
      for (const n of staged.values()) {
        if (n.kind === NodeKind.VIDEO_TILE) videoTileCount += 1;
      }

      for (const op of packet.ops) {
        switch (op.op) {
          case Opcode.CREATE_NODE: {
            if (op.nodeId === 0) {
              throw new HostValidationError("Cannot create reserved root node 0");
            }
            if (staged.has(op.nodeId)) {
              throw new HostValidationError(`Duplicate node_id: ${op.nodeId}`);
            }
            if (op.kind < NodeKind.COLUMN || op.kind > NodeKind.VIDEO_TILE) {
              throw new HostValidationError(`Unknown or forbidden node kind: ${op.kind}`);
            }
            const parent = staged.get(op.parentId);
            if (!parent) {
              throw new HostValidationError(`Missing parent_id ${op.parentId} in CREATE_NODE`);
            }
            if (op.index > parent.children.length) {
              throw new HostValidationError(
                `CREATE_NODE index ${op.index} out of bounds for parent ${op.parentId} (${parent.children.length})`
              );
            }
            if (staged.size >= this.limits.maxNodes) {
              throw new HostValidationError(`Node count exceeds limit ${this.limits.maxNodes}`);
            }
            if (op.kind === NodeKind.VIDEO_TILE) {
              if (videoTileCount >= this.limits.maxVideoTiles) {
                throw new HostValidationError(
                  `Video tile count exceeds limit ${this.limits.maxVideoTiles}`
                );
              }
              videoTileCount += 1;
            }
            const parentDepth = this.depthOf(staged, op.parentId);
            if (parentDepth + 1 > this.limits.maxTreeDepth) {
              throw new HostValidationError(`Tree depth exceeds ${this.limits.maxTreeDepth}`);
            }
            const newNode: HostNode = {
              id: op.nodeId,
              kind: op.kind,
              parentId: op.parentId,
              children: [],
              props: new Map(),
              text: "",
              inputRevision: 0,
              imeComposing: false,
              handlers: new Map(),
            };
            staged.set(op.nodeId, newNode);
            parent.children.splice(op.index, 0, op.nodeId);
            diff.created.push(op.nodeId);
            break;
          }

          case Opcode.PATCH_PROPS: {
            const node = staged.get(op.nodeId);
            if (!node) {
              throw new HostValidationError(`PATCH_PROPS target missing: ${op.nodeId}`);
            }
            for (const prop of op.props) {
              validatePropValue(prop);
              if (!KNOWN_PROP_IDS.has(prop.propId)) continue;
              if (prop.value?.tag === TypeTag.UNSET) {
                node.props.delete(prop.propId);
              } else {
                node.props.set(prop.propId, prop);
              }
            }
            diff.updatedProps.push(op.nodeId);
            break;
          }

          case Opcode.SET_TEXT: {
            const node = staged.get(op.nodeId);
            if (!node) {
              throw new HostValidationError(`SET_TEXT target missing: ${op.nodeId}`);
            }
            if (node.kind === NodeKind.INPUT) {
              if (node.imeComposing || node.inputRevision !== op.expectedRevision) {
                // Conflict-safe drop: never overwrite newer user typing or active IME composition.
                break;
              }
            }
            node.text = op.text;
            diff.updatedText.push(op.nodeId);
            break;
          }

          case Opcode.REORDER_CHILDREN: {
            const parent = staged.get(op.parentId);
            if (!parent) {
              throw new HostValidationError(`REORDER_CHILDREN target missing: ${op.parentId}`);
            }
            if (op.childIds.length !== parent.children.length) {
              throw new HostValidationError("REORDER_CHILDREN length mismatch");
            }
            const existingSet = new Set(parent.children);
            const seen = new Set<number>();
            for (const cid of op.childIds) {
              if (!existingSet.has(cid) || seen.has(cid)) {
                throw new HostValidationError(
                  `REORDER_CHILDREN child_ids is not an exact permutation of parent ${op.parentId}`
                );
              }
              seen.add(cid);
            }
            parent.children = [...op.childIds];
            diff.reorderedParents.push(op.parentId);
            break;
          }

          case Opcode.MOVE_NODE: {
            if (op.nodeId === 0) {
              throw new HostValidationError("Cannot move root node 0");
            }
            const node = staged.get(op.nodeId);
            const newParent = staged.get(op.newParentId);
            if (!node || !newParent || node.parentId === null) {
              throw new HostValidationError("MOVE_NODE node or new_parent missing");
            }
            // Reject DAG cycle: newParentId cannot be nodeId or any descendant of nodeId.
            let walk: number | null = op.newParentId;
            while (walk !== null) {
              if (walk === op.nodeId) {
                throw new HostValidationError(
                  `MOVE_NODE cycle detected: ${op.newParentId} is inside subtree ${op.nodeId}`
                );
              }
              walk = staged.get(walk)?.parentId ?? null;
            }
            const oldParentId = node.parentId;
            const oldParent = staged.get(oldParentId)!;
            const oldIdx = oldParent.children.indexOf(op.nodeId);
            if (oldIdx !== -1) {
              oldParent.children.splice(oldIdx, 1);
            }
            if (op.newIndex > newParent.children.length) {
              throw new HostValidationError(
                `MOVE_NODE index ${op.newIndex} out of bounds for parent ${op.newParentId}`
              );
            }
            newParent.children.splice(op.newIndex, 0, op.nodeId);
            node.parentId = op.newParentId;
            const newDepth = this.depthOf(staged, op.nodeId);
            this.validateSubtreeDepths(staged, op.nodeId, newDepth);
            diff.moved.push({ nodeId: op.nodeId, oldParentId, newParentId: op.newParentId });
            break;
          }

          case Opcode.DESTROY_SUBTREE: {
            if (op.nodeId === 0) {
              throw new HostValidationError("Cannot destroy reserved root node 0");
            }
            const target = staged.get(op.nodeId);
            if (!target) {
              throw new HostValidationError(`DESTROY_SUBTREE target missing: ${op.nodeId}`);
            }
            if (target.parentId !== null) {
              const parent = staged.get(target.parentId);
              if (parent) {
                const idx = parent.children.indexOf(op.nodeId);
                if (idx !== -1) parent.children.splice(idx, 1);
              }
            }
            const stack = [op.nodeId];
            while (stack.length > 0) {
              const curId = stack.pop()!;
              const cur = staged.get(curId);
              if (!cur) continue;
              for (const cid of cur.children) stack.push(cid);
              handlerCount -= cur.handlers.size;
              if (cur.kind === NodeKind.VIDEO_TILE) {
                videoTileCount = Math.max(0, videoTileCount - 1);
              }
              staged.delete(curId);
              diff.destroyed.push(curId);
            }
            break;
          }

          case Opcode.BIND_HANDLER: {
            const node = staged.get(op.nodeId);
            if (!node) {
              throw new HostValidationError(`BIND_HANDLER target missing: ${op.nodeId}`);
            }
            if (!node.handlers.has(op.eventKind)) {
              if (handlerCount >= this.limits.maxHandlers) {
                throw new HostValidationError(`Handler count exceeds limit ${this.limits.maxHandlers}`);
              }
              handlerCount += 1;
            }
            node.handlers.set(op.eventKind, op.handlerId);
            break;
          }

          case Opcode.UNBIND_HANDLER: {
            const node = staged.get(op.nodeId);
            if (!node) {
              throw new HostValidationError(`UNBIND_HANDLER target missing: ${op.nodeId}`);
            }
            if (node.handlers.delete(op.eventKind)) {
              handlerCount -= 1;
            }
            break;
          }
        }
      }

      // Commit succeeds atomically.
      this.nodes = staged;
      this.lastCommitSeq = packet.commitSeq;
      this.consecutiveFailures = 0;
      return diff;
    } catch (err) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= 3) {
        this.quarantined = true;
      }
      throw err;
    }
  }
}
