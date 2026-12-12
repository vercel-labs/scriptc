export interface Element {
  type: string;
  props: { children?: string };
}

export const Fragment = "#fragment";

export function jsx(type: string, props: { children?: string }): Element {
  return { type, props };
}

export function jsxs(type: string, props: { children?: string }): Element {
  return { type, props };
}

export namespace JSX {
  export type Element = import("./jsx-runtime.js").Element;
  export interface IntrinsicElements {
    [name: string]: { children?: string };
  }
}
