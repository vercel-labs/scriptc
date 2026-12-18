import { Ts7SourceParser, type Ts7SourceKind } from "./ts7/source-parser.js";
import { Ts7Host, type Ts7ApiFactory, type Ts7HostOptions } from "./ts7/program-host.js";
import { lowerEsmInitsWithParser, rewriteBundlerCjsWithParser } from "./npm-static-rewrite-host.js";
import { isBundlerCjsCandidate } from "./npm-static-rewrite-syntax.js";
import { normalizeCjsFunctionExports } from "./npm-static-cjs-exports-alias.js";
import {
  mayHoldCjsExportsAccessor,
  normalizeCjsExportsAccessor,
} from "./npm-static-cjs-exports-accessor.js";
import {
  mayBundleChunks,
  splitBundledChunks,
  type BundledChunkSplit,
} from "./npm-static-bundled-chunks.js";
import {
  mayRequireBuiltinAlias,
  rewriteBuiltinAliasRequires,
} from "./npm-static-builtin-aliases.js";
import { mayHoldUmdWrapper, unwrapUmdFactory } from "./npm-static-umd.js";
import { mayHoldEnumIife, rewriteEnumIifes } from "./npm-static-enum-iife.js";
import {
  mayHoldNamespaceDefault,
  rewriteNamespaceDefaults,
} from "./npm-static-namespace-defaults.js";
import {
  castVoidInitializers,
  mayHoldVoidInitializer,
  type VoidInitializerCasts,
} from "./js-void-initializers.js";
import { mayHoldTscBuiltinImport, unwrapTscBuiltinImports } from "./npm-static-tsc-helpers.js";
import { builtinPackageAliasFor } from "./package-shims.js";
import * as syntax from "./npm-static-declaration-syntax.js";
import { normalizeCjsExportsVar } from "./npm-static-cjs-exports-var.js";
import { mayReadDefine, resolveDefinedBranches } from "./define-branches.js";
import type { Defines } from "./defines.js";
import type { SourceFile } from "./ts7/ast-types.js";
import type { ComptimeLimits } from "./comptime.js";
import type { Ladder } from "./npm-static-ladder.js";
import { CHECKER_SERVER_LOAD_MEMORY } from "./ts7/checker-server.js";

/** CHECKER_SERVER_LOAD_MEMORY, or SCRIPTC_CHECKER_LOAD_MEMORY for a local
 * experiment (measurement builds only). */
function checkerLoadMemoryMb(): number {
  const override = Number(process.env["SCRIPTC_CHECKER_LOAD_MEMORY"]);
  return Number.isFinite(override) && override > 0 ? override : CHECKER_SERVER_LOAD_MEMORY;
}

/** Whether a released program host keeps its checker connection for the next
 * load: while these services are open, while the host has loads left, and while
 * its server is still smaller than CHECKER_SERVER_LOAD_MEMORY. */
export function keepsCheckerHost(
  released: { loads: number; serverRssMb(): number },
  closed: boolean,
  hostLoads: number,
): boolean {
  return !closed && released.loads < hostLoads && released.serverRssMb() < checkerLoadMemoryMb();
}

/** Whether the source can contain `word` as a keyword or identifier: it
 * holds the word itself or a Unicode escape that might spell it. */
function spells(source: string, word: string): boolean {
  return source.includes(word) || source.includes("\\u");
}

/** Evaluate an isolated, self-contained TypeScript callback within limits
 * (createComptimeEvaluator; `siblings` are the other callbacks of its source
 * file). Hosts supply the TypeScript and evaluator executables; shared
 * lowering owns capture checks and verifies the returned value before baking
 * it into the program. */
export type ComptimeEvaluator = (
  source: string,
  limits: ComptimeLimits,
  siblings?: readonly string[],
) => unknown;

/** A Node host keeps its process-specific resolver settings and hooks. Native
 * clients use the filesystem resolver when no host adapter is supplied. */
