/* AddressSanitizer parity across partitioned program objects.
 *
 * The sanitized self-host lane compiles its program with a sanitizer driver
 * instead of the LLVM helper, because the helper does not instrument. The
 * program is large enough to divide, so the driver compiles partitions of the
 * helper's text partitioner and the link joins their objects. This contract
 * proves the division does not lose instrumentation: a deliberate heap
 * buffer overflow is reported from the same place whether the module was
 * compiled as one translation unit or as partitions. */
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import {
  NativeCodegenError,
  partitionNativeProgram,
} from "../../packages/compiler/src/backend/native-codegen.js";
import { nativeCodegenTarget } from "../../packages/compiler/src/backend/targets.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const compilerRequire = createRequire(join(root, "packages/compiler/package.json"));
const target = nativeCodegenTarget();
const driver = process.env["SCRIPTC_CC"] ?? "clang";
const clangAvailable = spawnSync(driver, ["--version"], { stdio: "ignore" }).status === 0;

// A heap buffer overflow behind a call, so the instrumented function and its
// caller land in different partitions. sanitize_address is what the emitter
// writes when a build is sanitized; clang instruments no other function.
const program = `target triple = "${target?.llvmTriple ?? "x86_64-unknown-linux-gnu"}"

declare ptr @malloc(i64)
declare void @free(ptr)

define i32 @overflow() #0 {
entry:
  %p = call ptr @malloc(i64 4)
  %q = getelementptr i8, ptr %p, i64 6
  store i8 1, ptr %q
  call void @free(ptr %p)
  ret i32 0
}

define i32 @main() #0 {
entry:
  %r = call i32 @overflow()
  ret i32 %r
}

attributes #0 = { sanitize_address }
`;

function run(command: string, args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { status: result.status, stderr: result.stderr };
}

test.skipIf(process.platform === "win32" || !clangAvailable || target === null)(
  "partitioned sanitized objects keep AddressSanitizer instrumentation",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "scriptc-sanitized-partitions-"));
    try {
      const module = join(directory, "program.ll");
      writeFileSync(module, program);
      const outputs = [0, 1, 2, 3].map((index) => join(directory, `part-${index}.ll`));
      const symbols = join(directory, "public-symbols.txt");
      let partition;
      try {
        partition = await partitionNativeProgram({
          inputPath: module,
          outputPaths: outputs,
          symbolsPath: symbols,
          target,
          resolvePackageJson: (specifier) => compilerRequire.resolve(specifier),
        });
      } catch (error) {
        // A lane that did not install or build the helper package keeps its
        // own build's coverage; this contract needs the installed binary.
        if (error instanceof NativeCodegenError && error.diagnosticCode === "SC3003") return;
        if (error instanceof Error && /Cannot find package|Cannot find module/.test(error.message))
          return;
        throw error;
      }
      // An installed helper that predates the command keeps the single TU
      // this contract cannot exercise; the lane's own build covers it.
      if (partition === null) return;
      expect(partition.bytes).toHaveLength(4);
      expect(readFileSync(symbols, "utf8").trim().split("\n").sort()).toEqual(["main", "overflow"]);

      const flags = ["-O0", "-g", "-fsanitize=address"];
      const single = join(directory, "single");
      execFileSync(driver, [...flags, module, "-o", single]);
      const whole = run(single, []);
      expect(whole.status).not.toBe(0);
      expect(whole.stderr).toContain("heap-buffer-overflow");

      const objects = outputs.map((source, index) => {
        const object = join(directory, `part-${index}.o`);
        execFileSync(driver, [...flags, "-c", source, "-o", object]);
        return object;
      });
      const linked = join(directory, "partitioned");
      execFileSync(driver, ["-fsanitize=address", ...objects, "-o", linked]);
      const partitioned = run(linked, []);
      expect(partitioned.status).not.toBe(0);
      expect(partitioned.stderr).toContain("heap-buffer-overflow");
      expect(partitioned.stderr).toContain("WRITE of size 1");
      // The report names the access, not a linker or registration failure.
      expect(partitioned.stderr).not.toContain("undefined reference");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  60_000,
);
