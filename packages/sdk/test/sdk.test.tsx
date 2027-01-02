import test from "node:test";
import assert from "node:assert/strict";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  EventKind,
  HostTree,
  NodeKind,
  Opcode,
  PropId,
  Surface2dOp,
  VideoFit,
  VideoQuality,
  decodeCommit,
  decodeControlMessage,
  decodeSurface2dFrame,
  encodeControlMessage,
} from "@mezon/capp-wire";
import * as sdk from "../src/index.js";
import { For, Show, buildHostSessionAssertion, createSignal, defineApp, mountApp, type Surface2dHandle } from "../src/index.js";
import { createAutoSessionClient } from "../src/host-auth.js";
import { generateMezonWebAppData, verifyMezonWebAppData } from "../src/server-auth.js";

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

test("SDK supports surface2d, media audio meter/picker, payments, and Core Wasm compute", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];
  const surfaceFrames: Uint8Array[] = [];
  const audioSamples: number[] = [];
  let computeOut: Uint8Array | null = null;
  const unsubRef: { fn: (() => void) | null } = { fn: null };

  const app = defineApp({
    setup(ctx) {
      let surface: Surface2dHandle | null = null;
      return () => (
        <column width="fill">
          <surface2d
            key="board"
            width="fill"
            height={200}
            surfaceRef={(h) => {
              surface = h;
            }}
            onFrame={(ev) => {
              ev.surface
                .clear(0x000000ff)
                .fillRect(0, 0, ev.widthDp, 24, 4, 0x5865f2ff)
                .drawText({ x: 8, y: 16, sizeDp: 12, colorRgba: 0xffffffff, text: `f=${ev.frameSeq}` })
                .flush();
            }}
          />
          <button
            key="act"
            label="Buy & Compute"
            onPress={async (ev) => {
              assert.equal(ctx.host.supports("surface2d"), true);
              assert.equal(ctx.caps.media.isAudioMeterEnabled(), true);
              assert.equal(ctx.caps.payments.isAvailable(), true);
              assert.equal(ctx.compute.isAvailable(), true);

              unsubRef.fn = ctx.caps.media.subscribeAudioMeter((s) => audioSamples.push(s.levelRms));
              const receiptPromise = ctx.caps.payments.requestPurchase(
                {
                  productId: "pro_theme",
                  amountMinor: 199,
                  currency: "USD",
                  kind: "digital_good",
                  idempotencyKey: "idem-1",
                },
                { gestureToken: ev.gestureToken }
              );
              const computePromise = ctx.compute.invoke("transform_xor", new Uint8Array([1, 2, 3]));
              const [receipt, out] = await Promise.all([receiptPromise, computePromise]);
              assert.equal(receipt.verified, true);
              computeOut = out;
              surface?.clear(0xffffffff).flush();
            }}
          />
        </column>
      );
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-p23",
    platform: "web",
    hostVersion: "2.5.0",
    supportedFeatures: ["surface2d", "wasm_compute", "sfu_audio_meter", "payments"],
    user: { scopedId: "u-2", displayName: "Linh" },
    channel: { scopedId: "c-2", type: "channel" },
    bridge: {
      sendCommit: (p) => commits.push(p),
      sendCapCall: (p) => capCalls.push(p),
      sendSurfaceFrame: (p) => surfaceFrames.push(p),
    },
  });
  mounted.runtime.flushNow();

  const tree = new HostTree();
  tree.applyCommitBytes(commits[0]!);
  const surfaceNodeId = mounted.runtime.getNodeIdByKey("board")!;
  assert.equal(tree.getNode(surfaceNodeId)?.kind, NodeKind.SURFACE_2D);

  // Trigger SURFACE_FRAME_TICK
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.SURFACE_FRAME_TICK,
      nodeId: surfaceNodeId,
      frameSeq: 1,
      timestampMs: 16.6,
      widthDp: 320,
      heightDp: 200,
    })
  );
  assert.equal(surfaceFrames.length, 1);
  const decodedSurface = decodeSurface2dFrame(surfaceFrames[0]!);
  assert.equal(decodedSurface.nodeId, surfaceNodeId);
  assert.equal(decodedSurface.commands[0]?.op, Surface2dOp.CLEAR);

  // Press button to trigger media subscription + payment + compute RPCs
  const btnId = mounted.runtime.getNodeIdByKey("act")!;
  const pressHandler = tree.getNode(btnId)?.handlers.get(EventKind.PRESS)!;
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: pressHandler,
      nodeId: btnId,
      eventKind: EventKind.PRESS,
      eventSeq: 2,
      userGestureToken: 0x777n,
      fields: [],
    })
  );

  // Answer media subscribe, payment CAP_CALL, and compute CAP_CALL
  assert.equal(capCalls.length, 3);
  const mediaCall = decodeControlMessage(capCalls[0]!);
  const payCall = decodeControlMessage(capCalls[1]!);
  const computeCall = decodeControlMessage(capCalls[2]!);
  assert.ok(mediaCall.type === ControlMsgType.CAP_CALL && mediaCall.capId === CapId.MEDIA);
  assert.ok(payCall.type === ControlMsgType.CAP_CALL && payCall.capId === CapId.PAYMENTS && payCall.userGestureToken === 0x777n);
  assert.ok(computeCall.type === ControlMsgType.CAP_CALL && computeCall.capId === CapId.COMPUTE);

  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_STREAM_CHUNK,
      reqId: mediaCall.reqId,
      seq: 1,
      isFinal: false,
      payload: JSON.stringify({ levelRms: 0.75, peakDb: -4, timestampMs: 100, speaking: true }),
    })
  );
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: payCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({
        transactionId: "tx-1",
        provider: "mezon_web_checkout",
        productId: "pro_theme",
        amountMinor: 199,
        currency: "USD",
        verified: true,
      }),
    })
  );
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: computeCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ outputBase64: Buffer.from([1 ^ 0x2a, 2 ^ 0x2a, 3 ^ 0x2a]).toString("base64") }),
    })
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(audioSamples, [0.75]);
  assert.deepEqual(Array.from(computeOut ?? []), [1 ^ 0x2a, 2 ^ 0x2a, 3 ^ 0x2a]);
  unsubRef.fn?.();
  assert.equal(capCalls.length, 4);
  const cancelMsg = decodeControlMessage(capCalls[3]!);
  assert.equal(cancelMsg.type, ControlMsgType.CAP_CANCEL);
});

