import { isIslandPromisifyCall, noteIslandSubclass } from "./lower-node-island.js";
import { declInitializerIsReceiverFree, recordBindingIsRewritten } from "./receiver-reads.js";
import { isIslandSubclassDecl } from "../../node-islands/boundary.js";
import { globalValuesInstall, installsGlobalValues } from "./global-values.js";
import { programCreatesWrappers, wrapperConstructorInstalls } from "./primitive-wrappers.js";
import type { TypeFailureSlot } from "../../diagnostics/diagnostic.js";
import { THREADS_MODULE } from "../threads-import.js";
import { collectIslandImport, collectIslandRequires } from "./lower-node-island.js";
import { closedIslandInitLoad, isClosedIslandStatement } from "./closed-island-init.js";
import { staticString } from "./builtins/module-resolution.js";
import { NODE_API_MODULE } from "../node-api-import.js";
import { positionTag } from "./structural-positions.js";
import { EXPERIMENTAL_MODULE } from "../experimental-import.js";
import { FS_DIR_MODULE } from "../fs-dir-import.js";
import { dynUndefinedExpr, nodeThrowExpr } from "../../ir/build.js";
import { everyStmtList, everyTypeChild } from "../../ir/traverse.js";
import { InternalCompilerError } from "../../errors.js";
/* Module-graph lowering: splitting each source file into its parts, the
 * program-collection pass (signatures, classes, globals — reachability
 * seeds), npm/JSON import collection, per-file %init functions, %main, and
 * the module artifacts (globals, embedded npm tables) the IR module carries. */
import * as ts from "../ts7/adapter.js";
import {
  withoutParentheses,
  withoutParenthesesAsSatisfiesNonNull,
  withoutParenthesesTypeWrappers,
} from "../outer-expressions.js";
import { isVoidLiteralCast, isVoidOfLiteral } from "../js-void-initializers.js";
import { collectRebindableFunctions, isRebindableFunction } from "./rebindable-functions.js";
import { collectRebindableRequireDecls, isRebindableRequireDecl } from "./rebindable-requires.js";
import { bindingSource } from "../binding-source.js";
import type { Lowerer } from "./lowerer.js";
import { sharedModulePlans, sharedModuleRegistrations } from "./lower-shared-modules.js";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";
import {
  packageNameOfPath,
  probeNodeFileImportRefusal,
  probeNodeImportRefusal,
  type NodeImportRefusal,
} from "../npm.js";
import { isNpmStaticPackage } from "../npm-static.js";
import { isJsSourceFileName } from "../tsc-codes.js";
import { isRelativeSpecifier } from "../workspace-registry.js";
import { isPathSpecifier, isSourcePackagePath, resolveNodeRuntimeModule } from "../resolve.js";
import {
  assignmentChainValueOf,
  canonicalBuiltinModule,
  cjsChainedExportValueOf,
  cjsExportAssignmentOf,
  cjsExportChainOf,
  cjsVoidInitPreambleReals,
  cjsExportDeclaratorOf,
  cjsExportDiscardReason,
  cjsExportTargetLiteral,
  cjsReexportedModules,
  entryPackageFilePredicate,
  isCjsJsFile,
  isJsSourceFile,
  isNodeEsmFile,
  isRequireStatement,
  locOf,
  makeCycleAdmission,
  orderedImportsOf,
  requireSpecOf,
  resolveImport,
  resolveNpmImport,
} from "../program.js";
import type { CycleEdge, StartupCrash } from "../program.js";
import { isUnloadedPackage } from "../package-shims.js";
import { boundSpecifier, specifierBoundContextOf } from "../specifier-bounds.js";
import type { SpecifierBoundContext } from "../specifier-bounds.js";
import { moduleSourceCandidates } from "../module-source-candidates.js";
import {
  markCycleEarlyBindings,
  withClassInitFlag,
  withCycleInitFlags,
} from "./cycle-initialization.js";
import { markRequireEarlyBindings } from "./require-initialization.js";
import { hasRuntimeStatics } from "./class-runtime-statics.js";
import {
  cjsConditionalAliasOf,
  cjsConditionalWholeExportTargetsOf,
  cjsExportIsRuntimeOptional,
  cjsExportValueByName,
  cjsHasLiveMemberExports,
  cjsNamespaceModule,
  cjsRequireSnapshotBindingsOf,
  cjsTableMethodEntry,
  inlineProgramRequireOf,
  nestedCjsExportAssignmentsOf,
  requireNestedPatternsOf,
  splitRequireBindingOf,
  splitRequireBindingOfIdent,
  wholeExportSymbolOfModule,
} from "./cjs-inline-require.js";
import {
  isCjsExportsIdentifier,
  isCjsModuleExports,
  isFreshExportsReset,
} from "./cjs-exports-object.js";
import { isDeadTscHelperDecl, tscInteropBindingOfDecl } from "./cjs-tsc-interop.js";
import { collectJsonRequires, isJsonRequireDecl } from "./json-require.js";
import {
  invalidJsonModuleDiag,
  unsupportedPackageImportDiag,
} from "../../diagnostics/diagnostic.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  F64,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  type IrUnionDef,
  RUNTIME_ERROR_CLASSES,
  STRING,
  type SrcLoc,
  VOID,
  arrayOf,
  canBoxFuncIntoDyn,
  canConvertToDyn,
  isUnitType,
} from "../../ir/ir.js";
import {
  ENTRY_NAME,
  PoisonError,
  boundIdentifiersOf,
  dynFallbackType,
  newFnCtx,
  runsWhereWritten,
  staticImportNamespaceType,
} from "./lowerer.js";
import {
  isNativeFfiRequire,
  builtinMemberRequireDecl,
  builtinNamespaceDestructureModuleOf,
  createRequireBindingDecl,
  createRequireFactoryDecl,
  createRequireNamespaceDecl,
  createRequireProgramModuleDecl,
} from "./builtins/module-bindings.js";
import { isPromisifyCall, registerBuiltinCallableAlias } from "./builtins/callable-aliases.js";
import { customInspectRegistrations } from "./lower-inspect.js";
import { classToStringRegistrations } from "./class-to-primitive.js";
import { registerBuiltinClassAlias } from "./builtins/class-values.js";
import { isWebCryptoMemberType } from "./builtins/webcrypto.js";
import {
  bindingContextualGenericFnNodeOf,
  bindingGenericFnAliasInfoOf,
  bindingGenericFnInfoOf,
  bindingGenericFnNodeOf,
  implicitLocalFnInfoOf,
  implicitLocalFnNodeOf,
} from "./generic-functions.js";
import {
  bindingNeverReassigned,
  deadUnmappableBinding,
  nullishGenericBindingUnitOf,
} from "./binding-analysis.js";
import { funcTypeFromParamShapes, registerOverloadedCallableAlias } from "./call-signatures.js";
import {
  foldUsingMarkers,
  jsBindingHasOpenWrites,
  hasJsTypeAnnotation,
  hasShapeOverlayType,
  inferredEvolvingLetType,
  isVarDeclared,
  numericIteratorSourceOf,
  provenanceElidedConstDecl,
  rawCallAnswer,
  stdlibBufferVarAlias,
  type UsingMarker,
} from "./lower-stmts.js";
import { lenientDynCastBinding } from "./dyn-cast-bindings.js";
import { objectFactoryGlobalType } from "./object-factory-new.js";
import { streamClassAliasDecl } from "./lower-stream.js";
import { isAssertClassNew } from "./assert-instances.js";
import { stdlibGlobalAliasDecl, stdlibGlobalAliasNameOf, stdlibGlobalNameOf } from "./surfaces.js";
import { isNativeBuiltinValueInitializer, reflectMemberValueRead } from "./lower-builtin-values.js";
import { isDataViewPrototypeRead, isPromisePrototypeRead } from "./expressions/property-access.js";
import {
  collectNamespaceStmt,
  nsMemberIdentOf,
  nsPathPrefix,
  trapDeclRootOf,
} from "./lower-namespaces.js";
import { collectEnumObjects, registerEnumObjectGlobals } from "./enum-objects.js";
import { collectExpandoMembers } from "./lower-expando.js";
import { funduleMemberOf, isFunduleMemberStatement, lowerFunduleFnStore } from "./lower-fundule.js";
import { recordTextCodecClass } from "../../ir/ir.js";
import { holdsPrimitiveConstructors, isUnitOnlyTsType, unitOnlyUnion } from "../type-mapper.js";
import type { ClassInfo } from "./lower-classes.js";
import {
  builtinRequireBaseOf,
  collectInheritedJsFieldWrites,
  collectVirtualJsMethods,
  decoratorNodesOf,
  genericIfaceBindingKeepsClass,
  guaranteedDecorationThrow,
  computedHeritageOf,
  lowerComputedClassHeritage,
} from "./lower-classes.js";
import {
  isMixinFnBinding,
  mixinInstantiationNewType,
  mixinResultBindingClassOf,
} from "./lower-mixins.js";
import { cjsModuleRef, cjsModuleRegistryPrelude } from "./lower-node-module.js";
import { forkTargetPaths } from "../fork-target.js";
import { workerTargetPaths } from "../worker-target.js";
import { isNativeProxyInitializer } from "./expressions/native-proxy.js";
import { proxyTaintedAssignmentSymbols } from "./expressions/proxy-sources.js";
import { handleEventReaderPrelude } from "./lower-event-target.js";
import { dateClassOperationPrelude } from "./builtins/date-classes.js";
import { wasmSuspendingReaderPrelude } from "./builtins/webassembly.js";
import {
  cjsAccessorSnapshotStores,
  jsHoldsDynObject,
  jsHoldsMixedClassConstructors,
} from "./lower-exprs.js";
import { keptIdentityAssertion } from "./assertion-identity.js";

/** One file's declarations, split for collection and init-body lowering. */
export interface FileParts {
  sf: ts.SourceFile;
  fnDecls: ts.FunctionDeclaration[];
  classDecls: ts.ClassDeclaration[];
  topStmts: ts.Statement[];
}

/** Preflight's module graph (LoadResult.moduleEdges), for the walks that
 * append modules outside the startup order, and the set collecting the
 * inline require() calls that close a cycle there. */
export interface AppendGraph {
  edges?: ReadonlyMap<ts.SourceFile, readonly CycleEdge[]> | undefined;
  inlineCycleCalls?: Set<ts.Node>;
  /** LoadResult.dynamicImportRejections: import() roots that never load. */
  rejected?: ReadonlyMap<ts.SourceFile, StartupCrash> | undefined;
}

/** Every module a worker entry can run on its thread: the entries and the
 * modules they reach through static imports, requires and literal import()
 * calls. A Node island belongs to the main thread, so an island module one
 * of these loads is the main thread's instance, not one of the worker's
 * own (SC6011). */
export function workerThreadModules(
  program: ts.Program,
  roots: readonly ts.SourceFile[],
  graph?: AppendGraph,
): ReadonlySet<ts.SourceFile> {
  const out = new Set<ts.SourceFile>();
  if (roots.length === 0) return out;
  const edgesOf = appendedEdgesOf(program, graph);
  const ctx = specifierBoundContextOf(program);
  const stack = [...roots];
  while (stack.length > 0) {
    const sf = stack.pop()!;
    if (out.has(sf)) continue;
    out.add(sf);
    for (const edge of edgesOf(sf)) stack.push(edge.dep);
    for (const dep of dynamicProgramImportsOf(ctx, sf)) stack.push(dep);
  }
  return out;
}

/** An appended module's edges: its import and export declarations, then
 * the require() edges preflight resolved — a CommonJS file's only edges
 * (the compiled CommonJS package a workspace module loaded on demand
 * imports, and the sibling packages and files IT requires). */
/** Whether a class declaration has a static field with an initializer,
 * which Node runs where the class statement evaluates. */
function hasStaticFieldInitializer(decl: ts.ClassDeclaration): boolean {
  return decl.members.nodes.some(
    (member) =>
      ts.isPropertyDeclaration(member) &&
      member.initializer !== undefined &&
      member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) === true,
  );
}

function appendedEdgesOf(
  program: ts.Program,
  graph: AppendGraph | undefined,
): (sf: ts.SourceFile) => CycleEdge[] {
  const cache = new Map<ts.SourceFile, CycleEdge[]>();
  return (sf) => {
    let out = cache.get(sf);
    if (out !== undefined) return out;
    out = orderedImportsOf(program, sf).flatMap(({ stmt, dep }) =>
      dep !== null && dep !== sf
        ? [{ dep, stmt: stmt as ts.ImportDeclaration | ts.ExportDeclaration }]
        : [],
    );
    for (const e of graph?.edges?.get(sf) ?? [])
      if (e.stmt === undefined && e.dep !== sf) out.push(e);
    cache.set(sf, out);
    return out;
  };
}

/** Lazy inline requires run after their module's top level: their modules
 * join the order afterwards, as in preflight's walk. `lazyBases` records the
 * stack depth of each enclosing subtree being entered here; a back edge into
 * a module below it is a cache hit at run time (preflight's walk admits the
 * same edges). */
function visitLazyEdges(
  sf: ts.SourceFile,
  edgesOf: (sf: ts.SourceFile) => CycleEdge[],
  state: ReadonlyMap<ts.SourceFile, "visiting" | "done">,
  visit: (sf: ts.SourceFile) => void,
  lazyBases: number[],
  stackDepth: number,
): void {
  for (const e of edgesOf(sf))
    if (e.lazy === true && state.get(e.dep) === undefined) {
      lazyBases.push(stackDepth);
      visit(e.dep);
      lazyBases.pop();
    }
}

/** Program modules selected by statically resolved child_process.fork()
 * calls join the compiled graph without becoming startup dependencies of
 * the parent entry. Their guarded init functions are selected by %main only
 * in a re-executed fork child. `targets` is append-only so ids stay stable
 * across the dynamic-import/fork discovery fixpoint. */
export function appendForkModules(
  program: ts.Program,
  order: ts.SourceFile[],
  targets: ts.SourceFile[],
  onCycle: (cycle: string, reason: string) => void,
  graph?: AppendGraph,
): void {
  appendEntryModules(program, order, targets, forkTargetPaths(program, order), onCycle, graph);
}

export function appendWorkerModules(
  program: ts.Program,
  order: ts.SourceFile[],
  targets: ts.SourceFile[],
  onCycle: (cycle: string, reason: string) => void,
  graph?: AppendGraph,
): void {
  appendEntryModules(program, order, targets, workerTargetPaths(program, order), onCycle, graph);
}

function appendEntryModules(
  program: ts.Program,
  order: ts.SourceFile[],
  targets: ts.SourceFile[],
  paths: readonly string[],
  onCycle: (cycle: string, reason: string) => void,
  graph?: AppendGraph,
): void {
  if (order.length === 0) return;
  const byPath = new Map(
    program.getImplementationSourceFiles().map((sf) => [resolvePath(sf.fileName), sf] as const),
  );
  const state = new Map<ts.SourceFile, "visiting" | "done">();
  for (const sf of order) state.set(sf, "done");
  const added: ts.SourceFile[] = [];
  const stack: string[] = [];
  const lazyBases: number[] = [];
  const staticEdgesOf = appendedEdgesOf(program, graph);
  const cycleAdmissionReason = makeCycleAdmission(program, (sf) =>
    staticEdgesOf(sf).filter((e) => e.call === undefined),
  );
  const visit = (sf: ts.SourceFile): void => {
    const prior = state.get(sf);
    if (prior === "done") return;
    state.set(sf, "visiting");
    stack.push(sf.fileName);
    for (const edge of staticEdgesOf(sf)) {
      if (edge.lazy === true) continue; // visited after this module completes
      const edgeState = state.get(edge.dep);
      if (edgeState === "done") continue;
      if (edgeState === "visiting") {
        if (edge.call !== undefined) {
          graph?.inlineCycleCalls?.add(edge.call);
          continue;
        }
        // A back edge below the enclosing lazily-loaded subtree is a cache
        // hit at run time; preflight's walk admits the same edges.
        const lazyBase = lazyBases[lazyBases.length - 1];
        if (lazyBase !== undefined && stack.indexOf(edge.dep.fileName) < lazyBase) continue;
        const reason = cycleAdmissionReason(sf, edge);
        if (reason !== null) {
          const cycleStart = stack.indexOf(edge.dep.fileName);
          onCycle([...stack.slice(cycleStart), edge.dep.fileName].join(" → "), reason);
        }
        continue;
      }
      visit(edge.dep);
    }
    stack.pop();
    state.set(sf, "done");
    added.push(sf);
    visitLazyEdges(sf, staticEdgesOf, state, visit, lazyBases, stack.length);
  };

  const knownTargets = new Set(targets);
  for (const path of paths) {
    const target = byPath.get(resolvePath(path));
    if (!target || target.isDeclarationFile || target.fileName.endsWith(".json")) continue;
    if (!knownTargets.has(target)) {
      knownTargets.add(target);
      targets.push(target);
    }
    visit(target);
  }
  if (added.length > 0) order.splice(order.length - 1, 0, ...added);
}

/** Splits each file into function/class declarations and the top-level
 * statements that form its init body. Node's evaluation order (depth-first
 * postorder, entry last), computed by preflight. Single-file programs
 * (tests, coverage on broken files) may arrive with an empty order — fall
 * back to the entry alone. */
export function splitFiles(lowerer: Lowerer): FileParts[] {
  // A declaration file is never a runtime module: it carries no
  // implementation, so it has no %init to lower and its imports never load
  // anything. Preflight keeps declarations out of the module order (a
  // specifier that resolves only to declarations is refused at its own
  // statement); this filter is the invariant that keeps a stray declaration
  // from being lowered as code.
  const files = (lowerer.moduleOrder.length > 0 ? lowerer.moduleOrder : [lowerer.entry]).filter(
    (sf) => !sf.isDeclarationFile,
  );
  return files.map((sf) => {
    const fp: FileParts = { sf, fnDecls: [], classDecls: [], topStmts: [] };
    const rebindable = collectRebindableFunctions(lowerer, sf);
    // A require binding the file reassigns owns a module global
    // (rebindable-requires.ts); collectGlobals registers it.
    collectRebindableRequireDecls(lowerer, sf);
    for (const stmt of sf.statements.nodes) {
      // A reassigned JavaScript declaration lives in a module global that
      // the init body assigns first (rebindable-functions.ts).
      if (ts.isFunctionDeclaration(stmt) && rebindable.has(stmt)) fp.topStmts.push(stmt);
      else if (ts.isFunctionDeclaration(stmt)) fp.fnDecls.push(stmt);
      // A native class extending an island class is a value the init body
      // creates at its position (NI-5b, lower-node-island.ts).
      else if (ts.isClassDeclaration(stmt) && noteIslandSubclass(lowerer, stmt))
        fp.topStmts.push(stmt);
      else if (ts.isClassDeclaration(stmt)) fp.classDecls.push(stmt);
      // Namespaces: ambient/type-only ones are zero-runtime and skip;
      // instantiated bodies FLATTEN into this file's parts (functions/
      // classes hoist under namespace-qualified names, statements join
      // the init body in source order) — lower-namespaces.ts.
      else if (ts.isModuleDeclaration(stmt)) {
        try {
          collectNamespaceStmt(lowerer, stmt, fp);
        } catch (error) {
          // A collection-time refusal (a merged namespace exporting a member
          // this lowering cannot store on the function object) already
          // pushed its diagnostic; the block contributes nothing and the
          // compilation stops on that diagnostic.
          if (!(error instanceof PoisonError)) throw error;
        }
      } else if (
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isImportDeclaration(stmt) ||
        // Export lists and re-exports are pure alias plumbing (importers
        // resolve through them to the original declarations); their
        // module EDGES live in preflight/buildInitSteps. Nothing runs.
        ts.isExportDeclaration(stmt)
      ) {
        continue; // type-only / already-resolved module plumbing
      } else fp.topStmts.push(stmt);
    }
    return fp;
  });
}

/** A source file dynamic `import("<project specifier>")` can host as a COMPILED
 * module namespace (lowerOwnModuleImport): a non-declaration program file
 * that is not JSON and not CommonJS-flavored (a CJS namespace is built
 * from module.exports through Node's lexer — a different surface with no
 * static story here). Null for everything else. */
function dynamicImportProgramTargetOf(
  program: ts.Program,
  sf: ts.SourceFile,
  spec: string,
): ts.SourceFile | null {
  return orderableDynamicTarget(program, resolveImport(program, sf, spec));
}

/** The module a dynamic-import target may add to the module order: a
 * compiled ES module of the program (JSON documents keep their own path,
 * CommonJS modules their own fences). */
function orderableDynamicTarget(
  program: ts.Program,
  dep: ts.SourceFile | null,
): ts.SourceFile | null {
  if (!dep || dep.isDeclarationFile) return null;
  if (dep.fileName.endsWith(".json") || dep.fileName.endsWith(".cts")) return null;
  if (isCjsJsFile(dep, program)) return null;
  return dep;
}

/** Every distinct program module a file's `import()` sites name (source
 * order, deduped). The parser lists the specifier of every such call in the
 * file's module references, in source order after the static imports, so the
 * file's nodes need no walk for a literal site. A computed site is absent
 * from that list — its argument is no string literal — so it contributes one
 * target per value its bounder proves (SPEC §3.1, §4.1): the module order
 * closes over bounded edges exactly as over literal ones. */
function dynamicProgramImportsOf(ctx: SpecifierBoundContext, sf: ts.SourceFile): ts.SourceFile[] {
  const out: ts.SourceFile[] = [];
  const seen = new Set<ts.SourceFile>();
  const add = (dep: ts.SourceFile | null): void => {
    if (dep === null || seen.has(dep)) return;
    seen.add(dep);
    out.push(dep);
  };
  for (const specifier of sf.imports) {
    const call = specifier.parent;
    if (
      call === undefined ||
      !ts.isCallExpression(call) ||
      call.expression.kind !== ts.SyntaxKind.ImportKeyword ||
      call.arguments.nodes[0] !== specifier
    )
      continue;
    if (!ts.isStringLiteralLike(specifier)) continue;
    add(dynamicImportProgramTargetOf(ctx.program, sf, specifier.text));
  }
  for (const call of moduleSourceCandidates(ctx.program, sf).calls) {
    if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) continue;
    const arg = call.arguments.nodes[0];
    if (arg === undefined || ts.isStringLiteralLike(arg)) continue;
    const bound = boundSpecifier(ctx, arg as ts.Expression);
    if (bound.kind !== "set") continue;
    for (const value of bound.values) {
      if (!isPathSpecifier(value)) continue;
      add(orderableDynamicTarget(ctx.program, boundedProgramTargetOf(ctx.program, sf, value)));
    }
  }
  return out;
}

export function appendDynamicImportModules(
  program: ts.Program,
  order: ts.SourceFile[],
  onCycle: (cycle: string, reason: string) => void,
  graph?: AppendGraph,
): void {
  if (order.length === 0) return; // no preflight order — sites keep their fences
  const ctx = specifierBoundContextOf(program);
  const state = new Map<ts.SourceFile, "visiting" | "done">();
  for (const sf of order) state.set(sf, "done");
  const added: ts.SourceFile[] = [];
  const stack: string[] = [];
  const lazyBases: number[] = [];
  const staticEdgesOf = appendedEdgesOf(program, graph);
  const cycleAdmissionReason = makeCycleAdmission(program, (sf) =>
    staticEdgesOf(sf).filter((e) => e.call === undefined),
  );
  const visit = (sf: ts.SourceFile): void => {
    if (state.get(sf) !== undefined) return;
    state.set(sf, "visiting");
    stack.push(sf.fileName);
    for (const e of staticEdgesOf(sf)) {
      if (e.lazy === true) continue; // visited after this module completes
      const s = state.get(e.dep);
      if (s === "done") continue;
      if (s === "visiting") {
        if (e.call !== undefined) {
          graph?.inlineCycleCalls?.add(e.call);
          continue;
        }
        // A back edge below the enclosing lazily-loaded subtree is a cache
        // hit at run time; preflight's walk admits the same edges.
        const lazyBase = lazyBases[lazyBases.length - 1];
        if (lazyBase !== undefined && stack.indexOf(e.dep.fileName) < lazyBase) continue;
        // A back edge: Node answers it from the cache. Same admission
        // question as preflight's static walk, same fence when refused.
        const reason = cycleAdmissionReason(sf, e);
        if (reason !== null) {
          const cycleStart = stack.indexOf(e.dep.fileName);
          onCycle([...stack.slice(cycleStart), e.dep.fileName].join(" → "), reason);
        }
        continue;
      }
      visit(e.dep);
    }
    stack.pop();
    state.set(sf, "done");
    added.push(sf);
    visitLazyEdges(sf, staticEdgesOf, state, visit, lazyBases, stack.length);
  };
  const scanned = new Set<ts.SourceFile>();
  for (;;) {
    const scan = [...order, ...added].filter((sf) => !scanned.has(sf));
    if (scan.length === 0) break;
    for (const sf of scan) {
      scanned.add(sf);
      for (const dep of dynamicProgramImportsOf(ctx, sf))
        if (graph?.rejected?.has(dep) !== true) visit(dep);
    }
  }
  if (added.length > 0) order.splice(order.length - 1, 0, ...added);
}

/** Collect pass over the WHOLE program: signatures, class shapes, and
 * file-scope globals visible everywhere → hoisting, mutual recursion, and
 * cross-module references resolve without extra handling. Runs in both passes —
 * signatures are cheap and calls resolve against them; only BODY lowering
 * is reachability-gated. */
export function collectProgram(lowerer: Lowerer, parts: FileParts[]): void {
  // A new collection may register more globals than the last; alias answers
  // memoized against the old set are stale until it finishes.
  lowerer.globalsCollected = false;
  lowerer.aliasStorageBySymbol.clear();
  const computed = new Set<ts.ClassDeclaration>();
  for (const fp of parts)
    for (const decl of fp.classDecls) {
      // A conditional heritage selects between class values at run time
      // (`class X extends (config.form ? tagged(Base) : Base)`), the same
      // shape a call heritage has: the base is a value the class statement
      // itself evaluates, so the class collects after its heritage lowers.
      const heritage = computedHeritageOf(decl);
      if (
        heritage &&
        (ts.isCallExpression(heritage) || ts.isConditionalExpression(heritage)) &&
        !builtinRequireBaseOf(lowerer, heritage)
      )
        computed.add(decl);
    }
  // Descendants need the computed ancestor's completed layout before
  // their own fields and inherited methods can be collected.
  const computedSymbols = new Set(
    [...computed]
      .map((decl) => declSymbolOf(lowerer, decl))
      .filter((symbol) => symbol !== undefined),
  );
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const fp of parts)
      for (const decl of fp.classDecls) {
        if (computed.has(decl)) continue;
        const heritage = decl.heritageClauses?.nodes.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types?.nodes[0]?.expression;
        const base =
          heritage && ts.isIdentifier(heritage) ? lowerer.resolveValueSymbol(heritage) : undefined;
        if (!base || !computedSymbols.has(base)) continue;
        computed.add(decl);
        const symbol = declSymbolOf(lowerer, decl);
        if (symbol) computedSymbols.add(symbol);
        expanded = true;
      }
  }
  // Enums some code uses as a value: their object's globals register with
  // the others below, and a static field holding one keeps its storage.
  collectEnumObjects(lowerer, parts);
  lowerer.collecting = true;
  try {
    collectVirtualJsMethods(
      lowerer,
      parts.map((part) => part.sf),
    );
    collectInheritedJsFieldWrites(
      lowerer,
      parts.map((part) => part.sf),
    );
    for (const fp of parts)
      for (const decl of fp.classDecls) if (!computed.has(decl)) lowerer.collectClassShape(decl);
    for (const fp of parts) for (const decl of fp.fnDecls) lowerer.collectSignature(decl);
  } finally {
    lowerer.collecting = false;
  }
  // Globals are top-level (always reachable), so their collection reports
  // eagerly — including deferred-class flushes their types trigger. The
  // coverage remainder still needs the registrations but the emit pass
  // already reported the diagnostics; discard the duplicates.
  if (lowerer.remainder) {
    lowerer.diagSink = [];
    try {
      for (const fp of parts) lowerer.collectGlobals(fp.sf, fp.topStmts);
      lowerer.collectNpmImports(parts);
      lowerer.collectJsonImports(parts);
      collectJsonRequires(lowerer, parts);
    } finally {
      lowerer.diagSink = null;
    }
  } else {
    for (const fp of parts) lowerer.collectGlobals(fp.sf, fp.topStmts);
    lowerer.collectNpmImports(parts);
    lowerer.collectJsonImports(parts);
    collectJsonRequires(lowerer, parts);
  }
  // Every module's globals exist now, so a conditional whole export can name
  // the table globals its writes have to forward to, and namespace snapshots
  // can name the export member globals they copy.
  collectCjsConditionalExportMirrors(lowerer, parts);
  registerCjsNamespaceSnapshotGlobals(lowerer, parts);
  for (const decl of computed) {
    const symbol = declSymbolOf(lowerer, decl);
    const wasCollecting: boolean = lowerer.collecting;
    lowerer.collecting = true;
    const previousSink = lowerer.diagSink;
    const deferred: import("../../diagnostics/diagnostic.js").ScrDiagnostic[] = [];
    lowerer.diagSink = deferred;
    const expression = computedHeritageOf(decl)!;
    const context = newFnCtx(false, null, null, DYN);
    lowerer.fnStack.push(context);
    let heritageFailed = false;
    try {
      lowerComputedClassHeritage(lowerer, decl, expression, context);
    } catch (error) {
      if (!(error instanceof PoisonError)) throw error;
      heritageFailed = true;
    } finally {
      lowerer.fnStack.pop();
      lowerer.diagSink = previousSink;
    }
    // A heritage the diagnostic refused has no base to collect against: the
    // class reports that one diagnostic, and its uses inherit the blocker.
    if (!heritageFailed) {
      lowerer.diagSink = deferred;
      try {
        lowerer.collectClassShape(decl);
      } finally {
        lowerer.diagSink = previousSink;
      }
    }
    if (symbol && deferred.length) {
      lowerer.deferredDiags.set(symbol, [
        ...(lowerer.deferredDiags.get(symbol) ?? []),
        ...deferred,
      ]);
      lowerer.deferredClassByName.set(lowerer.classNamer(decl), symbol);
    }
    lowerer.collecting = wasCollecting;
  }
  markCycleEarlyBindings(lowerer);
  markRequireEarlyBindings(lowerer);
  relaxPreCallModuleConstants(lowerer);
  lowerer.globalsCollected = true;
}

