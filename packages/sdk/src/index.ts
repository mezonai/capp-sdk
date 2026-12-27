// Object-capability SDK: NEVER export a global `caps` singleton here.
// Capabilities are strictly injected via `setup(ctx)` -> `ctx.caps`.
export {
  createSignal,
  createEffect,
  createMemo,
  onCleanup,
  batch,
  untrack,
  type Accessor,
  type Setter,
} from "./signals.js";
export { For, Show } from "./components.js";
export { defineApp, mountApp, type AppDefinition, type HostMountConfig, type MountedMiniApp } from "./define-app.js";
export { Fragment, jsx, jsxs } from "./jsx-runtime.js";
export type * from "./types.js";
