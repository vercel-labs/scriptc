import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/** A chain where the derived override stores `super.on(event, listener)` in a
 * local before returning it: the checker types the expression as the derived
 * `this`, so the stored value and the return keep that view. */
const STORED_SUPER_ON = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event: string, listener: () => void): this {
    const forwarded = super.on(event, listener);
    return forwarded;
  }
}
const derived = new Derived();
derived.on("x", () => console.log("x"));
derived.emit("x");
`;

/** A base-typed registration whose listener declares more required
 * parameters than the descendant override's listener slot. */
const WIDER_LISTENER = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: (n: number) => void): this {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    return this;
  }
}
function attach(target: EventEmitter): EventEmitter {
  return target.on("count", (n: number, label: string) => console.log(n, label));
}
attach(new Derived());
`;

/** A `this`-typed override that discards the forward's result: the ancestor
 * ABI is enough, so no derived view (and no downcast) is needed. */
const DISCARDED_SUPER_ON = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event: string, listener: () => void): this {
    super.on(event, listener);
    return this;
  }
}
const derived = new Derived();
derived.on("x", () => console.log("x"));
derived.emit("x");
`;

/** An unannotated JavaScript ancestor may answer a replacement object for a
 * runtime-selected event. A JavaScript derived override discards the result,
 * so the registration keeps the ancestor ABI and must not narrow it to the
 * derived class (that `downcast` aborts when the replacement is a plain
 * ancestor instance). */
const JS_DISCARDED_REPLACEMENT = `
import { EventEmitter } from "node:events";
const make = (value) => value;
class PickingEmitter extends EventEmitter {
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new PickingEmitter());
    return this;
  }
}
class Derived extends PickingEmitter {
  on(event, listener) {
    super.on(event, listener);
    return this;
  }
}
const derived = new Derived();
derived.on("hello", () => console.log("hello fired"));
derived.emit("hello");
const swapped = derived.on("swap", () => console.log("swap fired"));
console.log("swapped is derived", swapped === derived);
`;

/** A JavaScript forwarding chain that stores the forward's result: the
 * ancestor's body only forwards, so the derived view the checker assigned to
 * the expression keeps the receiver and is valid. */
const JS_STORED_SUPER_ON = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event, listener) {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event, listener) {
    const forwarded = super.on(event, listener);
    return forwarded;
  }
}
const derived = new Derived();
derived.on("x", () => console.log("x"));
derived.emit("x");
`;

/** A JSDoc-typed JavaScript ancestor that only forwards: its result is the
 * runtime receiver, so a `this`-typed derived override may keep the derived
 * view. */
const JS_FORWARDING_BASE = `
import { EventEmitter } from "node:events";
export class Base extends EventEmitter {
  /**
   * @param {string} event
   * @param {(n: number) => void} listener
   * @returns {this}
   */
  on(event, listener) {
    return super.on(event, listener);
  }
}
`;

/** The same JavaScript ancestor, but one branch answers a replacement
 * object. The result cannot be narrowed to a derived class. */
const JS_REPLACING_BASE = `
import { EventEmitter } from "node:events";
const make = (value) => value;
export class Base extends EventEmitter {
  /**
   * @param {string} event
   * @param {(n: number) => void} listener
   * @returns {this}
   */
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new Base());
    return this;
  }
}
`;

/** A TypeScript derived override that stores the forward's result, which
 * requires the derived `this` view. */
const TS_STORED_FORWARD = `
import { Base } from "./base.js";
class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    const forwarded = super.on(event, listener);
    return forwarded;
  }
}
const derived = new Derived();
derived.on("x", (n) => console.log(n));
derived.emit("x", 1);
`;

/** Compile a program made of `files` (entry `main.ts`) to IR, handing back
 * the deserialized module when the build reaches it. */
