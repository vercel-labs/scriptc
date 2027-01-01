/** Native tool invocation without a JavaScript host or shell command construction. */
import type { NativeOptimization } from "./optimization.js";
import { nativeProgramOptimizationLevel } from "./native-codegen.js";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { ensureExecutable } from "../executable-mode.js";
import type { NativeHelperSpec, NativeTargetSpec } from "./targets.js";
import { runOnCodegenServer } from "./codegen-server.js";
import {
  nativeCodegenJobs,
  nativeHelperFailureMessage,
  nativePartitionPaths,
  validateNativeCodegenVersion,
  type NativeCodegenOutputKind,
  type NativeCodegenVersion,
  type NativeDispatchOpt,
  type NativeHelperFailure,
} from "./native-codegen-core.js";
import {
  nativeProfileHelperArgs,
  parseNativeProfileMatch,
  type NativeProfileMatch,
  type NativeProfileOptions,
} from "./native-profile.js";

export function runNativeTool(
  executable: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): string {
  return execFileSync(executable, args, {
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 64 * 1024 * 1024,
    cwd: cwd ?? process.cwd(),
    env: env ?? process.env,
  });
}

/** runNativeTool as a promise, so independent tools run concurrently. */
export function runNativeToolAsync(
  executable: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        cwd: cwd ?? process.cwd(),
        env: env ?? process.env,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        reject(Object.assign(error, { stdout, stderr }));
      },
    );
  });
}

/** The error a failed helper call throws, described the same way a build on
 * the JavaScript host describes it: the helper's structured diagnostic when
 * it wrote one, else how the child ended and what it printed. A killed
 * helper otherwise leaves Node's unqualified "Command failed: <args>", which
 * says nothing about the signal that ended it. */
function helperFailureError(failure: NativeHelperFailure): Error {
  const parsed = nativeHelperFailureMessage(failure);
  const described = `LLVM native helper failed${parsed.code === undefined ? "" : ` (${parsed.code})`}: ${parsed.message}`;
  const error: Error & { status?: number; signal?: string | null } = new Error(described);
  if (typeof failure.code === "number") error.status = failure.code;
  else if (typeof failure.status === "number") error.status = failure.status;
  if (typeof failure.signal === "string") error.signal = failure.signal;
  return error;
}

/** A build that has a shared code generation server sends the helper's
 * commands to it, so that the helper's libraries and target stay registered
 * between builds, and runs them as processes only when no server answers.
 * The result is the helper's standard output, as runNativeTool returns it,
 * and a failed command throws as a failed process would. */
