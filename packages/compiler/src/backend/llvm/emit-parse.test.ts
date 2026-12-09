import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { emitNativeArtifact, NativeCodegenError } from "../native-codegen.js";
import { textOfPart } from "../../text-parts.js";
import { VOID, type IrModule } from "../../ir/ir.js";
import { LlEmitter } from "./emitter.js";

const loc = { file: "smoke.ts", start: 0, end: 0 };

/** Two complete functions: a program, not a fragment. */
function module(): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      { name: "helper", params: [], returnType: VOID, locals: [], body: [], loc },
    ],
  };
}

test("a multi-function module's LLVM is valid and parses", async () => {
  const llvm = new LlEmitter(module(), {}).emitParts().map(textOfPart).join("\n");
  // Function headers keep the newline that starts the body: comment
  // escaping applies to the header's comment text, never to the line break
  // between the header and the entry block.
  expect(llvm).toContain("entry:");
  expect(llvm).not.toContain("\\u000aentry:");
  expect(llvm.split("\n").filter((line) => line.startsWith("define ")).length).toBeGreaterThan(1);

  // Parsing is the oracle: the helper runs LLVM's own reader. It is not
  // installed in every sandbox, so a missing helper skips the parse (the
  // structural assertions above still ran).
  const directory = mkdtempSync(join(tmpdir(), "scriptc-emit-parse-"));
  try {
    const output = join(directory, "program.o");
    try {
      await emitNativeArtifact({
        llvm,
        outputPath: output,
        outputKind: "obj",
        sourcePath: "smoke.ll",
        optimization: "0",
        cacheRoot: null,
      });
    } catch (error) {
      if (
        error instanceof NativeCodegenError &&
        /is missing|is incomplete|reinstall scriptc|unsupported for this host/.test(error.message)
      )
        return;
      throw error;
    }
    expect(statSync(output).size).toBeGreaterThan(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
