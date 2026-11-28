import type { Labeled } from "greeter-dep";

export interface GreetOptions {
  loud?: boolean;
}

// A dead pure-annotated const with no static lowering (cookie's
// NullObject shape) — pins the @__PURE__ elision: the build must succeed
// with this statement dropped, because nothing below uses the binding.
const Legacy = /* @__PURE__ */ (() => {
  const C = function () {};
  C.prototype = Object.create(null);
  return C;
})() as unknown as { new (): any };

export function greet(name: string, options?: GreetOptions): string {
  const base = `hello, ${name}`;
  return options?.loud ? base.toUpperCase() + "!" : base;
}

export function exclaim(s: string): string {
  return s + "!";
}

// An unused suppression: the error it annotated is one only this package's
// own dependency versions produce; scriptc's world (its lib and @types)
// does not, and the unused directive must not fail a provenance build.
// @ts-expect-error
export const greeting: string = "hello";

// A DOM-only type name: the type checks only with the "lib" this package's
// own tsconfig names, which the fetched tree does not share with the app.
export function tag(value: HeadersInit): boolean {
  return Array.isArray(value);
}

export function describeLabeled(value: Labeled): string {
  return value.text;
}
