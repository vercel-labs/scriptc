import type { TypePatchCommandRequest } from "../frontend/type-patches/command.js";
import type { CompileRequestOptions, CoverageMode } from "../compile-types.js";
import { prepareIrBuild, type IrBuildOptions } from "../ir/external-build.js";
import type { DiagnosticCode } from "../diagnostics/codes.js";
import { rmSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isExactExternalTypeSpecifier } from "../frontend/program.js";
import { renderDiagnostics } from "../diagnostics/render.js";
import {
  COVERAGE_FAIL_ON,
  coverageEnvelope,
  coveragePasses,
  renderCoverage,
  renderExplainDynamic,
  renderExplainIsland,
  type CoverageFailOn,
} from "../coverage/report.js";
import {
  NODE_ISLANDS_MODES,
  type NodeIslandOptions,
  type NodeIslandsMode,
} from "../node-islands/policy.js";
import { TIER_MODES, type TierMode } from "../frontend/tier-analysis.js";
import { buildEnvelope } from "../diagnostics/envelope.js";
import { buildWarnings, renderBuildWarnings } from "../diagnostics/build-warnings.js";
import { strictErrors, strictIslandError } from "../diagnostics/strict.js";
import { readProjectConfig } from "../project-config.js";
import { isNativeOptimization } from "../backend/optimization.js";
import { renderNativeProfileMatch } from "../backend/native-profile.js";
import {
  hostTargetCpu,
  isTargetCpuOption,
  TARGET_CPU_OPTIONS,
  targetCpuField,
  type TargetCpu,
} from "../backend/target-cpu.js";
import { setProvenanceSources } from "../frontend/provenance-registry.js";
import { isLoweredDependency, LOWERED_DEPENDENCIES } from "../executable/lowered.js";
import type { CliHost, NativeCacheWarmProfile } from "./host.js";
import { resolveOutputOptions } from "./output-options.js";
import { selectOutputPaths } from "./paths.js";
import { serveMcp } from "./mcp.js";
import { CLI_OPTIONS, firstUnacceptedOption, USAGE } from "./usage.js";
import type { Defines } from "../frontend/defines.js";

/* The exit discipline: NEVER process.exit() after writing output. stdout/
 * stderr to a PIPE are async streams — process.exit() drops whatever libuv
 * hasn't flushed yet, which truncates large diagnostic renders at the pipe
 * buffer (observed: 64KB cut mid-code-frame). Every path sets
 * process.exitCode and returns instead; Node exits naturally once the
 * streams drain. */
class CliExit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
    this.name = "CliExit";
  }
}

function fail(msg: string): never {
  process.stderr.write(msg + "\n");
  throw new CliExit(1);
}

