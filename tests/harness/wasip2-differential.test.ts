// @requires-wasi-runtime-pack: needs @scriptc/runtime-wasm32-wasi/runtime-pack.json.
/* wasm32-wasip2 is the WASI Preview 1 core module wrapped into a WASI 0.2
 * component. This lane builds corpus seeds for the component target, runs
 * each component with wasmtime, and compares the output with Node.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile, compileLibrary } from "@scriptc/compiler";
import { wasmtimeComponentRun } from "../../packages/compiler/src/cli/wasmtime-run.js";

const repoRoot = join(import.meta.dirname, "../..");

function onPath(command: string, args = ["--version"]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** The wasm32-wasi runtime pack is built by the wasm artifacts job; a checkout
 * without it (the fast tier) cannot compile these programs. */
function wasmPackInstalled(): boolean {
  return existsSync(join(repoRoot, "packages/runtime-wasm32-wasi/runtime-pack.json"));
}

async function run(
  command: string,
  args: string[],
  input = "",
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return await new Promise((resolve, reject) => {
    const child = execFile(command, args, { encoding: "utf8", env }, (error, stdout, stderr) => {
      if (error === null) resolve({ stdout, stderr, exitCode: 0 });
      else if (typeof error.code === "number") resolve({ stdout, stderr, exitCode: error.code });
      else reject(error);
    });
    child.stdin?.end(input);
  });
}

function expectedExitCode(entry: string): number {
  const match = /^\/\/ @exit:\s*(\d+)\s*$/m.exec(readFileSync(entry, "utf8"));
  return match === null ? 0 : Number(match[1]);
}

describe.skipIf(
  !wasmPackInstalled() ||
    !onPath("zig", ["version"]) ||
    !onPath("wasm-tools") ||
    !onPath("wasmtime"),
)("wasm32-wasip2 differential", () => {
  let oldCc: string | undefined;
  let oldTarget: string | undefined;

  beforeAll(() => {
    oldCc = process.env["SCRIPTC_CC"];
    oldTarget = process.env["SCRIPTC_TARGET"];
    process.env["SCRIPTC_CC"] = "zigcc";
    process.env["SCRIPTC_TARGET"] = "wasm32-wasip2";
  });

  afterAll(() => {
    if (oldCc === undefined) delete process.env["SCRIPTC_CC"];
    else process.env["SCRIPTC_CC"] = oldCc;
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
  });

  test.each([
    "001-hello.ts",
    // Pointer-width-sensitive heap objects, maps, and closures.
    "2700-wasi-core.ts",
    // process.argv over the component-model CLI world.
    "2441-console-process-argv.ts",
    // CommonJS module globals and the guest filesystem namespace.
    "1612-cjs-module-globals.cjs",
    // Filesystem callbacks and promises through wasi:filesystem.
    "992-fs-roundtrip.ts",
    "2683-fs-rename-js.cjs",
    "1000-json-stringify-basics.ts",
    "1002-json-parse-cast.ts",
    "1020-async-basics.ts",
    "2011-generators-forof.ts",
    "1400-typedarray-basics.ts",
    "1660-buffer-read-write-num.ts",
    "5315-map-iterate-after-front-deletes.ts",
    "7742-weak-collections-many-keys.ts",
    // stdin EOF over the WASI 0.2 stdin stream.
    "1447-stdin-closed-events.ts",
    "5286-blob-readers.ts",
    "8405-zlib-compressed-bytes.ts",
    // A nonzero documented exit through wasi:cli/exit.
    "2018-generators-uncaught.ts",
  ])("the component runs %s byte-identically to Node", async (fixture) => {
    const entry = join(repoRoot, "tests/corpus", fixture);
    const outDir = await mkdtemp("/tmp/scriptc-wasip2-");
    const outPath = join(outDir, "program.wasm");
    const result = await compile(entry, { outDir, outPath });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    expect(result.backend).toBe("llvm");
    // A component's version header is 0x0d 0x00 0x01 0x00; a preview1 core
    // module's is 0x01 0x00 0x00 0x00.
    expect([...(await readFile(outPath)).subarray(0, 8)]).toEqual([
      0x00, 0x61, 0x73, 0x6d, 0x0d, 0x00, 0x01, 0x00,
    ]);

    const node = await run(process.execPath, ["--no-warnings", entry]);
    const component = wasmtimeComponentRun(outPath);
    const wasm = await run("wasmtime", component.args, "", component.env);
    expect(wasm.stdout).toBe(node.stdout);
    expect(wasm.exitCode).toBe(expectedExitCode(entry));
    expect(node.exitCode).toBe(expectedExitCode(entry));
    if (wasm.exitCode === 0) expect(wasm.stderr).toBe(node.stderr);
  });

  test("library mode is refused with the reactor alternative", async () => {
    const outDir = await mkdtemp("/tmp/scriptc-wasip2-lib-");
    const result = await compileLibrary({
      profilePath: join(repoRoot, "tests/library-mode/buffers/profile.json"),
      outDir,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics[0]?.code).toBe("SC3002");
    expect(result.diagnostics[0]?.message).toContain("build the wasm32-wasi reactor instead");
  });
});
