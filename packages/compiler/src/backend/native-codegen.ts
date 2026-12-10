import { execFile } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { closeSync, constants, openSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  buildCacheRoot,
  copyValidCachedFile,
  privateSiblingPath,
  prepareBuildCacheRoot,
  publishCachedFile,
  pruneBuildCache,
  validCachedFile,
} from "./build-cache.js";
import {
  nativeArtifactDependenciesStillMatch,
  snapshotNativeArtifactDependencies,
} from "./native/artifact-stamps.js";
import { type NativeArtifactDependency } from "./native/contracts.js";
import { readHelperIdentityDigest, writeHelperIdentity } from "./native/helper-identity-record.js";
import {
  nativeCodegenTarget,
  nativeCodegenTargetRefusal,
  nativeHelperForTarget,
  type NativeHelperSpec,
  type NativeTargetSpec,
} from "./targets.js";
import { compilerReleaseVersion } from "../library/sidecar.js";
import type { NativeOptimization } from "./optimization.js";
import {
  nativeProfileHelperArgs,
  nativeProfileKey,
  parseNativeProfileMatch,
  type NativeProfileMatch,
  type NativeProfileOptions,
} from "./native-profile.js";
import { bytesOfPart, isFileTextPart, type TextPart, writeTextParts } from "../text-parts.js";
import { ensureExecutable } from "../executable-mode.js";

import {
  NativeCodegenError,
  nativeCodegenJobs,
  nativeHelperFailureMessage,
  nativePartitionPaths,
  parseJsonObject,
  validateNativeCodegenVersion as validateHelperVersion,
  type NativeCodegenVersion,
  type NativeCodegenOutputKind,
  type NativeDispatchOpt,
  type NativeHelperFailure,
} from "./native-codegen-core.js";
export {
  NATIVE_CODEGEN_PROTOCOL_VERSION,
  NATIVE_CODEGEN_LLVM_VERSION,
  NativeCodegenError,
  type NativeCodegenVersion,
  type NativeCodegenOutputKind,
} from "./native-codegen-core.js";

const execFileAsync = promisify(execFile);

interface HelperIdentity {
  packageName: string;
  binaryDigest: string;
  version: NativeCodegenVersion;
}

interface ResolvedHelper {
  packageJsonPath: string;
  binaryPath: string;
  identity: HelperIdentity;
  dependencies: NativeArtifactDependency[];
}

export interface NativeCodegenArtifact {
  /** Exact installed inputs observed before the helper identity and emission. */
  dependencies: NativeArtifactDependency[];
  /** Every emitted file, starting with the requested output path. */
  outputPaths: string[];
  /** How the build's profile matched, when it used one and the helper ran. */
  profileMatch?: NativeProfileMatch;
}

const resolvedHelperCache = new Map<string, Promise<ResolvedHelper>>();

/** The installed helper executable for `target`, resolved and verified the
 * same way emission resolves it. A link the helper runs in process uses this
 * path instead of a compiler driver. */
export async function resolveNativeHelperExecutable(
  target: NativeTargetSpec,
  resolver?: (specifier: string) => string,
): Promise<string> {
  return (await resolveHelper(target, resolver)).binaryPath;
}

/** Whether the installed helper carries the in-process lld drivers the
 * bundled link runs (`nativeHelperLinks`, resolved the same way emission
 * resolves the helper). */
export async function resolveNativeHelperSupportsLinks(
  target: NativeTargetSpec,
  resolver?: (specifier: string) => string,
): Promise<boolean> {
  const helper = await resolveHelper(target, resolver);
  return helper.identity.version.features?.includes("lld-link") === true;
}

/** LLVM text already written to `file`, of `bytes` bytes, which a build passes on without reading it. */
export interface LlvmFile {
  readonly file: string;
  readonly bytes: number;
}

/** LLVM text as a string, as parts to concatenate (each a string or its UTF-8
 * bytes, which a large build keeps off the V8 heap), or as a file. */
export type LlvmInput = string | readonly TextPart[] | LlvmFile;

export function isLlvmFile(llvm: LlvmInput): llvm is LlvmFile {
  return typeof llvm === "object" && !Array.isArray(llvm);
}

