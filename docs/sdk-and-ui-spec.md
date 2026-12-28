# TypeScript SDK & UI Specification (`@mezon/capp-sdk`)

[Back to README](../README.md) · [Architecture](architecture.md) · [Wire Protocol](wire-protocol.md)

`@mezon/capp-sdk` uses a **two-layer architecture** so authoring feels idiomatic and concise like modern TypeScript/TSX while runtime execution stays fast enough for non-JIT `QuickJS-ng` within a 4 ms patch budget.

---

## 1. Two-Layer SDK Design

1. **Layer 0 — `@mezon/capp-runtime` (Low-Level Retained Tree & Patch Emitter):**
   - Owns numeric `node_id: u32` allocation, reconciler key tracking (kept strictly inside JS), handler registration (`handler_id: u32`), binary command buffer encoding, and credit-based commit flushing.
   - Guarantees zero full-tree JSON serialization and zero string event names on the wire.
2. **Layer 1 — `@mezon/capp-sdk` (Fine-Grained Reactive TSX + Signals):**
   - Exposes `defineApp`, `createSignal`, `createMemo`, `createEffect`, and typed JSX/TSX intrinsics (`<column>`, `<row>`, `<text>`, `<button>`, `<input>`, etc.).
   - **Why Signals over manual `ctx.render()` + VDOM diffing:** Calling `ctx.render()` to rebuild and diff an entire virtual DOM tree inside non-JIT QuickJS blows a 4 ms frame budget on moderately sized lists. Fine-grained reactive bindings attach directly to individual property setters and list ranges, emitting minimal `PATCH_PROPS` / `SET_TEXT` binary ops only for mutated nodes.
   - **Typed Closures instead of String Event Names:** JSX props accept real TypeScript closures (`onPress={() => handleItem(item.id)}`). The SDK binds closures to numeric `handler_id`s internally via `BIND_HANDLER`, preserving full type safety and lexical state capture without leaking JS keys or strings across the bridge.

---

## 2. Complete Revised TypeScript / TSX Example

The example below fixes all issues in the original draft:
- **Zero ambient authority:** Capabilities are accessed exclusively via `ctx.caps` (never via a global module import).
- **Optimistic UI + serialized persistence:** UI updates immediately via signals while `ctx.caps.kv.set` runs through a serialized async queue so double-taps never race or stall rendering.
- **Semantic design tokens & capability checks:** Uses host-resolved semantic tokens (`surface="card"`, `tone="muted"`) and `ctx.host.supports(...)`.

```tsx
import { defineApp, createSignal, For } from "@mezon/capp-sdk";

interface StandupEntry {
  id: string;
  label: string;
}

export default defineApp({
  setup(ctx) {
    const [count, setCount] = createSignal(0);
    const [note, setNote] = createSignal("");
    const [entries] = createSignal<StandupEntry[]>([
      { id: "blockers", label: "Cleared Blockers" },
      { id: "reviews", label: "PRs Reviewed" },
    ]);

    // Serialize KV writes so rapid taps never overwrite newer values out of order
    let kvWriteChain = Promise.resolve();
    const persistCount = (next: number) => {
      kvWriteChain = kvWriteChain
        .then(() => ctx.caps.kv.set("count", String(next)))
        .catch((err) => ctx.log.warn("kv.set failed", { message: String(err) }));
    };

    ctx.onMount(async () => {
      const saved = await ctx.caps.kv.get("count");
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) setCount(parsed);
      }
    });

    const handleIncrement = (delta: number) => {
      const next = count() + delta;
      setCount(next); // Immediate reactive patch; no I/O stall
      persistCount(next);
    };

    // Action triggered by user button press (carries valid user_gesture_token)
    const handleShare = async (gestureToken: string) => {
      if (!ctx.caps.chat.canPostCard()) return;
      await ctx.caps.chat.postCard(
        {
          title: "Standup Progress",
          subtitle: `${ctx.user.displayName}: ${count()} items completed`,
          body: note().trim() || undefined,
        },
        { gestureToken }
      );
    };

    return () => (
      <column gap="md" padding="md" surface="card" radius="lg" width="fill">
        <row justify="space-between" align="center" width="fill">
          <text
            value={`Count: ${count()}`}
            variant="title"
            tone="primary"
          />
          <text
            value={ctx.host.viewport === "compact" ? "Compact" : "Regular"}
            variant="caption"
            tone="muted"
          />
        </row>

        <input
          placeholder="Add standup note..."
          maxLength={200}
          onChange={(ev) => setNote(ev.value)}
        />

        <row gap="sm" width="fill">
          <For each={entries()}>
            {(item) => (
              <button
                key={item.id}
                label={`+1 ${item.label}`}
                variant="secondary"
                onPress={() => handleIncrement(1)}
              />
            )}
          </For>
        </row>

        <button
          label="Share to Chat"
          variant="primary"
          disabled={count() === 0}
          onPress={(ev) => handleShare(ev.gestureToken)}
        />

        {ctx.host.supports("surface2d") && (
          <text
            value="2D analytics surface available"
            variant="caption"
            tone="muted"
          />
        )}
      </column>
    );
  },
});
```

