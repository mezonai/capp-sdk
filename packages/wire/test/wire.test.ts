import test from "node:test";
import assert from "node:assert/strict";
import {
  ByteWriter,
  CapId,
  ControlMsgType,
  CreditTracker,
  Direction,
  EventFieldId,
  EventKind,
  HostTree,
  HostValidationError,
  NodeKind,
  Opcode,
  PropId,
  SizeMode,
  STANDARD_LIMITS,
  ThemeTokenSet,
  TokenId,
  TypeTag,
  VisibilityState,
  ViewportClass,
  decodeCommit,
  decodeControlMessage,
  encodeCommit,
  encodeControlMessage,
} from "../src/index.js";

test("commit round-trip encode & decode with TLV and string deduplication", () => {
  const bytes = encodeCommit(1, 0, [
    { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
    {
      op: Opcode.PATCH_PROPS,
      nodeId: 1,
      props: [
        { propId: PropId.WIDTH, value: { tag: TypeTag.SIZE_SPEC, mode: SizeMode.FILL } },
        { propId: PropId.GAP, value: { tag: TypeTag.TOKEN_ID, value: TokenId.SPACE_MD } },
        { propId: PropId.SURFACE, value: { tag: TypeTag.TOKEN_ID, value: TokenId.SURFACE_CARD } },
      ],
    },
    { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.TEXT, parentId: 1, index: 0 },
    { op: Opcode.SET_TEXT, nodeId: 2, text: "Hello Mezon", expectedRevision: 0 },
    { op: Opcode.BIND_HANDLER, nodeId: 2, eventKind: EventKind.PRESS, handlerId: 42 },
  ]);

  const decoded = decodeCommit(bytes);
  assert.equal(decoded.commitSeq, 1);
  assert.equal(decoded.ops.length, 5);
  assert.deepEqual(decoded.strings, ["Hello Mezon"]);

  const tree = new HostTree();
  const diff = tree.applyCommitBytes(bytes);
  assert.deepEqual(diff.created, [1, 2]);
  assert.equal(tree.nodeCount, 3);
  assert.equal(tree.getNode(2)?.text, "Hello Mezon");
  assert.equal(tree.getNode(2)?.handlers.get(EventKind.PRESS), 42);
});

test("unknown TLV prop_id is skipped safely for forward compatibility", () => {
  const bytes = encodeCommit(1, 0, [
    { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.TEXT, parentId: 0, index: 0 },
    {
      op: Opcode.PATCH_PROPS,
      nodeId: 1,
      props: [
        { propId: 9999, value: { tag: TypeTag.I32, value: 123456 } },
        { propId: PropId.LABEL, value: { tag: TypeTag.STRING_REF, value: "Still Parsed" } },
      ],
    },
  ]);

  const tree = new HostTree();
  tree.applyCommitBytes(bytes);
  const labelProp = tree.getNode(1)?.props.get(PropId.LABEL);
  assert.equal(labelProp?.value?.tag, TypeTag.STRING_REF);
  if (labelProp?.value?.tag === TypeTag.STRING_REF) {
    assert.equal(labelProp.value.text, "Still Parsed");
  }
  assert.equal(tree.getNode(1)?.props.has(9999), false);
});

test("atomic rollback on DAG cycle, NaN, out-of-bounds, and DESTROY_SUBTREE(0)", () => {
  const tree = new HostTree({ ...STANDARD_LIMITS, maxNodes: 10, maxTreeDepth: 4 });
  tree.applyCommitBytes(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.COLUMN, parentId: 1, index: 0 },
    ])
  );

  // Commit 2 creates node 3 and then tries a cycle MOVE_NODE(1 under 2) -> must roll back node 3 too!
  assert.throws(
    () =>
      tree.applyCommitBytes(
        encodeCommit(2, 0, [
          { op: Opcode.CREATE_NODE, nodeId: 3, kind: NodeKind.TEXT, parentId: 0, index: 1 },
          { op: Opcode.MOVE_NODE, nodeId: 1, newParentId: 2, newIndex: 0 },
        ])
      ),
    HostValidationError
  );
  assert.equal(tree.getNode(3), undefined);
  assert.equal(tree.commitSeq, 1);

  // NaN rejection
  assert.throws(
    () =>
      tree.applyCommitBytes(
        encodeCommit(2, 0, [
          {
            op: Opcode.PATCH_PROPS,
            nodeId: 1,
            props: [{ propId: PropId.GAP, value: { tag: TypeTag.F32, value: Number.NaN } }],
          },
        ])
      ),
    HostValidationError
  );

  // 3rd consecutive failure triggers quarantine
  assert.throws(
    () => tree.applyCommitBytes(encodeCommit(2, 0, [{ op: Opcode.DESTROY_SUBTREE, nodeId: 0 }])),
    HostValidationError
  );
  assert.equal(tree.isQuarantined, true);
});

