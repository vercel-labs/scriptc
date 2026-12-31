/* A bracket key that reads a `const` string binding names the same
 * environment variable in every run. It must not make `--define` folding
 * follow the run: a write through `const KEY = "OTHER"` cannot change a
 * variable a `--define` fixes, so the conditions the define decides still
 * fold. A write through a key that names the defined variable is the
 * change the literal spelling refuses. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

async function emittedIr(source: string): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.artifact.path, "utf8");
}

test("a const-keyed write to another variable keeps the define folded", async () => {
  const ir = await emittedIr(`
const KEY = "SCRIPTC_OTHER";
process.env[KEY] = "value";
if (process.env.NODE_ENV === "production") {
  console.log("live");
} else {
  console.log("dead-arm-text");
}
`);
  expect(ir).toContain("live");
  expect(ir).not.toContain("dead-arm-text");
});

test("a const-keyed write of a defined variable is refused", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-refusal-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
const KEY = "NODE_ENV";
process.env[KEY] = "development";
console.log(process.env.NODE_ENV);
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).toContain(
      "changing process.env.NODE_ENV when --define fixes its value",
    );
});

test("an any-typed const key that names a defined variable is refused", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-any-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
const KEY: any = "NODE_ENV";
process.env[KEY] = "development";
console.log(process.env.NODE_ENV);
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).toContain(
      "changing process.env.NODE_ENV when --define fixes its value",
    );
});

test("an unknown-typed const delete of a defined variable is refused", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-unknown-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
const KEY: unknown = "NODE_ENV";
delete process.env[KEY as string];
console.log(process.env.NODE_ENV);
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).toContain(
      "changing process.env.NODE_ENV when --define fixes its value",
    );
});

test("an any-typed const statement-delete of a defined variable is refused", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-stmt-delete-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
const KEY: any = "NODE_ENV";
delete process.env[KEY];
console.log(process.env.NODE_ENV);
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).toContain(
      "changing process.env.NODE_ENV when --define fixes its value",
    );
});

test("an accepted defineProperty of a defined variable is refused", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-const-env-key-define-property-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `
Object.defineProperty(process.env, "NODE_ENV", { value: "development", writable: true, enumerable: true, configurable: true });
`,
  );
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
    define: { "process.env.NODE_ENV": "production" },
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).toContain(
      "changing process.env.NODE_ENV when --define fixes its value",
    );
});