function runHelperTool(server: string | null, executable: string, args: string[]): string {
  // The helper ships in a package a package manager may have installed at
  // 0644; repair the mode before either path spawns it. Only the LLVM helper
  // passes through here.
  ensureExecutable(executable);
  const result =
    server === null ? null : runOnCodegenServer(server, executable, process.cwd(), args);
  if (result === null) {
    try {
      return runNativeTool(executable, args);
    } catch (error) {
      throw helperFailureError(error as NativeHelperFailure);
    }
  }
  if (result.status !== 0) {
    throw helperFailureError({
      message: `Command failed: ${executable} ${args.join(" ")}\n${result.stderr}`,
      code: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }
  return result.stdout;
}

export function requireNativeArtifact(path: string): void {
  const info = statSync(path);
  if (!info.isFile() || info.size === 0)
    throw new Error(`native tool produced no artifact: ${path}`);
}

export function emitNativeObject(options: {
  executable: string;
  packageRoot: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  /** Shared code generation server (codegenServerName), when the build has one. */
  server?: string | null;
  inputPath: string;
  outputPath: string;
  sourcePath: string;
  optimization: NativeOptimization;
  outputKind?: NativeCodegenOutputKind;
  /** Program partitions, written to nativePartitionPaths(outputPath). */
  partitions?: number;
  /** Private directory where the helper reuses partition artifacts. */
  partitionCache?: string;
  /** Profile-guided optimization: instrumentation or an indexed profile. */
  profile?: NativeProfileOptions;
  /** Level for the emitter's generated dynamic-dispatch helpers. Sent only
   * when the helper advertises `dispatch-opt`. */
  dispatchOpt?: NativeDispatchOpt;
  /** Link the published outputs in the same helper call (`emit-and-link`):
   * the flavor and link line, whose `-o` is the executable to produce. */
  link?: { flavor: string; args: readonly string[] };
  verified?: NativeHelperVerification;
}): { outputs: string[]; profileMatch: NativeProfileMatch | null; linked: boolean } {
  verifyNativeHelper(options);
  const outputs = nativePartitionPaths(options.outputPath, options.partitions ?? 1);
  // An installation whose helper predates `emit-and-link` emits only; the
  // caller runs the link as its own request.
  const link =
    options.link === undefined || !helperHasFeature(options, "emit-and-link") ? null : options.link;
  const jobs =
    outputs.length < 2
      ? null
      : nativeCodegenJobs(statSync(options.inputPath).size, outputs.length, {
          unoptimized: options.optimization === "dev",
        });
  const stdout = runHelperTool(options.server ?? null, options.executable, [
    link === null ? "emit" : "emit-and-link",
    "--input",
    options.inputPath,
    ...outputs.flatMap((output) => ["--output", output]),
    "--filetype",
    options.outputKind ?? "obj",
    "--target",
    options.target.llvmTriple,
    "--opt-level",
    nativeProgramOptimizationLevel(options.optimization),
    "--relocation-model",
    options.target.relocationModel,
    "--diagnostic-format",
    "json",
    "--source-path",
    options.sourcePath,
    ...(jobs === null ? [] : ["--jobs", String(jobs)]),
    ...(options.partitionCache === undefined || outputs.length < 2
      ? []
      : ["--cache-dir", options.partitionCache]),
    // The light dispatch pipeline is a native release build-time saving; on
    // wasm it leaves the large helpers' edges unpruned, and the checked-dynamic
    // units they reach stay linked (001-hello: 80 KiB at full -O2, 290 KiB
    // light — past the compact-release-wasm ceiling). The wasm object is small,
    // so it keeps the full pipeline.
    ...(options.dispatchOpt === undefined ||
    options.target.platform === "wasi" ||
    !helperHasFeature(options, "dispatch-opt")
      ? []
      : ["--dispatch-opt", options.dispatchOpt]),
    ...nativeProfileHelperArgs(options.profile),
    ...(link === null ? [] : ["--link-flavor", link.flavor, "--", ...link.args]),
  ]);
  for (const output of outputs) requireNativeArtifact(output);
  return {
    outputs,
    profileMatch: options.profile?.use === undefined ? null : parseNativeProfileMatch(stdout),
    linked: link !== null,
  };
}

/** Divides one LLVM module into independently compilable text modules with
 * the helper's text partitioner. Returns null when the helper predates the
 * `partition` command; a module outside the partitioner's grammar throws its
 * `partition_failed` diagnostic, which callers that treat partitioning as an
 * optimization catch. */
export function partitionNativeObject(options: {
  executable: string;
  packageRoot: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  server?: string | null;
  inputPath: string;
  outputPaths: readonly string[];
  symbolsPath?: string;
  verified?: NativeHelperVerification;
}): number[] | null {
  if (options.outputPaths.length < 2) return null;
  verifyNativeHelper(options);
  if (!helperHasFeature(options, "partition")) return null;
  const stdout = runHelperTool(options.server ?? null, options.executable, [
    "partition",
    "--input",
    options.inputPath,
    ...options.outputPaths.flatMap((path) => ["--output", path]),
    ...(options.symbolsPath === undefined ? [] : ["--symbols", options.symbolsPath]),
  ]);
  for (const output of options.outputPaths) requireNativeArtifact(output);
  let response: { ok?: unknown; bytes?: unknown } = {};
  try {
    response = JSON.parse(stdout.trim()) as { ok?: unknown; bytes?: unknown };
  } catch {
    /* The artifacts are checked above; only the informational sizes are lost. */
  }
  return Array.isArray(response.bytes)
    ? response.bytes.filter((value): value is number => typeof value === "number")
    : [];
}

/** Merges raw or indexed IR profiles into one indexed profile. */
export function mergeNativeProfiles(options: {
  executable: string;
  packageRoot: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  /** Shared code generation server (codegenServerName), when the build has one. */
  server?: string | null;
  outputPath: string;
  inputPaths: readonly string[];
  sparse: boolean;
}): void {
  verifyNativeHelper(options);
  runHelperTool(options.server ?? null, options.executable, [
    "merge-profiles",
    "--output",
    options.outputPath,
    ...(options.sparse ? ["--sparse"] : []),
    ...options.inputPaths,
  ]);
}

/** Helpers that answered `version` as expected: `known` is true when the
 * helper file, as it is now, already did, and `remember` records that this
 * one just did. */
export interface NativeHelperVerification {
  known(): boolean;
  remember(): void;
}

/** Version replies this process has already validated, by helper executable
 * and target: a build verifies and then uses one helper many times. */
const helperVersions = new Map<string, NativeCodegenVersion>();

/** The identity of the file a helper path names. A rebuilt or reinstalled
 * helper is a different executable at the same path: its version reply and
 * feature set must be asked again, or a later build would keep sending that
 * helper options it does not know or accept one it no longer matches. */
function helperFileIdentity(executable: string): string {
  try {
    const info = statSync(executable, { bigint: true });
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`;
  } catch {
    return "missing";
  }
}

/** The helper's validated `version` reply, probing the executable once per
 * process for one file identity. */
function nativeHelperVersion(options: {
  executable: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  server?: string | null;
}): NativeCodegenVersion {
  const key = `${options.executable}\0${options.target.llvmTriple}\0${helperFileIdentity(options.executable)}`;
  const cached = helperVersions.get(key);
  if (cached !== undefined) return cached;
  const reply = JSON.parse(
    runHelperTool(options.server ?? null, options.executable, ["version", "--format=json"]),
  ) as Record<string, unknown>;
  const version = validateNativeCodegenVersion(
    reply,
    options.target,
    options.helper,
    options.compilerVersion,
  );
  helperVersions.set(key, version);
  return version;
}

/** Whether this helper build carries the in-process lld drivers (`link`). */
export function nativeHelperLinks(options: {
  executable: string;
  packageRoot: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  server?: string | null;
}): boolean {
  return helperHasFeature(options, "lld-link");
}

/** Runs a bundled link on the helper: `link <flavor> -- <lld arguments>`,
 * either as its own process or on the build's shared server. A failed link
 * throws the helper's diagnostic, as the other helper commands do. */
export function runNativeHelperLink(
  options: {
    executable: string;
    packageRoot: string;
    compilerVersion: string;
    target: NativeTargetSpec;
    helper: NativeHelperSpec;
    server?: string | null;
  },
  args: readonly string[],
): void {
  verifyNativeHelper(options);
  runHelperTool(options.server ?? null, options.executable, ["link", ...args]);
}

/** Whether the helper advertises a protocol feature, such as an option a
 * newer compiler sends and an older helper would reject. */
export function helperHasFeature(
  options: {
    executable: string;
    compilerVersion: string;
    target: NativeTargetSpec;
    helper: NativeHelperSpec;
    server?: string | null;
  },
  feature: string,
): boolean {
  return nativeHelperVersion(options).features?.includes(feature) === true;
}

/** Verify installed identity even when a caller can reuse a cached object.
 * With `verified`, the version probe runs only for a helper it does not
 * know yet. */
export function verifyNativeHelper(options: {
  executable: string;
  packageRoot: string;
  compilerVersion: string;
  target: NativeTargetSpec;
  helper: NativeHelperSpec;
  /** Shared code generation server (codegenServerName), when the build has one. */
  server?: string | null;
  verified?: NativeHelperVerification;
}): void {
  const identity = JSON.parse(readFileSync(options.packageRoot + "/package.json", "utf8")) as {
    name: string;
    version: string;
  };
  if (
    identity.name !== options.helper.packageName ||
    identity.version !== options.compilerVersion
  ) {
    throw new Error(
      `LLVM helper package mismatch: expected ${options.helper.packageName}@${options.compilerVersion}`,
    );
  }
  if (options.verified?.known() === true) return;
  nativeHelperVersion(options);
  options.verified?.remember();
}
