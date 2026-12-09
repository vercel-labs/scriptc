/* A string parameter's storage is a widened union (runtime-optional
 * storage), but the checker types it `string`. Indexing it must take the
 * static code-unit read, not the checked-dynamic computed access that
 * linked scr_json.o for every string index in a typed program. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

async function emittedLlvm(name: string, source: string): Promise<string> {
  const outDir = join(cacheDir, `string-index-${name}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.ts`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    backend: "llvm",
    outputKind: "llvm",
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.artifact.path, "utf8");
}

test("indexing a string parameter does not lower to the dynamic keyed read", async () => {
  const llvm = await emittedLlvm(
    "parameter",
    `function read(s: string, i: number): string {
  return s[i] ?? "?";
}
let out = "";
for (let i = 0; i < 6; i++) out += read("héllo", i);
console.log(out);
`,
  );
  expect(llvm).not.toContain("dyn_class_computed");
  expect(llvm).not.toContain("@scr_dyn_call");
  expect(llvm).not.toContain("@scr_dyn_obj_get");
});

test("indexing a union-typed string keeps the static read", async () => {
  const llvm = await emittedLlvm(
    "union",
    `function read(values: string[], i: number): string {
  const s = values[i];
  if (typeof s === "string") return s[0] ?? "";
  return "";
}
console.log(read(["alpha", "beta"], 0), read([], 0));
`,
  );
  expect(llvm).not.toContain("dyn_class_computed");
});
