import { chmod, copyFile, mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { deserialize as deserializeV8, serialize as serializeV8 } from "node:v8";
import { gzip, gunzip } from "node:zlib";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import { warningSourceTexts } from "../diagnostics/build-warnings.js";
import { changedWarningTexts } from "../executable/executable-cache.js";
import type { IrModule } from "../ir/ir.js";
import { IR_VERSION } from "../ir/serialize.js";
import {
  frontendInputsSemanticallyMatch,
  frontendInputsStillMatch,
  validFrontendInputSnapshot,
  type FrontendInputSnapshot,
} from "../frontend/input-tracker.js";
import { rebaseSourceLocations, semanticallyEqualSource } from "./semantic-source.js";
import { wasmSimdKeyParts } from "../backend/target-cpu.js";
import { tokenPositionEquivalentSource } from "../frontend/token-equivalence.js";
import { compilerImplementationIdentity } from "./compiler-self-identity.js";
import {
  cacheKey as sharedCacheKey,
  digest,
  frontendOutputExclusions as sharedFrontendOutputExclusions,
  installBytes,
  outputPaths as sharedOutputPaths,
  readCachedFile,
  stampIntegrity as sharedStampIntegrity,
  stampPath as sharedStampPath,
  validNativeFeatures as validSharedNativeFeatures,
} from "./cache-primitives.js";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface CachedLibraryFile {
  name: string;
  digest: string;
}

interface EarlyLibraryCacheStamp {
  version: 3;
  key: string;
  frontend: FrontendInputSnapshot;
  files: {
    translationUnit: CachedLibraryFile;
    ir: CachedLibraryFile | null;
    sidecar: CachedLibraryFile | null;
    semanticIr: CachedLibraryFile | null;
    sources: CachedLibraryFile | null;
  };
  native: {
    backend: "llvm";
    regex: boolean;
    assert: boolean;
    inspect: boolean;
    symbol: boolean;
    bigint: boolean;
    searchParams: boolean;
    emitter: boolean;
    zlib: boolean;
    x509: boolean;
    copying: boolean;
    textDecoderLegacy: boolean;
    bigintBytes: boolean;
  };
  warnings: ScrDiagnostic[];
  /** The texts of warned files that differ from the file on disk
   * (changedWarningTexts); a hit reads the others back. */
  warningSources: Record<string, string>;
  integrity: string;
}

export interface EarlyLibraryNativeFeatures {
  backend: "llvm";
  dynInvoke: boolean;
  /** Buffer.prototype methods on checked-dynamic values (scr_bytes_dyn.c). */
  dynBuffer?: boolean;
  dynTier?: boolean;
  /** A computed read of the global object (scr_global_host_absent.c and
   * the SCR_GLOBAL_HOST_ABSENT build of scr_node_builtin.c). */
  hostAbsentGlobals?: boolean;
  regex: boolean;
  assert: boolean;
  inspect: boolean;
  symbol: boolean;
  bigint: boolean;
  searchParams: boolean;
  emitter: boolean;
  zlib: boolean;
  x509: boolean;
  copying: boolean;
  textDecoderLegacy: boolean;
  bigintBytes: boolean;
  /** Native i64/u64 accessors and formatting (scr_ints.c). Absent (false)
   * otherwise. */
  ints?: boolean;
  /** The kept-source read of a record-to-record conversion
   * (scr_record_source_get.c). Absent (false) otherwise. */
  recordSourceGet?: boolean;
  /** Captured stack frames (scr_traceback.c). */
  tracebacks?: boolean;
  /** Decimal digit forms for float formatting (scr_float_digits.c). */
  floatDigits?: boolean;
  /** The program reads process.features, so the archive carries the flags
   * object (scr_process_features.c). Absent (false) otherwise. */
  processFeatures?: boolean;
  /** A join of an array of strings (scr_arr_join_str.c). Absent (false)
   * otherwise. */
  arrJoinStr?: boolean;
  /** The buffer views registry (scr_js_buffers.c) and the archive's
   * JavaScript object model build of its bytes and json units. */
  mutableBuffers: boolean;
  /** A function's own call/apply/bind and the other inherited members a
   * data property shadows (SCR_FN_MEMBER_PROPS, the scr_json.c and
   * scr_dyn_invoke.c builds). An exported function that defines one runs it
   * inside the archive, so the library selects the same build the
   * executable lane does. */
  fnMemberProps: boolean;
  /** A checked cast of a dynamic value adopts the object it converts instead
   * of copying it (scr_decl_adopt.c). Absent (false) otherwise. */
  declAdopt?: boolean;
  /** An instanceof on an untyped value reads the class's prototype
   * (scr_dyn_class_test.c). Absent (false) otherwise. */
  classTestPrototype?: boolean;
  /** The program uses native util parsing or comparison: the archive
   * carries scr_util.c and, with the symbol unit, scr_util_compare.c.
   * Absent (false) otherwise. */
  parseArgs?: boolean;
  /** Object(primitive) in a JavaScript source builds through
   * scr_js_wrapper.c. Absent (false) otherwise. */
  primitiveWrapper?: boolean;
  /** A program that can create a proxy: the archive carries
   * scr_dyn_proxy_ops.c and its initializer installs the table. Absent
   * (false) otherwise. */
  proxy?: boolean;
  /** assert.ifError's inspection table: the SCR_ASSERT_INSPECT_OPS build of
   * scr_inspect.c, installed by scr_inspect_install() from the initializer. */
  assertIfErrorDyn?: boolean;
  /** Volatile exact-source build identity emitted from the tiny identity TU. */
  buildId?: string;
}

export interface EarlyLibraryCacheOptions {
  profilePath: string;
  profileBytes: Uint8Array;
  entryPath: string;
  outDir: string;
  outPath?: string;
  emitIr: boolean;
  sanitize: boolean;
  target: string;
  compiler: string[];
  /** `false` only for a WASI library built with `--no-wasm-simd`; unset means
   * the module carries its default SIMD128 target feature. */
  wasmSimd?: false;
  /** Host Node runtime whose builtin-module inventory participates in
   * frontend classification. */
  nodeVersion: string;
  implementation: string;
}

export interface EarlyLibraryCacheHit {
  llvmPath: string;
  irPath?: string;
  sidecarPath?: string;
  native: EarlyLibraryNativeFeatures;
  /** The build's warnings, and the texts of the files they point into. */
  warnings: ScrDiagnostic[];
  warningTexts: Map<string, string>;
}

export interface EarlyLibraryCachePublish extends EarlyLibraryCacheHit {
  frontend: FrontendInputSnapshot;
  semantic?: {
    mod: IrModule;
    sources: ReadonlyMap<string, string>;
  };
}

export interface SemanticLibraryCacheHit {
  mod: IrModule;
  translationUnit: string;
  sourceTexts: Map<string, string>;
  previousSources: Map<string, string>;
  frontend: FrontendInputSnapshot;
  sidecarJson: string | null;
  native: EarlyLibraryNativeFeatures;
  warnings: ScrDiagnostic[];
  warningTexts: Map<string, string>;
  changedSources: string[];
}

const BOOLEAN_NATIVE_KEYS = [
  "dynInvoke",
  "regex",
  "assert",
  "inspect",
  "symbol",
  "bigint",
  "searchParams",
  "emitter",
  "zlib",
  "x509",
  "copying",
  "textDecoderLegacy",
  "bigintBytes",
  "mutableBuffers",
  "fnMemberProps",
] as const satisfies readonly (keyof EarlyLibraryNativeFeatures)[];

function validNativeFeatures(value: unknown): value is EarlyLibraryNativeFeatures {
  return validSharedNativeFeatures<EarlyLibraryNativeFeatures>(
    value,
    BOOLEAN_NATIVE_KEYS,
    (native) => native.buildId === undefined || /^[0-9a-f]{16}$/.test(native.buildId),
  );
}

function cacheKey(options: EarlyLibraryCacheOptions): string {
  return sharedCacheKey("early-library-v2", [
    resolve(options.profilePath),
    options.profileBytes,
    resolve(options.entryPath),
    resolve(options.outDir),
    options.outPath === undefined ? "<default>" : resolve(options.outPath),
    options.emitIr ? "emit-ir" : "no-ir",
    options.sanitize ? "sanitize" : "plain",
    options.target,
    options.compiler.join("\x1f"),
    // A `--no-wasm-simd` WASI build emits a different translation unit than
    // the default `+simd128` one, so the toggle belongs in the key.
    ...wasmSimdKeyParts(options.wasmSimd),
    options.nodeVersion,
    options.implementation,
  ]);
}

/**
 * Release versions separate published compilers. A source checkout keeps the
 * package version unchanged while a branch is under test, so the built
 * implementation directory also joins the key. Published packages execute
 * the same `dist` tree and therefore get the same protection from partial or
 * mixed installs without hashing the TypeScript source tree beside it.
 */
export async function libraryFrontendImplementationFingerprint(): Promise<string> {
  return (await compilerImplementationIdentity(false)).digest;
}

function stampPath(root: string, options: EarlyLibraryCacheOptions): string {
  return sharedStampPath(root, "early-lib", cacheKey(options));
}

function stampIntegrity(stamp: Omit<EarlyLibraryCacheStamp, "integrity">): string {
  return sharedStampIntegrity("early-library-stamp-v2", stamp);
}

function outputPaths(options: EarlyLibraryCacheOptions, backend: "llvm") {
  return sharedOutputPaths(options, backend, ".lib");
}

function sidecarOutputPath(options: EarlyLibraryCacheOptions, configured: string | null): string {
  const archivePath = archiveOutputPath(options);
  return configured !== null
    ? resolve(dirname(archivePath), configured)
    : `${archivePath}.contract.json`;
}

function archiveOutputPath(options: EarlyLibraryCacheOptions): string {
  return (
    options.outPath ??
    join(
      options.outDir,
      `${basename(options.entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "")}.lib.a`,
    )
  );
}

function frontendOutputExclusions(
  options: EarlyLibraryCacheOptions,
  backend: "llvm",
  sidecarPath: string | undefined,
): ReturnType<typeof sharedFrontendOutputExclusions> {
  return sharedFrontendOutputExclusions(options, backend, ".lib", [
    archiveOutputPath(options),
    ...(sidecarPath === undefined ? [] : [sidecarPath]),
  ]);
}

export async function readEarlyLibraryCache(
  root: string | null,
  options: EarlyLibraryCacheOptions,
  sidecarConfiguredPath: string | null | undefined,
): Promise<EarlyLibraryCacheHit | null> {
  if (root === null) return null;
  const path = stampPath(root, options);
  try {
    const stamp = JSON.parse(await readFile(path, "utf8")) as EarlyLibraryCacheStamp;
    const { integrity, ...unsigned } = stamp;
    if (
      stamp.version !== 3 ||
      stamp.key !== cacheKey(options) ||
      !validFrontendInputSnapshot(stamp.frontend) ||
      !validNativeFeatures(stamp.native) ||
      !Array.isArray(stamp.warnings) ||
      typeof stamp.warningSources !== "object" ||
      stamp.warningSources === null ||
      stamp.files?.translationUnit?.name !== "program.tu" ||
      !/^[0-9a-f]{64}$/.test(stamp.files.translationUnit.digest) ||
      (stamp.files.ir !== null &&
        (stamp.files.ir?.name !== "program.ir.json" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.ir.digest))) ||
      (stamp.files.sidecar !== null &&
        (stamp.files.sidecar?.name !== "contract.json" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.sidecar.digest))) ||
      (stamp.files.semanticIr !== null &&
        (stamp.files.semanticIr?.name !== "semantic.ir.json.gz" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.semanticIr.digest))) ||
      (stamp.files.sources !== null &&
        (stamp.files.sources?.name !== "sources.json.gz" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.sources.digest))) ||
      (stamp.files.semanticIr === null) !== (stamp.files.sources === null) ||
      stampIntegrity(unsigned) !== integrity ||
      !frontendInputsStillMatch(
        stamp.frontend,
        frontendOutputExclusions(
          options,
          stamp.native.backend,
          stamp.files.sidecar === null
            ? undefined
            : sidecarOutputPath(options, sidecarConfiguredPath ?? null),
        ),
      ) ||
      (stamp.files.ir !== null) !== options.emitIr ||
      (stamp.files.sidecar !== null) !== (sidecarConfiguredPath !== undefined)
    )
      return null;

    const directory = dirname(path);
    const [translationUnit, ir, sidecar] = await Promise.all([
      readCachedFile(
        join(directory, stamp.files.translationUnit.name),
        stamp.files.translationUnit.digest,
      ),
      stamp.files.ir === null
        ? Promise.resolve(null)
        : readCachedFile(join(directory, stamp.files.ir.name), stamp.files.ir.digest),
      stamp.files.sidecar === null
        ? Promise.resolve(null)
        : readCachedFile(join(directory, stamp.files.sidecar.name), stamp.files.sidecar.digest),
    ]);
    if (
      translationUnit === null ||
      (stamp.files.ir !== null && ir === null) ||
      (stamp.files.sidecar !== null && sidecar === null)
    )
      return null;

    const paths = outputPaths(options, stamp.native.backend);
    await installBytes(translationUnit, paths.llvmPath);
    if (ir !== null) await installBytes(ir, paths.irPath);
    let sidecarPath: string | undefined;
    if (sidecar !== null) {
      sidecarPath = sidecarOutputPath(options, sidecarConfiguredPath ?? null);
      await installBytes(sidecar, sidecarPath);
    }
    const now = new Date();
    await Promise.all(
      [
        path,
        join(directory, stamp.files.translationUnit.name),
        ...(stamp.files.ir === null ? [] : [join(directory, stamp.files.ir.name)]),
        ...(stamp.files.sidecar === null ? [] : [join(directory, stamp.files.sidecar.name)]),
      ].map((cachePath) => utimes(cachePath, now, now).catch(() => undefined)),
    );
    return {
      llvmPath: paths.llvmPath,
      native: stamp.native,
      warnings: stamp.warnings,
      warningTexts: warningSourceTexts(stamp.warnings, stamp.warningSources),
      ...(ir !== null ? { irPath: paths.irPath } : {}),
      ...(sidecarPath !== undefined ? { sidecarPath } : {}),
    };
  } catch {
    return null;
  }
}

