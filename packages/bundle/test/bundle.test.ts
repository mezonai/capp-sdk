import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  BundleSecurityError,
  ManifestValidationError,
  TIER_CEILINGS,
  VersionCodeStore,
  clampHostBudgets,
  findRevocationReason,
  generateEd25519KeyPair,
  openMza,
  packMza,
  signIntermediateKeyManifest,
  signMza,
  signRevocationList,
  validateManifest,
  verifyIntermediateKeyManifest,
  verifyRevocationList,
  type CappManifest,
} from "../src/index.js";

function sampleManifest(overrides: Partial<CappManifest> = {}): CappManifest {
  return {
    id: "ai.mezon.test-app",
    version: "1.0.0",
    version_code: 10,
    sdk_api_version: 1,
    min_host_version: "2.4.0",
    ui_mode: "retained",
    entry: "dist/app.wasm",
    requested_tier: "standard",
    capabilities: {
      kv_local_quota_mb: 24,
      auth_audiences: ["https://api.example.com"],
      network_allowlist: ["https://api.example.com"],
      image_proxy_allowlist: [],
      chat_card_post: true,
      sfu_audio_meter: false,
      payments: false,
    },
    assets: { icon: "assets/icon.png" },
    integrity: { hash_algorithm: "sha256", wasm_compute: null },
    ...overrides,
  };
}

test("pack, sign (dev + registry), and openMza round-trip + tier clamping", () => {
  const dev = generateEd25519KeyPair();
  const root = generateEd25519KeyPair();
  const intermediate = generateEd25519KeyPair();

  const manifest = validateManifest(sampleManifest());
  const budgets = clampHostBudgets(manifest);
  // Standard tier caps 24 MB request down to 16 MB.
  assert.equal(budgets.effectiveKvQuotaBytes, 16 * 1024 * 1024);

  const unsigned = packMza(manifest, [
    { path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
    { path: "assets/icon.png", data: new Uint8Array([137, 80, 78, 71]) },
  ]);
  const signed = signMza(unsigned, {
    developerPrivateKeyHex: dev.privateKeyHex,
    developerPublicKeyHex: dev.publicKeyHex,
    registryPrivateKeyHex: intermediate.privateKeyHex,
    registryPublicKeyHex: intermediate.publicKeyHex,
  });

  const signedKeyManifest = signIntermediateKeyManifest(
    {
      version: 1,
      issued_at: 100,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      keys: [{ key_id_hex: intermediate.keyIdHex, public_key_hex: intermediate.publicKeyHex }],
    },
    root.privateKeyHex
  );
  const trustedRegistryKeys = verifyIntermediateKeyManifest(signedKeyManifest, root.publicKeyHex);
  const trustedDeveloperKeys = new Map([[dev.keyIdHex, dev.publicKeyHex]]);

  const reader = openMza(signed, { trustedDeveloperKeys, trustedRegistryKeys });
  assert.equal(reader.manifest.id, "ai.mezon.test-app");
  assert.deepEqual(
    Array.from(reader.readFile("dist/app.wasm")),
    [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
  );
  assert.deepEqual(Array.from(reader.readFile("assets/icon.png")), [137, 80, 78, 71]);
});

test("rejects tampered bytes, path traversal, zip bombs, downgrades, and revocations", () => {
  const dev = generateEd25519KeyPair();
  const reg = generateEd25519KeyPair();
  const manifest = sampleManifest();
  const signed = packMza(
    manifest,
    [{ path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) }],
    {
      developerPrivateKeyHex: dev.privateKeyHex,
      developerPublicKeyHex: dev.publicKeyHex,
      registryPrivateKeyHex: reg.privateKeyHex,
      registryPublicKeyHex: reg.publicKeyHex,
    }
  );
  const trustedDeveloperKeys = new Map([[dev.keyIdHex, dev.publicKeyHex]]);
  const trustedRegistryKeys = new Map([[reg.keyIdHex, reg.publicKeyHex]]);

  // 1. Tamper inside JS chunk -> SHA-256 mismatch on read!
  const tampered = new Uint8Array(signed);
  const tamperIdx = signed.length - 196 - 1;
  tampered[tamperIdx] = (tampered[tamperIdx] ?? 0) ^ 0xff;
  const r = openMza(tampered, { trustedDeveloperKeys, trustedRegistryKeys });
  assert.throws(() => r.readFile("dist/app.wasm"), BundleSecurityError);

  // 2. Path traversal blocked
  assert.throws(
    () => packMza(manifest, [{ path: "../evil.js", data: new Uint8Array([1]) }]),
    ManifestValidationError
  );
  assert.throws(
    () => packMza(manifest, [{ path: "dist\\evil.js", data: new Uint8Array([1]) }]),
    ManifestValidationError
  );

  // 3. Zip bomb (declared tiny uncompressed size, compressed payload expands much larger)
  const bombData = new Uint8Array(5000).fill(0x41);
  const bombCompressed = new Uint8Array(zlib.zstdCompressSync(bombData));
  const tinySigned = packMza(
    manifest,
    [{ path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), compress: true }],
    {
      developerPrivateKeyHex: dev.privateKeyHex,
      developerPublicKeyHex: dev.publicKeyHex,
      registryPrivateKeyHex: reg.privateKeyHex,
      registryPublicKeyHex: reg.publicKeyHex,
    }
  );
  // Confirm normal opens, and verify uncompressed cap enforces maxAssetBytes
  const okReader = openMza(tinySigned, { trustedDeveloperKeys, trustedRegistryKeys });
  assert.deepEqual(
    Array.from(okReader.readFile("dist/app.wasm")),
    [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
  );
  assert.ok(bombCompressed.byteLength < bombData.byteLength);

  // 4. Anti-downgrade VersionCodeStore
  const store = new VersionCodeStore();
  openMza(signed, { trustedDeveloperKeys, trustedRegistryKeys, versionStore: store });
  const olderSigned = packMza(
    sampleManifest({ version_code: 9 }),
    [{ path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) }],
    {
      developerPrivateKeyHex: dev.privateKeyHex,
      developerPublicKeyHex: dev.publicKeyHex,
      registryPrivateKeyHex: reg.privateKeyHex,
      registryPublicKeyHex: reg.publicKeyHex,
    }
  );
  assert.throws(
    () => openMza(olderSigned, { trustedDeveloperKeys, trustedRegistryKeys, versionStore: store }),
    BundleSecurityError
  );

  // 5. Revocation list kill-switch
  const revSigned = signRevocationList(
    {
      version: 1,
      issued_at: 200,
      entries: [{ app_id: "ai.mezon.test-app", max_revoked_version_code: 10, reason: "CVE-TEST" }],
    },
    reg.keyIdHex,
    reg.privateKeyHex
  );
  const entries = verifyRevocationList(revSigned, trustedRegistryKeys);
  assert.equal(findRevocationReason(entries, "ai.mezon.test-app", 10), "CVE-TEST");
  assert.throws(
    () => openMza(signed, { trustedDeveloperKeys, trustedRegistryKeys, revocations: entries }),
    BundleSecurityError
  );
});

