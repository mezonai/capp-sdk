import type {
  HostSessionAssertion,
  VoiceRoomJoinOptions,
  VoiceRoomParticipant,
  VoiceSessionSnapshot,
} from "@mezon/capp-wire";

export type HostPlatform = "web" | "desktop" | "android" | "ios";
export type ViewportClass = "compact" | "regular";
export type HostTheme = "light" | "dark" | "high-contrast";
export type HostDir = "ltr" | "rtl";

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface HostInfo {
  readonly platform: HostPlatform;
  readonly viewport: ViewportClass;
  readonly widthDp: number;
  readonly heightDp: number;
  readonly safeArea: SafeAreaInsets;
  readonly theme: HostTheme;
  readonly locale: string;
  readonly dir: HostDir;
  readonly hostVersion: string;
  supports(feature: string): boolean;
}

export interface ScopedUser {
  readonly scopedId: string;
  readonly displayName: string;
  readonly avatarAsset?: string;
}

export interface ScopedChannel {
  readonly scopedId: string;
  readonly type: "dm" | "group" | "thread" | "channel";
}

export interface KvCapability {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  listKeys(prefix?: string): Promise<string[]>;
  usageBytes(): Promise<number>;
}

export type AutoSessionStatus = "idle" | "authenticating" | "authenticated" | "error";

export interface AutoSessionOptions {
  /** Allowlisted backend login endpoint to exchange host `webAppData` for an app session token. */
  loginUrl?: string;
  /** HTTP method used for `loginUrl` (default `"POST"`). */
  method?: "POST" | "PUT";
  /** Custom JSON request body builder (defaults to `JSON.stringify({ webAppData })`). */
  buildBody?: (session: HostSessionAssertion) => string;
  /** Custom token extractor (defaults to parsing `{ accessToken | token, expiresInSec | expiresIn }`). */
  parseResponse?: (res: NetResponse) => { accessToken: string; expiresInSec?: number };
  /** Header name added by `ctx.auth.fetch` (default `"Authorization"`). */
  authHeaderName?: string;
  /** Scheme prefix added by `ctx.auth.fetch` (default `"Bearer"` with `loginUrl`, `"MezonWebApp"` without). */
  authScheme?: string;
  /** Refresh before token expiry in ms (default `30_000`). */
  refreshBufferMs?: number;
}

export interface AutoSessionClient {
  readonly status: () => AutoSessionStatus;
  readonly error: () => string | null;
  readonly hostSession: () => HostSessionAssertion | null;
  ensureLoggedIn(options?: { forceRefresh?: boolean }): Promise<string>;
  fetch(url: string, init?: NetRequestInit): Promise<NetResponse>;
  logout(): void;
}

export interface AuthCapability {
  getToken(options: { audience: string }): Promise<string>;
  getHostSession(options?: { forceRefresh?: boolean }): Promise<HostSessionAssertion>;
  createAutoSession(options?: AutoSessionOptions): AutoSessionClient;
}

