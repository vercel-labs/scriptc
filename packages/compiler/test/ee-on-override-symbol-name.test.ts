import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/** Compile a program made of `files` (entry `main.ts`) to IR and hand back
 * the deserialized module when the build reaches it. */
async function compileFiles(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ee-on-override-symbol-"));
  try {
    const entry = join(dir, "main.ts");
    for (const [name, source] of Object.entries(files)) await writeFile(join(dir, name), source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    const mod = result.ok ? deserializeModule(await readFile(outPath, "utf8")) : null;
    return { result, mod };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function compileIr(source: string) {
  return compileFiles({ "main.ts": source });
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

/** The event-name refusal at a registration that can reach an `on` override:
 * the override's slot takes a string, and a symbol name reaches the registry
 * as a pointer-backed key rather than string storage. */
function expectNameRefusal(result: Awaited<ReturnType<typeof compileIr>>["result"]): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("event name");
  expect(refused?.message).toContain("'on' override");
}

const OVERRIDE_BASE = `
import { EventEmitter } from "node:events";
class Derived extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
`;

/** A JavaScript override declares no event annotation, so the checker admits
 * a symbol at its registration site; only the lowering refuses it. */
const JS_OVERRIDE_BASE = `
import { EventEmitter } from "node:events";
export class JsDerived extends EventEmitter {
  on(event, listener) {
    return super.on(event, listener);
  }
}
`;

test("a static symbol name that a string-annotated override cannot take is refused", async () => {
  // The checker answers first here (the override's parameter is `string`);
  // either way the symbol never reaches the slot.
  const { result } = await compileIr(`
${OVERRIDE_BASE}
const derived = new Derived();
const s = Symbol("s");
derived.on(s, () => console.log("s fired"));
`);
  expect(result.ok).toBe(false);
});

test("a static symbol name on a base-typed receiver above an override is refused", async () => {
  // The receiver is typed `EventEmitter`, so the call would reach the
  // override through the instanceOf dispatch helper with a registry key
  // rather than the symbol.
  const { result } = await compileIr(`
${OVERRIDE_BASE}
const emitter: EventEmitter = new Derived();
const s = Symbol("s");
emitter.on(s, () => console.log("s fired"));
`);
  expectNameRefusal(result);
});

test("a static symbol name on a derived-typed JavaScript override is refused", async () => {
  const { result } = await compileFiles({
    "base.js": JS_OVERRIDE_BASE,
    "main.ts": `
import { JsDerived } from "./base.js";
const derived = new JsDerived();
const s = Symbol("s");
derived.on(s, () => console.log("s fired"));
`,
  });
  expectNameRefusal(result);
});

test("a string | symbol union name where an override can answer is refused", async () => {
  const { result } = await compileIr(`
${OVERRIDE_BASE}
function register(name: string | symbol): void {
  const emitter: EventEmitter = new Derived();
  emitter.on(name, () => console.log("fired"));
}
register("x");
`);
  expectNameRefusal(result);
});

test("a checked-dynamic name on a base-typed receiver above an override is refused", async () => {
  // An `any` may hold a symbol at run time, so the registration cannot be
  // dispatched as a string.
  const { result } = await compileIr(`
${OVERRIDE_BASE}
function register(name: any): void {
  const emitter: EventEmitter = new Derived();
  emitter.on(name, () => console.log("fired"));
}
register("x");
`);
  expectNameRefusal(result);
});

test("a checked-dynamic name on a derived-typed JavaScript override is refused", async () => {
  const { result } = await compileFiles({
    "base.js": JS_OVERRIDE_BASE,
    "main.ts": `
import { JsDerived } from "./base.js";
function register(name: any): void {
  const derived = new JsDerived();
  derived.on(name, () => console.log("fired"));
}
register("x");
`,
  });
  expectNameRefusal(result);
});

test("a native symbol subscription keeps its registry key without an override", async () => {
  // The refusal is the override boundary only: the runtime's native
  // registration still converts the symbol by identity.
  const { result, mod } = await compileIr(`
import { EventEmitter } from "node:events";
const emitter = new EventEmitter();
const s = Symbol("s");
emitter.on(s, () => console.log("s fired"));
emitter.emit(s);
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  // The registration and the emit each convert the symbol by identity.
  expect(libCallsOf(mod, "emitter.symName")).toHaveLength(2);
});

test("a string event name on an override keeps dispatching", async () => {
  const { result, mod } = await compileIr(`
${OVERRIDE_BASE}
const derived = new Derived();
derived.on("x", () => console.log("x fired"));
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
});

test("the errorMonitor name on a base-typed receiver above an override is refused", async () => {
  // errorMonitor lowers to its own key rather than a converted symbol, but
  // an override would still receive that key's text instead of the symbol.
  const { result } = await compileIr(`
${OVERRIDE_BASE}
import { errorMonitor } from "node:events";
const emitter: EventEmitter = new Derived();
emitter.on(errorMonitor, () => console.log("monitored"));
`);
  expectNameRefusal(result);
});

test("a native errorMonitor subscription keeps its key without an override", async () => {
  const { result, mod } = await compileIr(`
import { EventEmitter, errorMonitor } from "node:events";
const emitter = new EventEmitter();
emitter.on(errorMonitor, () => console.log("monitored"));
emitter.on("error", () => console.log("handled"));
emitter.emit("error", new Error("boom"));
`);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  expect(libCallsOf(mod, "emitter.errorMonitor").length).toBeGreaterThan(0);
  expect(libCallsOf(mod, "emitter.onDispatch")).toHaveLength(0);
});