export interface RuntimeModuleResolver {
  resolve: (fromFile: string, specifier: string, paths: readonly string[] | undefined) => string;
  lookupPaths: (fromFile: string, specifier: string) => readonly string[] | null;
}

/** How many loads of one compile a program host serves before a new one
 * replaces it. tsc-ts keeps every syntax tree it builds for the life of its
 * process, so a host grows with each load whose files differ from the last
 * one's (on pi, by 200-400 MB a load); a new one starts empty. */
export const PROGRAM_HOST_LOADS = 4;

/** PROGRAM_HOST_LOADS, or SCRIPTC_TS7_HOST_LOADS (1: a new host per load,
 * the comparison the host reuse parity test runs). */
export function programHostLoads(env: NodeJS.ProcessEnv = process.env): number {
  const value = env["SCRIPTC_TS7_HOST_LOADS"];
  if (value === undefined || value === "") return PROGRAM_HOST_LOADS;
  const loads = Number(value);
  if (!Number.isSafeInteger(loads) || loads < 1)
    throw new Error(
      `SCRIPTC_TS7_HOST_LOADS must be a positive integer, not ${JSON.stringify(value)}`,
    );
  return loads;
}

/** Own the syntax and semantic services for a compiler client. The supplied
 * connection factory and optional evaluator provide host operations;
 * parsing, projection and filesystem resolution share their implementation
 * across native and Node clients. Program hosts belong to their callers. */
export class FrontendServices {
  private parser: Ts7SourceParser | undefined;
  private closed = false;
  /** How many loads one program host serves (reuseProgramHosts). */
  private hostLoads = 1;
  /** Reusable program hosts that no load holds. */
  private readonly idleHosts: Ts7Host[] = [];
  /** The npm-static ladder's rung answers for the loads this object serves.
   * One build loads its frontend more than once (the island decision, each
   * island round), and every reload re-walks rungs the previous one reached.
   * The answers belong to the object that owns those loads, so a compiler
   * cache needs no weak key to be released with the build (see
   * `npm-static-ladder.ts`). */
  readonly npmStaticLadder: Ladder = new Map();

  constructor(
    private readonly createApi: Ts7ApiFactory,
    private readonly cwd = process.cwd(),
    private readonly comptimeEvaluator: ComptimeEvaluator | undefined = undefined,
    readonly runtimeModuleResolver: RuntimeModuleResolver | undefined = undefined,
  ) {}

