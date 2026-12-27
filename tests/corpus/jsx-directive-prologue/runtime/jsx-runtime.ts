// The automatic runtime: jsx, jsxs and Fragment, with children in props.
export type Props = { [name: string]: unknown };
export interface Element {
  type: string | Component;
  props: Props;
  key: string | undefined;
}
export type Component = (props: Props) => Element;

export const Fragment = "#fragment";

export function jsx(type: string | Component, props: Props, key?: unknown): Element {
  const element = typeof type === "function" ? type(props) : { type, props, key: undefined };
  return { ...element, key: key === undefined ? element.key : String(key) };
}

export const jsxs = jsx;

export namespace JSX {
  export type Element = import("./jsx-runtime.js").Element;
  export interface ElementChildrenAttribute {
    children: {};
  }
  export interface IntrinsicElements {
    div: { id?: string; children?: unknown; key?: unknown };
    i: { children?: unknown; key?: unknown };
    span: { children?: unknown; key?: unknown };
  }
}