/** The size of `llvm` in bytes. */
export function llvmInputBytes(llvm: LlvmInput): number {
  if (isLlvmFile(llvm)) return llvm.bytes;
  return (typeof llvm === "string" ? [llvm] : llvm).reduce(
    (bytes, part) => bytes + (isFileTextPart(part) ? part.length : Buffer.byteLength(part)),
    0,
  );
}

export interface NativeCodegenOptions {
  outputPath: string;
  llvm: LlvmInput;
  outputKind: NativeCodegenOutputKind;
  sourcePath: string;
  optimization?: "0" | "1" | "2" | "3" | "s" | "z";
  sanitize?: boolean;
  target?: NativeTargetSpec;
  /** Test seam for package selection on a simulated host. */
  helperHost?: { platform: NodeJS.Platform; arch: string; linuxLibc?: "gnu" | "musl" };
  /** Test seam: still resolves a package path, never searches PATH. */
  resolvePackageJson?: (specifier: string) => string;
  /** Internal/test override; omitted production calls use the shared cache. */
  cacheRoot?: string | null;
  /** Program partitions, written to nativePartitionPaths(outputPath). */
  partitions?: number;
  /** Profile-guided optimization: instrumentation or an indexed profile. */
  profile?: NativeProfileOptions;
  /** Level for the emitter's generated dynamic-dispatch helpers, chosen from
   * the build's posture by generatedDispatchOptFor and sent only when the
   * helper advertises `dispatch-opt`. */
  dispatchOpt?: NativeDispatchOpt | undefined;
}

/** The LLVM optimization level a program object compiles at: development
 * builds are unoptimized, release is -O2, and speed is -O3. */
export function nativeProgramOptimizationLevel(
  optimization: NativeOptimization | undefined,
): "0" | "2" | "3" {
  if (optimization === "dev") return "0";
  return optimization === "speed" ? "3" : "2";
}

/** Writes LLVM text in large batches; see `writeTextParts`. */
export async function writeLlvmSource(
  path: string,
  llvm: string | readonly TextPart[],
  mode = 0o666,
): Promise<void> {
  await writeTextParts(path, llvm, mode);
}

