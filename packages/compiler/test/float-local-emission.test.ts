import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

test("fround-only loop locals are stored as floats, and typed-array counter reads skip the index's double", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-float-locals-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    const source = `
function mac(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s = Math.fround(s + Math.fround(a[i] * b[i]));
  return s;
}
function wide(a: Float32Array): number {
  let s = 0.1;
  for (let i = 0; i < a.length; i++) s = Math.fround(s + a[i]);
  return s;
}
function stepped(a: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s = Math.fround(s * a[i]);
    s++;
  }
  return s;
}
function captured(a: Float32Array): number {
  let s = 0;
  const add = (x: number): void => {
    s = Math.fround(s + x);
  };
  for (let i = 0; i < a.length; i++) add(a[i]);
  return s;
}
function straight(x: number): number {
  let s = Math.fround(x);
  s = Math.fround(s * 2);
  return s;
}
function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
const f = new Float32Array([1, 2, 3]);
console.log(mac(f, f), wide(f), stepped(f), captured(f), straight(1.1), dot(new Float64Array(2), new Float64Array(2)));
`;
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod = deserializeModule(await readFile(outPath, "utf8"));
    // The body of a function with view parameters is its `sc_bf_` copy;
    // `sc_f_` wraps it.
    const body = (ll: string, name: string): string =>
      (["bf", "f"] as const)
        .map(
          (prefix) =>
            ll.match(
              new RegExp(
                `define internal [^\\n]+ @sc_${prefix}_${name}(?:\\.i32)?\\([^\\n]*\\) align 64 #0 \\{([\\s\\S]*?)\\n\\}`,
              ),
            )?.[1],
        )
        .find((text) => text !== undefined)!;
    for (const pointerBits of [32, 64] as const) {
      const ll = emitLlvmModule(mod, { pointerBits, wasi: pointerBits === 32 });
      const mac = body(ll, "mac");
      // The accumulator lives in a float slot: no double crosses the loop.
      expect(mac).toMatch(/%sc_l_s_\d+ = alloca float ; s/);
      expect(mac).toMatch(/store float %\w+, ptr %sc_l_s_\d+/);
      expect(mac).not.toMatch(/store double %\w+, ptr %sc_l_s_\d+/);
      // The fast copy's reads index with the counter alone.
      const fast = /^bytes\.version\.fast\d+:$[^]*?^bytes\.version\.done\d+:$/m.exec(mac)![0];
      expect(fast).toMatch(/load float, ptr %\w+, align 1/);
      expect(fast).not.toMatch(/ = sitofp i(32|64) %\w+ to double/);
      // A wider literal, ++ or no loop keeps the double; a captured local
      // keeps its box.
      for (const name of ["wide", "stepped", "straight"])
        expect(body(ll, name)).toMatch(/%sc_l_s_\d+ = alloca double ; s/);
      expect(body(ll, "captured")).not.toContain("alloca float");
      const dot = body(ll, "dot");
      expect(dot).toMatch(/%sc_l_s_\d+ = alloca double ; s/);
    }
    // Debug builds keep every number local a double.
    const debug = emitLlvmModule(mod, { debugSources: new Map([[entry, source]]) });
    expect(debug).not.toContain("alloca float");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
