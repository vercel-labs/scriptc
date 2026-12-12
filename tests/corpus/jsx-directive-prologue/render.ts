// Renders elements to HTML-like text.
import type { Element } from "#jsx/jsx-runtime";

export function render(value: unknown): string {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(render).join("");
  const element = value as Element;
  if (element.type === "#fragment") return render(element.props.children);
  if (typeof element.type === "function") return render(element.type(element.props));
  return `<${element.type}>${render(element.props.children)}</${element.type}>`;
}
