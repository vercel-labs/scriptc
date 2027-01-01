import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";
import type { IrExpr, IrModule } from "../../../ir/ir.js";
import { everyStmtList } from "../../../ir/traverse.js";

async function compileIr(
  source: string,
  fileName = "main.ts",
): Promise<{ ok: boolean; diagnostics: string[]; module: IrModule | null }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-bytes-at-"));
  try {
    const entry = join(dir, fileName);
    const outPath = join(dir, "main.ir");
    await writeFile(entry, source, "utf8");
    const result = await compile(entry, { outputKind: "ir", outDir: dir, outPath });
    if (!result.ok) {
      return {
        ok: false,
        diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`),
        module: null,
      };
    }
    const raw = await readFile(result.artifact.path, "utf8");
    return { ok: true, diagnostics: [], module: deserializeModule(raw) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function collectExprs(mod: IrModule): IrExpr[] {
  const exprs: IrExpr[] = [];
  for (const fn of mod.functions) {
    everyStmtList(fn.body, {
      expr: (e) => {
        exprs.push(e);
        return true;
      },
      stmt: () => true,
    });
  }
  return exprs;
}

test("Buffer.prototype.at and Uint8Array.prototype.at lower to %bytes.at helpers without SC2020", async () => {
  const res = await compileIr(`
const bytes = Buffer.from("a\\n");
const view = new Uint8Array([1, 2, 3]);
console.log(bytes.at(-1), view.at(0), view.at(9));
`);
  expect(res.diagnostics).toEqual([]);
  expect(res.ok).toBe(true);
  const helpers = res.module!.functions.filter((fn) => fn.name.startsWith("%bytes.at"));
  expect(helpers.length).toBe(1);
});

test("typed-array union .at lowers to a %union.at dispatcher over %bytes.at helpers", async () => {
  const res = await compileIr(`
function last(v: Buffer | Uint16Array): number | undefined {
  return v.at(-1);
}
console.log(last(Buffer.from([1, 2])), last(new Uint16Array([300, 400])));
`);
  expect(res.diagnostics).toEqual([]);
  expect(res.ok).toBe(true);
  expect(res.module!.functions.some((fn) => fn.name.startsWith("%union.at"))).toBe(true);
  const helpers = res.module!.functions.filter((fn) => fn.name.startsWith("%bytes.at"));
  expect(helpers.length).toBe(2);
});

test("mutable-buffer .at emits bytes.requireLive before reading length", async () => {
  const res = await compileIr(
    `
const ab = new ArrayBuffer(4, { maxByteLength: 8 });
const view = new Uint8Array(ab);
ab.resize(2);
console.log(view.at(0));
`,
  );
  expect(res.diagnostics).toEqual([]);
  expect(res.ok).toBe(true);
  const helper = res.module!.functions.find((fn) => fn.name.startsWith("%bytes.at"));
  expect(helper).toBeDefined();
  const libCalls = collectExprs(res.module!).filter(
    (e): e is Extract<IrExpr, { kind: "libCall" }> => e.kind === "libCall",
  );
  expect(libCalls.some((e) => e.fn === "bytes.requireLive")).toBe(true);
});

test("JavaScript coerced index arguments to Buffer.prototype.at compile cleanly", async () => {
  const res = await compileIr(
    `
const bytes = Buffer.from("a\\n");
console.log(bytes.at(), bytes.at("-1"), bytes.at({ valueOf() { return -1; } }));
`,
    "main.mjs",
  );
  expect(res.diagnostics).toEqual([]);
  expect(res.ok).toBe(true);
  expect(res.module!.functions.some((fn) => fn.name.startsWith("%bytes.at"))).toBe(true);
});

test(".at with spread arguments is refused with SC2020", async () => {
  const res = await compileIr(`
const bytes = Buffer.from("ab");
const args: [number] = [-1];
console.log(bytes.at(...args));
`);
  expect(res.ok).toBe(false);
  expect(res.diagnostics.some((d) => d.includes("SC2020") && d.includes(".at with spread"))).toBe(
    true,
  );
});