test("REORDER_CHILDREN requires exact numeric child permutation", () => {
  const tree = new HostTree();
  tree.applyCommitBytes(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.TEXT, parentId: 1, index: 0 },
      { op: Opcode.CREATE_NODE, nodeId: 3, kind: NodeKind.TEXT, parentId: 1, index: 1 },
    ])
  );
  tree.applyCommitBytes(
    encodeCommit(2, 0, [{ op: Opcode.REORDER_CHILDREN, parentId: 1, childIds: [3, 2] }])
  );
  assert.deepEqual(tree.getNode(1)?.children, [3, 2]);

  assert.throws(
    () =>
      tree.applyCommitBytes(
        encodeCommit(3, 0, [{ op: Opcode.REORDER_CHILDREN, parentId: 1, childIds: [3, 3] }])
      ),
    HostValidationError
  );
});

test("host-owned input drops stale SET_TEXT when revision mismatches or IME composing", () => {
  const tree = new HostTree();
  tree.applyCommitBytes(
    encodeCommit(1, 0, [{ op: Opcode.CREATE_NODE, nodeId: 5, kind: NodeKind.INPUT, parentId: 0, index: 0 }])
  );
  tree.setInputState(5, "tiếng", 4, true);

  // Stale revision dropped
  tree.applyCommitBytes(
    encodeCommit(2, 0, [{ op: Opcode.SET_TEXT, nodeId: 5, text: "stale", expectedRevision: 3 }])
  );
  assert.equal(tree.getNode(5)?.text, "tiếng");

  // Matching revision but IME active -> dropped
  tree.applyCommitBytes(
    encodeCommit(3, 0, [{ op: Opcode.SET_TEXT, nodeId: 5, text: "stale", expectedRevision: 4 }])
  );
  assert.equal(tree.getNode(5)?.text, "tiếng");

  // Committed IME + matching revision -> applied
  tree.setInputState(5, "tiếng", 4, false);
  tree.applyCommitBytes(
    encodeCommit(4, 0, [{ op: Opcode.SET_TEXT, nodeId: 5, text: "cleared", expectedRevision: 4 }])
  );
  assert.equal(tree.getNode(5)?.text, "cleared");
});

test("reverse control messages & credit tracker", () => {
  const uiEv = encodeControlMessage({
    type: ControlMsgType.UI_EVENT,
    handlerId: 7,
    nodeId: 2,
    eventKind: EventKind.CHANGE,
    eventSeq: 9,
    userGestureToken: 0x123456789abcdef0n,
    fields: [
      { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: "xin chào" } },
      { propId: EventFieldId.REVISION, value: { tag: TypeTag.U32, value: 3 } },
    ],
  });
  const decEv = decodeControlMessage(uiEv);
  assert.equal(decEv.type, ControlMsgType.UI_EVENT);
  if (decEv.type === ControlMsgType.UI_EVENT) {
    assert.equal(decEv.userGestureToken, 0x123456789abcdef0n);
    assert.equal(decEv.fields[0]?.value?.tag, TypeTag.INLINE_UTF8);
  }

  const hu = encodeControlMessage({
    type: ControlMsgType.HOST_UPDATE,
    viewportClass: ViewportClass.COMPACT,
    widthDp: 390,
    heightDp: 844,
    safeTop: 47,
    safeRight: 0,
    safeBottom: 34,
    safeLeft: 0,
    themeTokenSet: ThemeTokenSet.DARK,
    dir: Direction.RTL,
    visibilityState: VisibilityState.VISIBLE,
    locale: "vi-VN",
  });
  const decHu = decodeControlMessage(hu);
  assert.equal(decHu.type, ControlMsgType.HOST_UPDATE);
  if (decHu.type === ControlMsgType.HOST_UPDATE) {
    assert.equal(decHu.locale, "vi-VN");
    assert.equal(decHu.dir, Direction.RTL);
  }

  const capCall = encodeControlMessage({
    type: ControlMsgType.CAP_CALL,
    reqId: 11,
    capId: CapId.KV,
    methodId: 1,
    userGestureToken: 0n,
    payload: '{"key":"count"}',
  });
  const decCap = decodeControlMessage(capCall);
  assert.equal(decCap.type, ControlMsgType.CAP_CALL);

  const credits = new CreditTracker(2);
  assert.equal(credits.consume(), true);
  assert.equal(credits.consume(), true);
  assert.equal(credits.consume(), false);
  credits.ack(1);
  assert.equal(credits.available, 1);
  assert.ok(new ByteWriter().toUint8Array().length === 0);
});