export function collectNpmImports(lowerer: Lowerer, parts: FileParts[]): void {
  const entryPackageFile = entryPackageFilePredicate(lowerer.entry.fileName);
  for (const fp of parts) {
    for (const stmt of fp.sf.statements.nodes) {
      // NAMED re-exports from npm packages (`export { isUrl } from
      // "url-or-path"`): use the same package bindings as direct imports.
      const reexport =
        ts.isExportDeclaration(stmt) &&
        !stmt.isTypeOnly &&
        stmt.moduleSpecifier !== undefined &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.exportClause !== undefined &&
        ts.isNamedExports(stmt.exportClause) &&
        stmt.exportClause.elements.nodes.some((e) => !e.isTypeOnly) &&
        !stmt.moduleSpecifier.text.startsWith("#")
          ? stmt.exportClause
          : null;
      if (
        reexport === null &&
        (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier))
      ) {
        // A star or namespace re-export (`export * from "pkg"`) names
        // nothing the re-exporting module could bind: an island package's
        // is refused at the boundary instead of silently dropped. Any
        // other module keeps the previous skip, and a type-only one is
        // erased like the type-only named re-export above.
        if (
          ts.isExportDeclaration(stmt) &&
          !stmt.isTypeOnly &&
          stmt.moduleSpecifier !== undefined &&
          ts.isStringLiteral(stmt.moduleSpecifier)
        )
          collectIslandImport(lowerer, fp.sf, stmt, stmt.moduleSpecifier.text);
        continue;
      }
      const specNode =
        ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)
          ? stmt.moduleSpecifier
          : undefined;
      if (specNode === undefined || !ts.isStringLiteral(specNode)) continue;
      const clause = ts.isImportDeclaration(stmt) ? stmt.importClause : undefined;
      if (ts.isImportDeclaration(stmt) && clause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
        continue;
      if (
        clause?.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        !clause.name &&
        clause.namedBindings.elements.nodes.every((e) => e.isTypeOnly)
      ) {
        continue;
      }
      const spec = specNode.text;
      // --external-types owns this exact module interpretation. Even when
      // an install happens to resolve the same name (or --npm-static auto
      // selects its package), the declaration mapping owns this boundary.
      if (lowerer.externalTypes.has(spec)) continue;
      // A source-only workspace package is part of the program module
      // graph: resolveImport follows its node_modules link to the loaded
      // TypeScript entry. Its internal `.js` spellings have already been
      // resolved to `.ts` by that graph.
      // A relative import of a program module the pre-scan put in a Node
      // island (DESIGN.md note 1 §3.2): the island loads at this module's
      // position and its bindings are island values.
      if (lowerer.nodeIslands !== null && collectIslandImport(lowerer, fp.sf, stmt, spec)) continue;
      const projectDep = isRelativeSpecifier(spec)
        ? null
        : lowerer.facts.importedModule(fp.sf, spec);
      if (projectDep !== null) {
        // A Node island package that tsconfig `paths` maps to its installed
        // directory resolves to its declarations: it loads in Node.
        if (projectDep.isDeclarationFile) collectIslandImport(lowerer, fp.sf, stmt, spec);
        continue;
      }
      const npm = resolveNpmImport(fp.sf.fileName, spec);
      // --npm-static: an opted-in package that made it through preflight
      // is a PROGRAM-MODULE dependency — its entry sits in the module
      // order, orderedImportsOf answers it for the %init header, and the
      // checker's alias chains bind the imports to its own exports. The

      if (
        npm !== null &&
        isNpmStaticPackage(npm.packageName) &&
        isJsSourceFileName(npm.typesFile) &&
        lowerer.program.getSourceFile(npm.typesFile) !== undefined
      ) {
        continue;
      }
      // A RELATIVE specifier resolving INTO node_modules (the e2e driver
      // shape: `import "../node_modules/vercel/dist/index.js"`) is
      // package code too. Attribute it to the package so unselected source
      // receives a diagnostic instead of dropping the import.
      // A source package's files are program modules (isSourcePackagePath),
      // so a relative import into one is a program edge.
      const relTarget =
        npm === null && isRelativeSpecifier(spec)
          ? resolvePath(dirnamePath(fp.sf.fileName), spec)
          : null;
      const relPkg =
        relTarget !== null && !isSourcePackagePath(relTarget) ? packageNameOfPath(relTarget) : null;
      const relIsJs = relPkg !== null && !/\.(ts|tsx|mts|cts)$/.test(spec);
      // A relative import INTO an opted-in --npm-static package is the
      // program-module path too (preflight resolved the file edge).
      if (relIsJs && isNpmStaticPackage(relPkg)) continue;
      if (relIsJs) {
        // An explicitly selected installed entry owns its package's
        // source graph. Preflight included these modules for native

        const dep = lowerer.facts.importedModule(fp.sf, spec);
        if (dep !== null && entryPackageFile(dep.fileName) && lowerer.fileTag.has(dep)) continue;
      }
      if (!npm && !relIsJs) continue;
      // scriptc's own @scriptc/threads and @scriptc/experimental: their
      // exports lower at their use sites (threads-import.ts,
      // experimental-import.ts); their Node.js bodies never run.
      if (
        npm?.packageName === THREADS_MODULE ||
        npm?.packageName === EXPERIMENTAL_MODULE ||
        npm?.packageName === FS_DIR_MODULE ||
        npm?.packageName === NODE_API_MODULE
      )
        continue;
      // An edge Node's RUNTIME resolution refuses at startup (types
      // resolved, but the exports target ships no JS — the types-only
      // package shape): preflight registered Node's startup crash for
      // it, %main throws before any init runs, and the bindings never

      if (npm !== null && probeNodeImportRefusal(fp.sf.fileName, spec) !== null) continue;
      // A Node island package (scope-B NI-4): loaded in Node at this
      // module's position, its bindings are island values.
      if (collectIslandImport(lowerer, fp.sf, stmt, spec)) continue;
      {
        lowerer.pushDiag(unsupportedPackageImportDiag(npm?.packageName ?? relPkg!, locOf(stmt)));
        continue;
      }
    }
  }
  for (const fp of parts) {
    collectDynamicImports(lowerer, fp.sf);
    collectIslandRequires(lowerer, fp.sf);
  }
}

/** Literal dynamic-import collection: every
 * `import("literal")` in the file — whatever body it sits in — resolves
 * and embeds AT COLLECTION time, so the per-site lowering later just
 * looks its key up (the emitted tables are assembled once, here; a
 * site lowered in any pass finds its module embedded). Resolution
 * In static builds this records compiled program modules and supported
 * builtins without constructing an npm graph. Dynamic package-resolution
 * failures and unshimmed builtins are diagnostics HERE, at the import
 * expression, exactly like static npm imports at their statements; the
 * lowering poisons those sites without re-reporting. Non-literal
 * specifiers are skipped — the lowering owns that fence (the module
 * graph is a build-time artifact; there is nothing to embed for a
 * runtime-computed name). */
/** The refusal a literal import() rejects with, or null when it loads:
 * Node's ERR_MODULE_NOT_FOUND for a package the project marks never loaded
 * (package-shims.ts), the first refusal in the static graph of a module
 * only import() loads (LoadResult.dynamicImportRejections), or Node's
 * resolution refusal for a specifier nothing resolves (a package nothing
 * installed provides, a relative path to a file that does not exist). */
function dynamicImportRejectionOf(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  spec: string,
  call: ts.CallExpression,
): StartupCrash | null {
  const rejection = (refusal: NodeImportRefusal | null): StartupCrash | null =>
    refusal === null
      ? null
      : {
          message: refusal.message,
          className: refusal.errorName === "TypeError" ? "%TypeError" : "%Error",
          code: refusal.code,
          ...(refusal.url === undefined ? {} : { url: refusal.url }),
          loc: locOf(call),
        };
  if (isUnloadedPackage(spec)) return rejection(probeNodeImportRefusal(sf.fileName, spec));
  const root = lowerer.facts.importedModule(sf, spec) ?? lowerer.facts.npmStaticModule(sf, spec);
  if (root !== null) return lowerer.dynamicImportRejections.get(root) ?? null;
  // Builtins, and URL specifiers (file:, data:), are not package names.
  if (canonicalBuiltinModule(spec) !== null || /^[a-z][a-z0-9+.-]*:/i.test(spec)) return null;
  return rejection(
    probeNodeFileImportRefusal(sf.fileName, spec) ??
      (spec.startsWith(".") || spec.startsWith("/")
        ? null
        : probeNodeImportRefusal(sf.fileName, spec)),
  );
}

/** The `dynImports` key of one specifier text at a site. A literal site's
 * entry answers the checker's build-time module ("./a.js" is a.ts); a
 * bounded value of the same text names the file Node loads at run time
 * ("./a.js" is a.js or nothing), so the two are recorded apart and one text
 * can carry both answers in one file. */
export function dynImportKey(fileName: string, spec: string, bounded: boolean): string {
  return bounded ? `${fileName}\u0000bounded\u0000${spec}` : `${fileName}\u0000${spec}`;
}

function collectDynamicImports(lowerer: Lowerer, sf: ts.SourceFile): void {
  // Literal sites first: their entries are the ones a literal site reads
  // back, and a computed site that spells the same specifier in the same
  // file records under the bounded key instead. A literal "./a.js" the
  // checker mapped to a.ts keeps that answer, whatever a bounded value of
  // the same text resolves to at run time.
  const computed: { node: ts.CallExpression; arg: ts.Expression; spec: string | null }[] = [];
  ts.walkPreorder(sf, (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.nodes.length >= 1 &&
      node.arguments.nodes[0] !== undefined
    ) {
      const arg = node.arguments.nodes[0];
      if (ts.isStringLiteralLike(arg)) collectOneDynamicImport(lowerer, sf, arg.text, node);
      else {
        // A constant expression (`import("node:" + "fs")`, `import(FS)`)
        // names its module at build time as surely as a literal, and the
        // lowering keys the table by that same folded text.
        computed.push({ node, arg: arg as ts.Expression, spec: staticString(lowerer, arg) });
      }
    }
    return undefined;
  });
  // Then one literal edge per value each computed site may take (SPEC §3.1).
  // A folded constant contributes its text; any other form needs the bounder.
  // The argument's SHAPE still decides how a relative value resolves: a
  // written literal above asked the checker (which already mapped
  // "./helper.js" to helper.ts), while a folded or otherwise computed value
  // names its module at run time and follows Node's exact-file rules. Top and
  // the unimplemented glob form contribute nothing here: the per-site
  // lowering reports the refusal.
  // The bounder takes a record of what it reads, never the Lowerer
  // (Lowerer.specifierBoundContext).
  let ctx: SpecifierBoundContext | null = null;
  for (const { node, arg, spec } of computed) {
    if (spec !== null) {
      collectOneDynamicImport(lowerer, sf, spec, node, true);
      continue;
    }
    ctx ??= lowerer.specifierBoundContext();
    const bound = boundSpecifier(ctx, arg);
    if (bound.kind !== "set") continue;
    for (const value of bound.values) collectOneDynamicImport(lowerer, sf, value, node, true);
  }
}

/** One literal edge of a dynamic-import site: the program's OWN modules
 * first: a compiled module has no runtime namespace object — the per-site
 * fence says so. Only non-declaration source files count; a sibling
 * .d.mts typing shipped JS is the EMBED case, not this one. A package the
 * project marks never loaded, or a module whose static graph Node's
 * resolution refuses: the import() rejects.
 *
 * A LITERAL specifier asks the checker, which already mapped "./helper.js"
 * to helper.ts at build time. A BOUNDED value (one the bounder produced)
 * names its module at run time, so it follows Node's exact-file resolution
 * instead: './a.js' is a.js or ERR_MODULE_NOT_FOUND, never a.ts. */
function collectOneDynamicImport(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  spec: string,
  node: ts.CallExpression,
  bounded = false,
): void {
  if (lowerer.externalTypes.has(spec)) return;
  const mapKey = dynImportKey(sf.fileName, spec, bounded);
  if (lowerer.dynImports.has(mapKey)) return;
  if (bounded && isPathSpecifier(spec)) {
    const dep = boundedProgramTargetOf(lowerer.program, sf, spec);
    if (dep === null || dep.isDeclarationFile) {
      // Node finds no such file at run time (a missing .js twin of a .ts
      // source is the common case): the load rejects with its error.
      lowerer.dynImports.set(mapKey, {
        kind: "rejected",
        crash: {
          message: `Cannot find module '${resolvePath(dirnamePath(sf.fileName), spec)}' imported from ${resolvePath(sf.fileName)}`,
          className: "%Error",
          code: "ERR_MODULE_NOT_FOUND",
          loc: locOf(node),
        },
      });
      return;
    }
    const rejection = lowerer.dynamicImportRejections.get(dep) ?? null;
    lowerer.dynImports.set(
      mapKey,
      rejection !== null ? { kind: "rejected", crash: rejection } : { kind: "program-module", dep },
    );
    return;
  }
  // A package the project marks never loaded, or a module whose static
  // graph Node's resolution refuses: the import() rejects.
  const rejection = dynamicImportRejectionOf(lowerer, sf, spec, node);
  if (rejection !== null) {
    lowerer.dynImports.set(mapKey, { kind: "rejected", crash: rejection });
    return;
  }
  const arg = node.arguments.nodes[0];
  // The program's OWN modules: a compiled module has no runtime namespace
  // object, so the per-site fence says so. A literal specifier asks the
  // checker (which already mapped "./helper.js" to helper.ts); a bounded
  // value has no literal node, so its specifier resolves by path.
  const ownModule =
    arg !== undefined && ts.isStringLiteralLike(arg)
      ? (() => {
          const modSym = lowerer.checker.getSymbolAtLocation(arg);
          if (
            modSym !== undefined &&
            modSym.declarations.some((d) => ts.isSourceFile(d) && !d.isDeclarationFile)
          )
            return true;
          // A literal whose checker answer is a DECLARATION (a sibling
          // .d.mts typing shipped JS, the openh264.mjs case): the runtime
          // module is the JS file Node resolves. When the program includes
          // it, the dynamic import is a program-module edge exactly like the
          // static import of the same specifier (which compiles the JS).
          const target = lowerer.facts.importedModule(sf, spec);
          return target !== null && !target.isDeclarationFile;
        })()
      : (() => {
          const target = lowerer.facts.importedModule(sf, spec);
          return target !== null && !target.isDeclarationFile;
        })();
  const builtin = canonicalBuiltinModule(spec);
  const res = ownModule
    ? ({ kind: "program-module" } as const)
    : builtin !== null
      ? ({ kind: "static-builtin", module: builtin } as const)
      : undefined;
  if (res === undefined) return;
  lowerer.dynImports.set(mapKey, res);
}

/** The program module a BOUNDED specifier value names at run time: Node's
 * exact-file resolution, then the program source file at that path. Null
 * when Node would find no such file or the program does not compile it. */
function boundedProgramTargetOf(
  program: ts.Program,
  sf: ts.SourceFile,
  spec: string,
): ts.SourceFile | null {
  const path = resolveNodeRuntimeModule(sf.fileName, spec);
  return path === null ? null : (program.getSourceFile(path) ?? null);
}

/** JSON module default imports (`import pkg from "../package.json"`):
 * the document is DATA known at build time, so the binding bakes into a
 * record global — the checker's structural type for the module (thanks
 * to resolveJsonModule) maps to a record shape, the JSON text parses in
 * the compiler, and comptimeValueToIr turns the value into literal IR
 * assigned in the importing module's %init prelude (evaluation order:
 * imports before the importer's body, like npm bindings). Two importers
 * of the same document share one global (keyed by the ALIASED symbol).
 * Shapes outside the bakeable surface (null-valued fields, mixed
 * arrays, ...) report the standard unsupported-type diagnostic at the
 * import site. Preflight already fenced named/namespace JSON imports
 * and kept .json files out of the module order. */
/** The JSON SourceFile a module specifier names, or null. */
function jsonModuleOf(lowerer: Lowerer, specifier: ts.StringLiteralLike): ts.SourceFile | null {
  const sym = lowerer.checker.getSymbolAtLocation(specifier);
  if (sym === undefined) return null;
  const target =
    (sym.flags & ts.SymbolFlags.Alias) !== 0 ? lowerer.checker.getAliasedSymbol(sym) : sym;
  const decl = target.declarations[0];
  const sf = decl === undefined ? undefined : ts.getSourceFileOfNode(decl);
  return sf !== undefined && sf.fileName.endsWith(".json") ? sf : null;
}

/** tsgo tolerates JSON shapes strict JSON.parse rejects (a leading `//`
 * comment — importAttributes11), so no SC0001 guarantees a clean document:
 * a failing parse gates at the statement (Node refuses to import the module
 * at runtime too). */
function parseJsonDocument(lowerer: Lowerer, jsonSf: ts.SourceFile, at: ts.Node): unknown {
  try {
    return JSON.parse(jsonSf.text);
  } catch (e) {
    lowerer.pushDiag(
      invalidJsonModuleDiag(jsonSf.fileName, e instanceof Error ? e.message : String(e), locOf(at)),
    );
    throw new PoisonError();
  }
}

/** Bake one JSON binding (`import pkg from …`, `import { version } from …`,
 * `export { version } from …`) into a record global keyed by the symbol
 * importers resolve to, assigned in this module's `%init` prelude. Two
 * importers of the same document share one global (keyed by the ALIASED
 * symbol). */
function bakeJsonBinding(
  lowerer: Lowerer,
  fp: FileParts,
  at: ts.Node,
  node: ts.Node,
  symbol: ts.Symbol,
  name: string,
  value: unknown,
  path: string,
): void {
  const tsType = lowerer.typeOf(node);
  const mapped = lowerer.mapTypeOf(tsType);
  if (!mapped || !lowerer.comptimeBakeable(mapped)) {
    lowerer.badType(node, tsType);
  }
  const ir = lowerer.comptimeValueToIr(value, mapped, path, node);
  let g = lowerer.globalsBySymbol.get(symbol);
  if (!g) {
    g = {
      id: `%g.json.${lowerer.globalsList.length}`,
      name,
      type: mapped,
      mutable: false,
    };
    lowerer.globalsBySymbol.set(symbol, g);
    lowerer.globalsList.push(g);
  }
  const actions = lowerer.jsonInitActions.get(fp.sf) ?? [];
  lowerer.jsonInitActions.set(fp.sf, actions);
  actions.push({ kind: "assign", localId: g.id, value: ir, loc: locOf(at) });
}

/** The JSON value of one named binding. `resolveJsonModule` types the
 * document's keys and rejects a name the document lacks, so the key exists
 * in every program the checker admits. */
function jsonMember(document: unknown, name: string): unknown {
  return document !== null && typeof document === "object"
    ? (document as Record<string, unknown>)[name]
    : undefined;
}

/** The diagnostic name of a JSON binding's module global. An import binds a
 * local identifier; a re-export may spell its exported name as an arbitrary
 * string literal (`export { x as "a\"b" }`), which never reaches the
 * emitted global's name unsanitized. */
function jsonBindingName(name: ts.Identifier | ts.StringLiteral): string {
  const text = name.text;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(text) ? text : "jsonBinding";
}

export function collectJsonImports(lowerer: Lowerer, parts: FileParts[]): void {
  // Each import or export statement's specifier is asked for its symbol
  // below; one batch answers them before the walk.
  const specifiers: ts.Node[] = [];
  for (const fp of parts) {
    for (const stmt of fp.sf.statements.nodes) {
      if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
      const specifier = stmt.moduleSpecifier;
      if (specifier !== undefined && ts.isStringLiteral(specifier)) specifiers.push(specifier);
    }
  }
  lowerer.checker.prefetchSymbolsAtExact(specifiers);
  for (const fp of parts) {
    for (const stmt of fp.sf.statements.nodes) {
      let defaultName: ts.Identifier | undefined;
      let named: readonly ts.ImportSpecifier[] = [];
      let exported: readonly ts.ExportSpecifier[] = [];
      if (ts.isImportDeclaration(stmt)) {
        if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const clause = stmt.importClause;
        if (!clause || clause.isTypeOnly || clause.phaseModifier === ts.SyntaxKind.TypeKeyword)
          continue;
        defaultName = clause.name;
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings))
          named = clause.namedBindings.elements.nodes;
        if (!defaultName && named.length === 0) continue;
      } else if (ts.isExportDeclaration(stmt)) {
        if (
          stmt.isTypeOnly ||
          stmt.moduleSpecifier === undefined ||
          !ts.isStringLiteral(stmt.moduleSpecifier) ||
          stmt.exportClause === undefined ||
          !ts.isNamedExports(stmt.exportClause)
        )
          continue;
        exported = stmt.exportClause.elements.nodes;
      } else continue;
      const specifier = (stmt as ts.ImportDeclaration | ts.ExportDeclaration).moduleSpecifier;
      if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
      const jsonSf = jsonModuleOf(lowerer, specifier);
      if (jsonSf === null) continue;
      let document: unknown;
      let parsed = false;
      const doc = (): unknown => {
        if (!parsed) {
          document = parseJsonDocument(lowerer, jsonSf, stmt);
          parsed = true;
        }
        return document;
      };
      try {
        if (defaultName !== undefined) {
          const nameSym = lowerer.checker.getSymbolAtLocation(defaultName);
          if (!nameSym || !(nameSym.flags & ts.SymbolFlags.Alias)) continue;
          const target = lowerer.checker.getAliasedSymbol(nameSym);
          bakeJsonBinding(lowerer, fp, stmt, defaultName, target, defaultName.text, doc(), "$");
        }
        const bakeNamed = (element: ts.ImportSpecifier | ts.ExportSpecifier): void => {
          if (element.isTypeOnly) return;
          const localSym = lowerer.checker.getSymbolAtLocation(element.name);
          if (!localSym || !(localSym.flags & ts.SymbolFlags.Alias)) return;
          const target = lowerer.checker.getAliasedSymbol(localSym);
          const key = (element.propertyName ?? element.name).text;
          // `default` from a JSON module is the whole document (Node's ESM
          // default export), never the document's own "default" key.
          const whole = key === "default";
          bakeJsonBinding(
            lowerer,
            fp,
            stmt,
            element.name,
            target,
            jsonBindingName(element.name),
            whole ? doc() : jsonMember(doc(), key),
            whole ? "$" : `$.${key}`,
          );
        };
        for (const element of named) bakeNamed(element);
        for (const element of exported) bakeNamed(element);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        // diagnostic already recorded; uses of the binding poison too
      }
    }
  }
}

/** The classes, records, and unions the emitted module carries: exactly
 * what the lowered functions and globals reference, closed transitively
 * over record fields, union arms, class field types, base chains, and
 * constructible descendants and their base chains. Registry entries interned while collecting
 * signatures nothing reaches stay out — an unreached type leaves no
 * trace. A referenced class with no registration had its collection
 * deferred: the reference flushes those diagnostics. Methods whose
 * bodies were not lowered leave the def's method list, so vtable slots
 * exist exactly for emitted overrides. */
