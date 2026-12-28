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
  Surface2dOp,
  PathVerb,
  ThemeTokenSet,
  TokenId,
  TypeTag,
  VideoFit,
  VideoQuality,
  VisibilityState,
  ViewportClass,
  decodeCommit,
  decodeControlMessage,
  decodeSurface2dFrame,
  encodeCommit,
  encodeControlMessage,
  encodeSurface2dFrame,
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

test("surface2d MZ2D round-trip, validation guards, and SURFACE_FRAME_TICK", () => {
  const bytes = encodeSurface2dFrame({
    nodeId: 42,
    frameSeq: 7,
    commands: [
      { op: Surface2dOp.CLEAR, colorRgba: 0x112233ff },
      { op: Surface2dOp.SAVE },
      { op: Surface2dOp.TRANSFORM, a: 1, b: 0, c: 0, d: 1, tx: 10, ty: 20 },
      { op: Surface2dOp.CLIP_RECT, x: 0, y: 0, w: 300, h: 180 },
      { op: Surface2dOp.FILL_RECT, x: 4, y: 4, w: 120, h: 40, radius: 8, colorRgba: 0x5865f2ff },
      {
        op: Surface2dOp.STROKE_PATH,
        strokeWidth: 2,
        capJoin: 1,
        colorRgba: 0xffffffff,
        verbs: [PathVerb.MOVE_TO, PathVerb.LINE_TO, PathVerb.CLOSE],
        points: [0, 0, 50, 50],
      },
      { op: Surface2dOp.DRAW_TEXT, x: 12, y: 24, sizeDp: 14, colorRgba: 0xffffffff, text: "FPS: 60" },
      { op: Surface2dOp.BLIT_ASSET, assetId: 1, sx: 0, sy: 0, sw: 32, sh: 32, dx: 8, dy: 8, dw: 32, dh: 32, alpha: 0.9 },
      { op: Surface2dOp.RESTORE },
    ],
  });

  const decoded = decodeSurface2dFrame(bytes);
  assert.equal(decoded.nodeId, 42);
  assert.equal(decoded.frameSeq, 7);
  assert.equal(decoded.commands.length, 9);
  assert.equal(decoded.commands[6]?.op, Surface2dOp.DRAW_TEXT);
  if (decoded.commands[6]?.op === Surface2dOp.DRAW_TEXT) {
    assert.equal(decoded.commands[6].text, "FPS: 60");
  }

  // Stack overflow & underflow rejected
  assert.throws(() =>
    encodeSurface2dFrame({
      nodeId: 42,
      frameSeq: 8,
      commands: Array.from({ length: 33 }, () => ({ op: Surface2dOp.SAVE })),
    })
  );
  assert.throws(() =>
    encodeSurface2dFrame({ nodeId: 42, frameSeq: 9, commands: [{ op: Surface2dOp.RESTORE }] })
  );
  assert.throws(() =>
    encodeSurface2dFrame({
      nodeId: 42,
      frameSeq: 10,
      commands: [{ op: Surface2dOp.FILL_RECT, x: Number.NaN, y: 0, w: 10, h: 10, radius: 0, colorRgba: 0 }],
    })
  );

  // SURFACE_FRAME_TICK reverse control message
  const tickBytes = encodeControlMessage({
    type: ControlMsgType.SURFACE_FRAME_TICK,
    nodeId: 42,
    frameSeq: 12,
    timestampMs: 1234.5,
    widthDp: 320,
    heightDp: 200,
  });
  const decTick = decodeControlMessage(tickBytes);
  assert.equal(decTick.type, ControlMsgType.SURFACE_FRAME_TICK);
  if (decTick.type === ControlMsgType.SURFACE_FRAME_TICK) {
    assert.equal(decTick.nodeId, 42);
    assert.equal(decTick.frameSeq, 12);
    assert.equal(decTick.timestampMs, 1234.5);
  }
});

test("videoTile encode/decode, maxVideoTiles limit, atomic rollback, and slot reclamation", () => {
  const tree = new HostTree({ ...STANDARD_LIMITS, maxVideoTiles: 2 });
  tree.applyCommitBytes(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.VIDEO_TILE, parentId: 1, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 2,
        props: [
          { propId: PropId.TRACK_ID, value: { tag: TypeTag.STRING_REF, value: "track-p1" } },
          { propId: PropId.VIDEO_FIT, value: { tag: TypeTag.I32, value: VideoFit.CONTAIN } },
          { propId: PropId.MIRROR, value: { tag: TypeTag.BOOL, value: true } },
          { propId: PropId.VIDEO_QUALITY, value: { tag: TypeTag.I32, value: VideoQuality.HIGH } },
        ],
      },
      { op: Opcode.CREATE_NODE, nodeId: 3, kind: NodeKind.VIDEO_TILE, parentId: 1, index: 1 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 3,
        props: [{ propId: PropId.TRACK_ID, value: { tag: TypeTag.STRING_REF, value: "track-p2" } }],
      },
    ])
  );

  assert.equal(tree.getNode(2)?.kind, NodeKind.VIDEO_TILE);
  const trackProp = tree.getNode(2)?.props.get(PropId.TRACK_ID)?.value;
  assert.equal(trackProp?.tag, TypeTag.STRING_REF);
  if (trackProp?.tag === TypeTag.STRING_REF) {
    assert.equal(trackProp.text, "track-p1");
  }

  // Exceeding maxVideoTiles atomically rolls back the entire commit (node 4 text must not persist)
  assert.throws(
    () =>
      tree.applyCommitBytes(
        encodeCommit(2, 0, [
          { op: Opcode.CREATE_NODE, nodeId: 4, kind: NodeKind.TEXT, parentId: 1, index: 2 },
          { op: Opcode.CREATE_NODE, nodeId: 5, kind: NodeKind.VIDEO_TILE, parentId: 1, index: 3 },
        ])
      ),
    HostValidationError
  );
  assert.equal(tree.getNode(4), undefined);
  assert.equal(tree.getNode(5), undefined);

  // Destroying an existing videoTile reclaims the slot
  tree.applyCommitBytes(encodeCommit(2, 0, [{ op: Opcode.DESTROY_SUBTREE, nodeId: 3 }]));
  tree.applyCommitBytes(
    encodeCommit(3, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 6, kind: NodeKind.VIDEO_TILE, parentId: 1, index: 1 },
    ])
  );
  assert.equal(tree.getNode(6)?.kind, NodeKind.VIDEO_TILE);
});
