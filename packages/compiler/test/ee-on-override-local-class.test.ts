import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/** A function-local class whose `on` override is registered through the class
 * value in the same scope: the call dispatches statically to the override's
 * slot, whose body runs in the enclosing function's frame. */
const LOCAL_DIRECT = `
import { EventEmitter } from "node:events";
function make(): void {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  const local = new Local();
  local.on("x", () => console.log("x fired"));
  local.emit("x");
}
make();
`;

/** A factory hands a function-local subclass's instance out as an
 * `EventEmitter`: the registration site is typed above the class and lowered
 * outside its evaluation, so the override's slot (which captures that
 * evaluation's frame) cannot answer it. */
const LOCAL_ESCAPING = `
import { EventEmitter } from "node:events";
function make(): EventEmitter {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  return new Local();
}
const e = make();
e.on("x", () => console.log("x fired"));
e.emit("x");
`;

/** The LOCAL_ESCAPING shape for `once`: Node's once registers through
 * `this.on`, so a base-typed `once` lowered before the function-local
 * class's body would register past its `on` override. */
const ONCE_ESCAPING = `
import { EventEmitter } from "node:events";
function make(): EventEmitter {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  return new Local();
}
const e = make();
e.once("x", () => console.log("x fired"));
e.emit("x");
`;

/** The same shape for `events.once`: Node registers through the emitter's
 * own `on()` (eventTargetAgnosticAddListener), so a base-typed call lowered
 * before the function-local class's body registers past its override. */
const EVENTS_ONCE_ESCAPING = `
import * as events from "node:events";
function make(): events.EventEmitter {
  class Local extends events.EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  return new Local();
}
const e = make();
void events.once(e, "x");
e.emit("x");
`;

/** The same shape for `events.on`: Node registers through the emitter's own
 * `on()`, so a base-typed call lowered before the function-local class's
 * body registers past its override. */
const EVENTS_ON_ESCAPING = `
import * as events from "node:events";
function make(): events.EventEmitter {
  class Local extends events.EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  return new Local();
}
const e = make();
void events.on(e, "x");
e.emit("x");
`;

/** A stored method value: the read has to answer the function the override
 * replaces, which a compiled class keeps as a registration slot. */
const STORED_METHOD_VALUE = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    console.log("override ran");
    return super.on(event, listener);
  }
}
const e = new Base();
const on = e.on;
on.call(e, "x", () => console.log("x fired"));
e.emit("x");
`;

/** A JavaScript ancestor whose `on` override declares the polymorphic `this`
 * result (so the checker types a subclass registration as the derived class)
 * and may answer a replacement object for a runtime-selected event. */
const JS_REPLACING_BASE = `
import { EventEmitter } from "node:events";
const make = (value) => value;
export class Base extends EventEmitter {
  /** @returns {this} */
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new Base());
    return this;
  }
}
`;

/** The same replacing body with no result annotation: the checker infers the
 * checked-dynamic value, so a subclass registration is typed above the
 * derived class and needs no derived view. */
const JS_OPEN_RESULT_BASE = `
import { EventEmitter } from "node:events";
const make = (value) => value;
export class Base extends EventEmitter {
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new Base());
    return this;
  }
}
`;

/** Compile a program made of `files` (entry `main.ts`) to IR, handing back
 * the deserialized module when the build reaches it. */
async function compileFiles(files: Record<string, string>, entryName = "main.ts") {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ee-on-override-local-"));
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

/** Every `libCall` of `fn` in the module. */
function libCallsOf(mod: unknown, fn: string): unknown[] {
  const found: unknown[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as { kind?: unknown; fn?: unknown };
    if (node.kind === "libCall" && node.fn === fn) found.push(value);
    for (const child of Object.values(value)) visit(child);
  };
  visit(mod);
  return found;
}

/** Every call whose callee ends with `suffix`. */
function callsTo(mod: unknown, suffix: string): unknown[] {
  const found: unknown[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as { kind?: unknown; callee?: unknown };
    if (node.kind === "call" && typeof node.callee === "string" && node.callee.endsWith(suffix))
      found.push(value);
    for (const child of Object.values(value)) visit(child);
  };
  visit(mod);
  return found;
}

test("a function-local on override compiles and its direct registration dispatches", async () => {
  const { result, mod } = await compileIr(LOCAL_DIRECT);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  // The slot lowered once, inside the class value's evaluation, and the
  // registration calls it directly: the runtime registration is the
  // override's own `super.on` forward, never the site's.
  expect(callsTo(mod, ".on:override")).toHaveLength(1);
  expect(libCallsOf(mod, "emitter.on")).toEqual([]);
});

test("a base-typed registration above a function-local on override is refused by name", async () => {
  const { result } = await compileIr(LOCAL_ESCAPING);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'Local'");
  expect(refused?.message).toContain("function-local class");
});

test("a base-typed once above a function-local on override is refused by name", async () => {
  const { result } = await compileIr(ONCE_ESCAPING);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'once'");
  expect(refused?.message).toContain("'Local'");
  expect(refused?.message).toContain("function-local class");
});

test("a base-typed events.once above a function-local on override is refused by name", async () => {
  const { result } = await compileIr(EVENTS_ONCE_ESCAPING);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("events.once");
  expect(refused?.message).toContain("'Local'");
  expect(refused?.message).toContain("function-local class");
});

test("a base-typed events.on above a function-local on override is refused by name", async () => {
  const { result } = await compileIr(EVENTS_ON_ESCAPING);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("events.on");
  expect(refused?.message).toContain("'Local'");
  expect(refused?.message).toContain("function-local class");
});

test("a registration above a local override dispatches once the class has lowered", async () => {
  // The class statement lowers before the registration in the same body, so
  // the dispatch helper tests the class and calls its slot.
  const { result, mod } = await compileIr(`