export function moduleArtifacts(
  lowerer: Lowerer,
  functions: IrFunction[],
): {
  classes: IrClassDef[];
  records: IrRecordShape[];
  unions: IrUnionDef[];
} {
  const valueInstanceOfRoots = new Set<string>();
  const instanceOfTargets = new Set<string>();
  const classNames = new Set<string>();
  const shapeIds = new Set<string>();
  const unionIds = new Set<string>();
  const pendingClasses: string[] = [];
  const pendingShapes: string[] = [];
  const pendingUnions: string[] = [];
  const boxedChild = (type: IrType, seen = new Set<string>()): boolean => {
    switch (type.kind) {
      case "child":
        return true;
      case "array":
      case "set":
        return boxedChild(type.elem, seen);
      case "promise":
        return boxedChild(type.inner, seen);
      case "map":
        return boxedChild(type.key, seen) || boxedChild(type.value, seen);
      case "func":
        return boxedChild(type.ret, seen);
      case "record":
        if (seen.has(type.shapeId)) return false;
        seen.add(type.shapeId);
        return (
          lowerer.shapes.get(type.shapeId)?.fields.some((field) => boxedChild(field.type, seen)) ??
          false
        );
      case "union":
        if (seen.has(type.unionId)) return false;
        seen.add(type.unionId);
        return lowerer.unions.get(type.unionId)?.arms.some((arm) => boxedChild(arm, seen)) ?? false;
      default:
        return false;
    }
  };
  const visitClass = (name: string): void => {
    if (classNames.has(name)) return;
    classNames.add(name);
    pendingClasses.push(name);
  };
  const visitShape = (id: string): void => {
    if (shapeIds.has(id)) return;
    shapeIds.add(id);
    pendingShapes.push(id);
  };
  const visitUnion = (id: string): void => {
    if (unionIds.has(id)) return;
    unionIds.add(id);
    pendingUnions.push(id);
  };
  const visitType = (type: IrType): boolean => {
    switch (type.kind) {
      case "object":
      case "classval":
        visitClass(type.className);
        break;
      case "record":
        visitShape(type.shapeId);
        break;
      case "union":
        visitUnion(type.unionId);
        break;
    }
    return everyTypeChild(type, visitType);
  };
  const visitor = {
    expr: (node: IrExpr): boolean => {
      visitType(node.type);
      switch (node.kind) {
        case "instanceOf":
          instanceOfTargets.add(node.className);
          visitClass(node.className);
          break;
        case "fieldIncDec":
        case "new":
        case "classRef":
        case "virtualCall":
        case "fieldGet":
        case "caughtCheck":
          visitClass(node.className);
          break;
        case "caughtTest":
          if (node.className !== undefined) visitClass(node.className);
          break;
        case "recordGet":
        case "recordKeyGet":
        case "recordOvfKeys":
        case "recordOvfHas":
        case "recordNullProto":
        case "recordHas":
          visitShape(node.shapeId);
          break;
        case "unionWrap":
        case "unionFuncEq":
        case "unionNarrow":
        case "unionDisc":
        case "unionKeyGet":
        case "unionIsTag":
        case "unionEq":
          visitUnion(node.unionId);
          break;
        case "fieldAbsent":
          if (node.unionId !== undefined) visitUnion(node.unionId);
          break;
        case "unionRetype":
          visitUnion(node.fromId);
          visitUnion(node.unionId);
          break;
        case "arrayRetype":
          visitUnion(node.unionId);
          break;
        case "yieldExpr":
          if (node.captureCompletion !== undefined) visitType(node.captureCompletion.returnType);
          break;
        case "genResume":
          if (node.rawResult !== undefined) visitType(node.rawResult.record);
          break;
        case "instanceOfValue":
          for (const type of [node.value.type, node.classValue.type]) {
            if (type.kind !== "object" && type.kind !== "classval") continue;
            let root = lowerer.classes.get(type.className);
            if (!root) continue;
            while (root.base) root = root.base;
            valueInstanceOfRoots.add(root.def.name);
          }
          break;
        case "libCall":
          // The general stream representation's child stdio read bridges
          // through the runtime install that boxes both stream classes.
          if (node.fn === "child.stdioStream") {
            visitClass("%Readable");
            visitClass("%Writable");
          }
          // A class declared `extends Array` named by its instanceof test
          // or by X.of / X.from.
          if (node.fn === "array.dynIsClass" && node.args[1]?.kind === "strLit")
            visitClass(node.args[1].value);
          if (node.fn === "array.classConstructAdopt" && node.args[0]?.kind === "strLit")
            visitClass(node.args[0].value);
          break;
        case "dynFrom":
          if (boxedChild(node.value.type)) {
            // A generic child can expose native stdio without importing stream.
            visitClass("%Readable");
            visitClass("%Writable");
          }
          break;
        default:
          // A new node with a named artifact reference must join this switch.
          node satisfies Exclude<
            IrExpr,
            { className: string } | { shapeId: string } | { unionId: string }
          >;
      }
      return true;
    },
    stmt: (node: IrStmt): boolean => {
      switch (node.kind) {
        case "fieldSet":
          visitClass(node.className);
          break;
        case "recordSet":
        case "recordKeySet":
        case "recordKeyDelete":
          visitShape(node.shapeId);
          break;
        default:
          node satisfies Exclude<
            IrStmt,
            { className: string } | { shapeId: string } | { unionId: string }
          >;
      }
      return true;
    },
  };
  // Visit compiler-owned typed storage and executable trees directly, without
  // creating dynamic snapshots of every node's properties and metadata.
  for (const fn of functions) {
    for (const param of fn.params) visitType(param.type);
    visitType(fn.returnType);
    for (const local of fn.locals) visitType(local.type);
    for (const capture of fn.captures ?? []) visitType(capture.type);
    for (const capture of fn.classCaptures ?? []) visitType(capture.type);
    if (fn.generator !== undefined) {
      visitType(fn.generator.yieldT);
      visitType(fn.generator.nextT);
      visitType(fn.generator.resultType);
    }
    everyStmtList(fn.body, visitor);
  }
  for (const global of lowerer.globalsList) visitType(global.type);
  // The builtin error classes ride EVERY module: the runtime's own throws
  // (JSON/dynCheck/regex failures) mint instances of them whether or not
  // user code mentions Error, and the uncaught printer tells Error
  // payloads apart by their preorder interval — which must therefore be
  // part of this program's numbering (backends stamp it into the
  // runtime's vtables at main).
  for (const name of [...RUNTIME_ERROR_CLASSES.keys()]) {
    if (!classNames.has(name)) {
      classNames.add(name);
      pendingClasses.push(name);
    }
  }
  const close = (): void => {
    while (pendingClasses.length > 0 || pendingShapes.length > 0 || pendingUnions.length > 0) {
      while (pendingShapes.length > 0) {
        // Declared fields AND the index-signature value type: an
        // overflow-valued shape (`{ [key: string]: {script?: string} }`)
        // references its value shape through indexValue alone.
        const shape = lowerer.shapes.get(pendingShapes.pop()!);
        if (shape !== undefined) {
          for (const field of shape.fields) visitType(field.type);
          if (shape.indexValue !== undefined) visitType(shape.indexValue);
        }
      }
      while (pendingUnions.length > 0) {
        const union = lowerer.unions.get(pendingUnions.pop()!);
        if (union !== undefined) for (const arm of union.arms) visitType(arm);
      }
      while (pendingClasses.length > 0) {
        const name = pendingClasses.pop()!;
        // Referenced by an emitted type but never registered: collection
        // deferred its diagnostics — a reached reference makes them count
        // (or registers the class with dynamic slots, retryDeferred).
        const info = lowerer.classes.get(name) ?? lowerer.flushDeferredClass(name);
        if (!info) continue;
        for (const field of info.def.fields) visitType(field.type);
        if (info.base) visitClass(info.base.def.name);
        if (info.def.genericOf) visitClass(info.def.genericOf);
        if (lowerer.inHierarchy(info)) {
          let root = info;
          while (root.base) root = root.base;
          const wholeTree = (c: ClassInfo): void => {
            if (valueInstanceOfRoots.has(root.def.name) || lowerer.classCanBeConstructed(c))
              visitClass(c.def.name);
            for (const s of c.subclasses) wholeTree(s);
          };
          wholeTree(root);
        }
      }
    }
  };
  close();
  // An `instanceof` test reads its class's place in a hierarchy, which the
  // test was lowered against because the class has subclasses. When none of
  // them was reached (nothing constructs one), the class would stand alone in
  // the module and the test would name a hierarchy the module does not have:
  // its subclasses join, as declarations. The runtime's emitter class is a
  // hierarchy member by itself (inHierarchy) and needs none.
  for (const name of instanceOfTargets) {
    const info = lowerer.classes.get(name);
    if (!info || info.base || info.subclasses.length === 0 || info.builtinEmitter === true)
      continue;
    if (info.subclasses.some((sub) => classNames.has(sub.def.name))) continue;
    for (const sub of info.subclasses) visitClass(sub.def.name);
  }
  close();
  const reachable = lowerer.reachableForArtifacts ?? lowerer.reachable;
  return {
    classes: lowerer
      .classesInTableOrder()
      .map((c) => c.def)
      .filter((def) => classNames.has(def.name))
      .map((def): IrClassDef => {
        if (!def) throw new InternalCompilerError("missing reachable class definition");
        // Generic-class instantiations bypass the reachability gate
        // (demand-driven — every member of a demanded instantiation
        // lowers; see lowerClassMembers), so their defs keep every
        // method: the emitted functions all exist. ABSTRACT entries ride
        // the same rule (noteVirtualEdge marks the abstract declarer, so
        // a dispatched slot keeps its declaration; an unreferenced one
        // drops and the root-most CONCRETE declaration owns the slot).
        const className = def.name;
        const methods =
          reachable === null || def.genericOf !== undefined
            ? (def.methods ?? [])
            : (def.methods?.filter((m) => reachable.has(`%${className}.${m}`)) ?? []);
        const abstractMethods = def.abstractMethods?.filter((m) => methods.includes(m)) ?? [];
        const rest = { ...def };
        if (methods.length > 0) rest.methods = methods;
        else delete rest.methods;
        if (abstractMethods.length > 0) rest.abstractMethods = abstractMethods;
        else delete rest.abstractMethods;
        return rest;
      }),
    // Ids come from what each shape and union is (keyedHelperName), so
    // ordering by id gives every lowering order the same module.
    records: lowerer.shapes.shapes
      .filter((r) => shapeIds.has(r.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    unions: lowerer.unions.unions
      .filter((u) => unionIds.has(u.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

/** Registers every DIRECT top-level `const`/`let` of a file as a module
 * global (stable storage: cross-module live bindings, and functions can
 * reference them without capture). Block-scoped vars inside nested
 * statements keep their different symbols and stay locals. */
/** JS collection failures defer to runtime fences: the registration's
 * diagnostics move off the build (into lowerer.runtimeFences) — the declaring
 * statement re-fails during init lowering and compiles to the
 * runtimeFence trap there, and every use site cascades to its own trap.
 * TypeScript files keep eager collection reports. */
function deferJsCollectionDiags(lowerer: Lowerer, sf: ts.SourceFile, diagsBefore: number): void {
  if (!isJsSourceFile(sf)) return;
  const captured = lowerer.diags.splice(diagsBefore);
  const ice = captured.filter((d) => d.code === "SC9001");
  for (const d of ice) lowerer.diags.push(d);
  for (const d of captured) if (d.code !== "SC9001") lowerer.runtimeFences.push(d);
}

/** A scalar-literal expression a single-value `module.exports =` can carry
 * without any declaration to alias to: string/number/boolean literals,
 * substitution-free templates, and negated numbers. */
function cjsScalarLiteral(e: ts.Expression): boolean {
  if (ts.isNumericLiteral(e) || ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
    return true;
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return true;
  return (
    ts.isPrefixUnaryExpression(e) &&
    e.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(e.operand)
  );
}

/** `void <literal>`: the unit spelling a conditional or logical arm uses.
 * The file-system shadow only casts a DECLARATOR's own `void <literal>`
 * initializer to the open type (js-void-initializers), so an arm spelled
 * this way reaches the checked arm test as a void expression; `null` and
 * `undefined` arms already pass it. */
function isVoidUnit(expression: ts.Expression): boolean {
  return isVoidOfLiteral(withoutParenthesesTypeWrappers(expression));
}

/** True when a JS file-scope declaration's initializer provably LOWERS to
 * a checked-dynamic (or unit) value, so a DYN module global can hold it:
 * no initializer, a unit literal, or a checker-`any` call/member/
 * identifier read (any-typed operations lower through the checked-dynamic tree in JS).
 * User-class `new` expressions stay OUT even when checker-any (`new Anon.Sub()` over
 * an expando class member constructs a TYPED instance — corpus 2032), as
 * does everything else (object/array literals have their own rules;
 * typed-but-unmappable initializers keep the %init-local adoption). */
function checkedGlobalReference(lowerer: Lowerer, expression: ts.Expression): boolean {
  // A JavaScript read of the standard library's Buffer constructor AS A
  // VALUE — `Buffer`, `globalThis.Buffer`, and the alias spellings
  // stdlibGlobalNameOf resolves — lowers to the checked-dynamic
  // `buffer.constructor` (property-access.ts's builtinGlobalValue): the
  // runtime's "Buffer as a value", whose statics apply Node's argument
  // handling. A shared module binding holds it like any other checked
  // value, so an exported alias (`export let BufferRuntime =
  // globalThis.Buffer ?? portableBuffer`) keeps a DYN module global;
  // the %init-local adoption it used to get left every importing module
  // with no binding for the name at all (#5704).
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expression)) &&
    lowerer.isStdlibGlobal(expression, "Buffer")
  )
    return true;
  if (ts.isIdentifier(expression)) return lowerer.globalOf(expression)?.type.kind === "dyn";
  if (
    !ts.isPropertyAccessExpression(expression) ||
    !ts.isIdentifier(expression.name) ||
    !ts.isIdentifier(expression.expression)
  )
    return false;
  const root = lowerer.checker.getSymbolAtLocation(expression.expression);
  const namespace = root && root.declarations.some(ts.isNamespaceImport);
  return (
    (namespace ||
      lowerer.cjsLocalModuleBindingOf(expression.expression) ||
      lowerer.cjsWholeExportMemberOf(expression.expression, expression.name.text)) &&
    lowerer.globalOf(expression.name)?.type.kind === "dyn"
  );
}

/** Whether a function the module declares apart from its start reads the
 * file-scope binding `name`: a function declaration, or a member of a
 * class (their bodies lower on their own and reach the binding only
 * through module storage), or code another module runs (an exported
 * binding). An arrow or function expression of the module's start captures
 * the binding where it is. A read counts however it is spelled: a plain
 * name, an object shorthand, an export list entry (bindingSymbolAt). */
function sharedJsBinding(lowerer: Lowerer, sf: ts.SourceFile, name: ts.Identifier): boolean {
  const symbol = lowerer.checker.getSymbolAtLocation(name);
  if (symbol === undefined) return false;
  const statement = name.parent?.parent?.parent;
  if (
    statement !== undefined &&
    ts.isVariableStatement(statement) &&
    statement.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  )
    return true;
  let shared = false;
  ts.walkPreorder(sf, (node) => {
    if (shared) return "stop";
    if (!ts.isIdentifier(node) || node === name || node.text !== name.text) return undefined;
    let declared = false;
    for (let p: ts.Node | undefined = node.parent; p !== undefined && !declared; p = p.parent)
      declared =
        ts.isFunctionDeclaration(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isConstructorDeclaration(p) ||
        ts.isGetAccessorDeclaration(p) ||
        ts.isSetAccessorDeclaration(p) ||
        ts.isExportSpecifier(p) ||
        ts.isExportAssignment(p);
    if (declared && bindingSymbolAt(lowerer, node) === symbol) shared = true;
    return undefined;
  });
  return shared;
}

/** The binding an identifier reads, where the checker's symbol at the
 * identifier is not the binding's own: the name of an object shorthand
 * (`{ state }`: the symbol there is the property's) and the name of an
 * export list entry (`export { state }`: the symbol there is the export's
 * alias). */
function bindingSymbolAt(lowerer: Lowerer, node: ts.Identifier): ts.Symbol | undefined {
  const parent = node.parent;
  if (parent !== undefined && ts.isShorthandPropertyAssignment(parent) && parent.name === node)
    return (
      lowerer.checker.getShorthandAssignmentValueSymbol(parent) ??
      lowerer.checker.getSymbolAtLocation(node)
    );
  const symbol = lowerer.checker.getSymbolAtLocation(node);
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
    ? lowerer.checker.getAliasedSymbol(symbol)
    : symbol;
}

/** An object or array literal of plain data written inline, as one arm of
 * an untyped conditional or logical initializer (`globalThis[KEY] ?? {
 * marks: [] }`): beside a checked arm the literal is built as a checked
 * object, so the binding holds a checked value whichever arm runs. Every
 * property is a non-computed assignment or a shorthand method (a
 * function-valued field, which the object lowering spells as a closure),
 * and every value is itself such a literal or has a type the
 * checked-dynamic tree can hold. */
function jsDynDataLiteral(lowerer: Lowerer, init: ts.Expression): boolean {
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  /** Whether the checked-dynamic tree holds a value of the node's type. */
  const heldType = (node: ts.Node): boolean => {
    const type = lowerer.mapTypeOf(lowerer.typeOf(node));
    return (
      type === null ||
      type.kind === "dyn" ||
      canConvertToDyn(
        type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    );
  };
  const held = (value: ts.Expression | ts.MethodDeclaration): boolean => {
    // `{ from(input) { ... } }` in a JavaScript file is a method, not a
    // property assignment: the object lowering gives it the closure
    // `lowerLambda` builds, so it rides the function-valued rule.
    if (ts.isMethodDeclaration(value))
      return (
        !ts.isComputedPropertyName(value.name) &&
        !value.typeParameters?.nodes.length &&
        heldType(value)
      );
    return jsDynDataLiteral(lowerer, value) || heldType(value);
  };
  if (ts.isObjectLiteralExpression(e))
    return e.properties.nodes.every(
      (p) =>
        (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && held(p.initializer)) ||
        (ts.isMethodDeclaration(p) && held(p)),
    );
  if (ts.isArrayLiteralExpression(e))
    return e.elements.nodes.every(
      (element) =>
        !ts.isSpreadElement(element) && !ts.isOmittedExpression(element) && held(element),
    );
  return false;
}

function jsDynHoldableInitializer(
  lowerer: Lowerer,
  init: ts.Expression | undefined,
  /** Also the forms a binding takes only when a separately declared
   * function reads it (sharedJsBinding): an untyped computed read, a
   * literal of plain data beside a checked arm, an assignment into an
   * untyped member. A binding only its module's own start reads keeps the
   * local it has. */
  shared = false,
): boolean {
  if (init === undefined) return true;
  if (isNativeProxyInitializer(lowerer, init)) return true;
  // The cast the file-system shadow serves for `var v = void 0`
  // (js-void-initializers.ts) holds undefined, as the identifier below does.
  if (isVoidLiteralCast(init)) return true;
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (checkedGlobalReference(lowerer, e)) return true;
  if (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    ["freeze", "seal", "preventExtensions"].includes(e.expression.name.text) &&
    lowerer.stdlibGlobalMember(e.expression, "Object") !== null &&
    e.arguments.nodes[0] &&
    ts.isArrayLiteralExpression(e.arguments.nodes[0])
  )
    return true;
  // The built-in Array constructor can create an evolving array whose
  // inferred element type has no native mapping. Its checked reference
  // must remain shared with separately declared functions and aliases.
  if (
    (ts.isCallExpression(e) || ts.isNewExpression(e)) &&
    lowerer.isStdlibGlobal(e.expression, "Array")
  )
    return true;
  // JavaScript process streams lower to native checked handles even when
  // their declared method overloads prevent a structural type mapping.
  // Register the shared slot before separately declared functions lower.
  if (ts.isPropertyAccessExpression(e)) {
    const member = lowerer.stdlibGlobalMember(e, "process");
    if (member === "stdin" || member === "stdout" || member === "stderr") return true;
    if (
      e.name.text === "constructor" &&
      lowerer.checker.getCallSignatures(lowerer.typeOf(e.expression)).length > 0
    )
      return true;
  }
  if (e.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(e) && e.text === "undefined") return true;
  // The arms of a conditional or logical expression: checked values, or
  // strings, numbers and booleans, which box into the checked-dynamic
  // result (`const APP_NAME = config.name || "pi"`), or the unit values a
  // checked slot holds as unit arms (`const hostBuffer = hasBuffer ?
  // globalThis.Buffer : void 0` — the portable-fallback spelling #5704
  // reports).
  const arm = (x: ts.Expression): boolean => {
    if (jsDynHoldableInitializer(lowerer, x, shared)) return true;
    if (isVoidUnit(x)) return true;
    const kind = lowerer.mapTypeOf(lowerer.typeOf(x))?.kind;
    return kind === "string" || kind === "f64" || kind === "bool";
  };
  // A literal of plain data beside a checked arm (`globalThis[KEY] ?? {
  // marks: [] }`): the checked arm makes the whole expression checked, and
  // the literal is built as a checked object.
  const arms = (a: ts.Expression, b: ts.Expression): boolean =>
    (arm(a) && arm(b)) ||
    (shared &&
      ((jsDynHoldableInitializer(lowerer, a, shared) && jsDynDataLiteral(lowerer, b)) ||
        (jsDynDataLiteral(lowerer, a) && jsDynHoldableInitializer(lowerer, b, shared))));
  // An assignment into an untyped member (`globalThis[KEY] ??= new Map()`,
  // the process-wide singleton idiom): the expression is the value the
  // member holds, and an untyped member holds a checked value.
  if (
    shared &&
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
      e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
      e.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
      e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken)
  ) {
    let target: ts.Expression = e.left;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (
      (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
      (lowerer.typeOf(target).flags & ts.TypeFlags.Any) !== 0
    )
      return true;
  }
  if (ts.isConditionalExpression(e)) return arms(e.whenTrue, e.whenFalse);
  if (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      e.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    return arms(e.left, e.right);
  }
  // A member of a checked module value is itself checked, including a
  // callable whose inferred overloads cannot describe one native ABI.
  if (
    (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) &&
    ts.isIdentifier(e.expression) &&
    lowerer.globalOf(e.expression)?.type.kind === "dyn"
  )
    return true;
  if (ts.isPropertyAccessExpression(e)) {
    const member = nsMemberIdentOf(lowerer, e);
    if (
      member &&
      (lowerer.globalOf(member)?.type.kind === "dyn" || lowerer.genericFnOf(member)?.implicitParams)
    )
      return true;
  }
  // Optional callable reads (for example descriptor?.get) can be held in
  // the same checked slot as a callable. Their nullish arm must remain
  // observable by functions declared outside the module initializer.
  if (
    ts.isPropertyAccessExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isCallExpression(e)
  ) {
    const fallback =
      lowerer.mapTypeOf(lowerer.typeOf(e)) ?? dynFallbackType(lowerer, e, lowerer.typeOf(e));
    if (
      fallback?.kind === "func" &&
      canBoxFuncIntoDyn(
        fallback,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    )
      return true;
    const arms =
      fallback?.kind === "union" ? lowerer.unions.get(fallback.unionId)?.arms : undefined;
    if (
      arms?.some((arm) => arm.kind === "func") &&
      arms.every(
        (arm) =>
          isUnitType(arm) ||
          (arm.kind === "func" &&
            canBoxFuncIntoDyn(
              arm,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )),
      )
    )
      return true;
  }
  if (
    (ts.isFunctionExpression(e) || ts.isArrowFunction(e)) &&
    !e.typeParameters?.nodes.length &&
    isJsSourceFile(ts.getSourceFileOfNode(e))
  )
    return true;
  if (ts.isIdentifier(e) || ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
    if (ts.isIdentifier(e)) {
      if (lowerer.globalOf(e)?.type.kind === "dyn") return true;
      const signature = lowerer.isTopLevelFnSymbol(e) ? lowerer.fnSigOf(e) : null;
      if (
        signature &&
        canBoxFuncIntoDyn(
          funcTypeFromParamShapes(signature.params, signature.returnType),
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        )
      )
        return true;
    }
    const type =
      lowerer.mapTypeOf(lowerer.typeOf(e)) ?? dynFallbackType(lowerer, e, lowerer.typeOf(e));
    if (
      type?.kind === "func" &&
      canBoxFuncIntoDyn(
        type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    )
      return true;
  }
  if (
    (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e) || ts.isIdentifier(e)) &&
    (lowerer.typeOf(e).flags & ts.TypeFlags.Any) !== 0
  ) {
    return true;
  }
  // An untyped computed read (`globalThis[KEY]`) yields a checked value too.
  if (
    shared &&
    ts.isElementAccessExpression(e) &&
    (lowerer.typeOf(e).flags & ts.TypeFlags.Any) !== 0
  ) {
    return true;
  }
  // A CALL whose inferred type has no static mapping and whose residue
  // falls to the checked-dynamic kind (`const exec = common.mustCall(() =>
  // ... exec ...)` — the wrapper's rest-args type is not checker-`any`,
  // but the VALUE lowers through the checked-dynamic tree the same way): registering the
  // dyn global BEFORE the initializer lowers is what lets the callback
  // capture the binding itself — the Node-suite self-referential-const
  // idiom. Non-dyn residues (pure single-signature function types, typed
  // arrays) keep their static stories.
  if (ts.isCallExpression(e)) {
    const t = lowerer.typeOf(e);
    if (lowerer.mapTypeOf(t) === null && dynFallbackType(lowerer, e, t)?.kind === "dyn")
      return true;
  }
  return false;
}

/** A JavaScript default-export object literal holding a class the program
 * could not lower (`export default { parse, TomlDate }` where TomlDate
 * extends an unsupported base): the literal narrows that member away, its
 * diagnostics deferred to the reads that reach it, so the binding's type
 * drops it too. Otherwise the module's own initialization would fail the
 * width check against members no build can supply. */
function withoutRejectedClassMembers(
  lowerer: Lowerer,
  expression: ts.Expression,
  type: IrType,
): IrType {
  let literal = expression;
  while (ts.isParenthesizedExpression(literal)) literal = literal.expression;
  if (!ts.isObjectLiteralExpression(literal) || type.kind !== "record") return type;
  const shape = lowerer.shapes.get(type.shapeId);
  if (!shape || shape.tuple) return type;
  const rejected = (t: IrType): boolean =>
    t.kind === "classval" &&
    !lowerer.classes.has(t.className) &&
    lowerer.deferredClassByName.has(t.className);
  if (!shape.fields.some((f) => rejected(f.type))) return type;
  const kept = shape.fields.filter((f) => !rejected(f.type));
  const shapeId = lowerer.shapes.intern(
    kept.map((f) => ({ ...f })),
    false,
    shape.indexValue,
  );
  return { kind: "record", shapeId };
}

/** The type of the snapshot `module.exports = <identifier>` stores, or
 * null when the identifier needs no snapshot: a split require re-export,
 * a class/function/builtin alias, or a binding with its own module
 * storage all resolve through alias plumbing (lowerCjsSingleValueExport). */
function cjsIdentExportSnapshotType(lowerer: Lowerer, id: ts.Identifier): IrType | null {
  if (splitRequireBindingOfIdent(lowerer, id) !== null) return null;
  // A require or import binding of a single-value module names that
  // module's own export value, which the export statement neither
  // evaluates nor stores (lowerCjsSingleValueExport): registering a slot
  // here would leave requirers reading a global nothing ever writes.
  const dep = lowerer.cjsModuleBindingDepOf(id);
  if (dep !== null && !cjsNamespaceModule(lowerer, dep)) return null;
  const sym = lowerer.resolveValueSymbol(id);
  if (sym === null) return null;
  if (
    lowerer.classBySymbol.has(sym) ||
    lowerer.fnSigsBySymbol.has(sym) ||
    lowerer.genericFnsBySymbol.has(sym) ||
    lowerer.globalsBySymbol.has(sym) ||
    lowerer.isStdlibSymbol(sym)
  )
    return null;
  // Hoisted declarations may not have registered yet when the export
  // statement comes first; they are alias plumbing all the same.
  if (
    sym.declarations.some(
      (d) => ts.isSourceFile(d) || ts.isFunctionDeclaration(d) || ts.isClassDeclaration(d),
    )
  )
    return null;
  const strict = lowerer.typeOf(id);
  return lowerer.mapTypeOf(strict) ?? dynFallbackType(lowerer, id, strict);
}

/** Register the export globals of a module whose whole export is chosen at
 * run time between statically known tables (react/index.js's conditional
 * `module.exports = require(...)`): each table member gets one slot here,
 * typed by the module's own export symbol (the checker's union over the
 * branches), and the assignment statements fill the slots from whichever
 * branch ran. Importers then read the slots exactly as they read any
 * CommonJS export member. */
function registerCjsConditionalWholeExportGlobals(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  tag: string,
): void {
  const targets = cjsConditionalWholeExportTargetsOf(lowerer, sf);
  if (targets === null) return;
  const first = targets[0]!;
  const slots = new Map<string, IrGlobal>();
  for (const name of first.names) {
    const diagsBefore = lowerer.diags.length;
    try {
      // The member's symbol may be declared by any arm's table (a name only
      // a later table exports — `act` of React 19's development build).
      let symbol = lowerer.cjsModuleExportSymbol(sf, name);
      for (const target of targets) {
        if (symbol !== undefined) break;
        symbol = lowerer.cjsModuleExportSymbol(target.req.dep, name);
      }
      if (symbol === undefined) continue;
      const strict = lowerer.checker.getTypeOfSymbol(symbol);
      let t = lowerer.mapTypeOf(strict) ?? dynFallbackType(lowerer, first.assign, strict);
      if (!t || t.kind === "void") {
        lowerer.badType(first.assign, strict);
        continue;
      }
      // A branch table that may finish without assigning the member leaves
      // it absent from this module's exports object too: the slot holds the
      // undefined arm, so the chosen branch's own slot converts into it.
      const mayBeAbsent = targets.some((entry) =>
        cjsExportIsRuntimeOptional(lowerer, entry.req.dep, name),
      );
      if (mayBeAbsent) t = cjsMaybeAbsentExportType(lowerer, t);
      // A member one arm's table lacks entirely (React 19's `act`, which only
      // the development build exports) is absent when that arm runs, as it is
      // in Node: the slot admits undefined too, so a read before the arm that
      // has the member does not see garbage.
      const missingSomewhere = targets.some((target) => !target.ownNames.includes(name));
      // The same widening as the runtime-optional case: it leaves a
      // checked-dynamic slot dynamic (a union cannot hold a dyn arm) and
      // handles unions, unit types and generators.
      if (missingSomewhere) t = cjsMaybeAbsentExportType(lowerer, t);
      // Modules that re-export the same tables share the checker's
      // synthesized member symbols, so each module's slot is keyed by the
      // module (and its statements and importers look it up that way). The
      // symbol keys stay as the fallback for every other resolution path;
      // the first module to register a shared symbol owns it.
      const g: IrGlobal = { id: `%g.${tag}%export.${name}`, name, type: t, mutable: false };
      slots.set(name, g);
      if (mayBeAbsent) lowerer.runtimeOptionalGlobals.add(g);
      if (mayBeAbsent || missingSomewhere) noteVarGlobalEntryInit(lowerer, sf, g);
      if (lowerer.globalsBySymbol.has(symbol)) continue;
      lowerer.globalsBySymbol.set(symbol, g);
      if (mayBeAbsent) lowerer.runtimeOptionalBindingTypes.set(symbol, g.type);
      for (const d of symbol.declarations) lowerer.globalsByDeclNode.set(d, g);
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      deferJsCollectionDiags(lowerer, sf, diagsBefore);
    }
  }
  if (slots.size > 0) {
    lowerer.cjsConditionalWholeExportGlobals.set(sf, slots);
    // The branch statement stores the 1-based index of the table it took;
    // 0 means the module has not chosen yet. A table member written later
    // forwards into these slots when they belong to the chosen table.
    const select: IrGlobal = {
      id: `%g.${tag}%exportSelect`,
      name: "%exportSelect",
      type: F64,
      mutable: true,
    };
    lowerer.cjsConditionalWholeExportSelectGlobals.set(sf, select);
    lowerer.globalsList.push(select);
  }
  for (const g of slots.values()) lowerer.globalsList.push(g);
}

/** Register the one checked-dynamic `module.exports` slot of a module whose
 * whole export a run-time write chooses (a UMD wrapper or a condition that
 * replaces a single value). Node starts the module with an empty exports
 * object, so the slot holds a checked-dynamic empty object from module entry;
 * every `module.exports = value` write stores the value Node stores, and
 * importers (require, default import) read the slot. */
function registerCjsRuntimeWholeExportValueGlobals(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  tag: string,
): void {
  if (!lowerer.cjsRuntimeWholeExportModule(sf)) return;
  const g: IrGlobal = {
    id: `%g.${tag}%exportValue`,
    name: "module.exports",
    type: DYN,
    mutable: true,
  };
  lowerer.cjsRuntimeWholeExportValueGlobals.set(sf, g);
  lowerer.globalsList.push(g);
  // What module.exports holds when the module finishes evaluating: the value
  // Node binds an ESM default import to. A replacement the module performs
  // later does not change it.
  const snapshot: IrGlobal = {
    id: `%g.${tag}%exportSnapshot`,
    name: "%exportSnapshot",
    type: DYN,
    mutable: true,
  };
  lowerer.cjsRuntimeExportSnapshotGlobals.set(sf, snapshot);
  lowerer.globalsList.push(snapshot);
}

/** Register the forwarding edges a conditional whole export needs: Node's
 * `module.exports = require("./prod.cjs")` makes the conditional module's
 * export object the table's own exports object, so a member the table
 * assigns later (through a function it exported, say) is visible to the
 * conditional module's requirers. Each edge names the table's member global
 * (the one its writes update), the conditional module's selection global, and
 * the value that selects this table. Runs after every file's globals exist,
 * since the edge is keyed by the table's registered global. */
function collectCjsConditionalExportMirrors(lowerer: Lowerer, parts: FileParts[]): void {
  for (const fp of parts) {
    const sf = fp.sf;
    const targets = cjsConditionalWholeExportTargetsOf(lowerer, sf);
    if (targets === null) continue;
    const select = lowerer.cjsConditionalWholeExportSelectGlobals.get(sf);
    if (select === undefined) continue;
    targets.forEach((target, index) => {
      // Only the members this arm's table owns: it is the exports object
      // Node handed out, and a member it lacks stays absent.
      for (const name of target.ownNames) {
        const slot = lowerer.cjsConditionalWholeExportSlotOf(sf, name);
        if (slot !== null)
          addCjsConditionalExportMirror(lowerer, target.req.dep, name, select, index + 1, slot);
      }
    });
  }
  // A conditional module alias (`l = require("./a")` in one arm, `l =
  // require("./b")` in the other) holds the table's own exports object in
  // Node, so a member the table assigns after the write shows through `l`.
  for (const [symbol, slots] of lowerer.cjsConditionalAliasGlobals) {
    const alias = cjsConditionalAliasOf(lowerer, symbol);
    const select = lowerer.cjsConditionalAliasSelectGlobals.get(symbol);
    if (alias === null || select === undefined) continue;
    alias.writes.forEach((write, index) => {
      for (const [name, slot] of slots)
        addCjsConditionalExportMirror(lowerer, write.req.dep, name, select, index + 1, slot);
    });
  }
}

/** Forward writes of table `dep`'s export member `name` into `slot` while
 * `select` holds `selectValue`. */
function addCjsConditionalExportMirror(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  name: string,
  select: IrGlobal,
  selectValue: number,
  slot: IrGlobal,
): void {
  const symbol = lowerer.cjsModuleExportSymbol(dep, name);
  if (symbol === undefined) return;
  const g = lowerer.globalsBySymbol.get(symbol);
  if (g === undefined || g.id === slot.id) return;
  const edges = lowerer.cjsConditionalExportMirrors.get(g.id) ?? [];
  if (
    edges.some(
      (edge) =>
        edge.select === select.id && edge.selectValue === selectValue && edge.slot.id === slot.id,
    )
  )
    return;
  edges.push({ select: select.id, selectValue, slot });
  lowerer.cjsConditionalExportMirrors.set(g.id, edges);
}

/** How many places in the file write the export member `name`: member
 * assignments in any position (statement, chain, nested arm) plus table
 * entries that name it. Sharing an immutable source binding's storage is
 * only sound while the export is written once, so this answers whether the
 * export has any other write that would land on the shared binding. */
function cjsExportMemberWriteCount(lowerer: Lowerer, sf: ts.SourceFile, name: string): number {
  let count = 0;
  ts.walkPreorder(sf, (node) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
      node.operatorToken.kind > ts.SyntaxKind.LastAssignment
    )
      return undefined;
    const left = node.left;
    const target =
      ts.isPropertyAccessExpression(left) &&
      !left.questionDotToken &&
      ts.isIdentifier(left.name) &&
      left.name.text === name
        ? left.expression
        : ts.isElementAccessExpression(left) &&
            ts.isStringLiteralLike(left.argumentExpression) &&
            left.argumentExpression.text === name
          ? left.expression
          : null;
    if (
      target !== null &&
      (isCjsExportsIdentifier(lowerer, target) || isCjsModuleExports(lowerer, target))
    )
      count++;
    return undefined;
  });
  for (const stmt of sf.statements.nodes) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (cjs?.kind !== "table") continue;
    const table = cjs.obj ?? cjsExportTargetLiteral(cjs.expr.right, sf);
    for (const prop of table?.properties?.nodes ?? []) {
      const propName = prop.name;
      if (propName !== undefined && !ts.isComputedPropertyName(propName) && propName.text === name)
        count++;
    }
  }
  return count;
}

/** Register the module global that stores one CommonJS export member: keyed
 * by the checker's export symbol, holding the member's declared type (or the
 * checked-dynamic fallback a JavaScript member without a mapping takes). One
 * `exports.<name> = <value>` / `module.exports.<name> = <value>` statement,
 * table entry or write in the file is enough; the statement lowering assigns
 * the global where the write runs, so only executed writes leave a value. */
function registerCjsExportGlobal(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  tag: string,
  nameNode: ts.Node,
  name: string,
  typeNode: ts.Node,
  mayBeAbsent = false,
): void {
  const diagsBefore = lowerer.diags.length;
  // The module's own member storage by name: an importer of a module whose
  // exports are attached where the checker gives the module symbol no
  // declaration for the member (react.development.js's `exports.x` writes
  // inside a wrapper) reads the member here.
  const note = (g: IrGlobal): void => {
    let byName = lowerer.cjsInFileExportMemberGlobals.get(sf);
    if (byName === undefined) {
      byName = new Map<string, IrGlobal>();
      lowerer.cjsInFileExportMemberGlobals.set(sf, byName);
    }
    byName.set(name, g);
  };
  try {
    // tsgo answers no symbol at the attachment site's NAME (no
    // expando synthesis); the module symbol's exports table still
    // names the member — the same identity use sites resolve.
    const symbol =
      lowerer.checker.getSymbolAtLocation(nameNode) ?? lowerer.cjsModuleExportSymbol(sf, name);
    if (!symbol || lowerer.globalsBySymbol.has(symbol)) return;
    // JS exports whose strict type has no mapping take the
    // checked-dynamic fallback (implicit-any function exports —
    // common/tls's `exports.check = function (certs) {...}` —
    // keep func-ness with dyn pieces; everything else is dyn).
    const strict = lowerer.checker.getTypeOfSymbol(symbol);
    let t = lowerer.mapTypeOf(strict) ?? dynFallbackType(lowerer, nameNode, strict);
    if (!t || t.kind === "void") lowerer.badType(typeNode, strict);
    // A module of a partial require() cycle stores members that are not
    // assigned yet as undefined (a cycle member reading the live exports
    // object sees them, and an export written from such a read stores
    // undefined). Its slots are checked-dynamic so the store is exact; typed
    // reads after the module settles convert at the use.
    const partialCycle = lowerer.program.analysis.partialCjsCycleMembers.has(sf);
    if (partialCycle) t = DYN;
    // An export typed as the empty object literal (tsc's enum output
    // `exports.E || (exports.E = {})` after its `exports.E = void 0`
    // preamble): TS's `{}` admits any later non-nullish value and the
    // export is undefined until then, so it rides checked-dynamic
    // storage like the same-shaped var binding (varBindingType).
    if (t.kind === "record" && isJsSourceFile(sf)) {
      const shape = lowerer.shapes.get(t.shapeId);
      if (shape && shape.fields.length === 0 && !shape.indexValue && !shape.tuple) t = DYN;
    }
    // A member some path leaves unassigned holds undefined where no write
    // ran, exactly what Node's exports object answers there.
    if (mayBeAbsent) t = cjsMaybeAbsentExportType(lowerer, t);
    // An immutable export source shares its live storage and native
    // callable ABI — while this write is the export's only one. A second
    // write (another arm of the same conditional, a later statement) would
    // store through the shared binding and change the source's value, which
    // Node never does: the export object is a copy. Mutable sources always
    // need a separate snapshot slot: later writes to the binding do not
    // change the exported value.
    {
      let rhs: ts.Node = typeNode;
      while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
      if (!partialCycle && ts.isIdentifier(rhs)) {
        const vSym = lowerer.checker.getSymbolAtLocation(rhs);
        const vG = vSym && lowerer.globalsBySymbol.get(vSym);
        if (vG) {
          // An absent-capable member never shares the source's storage: the
          // source's slot has no undefined arm to hold the unassigned state.
          if (!mayBeAbsent && !vG.mutable && cjsExportMemberWriteCount(lowerer, sf, name) === 1) {
            lowerer.globalsBySymbol.set(symbol, vG);
            for (const d of symbol.declarations) lowerer.globalsByDeclNode.set(d, vG);
            note(vG);
            return;
          }
          const g: IrGlobal = {
            id: `%g.${tag}%export.${name}`,
            name,
            type: vG.mutable
              ? mayBeAbsent
                ? cjsMaybeAbsentExportType(lowerer, vG.type)
                : vG.type
              : t,
            mutable: false,
          };
          lowerer.globalsBySymbol.set(symbol, g);
          for (const d of symbol.declarations) lowerer.globalsByDeclNode.set(d, g);
          lowerer.globalsList.push(g);
          if (mayBeAbsent) {
            noteVarGlobalEntryInit(lowerer, sf, g);
            noteCjsAbsentCapableExport(lowerer, symbol, g);
          }
          note(g);
          return;
        }
      }
    }
    const g: IrGlobal = { id: `%g.${tag}%export.${name}`, name, type: t, mutable: false };
    lowerer.globalsBySymbol.set(symbol, g);
    // Importer aliases resolve to a DISTINCT late-bound symbol with
    // the same declaration — key the node too (globalOf's fallback).
    for (const d of symbol.declarations) lowerer.globalsByDeclNode.set(d, g);
    lowerer.globalsList.push(g);
    // The unassigned state is undefined, from module entry (the write that
    // may not run leaves this value in place).
    if (mayBeAbsent) {
      noteVarGlobalEntryInit(lowerer, sf, g);
      noteCjsAbsentCapableExport(lowerer, symbol, g);
    }
    note(g);
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    // diagnostic recorded; the statement lowering poisons too —
    // both defer to the statement's runtime fence in JS files.
    deferJsCollectionDiags(lowerer, sf, diagsBefore);
  }
}

/** Register the member slots of a module-local variable whose value is a
 * require() chosen at run time among statically known export tables
 * (react-dom/server.node.js's `var l, s; if (…) l = require('./legacy') …`).
 * Each write assigns every slot from the table it required; `l.member` reads
 * the slot, so the member answers whichever table the executed branch named.
 * A slot's type is the module's own export member type (the checker's type
 * over the branches), which is exactly what an importer of this module reads
 * from the export global the statement assigns. */
function registerCjsConditionalAliasGlobals(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  tag: string,
): void {
  for (const stmt of sf.statements.nodes) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations.nodes) {
      if (decl.initializer !== undefined || !ts.isIdentifier(decl.name)) continue;
      const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
      if (symbol === undefined) continue;
      const alias = cjsConditionalAliasOf(lowerer, symbol);
      if (alias === null) continue;
      const slots = new Map<string, IrGlobal>();
      let complete = true;
      for (const name of alias.names) {
        const diagsBefore = lowerer.diags.length;
        try {
          // The member's type is the module's own export member type (the
          // checker's type over the branches). A shape the checker does not
          // synthesize an export symbol for keeps the first table's member
          // type; anything unmappable rides checked-dynamic storage.
          const exportSymbol = lowerer.cjsModuleExportSymbol(sf, name);
          let t =
            (exportSymbol === undefined
              ? null
              : lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(exportSymbol))) ??
            cjsExportValueByName(lowerer, alias.writes[0]!.req.dep, name, decl)?.type ??
            DYN;
          // A branch table that may finish without assigning the member
          // leaves it absent from this slot too, so the chosen branch's own
          // slot converts into it.
          const mayBeAbsent = alias.writes.some((write) =>
            cjsExportIsRuntimeOptional(lowerer, write.req.dep, name),
          );
          if (mayBeAbsent) t = cjsMaybeAbsentExportType(lowerer, t);
          const g: IrGlobal = {
            id: `%g.${tag}%alias.${decl.name.text}.${name}`,
            name: `${decl.name.text}.${name}`,
            type: t,
            mutable: false,
          };
          slots.set(name, g);
          lowerer.globalsList.push(g);
          if (mayBeAbsent) {
            lowerer.runtimeOptionalGlobals.add(g);
            noteVarGlobalEntryInit(lowerer, sf, g);
          }
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          deferJsCollectionDiags(lowerer, sf, diagsBefore);
          complete = false;
        }
      }
      // A partial registration would leave reads of the missing member
      // unresolvable; keep the whole alias on its ordinary treatment.
      if (complete && slots.size === alias.names.length) {
        lowerer.cjsConditionalAliasGlobals.set(symbol, slots);
        // The write that ran stores the 1-based index of the table it
        // required; 0 means no write has run. A member that table assigns
        // later forwards into the slots while they are its own.
        const select: IrGlobal = {
          id: `%g.${tag}%alias.${decl.name.text}%select`,
          name: `${decl.name.text}%select`,
          type: F64,
          mutable: true,
        };
        lowerer.cjsConditionalAliasSelectGlobals.set(symbol, select);
        lowerer.globalsList.push(select);
      }
    }
  }
}

/** The if statements whose arms contain `node`, innermost first, when the
 * node is evaluated as part of the module's own initializer: every step to
 * the source file either evaluates unconditionally (a statement-list entry,
 * an assignment's right side, a comma operand, a call's argument, an
 * immediately-invoked function's body) or is an `if` arm the member's own
 * writes cover. Null when a step could skip it — a loop, a switch, a try,
 * a `&&`/`||`/`??` operand, a conditional expression, or a function nothing
 * invokes at this position. */
function cjsInitPathOf(node: ts.Node, sf: ts.SourceFile): ts.IfStatement[] | null {
  const ifs: ts.IfStatement[] = [];
  let cur: ts.Node = node;
  for (;;) {
    const parent: ts.Node | undefined = cur.parent;
    if (parent === undefined) return null;
    if (parent === sf) return ifs;
    if (ts.isIfStatement(parent)) {
      if (parent.thenStatement !== cur && parent.elseStatement !== cur) return null;
      ifs.push(parent);
      cur = parent;
      continue;
    }
    if (
      ts.isBlock(parent) ||
      ts.isExpressionStatement(parent) ||
      ts.isVariableStatement(parent) ||
      ts.isVariableDeclarationList(parent) ||
      ts.isParenthesizedExpression(parent)
    ) {
      cur = parent;
      continue;
    }
    if (ts.isVariableDeclaration(parent)) {
      if (parent.initializer !== cur) return null;
      cur = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (
        (op === ts.SyntaxKind.EqualsToken && parent.right === cur) ||
        op === ts.SyntaxKind.CommaToken
      ) {
        cur = parent;
        continue;
      }
      return null;
    }
    if (ts.isCallExpression(parent)) {
      if (parent.arguments.nodes.some((arg) => arg === cur)) {
        cur = parent;
        continue;
      }
      if (withoutParentheses(cur as ts.Expression) === withoutParentheses(parent.expression)) {
        cur = parent;
        continue;
      }
      return null;
    }
    if (ts.isFunctionLike(parent)) {
      if (!ts.isFunctionExpression(parent) && !ts.isArrowFunction(parent)) return null;
      cur = parent;
      continue;
    }
    return null;
  }
}

/** Whether every terminal arm of the if/else chain starting at `head`
 * contains one of the member's `writes`. */
function cjsIfCoversWrites(head: ts.IfStatement, writes: readonly ts.Node[]): boolean {
  const arms: ts.Node[] = [];
  let cur = head;
  for (;;) {
    arms.push(cur.thenStatement);
    const otherwise = cur.elseStatement;
    if (otherwise === undefined) return false;
    if (ts.isIfStatement(otherwise)) {
      cur = otherwise;
      continue;
    }
    arms.push(otherwise);
    break;
  }
  return arms.every((arm) =>
    writes.some((write) => {
      for (let p: ts.Node | undefined = write.parent; p !== undefined; p = p.parent)
        if (p === arm) return true;
      return false;
    }),
  );
}

/** Whether a `return` in a statement list around `node` can leave the
 * initializer before the write runs (an early return ends a CommonJS
 * module's evaluation, and a require then answers the partial exports). */
function cjsEarlyReturnBefore(node: ts.Node, sf: ts.SourceFile): boolean {
  for (let cur: ts.Node = node; cur !== sf;) {
    const parent: ts.Node | undefined = cur.parent;
    if (parent === undefined) return false;
    if (parent === sf || ts.isBlock(parent)) {
      const list = parent === sf ? sf.statements.nodes : (parent.statements?.nodes ?? []);
      const at = list.indexOf(cur as never);
      for (let i = 0; i < at; i++) if (ts.isReturnStatement(list[i]!)) return true;
    }
    cur = parent;
  }
  return false;
}

/** Whether the module's own evaluation assigns the export member these
 * writes name on every path that reaches the end of its body: each write
 * sits where the initializer evaluates, every arm of the if/else chain
 * around it writes the member too, and no earlier `return` leaves first.
 * A member some path leaves unassigned is absent from the exports object
 * there, and a read of it is undefined. */
function cjsMemberAlwaysAssigned(
  writes: readonly ts.BinaryExpression[],
  sf: ts.SourceFile,
): boolean {
  if (writes.length === 0) return false;
  const ifs = new Set<ts.IfStatement>();
  for (const write of writes) {
    const path = cjsInitPathOf(write, sf);
    if (path === null) return false;
    if (cjsEarlyReturnBefore(write, sf)) return false;
    for (const branch of path) ifs.add(branch);
  }
  for (const branch of ifs) if (!cjsIfCoversWrites(branch, writes)) return false;
  return true;
}

/** Mark an export member's slot as runtime-optional: its storage holds the
 * undefined arm where no write ran, even though the checker's type for the
 * member names no undefined (its JavaScript assigns the member on some
 * paths only). Presence tests then read the storage tag instead of trusting
 * that type, exactly as they do for an unchecked indexed read. */
function noteCjsAbsentCapableExport(lowerer: Lowerer, symbol: ts.Symbol, g: IrGlobal): void {
  lowerer.runtimeOptionalGlobals.add(g);
  lowerer.runtimeOptionalBindingTypes.set(symbol, g.type);
}

/** The slot type of an export member the module may leave unassigned: the
 * member's own type with the undefined arm Node's exports object holds
 * where no write ran (checked-dynamic where the undefined arm has no union
 * home). */
function cjsMaybeAbsentExportType(lowerer: Lowerer, t: IrType): IrType {
  if (t.kind === "dyn") return t;
  if (t.kind === "void" || isUnitType(t) || t.kind === "generator") return DYN;
  if (t.kind === "union") return lowerer.withUndefinedArmOf(t) ?? DYN;
  return lowerer.withUndefinedArm(t);
}

/** Register the export member globals of writes that are not top-level
 * export statements: `if (cond) { exports.now = … } else { exports.now = … }`
 * (scheduler's shape), writes inside functions, and loops. Node's exports
 * object takes a member write in any position, and a module that never
 * replaces `module.exports` and never rebinds `exports` keeps the object
 * every requirer reads, so each name the file writes gets the storage its
 * write already looks for (cjsExportMemberWriteGlobalOf). The write itself
 * assigns the global where it runs, so only the branch that executed leaves
 * a value — Node's answer, not a merge of every path. A member whose writes
 * need not run before the module ends (a branch that may not be taken, a
 * function nothing calls during evaluation) is absent there, so its slot
 * starts out holding undefined. */
function registerNestedCjsExportMembers(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  tag: string,
  topStmts: ts.Statement[],
): void {
  // A module that replaces its export object has no static table: its
  // importers read whichever object the path produced. Those writes keep
  // their existing treatment.
  if (!cjsModuleKeepsOriginalExports(lowerer, sf)) return;
  // Statements the top-level machinery owns: their members register there
  // (with the discard rules that follow a later `module.exports =`), and a
  // second pass here would resurrect a member Node discards.
  const owned = new Set<ts.Node>(topStmts.filter((stmt) => cjsExportAssignmentOf(stmt) !== null));
  const writesByName = new Map<string, { name: ts.Identifier; writes: ts.BinaryExpression[] }>();
  ts.walkPreorder(sf, (node) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(node.left) ||
      node.left.questionDotToken !== undefined ||
      !ts.isIdentifier(node.left.name)
    )
      return undefined;
    for (let p: ts.Node | undefined = node; p !== undefined && p !== sf; p = p.parent)
      if (owned.has(p)) return undefined;
    const recv = node.left.expression;
    if (!isCjsExportsIdentifier(lowerer, recv) && !isCjsModuleExports(lowerer, recv))
      return undefined;
    const name = node.left.name.text;
    const entry = writesByName.get(name);
    if (entry === undefined) writesByName.set(name, { name: node.left.name, writes: [node] });
    else entry.writes.push(node);
    return undefined;
  });
  for (const { name, writes } of writesByName.values()) {
    const first = writes[0]!;
    registerCjsExportGlobal(
      lowerer,
      sf,
      tag,
      name,
      name.text,
      first.right,
      !cjsMemberAlwaysAssigned(writes, sf),
    );
  }
}