export interface NetRequestInit {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface NetResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface NetCapability {
  fetch(url: string, init?: NetRequestInit): Promise<NetResponse>;
}

export interface ChatCardInput {
  title: string;
  subtitle?: string;
  body?: string;
  deepLink?: string;
}

export interface ChatCapability {
  canPostCard(): boolean;
  postCard(card: ChatCardInput, options: { gestureToken: string }): Promise<void>;
  replyInteraction(payload: Record<string, unknown>, options: { gestureToken: string }): Promise<void>;
  openDeepLink(target: string): Promise<void>;
}

export interface AudioMeterSample {
  levelRms: number;
  peakDb: number;
  timestampMs: number;
  speaking: boolean;
}

export interface MediaPickResult {
  assetToken: string;
  mimeType: string;
  width?: number;
  height?: number;
  byteSize: number;
}

export type VideoFitMode = "cover" | "contain";
export type VideoQualityHint = "auto" | "low" | "medium" | "high";
export type RemoteVideoTrackSource = "camera" | "screen";

export interface RemoteVideoTrack {
  trackId: string;
  participantScopedId: string;
  displayName: string;
  source: RemoteVideoTrackSource;
  enabled: boolean;
  muted: boolean;
  width?: number;
  height?: number;
  isSpeaking?: boolean;
}

export interface RemoteVideoTracksSnapshot {
  callActive: boolean;
  tracks: RemoteVideoTrack[];
}

export interface MediaCapability {
  isAudioMeterEnabled(): boolean;
  subscribeAudioMeter(onSample: (sample: AudioMeterSample) => void): () => void;
  pickMedia(
    options: { accept: Array<"image" | "audio" | "video">; maxBytes?: number },
    opts: { gestureToken: string }
  ): Promise<MediaPickResult>;
  isRemoteVideoEnabled(): boolean;
  getRemoteVideoTracks(): Promise<RemoteVideoTracksSnapshot>;
  subscribeRemoteVideoTracks(onUpdate: (snapshot: RemoteVideoTracksSnapshot) => void): () => void;
  isVoiceRoomEnabled(): boolean;
  joinVoiceRoom(
    options: VoiceRoomJoinOptions,
    opts: { gestureToken: string }
  ): Promise<VoiceSessionSnapshot>;
  leaveVoiceRoom(): Promise<VoiceSessionSnapshot>;
  setMicrophoneEnabled(
    enabled: boolean,
    opts?: { gestureToken?: string }
  ): Promise<VoiceSessionSnapshot>;
  setCameraEnabled(
    enabled: boolean,
    opts?: { gestureToken?: string }
  ): Promise<VoiceSessionSnapshot>;
  setScreenShareEnabled(
    enabled: boolean,
    opts?: { gestureToken?: string }
  ): Promise<VoiceSessionSnapshot>;
  getVoiceSession(): Promise<VoiceSessionSnapshot>;
  subscribeVoiceSession(onUpdate: (snapshot: VoiceSessionSnapshot) => void): () => void;
}

export type PaymentProvider = "apple_iap" | "google_play_billing" | "mezon_web_checkout";
export type PaymentKind = "digital_good" | "subscription" | "physical_good";

export interface PurchaseRequest {
  productId: string;
  amountMinor: number;
  currency: string;
  kind: PaymentKind;
  idempotencyKey: string;
  description?: string;
  provider?: PaymentProvider;
}

export interface PurchaseReceipt {
  transactionId: string;
  provider: PaymentProvider;
  productId: string;
  amountMinor: number;
  currency: string;
  verified: boolean;
}

export interface PaymentsCapability {
  isAvailable(): boolean;
  requestPurchase(req: PurchaseRequest, opts: { gestureToken: string }): Promise<PurchaseReceipt>;
}

export type PermissionScope = "camera" | "audio" | "wallet.send_token";
export type PermissionStatus = "undeclared" | "prompt" | "granted" | "denied";
export type PermissionGrantMode = "once" | "always" | "denied";

export interface PermissionRequestResult {
  scope: PermissionScope;
  status: "granted" | "denied";
  mode: PermissionGrantMode;
}

export interface PermissionsCapability {
  query(scopes?: PermissionScope[]): Promise<{ grants: Record<string, PermissionStatus> }>;
  request(
    scope: PermissionScope,
    opts: { gestureToken: string; reason?: string }
  ): Promise<PermissionRequestResult>;
  revoke(scope: PermissionScope): Promise<{ scope: PermissionScope; status: "prompt" }>;
}

export type WalletTransferPurpose = "p2p" | "tip" | "physical_good" | "digital_good";

export interface WalletEnabledStatus {
  enabled: boolean;
  sendToken: boolean;
  permission: PermissionStatus;
}

export interface WalletSendTokenRequest {
  recipientId: string;
  amount: string;
  token?: string;
  purpose?: WalletTransferPurpose;
  memo?: string;
  idempotencyKey: string;
}

export interface WalletTransferReceipt {
  transactionId: string;
  txHash: string;
  status: "confirmed";
  recipientId: string;
  amount: string;
  token: string;
  purpose: WalletTransferPurpose;
  memo?: string;
  timestampMs: number;
}

export interface WalletCapability {
  isAvailable(): boolean;
  getStatus(): Promise<WalletEnabledStatus>;
  sendToken(req: WalletSendTokenRequest, opts: { gestureToken: string }): Promise<WalletTransferReceipt>;
}

export interface ComputeCapability {
  isAvailable(): boolean;
  invoke(fnName: string, input: Uint8Array): Promise<Uint8Array>;
}

export interface Capabilities {
  readonly kv: KvCapability;
  readonly auth: AuthCapability;
  readonly net: NetCapability;
  readonly chat: ChatCapability;
  readonly media: MediaCapability;
  readonly payments: PaymentsCapability;
  readonly permissions: PermissionsCapability;
  readonly wallet: WalletCapability;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface AppContext {
  readonly instanceId: string;
  readonly user: ScopedUser;
  readonly channel: ScopedChannel;
  readonly host: HostInfo;
  readonly caps: Capabilities;
  readonly auth?: AutoSessionClient;
  readonly compute: ComputeCapability;
  readonly log: Logger;
  onMount(cb: () => void | Promise<void>): void;
  onHostUpdate(cb: (host: HostInfo) => void): void;
  onSuspend(cb: () => void | Promise<void>): void;
  onResume(cb: () => void): void;
  onUnmount(cb: () => void | Promise<void>): void;
}

export type SizeValue = "hug" | "fill" | number;
export type SpaceToken = "xs" | "sm" | "md" | "lg" | "xl" | `space.${"xs" | "sm" | "md" | "lg" | "xl"}` | number;
export type RadiusToken = "xs" | "sm" | "md" | "lg" | "xl" | `radius.${"xs" | "sm" | "md" | "lg" | "xl"}` | number;
export type SurfaceToken = "canvas" | "card" | "elevated" | "subtle" | `surface.${"canvas" | "card" | "elevated" | "subtle"}`;
export type ToneToken = "primary" | "secondary" | "muted" | "onAccent" | "danger" | `text.${"primary" | "secondary" | "muted" | "onAccent" | "danger"}` | `status.${"success" | "warning" | "danger" | "info"}`;
export type TextVariant = "title" | "subtitle" | "body" | "caption" | "mono" | `type.${"title" | "subtitle" | "body" | "caption" | "mono"}`;
export type AlignMode = "start" | "center" | "end" | "stretch";
export type JustifyMode = "start" | "center" | "end" | "space-between";

export type MaybeGetter<T> = T | (() => T);

export interface PressEvent {
  nodeId: number;
  gestureToken: string;
}

export interface InputChangeEvent {
  nodeId: number;
  value: string;
  revision: number;
}

export interface SwitchChangeEvent {
  nodeId: number;
  checked: boolean;
}

export interface VisibleRangeEvent {
  nodeId: number;
  startIndex: number;
  endIndex: number;
  anchorKey?: string;
}

export interface CommonProps {
  key?: string | number;
  width?: MaybeGetter<SizeValue>;
  height?: MaybeGetter<SizeValue>;
  minWidth?: MaybeGetter<number>;
  maxWidth?: MaybeGetter<number>;
  minHeight?: MaybeGetter<number>;
  maxHeight?: MaybeGetter<number>;
  weight?: MaybeGetter<number>;
  padding?: MaybeGetter<SpaceToken>;
  paddingX?: MaybeGetter<SpaceToken>;
  paddingY?: MaybeGetter<SpaceToken>;
  paddingStart?: MaybeGetter<SpaceToken>;
  paddingEnd?: MaybeGetter<SpaceToken>;
  paddingTop?: MaybeGetter<SpaceToken>;
  paddingBottom?: MaybeGetter<SpaceToken>;
  surface?: MaybeGetter<SurfaceToken>;
  border?: MaybeGetter<"subtle" | "strong" | "focus" | `border.${"subtle" | "strong" | "focus"}`>;
  radius?: MaybeGetter<RadiusToken>;
  overflow?: MaybeGetter<"visible" | "clip">;
  role?: MaybeGetter<string>;
  accessibilityLabel?: MaybeGetter<string>;
  accessibilityHint?: MaybeGetter<string>;
  liveRegion?: MaybeGetter<"none" | "polite" | "assertive">;
  focusOrder?: MaybeGetter<number>;
  enter?: MaybeGetter<string>;
  transition?: MaybeGetter<string>;
  children?: unknown;
}

export interface LayoutContainerProps extends CommonProps {
  gap?: MaybeGetter<SpaceToken>;
  align?: MaybeGetter<AlignMode>;
  justify?: MaybeGetter<JustifyMode>;
}

export interface InputHandle {
  setValue(text: string): void;
  getRevision(): number;
}

export interface ScrollListProps extends CommonProps {
  itemCount: MaybeGetter<number>;
  estimatedItemSize: MaybeGetter<number>;
  overscanCount?: MaybeGetter<number>;
  onVisibleRangeChange?: (ev: VisibleRangeEvent) => void;
}

export interface TextProps extends CommonProps {
  value: MaybeGetter<string>;
  variant?: MaybeGetter<TextVariant>;
  tone?: MaybeGetter<ToneToken>;
}

export interface ButtonProps extends CommonProps {
  label: MaybeGetter<string>;
  variant?: MaybeGetter<"primary" | "secondary" | "ghost" | "danger">;
  disabled?: MaybeGetter<boolean>;
  onPress?: (ev: PressEvent) => void;
}

export interface InputProps extends CommonProps {
  placeholder?: MaybeGetter<string>;
  maxLength?: MaybeGetter<number>;
  disabled?: MaybeGetter<boolean>;
  includeComposing?: MaybeGetter<boolean>;
  inputRef?: (handle: InputHandle) => void;
  onChange?: (ev: InputChangeEvent) => void;
  onSubmit?: (ev: PressEvent) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface SwitchProps extends CommonProps {
  checked: MaybeGetter<boolean>;
  label?: MaybeGetter<string>;
  disabled?: MaybeGetter<boolean>;
  onChange?: (ev: SwitchChangeEvent) => void;
}

export interface ImageProps extends CommonProps {
  src: MaybeGetter<string>;
}

export interface IconProps extends CommonProps {
  name: MaybeGetter<string>;
  tone?: MaybeGetter<ToneToken>;
}

export interface OverlayProps extends CommonProps {
  open: MaybeGetter<boolean>;
  onDismiss?: () => void;
}

export interface Surface2dHandle {
  clear(colorRgba: number): Surface2dHandle;
  save(): Surface2dHandle;
  restore(): Surface2dHandle;
  transform(a: number, b: number, c: number, d: number, tx: number, ty: number): Surface2dHandle;
  clipRect(x: number, y: number, w: number, h: number): Surface2dHandle;
  fillRect(x: number, y: number, w: number, h: number, radius: number, colorRgba: number): Surface2dHandle;
  strokePath(opts: {
    strokeWidth: number;
    capJoin?: number;
    colorRgba: number;
    verbs: number[];
    points: number[];
  }): Surface2dHandle;
  drawText(opts: { x: number; y: number; sizeDp: number; colorRgba: number; text: string }): Surface2dHandle;
  blitAsset(opts: {
    assetId: number;
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
    alpha?: number;
  }): Surface2dHandle;
  flush(): Uint8Array;
}

export interface SurfaceFrameEvent {
  nodeId: number;
  frameSeq: number;
  timestampMs: number;
  widthDp: number;
  heightDp: number;
  surface: Surface2dHandle;
}

export interface Surface2dProps extends CommonProps {
  surfaceRef?: (handle: Surface2dHandle) => void;
  onFrame?: (ev: SurfaceFrameEvent) => void;
}

export interface VideoTileProps extends CommonProps {
  trackId: MaybeGetter<string>;
  fit?: MaybeGetter<VideoFitMode>;
  mirror?: MaybeGetter<boolean>;
  quality?: MaybeGetter<VideoQualityHint>;
  onPress?: (ev: PressEvent) => void;
}

export interface IntrinsicElements {
  column: LayoutContainerProps;
  row: LayoutContainerProps;
  stack: LayoutContainerProps;
  spacer: CommonProps;
  divider: CommonProps;
  scrollList: ScrollListProps;
  text: TextProps;
  richText: TextProps;
  image: ImageProps;
  icon: IconProps;
  button: ButtonProps;
  input: InputProps;
  switch: SwitchProps;
  modal: OverlayProps;
  popover: OverlayProps;
  surface2d: Surface2dProps;
  videoTile: VideoTileProps;
}