function decodeSources(bytes: Uint8Array): Map<string, string> {
  const entries = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
  if (!Array.isArray(entries)) throw new Error("semantic source payload is not an array");
  const sources = new Map<string, string>();
  for (const entry of entries) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string"
    )
      throw new Error("semantic source payload has an invalid entry");
    sources.set(entry[0], entry[1]);
  }
  return sources;
}

export async function readSemanticLibraryCache(
  root: string | null,
  options: EarlyLibraryCacheOptions,
  sidecarConfiguredPath: string | null | undefined,
  /** The build carries debug sources, so the cached translation unit's
   * debugger locations are part of the answer: an edit that moves a source
   * position the frontend read rules the cached text out. */
  carriesPositions = false,
): Promise<SemanticLibraryCacheHit | null> {
  if (root === null) return null;
  const path = stampPath(root, options);
  try {
    const stamp = JSON.parse(await readFile(path, "utf8")) as EarlyLibraryCacheStamp;
    const { integrity, ...unsigned } = stamp;
    if (
      stamp.version !== 3 ||
      stamp.key !== cacheKey(options) ||
      !validFrontendInputSnapshot(stamp.frontend) ||
      !validNativeFeatures(stamp.native) ||
      !Array.isArray(stamp.warnings) ||
      typeof stamp.warningSources !== "object" ||
      stamp.warningSources === null ||
      stamp.files?.translationUnit?.name !== "program.tu" ||
      stamp.files?.semanticIr?.name !== "semantic.ir.json.gz" ||
      stamp.files?.sources?.name !== "sources.json.gz" ||
      !/^[0-9a-f]{64}$/.test(stamp.files.translationUnit.digest) ||
      !/^[0-9a-f]{64}$/.test(stamp.files.semanticIr.digest) ||
      !/^[0-9a-f]{64}$/.test(stamp.files.sources.digest) ||
      (stamp.files.sidecar !== null) !== (sidecarConfiguredPath !== undefined) ||
      stampIntegrity(unsigned) !== integrity
    )
      return null;
    // The performance warning's text names file:line positions, which moving
    // its locations would not update: built again, as coverage does.
    if (stamp.warnings.some((warning) => warning.dynamicTier !== undefined)) return null;
    const directory = dirname(path);
    const [translationUnit, irCompressed, sourcesCompressed, sidecar] = await Promise.all([
      readCachedFile(
        join(directory, stamp.files.translationUnit.name),
        stamp.files.translationUnit.digest,
      ),
      readCachedFile(join(directory, stamp.files.semanticIr.name), stamp.files.semanticIr.digest),
      readCachedFile(join(directory, stamp.files.sources.name), stamp.files.sources.digest),
      stamp.files.sidecar === null
        ? Promise.resolve(null)
        : readCachedFile(join(directory, stamp.files.sidecar.name), stamp.files.sidecar.digest),
    ]);
    if (
      translationUnit === null ||
      irCompressed === null ||
      sourcesCompressed === null ||
      (stamp.files.sidecar !== null && sidecar === null)
    ) {
      return null;
    }
    const [irJson, sourcesJson] = await Promise.all([
      gunzipAsync(irCompressed),
      gunzipAsync(sourcesCompressed),
    ]);
    const previousSources = decodeSources(sourcesJson);
    const semantic = frontendInputsSemanticallyMatch(
      stamp.frontend,
      previousSources,
      carriesPositions ? tokenPositionEquivalentSource : semanticallyEqualSource,
      frontendOutputExclusions(
        options,
        stamp.native.backend,
        stamp.files.sidecar === null
          ? undefined
          : sidecarOutputPath(options, sidecarConfiguredPath ?? null),
      ),
      undefined,
      carriesPositions,
    );
    if (semantic === null || semantic.changed.length === 0) return null;
    // The locations of the cached IR are moved to the edited text below. A
    // location in what a rewrite appended to a file (import-elision.ts) is
    // past the end of the text that says where it moves: built again.
    if (semantic.changed.some((change) => change.appended === true)) return null;
    const mod = deserializeV8(irJson) as IrModule;
    if (mod.irVersion !== IR_VERSION) return null;
    // The IR's and the warnings' locations move in one pass, which tokenizes
    // each source once.
    const { warnings } = rebaseSourceLocations(
      { mod, warnings: stamp.warnings },
      previousSources,
      semantic.currentSources,
    );
    const now = new Date();
    await Promise.all(
      [
        path,
        join(directory, stamp.files.translationUnit.name),
        join(directory, stamp.files.semanticIr.name),
        join(directory, stamp.files.sources.name),
        ...(stamp.files.sidecar === null ? [] : [join(directory, stamp.files.sidecar.name)]),
      ].map((cachePath) => utimes(cachePath, now, now).catch(() => undefined)),
    );
    return {
      mod,
      translationUnit: translationUnit.toString("utf8"),
      sourceTexts: semantic.currentSources,
      previousSources,
      frontend: semantic.snapshot,
      sidecarJson: sidecar === null ? null : sidecar.toString("utf8"),
      native: stamp.native,
      warnings,
      warningTexts: warningSourceTexts(warnings, Object.fromEntries(semantic.currentSources)),
      changedSources: semantic.changed.map((change) => change.path),
    };
  } catch {
    return null;
  }
}