/** Whether the module keeps the exports object Node hands it: nothing
 * rebinds `exports`, and nothing replaces `module.exports` except the
 * `exports = module.exports = {}` reset, which leaves a static table. */
function cjsModuleKeepsOriginalExports(lowerer: Lowerer, sf: ts.SourceFile): boolean {
  let keeps = true;
  ts.walkPreorder(sf, (node) => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
      return undefined;
    let left = node.left;
    while (ts.isParenthesizedExpression(left)) left = left.expression;
    if (isCjsExportsIdentifier(lowerer, left)) {
      keeps = false;
      return "stop";
    }
    if (isCjsModuleExports(lowerer, left)) {
      if (ts.isExpressionStatement(node.parent) && isFreshExportsReset(lowerer, node.parent))
        return undefined;
      keeps = false;
      return "stop";
    }
    return undefined;
  });
  return keeps;
}

/** An export member that stores a JavaScript binding the widening scan found
 * (analyzeJsWidenedBindings) holds checked-dynamic values. The member's slot
 * was registered from the checker's type for `exports.<name>`, which follows
 * the binding's initializer; the program's later write stored a value that
 * type does not admit, and a store into that slot would check the value back
 * into it and throw. Node's exports object holds whatever the binding holds,
 * so the slot is checked-dynamic too. Runs after the widening scan and before
 * any module init lowers. */