async function compileFiles(files: Record<string, string>, entryName = "main.ts") {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ee-on-override-"));
  try {
    const entry = join(dir, entryName);
    for (const [name, source] of Object.entries(files)) await writeFile(join(dir, name), source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    const mod = result.ok ? deserializeModule(await readFile(outPath, "utf8")) : null;
    return { result, mod };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function compileIr(source: string, fileName = "main.ts") {
  return compileFiles({ [fileName]: source }, fileName);
}

/** Every `downcast` node whose wrapped value is a call to `callee`. */
function downcastsOfCall(mod: unknown, callee: string): unknown[] {
  const found: unknown[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as {
      kind?: unknown;
      type?: { kind?: unknown; className?: unknown };
      value?: { kind?: unknown; callee?: unknown };
    };
    if (node.kind === "downcast" && node.value?.kind === "call" && node.value.callee === callee)
      found.push(value);
    for (const child of Object.values(value)) visit(child);
  };
  visit(mod);
  return found;
}

test("storing super.on in a derived on override lowers to valid IR", async () => {
  const { result, mod } = await compileIr(STORED_SUPER_ON);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  // The forward through the ancestor's slot answers the topmost override
  // class, and the expression holds the derived `this` the checker assigned.
  let derivedViews = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as {
      kind?: unknown;
      type?: { kind?: unknown; className?: unknown };
      value?: unknown;
    };
    const inner = node.value as { kind?: unknown; callee?: unknown } | undefined;
    if (
      node.kind === "downcast" &&
      node.type?.kind === "object" &&
      node.type.className === "Derived" &&
      inner?.kind === "call" &&
      inner.callee === "%Base.on:override"
    )
      derivedViews++;
    for (const child of Object.values(value)) visit(child);
  };
  visit(mod!.functions);
  expect(derivedViews).toBe(1);
});

test("a discarded super.on result keeps the ancestor ABI without a downcast", async () => {
  const { result, mod } = await compileIr(DISCARDED_SUPER_ON);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
  expect(downcastsOfCall(mod, "%Base.on:override")).toEqual([]);
});

test("a JavaScript replacement-returning ancestor keeps the discarded result's ABI", async () => {
  const { result, mod } = await compileIr(JS_DISCARDED_REPLACEMENT, "main.js");
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
  // The forward is discarded, so the ancestor's replacement object never
  // reaches a derived-class guard.
  expect(downcastsOfCall(mod, "%PickingEmitter.on:override")).toEqual([]);
});

test("a JavaScript forwarding chain that stores the result lowers to valid IR", async () => {
  const { result, mod } = await compileIr(JS_STORED_SUPER_ON, "main.js");
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
  const views = downcastsOfCall(mod, "%Base.on:override") as {
    type?: { kind?: string; className?: string };
  }[];
  expect(views).toHaveLength(1);
  expect(views[0]?.type?.kind).toBe("object");
  expect(views[0]?.type?.className).toBe("Derived");
});

test("a forwarding JavaScript ancestor keeps the derived view for a stored result", async () => {
  const { result, mod } = await compileFiles({
    "base.js": JS_FORWARDING_BASE,
    "main.ts": TS_STORED_FORWARD,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
});

/** A TypeScript derived override over the replacement-returning JavaScript
 * ancestor that forwards in an effect-only position: nothing reads the
 * ancestor's result, so the registration keeps the ancestor ABI. */
function effectOnlyForward(body: string): string {
  return `
import { Base } from "./base.js";
class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    ${body}
    return this;
  }
}
const derived = new Derived();
derived.on("x", (n) => console.log(n));
derived.emit("x", 1);
`;
}

/** Effect-only spellings of the forward. None of them reads the ancestor's
 * result, so none may ask the checker for a derived view (the `downcast`
 * that provides one aborts when the ancestor answered a replacement
 * object). */
const EFFECT_ONLY_FORWARDS: [string, string][] = [
  ["a for-statement initializer", "for (super.on(event, listener); false;) {}"],
  ["a comma's non-final operand", "(super.on(event, listener), 0);"],
  ["a void operand bound to a local", "const ignored = void super.on(event, listener);"],
  ["parenthesized statement", "(((super.on(event, listener))));"],
];

for (const [label, body] of EFFECT_ONLY_FORWARDS) {
  test(`an effect-only super.on in ${label} keeps the ancestor ABI`, async () => {
    const { result, mod } = await compileFiles({
      "base.js": JS_REPLACING_BASE,
      "main.ts": effectOnlyForward(body),
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    expect(validateModule(mod!)).toEqual([]);
    expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
    // Nothing reads the ancestor's result, so the replacement object never
    // reaches a derived-class guard.
    expect(downcastsOfCall(mod, "%Base.on:override")).toEqual([]);
  });
}

test("a comma's final operand still reads the ancestor result", async () => {
  const { result } = await compileFiles({
    "base.js": JS_REPLACING_BASE,
    "main.ts": `
import { Base } from "./base.js";
class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    return (console.log("before"), super.on(event, listener));
  }
}
const derived = new Derived();
derived.on("x", (n) => console.log(n));
derived.emit("x", 1);
`,
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("replacement object");
});

test("an unprovable derived narrowing over a replacing JavaScript ancestor is refused", async () => {
  const { result } = await compileFiles({
    "base.js": JS_REPLACING_BASE,
    "main.ts": TS_STORED_FORWARD,
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'Base'");
  expect(refused?.message).toContain("replacement object");
});

test("a listener wider than the override's slot is refused by name, not by an IR error", async () => {
  const { result } = await compileIr(WIDER_LISTENER);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  expect(codes).toContain("SC1090");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'Base'");
  expect(refused?.message).toContain("listener");
});
