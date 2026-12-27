import test from "node:test";
import assert from "node:assert/strict";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  EventFieldId,
  EventKind,
  HostTree,
  NodeKind,
  PropId,
  TypeTag,
  decodeCommit,
  decodeControlMessage,
  encodeControlMessage,
} from "@mezon/miniapp-wire";
import { CapabilityError, MiniAppRuntime } from "../src/index.js";

test("microtask coalescing & credit-based backpressure", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];
  const runtime = new MiniAppRuntime({
    sendCommit: (p) => commits.push(p),
    sendCapCall: (p) => capCalls.push(p),
  });

  // Multiple mutations in one turn coalesce into 1 commit
  const col = runtime.createNode(NodeKind.COLUMN);
  const t1 = runtime.createNode(NodeKind.TEXT, col);
  runtime.setText(t1, "A");
  runtime.setText(t1, "B");
  await Promise.resolve();

  assert.equal(commits.length, 1);
  assert.equal(runtime.availableCredits, 1);
  const decoded1 = decodeCommit(commits[0]!);
  assert.equal(decoded1.commitSeq, 1);
  assert.equal(decoded1.ops.length, 4);

  // Consume second credit
  runtime.setText(t1, "C");
  await Promise.resolve();
  assert.equal(commits.length, 2);
  assert.equal(runtime.availableCredits, 0);

  // Third batch stalls because credits == 0
  runtime.setText(t1, "D");
  runtime.patchProps(t1, [{ propId: PropId.DISABLED, value: { tag: TypeTag.BOOL, value: true } }]);
  await Promise.resolve();
  assert.equal(commits.length, 2);
  assert.equal(runtime.pendingOpCount, 2);

  // ACK_COMMIT restores credit and immediately flushes pending coalesced ops!
  runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.ACK_COMMIT,
      commitSeq: 1,
      grantedCredits: 1,
      applyDurationUs: 120,
    })
  );
  assert.equal(commits.length, 3);
  assert.equal(runtime.pendingOpCount, 0);

  const tree = new HostTree();
  for (const c of commits) tree.applyCommitBytes(c);
  assert.equal(tree.getNode(t1)?.text, "D");
});

test("handler dispatch with user_gesture_token, input revision tracking, and CAP_CALL RPC", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];
  const runtime = new MiniAppRuntime({
    sendCommit: (p) => commits.push(p),
    sendCapCall: (p) => capCalls.push(p),
  });

  const inputId = runtime.createNode(NodeKind.INPUT);
  let lastChange: { value?: string; revision?: number } = {};
  const changeHandlerId = runtime.bindHandler(inputId, EventKind.CHANGE, (ev) => {
    lastChange = { value: ev.value, revision: ev.revision };
  });

  const btnId = runtime.createNode(NodeKind.BUTTON);
  let pressedToken = "";
  const pressHandlerId = runtime.bindHandler(btnId, EventKind.PRESS, (ev) => {
    pressedToken = ev.gestureToken;
  });
  runtime.flushNow();

  // Host sends IME committed CHANGE event with revision 7
  runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: changeHandlerId,
      nodeId: inputId,
      eventKind: EventKind.CHANGE,
      eventSeq: 1,
      userGestureToken: 0n,
      fields: [
        { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: "tiếng Việt" } },
        { propId: EventFieldId.REVISION, value: { tag: TypeTag.U32, value: 7 } },
      ],
    })
  );
  assert.deepEqual(lastChange, { value: "tiếng Việt", revision: 7 });
  assert.equal(runtime.getInputRevision(inputId), 7);

  // Host sends PRESS with non-zero gesture token
  runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: pressHandlerId,
      nodeId: btnId,
      eventKind: EventKind.PRESS,
      eventSeq: 2,
      userGestureToken: 0xabcdefn,
      fields: [],
    })
  );
  assert.equal(pressedToken, "0xabcdef");

  // CAP_CALL round trip
  const p = runtime.callCapability<{ ok: boolean }>(CapId.CHAT, 2, { title: "Hi" }, pressedToken);
  const sent = decodeControlMessage(capCalls[0]!);
  assert.equal(sent.type, ControlMsgType.CAP_CALL);
  if (sent.type === ControlMsgType.CAP_CALL) {
    assert.equal(sent.userGestureToken, 0xabcdefn);
    runtime.receiveHostMessage(
      encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: sent.reqId,
        status: CapStatus.OK,
        payload: '{"ok":true}',
      })
    );
  }
  assert.deepEqual(await p, { ok: true });

  // Rejected CAP_CALL
  const pErr = runtime.callCapability(CapId.NET, 1, { url: "http://127.0.0.1" });
  const sent2 = decodeControlMessage(capCalls[1]!);
  if (sent2.type === ControlMsgType.CAP_CALL) {
    runtime.receiveHostMessage(
      encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: sent2.reqId,
        status: CapStatus.SSRF_BLOCKED,
        payload: '{"error":"SSRF blocked"}',
      })
    );
  }
  await assert.rejects(pErr, (err: unknown) => err instanceof CapabilityError && err.status === CapStatus.SSRF_BLOCKED);
});