export function widenCjsExportsOfWidenedBindings(
  lowerer: Lowerer,
  parts: readonly FileParts[],
): void {
  for (const { sf } of parts) {
    if (!isJsSourceFileName(sf.fileName) || sf.isDeclarationFile) continue;
    if (
      !lowerer.cjsInFileExportMemberGlobals.has(sf) &&
      !lowerer.cjsConditionalWholeExportGlobals.has(sf)
    )
      continue;
    ts.walkPreorder(sf, (node) => {
      if (
        !ts.isBinaryExpression(node) ||
        node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(node.left) ||
        node.left.questionDotToken !== undefined ||
        !ts.isIdentifier(node.left.name)
      )
        return undefined;
      const recv = node.left.expression;
      if (!isCjsExportsIdentifier(lowerer, recv) && !isCjsModuleExports(lowerer, recv))
        return undefined;
      let rhs: ts.Node = node.right;
      while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
      if (!ts.isIdentifier(rhs)) return undefined;
      const source = lowerer.checker.getSymbolAtLocation(rhs);
      if (source === undefined || !lowerer.jsWidenedBindings.has(source)) return undefined;
      const name = node.left.name.text;
      const member = lowerer.cjsInFileExportMemberGlobals.get(sf)?.get(name);
      if (member !== undefined) member.type = DYN;
      const whole = lowerer.cjsConditionalWholeExportGlobals.get(sf)?.get(name);
      if (whole !== undefined) whole.type = DYN;
      return undefined;
    });
  }
  // A conditional wrapper re-exports another module's table
  // (`module.exports = require("./cjs/react.development.js")` behind
  // NODE_ENV): its member slots were typed from the checker's union over the
  // branches, which follows each target's initializer type. Once a target's
  // member is checked-dynamic (above), the wrapper's value is too. A wrapper
  // of a wrapper needs the rounds.
  for (;;) {
    let changed = false;
    for (const { sf } of parts) {
      if (!isJsSourceFileName(sf.fileName) || sf.isDeclarationFile) continue;
      const slots = lowerer.cjsConditionalWholeExportGlobals.get(sf);
      if (slots === undefined) continue;
      const targets = cjsConditionalWholeExportTargetsOf(lowerer, sf);
      if (targets === null) continue;
      for (const [name, slot] of slots) {
        if (slot.type.kind === "dyn") continue;
        const widenedTarget = targets.some((target) => {
          const member =
            lowerer.cjsInFileExportMemberGlobals.get(target.req.dep)?.get(name) ??
            lowerer.cjsConditionalWholeExportGlobals.get(target.req.dep)?.get(name);
          return member !== undefined && member.type.kind === "dyn";
        });
        if (!widenedTarget) continue;
        slot.type = DYN;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

/** Register a snapshot slot for every export member that a namespace-imported
 * CommonJS module assigns from inside a function. Node builds a CommonJS
 * module's namespace object at the first ESM import of it, and those property
 * values never change afterwards; the module's own `module.exports` object
 * keeps changing when an exported function assigns a member. Reads through
 * the namespace therefore observe the snapshot, while same-module `exports.f`
 * access and requirers keep the live member global. Registered here, before
 * any init lowers; the first importing module's init fills the slots
 * (cjsNamespaceSnapshotImportStmts), and a flag keeps that first snapshot
 * when several modules import the same dependency. */
function registerCjsNamespaceSnapshotGlobals(lowerer: Lowerer, parts: FileParts[]): void {
  const deps = new Set<ts.SourceFile>();
  for (const fp of parts) {
    const sf = fp.sf;
    if (sf.isDeclarationFile) continue;
    ts.forEachChild(sf, (node) => {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
      const bindings = node.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamespaceImport(bindings)) return;
      const dep = lowerer.facts.importedModule(sf, node.moduleSpecifier.text);
      if (
        dep !== null &&
        !dep.isDeclarationFile &&
        lowerer.fileTag.has(dep) &&
        isCjsJsFile(dep, lowerer.program)
      )
        deps.add(dep);
    });
  }
  for (const dep of deps) {
    if (lowerer.cjsNamespaceMemberSnapshots.has(dep)) continue;
    const { names, assignedLater } = lowerer.cjsNamespaceOf(dep);
    if (assignedLater !== "all" && assignedLater.size === 0) continue;
    // A name the module re-exports belongs to the module that assigns it
    // (`module.exports = require("./impl.cjs")`); its storage is that
    // module's, and a module that chooses its whole export at run time keeps
    // it in its own selection slots rather than a member global.
    const sources = cjsReexportedModules(lowerer.program, dep);
    const rawTag = lowerer.fileTag.get(dep) ?? "";
    const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
    const slots = new Map<string, { snapshot: IrGlobal; source: IrGlobal }>();
    /** The storage a name has in `mod`: its run-time selection slot when it
     * chooses its whole export at run time (copying the table's own member
     * global can name the arm that did not run, which is uninitialized),
     * else its own member global. */
    const sourceIn = (mod: ts.SourceFile, name: string): IrGlobal | undefined =>
      lowerer.cjsConditionalWholeExportGlobals.get(mod)?.get(name) ??
      lowerer.cjsInFileExportMemberGlobals.get(mod)?.get(name);
    for (const name of names) {
      if (assignedLater !== "all" && !assignedLater.has(name)) continue;
      let source: IrGlobal | undefined;
      for (const mod of sources) {
        source = sourceIn(mod, name);
        if (source !== undefined) break;
      }
      if (source === undefined) continue;
      const snapshot: IrGlobal = {
        id: `%g.${tag}%ns.${name}`,
        name: `%ns.${name}`,
        type: source.type,
        mutable: false,
      };
      slots.set(name, { snapshot, source });
      lowerer.globalsList.push(snapshot);
    }
    if (slots.size === 0) continue;
    lowerer.cjsNamespaceMemberSnapshots.set(dep, slots);
    const taken: IrGlobal = {
      id: `%g.${tag}%nsTaken`,
      name: "%nsTaken",
      type: F64,
      mutable: true,
    };
    lowerer.cjsNamespaceSnapshotTakenGlobals.set(dep, taken);
    lowerer.globalsList.push(taken);
  }
}

/** The index value's undefined-bearing union for an unannotated binding of a
 * directly asserted dictionary read (`const value = record[key]!`), or null
 * for any other declaration. The assertion erases the type, not the value, so
 * the binding's storage must admit the missing key as Node does. */
function assertedDictionaryBindingType(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): IrType | null {
  if (decl.type !== undefined || decl.initializer === undefined) return null;
  let asserted: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(asserted)) asserted = asserted.expression;
  if (!ts.isNonNullExpression(asserted)) return null;
  let read: ts.Expression = asserted.expression;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isElementAccessExpression(read)) return null;
  const value = lowerer.dynIndexSignatureValueRead(read);
  if (value === null) return null;
  const withNull = lowerer.withNullArmOf(value) ?? value;
  return lowerer.withUndefinedArmOf(withNull) ?? withNull;
}

export function collectGlobals(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  topStmts: ts.Statement[],
): void {
  // Segment-tagged so mangled names can't collide across files (user
  // identifiers cannot contain '.'): entry globals "e.<name>", others
  // "m<i>.<name>".
  const rawTag = lowerer.fileTag.get(sf) ?? "";
  const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
  // Expando function members (`foo.bar = 12` anywhere in the file)
  // register their module globals first — reads inside function bodies
  // collected earlier in this pass must resolve them (lower-expando.ts).
  collectExpandoMembers(lowerer, sf);
  // A split require binding (`var m; m = require("./x")`) of a partial
  // cycle module keeps the exports object its require answered, like the
  // const form.
  for (const stmt of topStmts) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const e = stmt.expression;
    if (
      !ts.isBinaryExpression(e) ||
      e.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(e.left)
    )
      continue;
    const split = splitRequireBindingOfIdent(lowerer, e.left);
    if (split === null || split.assign !== e) continue;
    if (!lowerer.program.analysis.partialCjsCycleMembers.has(split.dep)) continue;
    const symbol =
      lowerer.checker.getSymbolAtLocation(e.left) ??
      lowerer.resolveValueSymbol(e.left) ??
      undefined;
    if (symbol === undefined) continue;
    const id = `%g.${tag}%splitRequiredObject.${e.left.text}.${positionTag(lowerer, stmt)}`;
    const object: IrGlobal = {
      id,
      name: `%splitRequiredObject.${e.left.text}`,
      type: DYN,
      mutable: true,
    };
    if (!lowerer.globalsList.some((g) => g.id === id)) lowerer.globalsList.push(object);
    lowerer.cjsPartialRequireObjects.set(symbol, { object, dep: split.dep });
  }
  for (const stmt of topStmts) {
    if (ts.isEnumDeclaration(stmt)) {
      registerEnumObjectGlobals(lowerer, stmt, tag);
      continue;
    }
    if (ts.isClassDeclaration(stmt) && stmt.name && isIslandSubclassDecl(stmt)) {
      const symbol = lowerer.checker.getSymbolAtLocation(stmt.name);
      const g: IrGlobal = {
        id: `%g.${tag}${stmt.name.text}`,
        name: stmt.name.text,
        type: DYN,
        mutable: true,
      };
      if (symbol) lowerer.globalsBySymbol.set(symbol, g);
      lowerer.globalsByDeclNode.set(stmt, g);
      lowerer.globalsList.push(g);
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      // A require binding the file reassigns owns a checked-dynamic module
      // global (rebindable-requires.ts): the declaration stores the module's
      // value there, and reads and writes of the binding alias it. Every
      // other statement continues into the registration below, and so does
      // a MIXED statement (`var a = require("x"), b = 1`): its siblings
      // need their ordinary globals or a function reading one has no
      // storage at all. The registration below leaves the rebound
      // declarator alone — its symbol is registered here already.
      let rebound = false;
      let siblings = false;
      for (const decl of stmt.declarationList.declarations.nodes) {
        if (!ts.isIdentifier(decl.name) || !isRebindableRequireDecl(lowerer, decl)) {
          siblings = true;
          continue;
        }
        rebound = true;
        const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
        if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
          const g: IrGlobal = {
            id: `%g.${tag}${decl.name.text}`,
            name: decl.name.text,
            type: DYN,
            mutable: true,
          };
          lowerer.globalsBySymbol.set(symbol, g);
          lowerer.globalsByDeclNode.set(decl, g);
          lowerer.globalsList.push(g);
          // JavaScript hoists this `var` to undefined at module entry: a
          // read above the declaration must see native undefined, never the
          // C-level NULL a dyn slot starts as (truthiness would dereference
          // it).
          noteVarGlobalEntryInit(lowerer, sf, g);
        }
      }
      if (rebound && !siblings) continue;
    }
    if (ts.isFunctionDeclaration(stmt) && stmt.name && isRebindableFunction(lowerer, stmt)) {
      const symbol = lowerer.checker.getSymbolAtLocation(stmt.name);
      if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
        const g: IrGlobal = {
          id: `%g.${tag}${stmt.name.text}`,
          name: stmt.name.text,
          type: DYN,
          mutable: true,
        };
        lowerer.globalsBySymbol.set(symbol, g);
        lowerer.globalsByDeclNode.set(stmt, g);
        lowerer.globalsList.push(g);
      }
      continue;
    }
    // `export default <expr>`: the module's `default` binding is a const
    // module global (registered under the checker's default-export
    // symbol — the symbol a default IMPORT's alias chain terminates at,
    // so importers share the storage). The init body assigns it at the
    // statement's position (lowerDefaultExport) — which IS Node's
    // semantics for expression defaults: the binding snapshots the value
    // once, when the export statement evaluates.
    //
    // ENTITY-NAME defaults (`export default x`, `export default N.a`)
    // are different: the checker binds the default symbol as an ALIAS to
    // the target, and importers resolve straight through to the target's
    // own storage — pure plumbing, like `export { x as default }`. That
    // is honest exactly when the target cannot be reassigned (consts,
    // function/class declarations — reassignment of those is fenced
    // elsewhere): Node's default binding would NOT see a later write
    // (snapshot), the alias-resolved read would (live). MUTABLE targets
    // (`export default someLet` — the visitor-keys pattern
    // reassigns the let, then default-exports it) get SNAPSHOT storage
    // instead: Node's default binding captures the value once, when the
    // export statement runs, so the default registers its own const
    // global keyed by the DEFAULT alias symbol — the `import x = N.y`
    // snapshot precedent. Importer reads stop at it through
    // resolveValueSymbol's default-snapshot walk instead of chasing the
    // alias to the live let.
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const symbol = defaultExportSymbolOf(lowerer, sf);
      if (!symbol) continue;
      if (symbol.flags & ts.SymbolFlags.Alias) {
        const target = lowerer.checker.getAliasedSymbol(symbol);
        const vd = target.valueDeclaration;
        // A non-const variable, or a function declaration the program
        // reassigns (rebindable-functions.ts), can change after the export
        // statement: Node's default binding keeps the value it had there.
        const mutableVar =
          vd !== undefined &&
          !ts.getSourceFileOfNode(vd).isDeclarationFile &&
          ((ts.isVariableDeclaration(vd) &&
            (ts.getCombinedNodeFlags(vd) & ts.NodeFlags.Const) === 0) ||
            isRebindableFunction(lowerer, vd));
        // Immutable targets: alias plumbing — importers resolve to the
        // target's storage (the alias-resolved read IS the snapshot when
        // nothing can reassign). Mutable targets fall through to the
        // expression-default registration below.
        if (!mutableVar) continue;
      }
      // A default whose expression is a decorated class expression with
      // a PROVABLY-THROWING decoration (the ambient-decorator shape):
      // evaluating the export statement throws before the binding could
      // snapshot anything, so no storage registers — the statement
      // lowering emits the throw itself (lowerDefaultExport), and no
      // importer's read can ever run (the module init unwound).
      {
        let inner: ts.Expression = stmt.expression;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (
          ts.isClassExpression(inner) &&
          !isJsSourceFile(sf) &&
          inner.typeParameters === undefined &&
          (decoratorNodesOf(inner).length > 0 ||
            inner.members.nodes.some((m) => decoratorNodesOf(m).length > 0)) &&
          guaranteedDecorationThrow(lowerer, inner) !== null
        ) {
          continue;
        }
      }
      try {
        let tsType = lowerer.typeOf(stmt.expression);
        // tsgo answers `any` at some export-assignment EXPRESSION
        // positions (a bare literal default) — the SYMBOL's type is the
        // declared truth and serves as the fallback.
        if (tsType.flags & ts.TypeFlags.Any) {
          const symType = lowerer.checker.getTypeOfSymbol(symbol);
          if (!(symType.flags & ts.TypeFlags.Any)) tsType = symType;
        }
        let type = lowerer.mapTypeOf(tsType) ?? dynFallbackType(lowerer, stmt.expression, tsType);
        if (type === null) lowerer.badType(stmt.expression, tsType);
        // Inferred JavaScript factory exports keep their original value,
        // including callable objects decorated with Object.assign.
        if (
          isJsSourceFile(sf) &&
          ts.isCallExpression(stmt.expression) &&
          type.kind === "record" &&
          lowerer.dynConvertible(type)
        )
          type = DYN;
        // `export default undefined` — the unit-only union, like any
        // unit-only binding (`export default null` maps via mapType).
        if (type.kind === "void" && isUnitOnlyTsType(tsType)) {
          type = unitOnlyUnion(lowerer.unions);
        }
        if (type.kind === "void") lowerer.badType(stmt.expression, tsType);
        if (isJsSourceFile(sf)) type = withoutRejectedClassMembers(lowerer, stmt.expression, type);
        const g: IrGlobal = { id: `%g.${tag}default`, name: "default", type, mutable: false };
        lowerer.globalsBySymbol.set(symbol, g);
        lowerer.globalsList.push(g);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        // diagnostic already recorded; lowering the statement poisons too
      }
      continue;
    }
    // CommonJS EXPORT statements (JS files): `exports.f = <expr>` /
    // `module.exports.f = <expr>` register a module global keyed by the
    // export symbol (the symbol importer bindings alias to), assigned by
    // the statement's lowering at its source position — the `export
    // default` machinery's shape. `module.exports = { ... }` registers
    // one for each EXPRESSION-valued property; identifier/shorthand
    // properties are pure alias plumbing (resolveValueSymbol re-resolves
    // importers to the referenced declarations — no storage needed).
    if (isJsSourceFile(sf)) {
      // Statements Node would DISCARD (a replaced export object) never
      // register storage — importer reads must not bind to values Node's
      // importers never see. The statement lowering owns the diagnostic.
      // The chained declaration spelling (`var x = module.exports =
      // <value>`) is a module-scope declaration AND an export statement:
      // module.exports gets its own export slot here, while `x` keeps the
      // ordinary declaration storage registered below. Reassigning `x`
      // therefore leaves the exported value alone, as in Node.
      const discarded = cjsExportDiscardReason(stmt);
      const cjs = discarded === null ? cjsExportAssignmentOf(stmt) : null;
      const registerExport = (nameNode: ts.Node, name: string, typeNode: ts.Node): void =>
        registerCjsExportGlobal(lowerer, sf, tag, nameNode, name, typeNode);
      // Export members assigned in VALUE position at the module's top
      // level (`const src = exports.src = []`) are exports too. A
      // statement Node discards registers nothing: its write lands on the
      // exports object a `module.exports =` assignment replaced, which no
      // importer reads.
      for (const nested of discarded === null
        ? nestedCjsExportAssignmentsOf(stmt, cjs?.expr)
        : []) {
        registerExport(nested.name, nested.name.text, nested.value);
      }
      if (cjs?.kind === "member" && ts.isIdentifier(cjs.name)) {
        // `exports.C = C` naming a CLASS declaration: alias plumbing —
        // no storage (a class VALUE global would fence for
        // builtin-derived classes); importers re-resolve to the class
        // symbol (cjsMemberExportClassSymbol) and the class registry
        // applies unchanged.
        if (lowerer.cjsMemberExportClassSymbol(cjs.expr) !== null) continue;
        // A chain `exports.a = exports.b = value`: every member is an
        // export holding the chain's one value.
        const chain = cjsExportChainOf(cjs.expr);
        if (chain !== null) {
          for (const nameNode of chain.names) registerExport(nameNode, nameNode.text, chain.value);
          continue;
        }
        // A dropped tsc void-init preamble whose real assignment is such a
        // class alias registers nothing either: storage here would never
        // be assigned, and importers would read it instead of the class.
        const real = cjsVoidInitPreambleReals(cjs)?.get(cjs.name.text);
        if (real && lowerer.cjsMemberExportClassSymbol(real.expr) !== null) continue;
        registerExport(cjs.name, cjs.name.text, cjs.value);
        continue;
      }
      // `module.exports = <scalar literal>` — a single-value replacement
      // export with no declaration for requirer aliases to land on: the
      // checker's `export=` symbol declares AT this statement, so the
      // const export global registers keyed by the statement node
      // (globalOf's declaration-node fallback routes requirer reads
      // here). Identifier values register nothing — alias plumbing, like
      // identifier table entries; other value shapes fence in the
      // statement lowering.
      if (cjs?.kind === "table" && !cjs.obj) {
        let rhs = cjs.expr.right;
        while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
        // `module.exports = function (…) {…}` (ms's shape — the whole
        // export IS an anonymous function): a FUNC-typed const export
        // global keyed by the statement node, exactly the scalar
        // plumbing — requirer/default-import aliases resolve to the
        // checker's export= symbol, whose declaration IS this statement
        // (globalOf's node fallback), and calls ride the ordinary
        // func-value paths. The inference types the signature (JSDoc
        // included); unmappable pieces take the JS checked-dynamic
        // fallback like every JS binding.
        const fnValued = ts.isFunctionExpression(rhs) || ts.isArrowFunction(rhs);
        // A factory-returned CommonJS root (`module.exports = make()`)
        // is a single value just like the scalar/function forms above
        // when its result has a static or checked-dynamic representation. Register one
        // snapshot slot keyed by the export-assignment declaration; the
        // statement lowering evaluates the call exactly once at its
        // source position and assigns that slot. Unmappable calls retain
        // the existing statement-level fence.
        // Any other computed value (`os.homedir || function () {…}`,
        // `cond ? a : b`, `new Registry()`, `ns.member`) is the same single
        // snapshot: Node stores whatever the expression produced. A
        // require() of a program module is not: the exporter re-exports
        // that module's exports, which requirers resolve through the
        // checker's alias (the statement lowers to the dep's %init).
        // A split binding re-exported whole with later member writes needs
        // a mutable root: `module.exports = m; module.exports.extra = 1`
        // extends the SAME object Node exposes. Without later members the
        // binder is pure alias plumbing (no storage).
        const splitWholeBinding = ts.isIdentifier(rhs)
          ? splitRequireBindingOfIdent(lowerer, rhs)
          : null;
        const hasMemberExports = cjsHasLiveMemberExports(lowerer, sf);
        const splitWhole =
          splitWholeBinding !== null &&
          wholeExportSymbolOfModule(lowerer, splitWholeBinding.dep) !== null &&
          hasMemberExports;
        const factoryValued =
          (!ts.isIdentifier(rhs) || splitWhole) &&
          !ts.isClassExpression(rhs) &&
          !ts.isObjectLiteralExpression(rhs) &&
          !(
            requireSpecOf(rhs) !== null &&
            inlineProgramRequireOf(lowerer, rhs) !== null &&
            !hasMemberExports
          ) &&
          cjsExportTargetLiteral(rhs, sf) === null;
        // A source binding that owns module storage and is REASSIGNED
        // somewhere in its module (`var $gOPD = …; …; module.exports = $gOPD`
        // — gopd's shape): Node copies the VALUE at this statement, so
        // requirers must not read the live binding, which may change
        // afterwards. Register one snapshot slot keyed by the statement,
        // like the scalar and factory forms; the statement lowering assigns
        // it and requirer aliases resolve to it
        // (requireWholeExportSlotSymbolOf). A module that also attaches
        // member exports to that object keeps the statement-level fence:
        // those writes would have to reach the SAME object the snapshot
        // holds.
        if (ts.isIdentifier(rhs) && splitWholeBinding === null && !hasMemberExports) {
          const vSym = lowerer.checker.getSymbolAtLocation(rhs);
          const vDecl = vSym?.declarations.find(ts.isVariableDeclaration);
          const vG = vSym ? lowerer.globalsBySymbol.get(vSym) : undefined;
          if (
            vSym &&
            vDecl &&
            vG &&
            vG.mutable &&
            !bindingNeverReassigned(lowerer.bindingScope(), vSym, vDecl)
          ) {
            const g: IrGlobal = {
              id: `%g.${tag}exports`,
              name: "exports",
              type: vG.type,
              mutable: false,
            };
            lowerer.globalsByDeclNode.set(cjs.expr, g);
            lowerer.globalsList.push(g);
          }
        }
        // An identifier whose binding owns no module storage and has no
        // alias target (`var $defineProperty = Object.defineProperty ||
        // false` — an inferred union the type mapping does not carry):
        // Node copies that binding's VALUE at this statement, so the
        // export is a snapshot slot keyed by the statement, exactly the
        // computed-value shape.
        const identSnapshot =
          ts.isIdentifier(rhs) && !splitWhole ? cjsIdentExportSnapshotType(lowerer, rhs) : null;
        if (cjsScalarLiteral(rhs) || fnValued || factoryValued || identSnapshot !== null) {
          const diagsBefore = lowerer.diags.length;
          try {
            const strict = lowerer.typeOf(rhs);
            let t =
              identSnapshot ??
              lowerer.mapTypeOf(strict) ??
              (fnValued || factoryValued ? dynFallbackType(lowerer, rhs, strict) : null);
            // A returned object remains the live CommonJS root; later
            // exports.member writes must update that same open object.
            if (factoryValued && t?.kind === "record" && lowerer.dynConvertible(t)) t = DYN;
            // A split whole-export root is extended by later member writes;
            // keep it checked-dynamic so those writes reach the same object.
            if (splitWhole && t && t.kind !== "dyn") t = DYN;
            if (t && t.kind !== "void") {
              const g: IrGlobal = {
                id: `%g.${tag}exports`,
                name: "exports",
                type: t,
                mutable: false,
              };
              lowerer.globalsByDeclNode.set(cjs.expr, g);
              lowerer.globalsList.push(g);
            }
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            deferJsCollectionDiags(lowerer, sf, diagsBefore);
          }
        }
        // A chained declaration also declares the module-scope binding it
        // initializes from the same value: register that ordinary storage
        // below, so a later reassignment of the binding stays local.
        if (cjsExportDeclaratorOf(cjs.expr) === null) continue;
      }
      if (cjs?.kind === "table" && cjs.obj) {
        for (const prop of cjs.obj.properties.nodes) {
          if (ts.isShorthandPropertyAssignment(prop)) continue; // alias plumbing
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)) continue;
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
            registerExport(prop.name, prop.name.text, prop.initializer);
          }
          // A METHOD entry (`module.exports = { f(x) { … } }`) is an
          // expression-valued export whose value is the method's function.
          const method = cjsTableMethodEntry(prop);
          if (method !== null) registerExport(method.name, method.name.text, method.name);
          // other property forms fence in the statement lowering
        }
        continue;
      }
    }
    // `import x = N.y` where the target is a MUTABLE binding, or a member
    // of a function+namespace merge (a property, always replaceable):
    // Node's transform emits `var x = N.y` — a SNAPSHOT taken when the
    // alias statement runs — so the alias gets its own const storage, keyed by
    // the alias's PRE-alias symbol (resolveValueSymbol stops at alias
    // symbols with registered storage instead of chasing them to the
    // live target). lowerImportEquals assigns it at the statement's
    // source position. Immutable targets stay pure plumbing (no storage;
    // the alias-resolved read IS the snapshot when nothing can
    // reassign), and the require/type-only forms are handled at the
    // statement lowering.
    if (ts.isImportEqualsDeclaration(stmt)) {
      if (ts.isExternalModuleReference(stmt.moduleReference) || stmt.isTypeOnly) continue;
      const aliasSym = lowerer.checker.getSymbolAtLocation(stmt.name);
      if (
        !aliasSym ||
        !(aliasSym.flags & ts.SymbolFlags.Alias) ||
        lowerer.globalsBySymbol.has(aliasSym)
      )
        continue;
      const target = lowerer.checker.getAliasedSymbol(aliasSym);
      const vd = target.valueDeclaration;
      const mutableVar =
        vd !== undefined &&
        ts.isVariableDeclaration(vd) &&
        !ts.getSourceFileOfNode(vd).isDeclarationFile &&
        (ts.getCombinedNodeFlags(vd) & ts.NodeFlags.Const) === 0;
      // A member of a function+namespace merge is a property of the
      // function object, and a property can be replaced whatever its
      // declaration says (`Object.assign(fmt, { digits: 4 })` for a
      // `const`, for a function): its alias is a snapshot too, of the
      // property rather than of a module global (lower-fundule.ts).
      if (!mutableVar && funduleMemberOf(lowerer, target) === null) continue;
      const diagsBefore = lowerer.diags.length;
      try {
        let type = lowerer.irTypeOf(stmt.name);
        if (type.kind === "void" && isUnitOnlyTsType(lowerer.typeOf(stmt.name))) {
          type = unitOnlyUnion(lowerer.unions);
        }
        if (type.kind === "void") lowerer.badType(stmt.name, lowerer.typeOf(stmt.name));
        const g: IrGlobal = {
          id: `%g.${tag}${nsPathPrefix(lowerer, stmt)}%alias.${stmt.name.text}%${positionTag(lowerer, stmt)}`,
          name: stmt.name.text,
          type,
          mutable: false,
        };
        lowerer.globalsBySymbol.set(aliasSym, g);
        lowerer.globalsList.push(g);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        deferJsCollectionDiags(lowerer, sf, diagsBefore);
      }
      continue;
    }
    // `var` at module scope hoists across the WHOLE module body, blocks
    // included: `if (c) { var y = 1; }` at top level is a module-scoped
    // binding other functions in the file read. Non-top-level var
    // statements get their globals from the nested walk (top-level
    // statements continue into the main registration below, which also
    // owns the special forms — requires, aliases, promisify).
    if (!ts.isVariableStatement(stmt)) {
      collectNestedVarGlobals(lowerer, sf, stmt, tag);
      continue;
    }
    // tsc's interop bindings and its then-dead helper declarations own no
    // storage either (cjs-tsc-interop.ts).
    if (
      isJsSourceFile(sf) &&
      (isDeadTscHelperDecl(lowerer, stmt) ||
        (stmt.declarationList.declarations.nodes.length === 1 &&
          tscInteropBindingOfDecl(lowerer, stmt.declarationList.declarations.nodes[0]!) !== null))
    ) {
      continue;
    }
    // CommonJS require declarations are alias plumbing (preflight owns
    // the module edges; resolveValueSymbol routes reads through to the
    // exporter's declarations): no storage, and the statement lowers to
    // nothing. One registration DOES happen here: `const process =
    // require('node:process')` aliases the global process
    // (stdlibGlobalAliasDecl's require form) so reads through the
    // binding lower via the process surface.
    if (
      isRequireStatement(stmt) &&
      !(
        ts.isVariableStatement(stmt) &&
        stmt.declarationList.declarations.nodes.some(
          (decl) =>
            isNativeFfiRequire(lowerer, decl.initializer) || isJsonRequireDecl(lowerer, decl),
        )
      )
    ) {
      if (ts.isVariableStatement(stmt)) {
        // A binding of a module whose whole export is chosen at run time
        // owns storage (the value its require read), so it registers through
        // the ordinary path below instead of the alias plumbing.
        const ownsStorage = stmt.declarationList.declarations.nodes.some((decl) => {
          if (decl.initializer === undefined || !ts.isIdentifier(decl.name)) return false;
          const req = inlineProgramRequireOf(lowerer, decl.initializer);
          return req !== null && lowerer.cjsRuntimeWholeExportModule(req.dep);
        });
        if (!ownsStorage) {
          for (const decl of stmt.declarationList.declarations.nodes)
            registerRequireDeclBindings(lowerer, sf, stmt.declarationList, decl, tag);
          continue;
        }
      } else continue;
    }
    // `declare const __VERSION__: string` — AMBIENT: no storage exists
    // (a bundler define in the real pipeline; nothing defines it here,
    // exactly like running the source under Node). Reads lower to
    // Node's ReferenceError at the access (lower-exprs), and the
    // statement itself lowers to nothing.
    if (
      ts.getCombinedModifierFlags(stmt.declarationList.declarations.nodes[0]!) &
      ts.ModifierFlags.Ambient
    )
      continue;
    const list = stmt.declarationList;
    // An EXPORTED member of a function+namespace merge has no module global:
    // its storage is the merged function's own-property table, written at
    // the statement's position (lower-fundule.ts).
    if (isFunduleMemberStatement(lowerer, stmt)) continue;
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    // `var` registers a mutable module global exactly like `let` — the
    // hoisting difference (binding exists from module entry, undefined
    // until assigned) lives in lowerFileInit's entry inits.
    const isLet =
      (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
    // Namespace members carry their namespace path in the storage id
    // (`%g.e.A%B.x`), so `namespace A { export const x }` and a
    // top-level `const x` never collide; non-exported members add the
    // declaring block's position (block-local bindings).
    const nsPrefix = nsPathPrefix(lowerer, stmt, list.declarations.nodes[0]);
    for (const decl of list.declarations.nodes) {
      // --provenance-sources: an elided pure-annotated dead const in a
      // fetched source module registers no global (the statement
      // lowering emits nothing by the same test — see
      // provenanceElidedConstDecl). Checked FIRST: the mixin/promisify
      // probes below would otherwise claim the call-initializer shape
      // and put its fences on the build.
      if (provenanceElidedConstDecl(lowerer, decl)) continue;
      // A require binding the file reassigns owns checked-dynamic storage
      // from the registration at the top of this pass; nothing here.
      if (ts.isIdentifier(decl.name) && isRebindableRequireDecl(lowerer, decl)) continue;
      // A require declarator beside other declarators (`var EventEmitter =
      // require("events"), R = class extends EventEmitter {}`): the
      // statement lowering treats it as the alias plumbing of a whole
      // require statement (lowerVarDeclarator), so it owns no storage
      // either. A global here would never be assigned, and a read through
      // it would see null.
      if (requireAliasDecl(lowerer, decl)) {
        registerRequireDeclBindings(lowerer, sf, list, decl, tag);
        continue;
      }
      // A stored built-in numeric value iterator has no first-class
      // global representation. Its same-%init for-of uses are backed by
      // hidden source/cursor/done locals registered when the declaration
      // lowers; skip the unmappable iterator global here so collection
      // does not fence that statically closed protocol path.
      // Cross-function or exported uses still fence at reference sites.
      if (
        isConst &&
        ts.isIdentifier(decl.name) &&
        numericIteratorSourceOf(lowerer, decl.initializer) !== null
      ) {
        continue;
      }
      // The trap/nullish/dead classification probes below resolve
      // symbols INSIDE the initializer, and resolution can fence (the
      // cross-block merged-namespace SC1090, resolveValueSymbol →
      // fenceCrossBlockNsRef): a fence mid-probe means the probe cannot
      // classify the declaration, not that collection dies — the
      // diagnostic is recorded, the binding falls through to ordinary
      // registration, and the statement lowering re-fences at its own
      // site (pushDiag dedupes), exactly the per-probe recovery the
      // alias/generic-fn registrations below already use.
      const classifyDiagsBefore = lowerer.diags.length;
      const classified = (() => {
        try {
          // A TRAP declaration at file scope — the initializer's chain roots
          // at an ambient-undefined name (`declare const t: Type<string>;
          // export const out = t.pipe(...)`): Node throws the root's
          // ReferenceError evaluating the initializer, so no value ever
          // exists and no reference can ever run. No global registers; the
          // binding enters trapBindings (registered HERE, before any body
          // lowers, so hoisted-function references resolve the trap), and
          // the statement lowering emits the throw at its position.
          // Written bindings keep ordinary storage (trapDeclRootOf).
          if (trapDeclRootOf(lowerer, decl) !== null) {
            for (const nameNode of boundIdentifiersOf(decl.name)) {
              const sym = lowerer.checker.getSymbolAtLocation(nameNode);
              if (sym) lowerer.trapBindings.add(sym);
            }
            return true;
          }
          // A NULLISH generic binding at file scope (`export const Mixin:
          // MixinHelperFunc = null as any`): no storage — reads know the
          // value (lower-exprs/lower-calls claim them); the statement
          // lowering emits nothing by the same test.
          if (
            ts.isIdentifier(decl.name) &&
            nullishGenericBindingUnitOf(
              lowerer,
              lowerer.checker.getSymbolAtLocation(decl.name) ?? null,
            ) !== null
          ) {
            return true;
          }
          // A DEAD unmappable binding at file scope (`var xs2: typeof
          // Array;` — never read anywhere): no global, no statement, no
          // type fence for a value the program never consumes.
          if (
            ts.isIdentifier(decl.name) &&
            deadUnmappableBinding(
              lowerer,
              lowerer.checker.getSymbolAtLocation(decl.name) ?? null,
              decl,
            )
          ) {
            return true;
          }
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          // A probe fenced mid-classification: JS files defer the
          // recorded diagnostics to runtime fences like every other
          // collection failure; TS keeps the eager report (the
          // statement lowering re-fences at its own site — pushDiag
          // dedupes).
          deferJsCollectionDiags(lowerer, sf, classifyDiagsBefore);
        }
        return false;
      })();
      if (classified) continue;
      // `const f = <T>(x: T) => x` at file scope: a generic function
      // value binding — no global exists (the binding is never read;
      // calls and pinned references monomorphize against the
      // initializer like a generic function declaration, registered
      // HERE so hoisted function bodies and cross-module references
      // resolve it). Non-qualifying shapes (reassigned bindings) fence
      // by name; the statement lowering skips (or re-fences — pushDiag
      // dedupes) by the same test.
      {
        const gfnNode =
          bindingGenericFnNodeOf(decl) ?? bindingContextualGenericFnNodeOf(lowerer, decl);
        if (gfnNode) {
          try {
            bindingGenericFnInfoOf(lowerer, decl, gfnNode);
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
          }
          continue;
        }
      }
      // `const h = id` at file scope — an ALIAS of a generic function:
      // registers the target's info under the alias's symbol (no global
      // exists; the binding is never read). Aliases resolve in
      // declaration order, so a chain (`const h2 = h`) registers link by
      // link; an unresolved target falls through to the ordinary global
      // registration and its fences.
      {
        let aliased = false;
        try {
          aliased = bindingGenericFnAliasInfoOf(lowerer, decl) !== null;
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          aliased = true; // fenced by name — no global either way
        }
        if (aliased) continue;
      }
      // An immutable alias of an overloaded declared function is a
      // compile-time callable projection: calls retain per-site overload
      // resolution and value reads reuse the source's interned closure.
      if (isConst && registerOverloadedCallableAlias(lowerer, decl)) continue;
      if (isConst && registerBuiltinCallableAlias(lowerer, decl.name, decl.initializer)) continue;
      if (registerBuiltinClassAlias(lowerer, decl.name, decl.initializer)) continue;
      // `const f = (x) => ...` at file scope of an npm-static JS file
      // whose params are implicit-any: the implicit-monomorphization
      // twin of the generic binding above — no global exists; calls and
      // value references resolve through genericFnsBySymbol, and the
      // statement lowering skips by the same test.
      {
        const implicitNode = implicitLocalFnNodeOf(lowerer, decl);
        if (implicitNode) {
          implicitLocalFnInfoOf(lowerer, decl, implicitNode);
          continue;
        }
      }
      // `const M = (Base: Ctor) => class extends Base {…}` — a
      // NON-generic mixin function binding (generic ones took the
      // branch above): no global exists — calls instantiate the class
      // inside per site (lower-mixins.ts); the statement lowering skips
      // by the same test.
      if (isMixinFnBinding(lowerer, decl)) continue;
      // `const Thing1 = Tagged(Derived)` — a mixin RESULT binding: the
      // binding provably holds that one call's class object forever
      // (const), so it registers like a class declaration
      // (classBySymbol) HERE — before any body lowers — and every
      // downstream path (new, statics, extends, instanceof, reads)
      // answers directly. No global exists; the statement lowering
      // skips by the same test. A poisoned instantiation reported its
      // own diagnostics — the binding registers nothing and use sites
      // fence per reference.
      if (ts.isIdentifier(decl.name) && decl.initializer !== undefined && isConst) {
        let init: ts.Expression = decl.initializer;
        while (ts.isParenthesizedExpression(init)) init = init.expression;
        if (ts.isCallExpression(init)) {
          const bindSym = lowerer.checker.getSymbolAtLocation(decl.name);
          try {
            if (mixinResultBindingClassOf(lowerer, bindSym)) continue;
          } catch (e) {
            if (!(e instanceof PoisonError)) throw e;
            continue;
          }
        }
      }
      // `const execFileAsync = promisify(execFile)` at file scope: no
      // global exists (the promisified function value never does) — the
      // symbol registers HERE, before any use site can lower, and the
      // statement lowering skips the declaration by the same check. A
      // bad promisify target reports here (recorded once; the statement
      // lowering poisons too, like every collectGlobals failure). Targets
      // that promisify to a function value (typed callback-last functions
      // and untyped functions) keep an ordinary global.
      if (
        ts.isIdentifier(decl.name) &&
        decl.initializer &&
        isPromisifyCall(lowerer, decl.initializer)
      ) {
        let registered = true;
        try {
          registered = lowerer.registerPromisifiedBuiltinDecl(decl.name, decl.initializer);
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
        }
        if (registered) continue;
      }
      // `const inspect = require("util").inspect` at file scope: a
      // named import in const clothing (builtinImportOf resolves uses)
      // — no global storage; the statement lowering skips it by the
      // same test.
      if (builtinMemberRequireDecl(decl.name, decl.initializer)) continue;
      // `const require = createRequire(import.meta.url)` at file scope:
      // compile-time plumbing — no global storage; the statement
      // lowering skips it by the same test.
      if (createRequireBindingDecl(lowerer, decl.name, decl.initializer)) continue;
      // `const { createRequire: cr } = require("node:module")` at file
      // scope: the factory binding is the same compile-time plumbing.
      if (createRequireFactoryDecl(lowerer, decl.name, decl.initializer)) continue;
      // `const fs = require("node:fs")` through that binding at file
      // scope — a namespace import in const clothing, same story.
      if (isConst && createRequireNamespaceDecl(lowerer, decl.name, decl.initializer)) continue;
      // `const local = require("./local.cjs")` through createRequire:
      // the binding is static module alias plumbing. Its statement emits
      // the dependency init at this exact source position; no value slot
      // represents the namespace object itself.
      if (isConst && createRequireProgramModuleDecl(lowerer, decl.name, decl.initializer)) continue;
      // `const { createSign } = crypto` over a builtin NAMESPACE binding
      // at file scope: alias plumbing like the destructured-require form
      // — no storage (the statement lowering skips by the same test).
      if (builtinNamespaceDestructureModuleOf(lowerer, decl) !== null) continue;
      // `const { NGHTTP2_CANCEL } = http2.constants` at file scope: a
      // destructure over the baked constants table — alias plumbing, no
      // global storage (the statement lowering skips it by the same
      // test).
      if (lowerer.builtinConstantsDestructureDecl(decl.name, decl.initializer)) continue;
      // `const Writable = stream.Writable` at file scope: a stream
      // class through the namespace binding — alias plumbing, no
      // global storage (the statement lowering skips it by the same
      // test).
      if (isConst && streamClassAliasDecl(lowerer, decl.name, decl.initializer)) continue;
      // `new Assert(...)`: a static instance has no global storage, and any
      // other instance is refused where its declaration lowers.
      if (
        decl.initializer !== undefined &&
        ts.isNewExpression(withoutParenthesesTypeWrappers(decl.initializer)) &&
        isAssertClassNew(lowerer, withoutParenthesesTypeWrappers(decl.initializer))
      )
        continue;
      // `const process = globalThis.process` at file scope: a stdlib-
      // global snapshot — alias plumbing, no global storage (see
      // stdlibGlobalAliasDecl; the statement lowering skips it by the
      // same test).
      const stableStdlibAlias =
        isConst ||
        stdlibBufferVarAlias(lowerer, decl) ||
        ((list.flags & ts.NodeFlags.Let) !== 0 &&
          ts.isIdentifier(decl.name) &&
          stdlibGlobalAliasNameOf(lowerer, decl.initializer) !== null &&
          (() => {
            const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
            return (
              symbol !== undefined && bindingNeverReassigned(lowerer.bindingScope(), symbol, decl)
            );
          })());
      if (stableStdlibAlias && stdlibGlobalAliasDecl(lowerer, decl.name, decl.initializer))
        continue;
      // Destructuring declarations register EVERY bound identifier (the
      // desugar in the init function assigns the pre-registered globals,
      // exactly like plain declarations).
      const names = boundIdentifiersOf(decl.name);
      // `var x = module.exports = <value>`: x and module.exports take the
      // SAME value at this statement, so the declaration's storage is
      // classified from the export value the chain assigns. In a JavaScript
      // file the same holds for every chain of plain assignments (`var list
      // = Holder.list = []`, the spelling a module whose exports are one of
      // its functions is normalized to): the binding holds the chain's value.
      const declValue =
        cjsChainedExportValueOf(decl) ??
        (decl.initializer !== undefined && isJsSourceFile(sf)
          ? assignmentChainValueOf(decl.initializer)
          : decl.initializer);
      // Localized failure: a degradable type failure at a module global
      // degrades that type and the same name registers again
      // (globalSlotRetry), at most MAX_GLOBAL_RETRIES times.
      let retries = 0;
      let retriedIndex = -1;
      for (let nameIndex = 0; nameIndex < names.length; nameIndex++) {
        const nameNode = names[nameIndex]!;
        if (nameIndex !== retriedIndex) retries = 0;
        const diagsBefore = lowerer.diags.length;
        try {
          // An OBJECT-LITERAL binding used as a native Proxy's TARGET keeps
          // the Proxy's own checked-dynamic property table, so its module
          // slot is registered dynamic from the start (the statement lowering
          // builds the dyn literal at the declaration).
          if (
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            declValue !== undefined &&
            ts.isObjectLiteralExpression(withoutParenthesesTypeWrappers(declValue))
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (
              symbol &&
              !lowerer.globalsBySymbol.has(symbol) &&
              lowerer.isNativeProxyTargetSymbol(symbol)
            ) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
                ...(!isVarDeclared(decl) ? { tdz: true as const } : {}),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
              continue;
            }
          }
          // Checked JavaScript factories can expose inferred callables by
          // destructuring. Keep each exported binding in module storage so
          // separately lowered functions see the initialized value.
          if (
            isJsSourceFile(sf) &&
            !ts.isIdentifier(decl.name) &&
            decl.initializer &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            (!lowerer.mapTypeOf(lowerer.typeOf(nameNode)) ||
              isWebCryptoMemberType(lowerer, lowerer.typeOf(nameNode)))
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
                ...(!isVarDeclared(decl) ? { tdz: true as const } : {}),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // Builtin declarations do not always describe the concrete native
          // callable ABI. Preserve checked-native values in shared storage;
          // adapting the loader to (string) would replace its validation.
          // An inferred Promise.prototype binding holds an ordinary object
          // (isPromisePrototypeRead), in TypeScript as well. A Reflect member
          // value reads the arity of its call (`Reflect.get(t, k)` defaults
          // the receiver to the target only when it is ABSENT), which the
          // lib signature's fixed parameters cannot express: the binding
          // keeps the checked-dynamic callable the namespace answers.
          const initializer = decl.initializer
            ? withoutParenthesesTypeWrappers(decl.initializer)
            : undefined;
          if (
            (nameNode === decl.name &&
              !decl.type &&
              (isPromisePrototypeRead(lowerer, decl.initializer) ||
                isDataViewPrototypeRead(lowerer, decl.initializer) ||
                reflectMemberValueRead(lowerer, decl.initializer))) ||
            (isJsSourceFile(sf) &&
              nameNode === decl.name &&
              initializer &&
              (isNativeBuiltinValueInitializer(lowerer, initializer) ||
                (!decl.type &&
                  !hasJsTypeAnnotation(decl) &&
                  lowerer.mapTypeOf(lowerer.typeOf(nameNode))?.kind === "date") ||
                (!decl.type &&
                  !hasJsTypeAnnotation(decl) &&
                  checkedGlobalReference(lowerer, initializer)) ||
                stdlibGlobalNameOf(lowerer, initializer) === "globalThis"))
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
                ...(!isVarDeclared(decl) ? { tdz: true as const } : {}),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // A file-scope binding of an assertion of the global object
          // (`const state = globalThis as { [KEY]?: State }`): the binding
          // holds that object, so writes through it reach the object other
          // modules read (assertion-identity.ts).
          const asserted = decl.initializer
            ? keptIdentityAssertion(lowerer, decl.initializer)
            : undefined;
          if (nameNode === decl.name && !decl.type && asserted) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
                ...(!isVarDeclared(decl) ? { tdz: true as const } : {}),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // `const f = util.promisify(islandFn)` (NI-5b): an island function.
          if (
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            decl.initializer !== undefined &&
            isIslandPromisifyCall(lowerer, decl.initializer)
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
            }
            continue;
          }
          // A JS file-scope evolving ARRAY (`const mustCallChecks = [];`
          // — test/common's exit-accounting ledger): the strict type
          // (any[]) has no mapping, but the VALUE is the dyn array the
          // literal builds (lowerArrayLiteral's JS fallback) — register
          // a checked-dynamic global so separately-declared function
          // bodies (runCallChecks, _mustCallInner) reach the SAME
          // storage instead of fencing per reference. Identifier
          // declarations only: a destructured array literal binds its
          // pieces, not the array. A chained export declaration (`const
          // src = exports.src = []`) holds the literal the chain assigns:
          // the binding and the export are that one array.
          if (
            isJsSourceFile(sf) &&
            !lowerer.mapTypeOf(lowerer.typeOf(nameNode)) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            declValue !== undefined &&
            ts.isArrayLiteralExpression(declValue)
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol) {
              const g: IrGlobal = {
                id: `%g.${tag}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
            }
            continue;
          }
          // A JS file-scope OBJECT LITERAL (`const input = { foo: 'bar' }`
          // Methods and computed properties require live checked storage:
          // symbol identity and a method's receiver cannot be reconstructed
          // from a copied, inferred record shape.
          if (
            isJsSourceFile(sf) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            decl.initializer &&
            ts.isObjectLiteralExpression(decl.initializer) &&
            decl.initializer.properties.nodes.some(
              (p) =>
                !ts.isSpreadAssignment(p) &&
                (ts.isMethodDeclaration(p) ||
                  ts.isAccessor(p) ||
                  ts.isComputedPropertyName(p.name) ||
                  (ts.isShorthandPropertyAssignment(p) &&
                    lowerer.checker.getCallSignatures(lowerer.typeOf(p.name)).length > 0)),
            )
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // A JS file-scope OBJECT LITERAL (`const input = { foo: 'bar' }`
          // — the Node-suite trace-context idiom): JS object identity is
          // the literal's contract — the SAME object flows into untyped
          // callees, gets stamped by them, and is compared back against
          // the binding (assert.strictEqual(found, input)). A static
          // record global would re-box at every dyn crossing and lose
          // that identity, so the binding holds the dyn object itself.
          // Gated to literals that are PURE DATA WRITTEN INLINE — every
          // property a non-computed PropertyAssignment whose value is
          // dyn-representable (unmappable member types are the checked-dynamic tree
          // fallback's own case) — so shorthand aggregates (test/common's
          // export object: alias plumbing importers resolve THROUGH),
          // accessors, and literals holding unconvertible typed
          // values (a Map member) keep their static/alias stories.
          // Spreads from an existing checked dictionary stay checked too;
          // copying its entries must not extract nested callable records.
          // A literal shape inference typed (hasShapeOverlayType) is a
          // record global: the analysis proved its object never reaches
          // untyped code. When that inferred record cannot map (an
          // unmappable member type), the literal keeps the checked-dynamic
          // registration instead of losing its binding.
          const overlayType = lowerer.mapTypeOf(lowerer.typeOf(nameNode));
          // A property spelled `undefined` (or `void 0`) has the VOID type,
          // which is not a dyn conversion domain: the property's VALUE is
          // the undefined dyn unit, so the literal can still be built as a
          // checked-dynamic object.
          const undefinedValue = (type: IrType | null, node: ts.Expression): boolean => {
            if (type?.kind !== "void") return false;
            let value = node;
            while (ts.isParenthesizedExpression(value)) value = value.expression;
            return (
              (ts.isIdentifier(value) && value.text === "undefined") || ts.isVoidExpression(value)
            );
          };
          if (
            isJsSourceFile(sf) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            decl.initializer !== undefined &&
            ts.isObjectLiteralExpression(decl.initializer) &&
            (!hasShapeOverlayType(decl) || overlayType === null) &&
            decl.initializer.properties.nodes.every((p) => {
              if (ts.isSpreadAssignment(p)) {
                return (
                  ts.isIdentifier(p.expression) &&
                  lowerer.globalOf(p.expression)?.type.kind === "dyn"
                );
              }
              if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name)) return false;
              const mt = lowerer.mapTypeOf(lowerer.typeOf(p.initializer));
              return (
                mt === null ||
                mt.kind === "dyn" ||
                undefinedValue(mt, p.initializer) ||
                canConvertToDyn(
                  mt,
                  (id) => lowerer.shapes.get(id),
                  (id) => lowerer.unions.get(id),
                )
              );
            })
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
            }
            continue;
          }
          // A JS file-scope ARRAY LITERAL holding an existing checked-dynamic
          // object (a file-scope object literal binding above, directly or
          // in a nested literal): the literal builds as a checked-dynamic
          // array (lowerArrayLiteral), and the binding holds it, so the
          // element keeps its identity.
          if (
            isJsSourceFile(sf) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer !== undefined &&
            ts.isArrayLiteralExpression(decl.initializer) &&
            jsHoldsDynObject(lowerer, decl.initializer)
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // A JS file-scope ARRAY LITERAL of several class constructors
          // (`const classes = [A, B]`): tsc's best common type spells the
          // FIRST constructor, but the literal is a fresh array of every
          // constructor it names, so the binding holds the checked-dynamic
          // array (lowerArrayLiteral's own rule). The spelled element type
          // would check each element against A's class key and reject B at
          // module init.
          if (
            isJsSourceFile(sf) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer !== undefined &&
            jsHoldsMixedClassConstructors(lowerer, decl.initializer)
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // A JS file-scope ANY-RESIDUE binding whose VALUE provably
          // lives in the checked-dynamic tree: no initializer (`let catchWarning;` —
          // test/common's warning ledger), a unit initializer (`let
          // localhostIPv4 = null;` — the lazy-cache idiom), or an
          // initializer whose own checker type is `any` (`const handler
          // = common.mustCall(cb)` — a dyn call result). Register a
          // checked-dynamic global (the evolving-array precedent above)
          // so separately-declared functions and getters reach the SAME
          // storage instead of fencing per reference. Typed-but-
          // unmappable initializers (`new Set(...)` — a real Set the
          // decl keeps as an %init local) stay OUT: forcing those into
          // the checked-dynamic tree would trade their working typed representation for
          // fences.
          if (
            isJsSourceFile(sf) &&
            !lowerer.mapTypeOf(lowerer.typeOf(nameNode)) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            (jsDynHoldableInitializer(lowerer, declValue) ||
              (sharedJsBinding(lowerer, sf, nameNode) &&
                jsDynHoldableInitializer(lowerer, declValue, true))) &&
            dynFallbackType(lowerer, nameNode, lowerer.typeOf(nameNode))?.kind === "dyn"
          ) {
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (symbol && !lowerer.globalsBySymbol.has(symbol)) {
              // An initializer-less `let` whose writes all agree keeps
              // their type, as a function's local does (lowerVarDecl).
              const evolved =
                isLet && !isVarDeclared(decl) && decl.initializer === undefined
                  ? inferredEvolvingLetType(lowerer, decl)
                  : null;
              const g: IrGlobal = {
                id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                name: nameNode.text,
                type: evolved ?? DYN,
                mutable: isLet,
                source: bindingSource(nameNode),
              };
              lowerer.globalsBySymbol.set(symbol, g);
              lowerer.globalsList.push(g);
              // Mutable dyn globals hold the dyn undefined from module
              // entry (the main path's rule below): a closure called
              // above the declaration reads undefined instead of
              // faulting on NULL. An undefined-armed union does the same.
              if (g.mutable) noteVarGlobalEntryInit(lowerer, sf, g);
            }
            continue;
          }
          // A function initializer can have a native calling convention
          // even when its inferred return/parameter pieces need DYN. Keep
          // that closure in a checked-value global so class methods and
          // other module functions see its declaration-position assignment.
          // A var starts undefined; lexical bindings retain the TDZ guard.
          if (
            isJsSourceFile(sf) &&
            !lowerer.mapTypeOf(lowerer.typeOf(nameNode)) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            declValue &&
            jsDynHoldableInitializer(lowerer, declValue)
          ) {
            const initializer = declValue;
            const member = ts.isPropertyAccessExpression(initializer)
              ? nsMemberIdentOf(lowerer, initializer)
              : null;
            const generic = member && lowerer.genericFnOf(member);
            const fallback =
              (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) &&
              !initializer.typeParameters?.nodes.length
                ? lowerer.lambdaSignature(initializer).funcType
                : member && lowerer.globalOf(member)?.type.kind === "dyn"
                  ? DYN
                  : member && generic?.implicitParams
                    ? lowerer.lowerGenericFnValue(member, generic).type
                    : dynFallbackType(lowerer, nameNode, lowerer.typeOf(nameNode));
            const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
            if (
              symbol &&
              fallback &&
              (fallback.kind === "dyn" || fallback.kind === "func" || fallback.kind === "union") &&
              lowerer.dynConvertible(fallback)
            ) {
              if (!lowerer.globalsBySymbol.has(symbol)) {
                const g: IrGlobal = {
                  id: `%g.${tag}${nsPrefix}${nameNode.text}`,
                  name: nameNode.text,
                  type: DYN,
                  mutable: isLet,
                  source: bindingSource(nameNode),
                  ...(!isVarDeclared(decl) ? { tdz: true as const } : {}),
                };
                lowerer.globalsBySymbol.set(symbol, g);
                lowerer.globalsList.push(g);
                if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
              }
              continue;
            }
          }
          // JS declarations whose STRICT type has no mapping register no
          // global at all: the declaration lowers as an %init-body LOCAL
          // whose type adopts the initializer's (lowerVarDecl's JS
          // rule — `new Set([...tokens])` becomes a real Set<string>),
          // and closures created in the init body capture it normally.
          // References from separately-declared functions cascade to
          // their own per-site runtime fences.
          const factoryType =
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            decl.initializer &&
            ts.isNewExpression(decl.initializer)
              ? (objectFactoryGlobalType(lowerer, decl.initializer) ?? undefined)
              : undefined;
          // Prefer the initializer's native namespace or proxy storage
          // where it is more precise than the declaration's checker type.
          const handleT =
            ts.isIdentifier(decl.name) && nameNode === decl.name
              ? ((isNativeProxyInitializer(lowerer, decl.initializer) ? DYN : null) ??
                staticImportNamespaceType(lowerer, decl.initializer) ??
                null)
              : null;
          // JavaScript factory results with unmappable annotations still
          // need shared storage. Unannotated callable unions also use a
          // checked slot; mappable authored annotations keep their layout.
          const unannotatedCall = !decl.type && !hasJsTypeAnnotation(decl);
          const callSignature =
            (isJsSourceFile(sf) || unannotatedCall) &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer)
              ? lowerer.checker.getResolvedSignature(decl.initializer)
              : undefined;
          const callDeclaration = callSignature && callSignature.declaration;
          const callType =
            callDeclaration && isJsSourceFile(ts.getSourceFileOfNode(callDeclaration))
              ? lowerer.mapTypeOf(lowerer.typeOf(nameNode))
              : null;
          const inferredJsCall =
            callDeclaration &&
            isJsSourceFile(ts.getSourceFileOfNode(callDeclaration)) &&
            (!callType ||
              (unannotatedCall &&
                callType.kind === "union" &&
                lowerer.unions.get(callType.unionId)?.arms.some((arm) => arm.kind === "func")));
          if (
            !factoryType &&
            !inferredJsCall &&
            isJsSourceFile(sf) &&
            !lowerer.mapTypeOf(lowerer.typeOf(nameNode))
          )
            continue;
          // A binding initialized with a CommonJS module's whole export
          // holds that export object itself: Node's object, the same one
          // every requirer reads. Unboxing the checked-dynamic object into
          // the checker's static shape would copy it, so `a === lib` would
          // answer false where Node answers true. (lowerVarDecl takes the
          // same rule for locals.)
          let holdsCjsModuleValue = false;
          if (!decl.type && !hasJsTypeAnnotation(decl) && ts.isIdentifier(decl.name)) {
            let source: ts.Expression | undefined = decl.initializer;
            while (source !== undefined && ts.isParenthesizedExpression(source))
              source = source.expression;
            holdsCjsModuleValue =
              source !== undefined &&
              ts.isIdentifier(source) &&
              lowerer.cjsLocalModuleBindingOf(source);
          }
          let type = holdsCjsModuleValue
            ? DYN
            : (handleT ?? factoryType ?? (inferredJsCall ? DYN : lowerer.irTypeOf(nameNode)));
          // A non-null asserted dictionary read may still hold undefined at
          // run time (`const value = record[key]!`): an unannotated
          // module-level binding keeps the index value's undefined arm, so
          // `typeof`, string conversion and arithmetic observe the missing
          // key as Node does. A number slot would trap on the undefined the
          // assertion left.
          const assertedDictionaryType = assertedDictionaryBindingType(lowerer, decl);
          if (assertedDictionaryType !== null) type = assertedDictionaryType;
          // `const x = dynValue as T` whose uses only read declared members:
          // the assertion erases, so the binding holds the dynamic value.
          if (lenientDynCastBinding(lowerer, decl)) type = DYN;
          // `const made = new V()` where V is a mixin RESULT binding: the
          // checker types the value by the class expression the mixin body
          // returns, but the binding holds the call site's INSTANTIATION
          // (lowerVarDecl takes the same rule for locals —
          // mixinInstantiationNewType).
          if (
            !decl.type &&
            type.kind === "object" &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name
          ) {
            const constructed = mixinInstantiationNewType(lowerer, decl);
            if (constructed) type = constructed;
          }
          // An initializer-less `let` without an annotation takes its
          // writes' type, as a function's local does (lowerVarDecl's own
          // binding path): `let stat; try { stat = lstatSync(".") } catch
          // { stat = null }` holds `Stats | null` rather than an
          // unchecked-dynamic slot.
          const evolvedGlobal =
            type.kind === "dyn" &&
            isLet &&
            !isVarDeclared(decl) &&
            decl.type === undefined &&
            decl.initializer === undefined
              ? inferredEvolvingLetType(lowerer, decl)
              : null;
          if (evolvedGlobal) type = evolvedGlobal;
          // A MODULE-LEVEL JavaScript binding initialized by a call whose
          // callee answers a raw JS value (`var out = process(u)`, where
          // `process` returns an array literal holding a reused binding)
          // holds whatever the call answered. The checker inferred its
          // union from the callee's spelling; a typed slot converts on
          // extraction (`out[0]` throws "expected number at $[0]" where
          // Node reads the element). lowerVarDecl applies the same rule to
          // locals (rawCallAnswer).
          if (
            isJsSourceFile(sf) &&
            !lowerer.checkedJsFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            decl.initializer !== undefined &&
            rawCallAnswer(lowerer, decl.initializer)
          )
            type = DYN;
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
            !decl.initializer.typeParameters?.nodes.length
          ) {
            type = lowerer.lambdaSignature(decl.initializer).funcType;
          }
          // Namespace aliases of inferred helpers carry the helper's
          // settled callable, whose return can differ from checker inference.
          // Keep a shared checked slot before any consumer specializes it.
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            type.kind === "func" &&
            decl.initializer &&
            ts.isPropertyAccessExpression(decl.initializer)
          ) {
            const member = nsMemberIdentOf(lowerer, decl.initializer);
            if (member && lowerer.genericFnOf(member)?.implicitParams) type = DYN;
            else if (member) {
              const source = lowerer.globalOf(member);
              if (source?.type.kind === "func") type = source.type;
            }
          }
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer) &&
            type.kind === "union"
          ) {
            const arms = lowerer.unions.get(type.unionId)?.arms;
            if (
              arms?.some((arm) => arm.kind === "record") &&
              arms.every((arm) => isUnitType(arm) || arm.kind === "record")
            )
              type = DYN;
          }
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer &&
            ts.isNewExpression(decl.initializer) &&
            lowerer.mapTypeOf(lowerer.typeOf(decl.initializer.expression))?.kind === "dyn" &&
            !(
              ts.isIdentifier(decl.initializer.expression) &&
              lowerer.isStdlibSymbol(
                lowerer.checker.getSymbolAtLocation(decl.initializer.expression),
              )
            )
          )
            type = DYN;
          // Calls through checked function values retain their object
          // identity, including symbol keys absent from inferred records.
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            type.kind === "record" &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer) &&
            lowerer.dynConvertible(type)
          ) {
            type = DYN;
          }
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            type.kind === "record" &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer) &&
            ts.isPropertyAccessExpression(decl.initializer.expression) &&
            lowerer.stdlibGlobalMember(decl.initializer.expression, "Object") === "assign" &&
            decl.initializer.arguments.nodes.some(
              (arg) => ts.isIdentifier(arg) && lowerer.globalOf(arg)?.type.kind === "dyn",
            )
          ) {
            type = DYN;
          }
          // Runtime-arity JavaScript callables can be returned by a
          // checked factory. Keep that callable boxed instead of asking
          // a fixed-signature adapter to reconstruct its hidden rest ABI.
          // A binding the checker types as a primitive constructor
          // (`const convert = String`) holds that function itself.
          if (
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            type.kind === "func" &&
            type.rest === true &&
            type.restAbi === undefined &&
            !holdsPrimitiveConstructors(lowerer.typeOf(decl.name), lowerer.typeCtx)
          )
            type = DYN;
          if (
            isJsSourceFile(sf) &&
            isLet &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            (type.kind === "object" || jsBindingHasOpenWrites(lowerer, decl))
          )
            type = DYN;
          // JavaScript call results may retain a checked array supplied by
          // the caller. A typed global here would copy it on extraction.
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            type.kind === "array" &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer)
          )
            type = DYN;
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer &&
            ts.isNewExpression(decl.initializer) &&
            lowerer.isStdlibGlobal(decl.initializer.expression, "Array") &&
            (type.kind !== "array" || type.elem.kind === "dyn")
          )
            type = DYN;
          // Unannotated JavaScript aliases retain an existing native
          // checked object instead of copying it into an inferred record.
          if (
            isJsSourceFile(sf) &&
            !decl.type &&
            !hasJsTypeAnnotation(decl) &&
            decl.initializer &&
            ts.isIdentifier(decl.initializer) &&
            (type.kind === "record" || type.kind === "func")
          ) {
            const source = lowerer.globalOf(decl.initializer);
            if (source?.type.kind === "dyn") type = DYN;
          }
          // JavaScript bind inference can leave an artificial tuple-rest
          // signature. Keep the returned callable's runtime arity intact.
          if (
            isJsSourceFile(sf) &&
            type.kind === "func" &&
            decl.initializer &&
            ts.isCallExpression(decl.initializer) &&
            ts.isPropertyAccessExpression(decl.initializer.expression) &&
            decl.initializer.expression.name.text === "bind" &&
            lowerer.isStdlibMember(decl.initializer.expression) &&
            decl.type === undefined &&
            !hasJsTypeAnnotation(decl)
          ) {
            type = DYN;
          }
          // An exact class behind a generic interface keeps its native
          // representation so generic calls can specialize against its body.
          if (
            (type.kind === "record" || type.kind === "dyn") &&
            ts.isIdentifier(decl.name) &&
            nameNode === decl.name &&
            genericIfaceBindingKeepsClass(lowerer, decl, type)
          ) {
            const initT = lowerer.mapTypeOf(lowerer.typeOf(decl.initializer!));
            if (initT?.kind === "object") type = initT;
          }

          // File-scope unit-only bindings (`var x: undefined`, `const
          // y: void = undefined`) ride the unit-only union, exactly
          // like function-scope locals (lowerVarDecl's rule).
          if (type.kind === "void" && isUnitOnlyTsType(lowerer.typeOf(nameNode))) {
            type = unitOnlyUnion(lowerer.unions);
          }
          if (type.kind === "void") lowerer.badType(nameNode, lowerer.typeOf(nameNode));
          // A JS `const|let|var f = require("./m")` of a module whose whole
          // export is chosen at run time holds the value the require
          // answered at this position (a later module.exports replacement
          // must not change it), so the binding takes checked-dynamic
          // storage and its own assignment statement.
          const runtimeExportRequire =
            isJsSourceFile(sf) && decl.initializer !== undefined && ts.isIdentifier(decl.name)
              ? inlineProgramRequireOf(lowerer, decl.initializer)
              : null;
          if (
            runtimeExportRequire !== null &&
            lowerer.cjsRuntimeWholeExportModule(runtimeExportRequire.dep)
          ) {
            type = DYN;
          }
          // A JS file-scope FUNCTION binding whose unannotated return
          // infers a record (`const wrapped = function () { return
          // expectedResult; }`): the closure VALUE lowers with a dyn
          // return (declaredReturnType's record twin — JS object
          // literals are dyn values, and a record return would copy
          // identity away), so the binding's slot must agree or an
          // adapter would re-copy at the assignment.
          if (
            isJsSourceFile(sf) &&
            type.kind === "func" &&
            (type.ret.kind === "date" ||
              (type.ret.kind === "record" && lowerer.dynConvertible(type.ret))) &&
            decl.initializer !== undefined &&
            (ts.isFunctionExpression(decl.initializer) || ts.isArrowFunction(decl.initializer)) &&
            decl.initializer.type === undefined &&
            type.params.every((pt) => pt.kind === "dyn")
          ) {
            type = { ...type, ret: DYN };
          }
          // A file-scope JS `let x = {}`: the same checked-dynamic rule
          // lowerVarDecl applies to locals — TS's empty-object-literal
          // type admits ANY later non-nullish assignment, so the static
          // empty struct cannot hold the binding's future.
          if (isLet && type.kind === "record" && isJsSourceFile(sf)) {
            const shape = lowerer.shapes.get(type.shapeId);
            if (shape && shape.fields.length === 0 && !shape.indexValue && !shape.tuple) type = DYN;
          }
          // Module vars hold real undefined until their declaration runs.
          // Unannotated JS function values need that state too: callers
          // before the initializer must see undefined and a TypeError.
          if (
            isJsSourceFile(sf) &&
            isVarDeclared(decl) &&
            type.kind === "func" &&
            lowerer.dynConvertible(type)
          )
            type = DYN;
          // Codec records keep that state in the ordinary optional union;
          // lexical codec declarations retain their separate TDZ guard.
          const codec =
            type.kind === "record" &&
            recordTextCodecClass(lowerer.shapes.get(type.shapeId)!) !== null;
          if (codec && isVarDeclared(decl)) {
            type = {
              kind: "union",
              unionId: lowerer.unions.intern([type, { kind: "undefinedT" }]),
            };
          } else if (codec && !decl.initializer) {
            lowerer.noLowering(
              "uninitialized lexical codec bindings",
              decl,
              "initialize let or const TextEncoder/TextDecoder bindings at their declaration",
            );
          }
          const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
          // A global written a Proxy-tainted value keeps checked-dynamic
          // storage from its declaration: destructuring assignments lower
          // before the declarations they write to, so the decision cannot
          // wait for lowerVarDecl.
          if (
            symbol !== undefined &&
            (lowerer.proxyTaintedSymbols.has(symbol) ||
              proxyTaintedAssignmentSymbols(lowerer, sf).has(symbol))
          )
            type = DYN;
          // Merged `var` redeclarations (`var y = 1; ...; var y = 2;` —
          // one symbol) register exactly one global; later declarations
          // are plain assignments.
          if (!symbol || lowerer.globalsBySymbol.has(symbol)) continue;
          const g: IrGlobal = {
            id: `%g.${tag}${nsPrefix}${nameNode.text}`,
            name: nameNode.text,
            type,
            mutable: isLet,
            source: bindingSource(nameNode),
            // A function pointer must not be dereferenced before a lexical
            // declaration assigns it. The shared pointer TDZ guard handles
            // these bindings like stored codec records.
            ...((codec || type.kind === "func") && !isVarDeclared(decl)
              ? { tdz: true as const }
              : {}),
          };
          lowerer.globalsBySymbol.set(symbol, g);
          lowerer.globalsList.push(g);
          if (
            runtimeExportRequire !== null &&
            lowerer.cjsRuntimeWholeExportModule(runtimeExportRequire.dep)
          ) {
            lowerer.jsWidenedBindings.add(symbol);
            lowerer.cjsRuntimeRequireBindings.add(symbol);
          }
          // `let f: T;` initializes the binding (to undefined) where the
          // declaration runs: later writes are ordinary stores, which the
          // pointer guard alone would refuse (markCycleEarlyBindings).
          if (g.tdz && !decl.initializer)
            lowerer.uninitializedLexicalGlobals.set(g.id, { name: nameNode, module: sf, symbol });
          // Mutable checked-dynamic LET globals ride the same entry
          // init: a closure called above the declaration statement
          // reads the dyn undefined instead of faulting on NULL — the
          // dyn face of let's documented pre-declaration window (Node
          // throws the TDZ ReferenceError there).
          if (
            isVarDeclared(decl) ||
            evolvedGlobal !== null ||
            (g.type.kind === "dyn" && g.mutable)
          ) {
            noteVarGlobalEntryInit(lowerer, sf, g);
          }
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          if (retries < MAX_GLOBAL_RETRIES && globalSlotRetry(lowerer, sf, e)) {
            retries++;
            retriedIndex = nameIndex;
            nameIndex--;
            continue;
          }
          // diagnostic already recorded; lowering the statement poisons
          // too — and in a JS file BOTH defer to the statement's
          // runtime fence (deferJsCollectionDiags).
          deferJsCollectionDiags(lowerer, sf, diagsBefore);
        }
      }
    }
  }
  if (isJsSourceFile(sf)) {
    registerCjsConditionalWholeExportGlobals(lowerer, sf, tag);
    registerCjsRuntimeWholeExportValueGlobals(lowerer, sf, tag);
    registerCjsConditionalAliasGlobals(lowerer, sf, tag);
    registerNestedCjsExportMembers(lowerer, sf, tag, topStmts);
  }
  // A use may lower before the declaration that binds it: record here, from
  // the declaration's AST, which module bindings hold receiver-free function
  // values, so a signature adapter of such a value keeps a static receiver.
  for (const stmt of topStmts) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations.nodes) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
      const g = lowerer.globalOf(decl.name);
      if (g === null) continue;
      if (declInitializerIsReceiverFree(lowerer, decl.initializer)) {
        lowerer.receiverFreeGlobalBindings.add(g.id);
        continue;
      }
      const literal = withoutParenthesesAsSatisfiesNonNull(decl.initializer);
      if (!ts.isObjectLiteralExpression(literal) || recordBindingIsRewritten(lowerer, decl))
        continue;
      const fields: string[] = [];
      for (const property of literal.properties.nodes) {
        if (!ts.isPropertyAssignment(property)) continue;
        const name = ts.isIdentifier(property.name)
          ? property.name.text
          : ts.isStringLiteral(property.name)
            ? property.name.text
            : undefined;
        if (name !== undefined && declInitializerIsReceiverFree(lowerer, property.initializer))
          fields.push(name);
      }
      if (fields.length > 0)
        lowerer.receiverFreeGlobalRecordFields.set(g.id, JSON.stringify(fields.sort()));
    }
  }
}