---

## 3. Context (`ctx`) & Capability Modules (`ctx.caps`)

All host metadata and capabilities are injected strictly through `setup(ctx)` (Object-Capability pattern). Third-party npm dependencies bundled inside the capp have zero ambient access to network, storage, or chat posting unless explicitly passed a reference to `ctx.caps`.

### Context (`ctx`) API

| Property / Method | Type / Signature | Notes |
| :--- | :--- | :--- |
| `ctx.instanceId` | `string` | Unique opaque identifier for this mounted instance (isolates multiple open panels of the same app). |
| `ctx.user` | `{ scopedId: string; displayName: string; avatarAsset?: string }` | Pairwise app-scoped user ID (never exposes global Mezon user ID or raw PII). |
| `ctx.channel` | `{ scopedId: string; type: "dm" \| "group" \| "thread" \| "channel" }` | Scoped channel context where the capp was launched. |
| `ctx.host` | `HostInfo` | `{ platform, viewport: "compact" \| "regular", safeArea, theme: "light" \| "dark" \| "high-contrast", locale, dir: "ltr" \| "rtl", hostVersion, supports(feature) }`. |
| `ctx.caps` | `Capabilities` | Capability-scoped module handles gated by `mezon.app.json` + host policies. |
| `ctx.log` | `{ debug, info, warn, error }` | Structured logging routed to `mezon-sdk dev` console or quarantined telemetry (size-capped). |
| `ctx.onMount(cb)` | `() => void` | Invoked once sandbox and initial bridge handshake complete. |
| `ctx.onHostUpdate(cb)` | `(host: HostInfo) => void` | Invoked on viewport resize, theme/locale switch, or visibility change. |
| `ctx.onSuspend(cb)` | `() => Promise<void> \| void` | App moved to background; mobile enforces a **200 ms** flush deadline. |
| `ctx.onResume(cb)` | `() => void` | App returns to foreground. |
| `ctx.onUnmount(cb)` | `() => Promise<void> \| void` | Best-effort teardown (`<= 100 ms` grace) before sandbox termination. |

### Capability Modules (`ctx.caps`)

#### `ctx.caps.kv` (Namespaced Local Storage)
- **Device-Local Encrypted Storage:** Persistent, encrypted SQLite/IndexedDB storage (backed by Keychain/Keystore/OS keyring wrapping key) scoped strictly to `(app_id, user_id)`.
- **Scope Clarification:** `ctx.caps.kv` is **device-local**, not cloud-synced across devices or shared across channel members. Apps requiring multi-user shared channel state or cross-device sync use their own backend authenticated via `ctx.caps.auth` + `ctx.caps.net`.
- **API:** `get(key)`, `set(key, value)`, `delete(key)`, `listKeys(prefix?)`, `usageBytes()`. Enforces `kv_local_quota_mb` capped by the host tier ceiling.