test("SDK supports <videoTile> reactive props and ctx.caps.media remote video discovery/subscription", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];
  const receivedSnapshots: sdk.RemoteVideoTracksSnapshot[] = [];
  let fetchedSnapshot: sdk.RemoteVideoTracksSnapshot | null = null;
  let pressedTrack = "";
  const unsubRef: { fn: (() => void) | null } = { fn: null };

  const [activeTrack, setActiveTrack] = createSignal("cam-alice");
  const [mirror, setMirror] = createSignal(false);

  const app = defineApp({
    setup(ctx) {
      return () => (
        <column width="fill">
          <videoTile
            key="remote-cam"
            trackId={activeTrack()}
            fit="contain"
            mirror={mirror()}
            quality="high"
            onPress={() => {
              pressedTrack = activeTrack();
            }}
          />
          <button
            key="sync-video"
            label="Sync Video"
            onPress={async () => {
              assert.equal(ctx.caps.media.isRemoteVideoEnabled(), true);
              fetchedSnapshot = await ctx.caps.media.getRemoteVideoTracks();
              unsubRef.fn = ctx.caps.media.subscribeRemoteVideoTracks((snap) => {
                receivedSnapshots.push(snap);
              });
            }}
          />
        </column>
      );
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-video",
    platform: "web",
    hostVersion: "2.5.0",
    supportedFeatures: ["surface2d", "sfu_remote_video"],
    user: { scopedId: "u-1", displayName: "Alice" },
    channel: { scopedId: "c-1", type: "channel" },
    bridge: {
      sendCommit: (p) => commits.push(p),
      sendCapCall: (p) => capCalls.push(p),
    },
  });
  mounted.runtime.flushNow();

  const tree = new HostTree();
  tree.applyCommitBytes(commits[0]!);
  const videoId = mounted.runtime.getNodeIdByKey("remote-cam")!;
  const videoNode = tree.getNode(videoId)!;
  assert.equal(videoNode.kind, NodeKind.VIDEO_TILE);
  const fitProp = videoNode.props.get(PropId.VIDEO_FIT)?.value;
  assert.equal(fitProp?.tag, 2);
  if (fitProp?.tag === 2) {
    assert.equal(fitProp.value, VideoFit.CONTAIN);
  }
  const qualityProp = videoNode.props.get(PropId.VIDEO_QUALITY)?.value;
  assert.equal(qualityProp?.tag, 2);
  if (qualityProp?.tag === 2) {
    assert.equal(qualityProp.value, VideoQuality.HIGH);
  }

  // Reactive prop update emits PATCH_PROPS with new trackId and mirror
  setActiveTrack("cam-bob");
  setMirror(true);
  await Promise.resolve();
  assert.equal(commits.length, 2);
  const patchCommit = decodeCommit(commits[1]!);
  assert.equal(
    patchCommit.ops.some((op) => op.op === Opcode.PATCH_PROPS && op.nodeId === videoId),
    true
  );
  tree.applyCommitBytes(commits[1]!);
  const updatedTrack = tree.getNode(videoId)?.props.get(PropId.TRACK_ID)?.value;
  if (updatedTrack?.tag === 4) {
    assert.equal(updatedTrack.text, "cam-bob");
  }

  // Press video tile
  const videoPressHid = tree.getNode(videoId)?.handlers.get(EventKind.PRESS)!;
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: videoPressHid,
      nodeId: videoId,
      eventKind: EventKind.PRESS,
      eventSeq: 1,
      userGestureToken: 0x333n,
      fields: [],
    })
  );
  assert.equal(pressedTrack, "cam-bob");

  // Trigger button to call getRemoteVideoTracks (method 3) + subscribeRemoteVideoTracks (method 4)
  const btnId = mounted.runtime.getNodeIdByKey("sync-video")!;
  const btnHid = tree.getNode(btnId)?.handlers.get(EventKind.PRESS)!;
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId: btnHid,
      nodeId: btnId,
      eventKind: EventKind.PRESS,
      eventSeq: 2,
      userGestureToken: 0x444n,
      fields: [],
    })
  );

  assert.equal(capCalls.length, 1);
  const getCall = decodeControlMessage(capCalls[0]!);
  assert.ok(getCall.type === ControlMsgType.CAP_CALL && getCall.capId === CapId.MEDIA && getCall.methodId === 3);

  const sampleSnap: sdk.RemoteVideoTracksSnapshot = {
    callActive: true,
    tracks: [
      {
        trackId: "cam-bob",
        participantScopedId: "p-bob",
        displayName: "Bob",
        source: "camera",
        enabled: true,
        muted: false,
        width: 1280,
        height: 720,
      },
    ],
  };

  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: getCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify(sampleSnap),
    })
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fetchedSnapshot, sampleSnap);

  assert.equal(capCalls.length, 2);
  const subCall = decodeControlMessage(capCalls[1]!);
  assert.ok(subCall.type === ControlMsgType.CAP_CALL && subCall.capId === CapId.MEDIA && subCall.methodId === 4);

  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_STREAM_CHUNK,
      reqId: subCall.reqId,
      seq: 1,
      isFinal: false,
      payload: JSON.stringify(sampleSnap),
    })
  );
  assert.equal(receivedSnapshots.length, 1);
  assert.equal(receivedSnapshots[0]?.tracks[0]?.trackId, "cam-bob");

  unsubRef.fn?.();
  assert.equal(capCalls.length, 3);
  const cancel = decodeControlMessage(capCalls[2]!);
  assert.equal(cancel.type, ControlMsgType.CAP_CANCEL);
});

