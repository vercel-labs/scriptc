import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { nativeCodegenTarget } from "../backend/targets.js";
import { ts7Executable } from "../frontend/ts7/rpc-api.js";
import { F64, VOID, type IrModule } from "../ir/ir.js";
import { IR_VERSION } from "../ir/serialize.js";
import { NativeCompiler } from "./compiler.js";
import type { NativeToolchain } from "./toolchain.js";

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function toolchain(): NativeToolchain {
  const target = nativeCodegenTarget()!;
  return {
    compilerVersion: "test",
    target,
    helper: target.helper,
    helperExecutable: "unused",
    helperPackageRoot: "unused",
    runtimePackRoot: "unused",
    linker: "unused",
    linkerArgs: [],
    dsymutil: "unused",
    ts7Executable: ts7Executable(),
  };
}

function module(): IrModule {
  const loc = { file: "toy.toy", start: 0, end: 0 };
  return {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        params: [],
        locals: [],
        returnType: VOID,
        body: [
          {
            kind: "exprStmt",
            expr: { kind: "numLit", value: 1, type: F64, loc },
            loc,
          },
        ],
        loc,
      },
    ],
  };
}

test("the native compiler builds a supplied module without the TypeScript frontend", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-native-from-module-"));
  scratch.push(directory);
  const entry = join(directory, "envelope.json");
  const compiler = new NativeCompiler(toolchain(), null, null);
  // `entry` is an envelope path, not a TypeScript source: a build that ran
  // the frontend would fail on it.
  const result = await compiler.compile(entry, {
    outPath: join(directory, "program.ll"),
    outDir: directory,
    outputKind: "llvm",
    fromModule: {
      module: module(),
      sourceTexts: new Map([["toy.toy", "program toy"]]),
      digest: "test-digest",
    },
  });
  expect(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok || result.artifact.kind !== "llvm") return;
  const llvm = readFileSync(result.artifact.path, "utf8");
  expect(llvm).toContain("define");
  expect(llvm).toContain("main");
});
