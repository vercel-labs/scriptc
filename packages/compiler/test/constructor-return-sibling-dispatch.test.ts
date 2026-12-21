import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrExpr, IrModule } from "../src/ir/ir.js";

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-constructor-return-dispatch-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every expression in the module whose method or callee names `method`. */
function callsOf(module: IrModule, method: string): IrExpr[] {
  const found: IrExpr[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const expr = node as Partial<IrExpr> & { method?: string; callee?: string };
    if (
      (expr.kind === "call" || expr.kind === "virtualCall") &&
      (expr.method === method || expr.callee === `%Base.${method}`)
    )
      found.push(expr as IrExpr);
    for (const value of Object.values(node)) visit(value);
  };
  visit(module.functions);
  return found;
}

const names = (module: IrModule): string[] => module.functions.map((fn) => fn.name);

const WRAPPER = `
class Base {
  tag: string;
  constructor(tag: string) { this.tag = tag; }
  check(): string { return "base:" + this.tag; }
}
`;

// A constructor that answers an object it did not allocate keeps that
// object's class. A value typed as the wrapper may therefore be a sibling's
// instance, so a call through the wrapper's type must reach the sibling's
// override: the vtable stays, and the override is emitted.
test("a sibling's override is dispatched through the returned object", async () => {
  const module = await lower(`${WRAPPER}
class Wrapper extends Base {
  constructor(inner: Base) { super(inner.tag); return inner; }
}
class Admin extends Base {
  check(): string { return "admin:" + this.tag; }
}
const wrapped = new Wrapper(new Admin("a"));
console.log(wrapped.check());
`);
  const calls = callsOf(module, "check");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ kind: "virtualCall", className: "Wrapper", method: "check" });
  expect(names(module)).toContain("%Admin.check");
});

// The wrapper that allocates its own receiver answers no other class's
// instance: one implementation is reachable, so the call stays direct.
test("a wrapper with its own receiver devirtualizes", async () => {
  const module = await lower(`${WRAPPER}
class Wrapper extends Base {
  constructor(tag: string) { super(tag); }
}
class Admin extends Base {
  check(): string { return "admin:" + this.tag; }
}
const wrapped = new Wrapper("a");
console.log(wrapped.check());
`);
  const calls = callsOf(module, "check");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ kind: "call", callee: "%Base.check" });
  expect(names(module)).not.toContain("%Admin.check");
});
