export type Props = { [name: string]: unknown };

export const Fragment = "#auto-fragment";

function render(type: string, children: unknown): string {
  const list = Array.isArray(children) ? children : [children];
  return `${type}[${list.map((child) => JSON.stringify(child)).join(",")}]`;
}

export function jsx(type: string, props: Props): string {
  return render(type, props["children"] ?? null);
}

export function jsxs(type: string, props: Props): string {
  return render(type, props["children"] ?? []);
}

export namespace JSX {
  export type Element = string;
  export interface IntrinsicElements {
    [name: string]: object;
  }
}