test("sdk host-session verifier matches Mezon GenerateHashChannelApps HMAC and supports defineApp auto-login", async () => {
  const appToken = "mezon-bot-app-token";
  const nowSec = Math.floor(Date.now() / 1000);
  const webAppData = generateMezonWebAppData({
    user: { id: "987654321098765432", username: "alice", display_name: "Alice Nguyen", avatar_url: "https://cdn.mezon.ai/a.png" },
    appToken,
    authDate: nowSec,
    queryId: "qid123",
  });

  const verified = verifyMezonWebAppData(webAppData, appToken, { maxAgeSec: 300, nowSec: nowSec + 10 });
  assert.equal(verified.user.id, "987654321098765432");
  assert.equal(verified.user.username, "alice");
  assert.equal(verified.user.displayName, "Alice Nguyen");
  assert.equal(verified.queryId, "qid123");

  assert.throws(() => verifyMezonWebAppData(webAppData.replace("alice", "mallory"), appToken), /hash/);
  assert.throws(() => verifyMezonWebAppData(webAppData, "wrong-secret"), /hash/);
  assert.throws(() => verifyMezonWebAppData(webAppData, appToken, { maxAgeSec: 60, nowSec: nowSec + 120 }), /expired/);

  // Test defineApp({ auth: { autoLogin: true, loginUrl } }) auto-login on mount
  const capCalls: Uint8Array[] = [];
  let mountedCtx!: sdk.AppContext;
  const app = defineApp({
    auth: { autoLogin: true, loginUrl: "https://api.example.com/v1/auth/mezon" },
    setup(ctx) {
      mountedCtx = ctx;
      return () => <text key="status" value={() => ctx.auth!.status()} />;
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-auth",
    platform: "web",
    hostVersion: "2.5.0",
    user: { scopedId: "u-1", displayName: "Alice" },
    channel: { scopedId: "c-1", type: "channel" },
    bridge: {
      sendCommit: () => undefined,
      sendCapCall: (bytes) => capCalls.push(bytes),
    },
  });
  await mounted.runtime.triggerMount();

  // Expect CapId.AUTH methodId 2 (getHostSession) from autoLogin
  assert.equal(capCalls.length, 1);
  const authCall = decodeControlMessage(capCalls[0]!);
  assert.ok(authCall.type === ControlMsgType.CAP_CALL && authCall.capId === CapId.AUTH && authCall.methodId === 2);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: authCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify(buildHostSessionAssertion(webAppData)),
    })
  );
  await new Promise((r) => setTimeout(r, 0));

  // Expect CapId.NET exchange POST /v1/auth/mezon
  assert.equal(capCalls.length, 2);
  const loginNetCall = decodeControlMessage(capCalls[1]!);
  assert.ok(loginNetCall.type === ControlMsgType.CAP_CALL && loginNetCall.capId === CapId.NET);
  assert.equal(JSON.parse(loginNetCall.payload).url, "https://api.example.com/v1/auth/mezon");
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: loginNetCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ status: 200, headers: {}, body: JSON.stringify({ accessToken: "app-jwt-1", expiresInSec: 300 }) }),
    })
  );
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(mountedCtx.auth?.status(), "authenticated");

  // Direct createAutoSessionClient stateless mode + 401 refresh check
  let hostCalls = 0;
  let seenAuthHdr = "";
  const stateless = createAutoSessionClient(
    {
      getToken: async () => webAppData,
      getHostSession: async () => {
        hostCalls += 1;
        return buildHostSessionAssertion(webAppData);
      },
      createAutoSession: () => stateless,
    },
    {
      fetch: async (_url, init) => {
        seenAuthHdr = init?.headers?.Authorization ?? "";
        return { status: 200, headers: {}, body: "{}" };
      },
    }
  );
  await stateless.fetch("https://api.example.com/v1/ping");
  assert.equal(hostCalls, 1);
  assert.equal(seenAuthHdr, `MezonWebApp ${webAppData}`);
});