/** Localized failure's commit point for module globals (design §3.3):
 * collectGlobals commits a global's type failure directly, before any body
 * lowers, so it degrades here and the registration runs again. */
function globalSlotRetry(lowerer: Lowerer, sf: ts.SourceFile, e: PoisonError): boolean {
  if (isJsSourceFile(sf)) return false;
  const slot = lowerer.degradeAtCommit(e, GLOBAL_SLOTS);
  if (slot === null) return false;
  lowerer.noteDynamicSlot(slot);
  return true;
}

const MAX_GLOBAL_RETRIES = 16;
const GLOBAL_SLOTS: ReadonlySet<TypeFailureSlot> = new Set<TypeFailureSlot>(["global"]);

/** Registers the entry-init note for a `var` module global: JS hoists
 * module vars to `undefined` at module entry, so an undefined-armed slot
 * must hold the interned undefined arm BEFORE the body runs (a function
 * called above the declaration statement may read it — lowerFileInit
 * emits the assigns right after the run-once guard). Checked-dynamic
 * slots hold the dyn undefined the same way (a NULL dyn is a trap, not
 * a value). Other types need nothing: tsc's flow analysis rejects their
 * direct early reads, and closure reads share let's documented
 * zero/NULL divergence window. */
function noteVarGlobalEntryInit(lowerer: Lowerer, sf: ts.SourceFile, g: IrGlobal): void {
  // Every var global is noted: the runtime-optional analysis may still
  // widen its type to an undefined-armed union (a var read before its
  // first store), and the module entry stores undefined for the types
  // that hold it once that settled. 'any' globals need the entry init
  // exactly like undefined-armed unions: tsc never guards `any` reads,
  // so `var x: any;` is readable before any assignment and its slot must
  // hold native undefined rather than a C-level NULL (an op or validated
  // exit on NULL is memory-unsafe, not a TypeError).
  const inits = lowerer.varGlobalEntryInits.get(sf) ?? [];
  inits.push(g);
  lowerer.varGlobalEntryInits.set(sf, inits);
}

