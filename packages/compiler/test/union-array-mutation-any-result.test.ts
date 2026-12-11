// A mutating array method on a nullable union whose call the checker types
// `any` (one arm's member answers any): the array arm's static result still
// has to be converted to the call's result type. Leaving it unboxed built a
// ternary whose branch type did not match the dyn result (SC9001).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

test("an any-result mutation on a nullable array union boxes the array branch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-union-array-mutation-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(
      entry,
      [
        "interface Pusher { push(x: number): any; }",
        "function push(list: number[] | Pusher | undefined, value: number): unknown {",
        "  // @ts-ignore -- the runtime union is the point of the case.",
        "  return list.push(value);",
        "}",
        "console.log(push([1, 2], 3));",
        "console.log(push({ push: (x: number) => x }, 4));",
        "",
      ].join("\n"),
    );
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const module = deserializeModule(await readFile(outPath, "utf8")) as unknown as {
      functions: { name: string; body: unknown }[];
    };
    expect(validateModule(module as never)).toEqual([]);
    // The array arm answers the dyn slot through a boxed value, not a raw
    // f64 branch.
    const text = JSON.stringify(module.functions);
    expect(text).toContain('"dynFrom"');
    expect(text).toContain('"arrIntrinsic"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
