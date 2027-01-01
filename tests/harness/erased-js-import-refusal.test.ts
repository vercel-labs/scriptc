/* `import type` erases the only edge to a JavaScript file: the file stays in
 * the checker's program for the types it supplies, and the module graph leaves
 * it out, so the build compiles nothing from it. A construct the lowering
 * cannot build in that file therefore must not fail the build, and the
 * refusal returns when a real module load brings the file in (#5476). */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

/** A JavaScript class whose constructor the lowering refuses (TS2409). */
const library = `export class Client { field = 1; constructor() { return function () {}; } }\n`;

async function compiled(main: string): Promise<{ ok: boolean; errors: readonly string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-erased-js-import-"));
  writeFileSync(join(dir, "package.json"), `{"type":"module"}\n`);
  writeFileSync(join(dir, "library.js"), library);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, main);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir: dir,
    outPath: join(dir, "main.ir"),
  });
  return {
    ok: result.ok,
    errors: result.ok ? [] : result.diagnostics.map((d) => `${d.code} ${d.message}`),
  };
}

test("an erased type import keeps a JavaScript file out of the build", async () => {
  const result = await compiled(`import type { Client } from "./library.js";
export type Contract = Client;
console.log("ok");
`);
  expect(result.ok, JSON.stringify(result.errors)).toBe(true);
});

test("a real module load keeps the JavaScript refusal", async () => {
  const result = await compiled(`import { type Client } from "./library.js";
export type Contract = Client;
console.log("ok");
`);
  expect(result.ok).toBe(false);
  expect(result.errors.join("\n")).toContain(
    "SC1090 a constructor signature whose return type is not the instance type",
  );
});

test("a bounded import of an extensionless path reaches no file", async () => {
  // Node resolves a computed value by its exact path: "./library" names no
  // file, so the load rejects and the erased import stays the only edge.
  const result = await compiled(`import type { Client } from "./library.js";
export type Contract = Client;

const target = "./library";

function load(name: string) {
  return import(name);
}

await load(target);
console.log("ok");
`);
  expect(result.ok, JSON.stringify(result.errors)).toBe(true);
});

test("a bounded import of the exact path keeps the JavaScript refusal", async () => {
  const result = await compiled(`import type { Client } from "./library.js";
export type Contract = Client;

const target = "./library.js";

function load(name: string) {
  return import(name);
}

await load(target);
console.log("ok");
`);
  expect(result.ok).toBe(false);
  expect(result.errors.join("\n")).toContain(
    "SC1090 a constructor signature whose return type is not the instance type",
  );
});
