import type { NativeOptimization } from "../backend/optimization.js";
import { SANITIZER_FLAG } from "../backend/sanitizer-checks.js";
import { compilationTiming } from "../timing.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { writeTextPartsSync } from "./text-file.js";
import type {
  AnalyzeOptions,
  AnalyzeResult,
  CompileFailure,
  CompileLibraryOptions,
  CompileLibraryResult,
  CompileRequestOptions,
  CompileRequestResult,
} from "../compile-types.js";
import { LlvmUnsupportedError } from "../backend/llvm/emitter.js";
import { executableLinkInputs, systemLibraryLinkerArgs } from "../backend/link-plan-core.js";
import {
  bundledLinkPlan,
  bundledLinkRefusal,
  bundledLinkerMode,
  useBundledLinker,
  type BundledLinkPlan,
} from "../backend/bundled-link.js";
import { formatNativeLinkInfo } from "../backend/native-link-info-core.js";
import {
  emitNativeObject,
  nativeHelperLinks,
  helperHasFeature,
  partitionNativeObject,
  requireNativeArtifact,
  runNativeHelperLink,
  runNativeTool,
  runNativeToolAsync,
  verifyNativeHelper,
  type NativeHelperVerification,
} from "../backend/native-tools.js";
import {
  type NativeRuntimePack,
  type NativeRuntimeSelection,
  installNativeRuntimeData,
  selectNativeRuntimePack,
  runtimePackManifest,
  stageNativeRuntimeSelection,
  type RuntimePackStore,
} from "../backend/runtime-pack-native.js";
import { RuntimePackError } from "../backend/runtime-pack-core.js";
import { codegenServerName } from "../backend/codegen-server.js";
import { nativeProgramOptimizationLevel } from "../backend/native-codegen.js";
import {
  failureText,
  NativeCodegenError,
  nativePartitionPaths,
  nativeProgramPartitions,
  GENERATED_DISPATCH_OPT,
} from "../backend/native-codegen-core.js";
import { llvmRefusalDiags } from "../backend/target-diagnostics.js";
import { nativeCodegenDiag, type ScrDiagnostic } from "../diagnostics/diagnostic.js";
import { loadFfiProfile, type FfiProfile } from "../ffi/ffi-manifest.js";
import { analyzeWithFrontend } from "../frontend/analysis.js";
import { analyzeWithVerdictCache } from "../coverage/verdict-cache.js";
import type { FrontendFactory } from "../frontend/pipeline.js";
import { runNativeFrontend } from "../frontend/pipeline-native.js";
import type { FrontendInputSnapshot } from "../frontend/input-tracker.js";
import { loadLibraryProfile } from "../library/library-profile.js";
import {
  libraryLocalizeSymbols,
  libraryWasmExports,
  libraryWasmRefusal,
} from "../library/prepare.js";
import { clearFenceEvalCaches } from "../library/fence-eval.js";
import { archiveNativeLibrary, localizeNativeLibrary, linkNativeWasmLibrary } from "./library.js";
import { compilerInstalledPackage, type NativeToolchain } from "./toolchain.js";
import { setIslandBuildHost } from "../node-islands/host.js";
import { scanModuleSyntax, sourceKindOf } from "../node-islands/tla-syntax.js";
import { Ts7SourceParser } from "../frontend/ts7/source-parser.js";
import { createNativeTs7Api } from "../frontend/ts7/native-api.js";
import { createComptimeEvaluator } from "../frontend/comptime.js";
import { contentDigest, fileDigest, partsDigest, type NativeCache } from "./cache.js";
import {
  nativeProfileKey,
  nativeProfileLayout,
  nativeProfileRefusal,
  parseNativeProfileMatch,
  profileBlocksPath,
  profileHasContextCounts,
  recordProfileBlocksPath,
  type NativeProfileMatch,
  type NativeProfileOptions,
} from "../backend/native-profile.js";
import { splitLlvmLibraryProgram } from "../backend/llvm/split.js";
import {
  deferredFrontendCacheWrite,
  nativeFrontendExclusions,
  prepareNativeExecutable,
  prepareNativeLibrary,
} from "./prepare.js";
import { unitsModeValue } from "../units/mode.js";
import { usesLoweredProgram } from "../executable/lowered.js";
import { readUnchangedBuild, recordUnchangedBuild, unchangedBuildKey } from "./unchanged.js";
import { buildSanitizedRuntime, sanitizerDriver, sanitizerFlags } from "./sanitizer.js";
import { resolvedTool } from "../backend/native/tool-identity.js";
import {
  toolchainEnvironmentCachePolicy,
  toolchainEnvironmentFingerprint,
} from "../backend/toolchain-environment.js";
import {
  inputsWithoutLld,
  lldFailureLine,
  lldFallbackWarning,
  lldLinkerArgs,
  resolveCommandFile,
} from "../backend/lld.js";
import {
  hugeTextLinkerArgs,
  hugeTextProgram,
  rewriteHugeTextExecutable,
} from "../backend/huge-text.js";
import { WASI_ADAPTER_MANIFEST } from "../backend/wasi-component-core.js";
import {
  selectNativeWasiComponentAdapter,
  wrapNativeWasiComponent,
} from "../backend/wasi-component-native.js";
import { openNativeExecutableCache } from "./executable-cache.js";
import { LinkerJobs, runEmbeddedLink, traceLinkerJob } from "./linker-job.js";

/** Whether the helper carries lld's ELF driver. A helper that cannot answer
 * its version probe simply does not link in process; the driver path reports
 * the failure. */
function helperReportsEmbeddedLld(
  toolchain: NativeToolchain,
  target: NativeTargetSpec,
  server: string | null,
): boolean {
  try {
    return helperHasFeature(
      {
        executable: toolchain.helperExecutable,
        compilerVersion: toolchain.compilerVersion,
        target,
        helper: toolchain.helper,
        server,
      },
      "lld-link",
    );
  } catch {
    return false;
  }
}
import { nativeFileIdentity } from "./file-identity.js";
import {
  staticExecutableRefusal,
  staticLinkFailureNote,
  staticLinkMapArgs,
  staticLinkRefusal,
  type NativeTargetSpec,
} from "../backend/targets.js";

/** The first partition keeps the whole-object key used before partitioning. */
function partitionCacheKey(key: string, index: number): string {
  return index === 0 ? key : contentDigest(`${key}:${index}`);
}

/** The object cache entry that holds a cached program's profile match. */
function profileMatchCacheKey(key: string): string {
  return contentDigest(`${key}:profile-match`);
}

/** Remove a build's staging directory. A sync client (OneDrive and friends)
 * can still hold a handle on a file the build just wrote, so `rmdir`
 * answers EPERM/EBUSY on Windows; `rmSync` retries exactly those. A build
 * whose artifact is already written must not fail because its scratch
 * directory could not be removed, so a directory left behind is ignored. */
function removeStagingDir(stage: string): void {
  try {
    rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Best effort: the artifact is written; a leftover .scriptc-* directory
    // is a warning the caller has no channel for, not a build failure.
  }
}

/** A program's native objects, and how a --profile-use build's profile
 * matched its functions. */
interface NativeObjects {
  paths: string[];
  profileMatch?: NativeProfileMatch;
  /** The same helper call linked the outputs (`emit-and-link`). */
  linked?: boolean;
}

