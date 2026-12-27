import {
  flattenChildren,
  type ForVNode,
  type ShowVNode,
  type VNode,
  type VNodeChild,
} from "./jsx-runtime.js";

export function For<T>(props: {
  each: readonly T[] | (() => readonly T[]);
  key?: string | number;
  children: (item: T, index: number) => VNodeChild;
}): VNode {
  return {
    $$mezon: "for",
    key: props.key !== undefined ? String(props.key) : undefined,
    each: props.each,
    renderItem: props.children,
  } as unknown as ForVNode;
}

export function Show<T>(props: {
  when: T | (() => T);
  fallback?: VNodeChild;
  key?: string | number;
  children: VNodeChild | ((val: NonNullable<T>) => VNodeChild);
}): VNode {
  const renderChild =
    typeof props.children === "function"
      ? (props.children as (val: NonNullable<T>) => VNodeChild)
      : () => props.children;
  return {
    $$mezon: "show",
    key: props.key !== undefined ? String(props.key) : undefined,
    when: props.when,
    fallback: props.fallback,
    renderChild,
  } as unknown as ShowVNode;
}

export function expandStaticVNodes(vnodes: VNode[]): Array<{
  type: import("./types.js").IntrinsicElements extends infer E ? keyof E : never;
  key?: string;
  props: Record<string, unknown>;
  children: VNode[];
}> {
  const out: Array<any> = [];
  for (const v of vnodes) {
    if (v.$$mezon === "element") {
      out.push(v);
    } else if (v.$$mezon === "fragment") {
      out.push(...expandStaticVNodes(v.children));
    } else if (v.$$mezon === "for") {
      const items = typeof v.each === "function" ? v.each() : v.each;
      for (let i = 0; i < items.length; i++) {
        const rendered = flattenChildren(v.renderItem(items[i]!, i));
        out.push(...expandStaticVNodes(rendered));
      }
    } else if (v.$$mezon === "show") {
      const cond = typeof v.when === "function" ? (v.when as () => unknown)() : v.when;
      const chosen = cond
        ? flattenChildren(v.renderChild(cond as NonNullable<unknown>))
        : flattenChildren(v.fallback);
      out.push(...expandStaticVNodes(chosen));
    }
  }
  return out;
}