#### `ctx.caps.auth` (Signed Identity Tokens)
- `ctx.user.scopedId` is client-supplied UI metadata and **must never be trusted by an external backend directly**.
- **`ctx.caps.auth.getToken({ audience }): Promise<string>`** requests a short-lived (e.g., 5-minute TTL) Mezon-signed EdDSA/JWT token from the host auth broker.
- **JWT Claims:** `iss` (`https://auth.mezon.ai`), `sub` (pairwise `app_id + user_id` opaque ID), `app_id`, `channel_id` (scoped), `aud` (must match `auth_audiences` in `mezon.app.json`), `iat`, `exp`, `jti`.

#### `ctx.caps.net` (SSRF-Safe Policy Proxy)
- Exposes `fetch(url, init)` and `connectWebSocket(url, protocols?)` routed through the Mezon host network proxy.
- **Security Controls Enforced by Host:**
  - Exact origin/host matching against manifest `network_allowlist`.
  - **Every HTTP `3xx` redirect is re-validated** against `network_allowlist` before following (prevents open-redirect bypasses).
  - **Post-DNS SSRF / DNS-rebinding guard:** Resolved IPs are checked before socket connect; loopback (`127.0.0.0/8`, `::1`), RFC1918 private ranges (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, `fe80::/10`), and carrier-grade NAT (`100.64/10`) are unconditionally blocked.
  - **TLS Policy:** Enforces **standard WebPKI + TLS 1.3** (minimum TLS 1.2). Arbitrary third-party certificate pinning is explicitly **avoided** because short-lived Let's Encrypt rotations (60–90 days) and enterprise TLS proxies cause widespread outages; Mezon first-party endpoints (`auth`, `registry`) use dedicated rotation-safe trust mechanisms.
  - Per-app rate limiting and response-size caps.

#### `ctx.caps.chat` (User-Gesture Gated Messaging)
- Exposes `canPostCard()`, `postCard(card, { gestureToken })`, `replyInteraction(payload)`, and `openDeepLink(target)` (restricted to Mezon-internal allowlisted routes).
- **User-Gesture Gating:** `postCard` requires a fresh, single-use `user_gesture_token` issued by the host inside `UI_EVENT` from a genuine user tap/click (`< 5 seconds` TTL). Calls from `onMount`, timers, or background events are rejected by the host, preventing unsolicited channel spam.

#### `ctx.caps.media`, `ctx.caps.payments` & `ctx.compute`
- **`ctx.caps.media`:** Exposes `subscribeAudioMeter(onSample)` for opt-in voice RMS levels (`sfu_audio_meter` manifest capability) over `CAP_STREAM_CHUNK` / `CAP_CANCEL`, user-gesture-gated `pickMedia(options, { gestureToken })`, and opt-in host-direct remote call camera metadata (`sfu_remote_video` manifest capability: `isRemoteVideoEnabled()`, `getRemoteVideoTracks()`, `subscribeRemoteVideoTracks(onUpdate)`). Sandbox code receives only opaque `trackId` + participant metadata—never raw video pixels or direct WebRTC handles—and binds `trackId` onto `<videoTile>` for direct host-side rendering alongside active Mezon calls.
- **`ctx.caps.payments`:** Enforces `capabilities.payments`, valid single-use `user_gesture_token`, idempotency keys, and an explicit host confirmation sheet. **App Store / Play Store Compliance:** Digital goods and subscriptions on **iOS** and **Android** must route through `apple_iap` (StoreKit) and `google_play_billing` respectively; external checkout flows are rejected for digital goods on mobile platforms.
- **`ctx.compute`:** Invokes exported functions from `integrity.wasm_compute` (`invoke(fnName, Uint8Array)`) via the narrow typed-array ABI with zero ambient imports and bounded fuel/timeout limits.

---

## 4. UI Primitives, Input, Scrolling & Assets

### Retained UI Primitives (17 Core Primitives)