function failure(error: unknown, entry: string, sources: Map<string, string>): CompileFailure {
  return {
    ok: false,
    diagnostics: [nativeCodegenDiag("SC3004", failureText(error), entry)],
    sourceTexts: sources,
  };
}

/** The request's profile. An indexed profile and the block-count file beside
 * it are read here so every cache keys their bytes. */
function nativeProfile(options: CompileRequestOptions): NativeProfileOptions | undefined {
  const generate = options.profileGenerate;
  if (options.profileUse === undefined) return generate === undefined ? undefined : { generate };
  const path = resolve(options.profileUse);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new NativeCodegenError(
      "SC3002",
      `cannot read --profile-use file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const blocksPath = profileBlocksPath(path);
  const blocks = existsSync(blocksPath)
    ? { path: blocksPath, digest: contentDigest(readFileSync(blocksPath)) }
    : undefined;
  const use = {
    path,
    digest: contentDigest(bytes),
    contextSensitive: profileHasContextCounts(bytes),
    ...(blocks === undefined ? {} : { blocks }),
  };
  const recordBlocks = recordProfileBlocksPath(process.env);
  return {
    ...(generate === undefined ? {} : { generate }),
    use,
    ...(recordBlocks === undefined ? {} : { recordBlocks: resolve(recordBlocks) }),
  };
}

/** What a build reports beside its result. */
interface NativeCompileSink {
  warnings: ScrDiagnostic[];
  sources: Map<string, string>;
  /** The Node islands the build ran (CompileWarnings.islands). */
  islands?: { packages: string[]; modules: string[] };
}

/** Shared frontend semantics with native processes for code generation and linking. */
export class NativeCompiler {
  private readonly frontend: FrontendFactory;
  /** The shared code generation server this build's helper commands run on,
   * or null when the build runs the helper as its own process. */
  private readonly codegenServer: string | null;

  constructor(
    readonly toolchain: NativeToolchain,
    private readonly cache: NativeCache | null = null,
    /** The compiler-level store: derivations of installed files that every
     * build on this machine shares, even one whose build cache starts empty. */
    private readonly state: NativeCache | null = null,
  ) {
    this.codegenServer = codegenServerName(
      toolchain.helperExecutable,
      toolchain.compilerVersion,
      toolchain.target.llvmTriple,
    );
    // Island builds (executable/islands.ts) find the libnode pack installed
    // with this compiler and build their probe host from its runtime sources.
    // The island top-level-await scan parses package sources with the same
    // syntax service the frontend uses, so it answers in this compiler too.
    let syntaxParser: Ts7SourceParser | undefined;
    setIslandBuildHost({
      compilerPackage: (name) => compilerInstalledPackage(toolchain, name),
      runtimeSources: () =>
        toolchain.runtimeSourceRoot === undefined ? null : join(toolchain.runtimeSourceRoot, "src"),
      moduleSyntax: (path, text) => {
        syntaxParser ??= new Ts7SourceParser((options) =>
          createNativeTs7Api({ ...options, executable: toolchain.ts7Executable }),
        );
        return scanModuleSyntax(syntaxParser.parse(path, text, sourceKindOf(path)));
      },
    });
    const evaluator = toolchain.comptimeExecutable;
    const evaluateComptime =
      evaluator === undefined
        ? undefined
        : createComptimeEvaluator(toolchain.ts7Executable, () => {
            if (!existsSync(evaluator))
              throw new Error(
                `the compile-time evaluator ${evaluator} is missing; reinstall scriptc`,
              );
            return evaluator;
          });
    this.frontend = (entry, npmStatic, externalTypes, libraryNpmStatic, options) =>
      runNativeFrontend(
        entry,
        toolchain.ts7Executable,
        npmStatic,
        externalTypes,
        evaluateComptime,
        libraryNpmStatic,
        options,
      );
  }

  analyze(entry: string, options: AnalyzeOptions): AnalyzeResult {
    return analyzeWithFrontend(
      resolve(entry),
      options,
      this.toolchain.target.platform,
      this.frontend,
    );
  }

  /** analyze() behind the coverage verdict cache: an unchanged program
   * replays the previous verdict (exact probe replay; comment-only edits
   * relower here, since the token comparison is the Node frontend's). */
  analyzeCached(entry: string, options: AnalyzeOptions): AnalyzeResult {
    entry = resolve(entry);
    const cache = this.cache;
    if (cache === null) return this.analyze(entry, options);
    let identity: string;
    try {
      identity = `${this.toolchain.compilerVersion}\0${nativeFileIdentity(process.execPath)}`;
    } catch {
      return this.analyze(entry, options);
    }
    const { result } = analyzeWithVerdictCache(
      entry,
      options,
      {
        store: {
          read: (key) => cache.read("coverage", key)?.toString("utf8") ?? null,
          write: (key, text) => cache.write("coverage", key, text),
        },
        identity,
        platform: this.toolchain.target.platform,
      },
      () => this.analyze(entry, options),
    );
    return result;
  }

  /** Runtime pack selections and verified artifact identities: what selecting
   * from a pack's files returned depends only on those files, so the
   * compiler-level store holds it for every build on this machine. Without
   * that store the build cache holds it, as before. */
  private runtimePackStore(): RuntimePackStore | undefined {
    const store = this.state ?? this.cache;
    if (store === null) return undefined;
    return {
      read: (key) => store.read("runtime-pack", key)?.toString("utf8") ?? null,
      write: (key, text) => store.write("runtime-pack", key, text),
    };
  }

  /** The helpers whose `version` answer this cache recorded, by file identity:
   * the probe runs again only when the helper file changes. */
  private helperVerification(): { verified?: NativeHelperVerification } {
    const cache = this.cache;
    const toolchain = this.toolchain;
    if (cache === null) return {};
    let identity: string;
    let key: string;
    try {
      identity = nativeFileIdentity(toolchain.helperExecutable);
      key = contentDigest(
        JSON.stringify({
          schema: 1,
          helper: identity,
          compiler: nativeFileIdentity(process.execPath),
          version: toolchain.compilerVersion,
          target: toolchain.target.name,
          package: toolchain.helper.packageName,
        }),
      );
    } catch {
      return {};
    }
    return {
      verified: {
        known: () => cache.read("helper", key) !== null,
        remember: () => {
          try {
            if (nativeFileIdentity(toolchain.helperExecutable) === identity)
              cache.write("helper", key, "verified\n");
          } catch {
            /* A failed write only means probing again next time. */
          }
        },
      },
    };
  }

  private emitObject(
    input: string,
    output: string,
    source: string,
    optimization: NativeOptimization,
    outputKind: "obj" | "asm",
    partitions = 1,
    profile?: NativeProfileOptions,
    llvmDigest: () => string = () => fileDigest(input),
    link?: { flavor: string; args: readonly string[] },
  ): NativeObjects {
    const toolchain = this.toolchain;
    const outputs = nativePartitionPaths(output, partitions);
    const helperOptions = {
      executable: toolchain.helperExecutable,
      packageRoot: toolchain.helperPackageRoot,
      compilerVersion: toolchain.compilerVersion,
      target: toolchain.target,
      helper: toolchain.helper,
      server: this.codegenServer,
      ...this.helperVerification(),
    };
    let key: string | null = null;
    let identity: string | null = null;
    // A build that records block counts runs the helper on every partition.
    // The helper's identity is needed for the partition cache whether or not
    // an environment variable names the helper: the partition directory is
    // keyed by that identity, so a named helper's partitions are as reusable
    // as an installed one's. Only the whole-object entry below is limited to
    // the installed helper, whose identity the cache's owner key holds.
    if (this.cache !== null && profile?.recordBlocks === undefined) {
      try {
        identity = nativeFileIdentity(toolchain.helperExecutable);
      } catch {
        identity = null;
      }
    }
    if (
      this.cache !== null &&
      identity !== null &&
      process.env["SCRIPTC_LLVM_HELPER"] === undefined &&
      profile?.recordBlocks === undefined
    ) {
      try {
        key = contentDigest(
          JSON.stringify({
            schema: 1,
            llvm: llvmDigest(),
            outputKind,
            optimization,
            ...(optimization === "speed"
              ? { optimizationLevel: nativeProgramOptimizationLevel(optimization) }
              : {}),
            source,
            target: toolchain.target,
            helper: identity,
            identity: readFileSync(join(toolchain.helperPackageRoot, "package.json"), "utf8"),
            version: toolchain.compilerVersion,
            ...(partitions > 1 ? { partitions } : {}),
            ...(profile === undefined ? {} : { profile: nativeProfileKey(profile) }),
          }),
        );
        const cached = outputs.map((_, index) =>
          this.cache!.read("object", partitionCacheKey(key!, index)),
        );
        if (cached.every((bytes) => bytes !== null)) {
          verifyNativeHelper(helperOptions);
          if (nativeFileIdentity(toolchain.helperExecutable) === identity) {
            cached.forEach((bytes, index) => writeFileSync(outputs[index]!, bytes!));
            if (profile?.use === undefined) return { paths: outputs };
            // Without the cached match, every partition's counts are unknown.
            const match = this.cache.read("object", profileMatchCacheKey(key));
            return {
              paths: outputs,
              profileMatch: (match === null
                ? null
                : parseNativeProfileMatch(match.toString("utf8"))) ?? {
                annotated: 0,
                mismatched: 0,
                missing: 0,
                recovered: 0,
                unknownPartitions: outputs.length,
              },
            };
          }
          key = null;
        }
      } catch {
        key = null;
      }
    }
    const partitionCache =
      this.cache === null || identity === null || partitions < 2
        ? null
        : this.cache.partitionDirectory(identity);
    const { profileMatch, linked } = emitNativeObject({
      ...helperOptions,
      inputPath: input,
      outputPath: output,
      sourcePath: source,
      optimization,
      outputKind,
      partitions,
      ...(partitionCache === null ? {} : { partitionCache }),
      ...(optimization === "release" ? { dispatchOpt: GENERATED_DISPATCH_OPT } : {}),
      ...(profile === undefined ? {} : { profile }),
      ...(link === undefined ? {} : { link }),
    });
    if (this.cache !== null && key !== null) {
      try {
        if (nativeFileIdentity(toolchain.helperExecutable) === identity) {
          // The match goes in first: a reader that finds every partition finds it too.
          if (profileMatch !== null)
            this.cache.write(
              "object",
              profileMatchCacheKey(key),
              `${JSON.stringify({
                profile: {
                  annotated: profileMatch.annotated,
                  mismatched: profileMatch.mismatched,
                  missing: profileMatch.missing,
                  recovered: profileMatch.recovered,
                  unknown_partitions: profileMatch.unknownPartitions,
                },
              })}\n`,
            );
          outputs.forEach((path, index) =>
            this.cache!.write("object", partitionCacheKey(key!, index), readFileSync(path)),
          );
        }
      } catch {
        /* An updated helper or unavailable cache only prevents reuse. */
      }
    }
    return profileMatch === null
      ? { paths: outputs, ...(linked ? { linked } : {}) }
      : { paths: outputs, profileMatch, ...(linked ? { linked } : {}) };
  }

  private emitProgramObject(
    input: string,
    output: string,
    source: string,
    optimization: NativeOptimization,
    stage: string,
    library: boolean,
    profile?: NativeProfileOptions,
    llvmDigest?: () => string,
    link?: { flavor: string; args: readonly string[] },
  ): NativeObjects {
    // Library archives merge dev shards relocatably; executables link the
    // helper's program partitions directly.
    const llvm =
      library && optimization === "dev" && this.toolchain.target.platform !== "wasi"
        ? readFileSync(input, "utf8")
        : null;
    const split = llvm === null ? null : splitLlvmLibraryProgram(llvm);
    if (split === null) {
      const partitions = library
        ? 1
        : nativeProgramPartitions(statSync(input).size, optimization === "dev");
      return this.emitObject(
        input,
        output,
        source,
        optimization,
        "obj",
        partitions,
        profile,
        llvmDigest,
        link,
      );
    }
    const objects: string[] = [];
    for (const [index, shard] of split.shards.entries()) {
      const shardInput = join(stage, `shard-${index}.ll`);
      const shardOutput = join(stage, `shard-${index}` + this.toolchain.target.outputSuffixes.obj);
      writeFileSync(shardInput, shard.source());
      this.emitObject(shardInput, shardOutput, source + "." + shard.name, optimization, "obj");
      objects.push(shardOutput);
    }
    const merged = localizeNativeLibrary(this.toolchain, stage, objects, [], split.publicSymbols);
    renameSync(merged, output);
    return { paths: [output] };
  }

  /** The program objects of a sanitized build. One clang on a large module
   * idles the host's other cores (and, on the self-host lane, swaps the whole
   * 348 MB translation unit); the helper's text partitioner divides the
   * module into independently compilable partitions, which up to four clangs
   * compile at once. Each object is keyed by its own partition text, so a
   * small compiler edit recompiles only the partitions it changed. */
  private async sanitizedProgramObjects(
    input: string,
    single: string,
    optimization: NativeOptimization,
    stage: string,
  ): Promise<string[]> {
    const toolchain = this.toolchain;
    const driver = sanitizerDriver(toolchain);
    const flags = sanitizerFlags(toolchain, optimization);
    const compileSingle = async (): Promise<string[]> => {
      await runNativeToolAsync(driver, [...flags, "-c", input, "-o", single]);
      requireNativeArtifact(single);
      return [single];
    };
    const partitions = nativeProgramPartitions(statSync(input).size, optimization === "dev");
    if (partitions < 2) return compileSingle();
    const directory = join(stage, "sanitize-partitions");
    mkdirSync(directory, { recursive: true });
    const stem = (index: number) => `partition-${index.toString().padStart(3, "0")}`;
    const shards = Array.from({ length: partitions }, (_, index) =>
      join(directory, stem(index) + ".ll"),
    );
    const objects = Array.from({ length: partitions }, (_, index) =>
      join(directory, stem(index) + toolchain.target.outputSuffixes.obj),
    );
    let sizes: number[] | null;
    try {
      sizes = partitionNativeObject({
        executable: toolchain.helperExecutable,
        packageRoot: toolchain.helperPackageRoot,
        compilerVersion: toolchain.compilerVersion,
        target: toolchain.target,
        helper: toolchain.helper,
        server: this.codegenServer,
        inputPath: input,
        outputPaths: shards,
        ...this.helperVerification(),
      });
    } catch {
      // Partitioning is an optimization: a helper that cannot divide this
      // module leaves the single translation unit the build used before.
      return compileSingle();
    }
    if (sizes === null) return compileSingle();
    let driverIdentity: string;
    try {
      driverIdentity = runNativeTool(driver, ["--version"]);
    } catch {
      driverIdentity = driver;
    }
    // Everything besides a partition's own bytes that decides its object:
    // the driver's own bytes (a wrapper can change without its --version
    // changing), every environment variable the driver reads, the flags and
    // the target. A header, SDK or clang config file behind a stable path can
    // still change an object in place, so the toolchain posture that disables
    // other runtime-object reuse disables this cache too.
    let driverPath = driver;
    let driverContent: string | null = null;
    try {
      const resolved = await resolvedTool(driver);
      if (resolved !== null) {
        driverPath = resolved.canonicalPath;
        driverContent = contentDigest(readFileSync(resolved.canonicalPath));
      }
    } catch {
      // An unreadable driver still keys by its spelling and version.
    }
    const salt = contentDigest(
      JSON.stringify({
        schema: 2,
        driver: { spelling: driver, path: driverPath, content: driverContent },
        driverIdentity,
        target: toolchain.target,
        optimization,
        flags,
        environment: toolchainEnvironmentFingerprint(),
      }),
    );
    const cache =
      this.cache !== null && toolchainEnvironmentCachePolicy().runtimeObjects ? this.cache : null;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        if (index >= shards.length) return;
        const shard = shards[index]!;
        const object = objects[index]!;
        const key = contentDigest(
          JSON.stringify({ salt, partition: contentDigest(readFileSync(shard)) }),
        );
        const cached = cache?.read("sanitizer-object", key) ?? null;
        if (cached !== null && cached !== undefined) {
          writeFileSync(object, cached);
          continue;
        }
        await runNativeToolAsync(driver, [...flags, "-c", shard, "-o", object]);
        requireNativeArtifact(object);
        try {
          cache?.write("sanitizer-object", key, readFileSync(object));
        } catch {
          /* An unavailable cache only prevents reuse. */
        }
      }
    };
    const workers = Math.min(4, availableParallelism(), shards.length);
    await Promise.all(Array.from({ length: workers }, worker));
    return objects;
  }

  async compile(entry: string, options: CompileRequestOptions): Promise<CompileRequestResult> {
    const sink: NativeCompileSink = { warnings: [], sources: new Map() };
    const result = await this.compileWithWarnings(entry, options, sink);
    // Divergence warnings and the islands the build ran ride a successful
    // result (never a failure).
    if (!result.ok) return result;
    const islands = sink.islands === undefined ? {} : { islands: sink.islands };
    if (sink.warnings.length === 0)
      return sink.islands === undefined ? result : { ...result, ...islands };
    return { ...result, ...islands, warnings: sink.warnings, sourceTexts: sink.sources };
  }

  private async compileWithWarnings(
    entry: string,
    options: CompileRequestOptions,
    sink: NativeCompileSink,
  ): Promise<CompileRequestResult> {
    const timing = compilationTiming();
    const toolchain = this.toolchain;
    const target = toolchain.target;
    const output = resolve(options.outPath);
    const outputKind = options.outputKind ?? "exe";
    const optimization = options.optimization ?? "release";
    entry = resolve(entry);
    const stem = basename(entry).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
    const llvmPath = join(options.outDir, `${stem}.ll`);
    let sourceTexts = new Map<string, string>();
    let stage: string | null = null;
    try {
      if (entry === output) throw new Error("output path must differ from the entry source");
      if (outputKind === "exe" && !target.supports.exe)
        throw new NativeCodegenError(
          "SC3002",
          `${target.name} supports library archives, not executables`,
        );
      if (options.sanitize && (outputKind === "asm" || outputKind === "obj")) {
        throw new NativeCodegenError(
          "SC3002",
          `--sanitize is not supported with --emit=${outputKind}; AddressSanitizer instrumentation parity is not available in the LLVM native helper yet`,
        );
      }
      if (options.sanitize) sanitizerDriver(toolchain);
      const profileRefusal = nativeProfileRefusal({
        ...options,
        outputKind,
        optimization,
        sanitize: options.sanitize ?? false,
        platform: target.platform,
      });
      if (profileRefusal !== null) throw new NativeCodegenError("SC3002", profileRefusal);
      const staticRefusal = staticLinkRefusal({
        staticLink: options.staticLink,
        outputKind,
        sanitize: options.sanitize ?? false,
        target,
      });
      if (staticRefusal !== null) throw new NativeCodegenError("SC3002", staticRefusal);
      const profile = nativeProfile(options);
      let ffi: FfiProfile | null = null;
      let ffiBytes: string | null = null;
      if (options.ffiProfilePath !== undefined) {
        const loaded = loadFfiProfile(resolve(options.ffiProfilePath));
        if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics, sourceTexts };
        ffi = loaded.profile;
        ffiBytes = contentDigest(loaded.profileBytes);
      }
      const exclusions = nativeFrontendExclusions(entry, options);
      // An unchanged build keeps what the last build of the same inputs left
      // in place (native/unchanged.ts), before the frontend reads a source. A
      // build that writes or reads a lowered program always runs.
      // SCRIPTC_UNITS reports from a lowering: an unchanged build returns the
      // kept executable without one, and would also skip the mode check.
      const observingUnits = (unitsModeValue() ?? "") !== "";
      const unchangedKey =
        outputKind === "exe" && !usesLoweredProgram(options) && !observingUnits
          ? unchangedBuildKey({
              entry,
              options,
              ffi,
              ffiBytes,
              toolchain,
              output,
              translationUnitPath: llvmPath,
            })
          : null;
      const unchanged =
        unchangedKey === null ? null : readUnchangedBuild(this.cache, unchangedKey, exclusions);
      if (unchanged !== null) {
        timing("unchanged-build-hit");
        return {
          ok: true,
          artifact: {
            kind: "exe",
            path: output,
            translationUnitPath: llvmPath,
            backend: "llvm",
            ...(unchanged.profileMatch === undefined
              ? {}
              : { profileMatch: unchanged.profileMatch }),
          },
          binaryPath: output,
          llvmPath,
          backend: "llvm",
          ...(unchanged.ir === null ? {} : { irPath: join(options.outDir, `${stem}.ir.json`) }),
        };
      }
      // The probes of the lowered frontend, for the record of this build.
      let probes: FrontendInputSnapshot | null = null;
      const prepared = prepareNativeExecutable(
        entry,
        options,
        ffi,
        toolchain,
        this.frontend,
        this.cache,
        timing,
        (inputs) => {
          probes = inputs;
        },
      );
      if (!prepared.ok) return prepared;
      sourceTexts = new Map(prepared.sources);
      if (prepared.warnings !== undefined && prepared.warnings.length > 0) {
        sink.warnings = prepared.warnings;
        sink.sources = sourceTexts;
      }
      if (prepared.islands !== undefined) sink.islands = prepared.islands;
      mkdirSync(dirname(output), { recursive: true });
      stage = mkdtempSync(join(dirname(output), ".scriptc-native-"));
      const stagedOutput = join(stage, basename(output));
      if (outputKind === "ir") {
        writeTextPartsSync(stagedOutput, prepared.ir!);
        renameSync(stagedOutput, output);
        return { ok: true, artifact: { kind: "ir", path: output } };
      }
      const { llvm, features } = prepared;
      // The runtime pack's selection belongs to the link, not to the program:
      // a static executable needs the os unit's /etc/passwd build
      // (SCR_STATIC_PASSWD), and the executable cache keys the selection, so
      // the static link names it here as the link plan does for the
      // JavaScript compiler.
      const linkFeatures =
        options.staticLink === true ? { ...features, staticLink: true } : features;
      // Node-API addon loading needs the dynamic loader and a glibc ABI.
      if (linkFeatures.napi === true && options.staticLink === true)
        throw new NativeCodegenError(
          "SC3002",
          "--static cannot load Node-API addons: a static executable has no dynamic loader; build without --static",
        );
      if (linkFeatures.napi === true && target.name.endsWith("-musl"))
        throw new NativeCodegenError(
          "SC3002",
          `Node-API addon loading is not supported on ${target.name}: prebuilt .node files are linked against glibc; build for the host's glibc target instead`,
        );
      if (linkFeatures.napi === true && target.objectFormat === "wasm")
        throw new NativeCodegenError(
          "SC3002",
          `Node-API addon loading is not supported on ${target.name}: a .node addon is a host shared object and wasm has no dynamic loader; build for the host's native target instead`,
        );
      // The executable and object caches key the same LLVM text.
      let llvmDigest: string | undefined;
      const digestLlvm = (): string => (llvmDigest ??= prepared.llvmDigest ?? partsDigest(llvm));
      const inputDirectory = join(stage, "input");
      mkdirSync(inputDirectory);
      const llvmInput = outputKind === "llvm" ? stagedOutput : join(inputDirectory, "program.ll");
      // In slices: the module text is never encoded whole.
      writeTextPartsSync(llvmInput, llvm);
      timing("llvm-write");
      if (outputKind === "llvm") {
        renameSync(stagedOutput, output);
        return { ok: true, artifact: { kind: "llvm", path: output } };
      }
      const object =
        outputKind === "exe"
          ? join(inputDirectory, "program" + target.outputSuffixes.obj)
          : stagedOutput;
      let executablePack: NativeRuntimeSelection | null = null;
      const selectPack = (): NativeRuntimeSelection =>
        (executablePack ??= selectNativeRuntimePack(
          toolchain.runtimePackRoot,
          target,
          toolchain.compilerVersion,
          linkFeatures,
          optimization,
          "executable",
          this.runtimePackStore(),
        ));
      // Whether this build links with the helper's lld instead of a compiler
      // driver. `auto` is the default and prefers the helper's lld for every
      // link the runtime pack can serve, so no driver is spawned; a link the
      // pack cannot serve keeps the driver. `1` forces it and `0` turns it
      // off, and a caller-selected driver stays selected under `auto`.
      const bundledMode = bundledLinkerMode(process.env);
      if (bundledMode === null)
        throw new NativeCodegenError("SC3002", "SCRIPTC_BUNDLED_LINKER must be auto, 1 or 0");
      const explicitLinker = process.env["SCRIPTC_LINKER"];
      // The helper's lld is the default on Linux and macOS. Elsewhere an
      // automatic link keeps the driver it already used when one is
      // installed, and links with the helper only without one.
      const preferBundled =
        target.platform === "darwin" ||
        target.platform === "linux" ||
        resolveCommandFile(toolchain.linker) === null;
      const wantBundled =
        outputKind === "exe" &&
        (bundledMode === "force" ||
          (bundledMode === "auto" && explicitLinker === undefined && preferBundled));
      let bundled = false;
      if (wantBundled) {
        const selection = selectPack();
        const sysroot = selection.selected.sysroot;
        let refusal =
          sysroot === undefined
            ? `the ${target.name} runtime pack has no sysroot`
            : bundledLinkRefusal({
                target,
                sysroot,
                inputs: [],
                output: stagedOutput,
                optimization,
                strip: options.strip ?? false,
                staticLink: options.staticLink ?? false,
                hugeText: false,
                sanitize: options.sanitize ?? false,
                profileGenerate: profile?.generate !== undefined,
                systemLibraries: ffi?.systemLibraries ?? [],
                frameworks: ffi?.frameworks ?? [],
              });
        if (
          refusal === null &&
          !nativeHelperLinks({
            executable: toolchain.helperExecutable,
            compilerVersion: toolchain.compilerVersion,
            target,
            helper: toolchain.helper,
            packageRoot: toolchain.helperPackageRoot,
            server: this.codegenServer,
          })
        )
          refusal =
            "the LLVM helper in this installation has no in-process linker; reinstall scriptc";
        const decision = useBundledLinker({
          env: process.env,
          driverFound: resolveCommandFile(toolchain.linker) !== null,
          refusal,
        });
        if (decision.error !== null) throw new NativeCodegenError("SC3002", decision.error);
        bundled = decision.bundled;
      }
      const executableCache =
        outputKind === "exe"
          ? openNativeExecutableCache(
              this.cache,
              toolchain,
              // The same count emitProgramObject derives from the staged LLVM.
              nativeProgramPartitions(statSync(llvmInput).size, optimization === "dev"),
              digestLlvm,
              options,
              ffi,
              {
                root: toolchain.runtimePackRoot,
                features: linkFeatures,
                flavor: optimization,
                select: selectPack,
              },
              bundled,
            )
          : null;
      // An unchanged rebuild keeps the executable the last build left.
      const kept = executableCache?.keep(output) ?? false;
      const restored = kept || (executableCache?.restore(stagedOutput) ?? false);
      timing(restored ? "executable-cache-hit" : "executable-cache-miss");
      // The executable cache leaves out --profile-use builds, so this is set
      // whenever the build has a profile to report.
      let profileMatch: NativeProfileMatch | undefined;
      let wasiAdapterPath: string | null = null;
      if (!restored) {
        // A missing or invalid runtime pack fails before code generation.
        if (outputKind === "exe") selectPack();
        // A bundled link runs in the helper call that emits the program
        // objects, so the runtime pack is staged and the link line built
        // before emission. The page-size decision needs the objects, so this
        // first link assumes none and the code below relinks when the emitted
        // program is large enough for huge pages.
        let earlyRuntime: NativeRuntimePack | null = null;
        let earlyPlan: ReturnType<typeof executableLinkInputs> | null = null;
        let earlyBundled: BundledLinkPlan | null = null;
        if (outputKind === "exe" && bundled && !options.sanitize) {
          const pack = selectPack();
          earlyRuntime = stageNativeRuntimeSelection(
            pack,
            join(stage, "runtime"),
            this.runtimePackStore(),
          );
          timing("runtime-stage");
          const sysroot = earlyRuntime.sysroot;
          if (sysroot === undefined)
            throw new NativeCodegenError("SC3002", "the runtime pack has no sysroot");
          const partitions = nativeProgramPartitions(
            statSync(llvmInput).size,
            optimization === "dev",
          );
          const predicted = nativePartitionPaths(object, partitions);
          earlyPlan = executableLinkInputs({
            target,
            programObject: predicted[0] ?? object,
            programPartitions: predicted.slice(1),
            ffiLibraries: ffi?.libraries ?? [],
            ffiSystemLibraries: ffi?.systemLibraries ?? [],
            ffiFrameworks: ffi?.frameworks ?? [],
            runtimeObjects: earlyRuntime.runtimeObjects,
            runtimeArchives: earlyRuntime.archives,
            runtimeSystemLibraries: earlyRuntime.systemLibraries,
            optimization,
            strip: options.strip ?? false,
            staticLink: options.staticLink ?? false,
            ...(options.windowsSubsystem === undefined
              ? {}
              : { windowsSubsystem: options.windowsSubsystem }),
            ...(profile?.generate === undefined ? {} : { profileGenerate: true }),
            ...(nativeProfileLayout(profile) ? { profileLayout: true } : {}),
          });
          earlyBundled = bundledLinkPlan({
            target,
            sysroot,
            inputs: earlyPlan.inputs,
            output: stagedOutput,
            optimization,
            strip: options.strip ?? false,
            staticLink: options.staticLink ?? false,
            hugeText: false,
            profileLayout: nativeProfileLayout(profile),
            sanitize: false,
            profileGenerate: profile?.generate !== undefined,
            systemLibraries: earlyPlan.systemLibraries,
            frameworks: ffi?.frameworks ?? [],
            ...(linkFeatures.napi === true ? { napi: true } : {}),
            ...(options.windowsSubsystem === undefined
              ? {}
              : { windowsSubsystem: options.windowsSubsystem }),
          });
        }
        let programObjects = [object];
        let fusedLinked = false;
        if (options.sanitize) {
          programObjects = await this.sanitizedProgramObjects(
            llvmInput,
            object,
            optimization,
            stage,
          );
        } else if (outputKind === "exe") {
          const objects = this.emitProgramObject(
            llvmInput,
            object,
            entry,
            optimization,
            stage,
            false,
            profile,
            digestLlvm,
            earlyBundled === null
              ? undefined
              : { flavor: earlyBundled.flavor, args: earlyBundled.args },
          );
          programObjects = objects.paths;
          profileMatch = objects.profileMatch;
          fusedLinked = objects.linked === true;
        } else
          this.emitObject(
            llvmInput,
            object,
            entry,
            optimization,
            outputKind === "asm" ? "asm" : "obj",
          );
        timing("native-object");
        if (outputKind === "asm" || outputKind === "obj") {
          const pack =
            outputKind === "obj" && options.nativeLinkInfo
              ? selectNativeRuntimePack(
                  toolchain.runtimePackRoot,
                  target,
                  toolchain.compilerVersion,
                  linkFeatures,
                  optimization,
                  "executable",
                  this.runtimePackStore(),
                )
              : null;
          if (pack !== null)
            stageNativeRuntimeSelection(pack, join(stage, "runtime"), this.runtimePackStore());
          const info =
            pack === null
              ? undefined
              : formatNativeLinkInfo(
                  { programObject: output, target, ffi },
                  toolchain.compilerVersion,
                  {
                    root: pack.root,
                    manifest: runtimePackManifest(pack),
                    selected: pack.selected,
                    flavor: pack.flavor,
                  },
                );
          renameSync(stagedOutput, output);
          return {
            ok: true,
            artifact: {
              kind: outputKind,
              path: output,
              ...(info === undefined ? {} : { nativeLinkInfo: info }),
            },
          };
        }
        const pack = earlyRuntime === null ? selectPack() : null;
        const runtime =
          earlyRuntime ??
          (options.sanitize
            ? buildSanitizedRuntime(
                toolchain,
                pack!,
                join(stage, "runtime"),
                "executable",
                this.cache,
              )
            : stageNativeRuntimeSelection(pack!, join(stage, "runtime"), this.runtimePackStore()));
        if (earlyRuntime === null) timing("runtime-stage");
        const plan =
          earlyPlan ??
          executableLinkInputs({
            target,
            programObject: programObjects[0] ?? object,
            programPartitions: programObjects.slice(1),
            ffiLibraries: ffi?.libraries ?? [],
            ffiSystemLibraries: ffi?.systemLibraries ?? [],
            ffiFrameworks: ffi?.frameworks ?? [],
            runtimeObjects: runtime.runtimeObjects,
            runtimeArchives: runtime.archives,
            runtimeSystemLibraries: runtime.systemLibraries,
            optimization,
            strip: options.strip ?? false,
            staticLink: options.staticLink ?? false,
            ...(linkFeatures.napi === true ? { napi: true } : {}),
            ...(options.windowsSubsystem === undefined
              ? {}
              : { windowsSubsystem: options.windowsSubsystem }),
            ...(profile?.generate === undefined ? {} : { profileGenerate: true }),
            ...(nativeProfileLayout(profile) ? { profileLayout: true } : {}),
          });
        // A helper that carries lld's ELF driver links in this process: the
        // driver supplies the job for the helper and never runs a linker
        // itself. The feature is absent unless the helper was built with it.
        const embedded =
          !options.sanitize &&
          target.platform === "linux" &&
          process.env["SCRIPTC_LINKER"] === undefined &&
          helperReportsEmbeddedLld(toolchain, target, this.codegenServer);
        // Linux links with lld when the driver finds it.
        const lld = options.sanitize
          ? []
          : lldLinkerArgs(target.platform, toolchain.linker, process.env, toolchain.lld);
        const lldArgs = embedded
          ? ["-fuse-ld=lld", `--ld-path=${toolchain.helperExecutable}`]
          : lld;
        const hugeText =
          !options.sanitize && hugeTextProgram(target, [object, ...programObjects.slice(1)]);
        const zig = process.env["SCRIPTC_LINKER"] === undefined && target.defaultLinker === "zig";
        const linkMap = join(stage, "link.map");
        const mapArgs = staticLinkMapArgs(target, options.staticLink === true, linkMap);
        const linkArgsWith = (withLld: boolean): string[] => [
          ...(options.sanitize ? [SANITIZER_FLAG] : toolchain.linkerArgs),
          ...(withLld ? lldArgs : []),
          ...hugeTextLinkerArgs(hugeText, (withLld && lldArgs.length !== 0) || zig),
          ...plan.driverFlags,
          ...mapArgs,
          ...(withLld ? plan.inputs : inputsWithoutLld(target, plan.inputs)),
          ...systemLibraryLinkerArgs(target, plan.systemLibraries),
          "-o",
          stagedOutput,
        ];
        const linkArgs = linkArgsWith(embedded || lld.length !== 0);
        // Host Linux links with lld run the linker job the driver would. The
        // job depends only on the driver and its environment, so the
        // compiler-level store keeps it across builds.
        const jobs = LinkerJobs.open(
          this.state ?? this.cache,
          toolchain,
          lldArgs,
          options.sanitize ?? false,
          embedded ? { helper: toolchain.helperExecutable } : undefined,
        );
        const job = jobs?.link(
          [...plan.inputs, stagedOutput, ...(mapArgs.length === 0 ? [] : [linkMap])],
          stage,
        );
        let cacheable = false;
        if (bundled) {
          const sysroot = runtime.sysroot;
          if (sysroot === undefined)
            throw new NativeCodegenError("SC3002", "the runtime pack has no sysroot");
          // The helper call that emitted the objects already linked them
          // unless this program needs the huge-page layout, which is known
          // only after emission.
          const bundledPlan =
            earlyBundled !== null && !hugeText
              ? earlyBundled
              : bundledLinkPlan({
                  target,
                  sysroot,
                  inputs: plan.inputs,
                  output: stagedOutput,
                  optimization,
                  strip: options.strip ?? false,
                  staticLink: options.staticLink ?? false,
                  hugeText,
                  profileLayout: nativeProfileLayout(profile),
                  sanitize: options.sanitize ?? false,
                  profileGenerate: profile?.generate !== undefined,
                  systemLibraries: plan.systemLibraries,
                  frameworks: ffi?.frameworks ?? [],
                  ...(linkFeatures.napi === true ? { napi: true } : {}),
                  ...(options.windowsSubsystem === undefined
                    ? {}
                    : { windowsSubsystem: options.windowsSubsystem }),
                });
          cacheable = executableCache?.recordBundled() ?? false;
          if (!fusedLinked || hugeText) {
            // The fused link laid the program out for ordinary pages; a
            // huge-text program is linked again with that layout.
            if (fusedLinked) rmSync(stagedOutput, { force: true });
            runNativeHelperLink(
              {
                executable: toolchain.helperExecutable,
                compilerVersion: toolchain.compilerVersion,
                target,
                helper: toolchain.helper,
                packageRoot: toolchain.helperPackageRoot,
                server: this.codegenServer,
              },
              [bundledPlan.flavor, "--", ...bundledPlan.args],
            );
          }
        } else {
          cacheable = executableCache?.trace(linkArgs, stage, job) ?? false;
          timing("link-inputs");
          // A successful dependency trace already produced this executable.
          // Keep its verified output instead of asking the linker to repeat it.
          if (!cacheable && (job?.run(linkArgs, true) ?? null) === null) {
            const driver = options.sanitize ? sanitizerDriver(toolchain) : toolchain.linker;
            try {
              if (embedded) {
                const traced = traceLinkerJob(driver, linkArgs);
                const attempt =
                  traced === null ? null : runEmbeddedLink(toolchain.helperExecutable, traced);
                if (attempt === null || attempt.status !== 0) {
                  process.stderr.write(
                    lldFallbackWarning(
                      `embedded ld.lld failed (${lldFailureLine(
                        attempt?.output ?? "the driver produced no link job",
                      )})`,
                    ),
                  );
                  runNativeTool(driver, linkArgsWith(false));
                }
              } else {
                try {
                  runNativeTool(driver, linkArgs);
                } catch (error) {
                  // A failed link with lld runs again with the driver's default
                  // linker, whose error (if any) is the one reported.
                  if (lld.length === 0) throw error;
                  process.stderr.write(
                    lldFallbackWarning(
                      `ld.lld failed (${lldFailureLine(error instanceof Error ? error.message : String(error))})`,
                    ),
                  );
                  runNativeTool(driver, linkArgsWith(false));
                }
              }
            } catch (error) {
              const note = staticLinkFailureNote(target, options.staticLink === true);
              if (note === "") throw error;
              throw new Error(`${error instanceof Error ? error.message : String(error)}${note}`);
            }
          }
        }
        timing("native-link");
        requireNativeArtifact(stagedOutput);
        if (hugeText) rewriteHugeTextExecutable(stagedOutput);
        if (mapArgs.length !== 0) {
          const refusal = staticExecutableRefusal(target, true, readFileSync(linkMap, "utf8"));
          if (refusal !== null) throw new NativeCodegenError("SC3002", refusal);
        }
        if (target.wasmComponent === true) {
          // An early plan skipped the pack selection; the component wrap is the only
          // consumer left that needs it, so select it here.
          const wrapPack = pack ?? selectPack();
          wasiAdapterPath = wrapNativeWasiComponent({
            packRoot: wrapPack.root,
            packageName: runtimePackManifest(wrapPack).package,
            kind: "command",
            modulePath: stagedOutput,
          }).path;
        }
        // A host without the Command Line Tools still links; a development
        // build then simply has no .dSYM.
        if (
          target.platform === "darwin" &&
          optimization === "dev" &&
          !options.strip &&
          resolveCommandFile(toolchain.dsymutil) !== null
        ) {
          runNativeTool(toolchain.dsymutil, [stagedOutput, "-o", stagedOutput + ".dSYM"]);
        }
        if (cacheable) executableCache?.publish(stagedOutput);
      }
      if (
        target.platform === "darwin" &&
        optimization === "dev" &&
        !options.strip &&
        existsSync(stagedOutput + ".dSYM")
      ) {
        rmSync(output + ".dSYM", { recursive: true, force: true });
        renameSync(stagedOutput + ".dSYM", output + ".dSYM");
      }
      mkdirSync(options.outDir, { recursive: true });
      writeTextPartsSync(llvmPath, llvm);
      let irPath: string | undefined;
      if (options.emitIr) {
        irPath = join(options.outDir, `${stem}.ir.json`);
        writeTextPartsSync(irPath, prepared.ir!);
      }
      if (!kept) {
        renameSync(stagedOutput, output);
        executableCache?.recordOutput(output);
      }
      // The ICU data file is a RUN-time input: it goes beside the executable,
      // on the cache-hit path too (the restored binary loads it all the
      // same). Nothing else selects a data artifact, so the pack is asked
      // only for Intl programs.
      if (features.intl === true) installNativeRuntimeData(selectPack(), output);
      if (target.platform === "darwin" && (optimization !== "dev" || options.strip))
        rmSync(output + ".dSYM", { recursive: true, force: true });
      // A build that found divergence warnings lowers again (their sources
      // are not part of the record), so it records nothing. Neither does a
      // program that calls into Node: its libnode pack is not an input the
      // record observes (the frontend cache entry checks it, prepare.ts).
      if (
        unchangedKey !== null &&
        probes !== null &&
        sink.warnings.length === 0 &&
        features.nodeIsland !== true
      ) {
        // The pack's artifacts are this executable's link inputs and run-time
        // data; a pack edited in place changes them, and only their
        // identities tell.
        const pack = selectPack();
        const beside = [
          ...(features.intl === true
            ? (pack.selected.data ?? []).map((artifact) =>
                join(dirname(output), basename(artifact.path)),
              )
            : []),
          // Darwin keeps a dev build's debug information beside the executable.
          ...(target.platform === "darwin" && optimization === "dev" && options.strip !== true
            ? [output + ".dSYM"]
            : []),
        ];
        recordUnchangedBuild(this.cache, unchangedKey, exclusions, {
          probes,
          output,
          translationUnitPath: llvmPath,
          irPath: irPath ?? null,
          beside,
          packInputs: [
            ...[
              ...pack.selected.runtime,
              ...pack.selected.archives,
              ...(features.intl === true ? (pack.selected.data ?? []) : []),
            ].map((artifact) => join(pack.root, artifact.path)),
            ...(target.wasmComponent === true
              ? [
                  join(pack.root, WASI_ADAPTER_MANIFEST),
                  wasiAdapterPath ??
                    selectNativeWasiComponentAdapter(
                      pack.root,
                      runtimePackManifest(pack).package,
                      "command",
                    ).path,
                ]
              : []),
          ],
          ...(profileMatch === undefined ? {} : { profileMatch }),
        });
      }
      return {
        ok: true,
        artifact: {
          kind: "exe",
          path: output,
          translationUnitPath: llvmPath,
          backend: "llvm",
          ...(profileMatch === undefined ? {} : { profileMatch }),
        },
        binaryPath: output,
        llvmPath,
        backend: "llvm",
        ...(irPath === undefined ? {} : { irPath }),
      };
    } catch (error) {
      // Keep subclass reads at the catch boundary, where the thrown object
      // retains its class identity and source location.
      if (error instanceof LlvmUnsupportedError)
        return { ok: false, diagnostics: llvmRefusalDiags(error, entry), sourceTexts };
      if (error instanceof NativeCodegenError)
        return {
          ok: false,
          diagnostics: [nativeCodegenDiag(error.diagnosticCode, error.message, entry)],
          sourceTexts,
        };
      if (error instanceof RuntimePackError)
        return {
          ok: false,
          diagnostics: [
            nativeCodegenDiag(
              error.code === "unsupported" ? "SC3002" : "SC3003",
              error.message,
              entry,
              error.hint,
            ),
          ],
          sourceTexts,
        };
      return failure(error, entry, sourceTexts);
    } finally {
      if (stage !== null) removeStagingDir(stage);
      this.cache?.prune();
      timing("complete");
    }
  }

  compileLibrary(options: CompileLibraryOptions): CompileLibraryResult {
    const timing = compilationTiming();
    clearFenceEvalCaches();
    const toolchain = this.toolchain;
    let sourceTexts = new Map<string, string>();
    let stage: string | null = null;
    let finishCacheWrite: (() => void) | null = null;
    try {
      const loaded = loadLibraryProfile(resolve(options.profilePath));
      if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics, sourceTexts };
      const profile = loaded.profile;
      const wasm = toolchain.target.platform === "wasi";
      if (wasm) {
        const refusal = libraryWasmRefusal(profile, options.sanitize ?? false);
        if (refusal !== null) return { ok: false, diagnostics: [refusal], sourceTexts };
      }
      if (options.sanitize) sanitizerDriver(toolchain);
      const stem = basename(profile.entry).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
      const archivePath = resolve(
        options.outPath ?? join(options.outDir, `${stem}${wasm ? ".wasm" : ".lib.a"}`),
      );
      const llvmPath = join(options.outDir, `${stem}.lib.ll`);
      const preparation = prepareNativeLibrary(
        profile,
        options,
        archivePath,
        toolchain,
        this.frontend,
        this.cache,
        timing,
      );
      if (!preparation.ok) return preparation;
      const prepared = preparation.input;
      sourceTexts = new Map(prepared.sources);
      if (archivePath === profile.entry)
        throw new Error("output path must differ from the entry source");
      mkdirSync(dirname(archivePath), { recursive: true });
      mkdirSync(options.outDir, { recursive: true });
      stage = mkdtempSync(join(dirname(archivePath), ".scriptc-library-"));
      const llvm = prepared.llvm;
      const llvmInput = join(stage, "program.ll");
      // In slices: the module text is never encoded whole.
      writeTextPartsSync(llvmInput, llvm);
      timing("llvm-write");
      const features = prepared.features;
      const pack = selectNativeRuntimePack(
        toolchain.runtimePackRoot,
        toolchain.target,
        toolchain.compilerVersion,
        features,
        profile.optimization,
        profile.instancePerThread ? "library-thread" : "library",
        this.runtimePackStore(),
      );
      const runtime = options.sanitize
        ? buildSanitizedRuntime(
            toolchain,
            pack,
            join(stage, "runtime"),
            profile.instancePerThread ? "library-thread" : "library",
            this.cache,
          )
        : stageNativeRuntimeSelection(pack, join(stage, "runtime"), this.runtimePackStore());
      timing("runtime-stage");
      // The frontend cache entry writes in a forked process while the
      // objects compile; the wait for it happens before the build returns.
      finishCacheWrite = deferredFrontendCacheWrite(preparation.publish);
      const stagedArchive = join(stage, wasm ? "output.wasm" : "output.a");
      const localizeSymbols = libraryLocalizeSymbols(profile);
      const program = join(stage, "program" + toolchain.target.outputSuffixes.obj);
      if (options.sanitize) {
        runNativeTool(sanitizerDriver(toolchain), [
          ...sanitizerFlags(toolchain, profile.optimization),
          "-c",
          llvmInput,
          "-o",
          program,
        ]);
        requireNativeArtifact(program);
      } else
        this.emitProgramObject(
          llvmInput,
          program,
          profile.entry,
          profile.optimization,
          stage,
          true,
        );
      timing("native-object");
      if (wasm) {
        linkNativeWasmLibrary({
          toolchain,
          programObject: program,
          outputPath: stagedArchive,
          runtime,
          optimization: profile.optimization,
          exports: libraryWasmExports(profile),
        });
      } else {
        archiveNativeLibrary({
          toolchain,
          programObject: program,
          outputPath: stagedArchive,
          stage,
          runtime,
          ...(localizeSymbols === undefined ? {} : { localizeSymbols }),
        });
      }
      timing("native-archive");
      // The helper's staged IR is the text beside the archive: move it
      // rather than write the same text a second time. A build whose paths
      // are on different filesystems writes it as before.
      rmSync(llvmPath, { force: true });
      try {
        renameSync(llvmInput, llvmPath);
      } catch {
        writeTextPartsSync(llvmPath, llvm);
      }
      let irPath: string | undefined;
      if (options.emitIr) {
        irPath = join(options.outDir, `${stem}.lib.ir.json`);
        writeTextPartsSync(irPath, prepared.ir!);
      }
      let sidecarPath: string | undefined;
      if (prepared.sidecarJson !== null) {
        sidecarPath =
          profile.sidecar!.path === null
            ? `${archivePath}.contract.json`
            : resolve(dirname(archivePath), profile.sidecar!.path);
        writeFileSync(sidecarPath, prepared.sidecarJson);
      }
      renameSync(stagedArchive, archivePath);
      return {
        ok: true,
        archivePath,
        llvmPath,
        backend: "llvm",
        ...(irPath === undefined ? {} : { irPath }),
        ...(sidecarPath === undefined ? {} : { sidecarPath }),
      };
    } catch (error) {
      // Keep subclass reads at the catch boundary, where the thrown object
      // retains its class identity and source location.
      if (error instanceof LlvmUnsupportedError)
        return {
          ok: false,
          diagnostics: llvmRefusalDiags(error, options.profilePath),
          sourceTexts,
        };
      if (error instanceof NativeCodegenError)
        return {
          ok: false,
          diagnostics: [
            nativeCodegenDiag(error.diagnosticCode, error.message, options.profilePath),
          ],
          sourceTexts,
        };
      if (error instanceof RuntimePackError)
        return {
          ok: false,
          diagnostics: [
            nativeCodegenDiag(
              error.code === "unsupported" ? "SC3002" : "SC3003",
              error.message,
              options.profilePath,
              error.hint,
            ),
          ],
          sourceTexts,
        };
      return failure(error, options.profilePath, sourceTexts);
    } finally {
      if (finishCacheWrite !== null) finishCacheWrite();
      if (stage !== null) removeStagingDir(stage);
      this.cache?.prune();
      timing("complete");
    }
  }
}
