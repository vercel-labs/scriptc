import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

/** Compile `source` (entry `main.ts`) to IR and hand back the module. */
async function compileIr(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ee-on-override-names-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    const mod = result.ok ? deserializeModule(await readFile(outPath, "utf8")) : null;
    return { result, mod };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every direct-call callee in `value`. */
function calleesOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) calleesOf(item, out);
    return out;
  }
  if (value === null || typeof value !== "object") return out;
  const node = value as { kind?: unknown; callee?: unknown };
  if (node.kind === "call" && typeof node.callee === "string") out.add(node.callee);
  for (const child of Object.values(value)) calleesOf(child, out);
  return out;
}

/** Each class declares its `on` override under a different static spelling,
 * and every registration goes through an ancestor EventEmitter reference. */
const SPELLINGS = `
import { EventEmitter } from "node:events";
const K = "on";
class DoubleQuoted extends EventEmitter {
  "on"(event: string, listener: () => void): this {
    console.log("double");
    return super.on(event, listener);
  }
}
class SingleQuoted extends EventEmitter {
  'on'(event: string, listener: () => void): this {
    console.log("single");
    return super.on(event, listener);
  }
}
class ComputedLiteral extends EventEmitter {
  ["on"](event: string, listener: () => void): this {
    console.log("computed");
    return super["on"](event, listener);
  }
}
class ComputedConstant extends EventEmitter {
  [K](event: string, listener: () => void): this {
    console.log("constant");
    return super.on(event, listener);
  }
}
function register(e: EventEmitter): void {
  e.on("x", () => console.log("x"));
}
register(new DoubleQuoted());
register(new SingleQuoted());
register(new ComputedLiteral());
register(new ComputedConstant());
`;

const CLASSES = ["DoubleQuoted", "SingleQuoted", "ComputedLiteral", "ComputedConstant"];

test("quoted and computed on overrides take the override slot", async () => {
  const { result, mod } = await compileIr(SPELLINGS);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  const names = new Set(mod!.functions.map((fn) => fn.name));
  for (const cls of CLASSES) {
    expect(names.has(`%${cls}.on:override`), cls).toBe(true);
    // Never an ordinary method under 'on', which ancestor-typed
    // registrations would skip.
    expect(names.has(`%${cls}.on`), cls).toBe(false);
  }
});

test("ancestor-typed registrations dispatch to quoted and computed on overrides", async () => {
  const { result, mod } = await compileIr(SPELLINGS);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  const register = mod!.functions.find((fn) => fn.name.endsWith("register"));
  expect(register).toBeDefined();
  // The registration routes through a helper that tests each override class.
  const reached = new Set<string>();
  const pending = [...calleesOf(register!.body)];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const callee = pending.pop()!;
    if (seen.has(callee)) continue;
    seen.add(callee);
    reached.add(callee);
    if (callee.endsWith(".on:override")) continue;
    const fn = mod!.functions.find((f) => f.name === callee);
    if (fn) pending.push(...calleesOf(fn.body));
  }
  for (const cls of CLASSES) expect(reached.has(`%${cls}.on:override`), cls).toBe(true);
});

test("a quoted emitter member outside the overridable surface keeps its fence", async () => {
  const { result } = await compileIr(`
import { EventEmitter } from "node:events";
class Quoted extends EventEmitter {
  "once"(event: string, listener: () => void): this {
    return super.once(event, listener);
  }
}
new Quoted().once("x", () => console.log("x"));
`);
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result.diagnostics)).toContain(
    "overriding the EventEmitter member 'once' (the runtime owns the emitter surface)",
  );
});
