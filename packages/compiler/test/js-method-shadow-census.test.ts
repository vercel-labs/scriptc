import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

/** Compile `main.ts` against an npm package fixture whose classes install
 * own-property shadows of their methods in constructors (the rxjs
 * OperatorSubscriber pattern), and return the IR body as text. */
async function compileShadowProgram(): Promise<{ ok: boolean; ir: string; diagnostics: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-js-method-shadow-"));
  try {
    const pkg = join(dir, "node_modules", "shadowlib");
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "shadowlib",
        version: "1.0.0",
        type: "module",
        main: "index.js",
        exports: { ".": "./index.js" },
        types: "./index.d.ts",
      }),
    );
    await writeFile(
      join(pkg, "index.js"),
      `
class Base {
  next(v) { this._next(v); }
  _next(v) { console.log('PROTO', v); }
}
class Shadowed extends Base {
  constructor(onNext) {
    super();
    if (onNext) this._next = onNext;
  }
}
export { Base, Shadowed };
`,
    );
    await writeFile(
      join(pkg, "index.d.ts"),
      `
export class Base {
  next(v: string): void;
  _next(v: string): void;
}
export class Shadowed extends Base {
  constructor(onNext: ((v: string) => void) | undefined);
}
`,
    );
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(
      entry,
      `
import { Shadowed } from 'shadowlib';
const s = new Shadowed((v: string) => console.log('OWN', v));
s.next('hello');
`,
    );
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      return { ok: false, ir: "", diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n") };
    const mod = deserializeModule(await readFile(outPath, "utf8"));
    return { ok: true, ir: JSON.stringify(mod.functions), diagnostics: "" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an own-property method shadow installed by an npm-package class constructor keeps checked dispatch", async () => {
  const { ok, ir, diagnostics } = await compileShadowProgram();
  if (!ok) throw new Error(diagnostics);
  // The constructor writes `this._next = onNext`: a direct slot call of
  // `_next` inside `Base.next` would ignore the instance's own property.
  // Correct dispatch reads the property (dynamic or guarded), which shows
  // up as a properties/helper call instead of a bare direct method call.
  // The constructor writes `this._next = onNext`: a direct slot call of
  // `_next` inside `Base.next` would ignore the instance's own property.
  // Correct dispatch reads the property dynamically, so some function body
  // must call the dynamic class-properties helper.
  // Without the census observing the write, the call inside `Base.next`
  // compiles to a statically specialized method function `%%m….Base.next%…`
  // that invokes `_next` as a direct slot call. Once the write is observed,
  // that specialization disappears in favor of dynamic dispatch.
  const fns = JSON.parse(ir) as { name: string; body: unknown }[];
  const nextFn = fns.find((f) => /%%m[0-9a-f]+\.Base\.next%/.test(f.name));
  // `next` may still compile statically; what matters is how it calls
  // `this._next(v)`. A direct callee reference to the prototype method
  // means the own-property shadow can never run.
  expect(nextFn, "Base.next specialization").toBeDefined();
  const body = JSON.stringify(nextFn!.body);
  expect(body).not.toContain("Base._next");
});