async function invoke(
  binaryPath: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  ensureExecutable(binaryPath);
  try {
    return await execFileAsync(binaryPath, args, {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    const parsed = nativeHelperFailureMessage(error as NativeHelperFailure);
    throw new NativeCodegenError(
      "SC3004",
      `LLVM native helper failed${parsed.code === undefined ? "" : ` (${parsed.code})`}: ${parsed.message}`,
      parsed.code,
    );
  }
}

export function validateNativeCodegenVersion(
  value: Record<string, unknown>,
  target: NativeTargetSpec,
  helper: NativeHelperSpec,
): NativeCodegenVersion {
  return validateHelperVersion(value, target, helper, compilerReleaseVersion());
}

async function resolveHelper(
  target: NativeTargetSpec,
  resolver?: (specifier: string) => string,
  host?: { platform: NodeJS.Platform; arch: string; linuxLibc?: "gnu" | "musl" },
): Promise<ResolvedHelper> {
  const helper = nativeHelperForTarget(target, host?.platform, host?.arch, host?.linuxLibc);
  if (helper === null) {
    throw new NativeCodegenError(
      "SC3002",
      `no scriptc LLVM helper supports ${target.name} on this host`,
      "unsupported_helper_host",
    );
  }
  const resolvePackageJson =
    resolver ?? ((specifier: string) => createRequire(import.meta.url).resolve(specifier));
  let packageJsonPath: string;
  try {
    packageJsonPath = resolvePackageJson(`${helper.packageName}/package.json`);
  } catch {
    throw new NativeCodegenError(
      "SC3003",
      `LLVM native helper package ${helper.packageName} is not installed; reinstall scriptc with optional dependencies enabled for this host`,
      "missing_package",
    );
  }
  const binaryPath = join(
    dirname(packageJsonPath),
    "bin",
    process.platform === "win32" ? "scriptc-llvm-codegen.exe" : "scriptc-llvm-codegen",
  );
  let binaryStat;
  try {
    binaryStat = await stat(binaryPath);
    if (!binaryStat.isFile()) throw new Error("not a file");
  } catch {
    throw new NativeCodegenError(
      "SC3003",
      `LLVM native helper package ${helper.packageName} is incomplete: ${binaryPath} is missing; reinstall scriptc`,
      "missing_binary",
    );
  }
  // A package manager that installs from a cache, or with lifecycle scripts
  // disabled, can leave the helper at mode 0644 and its postinstall never
  // repairs it: restore the execute bits before judging the file unusable.
  try {
    ensureExecutable(binaryPath);
  } catch (error) {
    throw new NativeCodegenError(
      "SC3003",
      `LLVM native helper package ${helper.packageName} cannot be executed: ${(error as Error).message}; reinstall scriptc or fix the file's permissions`,
      "unusable_binary",
    );
  }
  binaryStat = await stat(binaryPath);
  try {
    if (
      process.platform !== "win32" &&
      ((binaryStat.mode & 0o444) === 0 || (binaryStat.mode & 0o111) === 0)
    )
      throw new Error("missing read or execute mode bits");
    await access(binaryPath, constants.R_OK | constants.X_OK);
  } catch {
    throw new NativeCodegenError(
      "SC3003",
      `LLVM native helper package ${helper.packageName} is incomplete: ${binaryPath} is not readable and executable; reinstall scriptc`,
      "unusable_binary",
    );
  }
  let dependencies: NativeArtifactDependency[];
  try {
    dependencies = await snapshotNativeArtifactDependencies([packageJsonPath, binaryPath]);
  } catch {
    throw new NativeCodegenError(
      "SC3003",
      `LLVM native helper package ${helper.packageName} changed while its inputs were being inspected; retry the build or reinstall scriptc`,
      "helper_changed",
    );
  }
  // A single host helper can own more than one backend (for example its
  // host-native ISA plus WebAssembly). Cache only after the target backend
  // has also been checked; otherwise a prior X86 lookup could accidentally
  // bless a later WASI request against an older X86-only package.
  const cacheKey = JSON.stringify({ dependencies, targetTriple: target.llvmTriple });
  const load = async (): Promise<ResolvedHelper> => {
    // An install records its helper digest once; later builds prove the
    // recorded files are unchanged with a stat of each, instead of reading and
    // hashing the whole binary for a digest that cannot have changed.
    const recordedDigest = await readHelperIdentityDigest(
      packageJsonPath,
      binaryPath,
      dependencies,
    );
    let stdout: string;
    let binaryDigest: string;
    try {
      if (recordedDigest !== null) {
        ({ stdout } = await invoke(binaryPath, ["version", "--format=json"]));
        binaryDigest = recordedDigest;
      } else {
        let binary: Buffer;
        [{ stdout }, binary] = await Promise.all([
          invoke(binaryPath, ["version", "--format=json"]),
          readFile(binaryPath),
        ]);
        binaryDigest = createHash("sha256").update(binary).digest("hex");
      }
    } catch (error) {
      throw new NativeCodegenError(
        "SC3003",
        `LLVM native helper package ${helper.packageName} could not be ${recordedDigest === null ? "read and executed" : "executed"} for its identity check: ${error instanceof Error ? error.message : String(error)}; reinstall scriptc`,
        "identity_probe_failed",
      );
    }
    const rawVersion = parseJsonObject(stdout.trim());
    if (rawVersion === null) {
      throw new NativeCodegenError(
        "SC3003",
        `LLVM native helper returned an invalid version response; reinstall scriptc and ${helper.packageName}`,
        "invalid_version_response",
      );
    }
    if (!(await nativeArtifactDependenciesStillMatch(dependencies).catch(() => false))) {
      throw new NativeCodegenError(
        "SC3003",
        `LLVM native helper package ${helper.packageName} changed during its identity check; retry the build or reinstall scriptc`,
        "helper_changed",
      );
    }
    const version = validateNativeCodegenVersion(rawVersion, target, helper);
    if (recordedDigest === null) {
      // The record only saves work on later builds; an install that cannot
      // hold it, such as a read-only package, builds exactly as before.
      await writeHelperIdentity(packageJsonPath, binaryPath, binaryDigest, dependencies).catch(
        () => undefined,
      );
    }
    return {
      packageJsonPath,
      binaryPath,
      dependencies,
      identity: {
        packageName: helper.packageName,
        binaryDigest,
        version,
      },
    };
  };
  if (resolver !== undefined) return load();
  const cached = resolvedHelperCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const pending = load();
  resolvedHelperCache.set(cacheKey, pending);
  void pending.catch(() => {
    if (resolvedHelperCache.get(cacheKey) === pending) resolvedHelperCache.delete(cacheKey);
  });
  return pending;
}

/** Adds the bytes of `file` to `hash`, as `hash.update` of the text written there would. */
function updateHashFromFile(hash: Hash, file: string): void {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
}

function cacheKey(
  options: NativeCodegenOptions,
  target: NativeTargetSpec,
  helper: HelperIdentity,
): string {
  const hash = createHash("sha256").update("scriptc-native-codegen-v1\0");
  if (isLlvmFile(options.llvm)) updateHashFromFile(hash, options.llvm.file);
  else
    for (const part of typeof options.llvm === "string" ? [options.llvm] : options.llvm)
      hash.update(isFileTextPart(part) ? bytesOfPart(part) : part);
  return (
    hash
      .update("\0")
      .update(JSON.stringify(target))
      .update("\0")
      .update(JSON.stringify(helper))
      .update("\0")
      .update(options.optimization ?? "2")
      .update("\0")
      .update(options.sanitize === true ? "sanitize" : "plain")
      .update("\0")
      .update(options.dispatchOpt ?? "")
      .update("\0")
      .update(options.outputKind)
      // The module source file name is part of the output (the source name
      // and the local-function profile identities), so it keys the artifact.
      // The directories holding the file do not: the same LLVM text from
      // another app's copy of the code is the same artifact.
      .update("\0")
      .update(basename(options.sourcePath))
      .update((options.partitions ?? 1) > 1 ? `\0partitions:${options.partitions}` : "")
      .update(options.profile === undefined ? "" : `\0${nativeProfileKey(options.profile)}`)
      .digest("hex")
  );
}

/** The dispatch-helper level the caller chose, when this helper understands
 * `--dispatch-opt`. The level is the build posture's decision
 * (generatedDispatchOptFor), not the LLVM opt-level: a speed build compiles
 * at -O3 and a release build at -O2, and they differ again in how much of the
 * pipeline the large helpers get. */
function dispatchOptFor(
  options: NativeCodegenOptions,
  helper: HelperIdentity,
): NativeDispatchOpt | undefined {
  if (helper.version.features?.includes("dispatch-opt") !== true) return undefined;
  return options.dispatchOpt;
}

function artifactMode(): number {
  return 0o666 & ~process.umask();
}

async function installVerifiedCache(source: string, destination: string): Promise<boolean> {
  const temporary = privateSiblingPath(destination, "native-cache-hit");
  try {
    if (!(await copyValidCachedFile(source, temporary))) return false;
    // Cache entries are private (0600), but caller artifacts follow the
    // process umask exactly like a freshly emitted object/assembly file.
    await chmod(temporary, artifactMode());
    await rename(temporary, destination);
    return true;
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** `scriptc merge-profiles`: merges raw or indexed IR profiles into one
 * indexed profile for `--profile-use`. */
export async function mergeNativeProfiles(
  outputPath: string,
  inputPaths: readonly string[],
  sparse = false,
): Promise<void> {
  const target = nativeCodegenTarget();
  if (target === null) {
    throw new NativeCodegenError(
      "SC3002",
      nativeCodegenTargetRefusal() ?? "profile merging is unsupported for this target",
      "unsupported_target",
    );
  }
  const helper = await resolveHelper(target);
  await invoke(helper.binaryPath, [
    "merge-profiles",
    "--output",
    outputPath,
    ...(sparse ? ["--sparse"] : []),
    ...inputPaths,
  ]);
}

/** The function names an indexed profile records: the functions a
 * `--profile-use` build may copy for CPU dispatch. Null when the helper
 * cannot report them (an older helper, an unreadable profile), and the
 * build then copies every function whose loop x86-64-v3 widens. */
export async function readProfileFunctionNames(profilePath: string): Promise<string[] | null> {
  const target = nativeCodegenTarget();
  if (target === null) return null;
  try {
    const helper = await resolveHelper(target);
    const { stdout } = await invoke(helper.binaryPath, [
      "profile-functions",
      "--input",
      profilePath,
    ]);
    const parsed = parseJsonObject(stdout.trim());
    const functions = parsed?.["functions"];
    if (parsed?.["ok"] !== true || !Array.isArray(functions)) return null;
    return functions.filter((name): name is string => typeof name === "string");
  } catch {
    return null;
  }
}

export async function emitNativeArtifact(
  options: NativeCodegenOptions,
): Promise<NativeCodegenArtifact> {
  const target = options.target ?? nativeCodegenTarget();
  if (target === null) {
    throw new NativeCodegenError(
      "SC3002",
      nativeCodegenTargetRefusal() ??
        "native assembly/object emission is unsupported for this target",
      "unsupported_target",
    );
  }
  if (!target.supports[options.outputKind]) {
    throw new NativeCodegenError(
      "SC3002",
      `--emit=${options.outputKind} is not supported for ${target.name}`,
      "unsupported_output_kind",
    );
  }
  if (options.sanitize === true) {
    throw new NativeCodegenError(
      "SC3002",
      `--sanitize is not supported with --emit=${options.outputKind}; AddressSanitizer instrumentation parity is not available in the LLVM native helper yet`,
      "sanitize_unsupported",
    );
  }
  const helper = await resolveHelper(target, options.resolvePackageJson, options.helperHost);
  // The large-dispatch-helper tradeoff is a native build-time saving: the light
  // pipeline leaves the generated dispatch helpers out of the full -O2 passes,
  // and the edges those passes would prune stay in the module. On wasm that is
  // not a few percent: the unpruned helpers keep the checked-dynamic units a
  // program never reaches on its link line (001-hello: 80 KiB at full -O2,
  // 290 KiB light), past the compact-release-wasm ceiling. Keep the full
  // pipeline there; the wasm codegen is small enough that the build-time
  // saving does not matter.
  const dispatchOpt =
    target.platform === "wasi" ? undefined : dispatchOptFor(options, helper.identity);
  // A build that records block counts runs the helper on every partition.
  const root = await prepareBuildCacheRoot(
    options.profile?.recordBlocks !== undefined
      ? null
      : options.cacheRoot === undefined
        ? buildCacheRoot()
        : options.cacheRoot,
  );
  const key = cacheKey(options, target, helper.identity);
  const outputs = nativePartitionPaths(options.outputPath, options.partitions ?? 1);
  const suffix = options.outputKind === "obj" ? "o" : "s";
  const cached = outputs.map((_, index) =>
    root === null
      ? null
      : join(
          root,
          "native-codegen-v1",
          key.slice(0, 2),
          index === 0 ? `${key}.${suffix}` : `${key}.part${index}.${suffix}`,
        ),
  );
  await mkdir(dirname(options.outputPath), { recursive: true });
  const artifact = {
    dependencies: helper.dependencies,
    outputPaths: outputs,
  } satisfies NativeCodegenArtifact;
  if (await installCachedPartitions(cached, outputs)) {
    if (options.profile?.use === undefined) return artifact;
    return { ...artifact, profileMatch: await cachedProfileMatch(cached[0]!, outputs.length) };
  }
  // Partitioned programs also reuse individual partition artifacts, so an
  // edit recompiles only the partitions it affects. The directory names the
  // exact helper build and target; the helper keys entries by content.
  const partitionCache =
    root === null || outputs.length < 2
      ? null
      : join(
          root,
          "native-partitions-v1",
          createHash("sha256")
            .update(JSON.stringify({ helper: helper.identity, target }))
            .digest("hex")
            .slice(0, 32),
        );
  if (partitionCache !== null) await mkdir(partitionCache, { recursive: true, mode: 0o700 });

  const stages = outputs.map((output) =>
    privateSiblingPath(output, `native-${options.outputKind}`),
  );
  // The helper reads a private copy: the caller's .ll may be shared with a
  // concurrent build of another entry that has the same output stem.
  const input = privateSiblingPath(options.outputPath, "native-input");
  const matchStage = privateSiblingPath(options.outputPath, "native-profile-match");
  try {
    if (isLlvmFile(options.llvm)) await copyFile(options.llvm.file, input);
    else await writeLlvmSource(input, options.llvm, 0o600);
    const { stdout } = await invoke(helper.binaryPath, [
      "emit",
      "--input",
      input,
      ...stages.flatMap((stage) => ["--output", stage]),
      "--filetype",
      options.outputKind,
      "--target",
      target.llvmTriple,
      "--opt-level",
      options.optimization ?? "2",
      "--relocation-model",
      target.relocationModel,
      "--diagnostic-format",
      "json",
      "--source-path",
      options.sourcePath,
      // A divided module compiles its partitions concurrently; the helper
      // runs as many lanes as the memory this build can give each one.
      ...(outputs.length < 2
        ? []
        : [
            "--jobs",
            String(
              nativeCodegenJobs(llvmInputBytes(options.llvm), outputs.length, {
                unoptimized: options.optimization === "0",
              }),
            ),
          ]),
      ...(partitionCache === null ? [] : ["--cache-dir", partitionCache]),
      ...(dispatchOpt === undefined ? [] : ["--dispatch-opt", dispatchOpt]),
      ...nativeProfileHelperArgs(options.profile),
    ]);
    for (const stage of stages) {
      const emitted = await stat(stage).catch(() => null);
      if (emitted === null || !emitted.isFile() || emitted.size === 0) {
        throw new NativeCodegenError(
          "SC3004",
          "LLVM native helper completed without producing a non-empty regular artifact",
          "empty_output",
        );
      }
      await chmod(stage, artifactMode());
    }
    const profileMatch =
      options.profile?.use === undefined ? null : parseNativeProfileMatch(stdout);
    // Cache publication is an optimization boundary. The helper has already
    // produced a valid caller artifact, so a read-only/full cache must not
    // discard it or turn an otherwise successful build into an exception.
    if (
      root !== null &&
      (await nativeArtifactDependenciesStillMatch(helper.dependencies).catch(() => false))
    ) {
      // The match goes in first: a reader that finds every partition finds it too.
      if (profileMatch !== null) {
        await writeFile(
          matchStage,
          `${JSON.stringify({ profile: helperProfileMatch(profileMatch) })}\n`,
          {
            mode: 0o600,
          },
        )
          .then(() => publishCachedFile(matchStage, cachedProfileMatchPath(cached[0]!)))
          .catch(() => undefined);
      }
      for (let index = 0; index < stages.length; index++)
        await publishCachedFile(stages[index]!, cached[index]!).catch(() => undefined);
    }
    for (let index = 0; index < stages.length; index++)
      await rename(stages[index]!, outputs[index]!);
    await pruneBuildCache(root);
    return profileMatch === null ? artifact : { ...artifact, profileMatch };
  } finally {
    await Promise.all([
      ...stages.map((stage) => rm(stage, { force: true }).catch(() => undefined)),
      rm(input, { force: true }).catch(() => undefined),
      rm(matchStage, { force: true }).catch(() => undefined),
    ]);
  }
}

/** A request to divide one LLVM module into independently compilable text
 * modules with the installed helper's text partitioner. */
export interface NativePartitionOptions {
  /** The LLVM module to divide. Read, never modified. */
  inputPath: string;
  /** One destination per partition, at least two. */
  outputPaths: readonly string[];
  /** With this path, the helper writes the definitions that were externally
   * visible before partitioning, one per line and sorted. */
  symbolsPath?: string;
  target?: NativeTargetSpec;
  /** Test seam for package selection on a simulated host. */
  helperHost?: { platform: NodeJS.Platform; arch: string; linuxLibc?: "gnu" | "musl" };
  /** Test seam: still resolves a package path, never searches PATH. */
  resolvePackageJson?: (specifier: string) => string;
}

export interface NativePartitionArtifact {
  /** The partition files, in the order the caller named them. */
  outputPaths: string[];
  /** The bytes of each partition module. */
  bytes: number[];
}

/** Divides an LLVM module into the partitions a sanitizer driver compiles
 * concurrently. A helper that predates the `partition` command, or a module
 * outside the text partitioner's grammar, answers null so the caller keeps
 * its single translation unit. */
export async function partitionNativeProgram(
  options: NativePartitionOptions,
): Promise<NativePartitionArtifact | null> {
  if (options.outputPaths.length < 2)
    throw new NativeCodegenError("SC3004", "partitioning needs at least two output paths", "usage");
  const target = options.target ?? nativeCodegenTarget();
  if (target === null) return null;
  const helper = await resolveHelper(target, options.resolvePackageJson, options.helperHost);
  if (helper.identity.version.features?.includes("partition") !== true) return null;
  let stdout: string;
  try {
    ({ stdout } = await invoke(helper.binaryPath, [
      "partition",
      "--input",
      options.inputPath,
      ...options.outputPaths.flatMap((path) => ["--output", path]),
      ...(options.symbolsPath === undefined ? [] : ["--symbols", options.symbolsPath]),
    ]));
  } catch (error) {
    if (error instanceof NativeCodegenError && error.detailCode === "partition_failed") return null;
    throw error;
  }
  const response = parseJsonObject(stdout.trim());
  if (response === null || response["ok"] !== true) {
    throw new NativeCodegenError(
      "SC3004",
      "LLVM native helper returned an invalid partition response; reinstall scriptc",
      "invalid_partition_response",
    );
  }
  const bytes = Array.isArray(response["bytes"])
    ? response["bytes"].map((value) => (typeof value === "number" ? value : 0))
    : [];
  for (const [index, path] of options.outputPaths.entries()) {
    const written = await stat(path).catch(() => null);
    if (written === null || !written.isFile() || written.size === 0)
      throw new NativeCodegenError(
        "SC3004",
        `LLVM native helper completed without producing partition ${index}: ${path}`,
        "empty_output",
      );
  }
  return { outputPaths: [...options.outputPaths], bytes };
}

/** The cache entry beside a cached artifact's first partition that holds the
 * profile match of the build that produced it. */
function cachedProfileMatchPath(firstPartition: string): string {
  return `${firstPartition}.profile-match`;
}

/** The match in the helper's own JSON form, as parseNativeProfileMatch reads it. */
function helperProfileMatch(match: NativeProfileMatch): Record<string, number> {
  return {
    annotated: match.annotated,
    mismatched: match.mismatched,
    missing: match.missing,
    recovered: match.recovered,
    unknown_partitions: match.unknownPartitions,
    ...(match.annotatedCounts === undefined || match.mismatchedCounts === undefined
      ? {}
      : { annotated_counts: match.annotatedCounts, mismatched_counts: match.mismatchedCounts }),
  };
}

/** The profile match of a cached artifact. Without a valid entry, every
 * partition's counts are unknown. */
async function cachedProfileMatch(
  firstPartition: string,
  partitions: number,
): Promise<NativeProfileMatch> {
  const path = cachedProfileMatchPath(firstPartition);
  const text = (await validCachedFile(path)) ? await readFile(path, "utf8").catch(() => "") : "";
  return (
    parseNativeProfileMatch(text) ?? {
      annotated: 0,
      mismatched: 0,
      missing: 0,
      recovered: 0,
      unknownPartitions: partitions,
    }
  );
}

/** Install a cached artifact only when every partition is present and valid. */
async function installCachedPartitions(
  cached: readonly (string | null)[],
  outputs: readonly string[],
): Promise<boolean> {
  for (const path of cached) if (path === null || !(await validCachedFile(path))) return false;
  for (let index = 0; index < outputs.length; index++)
    if (!(await installVerifiedCache(cached[index]!, outputs[index]!))) return false;
  return true;
}
