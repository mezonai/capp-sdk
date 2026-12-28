import fs from "node:fs";
import path from "node:path";

// Valid 1x1 transparent PNG bytes
const SAMPLE_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

export function initProject(targetDir: string, appId = "ai.mezon.sample-app"): void {
  fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "assets"), { recursive: true });

  const manifest = {
    id: appId,
    version: "0.1.0",
    version_code: 1,
    sdk_api_version: 1,
    min_host_version: "2.4.0",
    ui_mode: "retained",
    entry: "dist/logic.bundle.js",
    requested_tier: "standard",
    capabilities: {
      kv_local_quota_mb: 4,
      auth_audiences: [],
      network_allowlist: [],
      image_proxy_allowlist: [],
      chat_card_post: true,
      sfu_audio_meter: false,
      sfu_remote_video: false,
      payments: false,
    },
    assets: {
      icon: "assets/icon.png",
    },
    integrity: {
      hash_algorithm: "sha256",
      wasm_compute: null,
    },
  };

  fs.writeFileSync(
    path.join(targetDir, "mezon.app.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(targetDir, "assets/icon.png"), SAMPLE_PNG);

  const appTsx = `import { defineApp, createSignal } from "@mezon/capp-sdk";

export default defineApp({
  setup(ctx) {
    const [count, setCount] = createSignal(0);

    return () => (
      <column gap="md" padding="md" surface="card" radius="lg" width="fill">
        <text value={\`\${ctx.user.displayName}: \${count()}\`} variant="title" tone="primary" />
        <button
          label="Increment"
          variant="primary"
          onPress={() => setCount((c) => c + 1)}
        />
      </column>
    );
  },
});
`;
  fs.writeFileSync(path.join(targetDir, "src/app.tsx"), appTsx, "utf8");

  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      jsx: "react-jsx",
      jsxImportSource: "@mezon/capp-sdk",
    },
    include: ["src/**/*.ts", "src/**/*.tsx"],
  };
  fs.writeFileSync(
    path.join(targetDir, "tsconfig.json"),
    JSON.stringify(tsconfig, null, 2) + "\n",
    "utf8"
  );

  const pkgSlug = appId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "mezon-channel-app";
  const pkgJson = {
    name: pkgSlug,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      dev: "mezon-sdk dev .",
      build: "mezon-sdk build .",
      doctor: "mezon-sdk doctor .",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "@mezon/capp-sdk": "^0.1.0",
    },
    devDependencies: {
      "@mezon/capp-cli": "^0.1.0",
      typescript: "^5.8.0",
    },
  };
  fs.writeFileSync(
    path.join(targetDir, "package.json"),
    JSON.stringify(pkgJson, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(targetDir, ".gitignore"),
    "node_modules/\ndist/\n*.key.json\n",
    "utf8"
  );
}
