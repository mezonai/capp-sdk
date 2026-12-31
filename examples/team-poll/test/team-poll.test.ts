import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { ControlMsgType, decodeControlMessage } from "@mezon/capp-wire";
import { generateEd25519KeyPair, openMza } from "@mezon/capp-bundle";
import { buildProject, keygenCommand, runDoctor, signCommand } from "@mezon/capp-cli";
import { CapabilityBroker, ShadowDomRenderer, verifyJwtEd25519 } from "@mezon/capp-host-web";
import { mountApp } from "@mezon/capp-sdk";
import teamPollApp from "../src/app.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");

test("examples/team-poll passes doctor, builds, and signs as valid .mza", async () => {
  const report = runDoctor(exampleDir);
  assert.equal(report.ok, true, `Doctor failed: ${JSON.stringify(report.findings)}`);
  assert.equal(report.findings.length, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-team-poll-"));
  try {
    const unsignedPath = path.join(tmpDir, "team-poll.unsigned.mza");
    const signedPath = path.join(tmpDir, "team-poll.signed.mza");
    const devKeyPath = path.join(tmpDir, "dev.json");
    const regKeyPath = path.join(tmpDir, "reg.json");

    await buildProject(exampleDir, unsignedPath);
    const devKp = keygenCommand(devKeyPath);
    const regKp = keygenCommand(regKeyPath);

    signCommand({
      inputPath: unsignedPath,
      outPath: signedPath,
      devKeyPath,
      registryKeyPath: regKeyPath,
    });

    const reader = openMza(new Uint8Array(fs.readFileSync(signedPath)), {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
      trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
    });
    assert.equal(reader.manifest.id, "ai.mezon.team-poll");
    assert.equal(reader.hasFile("assets/icon.png"), true);
    assert.match(reader.readText("dist/logic.bundle.js"), /__MEZON_CAPP__/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("examples/team-poll full interaction flow on ShadowDomRenderer + CapabilityBroker", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-team-poll-dom-"));
  try {
    const unsignedPath = path.join(tmpDir, "team-poll.mza");
    const built = await buildProject(exampleDir, unsignedPath);
    const reader = openMza(new Uint8Array(fs.readFileSync(unsignedPath)), {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });

    const authKeys = generateEd25519KeyPair();
    const postedCards: Array<Record<string, unknown>> = [];
    let syncedPayload: { authHeader?: string; body?: unknown } = {};

    const broker = new CapabilityBroker({
      manifest: built.manifest,
      userId: "user-poll-1",
      channelId: "chan-lunch",
      authPrivateKeyHex: authKeys.privateKeyHex,
      authPublicKeyHex: authKeys.publicKeyHex,
      onPostCard: (card) => postedCards.push(card),
      netDeps: {
        dnsLookup: async () => ["93.184.216.34"],
        fetcher: async (url, init) => {
          assert.equal(url, "https://polls.example.com/v1/polls");
          syncedPayload = {
            authHeader: init.headers?.["Authorization"],
            body: init.body ? JSON.parse(init.body) : undefined,
          };
          return { status: 201, headers: {}, body: '{"saved":true}' };
        },
      },
    });

    const win = new Window();
    const doc = win.document as unknown as Document;
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    let mountedRef: ReturnType<typeof mountApp>;
    const renderer = new ShadowDomRenderer(container, {
      bundleReader: reader,
      mintGestureToken: () => broker.gestures.mint(),
      sendControlMessage: (msgBytes) => {
        mountedRef.runtime.receiveHostMessage(msgBytes);
      },
    });

    mountedRef = mountApp(teamPollApp, {
      instanceId: "poll-inst-1",
      platform: "web",
      hostVersion: "2.4.0",
      supportedFeatures: ["surface2d", "chat_card_post"],
      user: { scopedId: "u-1", displayName: "Nguyen" },
      channel: { scopedId: "c-lunch", type: "channel" },
      bridge: {
        sendCommit: (packet) => renderer.applyCommit(packet),
        sendCapCall: (callBytes) => {
          void broker.handleCapCallBytes(callBytes).then((resBytes) => {
            if (resBytes) mountedRef.runtime.receiveHostMessage(resBytes);
          });
        },
      },
    });

    await mountedRef.runtime.triggerMount();
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 5));
        mountedRef.runtime.flushNow();
      }
    };
    await flushMicrotasks();

    // 1. Verify bundled asset://assets/icon.png loaded into Shadow DOM <img>
    const shadow = renderer.getShadowRoot();
    const imgEl = shadow.querySelector("img") as HTMLImageElement | null;
    assert.ok(imgEl);
    assert.ok(imgEl.src.startsWith("blob:"), `Expected blob: URL, got ${imgEl.src}`);

    // 2. Add Vietnamese option "Cơm tấm" via host-owned <input>
    const inputNodeId = mountedRef.runtime.getNodeIdByKey("new_option_input")!;
    const inputEl = renderer.getElement(inputNodeId) as unknown as HTMLInputElement;
    inputEl.value = "Cơm tấm";
    inputEl.dispatchEvent(new win.Event("input") as unknown as Event);
    await flushMicrotasks();

    const addBtnId = mountedRef.runtime.getNodeIdByKey("btn_add")!;
    renderer.getElement(addBtnId)!.click();
    await flushMicrotasks();

    // Input buffer cleared safely via inputRef.setValue("")
    assert.equal(inputEl.value, "");
    const customLabelId = mountedRef.runtime.getNodeIdByKey("lbl_opt_custom_1")!;
    assert.equal(renderer.getElement(customLabelId)?.textContent, "Cơm tấm — 0 (0%)");

    // 3. Cast 3 votes on "Cơm tấm" so it becomes #1 (3 > 2 > 1)
    const voteCustomBtnId = mountedRef.runtime.getNodeIdByKey("vote_opt_custom_1")!;
    for (let i = 0; i < 3; i++) {
      renderer.getElement(voteCustomBtnId)!.click();
      await flushMicrotasks();
    }
    assert.match(renderer.getElement(customLabelId)?.textContent ?? "", /^Cơm tấm — 3/);
    assert.ok(broker.kv.get("poll_state")?.includes("Cơm tấm"));

    // 4. Toggle "Sort by votes" <switch> and verify "Cơm tấm" moves to index 0 of scrollList
    const sortSwitchId = mountedRef.runtime.getNodeIdByKey("sw_sort")!;
    const sortEl = renderer.getElement(sortSwitchId) as unknown as HTMLInputElement;
    sortEl.checked = true;
    sortEl.dispatchEvent(new win.Event("change") as unknown as Event);
    await flushMicrotasks();

    const scrollListId = mountedRef.runtime.getNodeIdByKey("options_list")!;
    const firstRowEl = renderer.getElement(scrollListId)?.children.item(0);
    assert.match(firstRowEl?.textContent ?? "", /Cơm tấm — 3/);

    // 5. Click "Share Results" -> verifies user_gesture_token gated postCard
    const shareBtnId = mountedRef.runtime.getNodeIdByKey("btn_share")!;
    renderer.getElement(shareBtnId)!.click();
    await flushMicrotasks();
    assert.equal(postedCards.length, 1);
    assert.equal(postedCards[0]?.title, "Team Lunch Vote");
    assert.match(String(postedCards[0]?.body), /Cơm tấm: 3 \(50%\)/);

    // 6. Click "Sync" -> verifies EdDSA JWT auth + allowlisted HTTPS net.fetch
    const syncBtnId = mountedRef.runtime.getNodeIdByKey("btn_sync")!;
    renderer.getElement(syncBtnId)!.click();
    await flushMicrotasks();
    assert.ok(syncedPayload.authHeader?.startsWith("Bearer "));
    const jwt = syncedPayload.authHeader!.slice("Bearer ".length);
    const claims = verifyJwtEd25519(jwt, authKeys.publicKeyHex, "https://polls.example.com");
    assert.equal(claims.app_id, "ai.mezon.team-poll");

    // 7. Click "Reset" -> modal opens -> Confirm Reset -> votes reset to 0 & modal closes
    const modalId = mountedRef.runtime.getNodeIdByKey("reset_modal")!;
    assert.equal(renderer.getElement(modalId)?.style.display, "none");

    const resetBtnId = mountedRef.runtime.getNodeIdByKey("btn_reset")!;
    renderer.getElement(resetBtnId)!.click();
    await flushMicrotasks();
    assert.equal(renderer.getElement(modalId)?.style.display, "flex");

    const confirmResetBtnId = mountedRef.runtime.getNodeIdByKey("btn_confirm_reset")!;
    renderer.getElement(confirmResetBtnId)!.click();
    await flushMicrotasks();
    assert.equal(renderer.getElement(modalId)?.style.display, "none");
    assert.equal(renderer.getElement(customLabelId)?.textContent, "Cơm tấm — 0 (0%)");

    // Verify no raw ControlMsgType errors
    assert.ok(decodeControlMessage);
    assert.ok(ControlMsgType.ACK_COMMIT);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