/** A JavaScript require declaration the statement lowering treats as alias
 * plumbing (lowerVarDeclarator): no storage, the reads resolve through to
 * the module. JSON documents and native FFI requires keep their storage. */
function requireAliasDecl(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (splitRequireBindingOf(lowerer, decl) !== null) return true;
  // A binding of a module whose whole export is chosen at run time keeps its
  // own storage: Node's require answered a value at THIS position, and a
  // replacement the module performs later does not change it.
  if (decl.initializer !== undefined && ts.isIdentifier(decl.name)) {
    const req = inlineProgramRequireOf(lowerer, decl.initializer);
    if (req !== null && lowerer.cjsRuntimeWholeExportModule(req.dep)) return false;
  }
  return (
    decl.initializer !== undefined &&
    requireSpecOf(decl.initializer) !== null &&
    !isNativeFfiRequire(lowerer, decl.initializer) &&
    !isJsonRequireDecl(lowerer, decl) &&
    isJsSourceFile(decl.getSourceFile())
  );
}

/** The registrations a top-level require declaration does make. `const
 * process = require('node:process')` aliases the global process
 * (stdlibGlobalAliasDecl's require form) so reads through the binding
 * lower via the process surface. In `const { codes: { ERR_X } } =
 * require("./errors")` the outer keys stay alias plumbing, but a nested
 * pattern destructures the export's value at the require, so its bindings
 * own storage like any destructured declaration. Getters and mutable
 * exports also need storage for their declaration-time snapshots. */
function registerRequireDeclBindings(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  list: ts.VariableDeclarationList,
  decl: ts.VariableDeclaration,
  tag: string,
): void {
  if ((list.flags & ts.NodeFlags.Const) !== 0)
    stdlibGlobalAliasDecl(lowerer, decl.name, decl.initializer);
  const isLetList =
    (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
  // A top-level require binding is alias plumbing with no storage; a read
  // from a function defined BEFORE the declaration runs while the require
  // is still evaluating, where Node throws ReferenceError (the const
  // binding is in its temporal dead zone). Those reference identifiers get
  // a done flag; lowerRequireDeclaration sets it once the require returns.
  if (
    ts.isIdentifier(decl.name) &&
    (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) !== 0 &&
    isJsSourceFile(sf) &&
    decl.initializer !== undefined &&
    requireSpecOf(decl.initializer) !== null
  ) {
    const symbol =
      lowerer.checker.getSymbolAtLocation(decl.name) ??
      lowerer.resolveValueSymbol(decl.name) ??
      undefined;
    const statement = decl.parent?.parent;
    if (symbol !== undefined && statement !== undefined && ts.isVariableStatement(statement)) {
      const name = decl.name.text;
      const refs: ts.Identifier[] = [];
      const collect = (node: ts.Node): void => {
        ts.walkPreorder(node, (child) => {
          if (ts.isIdentifier(child) && child.text === name) {
            try {
              if (lowerer.checker.getSymbolAtLocation(child) === symbol) refs.push(child);
            } catch {
              // a query the checker cannot answer names no early read
            }
          }
          return undefined;
        });
      };
      const statements = sf.statements.nodes;
      const at = statements.indexOf(statement);
      for (let i = 0; i < statements.length; i++) {
        // Statements below the declaration run later, except a function
        // DECLARATION: it is hoisted, so a call from a module of the cycle
        // enters its body while this binding is still in its TDZ.
        if (at < 0 || i < at) collect(statements[i]!);
        else if (i > at && ts.isFunctionDeclaration(statements[i]!)) collect(statements[i]!);
      }
      if (refs.length > 0) {
        const flag: IrGlobal = {
          id: `%g.${tag}%requireDone.${name}`,
          name: `%requireDone.${name}`,
          type: BOOL,
          mutable: true,
        };
        lowerer.globalsList.push(flag);
        lowerer.requireTdzDoneBySymbol.set(symbol, flag);
        for (const ref of refs) lowerer.requireTdzDone.set(ref, flag);
      }
    }
  }
  const names = requireNestedPatternsOf(decl).flatMap((element) =>
    boundIdentifiersOf(element.name!),
  );
  const snapshots = cjsRequireSnapshotBindingsOf(lowerer, decl);
  if (snapshots !== null) {
    for (const binding of snapshots.bindings.values()) names.push(binding.name);
  }
  // A partial require() cycle's destructured binding holds the live
  // exports object's member (checked-dynamic), not the exporter's static
  // storage.
  const partialSnapshotNames =
    snapshots !== null && lowerer.program.analysis.partialCjsCycleMembers.has(snapshots.dep)
      ? new Set([...snapshots.bindings.values()].map((binding) => binding.name.text))
      : null;
  for (const nameNode of names) {
    const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
    if (!symbol || lowerer.globalsBySymbol.has(symbol)) continue;
    const mapped = partialSnapshotNames?.has(nameNode.text)
      ? DYN
      : lowerer.mapTypeOf(lowerer.typeOf(nameNode));
    const type = mapped && mapped.kind !== "void" ? mapped : DYN;
    const g: IrGlobal = {
      id: `%g.${tag}${nameNode.text}`,
      name: nameNode.text,
      type,
      mutable: isLetList,
      source: bindingSource(nameNode),
      ...((type.kind === "func" || type.kind === "dyn") && !isVarDeclared(decl)
        ? { tdz: true as const }
        : {}),
    };
    lowerer.globalsBySymbol.set(symbol, g);
    // The checker's narrowing does not describe a partial cycle's live
    // member, which can be undefined: reads stay checked-dynamic.
    if (partialSnapshotNames?.has(nameNode.text)) lowerer.jsWidenedBindings.add(symbol);
    lowerer.globalsList.push(g);
    if (isVarDeclared(decl)) noteVarGlobalEntryInit(lowerer, sf, g);
  }
  // A `const m = require("./x")` binding over a partial cycle module keeps
  // the exports object its require answered, so a member a LATER
  // `module.exports = { … }` in the target adds is not visible through it
  // (Node's object identity).
  if (ts.isIdentifier(decl.name)) {
    const dep = lowerer.cjsModuleRefDepOf(decl.initializer!);
    const symbol =
      lowerer.checker.getSymbolAtLocation(decl.name) ??
      lowerer.resolveValueSymbol(decl.name) ??
      undefined;
    if (
      dep !== null &&
      lowerer.program.analysis.partialCjsCycleMembers.has(dep) &&
      symbol !== undefined
    ) {
      const id = `%g.${tag}%requiredObject.${decl.name.text}`;
      const object: IrGlobal = {
        id,
        name: `%requiredObject.${decl.name.text}`,
        type: DYN,
        mutable: true,
      };
      if (!lowerer.globalsList.some((g) => g.id === id)) lowerer.globalsList.push(object);
      lowerer.cjsPartialRequireObjects.set(symbol, { object, dep });
    }
  }
}

/** The nested half of module-scope `var` hoisting: a `var` inside a
 * top-level BLOCK (an if arm, a loop body, a try) is module-scoped in
 * JS — other functions in the file read the same binding — so it must
 * be a module global like its top-level siblings. Walks a top-level
 * statement's insides for var-flagged declaration lists (statement and
 * for/for-in/for-of initializer positions), never descending into
 * function-likes, classes, or static blocks (each hoists to its own
 * scope). Registration mirrors the main path's identifier story:
 * JS-unmappable types register nothing (per-site fences own the
 * references), everything else gets a mutable global. */
function collectNestedVarGlobals(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  stmt: ts.Statement,
  tag: string,
): void {
  const lists: ts.VariableDeclarationList[] = [];
  // Iterative walk (walkPreorder): this sweep sees every non-var top-level
  // statement whole — the binderBinaryExpressionStress bare ~6500-term
  // chain sat within ~50 terms of overflowing the recursive form.
  ts.walkPreorder(stmt, (node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isClassStaticBlockDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node) ||
      ts.isModuleDeclaration(node)
    ) {
      return "skip";
    }
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0) {
      lists.push(node);
      return "skip"; // initializer expressions hold no further statements outside function bodies
    }
    return undefined;
  });
  for (const list of lists) {
    for (const decl of list.declarations.nodes) {
      // A nested builtin require (`if (c) { var fs = require("fs"); }`)
      // lowers to nothing: its bindings are alias plumbing wherever the
      // statement sits (lowerVarDeclarator), so they own no storage.
      if (
        requireAliasDecl(lowerer, decl) &&
        canonicalBuiltinModule(requireSpecOf(decl.initializer!)!) !== null
      )
        continue;
      for (const nameNode of boundIdentifiersOf(decl.name)) {
        const diagsBefore = lowerer.diags.length;
        try {
          if (isJsSourceFile(sf) && !lowerer.mapTypeOf(lowerer.typeOf(nameNode))) continue;
          let type = lowerer.irTypeOf(nameNode);
          // Nested-var unit-only bindings take the unit-only union too
          // (the top-level registration's rule).
          if (type.kind === "void" && isUnitOnlyTsType(lowerer.typeOf(nameNode))) {
            type = unitOnlyUnion(lowerer.unions);
          }
          if (type.kind === "void") lowerer.badType(nameNode, lowerer.typeOf(nameNode));
          if (type.kind === "record" && isJsSourceFile(sf)) {
            const shape = lowerer.shapes.get(type.shapeId);
            if (shape && shape.fields.length === 0 && !shape.indexValue && !shape.tuple) type = DYN;
          }
          if (
            type.kind === "record" &&
            recordTextCodecClass(lowerer.shapes.get(type.shapeId)!) !== null
          ) {
            type = {
              kind: "union",
              unionId: lowerer.unions.intern([type, { kind: "undefinedT" }]),
            };
          }
          const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
          if (!symbol || lowerer.globalsBySymbol.has(symbol)) continue;
          const g: IrGlobal = {
            id: `%g.${tag}${nameNode.text}`,
            name: nameNode.text,
            type,
            mutable: true,
            source: bindingSource(nameNode),
          };
          lowerer.globalsBySymbol.set(symbol, g);
          lowerer.globalsList.push(g);
          noteVarGlobalEntryInit(lowerer, sf, g);
        } catch (e) {
          if (!(e instanceof PoisonError)) throw e;
          deferJsCollectionDiags(lowerer, sf, diagsBefore);
        }
      }
    }
  }
}

/** The checker's symbol for a module's default export — the symbol a
 * default import of this module aliases to (getAliasedSymbol), so keying
 * the default's global by it makes every importer resolve to the same
 * storage through the ordinary globalOf path. Null for modules without
 * a default export (or non-module files). */
export function defaultExportSymbolOf(lowerer: Lowerer, sf: ts.SourceFile): ts.Symbol | null {
  const moduleSym = lowerer.checker.getSymbolAtLocation(sf);
  return moduleSym?.getExports().get(ts.InternalSymbolName.Default as ts.__String) ?? null;
}

/** The declaration symbol of a top-level function/class declaration,
 * covering the one legal NAMELESS form: `export default function () {}` /
 * `export default class {}`. A named declaration answers through its
 * name node; the anonymous default IS the module's `default` export
 * symbol (the binder declares it there), so collection, reachability,
 * and body lowering all key that one identity — which is also what a
 * default import's alias chain resolves to. */
export function declSymbolOf(
  lowerer: Lowerer,
  decl: ts.FunctionDeclaration | ts.ClassDeclaration,
): ts.Symbol | undefined {
  if (decl.name) return lowerer.checker.getSymbolAtLocation(decl.name);
  const isDefault =
    ts.canHaveModifiers(decl) &&
    ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) === true;
  if (!isDefault) return undefined;
  const sym = defaultExportSymbolOf(lowerer, ts.getSourceFileOfNode(decl));
  return sym ?? undefined;
}

/** `export default <expr>` in a module's init body: the first (and only)
 * assignment of the pre-registered `default` global — evaluated at the
 * statement's source position, exactly where Node runs it (Node's
 * expression defaults snapshot exactly once, here). ENTITY-NAME defaults
 * of immutable targets are alias plumbing with no storage of their own:
 * the statement lowers to nothing — importers' alias-resolved reads
 * equal the snapshot. MUTABLE entity-name defaults registered snapshot
 * storage in collection and assign it here like any expression default
 * (the identifier read takes the let's value at this statement's
 * position — Node's snapshot). A NON-alias default whose type had no
 * registration (collection reported the blocker) re-lowers the
 * expression so the expression's OWN diagnostic wins when it has one,
 * then poisons. */
export function lowerDefaultExport(lowerer: Lowerer, stmt: ts.ExportAssignment): IrStmt | null {
  const symbol = defaultExportSymbolOf(lowerer, ts.getSourceFileOfNode(stmt));
  if (symbol && symbol.flags & ts.SymbolFlags.Alias && !lowerer.globalsBySymbol.has(symbol))
    return null;
  const g = symbol ? lowerer.globalsBySymbol.get(symbol) : undefined;
  if (!g) {
    // A provably-throwing decorated class expression registered no
    // storage (the registration pass skipped it): the statement IS the
    // throw — lowerClassExpression answers the ambient undefRead.
    {
      let inner: ts.Expression = stmt.expression;
      while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
      if (
        ts.isClassExpression(inner) &&
        !isJsSourceFile(ts.getSourceFileOfNode(stmt)) &&
        inner.typeParameters === undefined &&
        (decoratorNodesOf(inner).length > 0 ||
          inner.members.nodes.some((m) => decoratorNodesOf(m).length > 0)) &&
        guaranteedDecorationThrow(lowerer, inner) !== null
      ) {
        return { kind: "exprStmt", expr: lowerer.lowerExpr(stmt.expression), loc: locOf(stmt) };
      }
    }
    lowerer.lowerExpr(stmt.expression);
    lowerer.badType(stmt.expression, lowerer.typeOf(stmt.expression));
  }
  const value = lowerer.lowerExprExpecting(stmt.expression, g.type);
  return { kind: "assign", localId: g.id, value, loc: locOf(stmt) };
}

/** Marks the runtime fences recorded since `fencesBefore` that lie in
 * `sf`'s top-level code: they run when the module initializes. A fence
 * inside a function, or inside a class member that runs later (a method,
 * accessor, constructor or instance field initializer), runs when that
 * code is called. */
function markModuleInitFences(lowerer: Lowerer, sf: ts.SourceFile, fencesBefore: number): void {
  for (let i = fencesBefore; i < lowerer.runtimeFences.length; i++) {
    const fence = lowerer.runtimeFences[i]!;
    if (fence.loc.file !== sf.fileName || runsAfterModuleInit(lowerer, sf, fence.loc.start))
      continue;
    lowerer.runtimeFences[i] = { ...fence, startup: true };
  }
}

/** Whether the code at `pos` sits in a function or a later-running class
 * member body. A function that runs where it is written (an IIFE, an array
 * iteration callback) is module-init code. */
function runsAfterModuleInit(lowerer: Lowerer, sf: ts.SourceFile, pos: number): boolean {
  let later = false;
  ts.walkPreorder(sf, (node) => {
    if (node.pos > pos || node.end <= pos) return "skip";
    if (
      (ts.isFunctionLike(node) && !runsWhereWritten(lowerer, node)) ||
      (ts.isPropertyDeclaration(node) &&
        !node.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))
    ) {
      later = true;
      return "stop";
    }
    return undefined;
  });
  return later;
}

