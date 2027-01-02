import {
  ControlMsgType,
  EventFieldId,
  EventKind,
  HostTree,
  NodeKind,
  PathVerb,
  PropId,
  SizeMode,
  Surface2dOp,
  TokenId,
  TypeTag,
  VideoFit,
  VideoQuality,
  decodeSurface2dFrame,
  encodeControlMessage,
  tokenRadiusDp,
  tokenSpaceDp,
  type DecodedTlvValue,
  type Surface2dCommand,
  type Surface2dFrame,
  type WireLimits,
} from "@mezon/capp-wire";
import type { MzaReader } from "@mezon/capp-bundle";
import type {
  BoundVideoTileInfo,
  RemoteVideoAttachBinding,
  VideoFitName,
  VideoQualityName,
} from "./remote-video.js";
import {
  SHADOW_STYLESHEET,
  tokenBorderColor,
  tokenSurfaceColor,
  tokenTextColor,
} from "./tokens.js";

export interface ShadowRendererOptions {
  sendControlMessage: (bytes: Uint8Array) => void;
  mintGestureToken?: () => bigint;
  bundleReader?: MzaReader;
  imageProxyAllowlist?: string[];
  resolveMediaToken?: (token: string) => string | null;
  theme?: "light" | "dark" | "high-contrast";
  dir?: "ltr" | "rtl";
  limits?: WireLimits;
  sfuRemoteVideoEnabled?: boolean;
  resolveRemoteVideoStream?: (trackId: string, quality: VideoQualityName) => unknown | null;
  onAttachRemoteVideo?: (videoEl: HTMLVideoElement, binding: RemoteVideoAttachBinding) => void;
}

function defaultGestureMint(): bigint {
  const gCrypto = (globalThis as { crypto?: { getRandomValues?: (arr: Uint32Array) => Uint32Array } }).crypto;
  if (gCrypto && typeof gCrypto.getRandomValues === "function") {
    const words = gCrypto.getRandomValues(new Uint32Array(2));
    const tok = (BigInt(words[1]!) << 32n) | BigInt(words[0]!);
    return tok === 0n ? 1n : tok;
  }
  return BigInt(Math.floor(Math.random() * 0x7fffffff) + 1);
}