test("SDK exposes sfu_voice_room join/camera/screen/leave capabilities with gesture forwarding", async () => {
  const capCalls: Uint8Array[] = [];
  let mountedCtx!: Parameters<Parameters<typeof defineApp>[0]["setup"]>[0];

  const app = defineApp({
    setup(ctx) {
      mountedCtx = ctx;
      return () => <text value={ctx.caps.media.isVoiceRoomEnabled() ? "voice-ok" : "voice-no"} />;
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-voice-sdk",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["sfu_voice_room"],
    user: { scopedId: "u1", displayName: "Alice" },
    channel: { scopedId: "c1", type: "channel" },
    bridge: {
      sendCommit: () => undefined,
      sendCapCall: (bytes) => capCalls.push(bytes),
    },
  });
  await mounted.runtime.triggerMount();

  assert.equal(mountedCtx.caps.media.isVoiceRoomEnabled(), true);
  assert.equal(mountedCtx.caps.media.isRemoteVideoEnabled(), true);

  const updates: string[] = [];
  const stopSub = mountedCtx.caps.media.subscribeVoiceSession((snap) => {
    updates.push(`${snap.state}:${snap.localCameraEnabled}:${snap.localScreenEnabled}`);
  });
  const subCall = decodeControlMessage(capCalls[0]!);
  assert.ok(subCall.type === ControlMsgType.CAP_CALL && subCall.capId === CapId.MEDIA && subCall.methodId === 10);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: subCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({
        subscribed: true,
        snapshot: {
          state: "disconnected",
          roomKey: null,
          localMicEnabled: false,
          localCameraEnabled: false,
          localScreenEnabled: false,
          participants: [],
        },
      }),
    })
  );

  const joinPromise = mountedCtx.caps.media.joinVoiceRoom(
    { roomKey: "chess-room-1", audio: true, video: false },
    { gestureToken: "0x123" }
  );
  const joinCall = decodeControlMessage(capCalls[1]!);
  assert.ok(joinCall.type === ControlMsgType.CAP_CALL && joinCall.methodId === 5 && joinCall.userGestureToken === 0x123n);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: joinCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({
        state: "connected",
        roomKey: "chess-room-1",
        localMicEnabled: true,
        localCameraEnabled: false,
        localScreenEnabled: false,
        participants: [],
      }),
    })
  );
  const joinedSnap = await joinPromise;
  assert.equal(joinedSnap.state, "connected");
  assert.equal(joinedSnap.roomKey, "chess-room-1");

  const camPromise = mountedCtx.caps.media.setCameraEnabled(true, { gestureToken: "0x124" });
  const camCall = decodeControlMessage(capCalls[2]!);
  assert.ok(camCall.type === ControlMsgType.CAP_CALL && camCall.methodId === 8 && camCall.userGestureToken === 0x124n);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: camCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({
        state: "connected",
        roomKey: "chess-room-1",
        localMicEnabled: true,
        localCameraEnabled: true,
        localScreenEnabled: false,
        participants: [],
      }),
    })
  );
  assert.equal((await camPromise).localCameraEnabled, true);

  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_STREAM_CHUNK,
      reqId: subCall.reqId,
      seq: 1,
      isFinal: false,
      payload: JSON.stringify({
        state: "connected",
        roomKey: "chess-room-1",
        localMicEnabled: true,
        localCameraEnabled: true,
        localScreenEnabled: true,
        participants: [],
      }),
    })
  );
  assert.deepEqual(updates, ["connected:true:true"]);
  stopSub();
});