export function lowerFileInit(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  stmts: ts.Statement[],
  name: string,
): IrFunction {
  const isAsync = lowerer.asyncInitFiles.has(sf);
  const ctx = newFnCtx(false, null, null, VOID);
  ctx.isAsync = isAsync;
  const fencesBefore = lowerer.runtimeFences.length;
  lowerer.fnStack.push(ctx);
  try {
    const loc0: SrcLoc = { file: sf.fileName, start: 0, end: 0 };
    const header: IrStmt[] = [];
    const asyncDeps: { completionId: string; loc: SrcLoc; cycleInternal: boolean }[] = [];
    const guardId = lowerer.moduleGuardOf.get(sf);
    if (guardId !== undefined) {
      header.push({
        kind: "if",
        cond: { kind: "varRef", localId: guardId, type: BOOL, loc: loc0 },
        then: [{ kind: "return", value: null, loc: loc0 }],
        else_: null,
        loc: loc0,
      });
      // The flag sets BEFORE the body runs — Node marks the cache entry
      // before evaluating too (moot while cycles are fenced, but the
      // honest order costs nothing).
      header.push({
        kind: "assign",
        localId: guardId,
        value: { kind: "boolLit", value: true, type: BOOL, loc: loc0 },
        loc: loc0,
      });
    }
    // Modules Node can revisit mid-evaluation (a require(esm) cycle test)
    // mark their evaluation window before their dependencies run.
    const evaluatingId = lowerer.moduleEvaluatingOf.get(sf);
    if (evaluatingId !== undefined) {
      header.push({
        kind: "assign",
        localId: evaluatingId,
        value: { kind: "boolLit", value: true, type: BOOL, loc: loc0 },
        loc: loc0,
      });
    }
    if (sf === lowerer.entry) header.push(...lowerer.punycodeLinkWarning());
    // Modules shared with Node islands register before any module runs
    // (NI-6); the plan also creates their declarations' TDZ flags.
    if (sharedModulePlans(lowerer).length > 0 && sf === lowerer.entry)
      header.push(...sharedModuleRegistrations(lowerer));
    // A module that reads builtin globals through the global object, by
    // computed names or through a sloppy-mode function's `this`, or that
    // stores the global object as a value, installs the program's lookup
    // before its body runs.
    if (installsGlobalValues(lowerer, sf)) header.push(...globalValuesInstall(lowerer, loc0, sf));
    if (
      (sf === lowerer.entry ||
        lowerer.workerTargets.includes(sf) ||
        lowerer.forkTargets.includes(sf)) &&
      (lowerer.createsWrappers ??= programCreatesWrappers(lowerer))
    )
      header.push(...wrapperConstructorInstalls(lowerer, loc0));
    // Top-level `this` of a CommonJS module: its object exists before the
    // module's first statement (lowerCjsTopLevelThis).
    const exportsThis = lowerer.cjsExportsThis.get(sf);
    if (exportsThis) {
      header.push({
        kind: "assign",
        localId: exportsThis.id,
        value: { kind: "dynObjLit", fields: [], type: DYN, loc: loc0 },
        loc: loc0,
      });
    }
    // A module whose `module.exports` object some code takes as a value
    // starts it as Node does: the original exports object (top-level `this`
    // when the module has one), empty until the module's writes fill it.
    const exportsObject = lowerer.cjsExportsObjects.get(sf);
    if (exportsObject) {
      header.push({
        kind: "assign",
        localId: exportsObject.id,
        value: exportsThis
          ? { kind: "varRef", localId: exportsThis.id, type: DYN, loc: loc0 }
          : { kind: "dynObjLit", fields: [], type: DYN, loc: loc0 },
        loc: loc0,
      });
    }
    // Node's Module object answers the module's exports object: a view another
    // module reads (require.cache's entry, a parent's children) holds the one
    // object the module materializes — the top-level `this` object, or the
    // object a value use needs when the module has no `this` at all.
    const materializedExports = exportsObject ?? exportsThis;
    if (materializedExports !== undefined) {
      const exportsModuleRef = cjsModuleRef(lowerer, sf);
      if (exportsModuleRef !== null) {
        header.push({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "module.setExportsDyn",
            args: [
              exportsModuleRef,
              { kind: "varRef", localId: materializedExports.id, type: DYN, loc: loc0 },
            ],
            type: VOID,
            loc: loc0,
          },
          loc: loc0,
        });
      }
    }
    // The module's initial `module.exports` IS that same object: Node starts
    // the wrapper with `this === module.exports === exports`, so an identity
    // test before a replacement answers true. A module that never observes
    // the original object's identity starts from a fresh empty one.
    const runtimeExport = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
    if (runtimeExport !== null) {
      header.push({
        kind: "assign",
        localId: runtimeExport.id,
        value: exportsThis
          ? { kind: "varRef", localId: exportsThis.id, type: DYN, loc: loc0 }
          : { kind: "dynObjLit", fields: [], type: DYN, loc: loc0 },
        loc: loc0,
      });
    }
    // Reassigned function declarations are initialized when the module
    // starts, as declarations are hoisted: before its dependencies run, so
    // a module of an import cycle can call one while it initializes. Their
    // statements then lower to nothing (rebindable-functions.ts).
    for (const stmt of stmts) {
      if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !isRebindableFunction(lowerer, stmt))
        continue;
      const g = lowerer.globalsByDeclNode.get(stmt);
      if (!g) continue;
      header.push({
        kind: "assign",
        localId: g.id,
        value: lowerer.coerceToExpected(lowerer.lowerLambda(stmt), DYN),
        loc: locOf(stmt),
      });
      ctx.hoistedFnDecls.add(stmt);
    }
    const islandActions = lowerer.islandImportActions.get(sf);
    const islandPlaced = new Set<ts.Statement>();
    // Asynchronous island loads (an ES module importer of an island whose
    // graph awaits at its top level): the load starts where the import
    // stands, and the module global is assigned after every dependency of
    // this module has settled — Node's module evaluator starts the whole
    // dependency list in source order and runs the importer body last.
    const islandAsyncStarts: { promiseId: string; globalId: string; loc: SrcLoc }[] = [];
    const placeIslandAction = (action: IrStmt, into: IrStmt[]): void => {
      if (action.kind !== "assign" || !lowerer.islandAsyncGlobals.has(action.localId)) {
        into.push(action);
        return;
      }
      if (!isAsync)
        throw new Error(`an asynchronous island load in a synchronous module: ${sf.fileName}`);
      const promiseT: IrType = { kind: "promise", inner: DYN };
      const local = lowerer.declareHiddenLocal("%islandLoad", promiseT);
      header.push({ kind: "varDecl", localId: local.id, init: action.value, loc: action.loc });
      islandAsyncStarts.push({
        promiseId: local.id,
        globalId: action.localId,
        loc: action.loc,
      });
    };
    // Module-scope `var` hoisting runs BEFORE any dependency: ECMAScript
    // instantiates every module of the graph (module `var` bindings read
    // undefined) before any body evaluates, so a dependency that reads the
    // binding during its own evaluation must already see undefined rather
    // than the storage's NULL. The run-once guard above returns on a
    // cache-hit revisit before these assigns, so they never reset a live
    // binding. Undefined-armed slots hold the interned undefined;
    // checked-dynamic slots hold the dyn undefined the same way.
    // A union slot the body retypes checked-dynamic (lowerVarDecl: a
    // JavaScript var initialized with an existing checked-dynamic object)
    // gets the dyn undefined once the body has lowered.
    const unionEntryInits: { at: number; g: IrGlobal }[] = [];
    // A retyping pass (the JavaScript hoisted read's operator widening) can
    // give a module binding checked-dynamic storage after collection noted
    // it. A NULL dyn slot is a trap, not undefined, so every mutable dyn
    // global this module declares holds the dyn undefined from module entry
    // like the noted ones.
    const entryInits = [...(lowerer.varGlobalEntryInits.get(sf) ?? [])];
    const entryInitIds = new Set(entryInits.map((g) => g.id));
    for (const g of lowerer.globalsList) {
      if (entryInitIds.has(g.id) || !g.mutable || g.type.kind !== "dyn") continue;
      // A lexical binding keeps its NULL TDZ sentinel: its early reads are
      // checked, not answered with undefined.
      if (g.tdz !== undefined || g.initFlag !== undefined) continue;
      if (g.source?.scope.file !== sf.fileName) continue;
      entryInits.push(g);
      entryInitIds.add(g.id);
    }
    // With an exact cycle, %main filled every var slot before any body ran
    // (moduleVarEntryInits): a second fill here would reset a value a
    // hoisted function wrote while this module was still unentered.
    const preambleFilledVars = lowerer.program.analysis.exactCycleMembers.size > 0;
    for (const g of entryInits) {
      if (preambleFilledVars) break;
      if (g.type.kind !== "union" && g.type.kind !== "dyn") continue;
      const wrapped =
        g.type.kind === "dyn" ? dynUndefinedExpr(loc0) : lowerer.unassignedSlotInit(g.type, loc0);
      if (wrapped) {
        if (g.type.kind === "union") unionEntryInits.push({ at: header.length, g });
        // A let global whose early reads are checked (initFlag) only
        // gets its storage filled here: this is not the source write, so
        // it must neither run the TDZ check nor set the flag.
        header.push({
          kind: "assign",
          localId: g.id,
          value: wrapped,
          ...(g.initFlag !== undefined ? { initializes: true as const } : {}),
          loc: loc0,
        });
      }
    }
    for (const { stmt, dep } of orderedImportsOf(lowerer.program, sf)) {
      const island = islandActions?.get(stmt);
      if (island !== undefined) {
        for (const action of island) placeIslandAction(action, header);
        islandPlaced.add(stmt);
      }
      const npm = lowerer.npmInitActions.get(sf)?.get(stmt);
      if (npm !== undefined && npm.length > 0) {
        header.push(...npm);
      } else if (dep !== null && dep !== sf) {
        // dep === sf is the self-import (the package self-name resolving
        // to the importing module): Node answers it from the module
        // cache mid-evaluation — no re-evaluation, nothing to call (and
        // the ENTRY has no run-once guard, so a self-call would recurse).
        const depInit = lowerer.initNameOf.get(dep);
        if (depInit !== undefined) {
          const loc = locOf(stmt);
          const depAsync = lowerer.asyncInitFiles.has(dep);
          if (depAsync && !isAsync) {
            // Node throws at the require: a CommonJS module cannot load an
            // ES-module graph that awaits at its top level.
            const throwLoc = locOf(stmt);
            header.push({
              kind: "exprStmt",
              expr: nodeThrowExpr(
                0,
                "ERR_REQUIRE_ASYNC_MODULE",
                "require() cannot be used on an ESM graph with top-level await. " +
                  "Use import() instead. To see where the top-level await comes from, " +
                  "use --experimental-print-required-tla." +
                  `\nRequired module: ${dep.fileName}` +
                  `\nRequire stack:\n- ${sf.fileName}`,
                VOID,
                throwLoc,
              ),
              loc: throwLoc,
            });
            continue;
          }
          const call: IrExpr = {
            kind: "call",
            callee: depInit,
            args: [],
            type: depAsync ? { kind: "promise", inner: VOID } : VOID,
            loc,
          };
          if (depAsync) {
            // Start every dependency in source order before waiting for
            // any of them. ECMAScript's module evaluator continues into
            // later sibling dependencies while an earlier one is
            // suspended; the importer body waits for all of them.
            const p = lowerer.declareHiddenLocal("%depInit", { kind: "promise", inner: VOID });
            header.push({ kind: "varDecl", localId: p.id, init: call, loc });
            const sfCycle = lowerer.asyncCycleRepresentativeOf.get(sf);
            const depCycle = lowerer.asyncCycleRepresentativeOf.get(dep);
            const cycleInternal = sfCycle !== undefined && sfCycle === depCycle;
            // An importer outside the requested member's SCC waits for
            // the SCC's RUNTIME root, not merely that member's promise.
            // Another earlier sibling can already have entered the cycle
            // through a different member; a non-root member may complete
            // while the root remains suspended. The eager spawn above has
            // published the root by the time it returns. Internal edges
            // keep the member promise: their guard-hit completion is what
            // breaks recursive evaluation without an await hop.
            const completionId =
              !cycleInternal && depCycle !== undefined
                ? lowerer.asyncCyclePromiseOf.get(dep)!
                : p.id;
            asyncDeps.push({
              completionId,
              loc,
              cycleInternal,
            });
          } else {
            header.push({ kind: "exprStmt", expr: call, loc });
            // An ES-module importer links a CommonJS dependency: Node
            // copies its lexer-visible exports here, and builds the
            // module's namespace object at this first link.
            if (
              (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
              !isCjsJsFile(sf, lowerer.program) &&
              isCjsJsFile(dep, lowerer.program)
            ) {
              header.push(...cjsAccessorSnapshotStores(lowerer, dep, stmt));
              header.push(...lowerer.cjsNamespaceSnapshotLinkStmts(dep, locOf(stmt)));
            }
          }
        }
      }
    }
    // An island load whose statement the import order leaves out keeps the
    // prelude's place.
    const islandUnplaced: IrStmt[] = [];
    for (const [stmt, actions] of islandActions ?? [])
      if (!islandPlaced.has(stmt))
        for (const action of actions) placeIslandAction(action, islandUnplaced);
    if (asyncDeps.length === 1) {
      const dep = asyncDeps[0]!;
      const promiseT: IrType = { kind: "promise", inner: VOID };
      const value: IrExpr = {
        kind: "varRef",
        localId: dep.completionId,
        type: promiseT,
        loc: dep.loc,
      };
      header.push({
        kind: "exprStmt",
        expr: dep.cycleInternal
          ? { kind: "intrinsic", name: "module.await", args: [value], type: VOID, loc: dep.loc }
          : { kind: "awaitExpr", value, type: VOID, loc: dep.loc },
        loc: dep.loc,
      });
    } else if (asyncDeps.length > 1) {
      const promiseT: IrType = { kind: "promise", inner: VOID };
      const loc = asyncDeps[0]!.loc;
      const entries: IrExpr = {
        kind: "arrayLit",
        elems: asyncDeps.map((dep): IrExpr => ({
          kind: "varRef",
          localId: dep.completionId,
          type: promiseT,
          loc: dep.loc,
        })),
        type: arrayOf(promiseT),
        loc,
      };
      const all: IrExpr = {
        kind: "intrinsic",
        name: "promise.all",
        args: [entries],
        type: promiseT,
        loc,
      };
      header.push({
        kind: "exprStmt",
        expr: asyncDeps.every((dep) => dep.cycleInternal)
          ? { kind: "intrinsic", name: "module.await", args: [all], type: VOID, loc }
          : { kind: "awaitExpr", value: all, type: VOID, loc },
        loc,
      });
    }
    // The asynchronous island loads settle: assign each module global its
    // namespace now, before the body, exactly as a binding initialized from
    // an awaited import. The loads themselves all started above, in source
    // order, so none is delayed by an earlier one.
    for (const load of islandAsyncStarts) {
      const promiseT: IrType = { kind: "promise", inner: DYN };
      header.push({
        kind: "assign",
        localId: load.globalId,
        value: {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: load.promiseId, type: promiseT, loc: load.loc },
          type: DYN,
          loc: load.loc,
        },
        loc: load.loc,
      });
    }
    const prelude = lowerer.jsonInitActions.get(sf) ?? [];
    // Class STATIC readonly fields, static BLOCKS, and class DECORATORS
    // run at their class statement's source position (splitFiles hoisted
    // the declarations out of `stmts`, so the statements merge back in
    // by position) — exactly when JS evaluates decorators, static
    // initializers, and blocks, so code reading an earlier module
    // binding sees its assigned value.
    const runsStatics = (c: ClassInfo): boolean =>
      lowerer.classInitFlags.has(c.def.name) ||
      (c.decl != null && lowerer.heritageClassChecks.has(c.decl)) ||
      c.callableBase !== undefined ||
      c.def.baseValueGlobal !== undefined ||
      hasRuntimeStatics(c) ||
      c.staticFields.length > 0 ||
      (c.staticBlocks?.length ?? 0) > 0 ||
      c.classDecorators !== undefined ||
      // A legacy class with only MEMBER or constructor PARAMETER decorators
      // still runs their applications at its statement.
      c.legacyMemberDecorations !== undefined ||
      c.legacyConstructorDecorations !== undefined;
    const statics: {
      pos: number;
      info: ClassInfo | null;
      deferred?: { symbol: ts.Symbol; decl: ts.ClassDeclaration };
    }[] = [...lowerer.classes.values()]
      .filter(
        (c) =>
          // Class DECLARATIONS only: expression classes run their static
          // inits through pendingClassExprInits (below) at the statement
          // that evaluates them. MIXIN instantiations join by their CALL
          // SITE's position instead (below) — their inner class node may
          // even live in another file.
          c.decl &&
          ts.isClassDeclaration(c.decl) &&
          !c.mixinInstance &&
          ts.getSourceFileOfNode(c.decl) === sf &&
          runsStatics(c),
      )
      .map((c) => ({ pos: ts.tokenStartOfNode(c.decl!), info: c }));
    // Localized failure: a deferred class with static field initializers
    // is reached at its statement, where Node runs them. Its place retries
    // it (retryDeferredAtDeclaration), and once it has registered there or
    // through an earlier flush, its initializers lower in place.
    for (const symbol of lowerer.deferredCollectors.keys())
      for (const decl of symbol.declarations)
        if (
          ts.isClassDeclaration(decl) &&
          ts.getSourceFileOfNode(decl) === sf &&
          hasStaticFieldInitializer(decl)
        )
          statics.push({ pos: ts.tokenStartOfNode(decl), info: null, deferred: { symbol, decl } });
    const lowerStaticsAt = (entry: (typeof statics)[number]): IrStmt[] => {
      let info = entry.info;
      if (entry.deferred) {
        if (!lowerer.retryDeferredAtDeclaration(entry.deferred.symbol)) return [];
        info = lowerer.classes.get(lowerer.classNamer(entry.deferred.decl)) ?? null;
        if (info === null || !runsStatics(info)) return [];
      }
      return withClassInitFlag(lowerer, info!, lowerer.lowerStaticFieldInits(info!));
    };
    // Statics-bearing MIXIN instantiations whose call evaluates in THIS
    // file: their declaration-time code runs when the call does — the
    // top-level statement lower-mixins recorded. Insertion order is
    // demand order (a nested mixin's base instantiates first, a
    // heritage base before its derived class), so the stable sort keeps
    // JS's evaluation order at equal positions.
    for (const c of lowerer.classes.values()) {
      const ms = c.mixinInstance?.statics;
      if (ms && ms.sf === sf) statics.push({ pos: ms.pos, info: c });
    }
    statics.sort((a, b) => a.pos - b.pos);
    // Function+namespace merges: the merged block's exported FUNCTIONS
    // join the function object at their declaration's source position
    // (`fmt.helper = helper` in Node's emit), which fixes the members'
    // own-key order among a block's statements (lower-fundule.ts).
    const funduleFns = [...(lowerer.funduleFnStores.get(sf) ?? [])].sort(
      (a, b) => ts.tokenStartOfNode(a) - ts.tokenStartOfNode(b),
    );
    // A member function whose type has no value form (badType) has pushed
    // its diagnostic: the store contributes nothing and the compilation
    // stops on that diagnostic, as for a statement.
    const funduleFnStoreAt = (decl: ts.FunctionDeclaration): IrStmt[] => {
      try {
        return lowerFunduleFnStore(lowerer, decl);
      } catch (e) {
        if (!(e instanceof PoisonError)) throw e;
        return [];
      }
    };
    const body = [...header, ...islandUnplaced, ...prelude];
    let at = 0;
    let funduleAt = 0;
    const usingMarkers: UsingMarker[] = [];
    // Mixin instantiations the statics list above already carries. One the
    // program discovers LATER — a class expression's heritage lowers with
    // its statement, after the list was built — is placed by the statement
    // that builds it, and never twice.
    const placedStatics = new Set<ClassInfo>();
    for (const stmt of stmts) {
      // `<=`: a mixin instantiation's position IS its statement's start
      // — its statics run mid-statement in JS (the call), before
      // anything the statement's lowering emits. Hoisted class
      // declarations never share a kept statement's start, so `<=`
      // changes nothing for them.
      while (at < statics.length && statics[at]!.pos <= ts.tokenStartOfNode(stmt)) {
        body.push(...lowerStaticsAt(statics[at]!));
        if (statics[at]!.info) placedStatics.add(statics[at]!.info!);
        at++;
      }
      // A hoisted function member's property assignment runs where its
      // declaration stands, before the next statement's own code.
      while (
        funduleAt < funduleFns.length &&
        ts.tokenStartOfNode(funduleFns[funduleAt]!) <= ts.tokenStartOfNode(stmt)
      ) {
        body.push(...funduleFnStoreAt(funduleFns[funduleAt]!));
        funduleAt++;
      }
      // A constant the island evaluates loads its generated module where
      // it is declared, and a statement the island evaluates is that load
      // and nothing else (closed-island-init.ts).
      if (lowerer.nodeIslands !== null) {
        body.push(...closedIslandInitLoad(lowerer, sf, stmt));
        if (isClosedIslandStatement(lowerer, sf, stmt)) continue;
      }
      // A cycle binding's declaration stays at its position: its
      // initialization flag must be set where the declaration runs.
      const deferred = lowerer.cycleInitDeclarations.has(stmt)
        ? null
        : lowerer.deferredModuleInitializers?.defer(lowerer, stmt);
      const stmtUsingMarkers: UsingMarker[] = [];
      const stmtIr = withCycleInitFlags(
        lowerer,
        stmt,
        deferred ? [deferred] : lowerer.lowerStmts([stmt], stmtUsingMarkers),
        stmtUsingMarkers,
      );
      // Mixin instantiations created while THIS statement lowered (a class
      // expression's heritage is such a call) evaluate at this statement,
      // so their declaration-time code lands here, before the statement's
      // own IR — the same point the statics list places them for a class
      // declaration.
      const lateStatics: IrStmt[] = [];
      for (const c of lowerer.classes.values()) {
        if (placedStatics.has(c) || c.mixinInstance?.statics === undefined) continue;
        if (c.mixinInstance.statics.sf !== sf) continue;
        if (c.mixinInstance.statics.pos > ts.tokenStartOfNode(stmt)) continue;
        placedStatics.add(c);
        lateStatics.push(...withClassInitFlag(lowerer, c, lowerer.lowerStaticFieldInits(c)));
      }
      // Class EXPRESSIONS inside this statement queued their static
      // inits while it lowered: they land immediately before it — JS's
      // order for the supported whole-initializer positions.
      const stmtStart = body.length + lateStatics.length + lowerer.pendingClassExprInits.length;
      for (const marker of stmtUsingMarkers)
        usingMarkers.push({ ...marker, start: stmtStart + marker.start });
      body.push(...lateStatics, ...lowerer.pendingClassExprInits.splice(0), ...stmtIr);
    }
    while (at < statics.length) {
      body.push(...lowerStaticsAt(statics[at]!));
      at++;
    }
    while (funduleAt < funduleFns.length) {
      body.push(...funduleFnStoreAt(funduleFns[funduleAt]!));
      funduleAt++;
    }
    foldUsingMarkers(body, usingMarkers);
    // The value an ESM default import of this module binds: module.exports
    // after every statement of the module ran (a top-level return records it
    // at its own position, lower-stmts.ts).
    const exportSnapshot = lowerer.cjsRuntimeExportSnapshotOf(sf);
    const exportSlot = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
    if (exportSnapshot !== null && exportSlot !== null) {
      body.push({
        kind: "assign",
        localId: exportSnapshot.id,
        value: { kind: "varRef", localId: exportSlot.id, type: DYN, loc: loc0 },
        loc: loc0,
      });
    }
    for (const { at, g } of unionEntryInits) {
      if (g.type.kind !== "dyn") continue;
      body[at] = {
        kind: "assign",
        localId: g.id,
        value: dynUndefinedExpr(loc0),
        ...(g.initFlag !== undefined ? { initializes: true as const } : {}),
        loc: loc0,
      };
    }
    // The evaluation window closes when the body returns; a cache-hit
    // revisit returned above without touching it.
    if (evaluatingId !== undefined) {
      body.push({
        kind: "assign",
        localId: evaluatingId,
        value: { kind: "boolLit", value: false, type: BOOL, loc: loc0 },
        loc: loc0,
      });
    }
    const moduleRef = cjsModuleRef(lowerer, sf);
    if (moduleRef !== null) {
      const preamble = (guardId !== undefined ? 2 : 0) + (evaluatingId !== undefined ? 1 : 0);
      const guardedBody = body.splice(preamble);
      const catchLocal = lowerer.declareHiddenLocal("%moduleError", { kind: "caught" });
      guardedBody.unshift({
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "module.enter", args: [moduleRef], type: VOID, loc: loc0 },
        loc: loc0,
      });
      guardedBody.push({
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "module.finish", args: [moduleRef], type: VOID, loc: loc0 },
        loc: loc0,
      });
      body.push({
        kind: "tryCatch",
        tryBody: guardedBody,
        catchBody: [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "module.fail", args: [moduleRef], type: VOID, loc: loc0 },
            loc: loc0,
          },
          ...(guardId !== undefined
            ? [
                {
                  kind: "assign" as const,
                  localId: guardId,
                  value: { kind: "boolLit" as const, value: false, type: BOOL, loc: loc0 },
                  loc: loc0,
                },
              ]
            : []),
          { kind: "rethrow", localId: catchLocal.id, loc: loc0 },
        ],
        catchLocalId: catchLocal.id,
        finallyBody: null,
        loc: loc0,
      });
    }
    if (moduleRef === null && guardId !== undefined && !isAsync) {
      if (importRetryModules(lowerer).has(sf)) {
        rememberEvaluationError(lowerer, guardId, body, loc0);
      } else if (cjsInitRetriesAfterFailure(lowerer, sf)) {
        retryInitializerOnThrow(
          lowerer,
          guardId,
          evaluatingId,
          body,
          (evaluatingId !== undefined ? 1 : 0) + 2,
          loc0,
        );
      }
    }
    const loc: SrcLoc = { file: sf.fileName, start: 0, end: 0 };
    return {
      name,
      params: [],
      returnType: VOID,
      locals: lowerer.ctx.locals,
      body,
      ...(isAsync ? { async: true as const } : {}),
      ...(isAsync ? { asyncCacheGlobal: lowerer.modulePromiseOf.get(sf)! } : {}),
      ...(lowerer.asyncCyclePromiseOf.has(sf)
        ? { asyncCycleCacheGlobal: lowerer.asyncCyclePromiseOf.get(sf)! }
        : {}),
      loc,
    };
  } finally {
    lowerer.fnStack.pop();
    markModuleInitFences(lowerer, sf, fencesBefore);
  }
}

/** Program modules whose evaluation can be requested again after it
 * threw: the targets of literal import() sites and their static ES-module
 * dependencies. Node records the evaluation error on the module, and every
 * later import of it (or of a module depending on it) throws that same
 * error again instead of resolving. */
function importRetryModules(lowerer: Lowerer): ReadonlySet<ts.SourceFile> {
  const memo = lowerer.importRetryModules;
  if (memo !== null) return memo;
  const out = new Set<ts.SourceFile>();
  const visit = (sf: ts.SourceFile): void => {
    if (out.has(sf) || sf.fileName.endsWith(".cts") || isCjsJsFile(sf, lowerer.program)) return;
    out.add(sf);
    for (const { dep } of orderedImportsOf(lowerer.program, sf)) {
      if (dep !== null && dep !== sf) visit(dep);
    }
  };
  const ctx = lowerer.specifierBoundContext();
  for (const sf of lowerer.moduleOrder) {
    for (const dep of dynamicProgramImportsOf(ctx, sf)) visit(dep);
  }
  lowerer.importRetryModules = out;
  return out;
}

/** Whether a guarded CommonJS initializer can run a second time, so a
 * failed evaluation must leave the run-once guard clear: Node removes a
 * module from its cache when its evaluation throws, and the next require()
 * evaluates the module again. The entry's %init call runs once from %main
 * (a throw there ends the process), unless a program module requires the
 * entry itself. A library's init entry runs once per instance. */
function cjsInitRetriesAfterFailure(lowerer: Lowerer, sf: ts.SourceFile): boolean {
  if (lowerer.libraryBuild || sf.fileName.endsWith(".json")) return false;
  if (isNodeEsmFile(sf, lowerer.program)) return false;
  return sf !== lowerer.entry || lowerer.entryReachedByProgram;
}

/** Wraps a guarded CommonJS initializer so a thrown evaluation clears its
 * run-once guard before the error propagates: Node drops the module from
 * the cache on failure, and a later require() has to evaluate it again. The
 * first `preamble` statements (the guard check and flag store, plus the
 * evaluation window flag) stay outside the handler. */
function retryInitializerOnThrow(
  lowerer: Lowerer,
  guardId: string,
  evaluatingId: string | undefined,
  body: IrStmt[],
  preamble: number,
  loc: SrcLoc,
): void {
  const guarded = body.splice(preamble);
  const caught = lowerer.declareHiddenLocal("%moduleError", CAUGHT);
  const reset: IrStmt[] = [
    {
      kind: "assign",
      localId: guardId,
      value: { kind: "boolLit", value: false, type: BOOL, loc },
      loc,
    },
  ];
  if (evaluatingId !== undefined) {
    reset.push({
      kind: "assign",
      localId: evaluatingId,
      value: { kind: "boolLit", value: false, type: BOOL, loc },
      loc,
    });
  }
  body.push({
    kind: "tryCatch",
    tryBody: guarded,
    catchBody: [...reset, { kind: "rethrow", localId: caught.id, loc }],
    catchLocalId: caught.id,
    finallyBody: null,
    loc,
  });
}

/** Wraps a guarded module body so a thrown evaluation error is kept and
 * thrown again by every later call of the initializer. The first two
 * statements are the run-once guard and the flag store. */
function rememberEvaluationError(
  lowerer: Lowerer,
  guardId: string,
  body: IrStmt[],
  loc: SrcLoc,
): void {
  const errorId = `${guardId}%error`;
  const failedId = `${guardId}%failed`;
  if (!lowerer.globalsList.some((g) => g.id === errorId)) {
    lowerer.globalsList.push({ id: errorId, name: "%error", type: CAUGHT, mutable: true });
    lowerer.globalsList.push({ id: failedId, name: "%failed", type: BOOL, mutable: true });
  }
  const guarded = body.splice(2);
  const failed: IrExpr = { kind: "varRef", localId: failedId, type: BOOL, loc };
  body[0] = {
    kind: "if",
    cond: { kind: "varRef", localId: guardId, type: BOOL, loc },
    then: [
      {
        kind: "if",
        cond: failed,
        then: [{ kind: "rethrow", localId: errorId, loc }],
        else_: null,
        loc,
      },
      { kind: "return", value: null, loc },
    ],
    else_: null,
    loc,
  };
  const caught = lowerer.declareHiddenLocal("%moduleError", CAUGHT);
  body.push({
    kind: "tryCatch",
    tryBody: guarded,
    catchBody: [
      {
        kind: "assign",
        localId: errorId,
        value: { kind: "varRef", localId: caught.id, type: CAUGHT, loc },
        loc,
      },
      {
        kind: "assign",
        localId: failedId,
        value: { kind: "boolLit", value: true, type: BOOL, loc },
        loc,
      },
      { kind: "rethrow", localId: caught.id, loc },
    ],
    catchLocalId: caught.id,
    finallyBody: null,
    loc,
  });
}

/** Every module's undefined-armed and checked-dynamic `var` storage (and the
 * mutable checked-dynamic storage a retyping pass created), initialized from
 * %main before any body evaluates (see buildMain). */
function moduleVarEntryInits(lowerer: Lowerer, loc: SrcLoc): IrStmt[] {
  const out: IrStmt[] = [];
  const seen = new Set<string>();
  const push = (g: IrGlobal): void => {
    if (seen.has(g.id)) return;
    if (g.type.kind !== "union" && g.type.kind !== "dyn") return;
    const value =
      g.type.kind === "dyn" ? dynUndefinedExpr(loc) : lowerer.unassignedSlotInit(g.type, loc);
    if (value === null) return;
    seen.add(g.id);
    out.push({
      kind: "assign",
      localId: g.id,
      value,
      ...(g.initFlag !== undefined ? { initializes: true as const } : {}),
      loc,
    });
  };
  for (const globals of lowerer.varGlobalEntryInits.values()) for (const g of globals) push(g);
  for (const g of lowerer.globalsList) {
    if (!g.mutable || g.type.kind !== "dyn") continue;
    if (g.tdz !== undefined || g.initFlag !== undefined) continue;
    if (g.source === undefined) continue;
    push(g);
  }
  return out;
}

/** %main is just the entry's %init call: Node's whole module evaluation
 * order lives in the init functions themselves — each file's hoisted
 * import header runs its dependencies first (depth-first postorder by
 * nesting), CommonJS require statements call dependency inits inline in
 * their bodies, and the run-once guards turn every revisit (diamonds,
 * re-imports, re-requires) into a cache hit. */
export function buildMain(lowerer: Lowerer): IrFunction {
  const loc: SrcLoc = { file: lowerer.entry.fileName, start: 0, end: 0 };
  const body: IrStmt[] = [
    ...lowerer.mainPrelude,
    ...cjsModuleRegistryPrelude(lowerer, loc),
    ...handleEventReaderPrelude(lowerer, loc),
    ...dateClassOperationPrelude(lowerer, loc),
    ...wasmSuspendingReaderPrelude(lowerer, loc),
  ];
  // A hoisted function can run before its OWN module was ever entered —
  // another member of the cycle calls it while that sibling's module is
  // still uninstantiated relative to our per-module entry assigns. Node
  // instantiates every module of the graph (module `var` = undefined)
  // before ANY body evaluates, so with an exact cycle in the program the
  // whole graph's var slots are filled here, before the entry's %init runs.
  // Acyclic programs emit nothing here.
  if (lowerer.program.analysis.exactCycleMembers.size > 0)
    body.push(...moduleVarEntryInits(lowerer, loc));
  const roots = [lowerer.entry, ...lowerer.forkTargets, ...lowerer.workerTargets];
  const isAsync = roots.some((root) => lowerer.asyncInitFiles.has(root));
  const callRoot = (root: ts.SourceFile): IrStmt[] => {
    const init = lowerer.initNameOf.get(root);
    if (init === undefined) return [];
    const rootAsync = lowerer.asyncInitFiles.has(root);
    const call: IrExpr = {
      kind: "call",
      callee: init,
      args: [],
      type: rootAsync ? { kind: "promise", inner: VOID } : VOID,
      loc,
    };
    return [
      {
        kind: "exprStmt",
        expr: rootAsync ? { kind: "awaitExpr", value: call, type: VOID, loc } : call,
        loc,
      },
    ];
  };
  const locals = [] as IrFunction["locals"];
  // A cluster program always uses the dispatch: cluster.fork() restarts the
  // artifact with target -1, which selects the entry module itself. The
  // dispatch also initializes the inherited IPC channel, so cluster.init
  // (which sends the worker's 'online' act over it) runs after it, at the
  // top of the entry branch.
  const clusterInit: IrStmt[] = lowerer.clusterUsed
    ? [
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "cluster.init", args: [], type: VOID, loc },
          loc,
        },
      ]
    : [];
  const entryBranch: IrStmt[] = [...clusterInit, ...callRoot(lowerer.entry)];
  const dispatch = lowerer.forkTargets.length > 0 || lowerer.clusterUsed;
  if (!dispatch) {
    body.push(...callRoot(lowerer.entry));
  } else {
    const targetId = "%forkTarget.0";
    locals.push({ id: targetId, name: "%forkTarget", type: F64, mutable: false });
    body.push({
      kind: "varDecl",
      localId: targetId,
      init: {
        kind: "libCall",
        fn: "process.forkTarget",
        args: [{ kind: "numLit", value: lowerer.forkTargets.length, type: F64, loc }],
        type: F64,
        loc,
      },
      loc,
    });
    const selector = (): IrExpr => ({ kind: "varRef", localId: targetId, type: F64, loc });
    if (lowerer.forkTargets.length === 0) {
      // Cluster only: -1 is the entry, and no other target exists.
      body.push({
        kind: "if",
        cond: {
          kind: "bin",
          op: "<",
          left: selector(),
          right: { kind: "numLit", value: 0, type: F64, loc },
          type: BOOL,
          loc,
        },
        then: entryBranch,
        else_: null,
        loc,
      });
    }
    let workerBranch: IrStmt[] | null = null;
    for (let id = lowerer.forkTargets.length - 1; id >= 0; id--) {
      workerBranch = [
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: selector(),
            right: { kind: "numLit", value: id, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: callRoot(lowerer.forkTargets[id]!),
          else_: workerBranch,
          loc,
        },
      ];
    }
    if (lowerer.forkTargets.length > 0) {
      body.push({
        kind: "if",
        cond: {
          kind: "bin",
          op: "<",
          left: selector(),
          right: { kind: "numLit", value: 0, type: F64, loc },
          type: BOOL,
          loc,
        },
        then: entryBranch,
        else_: workerBranch,
        loc,
      });
    }
  }
  // `--define`: the program runs as if started with the defined variables
  // set, so every read of the environment, and each child process, agrees
  // with the `if` statements the values decided at build time. Set on the
  // main thread before any module runs, so no thread reads the environment meanwhile.
  if (lowerer.define !== undefined) {
    body.unshift(
      ...Object.entries(lowerer.define).map(([key, value]): IrStmt => ({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "process.envSet",
          args: [
            { kind: "strLit", value: key.slice("process.env.".length), type: STRING, loc },
            { kind: "strLit", value, type: STRING, loc },
          ],
          type: VOID,
          loc,
        },
        loc,
      })),
    );
  }
  if (lowerer.workerTargets.length > 0) {
    const mainBody = body.splice(0);
    let workerBody: IrStmt[] | null = null;
    for (let id = lowerer.workerTargets.length - 1; id >= 0; id--) {
      workerBody = [
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: { kind: "libCall", fn: "worker.root", args: [], type: F64, loc },
            right: { kind: "numLit", value: id, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: callRoot(lowerer.workerTargets[id]!),
          else_: workerBody,
          loc,
        },
      ];
    }
    body.push({
      kind: "if",
      cond: { kind: "libCall", fn: "worker.isMainThread", args: [], type: BOOL, loc },
      then: mainBody,
      // A worker thread starts here, and its startup work is its own: the
      // module registry, and the startup registrations the runtime keeps
      // per thread rather than per process, which a thread that skipped them
      // would answer from another thread's (empty) slot.
      else_: [
        ...cjsModuleRegistryPrelude(lowerer, loc),
        ...wasmSuspendingReaderPrelude(lowerer, loc),
        ...(workerBody ?? []),
      ],
      loc,
    });
  }
  // Classes with custom inspect methods register their compiled calls for
  // the runtime's inspect walk, and classes whose conversion method the
  // untyped path runs register their compiled String(instance), before any
  // module runs, in every thread.
  body.unshift(
    ...classToStringRegistrations(lowerer, loc),
    ...customInspectRegistrations(lowerer, loc),
  );
  // Node's startup refusal (a resolution the graph carries that Node
  // rejects — preflight's Node-order resolution walk — or a module-LINK
  // SyntaxError from either named-import checker): the graph is refused
  // before ANY module evaluates, so %main opens with exactly that throw
  // (message and error class both Node's) and the entry init below it
  // never runs. The init still lowers — the program must otherwise
  // compile, exactly like Node parses every module before its
  // fetch/instantiate phases refuse the graph.
  if (lowerer.startupCrash !== null) {
    const crashLoc: SrcLoc = lowerer.startupCrash.loc;
    body.unshift({
      kind: "throw",
      value: {
        kind: "libCall",
        fn: "error.new",
        args: [
          { kind: "strLit", value: lowerer.startupCrash.message, type: STRING, loc: crashLoc },
        ],
        type: { kind: "object", className: lowerer.startupCrash.className },
        loc: crashLoc,
      },
      loc: crashLoc,
    });
  }
  return {
    name: ENTRY_NAME,
    params: [],
    returnType: VOID,
    locals,
    body,
    ...(isAsync ? { async: true as const } : {}),
    loc,
  };
}

/** A module-level `const`/`let` declared among the statements before the
 * first one that can run code, initialized by a function literal or a
 * literal, is initialized before any call into its module can observe it:
 * imports finish before the body starts, nothing in the module runs earlier,
 * and the import cycle machinery already keeps a check for a binding a cycle
 * can reach (its `initFlag`). Such a binding needs no TDZ sentinel — no read
 * can throw the ReferenceError — so a NoThrow function may read it. */
function relaxPreCallModuleConstants(lowerer: Lowerer): void {
  for (const sf of lowerer.programSourceFiles) {
    let runsCode = false;
    for (const stmt of sf.statements.nodes) {
      if (runsCode) break;
      const pure = pureModuleInitializerDeclarations(lowerer, stmt);
      if (pure === null) {
        runsCode = true;
        continue;
      }
      for (const decl of pure) {
        if (!ts.isIdentifier(decl.name)) continue;
        const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
        if (symbol === undefined) continue;
        const global = lowerer.globalsBySymbol.get(symbol);
        if (global === undefined || global.tdz === undefined || global.initFlag !== undefined)
          continue;
        delete (global as { tdz?: true }).tdz;
      }
    }
  }
}

/** The declarations of a module statement that only create values, all of
 * them from a function literal or a literal; null when the statement can run
 * code (any other statement, or one declaration that calls out). */
function pureModuleInitializerDeclarations(
  lowerer: Lowerer,
  stmt: ts.Statement,
): readonly ts.VariableDeclaration[] | null {
  if (
    ts.isImportDeclaration(stmt) ||
    ts.isFunctionDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt)
  )
    return [];
  if (!ts.isVariableStatement(stmt)) return null;
  const out: ts.VariableDeclaration[] = [];
  for (const decl of stmt.declarationList.declarations.nodes) {
    if (decl.initializer === undefined) continue;
    let e = decl.initializer;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const pure =
      ts.isArrowFunction(e) ||
      ts.isFunctionExpression(e) ||
      ts.isStringLiteralLike(e) ||
      ts.isNumericLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(e) && stdlibGlobalNameOf(lowerer, e) === "undefined");
    if (!pure) return null;
    out.push(decl);
  }
  return out;
}
