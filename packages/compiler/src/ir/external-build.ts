/* The stable external-IR build entry: an envelope in, a native binary or
 * object out.
 *
 * The entry is deliberately narrow. It parses the envelope with
 * parseIrEnvelope, validates the module with validateExternalEnvelope (the
 * schema, capability, runtime-symbol, semantic and runtime-ABI checks), and
 * only then hands the validated module to the normal executable pipeline
 * through CompileOptions.fromModule. Code generation, linking, the runtime
 * pack and the build cache are the compiler's own; this entry adds the
 * input format and its error model, nothing else.
 *
 * The error model has one shape: every refusal is a diagnostic with the
 * format's code (SC3010–SC3014), the rule that failed, the JSON path when
 * the failure has one, and the IR source location when the node carries
 * one. A build that fails returns no artifact. Throwing is reserved for a
 * programming error in the caller (an unwritable output path surfaces as a
 * diagnostic from the pipeline instead). */
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { CompileRequestOptions, CompileRequestResult } from "../compile-types.js";
import type { NativeOptimization } from "../backend/optimization.js";
import type { TargetCpu } from "../backend/target-cpu.js";
import type { WindowsSubsystem } from "../backend/targets.js";
import { loadFfiProfile, type FfiFunction } from "../ffi/ffi-manifest.js";
import { parseIrEnvelope, type IrEnvelopeParseFailure } from "./external-format.js";
import { validateExternalEnvelope, type IrExternalDiagnostic } from "./external-validate.js";
import type { IrFfiImport, IrModule } from "./ir.js";

/** One refusal from the external entry. */
export interface IrBuildDiagnostic {
  /** The format's code, or the pipeline's SC3xxx/SC5xxx code when a later
   * stage refused the build. */
  readonly code: string;
  readonly message: string;
  /** JSON path in the envelope's `module`, when the failure has one. */
  readonly irPath?: string;
  /** The IR source location, when the node carries one. */
  readonly file?: string;
  readonly start?: number;
  readonly end?: number;
  /** A defect in the compiler, caught at the API boundary; no input
   * produces one. */
  readonly internal?: true;
}

/** What a caller may select. Everything that changes the emitted artifact
 * is exposed; compiler-development options are not. */
export interface IrBuildOptions {
  /** Where the executable or object lands. Required. */
  readonly outPath: string;
  /** `exe` (the default) links a native binary; `obj` stops at the object. */
  readonly outputKind?: "exe" | "obj";
  /** Where generated intermediates land. Defaults to the output's
   * directory. */
  readonly outDir?: string;
  /** The synthetic entry the pipeline reports in diagnostics and uses for
   * its artifact names. Defaults to `external-ir`. */
  readonly entryPath?: string;
  readonly optimization?: NativeOptimization;
  readonly sanitize?: boolean;
  /** Verify frontend-asserted checked facts (`inBounds`, `uncheckedTag`) at
   * run time instead of eliding checks. Always active when `sanitize` is true. */
  readonly verifyCheckedFacts?: boolean;
  readonly strip?: boolean;
  readonly staticLink?: boolean;
  readonly windowsSubsystem?: WindowsSubsystem;
  readonly targetCpu?: TargetCpu;
  /** The outbound FFI manifest. Required when the envelope declares the
   * `ffi` capability. */
  readonly ffiProfilePath?: string;
}

export type IrBuildResult =
  | {
      readonly ok: true;
      /** The executable or object path. */
      readonly path: string;
      readonly kind: "exe" | "obj";
      /** The kept LLVM translation unit, when the pipeline kept one. */
      readonly llvmPath?: string;
    }
  | { readonly ok: false; readonly diagnostics: readonly IrBuildDiagnostic[] };

