/* A class whose merged interface declares a member that a linked module
 * installs on the prototype with Object.defineProperty: calls on instances
 * dispatch to the installed function directly, and the install itself
 * leaves no runtime definition behind. A later write to the member keeps
 * the prototype-view dispatch. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile } from "@scriptc/compiler";

async function emitIr(files: Record<string, string>, entry = "main.ts"): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-"));
  for (const [name, source] of Object.entries(files)) writeFileSync(join(outDir, name), source);
  const result = await compile(join(outDir, entry), {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.artifact.path, "utf8");
}

const widget = `
export class Widget {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  describe(): string {
    return "widget " + this.value;
  }
}
`;

const augmentation = `
import { Widget } from "./widget.js";
declare module "./widget.js" {
  interface Widget {
    boost(n: number): number;
  }
}
Object.defineProperty(Widget.prototype, "boost", {
  value: function (this: Widget, n: number): number {
    return this.value * n;
  },
  configurable: true,
  writable: true,
});
`;

test("an installed interface member lowers to a direct static call", async () => {
  const ir = await emitIr({
    "widget.ts": widget,
    "augmentation.ts": augmentation,
    "main.ts": `
import { Widget } from "./widget.js";
import "./augmentation.js";
const widget = new Widget(3);
console.log(widget.describe(), widget.boost(2));
`,
  });
  expect(ir).toContain("Widget.boost");
  expect(ir).not.toContain("dynInvoke");
  const classes = JSON.parse(ir).classes as { name: string; methods?: string[] }[];
  const def = classes.find((cls) => cls.name.endsWith(".Widget"));
  expect(def?.methods).toEqual(["describe", "boost"]);
});

test("a later write keeps the member's prototype view", async () => {
  const ir = await emitIr({
    "widget.ts": widget,
    "augmentation.ts": augmentation,
    "main.ts": `
import { Widget } from "./widget.js";
import "./augmentation.js";
const widget = new Widget(3);
(Widget.prototype as unknown as { boost: (n: number) => number }).boost = function (n: number) {
  return n + 100;
};
console.log(widget.boost(2));
`,
  });
  // The replacement is observed: calls read the prototype slot instead of
  // the direct method.
  expect(ir).toContain("Widget.boost");
  expect(ir.includes("%method.value") || ir.includes("dyn.class")).toBe(true);
});

test("a member without its installing module stays out of the class", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-"));
  writeFileSync(join(dir, "widget.ts"), widget);
  writeFileSync(
    join(dir, "main.ts"),
    `
import { Widget } from "./widget.js";
console.log(new Widget(1).describe());
`,
  );
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-"));
  mkdirSync(outDir, { recursive: true });
  const result = await compile(join(dir, "main.ts"), {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const ir = readFileSync(result.artifact.path, "utf8");
  expect(ir).not.toContain("boost");
});

test("an installed member stays in the static tier under --strict", () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-strict-"));
  writeFileSync(join(outDir, "widget.ts"), widget);
  writeFileSync(join(outDir, "augmentation.ts"), augmentation);
  writeFileSync(
    join(outDir, "main.ts"),
    `
import { Widget } from "./widget.js";
import "./augmentation.js";
const widget = new Widget(3);
console.log(widget.boost(2));
`,
  );
  const { coverage } = analyze(join(outDir, "main.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
});

test("a Proxy around an instance is refused rather than statically dispatched", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-proxy-"));
  writeFileSync(join(outDir, "widget.ts"), widget);
  writeFileSync(join(outDir, "augmentation.ts"), augmentation);
  writeFileSync(
    join(outDir, "main.ts"),
    `
import { Widget } from "./widget.js";
import "./augmentation.js";
const widget = new Widget(3);
const proxied = new Proxy(widget, {});
console.log(proxied.boost(2));
`,
  );
  const result = await compile(join(outDir, "main.ts"), {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
      "a Proxy over a class instance",
    );
});

function countCalls(ir: string, callee: string): number {
  let count = 0;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record["kind"] === "call" && record["callee"] === callee) count += 1;
    for (const value of Object.values(record)) walk(value);
  };
  walk(JSON.parse(ir));
  return count;
}

test("a replaced installed member evaluates a side-effecting receiver once", async () => {
  const ir = await emitIr({
    "main.ts": `
class W { v = 1; }
interface W { hit(): number; }
Object.defineProperty(W.prototype, "hit", {
  value: function (this: W) { return this.v; },
});
const w = new W();
(W.prototype as any).hit = function (this: W) { return this.v + 10; };
function pick(): W { return w; }
console.log(pick().hit());
`,
  });
  expect(countCalls(ir, "pick")).toBe(1);
});

test("an effectful descriptor keeps its evaluation", async () => {
  const ir = await emitIr({
    "main.ts": `
class W {}
interface W { tagged(): void; }
Object.defineProperty(W.prototype, "tagged", {
  value: function (this: W): void {},
  configurable: (console.log("descriptor effect"), true),
});
`,
  });
  expect(ir).toContain("descriptor effect");
});

test("a promoted member with a covariant override of a different native ABI is refused", async () => {
  // Base returns unknown (checked-dynamic ABI), derived returns number
  // (double ABI). A virtual call through Base would pass the wrong
  // representation, so promotion is refused instead of compiling it.
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-prototype-augmentation-covariant-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
class Base { tag = 1; }
interface Base { value(): unknown; }
Object.defineProperty(Base.prototype, "value", {
  value: function (this: Base): unknown { return this.tag; },
  configurable: true,
});
class Derived extends Base {
  value(): number { return 2; }
}
const base: Base = new Derived();
console.log(base.value());
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
      "overrides it with a different native signature",
    );
});