export async function publishEarlyLibraryCache(
  root: string | null,
  options: EarlyLibraryCacheOptions,
  result: EarlyLibraryCachePublish,
): Promise<void> {
  if (root === null || !result.frontend.stable) return;
  const destination = dirname(stampPath(root, options));
  const parent = dirname(destination);
  const stage = join(
    parent,
    `.tmp-${basename(destination).slice(0, 12)}-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await mkdir(stage, { recursive: true, mode: 0o700 });
    const publishFile = async (source: string, name: string): Promise<CachedLibraryFile> => {
      const target = join(stage, name);
      await copyFile(source, target);
      await chmod(target, 0o600);
      return { name, digest: digest(await readFile(target)) };
    };
    const [translationUnit, ir, sidecar, semanticIr, sources] = await Promise.all([
      publishFile(result.llvmPath, "program.tu"),
      result.irPath === undefined
        ? Promise.resolve(null)
        : publishFile(result.irPath, "program.ir.json"),
      result.sidecarPath === undefined
        ? Promise.resolve(null)
        : publishFile(result.sidecarPath, "contract.json"),
      result.semantic === undefined
        ? Promise.resolve(null)
        : gzipAsync(serializeV8(result.semantic.mod), { level: 1 }).then(async (bytes) => {
            const target = join(stage, "semantic.ir.json.gz");
            await writeFile(target, bytes, { mode: 0o600 });
            return { name: "semantic.ir.json.gz", digest: digest(bytes) };
          }),
      result.semantic === undefined
        ? Promise.resolve(null)
        : gzipAsync(Buffer.from(JSON.stringify([...result.semantic.sources]), "utf8"), {
            level: 1,
          }).then(async (bytes) => {
            const target = join(stage, "sources.json.gz");
            await writeFile(target, bytes, { mode: 0o600 });
            return { name: "sources.json.gz", digest: digest(bytes) };
          }),
    ]);
    if (
      !frontendInputsStillMatch(
        result.frontend,
        frontendOutputExclusions(options, result.native.backend, result.sidecarPath),
      )
    )
      return;
    const warningSources = await changedWarningTexts(result.warningTexts);
    const unsigned: Omit<EarlyLibraryCacheStamp, "integrity"> = {
      version: 3,
      key: cacheKey(options),
      frontend: result.frontend,
      files: { translationUnit, ir, sidecar, semanticIr, sources },
      native: result.native,
      warnings: result.warnings,
      warningSources,
    };
    const stamp: EarlyLibraryCacheStamp = { ...unsigned, integrity: stampIntegrity(unsigned) };
    await writeFile(join(stage, "stamp.json"), `${JSON.stringify(stamp)}\n`, { mode: 0o600 });
    await mkdir(destination, { recursive: true, mode: 0o700 });
    const install = async (name: string): Promise<void> => {
      const source = join(stage, name);
      const target = join(destination, name);
      await rename(source, target).catch(async () => {
        // Windows does not replace an existing destination through rename.
        // A racing reader sees either the old file or a miss; the stamp lands
        // last, so no mixed artifact set can validate as a hit.
        await rm(target, { force: true });
        await rename(source, target);
      });
    };
    await install(translationUnit.name);
    if (ir !== null) await install(ir.name);
    if (sidecar !== null) await install(sidecar.name);
    if (semanticIr !== null) await install(semanticIr.name);
    if (sources !== null) await install(sources.name);
    await install("stamp.json");
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}
