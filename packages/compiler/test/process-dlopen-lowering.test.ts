/* process.dlopen lowers to the runtime's Node-API loader, and that call is
 * the one fact that selects the link-gated `napi` runtime feature. At canary
 * the call was not lowerable at all (the bundled declarations left the
 * member out and a typed program was refused), so this pins the lowering
 * shape and the feature selection the runtime pack keys on. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";
import { jsObjectModelFact, moduleRuntimeFeatures } from "../src/ir/runtime-features.js";

async function compileToIr(body: string): Promise<{
  ok: boolean;
  module: IrModule | null;
  diagnostics: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-napi-lowering-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, body);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      return {
        ok: false,
        module: null,
        diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
      };
    return {
      ok: true,
      module: deserializeModule(await readFile(outPath, "utf8")) as unknown as IrModule,
      diagnostics: "",
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("process.dlopen lowers to scr_process_dlopen and selects the napi feature", async () => {
  const compiled = await compileToIr(
    [
      "const module = { exports: {} };",
      "process.dlopen(module, process.argv[2]!);",
      'console.log("loaded");',
    ].join("\n"),
  );
  expect(compiled.ok, compiled.diagnostics).toBe(true);
  const text = JSON.stringify(compiled.module!.functions.map((fn) => fn.body));
  // The source argument count travels with the call (2 here), so the
  // runtime can tell a missing argument from an explicit undefined.
  expect(text).toContain('"fn":"process.dlopen"');
  expect(text).toContain('"kind":"numLit","value":2');
  const features = moduleRuntimeFeatures(compiled.module!);
  expect(features.napi).toBe(true);
  // An addon program links the JavaScript object model build: the property
  // and dense-array surface napi_set/get_element and define_properties
  // drive lives there.
  expect(jsObjectModelFact(features)).toBe(true);
  // The addon can detach any buffer the program holds a view over, so the
  // program links the buffer views registry and arms it at the top of the
  // entry function.
  expect(features.mutableBuffers).toBe(true);
  const main = compiled.module!.functions.find((fn) => fn.name === "%main");
  expect(main?.body[0]).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "arrayBuffer.armMutable" },
  });
});

test("a program without process.dlopen selects no napi runtime", async () => {
  const compiled = await compileToIr("console.log(process.argv.length > 0);");
  expect(compiled.ok, compiled.diagnostics).toBe(true);
  expect(moduleRuntimeFeatures(compiled.module!).napi).toBe(false);
});
