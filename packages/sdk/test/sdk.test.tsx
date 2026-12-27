import test from "node:test";
import assert from "node:assert/strict";
import {
  ControlMsgType,
  EventKind,
  HostTree,
  NodeKind,
  Opcode,
  decodeCommit,
  decodeControlMessage,
  encodeControlMessage,
} from "@mezon/miniapp-wire";
import * as sdk from "../src/index.js";
import { For, Show, createSignal, defineApp, mountApp } from "../src/index.js";

test("SDK exports zero ambient caps singleton", () => {
  assert.equal("caps" in sdk, false);
});

test("reactive TSX mount, minimal single-node patch on signal update, keyed For reorder, and typed closures", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];

  const app = defineApp({
    setup(ctx) {
      const [count, setCount] = createSignal(0);
      const [items, setItems] = createSignal([
        { id: "a", label: "First" },
        { id: "b", label: "Second" },
      ]);

      return () => (
        <column gap="md" padding="md" surface="card" width="fill">
          <text key="counter" value={`Count: ${count()}`} variant="title" />
          <input key="note" placeholder="Write note..." />
          <For each={items()}>
            {(item) => (
              <button
                key={item.id}
                label={item.label}
                onPress={async (ev) => {
                  setCount((c) => c + 1);
                  if (item.id === "b") {
                    setItems([
                      { id: "b", label: "Second" },
                      { id: "a", label: "First" },
                    ]);
                  }
                  await ctx.caps.chat.postCard(
                    { title: `Clicked ${item.id}` },
                    { gestureToken: ev.gestureToken }
                  );
                }}
              />
            )}
          </For>
          <Show when={count() > 0}>
            <text key="badge" value="Active" />
          </Show>
        </column>
      );
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-1",
    platform: "web",
    hostVersion: "2.4.0",
    user: { scopedId: "u-1", displayName: "An" },
    channel: { scopedId: "c-1", type: "channel" },
    bridge: {
      sendCommit: (p) => commits.push(p),
      sendCapCall: (p) => capCalls.push(p),
    },
  });

  // Initial mount flush
  mounted.runtime.flushNow();
  assert.equal(commits.length, 1);

  const tree = new HostTree();
  tree.applyCommitBytes(commits[0]!);

  const counterNodeId = mounted.runtime.getNodeIdByKey("counter")!;
  const noteNodeId = mounted.runtime.getNodeIdByKey("note")!;
  const btnBId = mounted.runtime.getNodeIdByKey("b")!;
  assert.equal(tree.getNode(counterNodeId)?.text, "Count: 0");
  assert.equal(tree.getNode(noteNodeId)?.kind, NodeKind.INPUT);

  // Trigger button B press with gesture token
  const btnBHandlerId = tree.getNode(btnBId)?.handlers.get(EventKind.PRESS)!;
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: btnBHandlerId,
      nodeId: btnBId,
      eventKind: EventKind.PRESS,
      eventSeq: 1,
      userGestureToken: 0x9999n,
      fields: [],
    })
  );

  await Promise.resolve();
  assert.equal(commits.length, 2);
  const secondCommit = decodeCommit(commits[1]!);
  // Counter updated, badge created, children reordered — noteNodeId was NEVER destroyed/recreated!
  assert.equal(
    secondCommit.ops.some((op) => op.op === Opcode.DESTROY_SUBTREE),
    false
  );
  assert.equal(
    secondCommit.ops.some((op) => op.op === Opcode.REORDER_CHILDREN),
    true
  );
  tree.applyCommitBytes(commits[1]!);
  assert.equal(tree.getNode(counterNodeId)?.text, "Count: 1");
  assert.equal(tree.getNode(noteNodeId)?.kind, NodeKind.INPUT);

  // Verify gestureToken passed through CAP_CALL
  const sentCap = decodeControlMessage(capCalls[0]!);
  assert.equal(sentCap.type, ControlMsgType.CAP_CALL);
  if (sentCap.type === ControlMsgType.CAP_CALL) {
    assert.equal(sentCap.userGestureToken, 0x9999n);
  }
});