  private ensureOpen(): void {
    if (this.closed) throw new Error("frontend services are closed");
  }
  private sourceParser(): Ts7SourceParser {
    this.ensureOpen();
    // Called as a plain function: the instance is not its receiver.
    const createApi = this.createApi;
    return (this.parser ??= new Ts7SourceParser(
      // The parser reads no libraries, so it gains nothing from the shared
      // checker server, and leaves it to the program's checker.
      (options) => createApi({ ...options, collectTiming: false, shared: false }),
      this.cwd,
    ));
  }
  parse(path: string, source: string, kind: Ts7SourceKind): SourceFile {
    return this.sourceParser().parse(path, source, kind);
  }
  evaluateComptime(source: string, limits: ComptimeLimits, siblings?: readonly string[]): unknown {
    this.ensureOpen();
    const evaluate = this.comptimeEvaluator;
    if (evaluate === undefined)
      throw new Error("this compiler host does not provide compile-time evaluation");
    return evaluate(source, limits, siblings);
  }
  /** Let every program host serve up to `loads` loads (reuseProgramHosts). */
  reuseProgramHosts(loads: number): void {
    this.ensureOpen();
    this.hostLoads = loads > 1 ? loads : 1;
  }
  createProgramHost(options?: Ts7HostOptions): Ts7Host {
    this.ensureOpen();
    const cwd = options?.cwd ?? this.cwd;
    // A timed host reports its own load's timing, so it is never reused.
    if (this.hostLoads === 1 || options?.collectTiming === true)
      return new Ts7Host(this.createApi, { ...options, cwd });
    const index = this.idleHosts.findIndex((host) => host.cwd === cwd);
    if (index >= 0) {
      const host = this.idleHosts.splice(index, 1)[0]!;
      host.rebind(options?.fsShadow);
      return host;
    }
    return new Ts7Host(this.createApi, { ...options, cwd }, (released) => {
      // The host's load closed it: keep its connection for the next load,
      // unless it has served its share, these services are closed, or its
      // checker server is large enough that the next load should start fresh.
      if (keepsCheckerHost(released, this.closed, this.hostLoads)) this.idleHosts.push(released);
      else released.closeConnection();
    });
  }
  rewriteCjs(
    source: string,
    path: string,
    liveExportTable?: (path: string) => void,
    lexerVisibleNames?: (path: string, names: readonly string[]) => void,
  ): string | { degrade: string } | null {
    this.ensureOpen();
    if (!isBundlerCjsCandidate(source)) return null;
    return rewriteBundlerCjsWithParser(
      this.sourceParser(),
      source,
      path,
      liveExportTable,
      lexerVisibleNames,
    );
  }
  /** A CommonJS bundle's __commonJS chunks as their own modules (null: no
   * chunks; a degrade reason: chunks the recognizer cannot move). */
  splitCjsChunks(source: string, path: string): BundledChunkSplit | { degrade: string } | null {
    this.ensureOpen();
    if (!mayBundleChunks(source)) return null;
    return splitBundledChunks(this.parse(path, source, "js"), path);
  }
  /** A CommonJS bundle's lazily initialized ES modules (__esm) lowered to
   * run-once closures (null: none; a degrade reason: shapes the rewrite
   * cannot lower). */
  lowerEsmInits(source: string, path: string): string | { degrade: string } | null {
    this.ensureOpen();
    if (!source.includes("__esm")) return null;
    return lowerEsmInitsWithParser(this.sourceParser(), source, path);
  }
  /** A CommonJS module whose export object is one of its functions, with
   * its member accesses respelled through that function (null: none). */
  cjsFunctionExports(source: string, path: string): string | null {
    this.ensureOpen();
    if (!source.includes("module.exports")) return null;
    return normalizeCjsFunctionExports(this.parse(path, source, "js"));
  }
  /** A CommonJS module that installs an accessor as its export object,
   * respelled as the whole-export assignment of the getter's value (null:
   * none). */
  cjsExportsAccessor(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayHoldCjsExportsAccessor(source)) return null;
    return normalizeCjsExportsAccessor(this.parse(path, source, "js"));
  }
  /** A package module with tsc's interop bindings of builtin modules
   * unwrapped to plain requires (null: none). */
  tscBuiltinImports(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayHoldTscBuiltinImport(source)) return null;
    return unwrapTscBuiltinImports(this.parse(path, source, "js"));
  }
  /** A package module written as TypeScript's UMD wrapper with its
   * factory body at the top level (null: not one). */
  umdFactory(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayHoldUmdWrapper(source)) return null;
    return unwrapUmdFactory(this.parse(path, source, "js"));
  }
  /** A package module with its literal-valued TypeScript enum IIFEs
   * respelled as object literals (null: none). */
  enumIifes(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayHoldEnumIife(source)) return null;
    return rewriteEnumIifes(this.parse(path, source, "js"));
  }
  /** A package module with its guarded namespace declarations
   * (`var ns = ns || {}`) respelled as plain ones (null: none). */
  namespaceDefaults(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayHoldNamespaceDefault(source)) return null;
    return rewriteNamespaceDefaults(this.parse(path, source, "js"));
  }
  /** A package module with its requires of builtin-aliased polyfill
   * packages respelled as the builtins (null: none). */
  builtinAliasRequires(source: string, path: string): string | null {
    this.ensureOpen();
    if (!mayRequireBuiltinAlias(source)) return null;
    return rewriteBuiltinAliasRequires(this.parse(path, source, "js"), (specifier) =>
      builtinPackageAliasFor(path, specifier),
    );
  }
  /** A JavaScript module with the `void <literal>` initializers of its
   * unannotated `var` and `let` declarators served as casts to the open
   * type, and the spans the casts inserted (null: none). */
  voidInitializerCasts(source: string, path: string): VoidInitializerCasts | null {
    this.ensureOpen();
    if (!mayHoldVoidInitializer(source)) return null;
    return castVoidInitializers(this.parse(path, source, path.endsWith("x") ? "jsx" : "js"));
  }
  /** A JavaScript module with the `if` statements `--define` decides
   * resolved to their taken branches (null: none). */
  definedBranches(source: string, path: string, defines: Defines): string | null {
    this.ensureOpen();
    if (!mayReadDefine(source, defines)) return null;
    return resolveDefinedBranches(this.parse(path, source, "js"), defines);
  }
  /** A CommonJS module that names its export object through a variable
   * (`var ip = exports`), its member accesses respelled through `exports`
   * (null: none). */
  cjsExportsVar(source: string, path: string): string | null {
    this.ensureOpen();
    if (!source.includes("exports")) return null;
    return normalizeCjsExportsVar(this.parse(path, source, "js"));
  }
  nullableClassFields(path: string, source: string): syntax.NpmStaticOverloadRewrite | null {
    // Rewrites `null`-initialized fields of class declarations.
    if (!spells(source, "class") || !spells(source, "null")) return null;
    return syntax.applyNpmStaticNullableClassFields(this.parse(path, source, "js"), source);
  }
  jsDocNamepaths(path: string, source: string): string | null {
    // A namepath segment joined by `#` or `~` (applyNpmStaticJsDocNamepaths).
    if (!/[$\w][#~][$A-Z_a-z]/.test(source)) return null;
    return syntax.applyNpmStaticJsDocNamepaths(this.parse(path, source, "js"), source);
  }
  findReturnWidening(path: string, source: string): syntax.NpmStaticOverloadRewrite | null {
    // Widens `find` calls returned by methods of class declarations.
    if (!spells(source, "class") || !spells(source, "find")) return null;
    return syntax.applyNpmStaticFindReturnWidening(this.parse(path, source, "js"), source);
  }
  declarationProperties(
    path: string,
    source: string,
    declarations: syntax.NpmStaticDeclarationProperties,
  ): syntax.NpmStaticOverloadRewrite | null {
    this.ensureOpen();
    if (declarations.size === 0) return null;
    return syntax.applyNpmStaticDeclarationProperties(
      this.parse(path, source, "js"),
      source,
      declarations,
    );
  }
  declaredReturns(
    path: string,
    source: string,
    declarationPath: string,
    declarationText: string,
    moduleSpecifier: string,
  ): syntax.NpmStaticOverloadRewrite | null {
    this.ensureOpen();
    // A package function the declarations type: an object literal with a
    // container inferred from `new Map()`/`new Set()` carries `any` members
    // the author typed. Other bodies keep their inference untouched.
    if (
      !source.includes("new Map(") &&
      !source.includes("new Set(") &&
      !source.includes("new WeakMap(") &&
      !source.includes("new WeakSet(")
    )
      return null;
    return syntax.applyNpmStaticDeclaredReturns(
      this.parse(path, source, "js"),
      source,
      this.parse(declarationPath, declarationText, "ts"),
      moduleSpecifier,
    );
  }
  declarationOverloads(
    path: string,
    source: string,
    declarations: syntax.NpmStaticDeclarationOverloads,
  ): syntax.NpmStaticOverloadRewrite | null {
    this.ensureOpen();
    if (declarations.size === 0) return null;
    return syntax.applyNpmStaticDeclarationOverloads(
      this.parse(path, source, "js"),
      source,
      declarations,
    );
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const parser = this.parser;
    this.parser = undefined;
    // A host a load still holds closes when that load closes it.
    const idle = this.idleHosts.splice(0);
    try {
      for (const host of idle) host.closeConnection();
    } finally {
      parser?.close();
    }
  }
}