| Category | Primitives | Key Capabilities |
| :--- | :--- | :--- |
| **Layout** | `column`, `row`, `stack`, `spacer`, `divider` | Flex-like axis stacking, overlay `stack`, logical spacing, hairline divider. |
| **Scrolling** | `scrollList` | Virtualized windowed list (`itemCount`, `estimatedItemSize`, `onVisibleRangeChange`). |
| **Content** | `text`, `richText`, `image`, `icon` | Semantic typography, inline spans/links, `asset://` or proxied images, host vector icons. |
| **Controls** | `button`, `input`, `switch` | Accessible buttons, host-owned IME-safe `input`, boolean toggle. |
| **Overlays** | `modal`, `popover` | Host-managed portal overlays with Esc/back-button handling and focus trapping. |
| **2D Graphics** | `surface2d` | Retained/immediate 2D vector & sprite canvas bound to the `MZ2D` binary ring (`surfaceRef`, `onFrame`). |
| **Media** | `videoTile` | Host-direct muted read-only remote call video slot (`trackId`, `fit="cover" \| "contain"`, `mirror`, `quality="auto" \| "low" \| "medium" \| "high"`) gated by `sfu_remote_video`. |

### Host-Owned `input` Specification (Fixing IME and Bridge Lag)
Driving a controlled text input across an asynchronous worker bridge causes dropped characters, cursor jumps, and broken IME composition—especially critical for **Vietnamese Telex/VNI** (`aa -> â`, `ow -> ơ`) and **CJK** composition.

**Rules:**
1. **`input` is host-owned (uncontrolled-by-default):** The native widget (`GPUI` text input, HTML `<input>`/`<textarea>`, Compose `TextFieldState`, iOS `UITextField`) holds the authoritative buffer and active IME composition state.
2. **Monotonic `revision: u32`:** Every committed text change sent from Host to Sandbox via `UI_EVENT` carries an incrementing `revision: u32` (never emitted mid-composition unless `includeComposing` is opted into for read-only previews).
3. **Conflict-Safe Imperative Updates:** Programmatic resets or edits (`inputRef.setValue(text, { expectedRevision })` emitting `SET_TEXT`) are **dropped by the host** if the host's current `revision !== expectedRevision` or if IME composition is currently active—guaranteeing user typing is never overwritten by stale worker patches.

### Virtualized `scrollList`
Retained trees must respect the host `max_nodes` limit (3,000 nodes). Large feeds (10,000+ rows) must use `<scrollList>`:
- App passes `itemCount`, `estimatedItemSize` (or `fixedItemSize`), and `overscanCount` (default `4`).
- Host emits `UI_EVENT` with `VISIBLE_RANGE_CHANGE { startIndex, endIndex, anchorKey }` as the user scrolls.
- The SDK mounts/retains only the visible window + overscan rows and preserves scroll anchor stability when prepending/updating items.

### Images & Media (`asset://` vs Remote `https://`)
- **Bundled Assets (`asset://icons/logo.png`):** Host decodes directly from the indexed `.mza` file chunk onto GPU/native image caches—zero bytes pass through the sandbox JS heap.
- **Remote Images (`https://...`):** Must either be routed through **Mezon's Media Proxy** (stripping client IP, checking MIME/dimensions, re-encoding unsafe formats) or match `image_proxy_allowlist` in `mezon.app.json`. Arbitrary unproxied external URLs are rejected so capps cannot embed 1x1 tracking pixels to harvest user IPs.

---

## 5. Strict Portable Layout Subset

GPUI uses **Taffy** (CSS Flexbox), Web uses **CSS Flexbox**, while Jetpack Compose (`Column`/`Row`) and SwiftUI (`VStack`/`HStack`) differ significantly on `flex-shrink`, `flex-basis`, and wrapping. To guarantee visual parity without platform-specific forks, `@mezon/capp-sdk` enforces a strict portable layout subset:

| Property | Allowed Values | Cross-Platform Mapping Rule |
| :--- | :--- | :--- |
| `width` / `height` | `"hug"` \| `"fill"` \| `<number>` (dp) | `"hug"` -> intrinsic content size; `"fill"` -> stretch (`100%` / `fillMaxWidth`); fixed `dp` -> exact logical pixels. |
| `weight` | `number` (`> 0`) | Expands along parent main axis (`flexGrow: weight, flexBasis: 0` on Web/Taffy; `Modifier.weight()` on Compose). |
| `gap` | Semantic token (`"xs"`..`"xl"`) or `dp` | Uniform spacing between children on main axis. |
| `padding*` | `padding`, `paddingX`, `paddingY`, `paddingStart`, `paddingEnd`, `paddingTop`, `paddingBottom` | Logical start/end insets flip automatically in RTL; never use `paddingLeft`/`paddingRight`. |
| `align` | `"start"` \| `"center"` \| `"end"` \| `"stretch"` | Cross-axis alignment. |
| `justify` | `"start"` \| `"center"` \| `"end"` \| `"space-between"` | Main-axis distribution. |
| `overflow` | `"visible"` \| `"clip"` | Clipping container bounds (wrapping text/scroll behavior lives on `text` and `scrollList`). |
| `minWidth` / `maxWidth` / `minHeight` / `maxHeight` | `<number>` (dp) | Clamped bounds respected across all four layout engines. |

> **Note on Flex Wrap:** Arbitrary multi-line `flex-wrap` behaves inconsistently across SwiftUI/Compose vs. Flexbox. Use explicit `<row>`/`<column>` nesting or a dedicated `<grid columns={n}>` helper in Layer 1 rather than raw `flexWrap`.

---

## 6. Host-Resolved Semantic Design Tokens

Apps must **never** branch on `ctx.host.theme` to compute raw hex colors (which breaks instant theme switching and high-contrast modes). Instead, primitives accept **semantic token names** resolved natively by each Mezon host:

| Token Group | Examples | Host Behavior |
| :--- | :--- | :--- |
| `surface.*` | `surface.canvas`, `surface.card`, `surface.elevated`, `surface.subtle` | Instant light/dark/OLED/high-contrast adaptation with zero JS round-trip. |
| `text.*` | `text.primary`, `text.secondary`, `text.muted`, `text.onAccent`, `text.danger` | Guaranteed WCAG AA contrast against paired surfaces. |
| `border.*` | `border.subtle`, `border.strong`, `border.focus` | Platform-appropriate hairline widths (`1px`/physical-pixel snapping on GPUI/Retina). |
| `accent.*` | `accent.primary`, `accent.secondary`, `accent.soft` | Reflects Mezon workspace/user accent theme. |
| `status.*` | `status.success`, `status.warning`, `status.danger`, `status.info` | Semantic status palettes. |
| `space.*` / `radius.*` | `xs`, `sm`, `md`, `lg`, `xl` | Consistent spacing/corner scales (`4`, `8`, `12`, `16`, `24` dp). |
| `type.*` | `title`, `subtitle`, `body`, `caption`, `mono` | Respects OS dynamic type / accessibility font scaling on iOS/Android/Desktop. |

---

## 7. Accessibility, RTL & Declarative Motion

- **Accessibility from Day 1:** Every interactive or semantic primitive supports `role`, `accessibilityLabel`, `accessibilityHint`, `liveRegion` (`"none" | "polite" | "assertive"`), `disabled`, and `focusOrder`. Hosts map these directly to ARIA (Web), AccessKit/GPUI semantics (Desktop), Compose `semantics {}` (Android), and `UIAccessibility` (iOS).
- **RTL Support:** All padding, alignment (`start`/`end`), and row horizontal flow respect `ctx.host.dir` (`"ltr" | "rtl"`).
- **Declarative Motion Presets:** Animations are declared as presets on nodes (`enter="fade-slide"`, `transition="spring-snappy"`, `layoutTransition="ease-out"`) and executed at 60–120 Hz directly by the host renderer (GPUI animations, CSS Transitions/WAAPI, Compose `animate*AsState`, CoreAnimation). Per-frame JS animation loops over the UI patch stream are disallowed.
