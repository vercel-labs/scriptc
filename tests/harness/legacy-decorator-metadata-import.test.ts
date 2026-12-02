/* The multi-file twin of the legacy-decorator corpus: the corpus oracle
 * compiles one entry alone, so a decorated annotation that reaches an
 * imported class can only be checked here.
 *
 * `Dep & unknown` skips `unknown` in the intersection, so TypeScript's
 * design:type for the field is the imported class value. The pinned
 * TypeScript compiler emits exactly that (`__metadata("design:type", Dep)`)
 * but then elides the import its own metadata entry reads, so its emitted
 * program throws ReferenceError where Node's module semantics would have
 * initialized `dep`; the oracle below checks that emitted entry, and the
 * compiled program is held to the semantics that entry names: the dependency
 * module initializes and the design:type is the class, not Function. */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const repoRoot = join(import.meta.dirname, "../..");
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const SOURCE = [
  'import "reflect-metadata";',
  'import { Dep } from "./dep.js";',
  "",
  "function meta(target: any, key?: any): any {",
  '  const type = Reflect.getMetadata("design:type", target, key);',
  '  console.log("metadata", type === Function, typeof type);',
  "  return undefined;",
  "}",
  "",
  "class Box {",
  "  @meta",
  "  value!: Dep & unknown;",
  "}",
  "",
  "void new Box();",
  "",
].join("\n");

test("a decorated intersection annotation keeps its imported class", async () => {
  const dir = join(repoRoot, `.legacy-multi-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, SOURCE);
  writeFileSync(join(dir, "dep.ts"), 'console.log("dep init");\nexport class Dep {}\n');
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        strict: true,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    }),
  );

  const outDir = join(dir, "oracle");
  await execFileAsync(process.execPath, [
    tsc,
    entry,
    "--ignoreConfig",
    "--target",
    "ES2022",
    "--module",
    "ESNext",
    "--moduleResolution",
    "Bundler",
    "--experimentalDecorators",
    "--emitDecoratorMetadata",
    "--strict",
    "--skipLibCheck",
    "--outDir",
    outDir,
  ]);
  // TypeScript names the design type the class; its own import elision drops
  // the binding that entry reads (the emitted program throws ReferenceError),
  // so the binary is checked against the semantics the entry names.
  expect(readFileSync(join(outDir, "main.js"), "utf8")).toContain('__metadata("design:type", Dep)');

  const built = await compile(entry, {
    outDir: join(dir, "native"),
    outPath: join(dir, "native", "program"),
    backend: "llvm",
    sanitize,
  });
  expect(built.ok, JSON.stringify(built)).toBe(true);
  if (!built.ok) return;
  const native = await execFileAsync(built.binaryPath, [], { cwd: dir });
  expect(native.stdout).toBe("dep init\nmetadata false function\n");
  expect(native.stderr).toBe("");
  rmSync(dir, { recursive: true, force: true });
});
