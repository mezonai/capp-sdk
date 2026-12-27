import type { IntrinsicElements } from "./types.js";

export type VNodeChild = VNode | string | number | boolean | null | undefined | VNodeChild[];

export interface ElementVNode {
  readonly $$mezon: "element";
  readonly type: keyof IntrinsicElements;
  readonly key: string | undefined;
  readonly props: Record<string, unknown>;
  readonly children: VNode[];
}

export interface FragmentVNode {
  readonly $$mezon: "fragment";
  readonly key: string | undefined;
  readonly children: VNode[];
}

export interface ForVNode<T = unknown> {
  readonly $$mezon: "for";
  readonly key: string | undefined;
  readonly each: readonly T[] | (() => readonly T[]);
  readonly renderItem: (item: T, index: number) => VNodeChild;
}

export interface ShowVNode<T = unknown> {
  readonly $$mezon: "show";
  readonly key: string | undefined;
  readonly when: T | (() => T);
  readonly fallback?: VNodeChild;
  readonly renderChild: (val: NonNullable<T>) => VNodeChild;
}

export type VNode = ElementVNode | FragmentVNode | ForVNode | ShowVNode;

export function flattenChildren(input: unknown, out: VNode[] = []): VNode[] {
  if (input === null || input === undefined || typeof input === "boolean") {
    return out;
  }
  if (Array.isArray(input)) {
    for (const item of input) flattenChildren(item, out);
    return out;
  }
  if (typeof input === "string" || typeof input === "number") {
    out.push({
      $$mezon: "element",
      type: "text",
      key: undefined,
      props: { value: String(input) },
      children: [],
    });
    return out;
  }
  if (typeof input === "object" && "$$mezon" in input) {
    const v = input as VNode;
    if (v.$$mezon === "fragment") {
      for (const child of v.children) out.push(child);
    } else {
      out.push(v);
    }
  }
  return out;
}

export const Fragment = Symbol.for("mezon.miniapp.fragment");

export function jsx(
  type: unknown,
  rawProps: Record<string, unknown> | null,
  key?: string | number
): VNode {
  const props = rawProps ? { ...rawProps } : {};
  const explicitKey =
    key !== undefined ? String(key) : props.key !== undefined ? String(props.key) : undefined;
  delete props.key;

  if (type === Fragment) {
    return {
      $$mezon: "fragment",
      key: explicitKey,
      children: flattenChildren(props.children),
    };
  }

  if (typeof type === "function") {
    return (type as (p: Record<string, unknown>) => VNode)({
      ...props,
      key: explicitKey,
    });
  }

  const rawChildren = props.children;
  delete props.children;

  return {
    $$mezon: "element",
    type: type as keyof IntrinsicElements,
    key: explicitKey,
    props,
    children: flattenChildren(rawChildren),
  };
}

export const jsxs = jsx;
export const jsxDEV = jsx;

export namespace JSX {
  export type Element = VNode;
  export interface ElementChildrenAttribute {
    children: {};
  }
  export interface IntrinsicAttributes {
    key?: string | number;
  }
  export type IntrinsicElements = import("./types.js").IntrinsicElements;
}