test("P0/P1/P2 regressions: button variant STRING_REF, handler unbinding, disposed effect guard, logout/401 race", async () => {
  const commits: Uint8Array[] = [];
  const capCalls: Uint8Array[] = [];
  let pressCount = 0;

  const [showPress, setShowPress] = createSignal(true);
  const [label, setLabel] = createSignal<string | undefined>("Initial");

  const app = defineApp({
    setup() {
      return () => (
        <column>
          <button
            key="act"
            label="Go"
            variant="primary"
            onPress={showPress() ? () => { pressCount += 1; } : undefined}
          />
          <text key="txt" value={label()!} />
        </column>
      );
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-reg",
    platform: "web",
    hostVersion: "2.5.0",
    user: { scopedId: "u1", displayName: "U" },
    channel: { scopedId: "c1", type: "channel" },
    bridge: {
      sendCommit: (p) => commits.push(p),
      sendCapCall: (p) => capCalls.push(p),
    },
  });
  mounted.runtime.flushNow();

  const tree = new HostTree();
  tree.applyCommitBytes(commits[0]!);
  const btnId = mounted.runtime.getNodeIdByKey("act")!;
  const variantTlv = tree.getNode(btnId)!.props.get(PropId.VARIANT);
  assert.equal(variantTlv?.value?.tag, 0x04 /* TypeTag.STRING_REF */);
  if (variantTlv?.value?.tag === 0x04) {
    assert.equal(variantTlv.value.text, "primary");
  }

  // Removing onPress must unbind handler on runtime + host
  setShowPress(false);
  mounted.runtime.flushNow();
  assert.ok(commits.length >= 2);
  tree.applyCommitBytes(commits[1]!);
  assert.equal(tree.getNode(btnId)?.handlers.has(EventKind.PRESS), false);
  assert.equal(pressCount, 0);

  // Omitting value / updating to empty resets text cleanly
  setLabel(undefined);
  mounted.runtime.flushNow();
  if (commits[2]) {
    tree.applyCommitBytes(commits[2]);
    const txtId = mounted.runtime.getNodeIdByKey("txt")!;
    assert.equal(tree.getNode(txtId)?.text, "");
  }

  // Disposed child effect must not resurrect when parent runs
  const [sharedSig, setSharedSig] = createSignal(1);
  let childRuns = 0;
  let disposeChild: (() => void) | null = null;
  const disposeParent = sdk.createEffect(() => {
    const v = sharedSig();
    if (v === 2 && disposeChild) {
      disposeChild();
      disposeChild = null;
    }
  });
  disposeChild = sdk.createEffect(() => {
    sharedSig();
    childRuns += 1;
  });
  assert.equal(childRuns, 1);
  setSharedSig(2);
  assert.equal(childRuns, 1);
  setSharedSig(3);
  assert.equal(childRuns, 1);
  disposeParent();

  // AutoSession logout invalidates in-flight login & deduplicates concurrent 401 refreshes
  let resolveSlowSession!: (v: any) => void;
  const slowAuth = {
    getToken: async () => "jwt",
    getHostSession: () =>
      new Promise<any>((res) => {
        resolveSlowSession = res;
      }),
    createAutoSession: () => {
      throw new Error("unused");
    },
  };
  let netCallCount = 0;
  const slowNet = {
    fetch: async () => {
      netCallCount += 1;
      return { status: 200, headers: {}, body: JSON.stringify({ accessToken: "t-after-logout", expiresInSec: 60 }) };
    },
  };
  const logoutClient = createAutoSessionClient(slowAuth, slowNet, { loginUrl: "https://api.example.com/login" });
  const pLogin = logoutClient.ensureLoggedIn();
  logoutClient.logout();
  resolveSlowSession({ webAppData: "raw", queryId: "q", authDate: 100, expiresAtMs: Date.now() + 60_000, user: { id: "1", username: "u", displayName: "U" } });
  await assert.rejects(pLogin, /logged out/i);
  assert.equal(logoutClient.status(), "idle");
  assert.equal(netCallCount, 0);

  // Concurrent 401s deduplicate login refresh
  let sessionFetches = 0;
  let tokenIdx = 0;
  const fastAuth = {
    getToken: async () => "jwt",
    getHostSession: async () => {
      sessionFetches += 1;
      tokenIdx += 1;
      return {
        webAppData: `raw-${tokenIdx}`,
        queryId: "q",
        authDate: Math.floor(Date.now() / 1000),
        expiresAtMs: Date.now() + 120_000,
        user: { id: "1", username: "u", displayName: "U" },
      };
    },
    createAutoSession: () => {
      throw new Error("unused");
    },
  };
  let loginRpcs = 0;
  const dedupNet = {
    fetch: async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url.endsWith("/login")) {
        loginRpcs += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { status: 200, headers: {}, body: JSON.stringify({ accessToken: `tok-${loginRpcs}`, expiresInSec: 120 }) };
      }
      const authHdr = init?.headers?.Authorization ?? "";
      if (authHdr === "Bearer tok-1") {
        return { status: 401, headers: {}, body: "unauthorized" };
      }
      return { status: 200, headers: {}, body: "ok" };
    },
  };
  const dedupClient = createAutoSessionClient(fastAuth, dedupNet, { loginUrl: "https://api.example.com/login" });
  const initial = await dedupClient.ensureLoggedIn();
  assert.equal(initial, "tok-1");
  const [r1, r2] = await Promise.all([
    dedupClient.fetch("https://api.example.com/data1"),
    dedupClient.fetch("https://api.example.com/data2"),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(loginRpcs, 2); // 1 initial login + 1 deduplicated 401 refresh
  assert.equal(sessionFetches, 2);
});

test("SDK exposes permissions and wallet capabilities with wire encoding and gesture forwarding", async () => {
  const capCalls: Uint8Array[] = [];
  let mountedCtx!: Parameters<Parameters<typeof defineApp>[0]["setup"]>[0];

  const app = defineApp({
    setup(ctx) {
      mountedCtx = ctx;
      return () => <text value={ctx.caps.wallet.isAvailable() ? "wallet-ok" : "wallet-no"} />;
    },
  });

  const mounted = mountApp(app, {
    instanceId: "inst-wallet-sdk",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["camera", "wallet_send_token"],
    user: { scopedId: "u1", displayName: "Alice" },
    channel: { scopedId: "c1", type: "channel" },
    bridge: {
      sendCommit: () => undefined,
      sendCapCall: (bytes) => capCalls.push(bytes),
    },
  });
  await mounted.runtime.triggerMount();

  assert.equal(mountedCtx.caps.wallet.isAvailable(), true);

  const qPromise = mountedCtx.caps.permissions.query(["camera", "wallet.send_token"]);
  const qCall = decodeControlMessage(capCalls[0]!);
  assert.ok(qCall.type === ControlMsgType.CAP_CALL && qCall.capId === CapId.PERMISSIONS && qCall.methodId === 1);
  assert.deepEqual(JSON.parse(qCall.payload), { scopes: ["camera", "wallet.send_token"] });
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: qCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ grants: { camera: "prompt", "wallet.send_token": "prompt" } }),
    })
  );
  assert.deepEqual((await qPromise).grants, { camera: "prompt", "wallet.send_token": "prompt" });

  const reqPromise = mountedCtx.caps.permissions.request("camera", {
    gestureToken: "0xabc",
    reason: "Selfie check-in",
  });
  const reqCall = decodeControlMessage(capCalls[1]!);
  assert.ok(reqCall.type === ControlMsgType.CAP_CALL && reqCall.capId === CapId.PERMISSIONS && reqCall.methodId === 2);
  assert.equal(reqCall.userGestureToken, 0xabcn);
  assert.deepEqual(JSON.parse(reqCall.payload), { scope: "camera", reason: "Selfie check-in" });
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: reqCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ scope: "camera", status: "granted", mode: "once" }),
    })
  );
  assert.deepEqual(await reqPromise, { scope: "camera", status: "granted", mode: "once" });

  const revPromise = mountedCtx.caps.permissions.revoke("camera");
  const revCall = decodeControlMessage(capCalls[2]!);
  assert.ok(revCall.type === ControlMsgType.CAP_CALL && revCall.capId === CapId.PERMISSIONS && revCall.methodId === 3);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: revCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ scope: "camera", status: "prompt" }),
    })
  );
  assert.deepEqual(await revPromise, { scope: "camera", status: "prompt" });

  const stPromise = mountedCtx.caps.wallet.getStatus();
  const stCall = decodeControlMessage(capCalls[3]!);
  assert.ok(stCall.type === ControlMsgType.CAP_CALL && stCall.capId === CapId.WALLET && stCall.methodId === 1);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: stCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({ enabled: true, sendToken: true, permission: "prompt" }),
    })
  );
  assert.equal((await stPromise).sendToken, true);

  const sendPromise = mountedCtx.caps.wallet.sendToken(
    {
      recipientId: "user_bob",
      amount: "50000",
      token: "MEZON",
      purpose: "tip",
      memo: "Coffee",
      idempotencyKey: "sdk-tip-1",
    },
    { gestureToken: "0xdef" }
  );
  const sendCall = decodeControlMessage(capCalls[4]!);
  assert.ok(sendCall.type === ControlMsgType.CAP_CALL && sendCall.capId === CapId.WALLET && sendCall.methodId === 2);
  assert.equal(sendCall.userGestureToken, 0xdefn);
  mounted.runtime.receiveHostMessage(
    encodeControlMessage({
      type: ControlMsgType.CAP_RESULT,
      reqId: sendCall.reqId,
      status: CapStatus.OK,
      payload: JSON.stringify({
        transactionId: "tx_sdk_1",
        txHash: "0x" + "ab".repeat(32),
        status: "confirmed",
        recipientId: "user_bob",
        amount: "50000",
        token: "MEZON",
        purpose: "tip",
        memo: "Coffee",
        timestampMs: 123456,
      }),
    })
  );
  const receipt = await sendPromise;
  assert.equal(receipt.transactionId, "tx_sdk_1");
  assert.equal(receipt.status, "confirmed");
});