/** A parsed, validated module ready for the executable pipeline. */
export interface PreparedIrBuild {
  readonly module: IrModule;
  readonly sourceTexts: ReadonlyMap<string, string>;
  /** Distinguishes two modules built through one entry and output path in
   * the executable cache. */
  readonly digest: string;
  readonly entryPath: string;
  /** The compiler options the pipeline takes besides its output paths. */
  readonly compileOptions: {
    readonly optimization?: NativeOptimization;
    readonly sanitize?: boolean;
    readonly verifyCheckedFacts?: boolean;
    readonly strip?: boolean;
    readonly staticLink?: boolean;
    readonly windowsSubsystem?: WindowsSubsystem;
    readonly targetCpu?: TargetCpu;
    readonly ffiProfilePath?: string;
  };
}

export type PrepareIrBuildResult =
  | { readonly ok: true; readonly prepared: PreparedIrBuild }
  | { readonly ok: false; readonly diagnostics: readonly IrBuildDiagnostic[] };

function diagnosticOf(failure: IrExternalDiagnostic): IrBuildDiagnostic {
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.irPath === undefined ? {} : { irPath: failure.irPath }),
    ...(failure.loc === undefined
      ? {}
      : { file: failure.loc.file, start: failure.loc.start, end: failure.loc.end }),
    ...(failure.internal === true ? { internal: true as const } : {}),
  };
}

/** A caught throw at the entry's boundary: the caller gets a diagnostic,
 * and the `internal` marker says the input did not produce it. */
function internalDiagnostic(error: unknown): IrBuildDiagnostic {
  const message = error instanceof Error ? error.message : String(error);
  return {
    code: "SC3012",
    message: `internal builder error: ${message}`,
    internal: true,
  };
}

function parseFailure(failure: IrEnvelopeParseFailure): IrBuildDiagnostic {
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.irPath === undefined ? {} : { irPath: failure.irPath }),
  };
}

/** Parse and validate an envelope. `input` is UTF-8 JSON text or the
 * framed binary form, as parseIrEnvelope takes it. */
/** Structural equality that does not depend on object key order. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => sameValue(item, right[index]));
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key, index) => key === rightKeys[index] && sameValue(leftRecord[key], rightRecord[key]),
  );
}

/** Compare the module's FFI imports with the supplied manifest. */
function ffiProblems(
  imports: readonly IrFfiImport[],
  functions: readonly FfiFunction[],
): readonly { readonly irPath: string; readonly message: string }[] {
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const problems: { irPath: string; message: string }[] = [];
  for (let index = 0; index < imports.length; index++) {
    const binding = imports[index]!;
    const manifest = byName.get(binding.name);
    if (manifest === undefined) {
      problems.push({
        irPath: `$.module.ffiImports[${index}].name`,
        message: `FFI binding ${JSON.stringify(binding.name)} is not declared in the supplied manifest`,
      });
      continue;
    }
    for (const field of [
      "symbol",
      "library",
      "params",
      "returns",
      "callbackOperation",
      "callbackTarget",
    ] as const) {
      if (!sameValue(binding[field], manifest[field]))
        problems.push({
          irPath: `$.module.ffiImports[${index}].${field}`,
          message: `FFI binding ${JSON.stringify(binding.name)} ${field} does not match the supplied manifest`,
        });
    }
  }
  return problems;
}

export function prepareIrBuild(
  input: string | Uint8Array,
  options: IrBuildOptions,
): PrepareIrBuildResult {
  try {
    return prepareIrBuildUnsafe(input, options);
  } catch (error) {
    return { ok: false, diagnostics: [internalDiagnostic(error)] };
  }
}

