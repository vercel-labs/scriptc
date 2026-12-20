import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import { emitLlvmModule } from "./emitter.js";

/** Compile `source` and emit its LLVM module for a target of `pointerBits`. */
async function llvmFor(source: string, pointerBits: 32 | 64 = 64): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-jsval-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), { pointerBits });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const calls = (ir: string, fn: string): number =>
  ir.split("\n").filter((line) => line.includes(`call ptr @${fn}(`)).length;

test("`local += suffix` on an any local moves the binding into the add", async () => {
  const ir = await llvmFor(`
function build(n: number): any {
  let out: any = "";
  for (let i = 0; i < n; i++) out += "x" + i;
  return out;
}
console.log(build(3));
`);
  expect(calls(ir, "scr_js_add_move")).toBe(1);
  expect(calls(ir, "scr_js_add")).toBe(0);
});

test("updates another binding could observe keep the borrowing add", async () => {
  const ir = await llvmFor(`
function selfReading(): any {
  let out: any = "ab";
  out += out;
  return out;
}
function expression(): any[] {
  let out: any = "e";
  return [(out += 1)];
}
let shared: any = "g";
shared += "!";
console.log(selfReading(), expression(), shared);
`);
  expect(calls(ir, "scr_js_add_move")).toBe(0);
  expect(calls(ir, "scr_js_add")).toBe(3);
});

test("`binding += suffix` on a captured any binding adds into its box", async () => {
  const ir = await llvmFor(`
function captured(): any {
  let out: any = "c";
  const add = (s: string) => {
    out += s;
  };
  const value = (s: string): any => (out += s);
  add("+");
  return [value("="), out];
}
function calling(): any {
  let out: any = "c";
  const next = (): string => {
    out = "lost";
    return "+";
  };
  const add = () => {
    out += next();
  };
  add();
  return out;
}
console.log(captured(), calling());
`);
  // The suffix of calling()'s update runs code that can rebind the box, so
  // that update keeps the snapshot and the borrowing add.
  expect(calls(ir, "scr_js_box_add")).toBe(2);
  expect(calls(ir, "scr_js_add")).toBe(1);
});

test("32-bit targets keep the runtime add for a captured any binding", async () => {
  const ir = await llvmFor(
    `
function captured(): any {
  let out: any = "c";
  const add = (s: string) => {
    out += s;
  };
  add("+");
  return out;
}
console.log(captured());
`,
    32,
  );
  expect(calls(ir, "scr_js_box_add")).toBe(0);
  expect(calls(ir, "scr_js_add")).toBe(1);
});

test("32-bit targets keep the runtime add for every jsval update", async () => {
  const ir = await llvmFor(
    `
function build(n: number): any {
  let out: any = "";
  for (let i = 0; i < n; i++) out += "x" + i;
  return out;
}
console.log(build(3));
`,
    32,
  );
  expect(calls(ir, "scr_js_add_move")).toBe(0);
  expect(calls(ir, "scr_js_add")).toBe(1);
});