export class ShadowDomRenderer {
  private readonly shadow: ShadowRoot;
  private readonly tree: HostTree;
  private readonly elements = new Map<number, HTMLElement>();
  private readonly blobUrls = new Map<number, string>();
  private readonly inputRevisions = new Map<number, number>();
  private readonly inputComposing = new Map<number, boolean>();
  private readonly surfaceFrames = new Map<number, Surface2dFrame>();
  private readonly surfaceTickSeq = new Map<number, number>();
  private readonly videoBindings = new Map<number, BoundVideoTileInfo>();
  private authorizedVideoTrackIds: Set<string> | null = null;
  private eventSeq = 1;
  private readonly mintGesture: () => bigint;

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly opts: ShadowRendererOptions
  ) {
    this.tree = new HostTree(opts.limits);
    this.mintGesture = opts.mintGestureToken ?? defaultGestureMint;
    this.shadow = hostEl.attachShadow({ mode: "open" });

    const doc = hostEl.ownerDocument;
    const styleEl = doc.createElement("style");
    styleEl.textContent = SHADOW_STYLESHEET;
    this.shadow.appendChild(styleEl);

    const rootDiv = doc.createElement("div");
    rootDiv.className = "mz-root";
    rootDiv.dataset.nodeId = "0";
    this.shadow.appendChild(rootDiv);
    this.elements.set(0, rootDiv);

    this.setTheme(opts.theme ?? "light");
    this.setDir(opts.dir ?? "ltr");
  }

  getShadowRoot(): ShadowRoot {
    return this.shadow;
  }

  getHostTree(): HostTree {
    return this.tree;
  }

  getElement(nodeId: number): HTMLElement | undefined {
    return this.elements.get(nodeId);
  }

  setTheme(theme: "light" | "dark" | "high-contrast"): void {
    this.hostEl.setAttribute("data-theme", theme);
  }

  setDir(dir: "ltr" | "rtl"): void {
    this.hostEl.setAttribute("dir", dir);
    const root = this.elements.get(0);
    if (root) root.dir = dir;
  }

  applyCommit(packetBytes: Uint8Array): void {
    const startUs = Math.round(performance.now() * 1000);
    const diff = this.tree.applyCommitBytes(packetBytes);
    const doc = this.hostEl.ownerDocument;

    // Destroy removed nodes FIRST so newly created sibling indices match parentEl.children.
    for (const nodeId of diff.destroyed) {
      const prevBinding = this.videoBindings.get(nodeId);
      const el = this.elements.get(nodeId);
      if (prevBinding && el) {
        const wasAttached = prevBinding.state === "active" || prevBinding.state === "bound";
        this.detachVideoElement(
          nodeId,
          el as HTMLVideoElement,
          prevBinding.fit,
          prevBinding.mirror,
          prevBinding.quality,
          wasAttached
        );
      }
      this.videoBindings.delete(nodeId);
      if (el) el.remove();
      this.elements.delete(nodeId);
      const blob = this.blobUrls.get(nodeId);
      if (blob) {
        URL.revokeObjectURL(blob);
        this.blobUrls.delete(nodeId);
      }
      this.inputRevisions.delete(nodeId);
      this.inputComposing.delete(nodeId);
      this.surfaceFrames.delete(nodeId);
      this.surfaceTickSeq.delete(nodeId);
    }

    const parentsToSync = new Set<number>();
    for (const nodeId of diff.created) {
      const node = this.tree.getNode(nodeId);
      if (!node) continue;
      const el = this.createDomElement(doc, nodeId, node.kind);
      this.elements.set(nodeId, el);
      const parentId = node.parentId ?? 0;
      const parentNode = this.tree.getNode(parentId);
      const parentEl = this.elements.get(parentId);
      if (parentEl && parentNode) {
        const idx = parentNode.children.indexOf(nodeId);
        const refNode = parentEl.children.item(idx) ?? null;
        parentEl.insertBefore(el, refNode);
        parentsToSync.add(parentId);
      }
      if (node.kind === NodeKind.VIDEO_TILE) {
        this.syncVideoTileBinding(nodeId);
      }
    }

    for (const nodeId of diff.updatedProps) {
      this.syncProps(nodeId);
    }

    for (const nodeId of diff.updatedText) {
      this.syncText(nodeId);
    }

    for (const parentId of diff.reorderedParents) {
      parentsToSync.add(parentId);
    }

    for (const mv of diff.moved) {
      parentsToSync.add(mv.newParentId);
    }

    for (const parentId of parentsToSync) {
      this.syncChildrenOrder(parentId);
    }

    const durationUs = Math.max(1, Math.round(performance.now() * 1000) - startUs);
    this.opts.sendControlMessage(
      encodeControlMessage({
        type: ControlMsgType.ACK_COMMIT,
        commitSeq: this.tree.commitSeq,
        grantedCredits: 1,
        applyDurationUs: durationUs,
      })
    );
  }

  private createDomElement(doc: Document, nodeId: number, kind: number): HTMLElement {
    let el: HTMLElement;
    switch (kind) {
      case NodeKind.COLUMN:
        el = doc.createElement("div");
        el.className = "mz-col";
        break;
      case NodeKind.ROW:
        el = doc.createElement("div");
        el.className = "mz-row";
        break;
      case NodeKind.STACK:
        el = doc.createElement("div");
        el.className = "mz-stack";
        break;
      case NodeKind.SPACER:
        el = doc.createElement("div");
        el.style.flexGrow = "1";
        break;
      case NodeKind.DIVIDER:
        el = doc.createElement("hr");
        el.className = "mz-divider";
        break;
      case NodeKind.SCROLL_LIST: {
        el = doc.createElement("div");
        el.className = "mz-scroll-list";
        el.addEventListener("scroll", () => {
          const node = this.tree.getNode(nodeId);
          const hid = node?.handlers.get(EventKind.VISIBLE_RANGE_CHANGE);
          if (!hid) return;
          const estProp = node?.props.get(PropId.ESTIMATED_ITEM_SIZE)?.value;
          const itemH = estProp?.tag === TypeTag.F32 ? Math.max(1, estProp.value) : 48;
          const startIndex = Math.max(0, Math.floor(el.scrollTop / itemH));
          const visibleCount = Math.max(1, Math.ceil((el.clientHeight || 300) / itemH));
          this.emitUiEvent(hid, nodeId, EventKind.VISIBLE_RANGE_CHANGE, 0n, [
            { propId: EventFieldId.START_INDEX, value: { tag: TypeTag.I32, value: startIndex } },
            { propId: EventFieldId.END_INDEX, value: { tag: TypeTag.I32, value: startIndex + visibleCount } },
          ]);
        });
        break;
      }
      case NodeKind.TEXT:
      case NodeKind.RICH_TEXT:
        el = doc.createElement(kind === NodeKind.TEXT ? "span" : "div");
        break;
      case NodeKind.IMAGE:
        el = doc.createElement("img");
        break;
      case NodeKind.ICON:
        el = doc.createElement("span");
        el.setAttribute("aria-hidden", "true");
        break;
      case NodeKind.BUTTON: {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "mz-button";
        btn.addEventListener("click", () => {
          const hid = this.tree.getNode(nodeId)?.handlers.get(EventKind.PRESS);
          if (hid !== undefined) {
            this.emitUiEvent(hid, nodeId, EventKind.PRESS, this.mintGesture(), []);
          }
        });
        el = btn;
        break;
      }
      case NodeKind.INPUT: {
        const inp = doc.createElement("input");
        inp.type = "text";
        inp.className = "mz-input";
        this.inputRevisions.set(nodeId, 0);
        this.inputComposing.set(nodeId, false);

        const commitInput = () => {
          const rev = (this.inputRevisions.get(nodeId) ?? 0) + 1;
          this.inputRevisions.set(nodeId, rev);
          const composing = this.inputComposing.get(nodeId) ?? false;
          this.tree.setInputState(nodeId, inp.value, rev, composing);
          if (!composing) {
            const hid = this.tree.getNode(nodeId)?.handlers.get(EventKind.CHANGE);
            if (hid !== undefined) {
              this.emitUiEvent(hid, nodeId, EventKind.CHANGE, 0n, [
                { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: inp.value } },
                { propId: EventFieldId.REVISION, value: { tag: TypeTag.U32, value: rev } },
              ]);
            }
          }
        };

        inp.addEventListener("compositionstart", () => {
          this.inputComposing.set(nodeId, true);
          this.tree.setInputState(
            nodeId,
            inp.value,
            this.inputRevisions.get(nodeId) ?? 0,
            true
          );
        });
        inp.addEventListener("compositionend", () => {
          this.inputComposing.set(nodeId, false);
          commitInput();
        });
        inp.addEventListener("input", () => {
          if (this.inputComposing.get(nodeId)) {
            this.tree.setInputState(
              nodeId,
              inp.value,
              this.inputRevisions.get(nodeId) ?? 0,
              true
            );
            return;
          }
          commitInput();
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            const hid = this.tree.getNode(nodeId)?.handlers.get(EventKind.SUBMIT);
            if (hid !== undefined) {
              this.emitUiEvent(hid, nodeId, EventKind.SUBMIT, this.mintGesture(), []);
            }
          }
        });
        el = inp;
        break;
      }
      case NodeKind.SWITCH: {
        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("role", "switch");
        cb.addEventListener("change", () => {
          const hid = this.tree.getNode(nodeId)?.handlers.get(EventKind.CHANGE);
          if (hid !== undefined) {
            this.emitUiEvent(hid, nodeId, EventKind.CHANGE, this.mintGesture(), [
              { propId: EventFieldId.CHECKED, value: { tag: TypeTag.BOOL, value: cb.checked } },
            ]);
          }
        });
        el = cb;
        break;
      }
      case NodeKind.MODAL:
      case NodeKind.POPOVER: {
        el = doc.createElement("div");
        el.setAttribute("role", kind === NodeKind.MODAL ? "dialog" : "region");
        el.style.display = "none";
        break;
      }
      case NodeKind.SURFACE_2D: {
        const canvas = doc.createElement("canvas");
        canvas.className = "mz-surface2d";
        canvas.width = 640;
        canvas.height = 400;
        el = canvas;
        break;
      }
      case NodeKind.VIDEO_TILE: {
        const video = doc.createElement("video");
        video.className = "mz-video-tile";
        video.autoplay = true;
        video.muted = true;
        video.controls = false;
        video.setAttribute("autoplay", "");
        video.setAttribute("playsinline", "");
        video.setAttribute("muted", "");
        if ("playsInline" in video) {
          video.playsInline = true;
        }
        if ("disablePictureInPicture" in video) {
          (video as HTMLVideoElement & { disablePictureInPicture?: boolean }).disablePictureInPicture = true;
        }
        video.dataset.videoState = "idle";
        video.dataset.videoFit = "cover";
        video.dataset.videoQuality = "auto";
        video.dataset.mirror = "false";
        video.addEventListener("click", () => {
          const hid = this.tree.getNode(nodeId)?.handlers.get(EventKind.PRESS);
          if (hid !== undefined) {
            this.emitUiEvent(hid, nodeId, EventKind.PRESS, this.mintGesture(), []);
          }
        });
        el = video;
        break;
      }
      default:
        el = doc.createElement("div");
        break;
    }

    el.dataset.nodeId = String(nodeId);
    el.dataset.kind = String(kind);
    return el;
  }

  private emitUiEvent(
    handlerId: number,
    nodeId: number,
    eventKind: number,
    gestureToken: bigint,
    fields: Array<{ propId: number; value: any }>
  ): void {
    const eventSeq = this.eventSeq++;
    this.opts.sendControlMessage(
      encodeControlMessage({
        type: ControlMsgType.UI_EVENT,
        handlerId,
        nodeId,
        eventKind,
        eventSeq,
        userGestureToken: gestureToken,
        fields,
      })
    );
  }

  private resolveSpace(tlv: DecodedTlvValue | undefined): string | undefined {
    const v = tlv?.value;
    if (!v) return undefined;
    if (v.tag === TypeTag.TOKEN_ID) {
      const dp = tokenSpaceDp(v.value);
      return dp !== undefined ? `${dp}px` : undefined;
    }
    if (v.tag === TypeTag.F32) return `${v.value}px`;
    return undefined;
  }

  private resolveSize(tlv: DecodedTlvValue | undefined): string | undefined {
    const v = tlv?.value;
    if (!v || v.tag !== TypeTag.SIZE_SPEC) return undefined;
    if (v.mode === SizeMode.HUG) return "fit-content";
    if (v.mode === SizeMode.FILL) return "100%";
    return `${v.dp ?? 0}px`;
  }

  private syncProps(nodeId: number): void {
    const node = this.tree.getNode(nodeId);
    const el = this.elements.get(nodeId);
    if (!node || !el) return;

    const props = node.props;
    const w = this.resolveSize(props.get(PropId.WIDTH));
    el.style.width = w ?? "";
    const h = this.resolveSize(props.get(PropId.HEIGHT));
    el.style.height = h ?? "";

    const minW = this.resolveSize(props.get(PropId.MIN_WIDTH));
    el.style.minWidth = minW ?? "";
    const maxW = this.resolveSize(props.get(PropId.MAX_WIDTH));
    el.style.maxWidth = maxW ?? "";
    const minH = this.resolveSize(props.get(PropId.MIN_HEIGHT));
    el.style.minHeight = minH ?? "";
    const maxH = this.resolveSize(props.get(PropId.MAX_HEIGHT));
    el.style.maxHeight = maxH ?? "";

    const weight = props.get(PropId.WEIGHT)?.value;
    el.style.flex = weight?.tag === TypeTag.F32 ? `${weight.value} 1 0px` : "";

    const gap = this.resolveSpace(props.get(PropId.GAP));
    el.style.gap = gap ?? "";

    const pad = this.resolveSpace(props.get(PropId.PADDING));
    el.style.padding = pad ?? "";
    const padX = this.resolveSpace(props.get(PropId.PADDING_X));
    el.style.paddingInline = padX ?? "";
    const padY = this.resolveSpace(props.get(PropId.PADDING_Y));
    el.style.paddingBlock = padY ?? "";
    const padStart = this.resolveSpace(props.get(PropId.PADDING_START));
    el.style.paddingInlineStart = padStart ?? "";
    const padEnd = this.resolveSpace(props.get(PropId.PADDING_END));
    el.style.paddingInlineEnd = padEnd ?? "";
    const padTop = this.resolveSpace(props.get(PropId.PADDING_TOP));
    el.style.paddingTop = padTop ?? "";
    const padBottom = this.resolveSpace(props.get(PropId.PADDING_BOTTOM));
    el.style.paddingBottom = padBottom ?? "";

    const align = props.get(PropId.ALIGN)?.value;
    if (align?.tag === TypeTag.I32) {
      const map = ["flex-start", "center", "flex-end", "stretch"];
      el.style.alignItems = map[align.value] ?? "stretch";
    } else {
      el.style.alignItems = "";
    }
    const justify = props.get(PropId.JUSTIFY)?.value;
    if (justify?.tag === TypeTag.I32) {
      const map = ["flex-start", "center", "flex-end", "space-between"];
      el.style.justifyContent = map[justify.value] ?? "flex-start";
    } else {
      el.style.justifyContent = "";
    }

    const overflow = props.get(PropId.OVERFLOW)?.value;
    if (overflow?.tag === TypeTag.I32) {
      el.style.overflow = overflow.value === 1 ? "hidden" : "visible";
    } else {
      el.style.overflow = "";
    }

    const surface = props.get(PropId.SURFACE)?.value;
    if (surface?.tag === TypeTag.TOKEN_ID) {
      el.style.backgroundColor = tokenSurfaceColor(surface.value) ?? "";
    } else {
      el.style.backgroundColor = "";
    }

    const tone = props.get(PropId.TONE)?.value;
    if (tone?.tag === TypeTag.TOKEN_ID) {
      el.style.color = tokenTextColor(tone.value) ?? "";
    } else {
      el.style.color = "";
    }

    const border = props.get(PropId.BORDER)?.value;
    if (border?.tag === TypeTag.TOKEN_ID) {
      const css = tokenBorderColor(border.value);
      el.style.border = css ? `1px solid ${css}` : "";
    } else {
      el.style.border = "";
    }

    const radius = props.get(PropId.RADIUS)?.value;
    if (radius?.tag === TypeTag.TOKEN_ID) {
      const dp = tokenRadiusDp(radius.value);
      el.style.borderRadius = dp !== undefined ? `${dp}px` : "";
    } else if (radius?.tag === TypeTag.F32) {
      el.style.borderRadius = `${radius.value}px`;
    } else {
      el.style.borderRadius = "";
    }

    const variant = props.get(PropId.VARIANT)?.value;
    if (variant?.tag === TypeTag.STRING_REF) {
      el.setAttribute("data-variant", variant.text);
      el.style.fontSize = "";
      el.style.fontWeight = "";
      el.style.fontFamily = "";
    } else if (variant?.tag === TypeTag.TOKEN_ID) {
      if (node.kind === NodeKind.BUTTON) {
        if (variant.value === TokenId.TEXT_PRIMARY) el.setAttribute("data-variant", "primary");
        else if (variant.value === TokenId.TEXT_SECONDARY) el.setAttribute("data-variant", "secondary");
        else if (variant.value === TokenId.TEXT_DANGER) el.setAttribute("data-variant", "danger");
        else el.removeAttribute("data-variant");
      } else {
        el.removeAttribute("data-variant");
        el.style.fontSize = "";
        el.style.fontWeight = "";
        el.style.fontFamily = "";
        if (variant.value === TokenId.TYPE_TITLE) {
          el.style.fontSize = "18px";
          el.style.fontWeight = "700";
        } else if (variant.value === TokenId.TYPE_SUBTITLE) {
          el.style.fontSize = "15px";
          el.style.fontWeight = "600";
        } else if (variant.value === TokenId.TYPE_CAPTION) {
          el.style.fontSize = "12px";
        } else if (variant.value === TokenId.TYPE_MONO) {
          el.style.fontFamily = "monospace";
        }
      }
    } else {
      el.removeAttribute("data-variant");
      el.style.fontSize = "";
      el.style.fontWeight = "";
      el.style.fontFamily = "";
    }

    const label = props.get(PropId.LABEL)?.value;
    if (node.kind === NodeKind.BUTTON) {
      el.textContent = label?.tag === TypeTag.STRING_REF ? label.text : "";
    }

    const placeholder = props.get(PropId.PLACEHOLDER)?.value;
    if (node.kind === NodeKind.INPUT) {
      (el as HTMLInputElement).placeholder = placeholder?.tag === TypeTag.STRING_REF ? placeholder.text : "";
    }

    const maxLen = props.get(PropId.MAX_LENGTH)?.value;
    if (node.kind === NodeKind.INPUT) {
      if (maxLen?.tag === TypeTag.I32) {
        (el as HTMLInputElement).maxLength = maxLen.value;
      } else {
        el.removeAttribute("maxlength");
      }
    }

    const disabled = props.get(PropId.DISABLED)?.value;
    if ("disabled" in el) {
      (el as HTMLButtonElement | HTMLInputElement).disabled =
        disabled?.tag === TypeTag.BOOL ? disabled.value : false;
    }

    const checked = props.get(PropId.CHECKED)?.value;
    if (node.kind === NodeKind.SWITCH) {
      (el as HTMLInputElement).checked = checked?.tag === TypeTag.BOOL ? checked.value : false;
    }

    const open = props.get(PropId.OPEN)?.value;
    if (node.kind === NodeKind.MODAL || node.kind === NodeKind.POPOVER) {
      el.style.display = open?.tag === TypeTag.BOOL && open.value ? "flex" : "none";
    }

    const src = props.get(PropId.SRC)?.value;
    if (node.kind === NodeKind.IMAGE) {
      if (src?.tag === TypeTag.STRING_REF) {
        this.applyImageSrc(nodeId, el as HTMLImageElement, src.text);
      } else {
        const prev = this.blobUrls.get(nodeId);
        if (prev) {
          URL.revokeObjectURL(prev);
          this.blobUrls.delete(nodeId);
        }
        (el as HTMLImageElement).removeAttribute("src");
      }
    }

    const iconName = props.get(PropId.ICON_NAME)?.value;
    if (node.kind === NodeKind.ICON) {
      if (iconName?.tag === TypeTag.STRING_REF) {
        el.dataset.icon = iconName.text;
        el.textContent = `[${iconName.text}]`;
      } else {
        delete el.dataset.icon;
        el.textContent = "";
      }
    }

    if (node.kind === NodeKind.VIDEO_TILE) {
      const fit = this.readVideoFit(nodeId);
      const mirror = this.readVideoMirror(nodeId);
      const quality = this.readVideoQuality(nodeId);
      el.style.objectFit = fit;
      el.dataset.videoFit = fit;
      el.dataset.mirror = mirror ? "true" : "false";
      el.style.transform = mirror ? "scaleX(-1)" : "";
      el.dataset.videoQuality = quality;
      this.syncVideoTileBinding(nodeId);
    }

    // Accessibility attributes
    const role = props.get(PropId.ROLE)?.value;
    if (role?.tag === TypeTag.STRING_REF) el.setAttribute("role", role.text);
    else el.removeAttribute("role");
    const a11yLabel = props.get(PropId.ACCESSIBILITY_LABEL)?.value;
    if (a11yLabel?.tag === TypeTag.STRING_REF) el.setAttribute("aria-label", a11yLabel.text);
    else el.removeAttribute("aria-label");
    const a11yHint = props.get(PropId.ACCESSIBILITY_HINT)?.value;
    if (a11yHint?.tag === TypeTag.STRING_REF) el.setAttribute("aria-description", a11yHint.text);
    else el.removeAttribute("aria-description");
    const live = props.get(PropId.LIVE_REGION)?.value;
    if (live?.tag === TypeTag.STRING_REF) el.setAttribute("aria-live", live.text);
    else el.removeAttribute("aria-live");
    const focusOrder = props.get(PropId.FOCUS_ORDER)?.value;
    if (focusOrder?.tag === TypeTag.I32) el.tabIndex = focusOrder.value;
    else el.removeAttribute("tabindex");
  }

  private isUnsafeImageAsset(assetPath: string, bytes: Uint8Array): boolean {
    const low = assetPath.toLowerCase();
    const allowedExt =
      low.endsWith(".png") ||
      low.endsWith(".jpg") ||
      low.endsWith(".jpeg") ||
      low.endsWith(".webp") ||
      low.endsWith(".gif");
    if (!allowedExt) return true;
    let i = 0;
    if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      i = 3;
    }
    while (i < bytes.byteLength && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
      i++;
    }
    const head = new TextDecoder("utf-8", { fatal: false })
      .decode(bytes.subarray(i, Math.min(bytes.byteLength, i + 64)))
      .toLowerCase();
    return (
      head.startsWith("<svg") ||
      head.startsWith("<?xml") ||
      head.startsWith("<!doctype") ||
      head.startsWith("<html")
    );
  }

  private applyImageSrc(nodeId: number, img: HTMLImageElement, src: string): void {
    img.referrerPolicy = "no-referrer";
    img.setAttribute?.("referrerpolicy", "no-referrer");
    if (src.startsWith("media://")) {
      const token = src.slice("media://".length);
      const resolved = token ? this.opts.resolveMediaToken?.(token) ?? null : null;
      if (resolved) {
        img.src = resolved;
        delete img.dataset.blockedSrc;
        return;
      }
      img.removeAttribute("src");
      img.dataset.blockedSrc = src;
      return;
    }
    if (src.startsWith("asset://")) {
      const assetPath = src.slice("asset://".length);
      try {
        if (this.opts.bundleReader?.hasFile(assetPath)) {
          const bytes = this.opts.bundleReader.readFile(assetPath);
          if (this.isUnsafeImageAsset(assetPath, bytes)) {
            const prev = this.blobUrls.get(nodeId);
            if (prev) {
              URL.revokeObjectURL(prev);
              this.blobUrls.delete(nodeId);
            }
            img.removeAttribute("src");
            img.dataset.blockedSrc = src;
            img.alt = "Blocked unsafe image asset";
            return;
          }
          const low = assetPath.toLowerCase();
          const mime =
            low.endsWith(".jpg") || low.endsWith(".jpeg")
              ? "image/jpeg"
              : low.endsWith(".webp")
                ? "image/webp"
                : low.endsWith(".gif")
                  ? "image/gif"
                  : "image/png";
          const prev = this.blobUrls.get(nodeId);
          if (prev) URL.revokeObjectURL(prev);
          const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
          this.blobUrls.set(nodeId, blobUrl);
          delete img.dataset.blockedSrc;
          img.src = blobUrl;
          return;
        }
      } catch {
        // Malformed or invalid bundle asset path blocked cleanly
      }
      img.removeAttribute("src");
      img.alt = "Missing asset";
      return;
    }
    try {
      const u = new URL(src);
      const allowed = this.opts.imageProxyAllowlist ?? [];
      if (u.protocol === "https:" && allowed.includes(u.origin)) {
        img.src = src;
        return;
      }
    } catch {
      // Invalid URL blocked
    }
    img.removeAttribute("src");
    img.dataset.blockedSrc = src;
  }

  private syncText(nodeId: number): void {
    const node = this.tree.getNode(nodeId);
    const el = this.elements.get(nodeId);
    if (!node || !el) return;
    if (node.kind === NodeKind.INPUT) {
      (el as HTMLInputElement).value = node.text;
    } else {
      el.textContent = node.text;
    }
  }

  getLastSurface2dFrame(nodeId: number): Surface2dFrame | undefined {
    return this.surfaceFrames.get(nodeId);
  }

  setAuthorizedRemoteVideoTracks(trackIds: Iterable<string> | null): void {
    this.authorizedVideoTrackIds = trackIds === null ? null : new Set(trackIds);
    for (const [nodeId, el] of this.elements.entries()) {
      const node = this.tree.getNode(nodeId);
      if (node?.kind === NodeKind.VIDEO_TILE && el) {
        this.syncVideoTileBinding(nodeId);
      }
    }
  }

  getBoundVideoTiles(): BoundVideoTileInfo[] {
    return Array.from(this.videoBindings.values()).map((b) => ({ ...b }));
  }

  private readVideoFit(nodeId: number): VideoFitName {
    const fitVal = this.tree.getNode(nodeId)?.props.get(PropId.VIDEO_FIT)?.value;
    return fitVal?.tag === TypeTag.I32 && fitVal.value === VideoFit.CONTAIN ? "contain" : "cover";
  }

  private readVideoQuality(nodeId: number): VideoQualityName {
    const qVal = this.tree.getNode(nodeId)?.props.get(PropId.VIDEO_QUALITY)?.value;
    if (qVal?.tag === TypeTag.I32) {
      if (qVal.value === VideoQuality.LOW) return "low";
      if (qVal.value === VideoQuality.MEDIUM) return "medium";
      if (qVal.value === VideoQuality.HIGH) return "high";
    }
    return "auto";
  }

  private readVideoMirror(nodeId: number): boolean {
    const mVal = this.tree.getNode(nodeId)?.props.get(PropId.MIRROR)?.value;
    return mVal?.tag === TypeTag.BOOL && mVal.value;
  }

  private detachVideoElement(
    nodeId: number,
    videoEl: HTMLVideoElement,
    fit: VideoFitName,
    mirror: boolean,
    quality: VideoQualityName,
    wasAttached: boolean
  ): void {
    (videoEl as unknown as { srcObject: unknown }).srcObject = null;
    if (wasAttached && this.opts.onAttachRemoteVideo) {
      this.opts.onAttachRemoteVideo(videoEl, {
        nodeId,
        trackId: null,
        fit,
        mirror,
        quality,
      });
    }
  }

  private syncVideoTileBinding(nodeId: number): void {
    const node = this.tree.getNode(nodeId);
    const el = this.elements.get(nodeId);
    if (!node || !el || node.kind !== NodeKind.VIDEO_TILE) return;
    const videoEl = el as HTMLVideoElement;
    videoEl.muted = true;
    videoEl.controls = false;

    const fit = this.readVideoFit(nodeId);
    const mirror = this.readVideoMirror(nodeId);
    const quality = this.readVideoQuality(nodeId);
    const trackProp = node.props.get(PropId.TRACK_ID)?.value;
    const trackId = trackProp?.tag === TypeTag.STRING_REF ? trackProp.text : null;
    const prev = this.videoBindings.get(nodeId);
    const wasAttached = prev?.state === "active" || prev?.state === "bound";

    if (!this.opts.sfuRemoteVideoEnabled) {
      this.detachVideoElement(nodeId, videoEl, fit, mirror, quality, wasAttached);
      delete videoEl.dataset.trackId;
      videoEl.dataset.videoState = "denied";
      this.videoBindings.set(nodeId, {
        nodeId,
        trackId: null,
        fit,
        mirror,
        quality,
        state: "denied",
      });
      return;
    }

    if (
      !trackId ||
      (this.authorizedVideoTrackIds !== null && !this.authorizedVideoTrackIds.has(trackId))
    ) {
      this.detachVideoElement(nodeId, videoEl, fit, mirror, quality, wasAttached);
      if (trackId) {
        videoEl.dataset.trackId = trackId;
      } else {
        delete videoEl.dataset.trackId;
      }
      const nextState: BoundVideoTileInfo["state"] = trackId ? "unavailable" : "idle";
      videoEl.dataset.videoState = nextState;
      this.videoBindings.set(nodeId, {
        nodeId,
        trackId,
        fit,
        mirror,
        quality,
        state: nextState,
      });
      return;
    }

    videoEl.dataset.trackId = trackId;
    let nextState: BoundVideoTileInfo["state"] = "bound";
    if (this.opts.onAttachRemoteVideo) {
      this.opts.onAttachRemoteVideo(videoEl, {
        nodeId,
        trackId,
        fit,
        mirror,
        quality,
      });
      nextState = "active";
    } else if (this.opts.resolveRemoteVideoStream) {
      const stream = this.opts.resolveRemoteVideoStream(trackId, quality) ?? null;
      (videoEl as unknown as { srcObject: unknown }).srcObject = stream;
      nextState = stream ? "active" : "unavailable";
    }
    videoEl.dataset.videoState = nextState;
    this.videoBindings.set(nodeId, {
      nodeId,
      trackId,
      fit,
      mirror,
      quality,
      state: nextState,
    });
  }

  applySurface2dPacket(packetBytes: Uint8Array): Surface2dFrame {
    const frame = decodeSurface2dFrame(packetBytes);
    const node = this.tree.getNode(frame.nodeId);
    if (!node || node.kind !== NodeKind.SURFACE_2D) {
      throw new Error(`surface2d target node ${frame.nodeId} missing or not SURFACE_2D`);
    }
    this.surfaceFrames.set(frame.nodeId, frame);
    const canvas = this.elements.get(frame.nodeId) as HTMLCanvasElement | undefined;
    const ctx2d = canvas?.getContext?.("2d");
    if (canvas && ctx2d) {
      this.paintCanvas2d(ctx2d, canvas, frame.commands);
    }
    return frame;
  }

  dispatchSurfaceFrameTick(
    nodeId: number,
    timestampMs = Date.now(),
    widthDp = 320,
    heightDp = 200
  ): boolean {
    const node = this.tree.getNode(nodeId);
    const el = this.elements.get(nodeId);
    if (!node || node.kind !== NodeKind.SURFACE_2D || !el) return false;
    if (el.style.display === "none" || el.style.visibility === "hidden") return false;
    const nextSeq = (this.surfaceTickSeq.get(nodeId) ?? 0) + 1;
    this.surfaceTickSeq.set(nodeId, nextSeq);
    this.opts.sendControlMessage(
      encodeControlMessage({
        type: ControlMsgType.SURFACE_FRAME_TICK,
        nodeId,
        frameSeq: nextSeq,
        timestampMs,
        widthDp,
        heightDp,
      })
    );
    return true;
  }

  private rgbaToCss(rgba: number): string {
    const r = (rgba >>> 24) & 0xff;
    const g = (rgba >>> 16) & 0xff;
    const b = (rgba >>> 8) & 0xff;
    const a = ((rgba & 0xff) / 255).toFixed(3);
    return `rgba(${r},${g},${b},${a})`;
  }

  private paintCanvas2d(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    commands: Surface2dCommand[]
  ): void {
    ctx.save();
    let localDepth = 0;
    try {
      for (const cmd of commands) {
        switch (cmd.op) {
          case Surface2dOp.CLEAR:
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = this.rgbaToCss(cmd.colorRgba);
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.restore();
            break;
          case Surface2dOp.SAVE:
            ctx.save();
            localDepth += 1;
            break;
          case Surface2dOp.RESTORE:
            if (localDepth > 0) {
              ctx.restore();
              localDepth -= 1;
            }
            break;
          case Surface2dOp.TRANSFORM:
            ctx.transform(cmd.a, cmd.b, cmd.c, cmd.d, cmd.tx, cmd.ty);
            break;
          case Surface2dOp.CLIP_RECT:
            ctx.beginPath();
            ctx.rect(cmd.x, cmd.y, cmd.w, cmd.h);
            ctx.clip();
            break;
          case Surface2dOp.FILL_RECT: {
            ctx.fillStyle = this.rgbaToCss(cmd.colorRgba);
            const r = Math.min(cmd.radius, cmd.w / 2, cmd.h / 2);
            if (r > 0 && typeof ctx.roundRect === "function") {
              ctx.beginPath();
              ctx.roundRect(cmd.x, cmd.y, cmd.w, cmd.h, r);
              ctx.fill();
            } else {
              ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
            }
            break;
          }
          case Surface2dOp.STROKE_PATH: {
            const capIdx = cmd.capJoin & 0x0f;
            const joinIdx = (cmd.capJoin >> 4) & 0x0f;
            const caps: CanvasLineCap[] = ["butt", "round", "square"];
            const joins: CanvasLineJoin[] = ["miter", "round", "bevel"];
            ctx.lineCap = caps[capIdx] ?? "butt";
            ctx.lineJoin = joins[joinIdx] ?? "miter";
            ctx.lineWidth = cmd.strokeWidth;
            ctx.strokeStyle = this.rgbaToCss(cmd.colorRgba);
            ctx.beginPath();
            let pi = 0;
            for (const v of cmd.verbs) {
              if (v === PathVerb.MOVE_TO && pi + 1 < cmd.points.length) {
                ctx.moveTo(cmd.points[pi++]!, cmd.points[pi++]!);
              } else if (v === PathVerb.LINE_TO && pi + 1 < cmd.points.length) {
                ctx.lineTo(cmd.points[pi++]!, cmd.points[pi++]!);
              } else if (v === PathVerb.QUAD_TO && pi + 3 < cmd.points.length) {
                ctx.quadraticCurveTo(
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!
                );
              } else if (v === PathVerb.CUBIC_TO && pi + 5 < cmd.points.length) {
                ctx.bezierCurveTo(
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!,
                  cmd.points[pi++]!
                );
              } else if (v === PathVerb.CLOSE) {
                ctx.closePath();
              }
            }
            ctx.stroke();
            break;
          }
          case Surface2dOp.DRAW_TEXT:
            ctx.fillStyle = this.rgbaToCss(cmd.colorRgba);
            ctx.font = `${cmd.sizeDp}px sans-serif`;
            ctx.fillText(cmd.text, cmd.x, cmd.y);
            break;
          case Surface2dOp.BLIT_ASSET:
            // Host asset blitting placeholder; keep globalAlpha scoped without leaking across ops.
            break;
        }
      }
    } finally {
      while (localDepth > 0) {
        ctx.restore();
        localDepth -= 1;
      }
      ctx.restore();
    }
  }

  private syncChildrenOrder(parentId: number): void {
    const parentNode = this.tree.getNode(parentId);
    const parentEl = this.elements.get(parentId);
    if (!parentNode || !parentEl) return;
    for (const cid of parentNode.children) {
      const childEl = this.elements.get(cid);
      if (childEl) parentEl.appendChild(childEl);
    }
  }
}