function prepareIrBuildUnsafe(
  input: string | Uint8Array,
  options: IrBuildOptions,
): PrepareIrBuildResult {
  const parsed = parseIrEnvelope(input);
  if (!parsed.ok) return { ok: false, diagnostics: parsed.failures.map(parseFailure) };
  const validation = validateExternalEnvelope(parsed.envelope, {
    ffi: options.ffiProfilePath !== undefined,
  });
  if (!validation.ok) return { ok: false, diagnostics: validation.diagnostics.map(diagnosticOf) };
  if (options.ffiProfilePath !== undefined) {
    const loaded = loadFfiProfile(options.ffiProfilePath);
    if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics.map(pipelineDiagnostic) };
    const problems = ffiProblems(parsed.envelope.module.ffiImports ?? [], loaded.profile.functions);
    if (problems.length > 0)
      return {
        ok: false,
        diagnostics: problems.map((problem) => ({
          code: "SC3012",
          message: problem.message,
          irPath: problem.irPath,
        })),
      };
  }
  const sourceTexts = new Map<string, string>();
  for (const source of parsed.envelope.sources ?? []) {
    if (source.text !== undefined) sourceTexts.set(source.file, source.text);
  }
  const bytes = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  const entryPath = options.entryPath ?? "external-ir";
  return {
    ok: true,
    prepared: {
      module: parsed.envelope.module,
      sourceTexts,
      digest: createHash("sha256").update(bytes).digest("hex"),
      entryPath,
      compileOptions: {
        ...(options.optimization === undefined ? {} : { optimization: options.optimization }),
        ...(options.sanitize === undefined ? {} : { sanitize: options.sanitize }),
        ...(options.verifyCheckedFacts === undefined
          ? {}
          : { verifyCheckedFacts: options.verifyCheckedFacts }),
        ...(options.strip === undefined ? {} : { strip: options.strip }),
        ...(options.staticLink === undefined ? {} : { staticLink: options.staticLink }),
        ...(options.windowsSubsystem === undefined
          ? {}
          : { windowsSubsystem: options.windowsSubsystem }),
        ...(options.targetCpu === undefined ? {} : { targetCpu: options.targetCpu }),
        ...(options.ffiProfilePath === undefined ? {} : { ffiProfilePath: options.ffiProfilePath }),
      },
    },
  };
}

/** The pipeline call the external entry uses, injected so the entry's
 * request construction can be tested without a native toolchain. */
export type IrCompilePipeline = (
  entryPath: string,
  options: CompileRequestOptions,
) => Promise<CompileRequestResult>;

/** Prepare an envelope and hand it to `compile`. buildFromIr (index.ts)
 * passes the compiler's own compile; tests pass a stub. */
export async function buildIrWith(
  compile: IrCompilePipeline,
  input: string | Uint8Array,
  options: IrBuildOptions,
): Promise<IrBuildResult> {
  const prepared = prepareIrBuild(input, options);
  if (!prepared.ok) return { ok: false, diagnostics: prepared.diagnostics };
  const { module, sourceTexts, digest, entryPath, compileOptions } = prepared.prepared;
  const outPath = resolve(options.outPath);
  const outputKind = options.outputKind ?? "exe";
  const request: CompileRequestOptions = {
    ...compileOptions,
    outPath,
    outDir: resolve(options.outDir ?? dirname(outPath)),
    outputKind,
    fromModule: { module, sourceTexts, digest },
  };
  let result: Awaited<ReturnType<IrCompilePipeline>>;
  try {
    result = await compile(entryPath, request);
  } catch (error) {
    // A throw from the pipeline is a compiler defect, not a verdict on the
    // envelope; buildFromIr still answers with a diagnostic.
    return { ok: false, diagnostics: [internalDiagnostic(error)] };
  }
  if (!result.ok) return { ok: false, diagnostics: result.diagnostics.map(pipelineDiagnostic) };
  return {
    ok: true,
    path: result.artifact.path,
    kind: outputKind,
    ...("llvmPath" in result && typeof result.llvmPath === "string"
      ? { llvmPath: result.llvmPath }
      : {}),
  };
}

/** Convert a pipeline diagnostic to the external entry's shape. */
export function pipelineDiagnostic(diagnostic: {
  code: string;
  message: string;
  loc?: { file: string; start: number; end: number };
}): IrBuildDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    ...(diagnostic.loc === undefined
      ? {}
      : { file: diagnostic.loc.file, start: diagnostic.loc.start, end: diagnostic.loc.end }),
  };
}
