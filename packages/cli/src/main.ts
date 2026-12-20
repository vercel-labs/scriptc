import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeCached,
  collectGarbageUnderHeapPressure,
  compile,
  compileLibrary,
  mergeProfiles,
  resolveProvenanceSources,
  sourceTargetPlatform,
  typePatches,
  warmNativeCaches,
} from "@scriptc/compiler";
import {
  wasmtimeCommand,
  wasmtimeComponentRun,
  wasmtimeMissingMessage,
} from "@scriptc/compiler/cli/wasmtime-run";
import { runCli } from "./command.js";

/** The version of the installed package. Read from the manifest rather than
 * baked in by the build, so a stamped release and a source checkout answer
 * the same way. */
function version(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // dist/main.js at install time, src/main.ts under tsx: the manifest is
  // one level up from either.
  const manifest = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
    version?: string;
  };
  return manifest.version ?? "unknown";
}

// The compiler process collects its heap as lowering and LLVM emission grow it.
collectGarbageUnderHeapPressure();

process.exitCode = await runCli(process.argv.slice(2), {
  version,
  analyze: analyzeCached,
  compile,
  compileLibrary,
  resolveProvenanceSources,
  sourceTargetPlatform,
  warmNativeCaches,
  mergeProfiles,
  typePatches,
  reinvoke: (args) => ({
    file: process.execPath,
    args: [...process.execArgv, process.argv[1]!, ...args],
  }),
  run: (binary) =>
    new Promise<number>((resolveExit) => {
      let child;
      if (sourceTargetPlatform() === "wasi") {
        const wasmtime =
          process.env["SCRIPTC_TARGET"] === "wasm32-wasip2" ? wasmtimeCommand() : null;
        if (wasmtime !== null) {
          const component = wasmtimeComponentRun(binary);
          child = spawn(wasmtime, component.args, { stdio: "inherit", env: component.env });
          child.on("error", (error) => {
            process.stderr.write(
              `scriptc: ${wasmtimeMissingMessage(wasmtime)}\n${error.message}\n`,
            );
            resolveExit(1);
          });
        } else {
          const builtRunner = fileURLToPath(new URL("./wasi-runner.js", import.meta.url));
          const runner = existsSync(builtRunner)
            ? builtRunner
            : fileURLToPath(new URL("./wasi-runner.ts", import.meta.url));
          child = spawn(process.execPath, [...process.execArgv, "--no-warnings", runner, binary], {
            stdio: "inherit",
          });
        }
      } else child = spawn(binary, [], { stdio: "inherit" });
      child.on("exit", (code, signal) => {
        if (signal) {
          process.stderr.write(`scriptc: program killed by ${signal}\n`);
          resolveExit(1);
        } else resolveExit(code ?? 0);
      });
    }),
});
