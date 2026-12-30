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
export { defineApp, mountApp, type AppAuthConfig, type AppDefinition, type HostMountConfig, type MountedCapp } from "./define-app.js";
export {
  buildHostSessionAssertion,
  parseMezonWebAppData,
  type HostSessionAssertion,
  type HostSessionUser,
  type ParsedMezonWebAppData,
} from "./host-auth.js";
export {
  EMPTY_VOICE_SESSION_SNAPSHOT,
  normalizeVoiceRoomKey,
  type VoiceRoomJoinOptions,
  type VoiceRoomParticipant,
  type VoiceSessionSnapshot,
} from "@mezon/capp-wire";
export { Fragment, jsx, jsxs } from "./jsx-runtime.js";
export type * from "./types.js";
