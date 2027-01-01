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
import { CapabilityBroker, ShadowDomRenderer, WasmCappSandbox, verifyJwtEd25519 } from "@mezon/capp-host-web";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");

test("examples/team-poll passes doctor, builds Rust Wasm, and signs as valid .mza", async () => {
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
    assert.equal(reader.manifest.entry, "dist/app.wasm");
    assert.equal(reader.hasFile("assets/icon.png"), true);
    const wasmBytes = reader.readFile("dist/app.wasm");
    assert.deepEqual(Array.from(wasmBytes.slice(0, 4)), [0x00, 0x61, 0x73, 0x6d]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("examples/team-poll full interaction flow on WasmCappSandbox + ShadowDomRenderer + CapabilityBroker", async () => {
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

    let sandbox!: WasmCappSandbox;
    const renderer = new ShadowDomRenderer(container, {
      bundleReader: reader,
      mintGestureToken: () => broker.gestures.mint(),
      sendControlMessage: (msgBytes) => {
        sandbox.receiveHostMessage(msgBytes);
      },
    });

    sandbox = await WasmCappSandbox.create(reader.readFile("dist/app.wasm"), {
      onCommit: (packet) => renderer.applyCommit(packet),
      onCapCall: (callBytes) => {
        void broker.handleCapCallBytes(callBytes).then((resBytes) => {
          if (resBytes) sandbox.receiveHostMessage(resBytes);
        });
      },
    });

    sandbox.mount({
      instanceId: "poll-inst-1",
      platform: "web",
      hostVersion: "2.4.0",
      supportedFeatures: ["surface2d", "chat_card_post"],
      user: { scopedId: "u-1", displayName: "Nguyen" },
      channel: { scopedId: "c-lunch", type: "channel" },
    });

    const flushAsync = async () => {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 8));
      }
    };
    await flushAsync();

    const shadow = renderer.getShadowRoot();
    const findButton = (label: string): HTMLButtonElement => {
      const btn = Array.from(shadow.querySelectorAll("button")).find(
        (b) => b.textContent === label || b.getAttribute("aria-label") === label
      ) as HTMLButtonElement | undefined;
      assert.ok(btn, `Missing button '${label}'`);
      return btn;
    };
    const allSpans = (): string[] =>
      Array.from(shadow.querySelectorAll("span")).map((el) => el.textContent ?? "");

    try {
      // 1. Verify bundled asset://assets/icon.png loaded into Shadow DOM <img>
      const imgEl = shadow.querySelector("img") as HTMLImageElement | null;
      assert.ok(imgEl);
      assert.ok(imgEl.src.startsWith("blob:"), `Expected blob: URL, got ${imgEl.src}`);

      // 2. Add Vietnamese option "Cơm tấm" via host-owned <input>
      const inputEl = shadow.querySelector("input[type='text']") as unknown as HTMLInputElement | null;
      assert.ok(inputEl, "Missing text input");
      inputEl.value = "Cơm tấm";
      inputEl.dispatchEvent(new win.Event("input") as unknown as Event);
      await flushAsync();

      findButton("Add").click();
      await flushAsync();

      // Input buffer cleared safely via expected_revision
      assert.equal(inputEl.value, "");
      assert.ok(allSpans().includes("Cơm tấm — 0 (0%)"), `Missing option label in ${JSON.stringify(allSpans())}`);

      // 3. Cast 3 votes on "Cơm tấm" so it becomes #1 (3 > 2 > 1)
      const voteCustomBtn = findButton("Vote Cơm tấm");
      for (let i = 0; i < 3; i++) {
        voteCustomBtn.click();
        await flushAsync();
      }
      assert.ok(allSpans().some((t) => /^Cơm tấm — 3/.test(t)));
      assert.ok(broker.kv.get("poll_state")?.includes("Cơm tấm"));

      // 4. Toggle "Sort by votes" <switch> and verify "Cơm tấm" moves to index 0 of scrollList
      const sortEl = shadow.querySelector("input[type='checkbox']") as unknown as HTMLInputElement | null;
      assert.ok(sortEl, "Missing Sort by votes switch");
      sortEl.checked = true;
      sortEl.dispatchEvent(new win.Event("change") as unknown as Event);
      await flushAsync();

      const scrollListEl = shadow.querySelector("[data-kind='6']");
      assert.ok(scrollListEl, "Missing scrollList");
      const firstRowEl = scrollListEl.children.item(0);
      assert.match(firstRowEl?.textContent ?? "", /Cơm tấm — 3/);

      // 5. Click "Share Results" -> verifies user_gesture_token gated postCard
      findButton("Share Results").click();
      await flushAsync();
      assert.equal(postedCards.length, 1);
      assert.equal(postedCards[0]?.title, "Team Lunch Vote");
      assert.match(String(postedCards[0]?.body), /Cơm tấm: 3 \(50%\)/);

      // 6. Click "Sync" -> verifies EdDSA JWT auth + allowlisted HTTPS net.fetch
      findButton("Sync").click();
      await flushAsync();
      assert.ok(syncedPayload.authHeader?.startsWith("Bearer "));
      const jwt = syncedPayload.authHeader!.slice("Bearer ".length);
      const claims = verifyJwtEd25519(jwt, authKeys.publicKeyHex, "https://polls.example.com");
      assert.equal(claims.app_id, "ai.mezon.team-poll");

      // 7. Click "Reset" -> modal opens -> Confirm Reset -> votes reset to 0 & modal closes
      const modalEl = shadow.querySelector("[data-kind='14']") as HTMLElement | null;
      assert.ok(modalEl, "Missing reset modal");
      assert.equal(modalEl.style.display, "none");

      findButton("Reset").click();
      await flushAsync();
      assert.equal(modalEl.style.display, "flex");

      findButton("Confirm Reset").click();
      await flushAsync();
      assert.equal(modalEl.style.display, "none");
      assert.ok(allSpans().includes("Cơm tấm — 0 (0%)"));

      assert.ok(decodeControlMessage);
      assert.ok(ControlMsgType.ACK_COMMIT);
    } finally {
      sandbox.unmount();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