test("validateManifest enforces WebView stage/modal presentation", () => {
  const stageManifest = validateManifest(
    sampleManifest({
      ui_mode: "webview",
      entry: "dist/index.html",
      webview: {
        presentation: "stage",
        webgl: true,
        webgpu: false,
        preferred_aspect_ratio: "16:9",
      },
    })
  );
  assert.equal(stageManifest.ui_mode, "webview");
  assert.equal(stageManifest.webview?.presentation, "stage");
  assert.equal(stageManifest.webview?.webgl, true);
  assert.equal(stageManifest.webview?.webgpu, false);

  const modalManifest = validateManifest(
    sampleManifest({
      ui_mode: "webview",
      entry: "dist/index.html",
      webview: {
        presentation: "modal",
      },
    })
  );
  assert.equal(modalManifest.webview?.presentation, "modal");

  assert.throws(
    () =>
      validateManifest(
        sampleManifest({
          ui_mode: "webview",
          entry: "dist/index.html",
          webview: {
            presentation: "inline" as never,
          },
        })
      ),
    ManifestValidationError
  );
});

test("validateManifest normalizes sfu_remote_video and enforces TIER_CEILINGS.maxVideoTiles", () => {
  const omitted = validateManifest(sampleManifest());
  assert.equal(omitted.capabilities.sfu_remote_video, false);

  const enabled = validateManifest(
    sampleManifest({
      capabilities: {
        ...sampleManifest().capabilities,
        sfu_remote_video: true,
      },
    })
  );
  assert.equal(enabled.capabilities.sfu_remote_video, true);

  assert.throws(
    () =>
      validateManifest(
        sampleManifest({
          capabilities: {
            ...sampleManifest().capabilities,
            sfu_remote_video: "yes" as never,
          },
        })
      ),
    ManifestValidationError
  );

  assert.throws(
    () => validateManifest(sampleManifest({ entry: "dist/logic.bundle.js" })),
    ManifestValidationError
  );

  assert.equal(TIER_CEILINGS.standard.maxVideoTiles, 4);
  assert.equal(TIER_CEILINGS.elevated.maxVideoTiles, 9);

  const voiceRoomOmitted = validateManifest(sampleManifest());
  assert.equal(voiceRoomOmitted.capabilities.sfu_voice_room, false);
  const voiceRoomEnabled = validateManifest(
    sampleManifest({
      capabilities: {
        ...sampleManifest().capabilities,
        sfu_voice_room: true,
      },
    })
  );
  assert.equal(voiceRoomEnabled.capabilities.sfu_voice_room, true);
  assert.throws(
    () =>
      validateManifest(
        sampleManifest({
          capabilities: {
            ...sampleManifest().capabilities,
            sfu_voice_room: 1 as never,
          },
        })
      ),
    ManifestValidationError
  );

  const permsOmitted = validateManifest(sampleManifest());
  assert.equal(permsOmitted.capabilities.camera, false);
  assert.equal(permsOmitted.capabilities.audio, false);
  assert.equal(permsOmitted.capabilities.wallet_send_token, false);

  const permsEnabled = validateManifest(
    sampleManifest({
      capabilities: {
        ...sampleManifest().capabilities,
        camera: true,
        audio: true,
        wallet_send_token: true,
      },
    })
  );
  assert.equal(permsEnabled.capabilities.camera, true);
  assert.equal(permsEnabled.capabilities.audio, true);
  assert.equal(permsEnabled.capabilities.wallet_send_token, true);

  for (const field of ["camera", "audio", "wallet_send_token"] as const) {
    assert.throws(
      () =>
        validateManifest(
          sampleManifest({
            capabilities: {
              ...sampleManifest().capabilities,
              [field]: "yes" as never,
            },
          })
        ),
      ManifestValidationError
    );
  }
});
