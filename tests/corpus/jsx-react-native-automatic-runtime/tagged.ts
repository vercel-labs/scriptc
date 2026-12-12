export const Fragment = "#tag-fragment";

export function tag(name: string, props: object | null, ...children: unknown[]): string {
  const attributes = Object.entries(props ?? {})
    .map(([key, value]) => ` ${key}=${JSON.stringify(value)}`)
    .join("");
  const inner = children.flat().map((child) => String(child)).join(",");
  return `${name}${attributes}(${inner})`;
}
