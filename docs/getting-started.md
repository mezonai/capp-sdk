# Getting Started: Build Your First Mezon Channel App (Capp)

A **Mezon Channel App (Capp)** is a sandboxed TypeScript/TSX app compiled into a single signed `.mza` archive that renders natively across **Mezon Web**, **Desktop (GPUI)**, **Android**, and **iOS** without per-panel WebViews.

---

## 1. Prerequisites

- **Node.js >= 20.0.0** and **npm**
- **CMake >= 3.18**, a **C11/C++17 compiler**, **OpenSSL**, and **Zstd** (for building the native C/C++17 `libmezon_capp_ffi` runtime & running conformance tests)

---

## 2. Option A — Install From npm (Standalone App Project)

Scaffold a standalone Channel App project and install dependencies:

```bash
npx @mezon/capp-cli init my-poll-app --id ai.mezon.my-poll
cd my-poll-app
npm install
```

This creates:
- `mezon.app.json` — Declarative capability manifest (zero ambient authority)
- `src/app.tsx` — Entry TSX component using `@mezon/capp-sdk`
- `assets/icon.png` — App icon referenced via `asset://assets/icon.png`
- `package.json`, `tsconfig.json`, and `.gitignore`

---

## 3. Option B — Develop Directly From This Repository

```bash
git clone https://github.com/mezonai/capp-sdk.git
cd capp-sdk
npm install
npm run build
npm test

# Create a project or try the built-in examples
node packages/cli/dist/src/cli.js doctor examples/team-poll
node packages/cli/dist/src/cli.js build examples/team-poll --out /tmp/team-poll.mza
```

---

## 4. Authoring Model (`@mezon/capp-sdk`)

Channel Apps use fine-grained reactive signals (`createSignal`, `<For>`) and 17 cross-platform UI primitives (`<column>`, `<row>`, `<stack>`, `<spacer>`, `<divider>`, `<scrollList>`, `<text>`, `<richText>`, `<image>`, `<icon>`, `<button>`, `<input>`, `<switch>`, `<modal>`, `<popover>`, `<surface2d>`, `<videoTile>`).

Every external effect runs through explicitly granted capability handles on `ctx.caps` (not browser globals like `window`, `document`, or raw `fetch`):

```tsx
import { defineApp, createSignal, For } from "@mezon/capp-sdk";

export default defineApp({
  setup(ctx) {
    const [items, setItems] = createSignal(["Coffee", "Tea"]);
    const [draft, setDraft] = createSignal("");

    ctx.onMount(async () => {
      const saved = await ctx.caps.kv.get("items");
      if (saved) {
        try {
          setItems(JSON.parse(saved));
        } catch {}
      }
    });

    const addOption = async () => {
      const next = draft().trim();
      if (!next) return;
      const updated = [...items(), next];
      setItems(updated);
      setDraft("");
      await ctx.caps.kv.set("items", JSON.stringify(updated));
    };

    return () => (
      <column gap="md" padding="md" surface="card" radius="lg" width="fill">
        <text value={`Hi ${ctx.user.displayName}`} variant="title" tone="primary" />

        <row gap="sm" width="fill">
          <input
            placeholder="Add option..."
            onChange={(v) => setDraft(v)}
            onSubmit={addOption}
          />
          <button label="Add" variant="primary" onPress={addOption} />
        </row>

        <For each={items} keyFn={(item) => item}>
          {(item) => <text value={item} />}
        </For>

        <button
          label="Share to Channel"
          onPress={() =>
            ctx.caps.chat.postCard({
              title: "Poll Options",
              subtitle: items().join(", "),
            })
          }
        />
      </column>
    );
  },
});
```

### Key Authoring Rules
1. **No ambient globals:** Never call `window`, `document`, `fetch`, `XMLHttpRequest`, or `localStorage`. Run `npx mezon-sdk doctor` to catch banned globals or hardcoded hex colors before building.
2. **Use semantic tokens:** Prefer `surface="canvas|card|elevated|subtle"`, `tone="primary|secondary|danger|muted"`, and spacing/radius tokens (`xs|sm|md|lg|xl`) so your app adapts automatically to light/dark themes across Web, GPUI, Android, and iOS.
3. **Always provide `keyFn` in `<For>` loops** for minimal diff updates across Wire v1.
4. **Gesture-gated chat cards:** `ctx.caps.chat.postCard(...)` requires an active single-use user gesture token minted automatically during user button press/submit handlers.

---

## 5. Manifest & Permissions (`mezon.app.json`)

Every capability must be requested explicitly in `mezon.app.json`:

```json
{
  "id": "ai.mezon.my-poll",
  "version": "0.1.0",
  "version_code": 1,
  "sdk_api_version": 1,
  "min_host_version": "2.4.0",
  "ui_mode": "retained",
  "entry": "dist/logic.bundle.js",
  "requested_tier": "standard",
  "capabilities": {
    "kv_local_quota_mb": 4,
    "auth_audiences": [],
    "network_allowlist": ["https://api.example.com"],
    "image_proxy_allowlist": [],
    "chat_card_post": true,
    "sfu_audio_meter": false,
    "sfu_remote_video": false,
    "payments": false
  },
  "assets": {
    "icon": "assets/icon.png"
  }
}
```

- `capabilities.network_allowlist`: exact HTTPS origins permitted for `ctx.caps.net.fetch(...)`. Private IPs, localhost, HTTP redirects off-origin, and non-HTTPS URLs are blocked by every host.
- `capabilities.kv_local_quota_mb`: local Keychain/Keystore-encrypted SQLite/IndexedDB quota (`standard` ceiling: 16 MB; `elevated`: 32 MB).

---

## 6. Local Dev, Verification, Build & Signing

```bash
# 1. Static checks (banned globals, keys, tokens, manifest schema)
npm run doctor   # or: npx mezon-sdk doctor .

# 2. Local simulator + live bundle server
npm run dev      # or: npx mezon-sdk dev . --port 4310
# Host simulator UI:  http://127.0.0.1:4310/
# Live .mza bundle:   http://127.0.0.1:4310/app.mza

# 3. Build redistributable .mza archive
npm run build    # outputs dist/<id>.mza

# 4. Generate Ed25519 keys and sign the .mza archive
npx mezon-sdk keygen --out dev.key.json
npx mezon-sdk sign dist/ai.mezon.my-poll.mza --dev-key dev.key.json --out dist/ai.mezon.my-poll.signed.mza
```

> **Important:** Keep `*.key.json` private and out of git (`.gitignore` excludes it by default).

---

## 7. Running Inside Mezon Clients

Once your `.mza` file is hosted over **HTTPS** with CORS enabled (with `Content-Type: application/vnd.mezon.capp`, `.mza` path suffix, `?ui_mode=retained`, or `capp://` launch URL), register the URL in your Mezon Channel App settings:

- **Web, Desktop (GPUI), iOS, Android:** Clients detect `.mza` / `capp://` / `?ui_mode=retained` (or `MZA1` magic bytes) and boot the retained native host automatically; legacy HTML5 apps continue working via WebView fallback.
- For deep protocol details, read [Architecture](architecture.md), [SDK & UI Spec](sdk-and-ui-spec.md), [Wire Protocol](wire-protocol.md), and [Bundle & Security](bundle-and-security.md).
