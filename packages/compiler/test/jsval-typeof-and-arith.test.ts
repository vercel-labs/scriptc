import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, serializeModule, validateModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";
import { JS_BITS } from "../src/backend/llvm/jsval-encoding.js";
import { planInlineArrays } from "../src/ir/inline-arrays.js";
import {
  F64,
  JSVAL,
  VOID,
  type IrExpr,
  type IrModule,
  type IrType,
  type SrcLoc,
} from "../src/ir/ir.js";

const repoRoot = join(import.meta.dirname, "../../..");
const loc: SrcLoc = { file: "probe.ts", start: 0, end: 0 };

/** Compiles a program to IR, returning its diagnostics and the module. */
async function compileToIr(source: string): Promise<{
  mod: IrModule | null;
  messages: string[];
  warnings: string[];
}> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-jsval-"));
  try {
    await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    return {
      mod: result.ok ? deserializeModule(await readFile(outPath, "utf8")) : null,
      messages: (result.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`),
      warnings: (result.ok ? (result.warnings ?? []) : []).map((d) => `${d.code}: ${d.message}`),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The emitted text of the one function holding `text`, without its braces. */
function functionContaining(llvm: string, text: string): string {
  const fn = llvm.split(/\n(?=define )/).find((f) => f.includes(text)) ?? "";
  const end = fn.indexOf("\n}");
  return end < 0 ? fn : fn.slice(0, end);
}

/** The one basic block of `mod`'s arithmetic fast path, the block holding its
 * fadd. */
function fastPathBlock(mod: IrModule): string {
  expect(validateModule(mod)).toEqual([]);
  const blocks = emitLlvmModule(mod)
    .split(/\n(?=\S+:)/)
    .filter((b) => b.includes("fadd double"));
  expect(blocks).toHaveLength(1);
  return blocks[0]!;
}

const param = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const fromF64 = (value: IrExpr): IrExpr => ({
  kind: "libCall",
  fn: "js.fromF64",
  args: [value],
  type: JSVAL,
  loc,
});

/** `r = left + b` over jsvals, with `left` supplied by the caller. */
function arithmeticModule(left: IrExpr): IrModule {
  return {
    irVersion: 17,
    sourceFile: "probe.ts",
    entry: "__main",
    functions: [
      {
        name: "__main",
        tier: "dynamic",
        params: [
          { localId: "a.0", name: "a", type: JSVAL },
          { localId: "b.0", name: "b", type: JSVAL },
          { localId: "n.0", name: "n", type: F64 },
        ],
        returnType: VOID,
        locals: [
          { id: "a.0", name: "a", type: JSVAL, mutable: false },
          { id: "b.0", name: "b", type: JSVAL, mutable: false },
          { id: "n.0", name: "n", type: F64, mutable: false },
          { id: "r.0", name: "r", type: JSVAL, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "r.0",
            init: {
              kind: "libCall",
              fn: "js.add",
              args: [left, param("b.0", JSVAL)],
              type: JSVAL,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  };
}

test("js.typeof dispatches on the word's tag and calls the runtime only for a cell", async () => {
  const { mod, messages } = await compileToIr(`
function kind(): string {
  let v: any = 0;
  v = v + 1;
  return typeof v;
}
console.log(kind(), kind() === "number");
`);
  expect(messages).toEqual([]);
  expect(mod).not.toBeNull();
  expect(validateModule(mod!)).toEqual([]);

  const wide = functionContaining(emitLlvmModule(mod!), "js.typeof.c");
  expect(wide).not.toBe("");
  expect(wide).toContain("icmp ult i64");
  expect(wide).toContain(JS_BITS.limit);
  expect(wide.match(/@scr_dyn_typeof\(/g) ?? []).toHaveLength(1);
  expect(wide).not.toContain("@scr_js_to_dyn");
  const cell = /js\.typeof\.c\d+:\n([\s\S]*?)\n\S+:/.exec(wide)?.[1] ?? "";
  expect(cell).toContain("call ptr @scr_dyn_typeof(");

  const narrow = functionContaining(
    emitLlvmModule(mod!, { pointerBits: 32, wasi: true }),
    "call ptr @scr_dyn_typeof(ptr",
  );
  expect(narrow).toContain("call ptr @scr_dyn_typeof(");
  expect(narrow).not.toContain("js.typeof.");
  expect(narrow).not.toContain("lshr i64");
});

test("a canonical jsval plus jsval needs no NaN canonicalization", () => {
  const block = fastPathBlock(arithmeticModule(param("a.0", JSVAL)));
  expect(block).toContain("fadd double");
  expect(block).not.toContain("fcmp uno");
});

test("the double limit is the special tag's base, above the NaN x86 makes", () => {
  const limit = BigInt.asUintN(64, BigInt(JS_BITS.limit));
  expect(limit).toBe(0xfff9n << 48n);
  expect(BigInt.asUintN(64, BigInt(JS_BITS.undefined))).toBe(limit);
  expect(0xfff8000000000000n).toBeLessThan(limit);
});

test("a raw js.fromF64 parameter keeps the NaN canonicalization", () => {
  const block = fastPathBlock(arithmeticModule(fromF64(param("n.0", F64))));
  expect(block).toContain("fadd double");
  expect(block).toContain("fcmp uno");
});

test("a raw js.fromF64 of a NaN literal keeps the NaN canonicalization", () => {
  const block = fastPathBlock(arithmeticModule(fromF64(num(Number.NaN))));
  expect(block).toContain("fadd double");
  expect(block).toContain("fcmp uno");
});

test("typeof of a value that may hold an InlineArray owner keeps the inline layout", async () => {
  const { mod, messages, warnings } = await compileToIr(`
import type { ProgramLifetime } from "@scriptc/types";
import type { InlineArray } from "@scriptc/experimental";

class Item implements ProgramLifetime {
  readonly kind: number;
  constructor(kind: number) {
    this.kind = kind;
  }
}
class List implements ProgramLifetime {
  readonly pos: number;
  readonly items: InlineArray<Item>;
  constructor(pos: number, items: readonly Item[]) {
    this.pos = pos;
    this.items = items;
  }
}
const list = new List(0, [new Item(1)]);
let u: any = 0;
u = u + 1;
if (list.pos === 0) u = list;
console.log(typeof u, list.items.length);
`);
  expect(messages).toEqual([]);
  expect(mod).not.toBeNull();
  expect(serializeModule(mod!)).toContain('"js.typeof"');
  expect(warnings).toEqual([]);
  const plan = planInlineArrays(mod!, () => true);
  expect(plan.rejected).toEqual([]);
  expect(plan.classes.size).toBeGreaterThan(0);
});