/** `--define` arguments: `process.env.NAME=<JSON string>`. */
function parseDefines(args: readonly string[]): Defines | undefined {
  if (args.length === 0) return undefined;
  const define: Record<string, string> = {};
  for (const arg of args) {
    const at = arg.indexOf("=");
    if (at < 0) fail(`--define=${arg}: expected <name>=<value>`);
    const key = arg.slice(0, at);
    const text = arg.slice(at + 1);
    if (!/^process\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      fail(`--define=${arg}: defining '${key}' is not supported yet (only process.env.NAME)`);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (typeof value !== "string") {
      fail(
        `--define=${arg}: ${key} is a string, so its value must be a JSON string: --define='${key}=${JSON.stringify(text)}'`,
      );
    }
    if (define[key] !== undefined && define[key] !== value) {
      fail(`--define: ${key} is defined twice with different values`);
    }
    define[key] = value;
  }
  return define;
}

/** parseArgs, with its throw turned into the CLI's own one-line error.
 * Unparseable arguments are a USER error — an unknown flag or a missing
 * value used to reach the top level as an uncaught ERR_PARSE_ARGS_* and
 * print a Node stack trace over the user's terminal. */
function parseCli(
  args: string[],
): ReturnType<
  typeof parseArgs<{ options: typeof CLI_OPTIONS; allowPositionals: true; allowNegative: true }>
> {
  // `--explain-dynamic` takes an optional value: alone it lists every unit.
  const normalized = args.map((arg) => (arg === "--explain-dynamic" ? "--explain-dynamic=" : arg));
  try {
    return parseArgs({
      args: normalized,
      options: CLI_OPTIONS,
      allowPositionals: true,
      allowNegative: true,
    });
  } catch (err) {
    // parseArgs appends a paragraph about `--` and positionals to the
    // unknown-option message; the first sentence is the part that names
    // what was wrong, and USAGE below already covers what was meant.
    const raw = err instanceof Error ? err.message : String(err);
    const msg = raw.split("\n")[0]!.split(". ")[0]!;
    fail(`scriptc: ${msg}\n\n${USAGE}`);
  }
}

async function main(args: string[], host: CliHost): Promise<number> {
  const { values, positionals } = parseCli(args);
  const externalTypeArgs = values["external-types"] ?? [];

  if (values.version) {
    process.stdout.write(`${host.version()}\n`);
    return 0;
  }

  if (values.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return values.help ? 0 : 1;
  }

  const [command, inputArg] = positionals;
  if (
    (values["emit-lowered"] !== undefined ||
      values["from-lowered"] !== undefined ||
      (values["from-lowered-accept"] ?? []).length > 0) &&
    (command !== "build" || values.lib)
  ) {
    fail(
      `--emit-lowered, --from-lowered and --from-lowered-accept are options of an executable scriptc build\n\n${USAGE}`,
    );
  }
  const loweredAccept = (values["from-lowered-accept"] ?? [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter((value) => value !== "");
  for (const kind of loweredAccept) {
    if (!isLoweredDependency(kind))
      fail(
        `unknown --from-lowered-accept value "${kind}" (supported: ${LOWERED_DEPENDENCIES.join(", ")})\n\n${USAGE}`,
      );
  }
  if (command === "mcp") {
    if (args.length !== 1) fail(`scriptc mcp takes no arguments\n\n${USAGE}`);
    return serveMcp(host);
  }
  if (command === "cache") {
    if (inputArg !== "warm")
      fail(`unknown cache command "${inputArg ?? ""}" (supported: warm)\n\n${USAGE}`);
    if (
      // The command table says which options `cache warm` takes (cli/usage.ts).
      firstUnacceptedOption("cache-warm", values) !== undefined
    ) {
      fail(
        `scriptc cache warm takes only native optimization/sanitizer options and profile names\n\n${USAGE}`,
      );
    }
    const optimization = values.optimization;
    if (optimization !== undefined && !isNativeOptimization(optimization)) {
      fail(`unknown optimization "${optimization}" (supported: release, dev, speed)\n\n${USAGE}`);
    }
    const profileArgs = positionals.slice(2);
    const knownProfiles = new Set<NativeCacheWarmProfile>(["runtime", "tls"]);
    for (const profile of profileArgs) {
      if (!knownProfiles.has(profile as NativeCacheWarmProfile)) {
        fail(`unknown cache warm profile "${profile}" (supported: runtime, tls)`);
      }
    }
    let result;
    try {
      result = await host.warmNativeCaches({
        ...(optimization === undefined ? {} : { optimization }),
        sanitize: values.sanitize,
        ...(profileArgs.length === 0 ? {} : { profiles: profileArgs as NativeCacheWarmProfile[] }),
      });
    } catch (error) {
      fail(`scriptc: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.stdout.write(`${result.cacheRoot}\n`);
    for (const profile of result.profiles) {
      process.stdout.write(`${profile.profile}\t${Math.round(profile.elapsedMs)}ms\n`);
    }
    return 0;
  }
  if (command === "merge-profiles") {
    const inputs = positionals.slice(1);
    const others = firstUnacceptedOption("merge-profiles", values) !== undefined;
    if (values.out === undefined || inputs.length === 0 || others) {
      fail(
        `scriptc merge-profiles takes -o <out.profdata>, optionally --sparse, and one or more profiles\n\n${USAGE}`,
      );
    }
    const outputPath = resolve(values.out);
    try {
      await host.mergeProfiles(
        outputPath,
        inputs.map((input) => resolve(input)),
        values.sparse,
      );
    } catch (error) {
      fail(`scriptc: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.stdout.write(`${outputPath}\n`);
    return 0;
  }
  if (command === "types") {
    const sub = positionals[1];
    const rest = positionals.slice(2);
    let request: TypePatchCommandRequest;
    if (sub === "patch" && rest.length === 3) {
      request = {
        action: "patch",
        cwd: process.cwd(),
        pkg: rest[0]!,
        selector: rest[1]!,
        type: rest[2]!,
        range: values.range ?? null,
        dryRun: values["dry-run"],
      };
    } else if (
      sub === "list" &&
      rest.length === 0 &&
      values.range === undefined &&
      !values["dry-run"]
    ) {
      request = { action: "list", cwd: process.cwd() };
    } else {
      fail(
        `scriptc types takes "patch <package> <selector> <type>" (with --range or --dry-run) or "list"\n\n${USAGE}`,
      );
    }
    const result = await host.typePatches(request);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    return result.exitCode;
  }
  if (command === "build-ir") {
    if (inputArg === undefined) fail(`scriptc build-ir needs an envelope file\n\n${USAGE}`);
    if (firstUnacceptedOption("build-ir", values) !== undefined)
      fail(
        `scriptc build-ir takes only --out, --emit=exe|obj, --optimization, --strip, --static, --windows-subsystem, --target-cpu, --sanitize, --ffi and --keep-llvm\n\n${USAGE}`,
      );
    if (values.out === undefined) fail(`scriptc build-ir needs -o <out>\n\n${USAGE}`);
    const emit = values.emit ?? "exe";
    if (emit !== "exe" && emit !== "obj")
      fail(`scriptc build-ir --emit takes exe or obj, not ${JSON.stringify(emit)}\n\n${USAGE}`);
    const optimization = values.optimization;
    if (optimization !== undefined && !isNativeOptimization(optimization))
      fail(`unknown optimization "${optimization}" (supported: release, dev, speed)\n\n${USAGE}`);
    const envelopePath = resolve(inputArg);
    let input: Buffer;
    try {
      input = readFileSync(envelopePath);
    } catch (error) {
      fail(
        `scriptc build-ir: cannot read ${envelopePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const windowsSubsystem: "gui" | "console" | undefined =
      values["windows-subsystem"] === undefined
        ? undefined
        : values["windows-subsystem"] === "gui"
          ? "gui"
          : "console";
    let targetCpu: TargetCpu | undefined;
    if (values["target-cpu"] !== undefined) {
      if (!isTargetCpuOption(values["target-cpu"]))
        fail(`unknown --target-cpu "${values["target-cpu"]}"\n\n${USAGE}`);
      targetCpu =
        values["target-cpu"] === "native"
          ? (hostTargetCpu() ??
            fail(`--target-cpu=native: this host's CPU level is not known\n\n${USAGE}`))
          : values["target-cpu"];
    }
    const buildOptions: IrBuildOptions = {
      outPath: resolve(values.out),
      outDir: dirname(resolve(values.out)),
      outputKind: emit,
      entryPath: envelopePath,
      ...(optimization === undefined ? {} : { optimization }),
      sanitize: values.sanitize,
      strip: values.strip,
      staticLink: values.static,
      ...(windowsSubsystem === undefined ? {} : { windowsSubsystem }),
      ...(targetCpu === undefined ? {} : { targetCpu }),
      ...(values.ffi === undefined ? {} : { ffiProfilePath: resolve(values.ffi) }),
    };
    const prepared = prepareIrBuild(input, buildOptions);
    if (!prepared.ok) {
      const color = process.stderr.isTTY ?? false;
      const diagnostics = prepared.diagnostics.map((diagnostic) => ({
        code: diagnostic.code as DiagnosticCode,
        message:
          diagnostic.irPath === undefined
            ? diagnostic.message
            : `${diagnostic.message} (at ${diagnostic.irPath})`,
        loc: {
          file: diagnostic.file ?? envelopePath,
          start: diagnostic.start ?? 0,
          end: diagnostic.end ?? 0,
        },
      }));
      process.stderr.write(renderDiagnostics(diagnostics, new Map(), { color }) + "\n");
      const n = diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      return 1;
    }
    const { module, sourceTexts, digest, entryPath, compileOptions } = prepared.prepared;
    const request: CompileRequestOptions = {
      ...compileOptions,
      outPath: resolve(values.out),
      outDir: dirname(resolve(values.out)),
      outputKind: emit,
      fromModule: { module, sourceTexts, digest },
    };
    let result;
    try {
      result = await host.compile(entryPath, request);
    } catch (error) {
      // The entry never prints a stack trace for a build that failed; a
      // throw here is a compiler defect, reported as one line.
      process.stderr.write(
        `scriptc build-ir: internal error: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    if (!result.ok) {
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(
        renderDiagnostics(result.diagnostics, result.sourceTexts, { color }) + "\n",
      );
      const n = result.diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      return 1;
    }
    if (!values["keep-llvm"] && "llvmPath" in result) rmSync(result.llvmPath, { force: true });
    process.stdout.write(`${result.artifact.path}\n`);
    return 0;
  }
  if (values.range !== undefined || values["dry-run"])
    fail(`--range and --dry-run are scriptc types patch options\n\n${USAGE}`);
  if (values.sparse) fail(`--sparse is a merge-profiles option\n\n${USAGE}`);
  if (command !== "build" && command !== "run" && command !== "coverage") {
    fail(`unknown command "${command}"\n\n${USAGE}`);
  }
  if (values.lib) {
    // LIBRARY mode: the profile names the entry module and pins the
    // emission; the executable lane's mode flags have no meaning here
    // (library artifacts are static-tier only, and there is no fallback
    // concept — bare npm specifiers are static-or-refuse: the npm-static
    // eligibility bar runs automatically, eligible packages compile into
    // the graph, ineligible ones refuse with SC4013).
    if (command !== "build")
      fail(`--lib is a build mode (scriptc build --lib --profile <p.json>)\n\n${USAGE}`);
    const profileArg = values.profile;
    if (!profileArg) fail(`scriptc build --lib needs --profile <profile.json>\n\n${USAGE}`);
    if (inputArg) {
      fail("scriptc build --lib takes no input positional: the profile names the entry module");
    }
    if (firstUnacceptedOption("build-lib", values) !== undefined) {
      fail(
        "scriptc build --lib takes no --backend/--emit/--optimization/--strip/--static/--windows-subsystem/--detached-exit/--large-pages/--stdout-buffering/--exceptions/--target-cpu/--cpu-dispatch/--profile-generate/--profile-use/--npm-static/--define/--ffi/--external-types/--tier/--explain-dynamic: the profile pins the emission and optimization, npm imports are judged automatically, --define and outbound FFI belong to executable builds, external type mappings belong to coverage, and library artifacts are static-tier only",
      );
    }
    if (values.print !== undefined && values.print !== "diagnostics") {
      fail(
        `unknown print kind "${values.print}" for a library build (supported: diagnostics)\n\n${USAGE}`,
      );
    }
    const printDiagnostics = values.print === "diagnostics";
    const profilePath = resolve(profileArg);
    const libOutDir = values.out
      ? dirname(resolve(values.out))
      : join(dirname(profilePath), ".scriptc");
    const result = await host.compileLibrary({
      profilePath,
      outDir: libOutDir,
      ...(values.out ? { outPath: resolve(values.out) } : {}),
      emitIr: values["emit-ir"],
      sanitize: values.sanitize,
      wasmSimd: values["wasm-simd"],
    });
    const color = process.stderr.isTTY ?? false;
    if (!result.ok) {
      if (printDiagnostics) {
        // Keep stdout pure JSON for tooling, as executable builds do. The
        // profile names the invocation; every diagnostic keeps the span of
        // the source file it reports.
        const envelope = buildEnvelope({
          compilerVersion: host.version(),
          entry: profilePath,
          ok: false,
          diagnostics: result.diagnostics,
          sourceTexts: result.sourceTexts,
        });
        process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
        return 1;
      }
      process.stderr.write(
        renderDiagnostics(result.diagnostics, result.sourceTexts, { color }) + "\n",
      );
      const n = result.diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      return 1;
    }
    if (!values["keep-llvm"]) rmSync(result.llvmPath, { force: true });
    const warnings = buildWarnings(result.warnings, {
      dynamicTier: values["dynamic-tier-warning"] !== false,
      copy: values["copy-warning"] !== false,
      keyOrder: values["key-order-warning"] !== false,
    });
    if (printDiagnostics) {
      const envelope = buildEnvelope({
        compilerVersion: host.version(),
        entry: profilePath,
        ok: true,
        artifact: result.archivePath,
        ...(result.sidecarPath === undefined ? {} : { sidecar: result.sidecarPath }),
        diagnostics: [],
        warnings,
        sourceTexts: result.warningTexts,
      });
      process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
      return 0;
    }
    if (warnings.length > 0)
      process.stderr.write(renderBuildWarnings(warnings, result.warningTexts, { color }) + "\n");
    process.stdout.write(`${result.archivePath}\n`);
    // The contract sidecar rides the same invocation when the profile
    // declares one — name it so the embedder's tooling knows where to look.
    if (result.sidecarPath !== undefined) process.stdout.write(`${result.sidecarPath}\n`);
    return 0;
  }
  if (values["emit-ir"] && (command === "build" || command === "run")) {
    process.stderr.write(
      "scriptc: warning: --emit-ir is deprecated; use --emit=ir for IR as the primary output\n",
    );
  }
  if (!inputArg) fail(`missing input file\n\n${USAGE}`);
  const input = resolve(inputArg);
  if (command === "coverage" && values.emit !== undefined) {
    fail(`--emit is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values.strip) {
    fail(`--strip is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values.static) {
    fail(`--static is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["target-cpu"] !== undefined) {
    fail(`--target-cpu is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["cpu-dispatch"] !== undefined) {
    fail(`--cpu-dispatch is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["detached-exit"]) {
    fail(`--detached-exit is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["stdout-buffering"]) {
    fail(`--stdout-buffering is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["large-pages"]) {
    fail(`--large-pages is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values.exceptions !== undefined) {
    fail(`--exceptions is a build/run option\n\n${USAGE}`);
  }
  const exceptions = values.exceptions;
  if (exceptions !== undefined && exceptions !== "common" && exceptions !== "rare") {
    fail(`unknown exception frequency "${exceptions}" (supported: common, rare)\n\n${USAGE}`);
  }
  if (command === "coverage" && values["profile-generate"] !== undefined) {
    fail(`--profile-generate is a build/run option\n\n${USAGE}`);
  }
  if (command === "coverage" && values["profile-use"] !== undefined) {
    fail(`--profile-use is a build/run option\n\n${USAGE}`);
  }
  if (
    values.print !== undefined &&
    values.print !== "native-link-info" &&
    values.print !== "diagnostics"
  ) {
    fail(
      `unknown print kind "${values.print}" (supported: native-link-info, diagnostics)\n\n${USAGE}`,
    );
  }
  const printNativeLinkInfo = values.print === "native-link-info";
  const printDiagnostics = values.print === "diagnostics";
  if (printDiagnostics && command === "run") {
    fail(`--print=diagnostics is a build/coverage option\n\n${USAGE}`);
  }
  const failOnRaw = values["fail-on"];
  if (failOnRaw !== undefined && !(COVERAGE_FAIL_ON as readonly string[]).includes(failOnRaw)) {
    fail(
      `unknown --fail-on value "${failOnRaw}" (supported: ${COVERAGE_FAIL_ON.join(", ")})\n\n${USAGE}`,
    );
  }
  // --no-dynamic-tier-warning leaves out SC6101 (diagnostics/dynamic-tier.ts).
  const dynamicTierWarning = values["dynamic-tier-warning"] !== false;
  if (failOnRaw === "dynamic" && !dynamicTierWarning) {
    fail(`--fail-on=dynamic checks the warning --no-dynamic-tier-warning leaves out\n\n${USAGE}`);
  }
  // --no-copy-warning leaves out SC6001 (frontend/lowering/width-copies.ts).
  const copyWarning = values["copy-warning"] !== false;
  if (failOnRaw === "divergences" && !copyWarning) {
    fail(`--fail-on=divergences checks the warning --no-copy-warning leaves out\n\n${USAGE}`);
  }
  // --no-key-order-warning leaves out SC6014 (frontend/lowering/key-order-witness.ts).
  const keyOrderWarning = values["key-order-warning"] !== false;
  if (failOnRaw === "divergences" && !keyOrderWarning) {
    fail(`--fail-on=divergences checks the warning --no-key-order-warning leaves out\n\n${USAGE}`);
  }
  if (failOnRaw !== undefined && command !== "coverage") {
    fail(`--fail-on is a coverage option (a build already fails on blockers)\n\n${USAGE}`);
  }
  const failOn = failOnRaw as CoverageFailOn | undefined;
  // Strict mode: --strict, or "scriptc": { "strict": true } in the project's
  // package.json. It fails on the findings that measure distance from
  // optimal code, so a flag that hides one of them cannot be combined.
  const strict = values.strict === true || readProjectConfig(input).strict;
  if (strict && !dynamicTierWarning)
    fail(`--strict checks the warning --no-dynamic-tier-warning leaves out\n\n${USAGE}`);
  if (strict && !copyWarning)
    fail(`--strict checks the warning --no-copy-warning leaves out\n\n${USAGE}`);
  const tierRaw = values.tier;
  if (tierRaw !== undefined && !(TIER_MODES as readonly string[]).includes(tierRaw)) {
    fail(`unknown --tier value "${tierRaw}" (supported: ${TIER_MODES.join(", ")})\n\n${USAGE}`);
  }
  const tier = tierRaw as TierMode | undefined;
  const explainDynamic = values["explain-dynamic"];
  if (explainDynamic !== undefined && command !== "coverage") {
    fail(`--explain-dynamic is a coverage option\n\n${USAGE}`);
  }
  const coverageModeRaw = values.coverage;
  if (
    coverageModeRaw !== undefined &&
    coverageModeRaw !== "full" &&
    coverageModeRaw !== "reached"
  ) {
    fail(`unknown --coverage value "${coverageModeRaw}" (supported: full, reached)\n\n${USAGE}`);
  }
  const coverageMode = coverageModeRaw as CoverageMode | undefined;
  if (coverageMode !== undefined && command !== "coverage") {
    fail(`--coverage is a coverage option\n\n${USAGE}`);
  }
  if (coverageMode === "reached" && explainDynamic !== undefined) {
    fail(
      `--coverage=reached cannot be combined with --explain-dynamic: the explanation needs the unreached remainder\n\n${USAGE}`,
    );
  }
  const explainIsland = values["explain-island"];
  if (explainIsland !== undefined && command !== "coverage") {
    fail(`--explain-island is a coverage option\n\n${USAGE}`);
  }
  if (explainIsland === "") fail(`--explain-island needs a package name\n\n${USAGE}`);
  if (values["strict-user-js"] && command !== "coverage") {
    fail(`--strict-user-js is a coverage option\n\n${USAGE}`);
  }
  // The Node island policy's command-line half. Report-only: build and run
  // validate it, coverage reports the islands it would choose.
  const islandMode = values["node-islands"];
  if (islandMode !== undefined && !(NODE_ISLANDS_MODES as readonly string[]).includes(islandMode)) {
    fail(
      `unknown --node-islands value "${islandMode}" (supported: ${NODE_ISLANDS_MODES.join(", ")})\n\n${USAGE}`,
    );
  }
  const listValues = (raw: string[] | undefined): string[] =>
    (raw ?? [])
      .flatMap((v) => v.split(","))
      .map((v) => v.trim())
      .filter((v) => v !== "");
  const islandArgs = listValues(values["node-island"]);
  const nativeArgs = listValues(values.native);
  for (const name of nativeArgs) {
    if (islandArgs.includes(name))
      fail(`--native=${name} and --node-island=${name} contradict each other\n\n${USAGE}`);
  }
  if (values.node === "") fail(`--node needs the path of a node executable\n\n${USAGE}`);
  const nodeIslands: NodeIslandOptions | undefined =
    islandMode === undefined &&
    islandArgs.length === 0 &&
    nativeArgs.length === 0 &&
    values.node === undefined &&
    !values["strict-user-js"]
      ? undefined
      : {
          ...(islandMode !== undefined ? { mode: islandMode as NodeIslandsMode } : {}),
          ...(islandArgs.length > 0 ? { islands: islandArgs } : {}),
          ...(nativeArgs.length > 0 ? { native: nativeArgs } : {}),
          ...(values.node !== undefined ? { node: resolve(values.node) } : {}),
          ...(values["strict-user-js"] ? { strictUserJs: true } : {}),
        };
  if (printNativeLinkInfo && command !== "build") {
    fail(`--print=native-link-info is a build option\n\n${USAGE}`);
  }
  if (printNativeLinkInfo && values.emit !== undefined && values.emit !== "obj") {
    fail(`--print=native-link-info requires --emit=obj\n\n${USAGE}`);
  }
  if (externalTypeArgs.length > 0 && command !== "coverage") {
    fail(`--external-types is a coverage-only option\n\n${USAGE}`);
  }
  const externalTypes: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const mapping of externalTypeArgs) {
    const equals = mapping.indexOf("=");
    if (equals <= 0 || equals === mapping.length - 1) {
      fail(
        `invalid --external-types mapping ${JSON.stringify(mapping)} (expected <specifier=file.d.ts>)`,
      );
    }
    const specifier = mapping.slice(0, equals).trim();
    const declarationArg = mapping.slice(equals + 1).trim();
    if (!isExactExternalTypeSpecifier(specifier)) {
      fail(
        `invalid --external-types specifier ${JSON.stringify(specifier)} (expected an exact bare package specifier)`,
      );
    }
    if (!/\.d\.(?:ts|mts|cts)$/.test(declarationArg)) {
      fail(
        `invalid --external-types declaration ${JSON.stringify(declarationArg)} (expected a .d.ts, .d.mts, or .d.cts file)`,
      );
    }
    if (externalTypes[specifier] !== undefined) {
      fail(`duplicate --external-types mapping for ${JSON.stringify(specifier)}`);
    }
    const declarationPath = resolve(declarationArg);
    try {
      if (!statSync(declarationPath).isFile()) throw new Error("not a file");
    } catch {
      fail(`--external-types declaration does not name a readable file: ${declarationPath}`);
    }
    externalTypes[specifier] = declarationPath;
  }
  const wasmArgs = values.wasm ?? [];
  if (wasmArgs.length > 0 && command !== "coverage") {
    fail(`--wasm is a coverage-only option\n\n${USAGE}`);
  }
  const wasmFiles = wasmArgs.map((file) => resolve(file));
  const ffiProfilePath = values.ffi !== undefined ? resolve(values.ffi) : undefined;
  if (values.backend !== undefined && values.backend !== "llvm") {
    fail(`unknown backend "${values.backend}" (supported: llvm)\n\n${USAGE}`);
  }
  const optimization = values.optimization;
  if (optimization !== undefined && !isNativeOptimization(optimization)) {
    fail(`unknown optimization "${optimization}" (supported: release, dev, speed)\n\n${USAGE}`);
  }
  const windowsSubsystem = values["windows-subsystem"];
  if (
    windowsSubsystem !== undefined &&
    windowsSubsystem !== "console" &&
    windowsSubsystem !== "gui"
  ) {
    fail(`unknown Windows subsystem "${windowsSubsystem}" (supported: console, gui)\n\n${USAGE}`);
  }
  if (windowsSubsystem !== undefined && command === "coverage") {
    fail(`--windows-subsystem is only supported for executable builds\n\n${USAGE}`);
  }
  const targetCpuOption = values["target-cpu"];
  if (targetCpuOption !== undefined && !isTargetCpuOption(targetCpuOption)) {
    fail(
      `unknown target CPU "${targetCpuOption}" (supported: ${TARGET_CPU_OPTIONS.join(", ")})\n\n${USAGE}`,
    );
  }
  let targetCpu: TargetCpu | undefined = targetCpuOption === "native" ? undefined : targetCpuOption;
  if (targetCpuOption === "native") {
    const level = hostTargetCpu();
    if (level === null)
      fail(`--target-cpu=native needs an x86-64 Linux or macOS build host; name a level instead`);
    targetCpu = level;
  }
  const debugMode = values["debug"];
  if (debugMode !== undefined && debugMode !== "full" && debugMode !== "line-tables") {
    fail(`unknown debug info "${debugMode}" (supported: line-tables, full)\n\n${USAGE}`);
  }
  const output =
    command === "coverage"
      ? null
      : resolveOutputOptions(command, {
          ...(values.emit === undefined && !printNativeLinkInfo
            ? {}
            : { emit: values.emit ?? "obj" }),
          emitIr: values["emit-ir"],
          ...(values.backend === undefined ? {} : { backend: values.backend }),
          keepLlvm: values["keep-llvm"],
          sanitize: values.sanitize,
          ...(values.optimization === undefined ? {} : { optimization: values.optimization }),
          strip: values.strip,
          staticLink: values.static,
          detachedExit: values["detached-exit"],
          stdoutBuffering: values["stdout-buffering"],
          largePages: values["large-pages"],
          ...(values["cpu-dispatch"] === undefined ? {} : { cpuDispatch: values["cpu-dispatch"] }),
          wasmSimd: values["wasm-simd"],
          ...(values["profile-generate"] === undefined
            ? {}
            : { profileGenerate: values["profile-generate"] }),
          ...(values["profile-use"] === undefined ? {} : { profileUse: values["profile-use"] }),
          ...(windowsSubsystem === undefined ? {} : { windowsSubsystem }),
          ...(values.ffi === undefined ? {} : { ffi: values.ffi }),
        });
  if (output !== null && !output.ok) fail(`${output.message}\n\n${USAGE}`);
  const backend = output === null ? undefined : output.backend;

  // An option the command does not take is refused by name above. This refuses
  // one that has no check of its own, so a new option is never silently ignored.
  const stray = firstUnacceptedOption(command, values);
  if (stray !== undefined) fail(`--${stray} is not a ${command} option\n\n${USAGE}`);

  // --npm-static: repeatable and comma-splittable; the literal "auto"
  // switches to eligibility-based detection (mixing "auto" with names
  // is rejected — the shapes answer different questions).
  const npmStaticRaw = (values["npm-static"] ?? [])
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v !== "");
  let npmStatic: string[] | "auto" | undefined;
  if (npmStaticRaw.includes("auto")) {
    if (npmStaticRaw.length > 1)
      fail(`--npm-static auto cannot be combined with package names\n\n${USAGE}`);
    npmStatic = "auto";
  } else if (npmStaticRaw.length > 0) {
    npmStatic = npmStaticRaw;
  }
  const define = parseDefines(values.define ?? []);

  // --provenance-sources resolves BEFORE the program loads (tsgo needs the
  // source "paths" at creation): attestations and source trees fetch (or
  // ride the content-addressed cache / the offline manifest), the registry
  // installs, and every fallback prints as a note — never a failure.
  const provenance = values["provenance-sources"]
    ? await host.resolveProvenanceSources(input)
    : null;
  if (provenance !== null) {
    setProvenanceSources(provenance);
    for (const pkg of provenance.packages) {
      process.stderr.write(
        `provenance: ${pkg.name}@${pkg.version} ← ${pkg.repo.replace(/^git\+/, "")} @ ${pkg.commit.slice(0, 12)} (source compiles statically)\n`,
      );
    }
    for (const note of provenance.notes) process.stderr.write(`provenance: ${note}\n`);
  }

  if (command === "coverage") {
    const { coverage, sourceTexts } = await host.analyze(input, {
      ...(npmStatic !== undefined ? { npmStatic } : {}),
      ...(strict ? { strict: true } : {}),
      ...(define !== undefined ? { define } : {}),
      ...(ffiProfilePath !== undefined ? { ffiProfilePath } : {}),
      ...(Object.keys(externalTypes).length > 0 ? { externalTypes } : {}),
      ...(tier !== undefined ? { tier } : {}),
      ...(explainDynamic !== undefined ? { explainDynamic: true } : {}),
      ...(wasmFiles.length > 0 ? { wasm: wasmFiles } : {}),
      ...(nodeIslands !== undefined ? { nodeIslands } : {}),
      ...(coverageMode === "reached" ? { coverage: "reached" as const } : {}),
    });
    if (!dynamicTierWarning) delete coverage.performance;
    if (!copyWarning && coverage.divergences !== undefined)
      coverage.divergences = coverage.divergences.filter((d) => d.code !== "SC6001");
    if (!keyOrderWarning && coverage.divergences !== undefined)
      coverage.divergences = coverage.divergences.filter((d) => d.code !== "SC6014");
    let strictFailed = false;
    if (strict) {
      const islandDiags = [
        ...(coverage.nodeIslands?.islands ?? []).map((island) =>
          strictIslandError(
            island.importedFrom[0] ?? { file: input, start: 0, end: 0 },
            [island.package],
            island.reason,
          ),
        ),
        ...(coverage.nodeIslands?.userModules ?? []).map((module) =>
          strictIslandError(
            { file: module.file, start: 0, end: 0 },
            [module.file],
            `user module, marked by ${module.source}`,
          ),
        ),
      ];
      const promoted = strictErrors(
        [
          ...(coverage.divergences ?? []),
          ...(coverage.performance ?? []),
          ...(coverage.strictDynamic === undefined ? [] : [coverage.strictDynamic]),
          ...islandDiags,
        ],
        sourceTexts,
      );
      if (promoted.length > 0) {
        strictFailed = true;
        const lifted = new Set(promoted.map((d) => `${d.code}\0${d.loc.file}\0${d.loc.start}`));
        coverage.divergences = (coverage.divergences ?? []).filter(
          (d) => !lifted.has(`${d.code}\0${d.loc.file}\0${d.loc.start}`),
        );
        coverage.performance = (coverage.performance ?? []).filter(
          (d) => !lifted.has(`${d.code}\0${d.loc.file}\0${d.loc.start}`),
        );
        coverage.diagnostics = [...coverage.diagnostics, ...promoted];
      }
      // A finding every function of which is allowed stays visible as a
      // warning: strict mode keeps the finding, only the failure goes. It
      // joins the performance notes, never `diagnostics`: a warning must not
      // trip the blocker gates.
      if (coverage.strictDynamic !== undefined && !promoted.some((d) => d.code === "SC6107"))
        coverage.performance = [
          ...(coverage.performance ?? []),
          { ...coverage.strictDynamic, severity: "warning" },
        ];
    }
    if (printDiagnostics) {
      // Keep stdout pure JSON for tooling.
      const envelope = coverageEnvelope(coverage, {
        compilerVersion: host.version(),
        sourceTexts,
        ...(failOn === undefined ? {} : { failOn }),
      });
      process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
    } else {
      const color = process.stdout.isTTY ?? false;
      process.stdout.write(
        renderCoverage(coverage, { color, sourceTexts, root: process.cwd() }) + "\n",
      );
      if (explainIsland !== undefined) {
        process.stdout.write(
          "\n" +
            renderExplainIsland(coverage.nodeIslands, explainIsland, {
              color,
              sourceTexts,
              root: process.cwd(),
            }) +
            "\n",
        );
      }
      if (explainDynamic !== undefined && coverage.tiers !== undefined) {
        process.stdout.write(
          "\n" +
            renderExplainDynamic(coverage.tiers, {
              color,
              sourceTexts,
              root: process.cwd(),
              query: explainDynamic,
            }) +
            "\n",
        );
      }
    }
    return coveragePasses(coverage, failOn) && !strictFailed ? 0 : 1;
  }

  if (output === null || !output.ok) throw new Error("internal output-option state");
  if (windowsSubsystem !== undefined && host.sourceTargetPlatform() !== "win32") {
    fail(`--windows-subsystem requires a Windows executable target\n\n${USAGE}`);
  }
  const { outDir, outPath } = selectOutputPaths(
    input,
    output.cliOutputKind,
    values.out,
    output.cliOutputKind === "exe" ? host.sourceTargetPlatform() : undefined,
  );

  let nativeLinkInfo: object | undefined;
  let diagnosticsEnvelope: object | undefined;
  const build = async (): Promise<string> => {
    const result = await host.compile(input, {
      outPath,
      outDir,
      outputKind: output.outputKind,
      emitIr: output.emitIr,
      sanitize: values.sanitize,
      ...(strict ? { strict: true } : {}),
      ...(backend !== undefined ? { backend } : {}),
      ...(optimization !== undefined ? { optimization } : {}),
      ...(debugMode === undefined ? {} : { debugInfo: debugMode }),
      ...(values.strip ? { strip: true } : {}),
      ...(values.static ? { staticLink: true } : {}),
      ...(windowsSubsystem !== undefined ? { windowsSubsystem } : {}),
      ...(values["detached-exit"] ? { detachedExit: true } : {}),
      ...(values["stdout-buffering"] ? { stdoutBuffering: true } : {}),
      ...(values.libnode !== undefined
        ? {
            libnode:
              values.libnode === "beside" || values.libnode.startsWith("$ORIGIN/")
                ? values.libnode
                : resolve(values.libnode),
          }
        : {}),
      ...(values["large-pages"] ? { largePages: true } : {}),
      ...(exceptions === "rare" ? { exceptions: "rare" as const } : {}),
      ...targetCpuField(targetCpu),
      ...(values["cpu-dispatch"] === undefined ? {} : { cpuDispatch: values["cpu-dispatch"] }),
      wasmSimd: values["wasm-simd"],
      // The instrumented program resolves a relative pattern against its own
      // working directory; resolve it here, where the user wrote it.
      ...(values["profile-generate"] === undefined
        ? {}
        : { profileGenerate: resolve(values["profile-generate"]) }),
      ...(values["profile-use"] === undefined
        ? {}
        : { profileUse: resolve(values["profile-use"]) }),
      ...(npmStatic !== undefined ? { npmStatic } : {}),
      ...(define !== undefined ? { define } : {}),
      ...(nodeIslands !== undefined ? { nodeIslands } : {}),
      ...(values["shape-overlay"] === false ? { shapeOverlay: false } : {}),
      ...(ffiProfilePath !== undefined ? { ffiProfilePath } : {}),
      ...(printNativeLinkInfo ? { nativeLinkInfo: true } : {}),
      ...(tier !== undefined ? { tier } : {}),
      ...(values["emit-lowered"] === undefined
        ? {}
        : { emitLowered: resolve(values["emit-lowered"]) }),
      ...(values["from-lowered"] === undefined
        ? {}
        : { fromLowered: resolve(values["from-lowered"]) }),
      ...(loweredAccept.length === 0 ? {} : { fromLoweredAccept: loweredAccept }),
    });
    if (!result.ok) {
      if (printDiagnostics) {
        const envelope = buildEnvelope({
          compilerVersion: host.version(),
          entry: input,
          ok: false,
          diagnostics: result.diagnostics,
          sourceTexts: result.sourceTexts,
        });
        process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
        throw new CliExit(1);
      }
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(
        renderDiagnostics(result.diagnostics, result.sourceTexts, { color }) + "\n",
      );
      const n = result.diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      throw new CliExit(1);
    }
    const warnings = buildWarnings(result.warnings ?? [], {
      dynamicTier: dynamicTierWarning,
      copy: copyWarning,
      keyOrder: keyOrderWarning,
      ...(strict ? { strict: true } : {}),
    });
    if (strict) {
      const texts = result.sourceTexts ?? new Map<string, string>();
      // The build's own SC8001 notes carry each island's import site, so
      // the allow comment works at the import that makes the island.
      const islands = result.islands;
      const islandDiags =
        islands === undefined ||
        islands.packages.length + islands.modules.length === 0 ||
        warnings.some((warning) => warning.code === "SC8001")
          ? []
          : [
              strictIslandError({ file: input, start: 0, end: 0 }, [
                ...islands.packages,
                ...islands.modules,
              ]),
            ];
      const promoted = strictErrors([...warnings, ...islandDiags], texts);
      if (promoted.length > 0) {
        if (printDiagnostics) {
          const envelope = buildEnvelope({
            compilerVersion: host.version(),
            entry: input,
            ok: false,
            diagnostics: promoted,
            sourceTexts: texts,
          });
          process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
          throw new CliExit(1);
        }
        const color = process.stderr.isTTY ?? false;
        process.stderr.write(
          renderDiagnostics(promoted, texts, { color }) +
            `\n\n${promoted.length} error${promoted.length === 1 ? "" : "s"}: strict mode requires optimal code; fix the findings above or add a // scriptc-allow <code> comment on the line.\n`,
        );
        throw new CliExit(1);
      }
    }
    if (printDiagnostics) {
      diagnosticsEnvelope = buildEnvelope({
        compilerVersion: host.version(),
        entry: input,
        ok: true,
        artifact: result.artifact.path,
        diagnostics: [],
        warnings,
        ...(result.sourceTexts === undefined ? {} : { sourceTexts: result.sourceTexts }),
      });
    } else if (warnings.length > 0 && command === "build") {
      // Divergence warnings never fail a build; they explain where the
      // native program can behave differently from Node. The performance
      // warning names likely-hot functions that use untyped values. `run`
      // keeps stderr for the program's own output.
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(
        renderBuildWarnings(warnings, result.sourceTexts ?? new Map(), { color }) + "\n",
      );
    }
    if (result.artifact.kind === "exe") {
      // How the profile matched the program's functions; `run` keeps stderr
      // for the program's own output.
      const profileUse = values["profile-use"];
      if (
        command === "build" &&
        profileUse !== undefined &&
        result.artifact.profileMatch !== undefined
      )
        process.stderr.write(renderNativeProfileMatch(profileUse, result.artifact.profileMatch));
      if (!values["keep-llvm"]) rmSync(result.artifact.translationUnitPath, { force: true });
    } else if (result.artifact.kind === "obj") {
      nativeLinkInfo = result.artifact.nativeLinkInfo;
    }
    return result.artifact.path;
  };

  const binary = await build();

  if (command === "run") {
    return host.run(binary);
  }

  if (printDiagnostics) {
    process.stdout.write(`${JSON.stringify(diagnosticsEnvelope, null, 2)}\n`);
  } else if (printNativeLinkInfo) {
    if (nativeLinkInfo === undefined) throw new Error("internal native-link-info state");
    // Keep stdout pure JSON for tooling; the ordinary artifact path is in
    // program.object inside the document.
    process.stdout.write(`${JSON.stringify(nativeLinkInfo, null, 2)}\n`);
  } else {
    process.stdout.write(`${binary}\n`);
  }
  return 0;
}

/** Both installed and seed commands use this argument and diagnostic contract. */
export async function runCli(args: string[], host: CliHost): Promise<number> {
  try {
    return await main(args, host);
  } catch (err) {
    if (err instanceof Error && err.name === "CliExit") return Number(err.message.slice(5));
    throw err;
  }
}
