import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const cases = [
  { extension: "cjs", graph: false, esm: false },
  { extension: "cjs", graph: true, esm: false },
  { extension: "cts", graph: false, esm: false },
  { extension: "cts", graph: true, esm: false },
  { extension: "mjs", graph: false, esm: true },
  { extension: "mts", graph: false, esm: true },
  { extension: "ts", graph: false, esm: false },
  { extension: "ts", graph: false, esm: true },
  { extension: "cts", graph: false, esm: false, numeric: true },
  { extension: "cts", graph: true, esm: false, numeric: true },
];

async function expectNativeOutput(dir: string, entryName: string, stdout: string) {
  const entry = join(dir, entryName);
  const expected = await execFileAsync(process.execPath, [entry], { encoding: "utf8" });
  expect(expected.stdout).toBe(stdout);
  expect(expected.stderr).toBe("");
  const result = await compile(entry, {
    outPath: join(dir, "program"),
    outDir: dir,
    sanitize,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const actual = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  expect(actual.stdout).toBe(expected.stdout);
  // Match the differential harness's sole ASan context-switch warning normalization.
  const stderr = sanitize
    ? actual.stderr.replace(
        /^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext.*\n/gm,
        "",
      )
    : actual.stderr;
  expect(stderr).toBe(expected.stderr);
}

for (const { extension, graph, esm, numeric = false } of cases) {
  const tsLoader = extension === "ts" ? (esm ? " import" : " require") : "";
  const name = `failed module evaluation preserves ${extension}${tsLoader} caching (metadata=${graph}, numeric=${numeric})`;
  test(
    name,
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "scriptc-module-retry-"));
      try {
        const loadModule = esm ? "await import" : "require";
        // Keep the loader in JavaScript: typed payloads exercise their module
        // guards without requiring TypeScript require-expression support.
        const entryName = esm ? "main.mjs" : "main.cjs";
        const loadFailed = `${loadModule}("./failed.${extension}")`;
        const loadSuccess = `${loadModule}("./ok.${extension}")`;
        const numbers = numeric
          ? `
function step(x: number, n: number): number { return (x * 31 + n) % 1000003; }
let value = 1;
for (let r = 0; r < 3; r++) for (let n = 0; n < 1000; n++) value = step(value, n);
let fraction = 0.5;
fraction += 0.25;
let signed = -1;
signed -= 1;
let unsigned = 2147483648;
unsigned += 1;
let zero = -0;
let nan = NaN;
const bytes = new Uint8Array([3, 4]);
console.log("numbers", value, fraction, signed, unsigned, Object.is(zero, -0), Number.isNaN(nan), bytes[0] + bytes[1]);
`
          : "";
        const files = {
          [entryName]: `${graph ? "void require.cache;\n" : ""}for (let i = 0; i < 2; i++) {
  try { ${loadFailed}; }
  catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
  }
}
${loadSuccess};
${loadSuccess};
console.log("done");
`,
          [`failed.${extension}`]: numbers + 'console.log("failed");\nthrow new Error("retry");\n',
          [`ok.${extension}`]: `const value${extension.endsWith("ts") ? ": number" : ""} = 7;
console.log("ok", value);
`,
        };
        if (extension === "ts") writeFileSync(join(dir, "package.json"), '{"type":"commonjs"}');
        for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
        const failure =
          (numeric ? "numbers 673909 0.75 -2 2147483649 true true 7\n" : "") + "failed\nretry\n";
        await expectNativeOutput(
          dir,
          entryName,
          failure + (esm ? "retry\n" : failure) + "ok 7\ndone\n",
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
}

test("static and dynamic imports share the CommonJS failure while require retries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-mixed-loaders-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"type":"commonjs"}');
    writeFileSync(join(dir, "failed.ts"), 'console.log("evaluated"); throw new Error("retry");\n');
    writeFileSync(join(dir, "first.mjs"), 'import "./failed.ts";\n');
    writeFileSync(
      join(dir, "main.cjs"),
      `async function run() {
  let firstError;
  try { await import("./first.mjs"); }
  catch (error) { firstError = error; console.log("first", error.message); }
  try { require("./failed.ts"); }
  catch (error) { console.log("require", error === firstError); }
  try { await import("./failed.ts"); }
  catch (error) { console.log("direct", error === firstError); }
  try { require("./failed.ts"); }
  catch (error) { console.log("require", error === firstError); }
}
run();
`,
    );
    await expectNativeOutput(
      dir,
      "main.cjs",
      "evaluated\nfirst retry\nevaluated\nrequire false\ndirect true\nevaluated\nrequire false\n",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);

test("a retried CommonJS class installs its reflected statics after field initialization", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-class-static-retry-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"type":"commonjs"}');
    writeFileSync(
      join(dir, "fields.cts"),
      `function field(): number {
  console.log("field");
  if (process.env.SCRIPTC_TEST_FIELD === "fail") throw new Error("field failed");
  return 7;
}
class Counter { static value = field(); }
console.log("reflected", Reflect.get(Counter, "value"));
`,
    );
    writeFileSync(
      join(dir, "main.cjs"),
      `for (const mode of ["fail", "retry", "cached"]) {
  process.env.SCRIPTC_TEST_FIELD = mode;
  try { require("./fields.cts"); } catch (error) { console.log(error.message); }
}
`,
    );
    await expectNativeOutput(dir, "main.cjs", "field\nfield failed\nfield\nreflected 7\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);