import { EventEmitter } from "node:events";
function attach(target: EventEmitter): void {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      return super.on(event, listener);
    }
  }
  target = new Local();
  target.on("x", () => console.log("x fired"));
  target.emit("x");
}
attach(new EventEmitter());
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect(mod!.functions.some((fn) => fn.name.includes("onDispatch"))).toBe(true);
  expect(callsTo(mod, ".on:override")).toHaveLength(1);
});

test("a stored on method value on an override class is refused by name", async () => {
  const { result } = await compileIr(STORED_METHOD_VALUE);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'on' as a value");
  expect(refused?.message).toContain("'Base'");
});

test("a used result of a replacing inherited JavaScript on override is refused by name", async () => {
  const { result } = await compileFiles({
    "base.js": JS_REPLACING_BASE,
    "main.ts": `
import { Base } from "./base.js";
class Derived extends Base {}
const d = new Derived();
const r = d.on("swap", () => console.log("swap fired"));
console.log("replacement is derived", r instanceof Derived);
d.emit("swap");
`,
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("replacement object");
  expect(refused?.message).toContain("'Base'");
  expect(refused?.message).toContain("'Derived'");
});

test("a discarded result of the same replacing override keeps the ancestor ABI", async () => {
  const { result, mod } = await compileFiles({
    "base.js": JS_REPLACING_BASE,
    "main.ts": `
import { Base } from "./base.js";
class Derived extends Base {}
const d = new Derived();
d.on("swap", () => console.log("swap fired"));
d.emit("swap");
`,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
});

test("a registration result the checker does not type as the derived class keeps the slot ABI", async () => {
  // The body may answer a replacement object, but the checker infers the
  // checked-dynamic value, so the call site is typed above the derived class
  // and the value already fits: no derived view, no proof, no refusal.
  const { result, mod } = await compileFiles({
    "base.js": JS_OPEN_RESULT_BASE,
    "main.ts": `
import { Base } from "./base.js";
class Derived extends Base {}
const d = new Derived();
const r = d.on("swap", () => console.log("swap fired"));
console.log("replacement is a base", r instanceof Base);
d.emit("swap");
`,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect((result.diagnostics ?? []).some((d) => d.code === "SC1090")).toBe(false);
});

test("a namespace-qualified heritage names its local override at a registration above it", async () => {
  const { result } = await compileIr(`
import * as events from "node:events";
function make(): events.EventEmitter {
  class Local extends events.EventEmitter {
    on(event: string, listener: () => void): this {
      console.log("override ran");
      return super.on(event, listener);
    }
  }
  return new Local();
}
const e = make();
e.on("x", () => console.log("x fired"));
e.emit("x");
`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'Local'");
  expect(refused?.message).toContain("function-local class");
});

test("a namespace-qualified local override dispatches when the class is in scope", async () => {
  const { result, mod } = await compileIr(`
import * as events from "node:events";
function attach(): void {
  class Local extends events.EventEmitter {
    on(event: string, listener: () => void): this {
      return super.on(event, listener);
    }
  }
  const local = new Local();
  local.on("x", () => console.log("x fired"));
  local.emit("x");
}
attach();
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect(callsTo(mod, ".on:override")).toHaveLength(1);
});

test("an ordinary prototype field reaches the stored method guard", async () => {
  // The exemption is for the built-in prototype object the `.call` sites
  // select, resolved by symbol: an object field named `prototype` is not one,
  // so the stored member goes through the same refusal.
  const { result } = await compileIr(`
import { EventEmitter } from "node:events";
class Overrider extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
const holder = { prototype: new Overrider() };
const saved = holder.prototype.on;
saved.call(holder.prototype, "x", () => console.log("x fired"));
`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'on' as a value");
  expect(refused?.message).toContain("'Overrider'");
});

test("the built-in EventEmitter prototype keeps its method value", async () => {
  const { result, mod } = await compileIr(`
import { EventEmitter } from "node:events";
class Overrider extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
const e = new EventEmitter();
EventEmitter.prototype.on.call(e, "x", () => console.log("x fired"));
e.emit("x");
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
});

test("the bracket spelling of the stored method value is refused, and its call compiles", async () => {
  const base = `
import { EventEmitter } from "node:events";
class Overrider extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
const e = new Overrider();
`;
  const read = await compileIr(
    `${base}const saved = e["on"];\nsaved.call(e, "x", () => console.log("x"));\n`,
  );
  expect(read.result.ok).toBe(false);
  if (!read.result.ok) {
    const refused = read.result.diagnostics.find((d) => d.code === "SC1090");
    expect(refused?.message).toContain("'on' as a value");
    expect(refused?.message).toContain("'Overrider'");
  }
  const call = await compileIr(
    `${base}e["on"]("x", () => console.log("x fired"));\ne.emit("x");\n`,
  );
  if (!call.result.ok)
    throw new Error(call.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(call.mod!)).toEqual([]);
});
