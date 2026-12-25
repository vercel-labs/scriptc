import { defaultExportSymbolOf } from "./lower-modules.js";
import { callReturnsReceiverFreeRecord, recordBindingIsRewritten } from "./receiver-reads.js";
import {
  assertionInitializerOf,
  lenientCastTarget,
  lenientDynCastBinding,
  recordLenientCastStorage,
} from "./dyn-cast-bindings.js";
import {
  dynCastValue,
  freshDynSource,
  noteDoubleAssertionWarning,
} from "./expressions/narrowing.js";
import { funcTypeFromParamShapes } from "./call-signatures.js";
import {
  cjsEsModuleStampObjectWrite,
  cjsExportStatementObjectWrites,
  cjsExportsObjectRef,
  lowerCjsExportsObjectWrite,
} from "./cjs-exports-object-value.js";
import { lowerStaticPrivateAssignment } from "./private-statics.js";
import { strictUndeclaredWriteExpr } from "./expressions/binary.js";
import { strictUndeclaredWriteValue } from "./expressions/binary.js";
import { strictUndeclaredCompound } from "./expressions/binary.js";
import { requireLiveBytes } from "./buffers.js";
import type { DiagnosticCode } from "../../diagnostics/codes.js";
import {
  keepsInitializerLayout,
  namesExistingValue,
  notePreservedLayout,
  refuseCopiedStore,
  sameFieldsForCopy,
  keepsCheckedDynamicValue,
} from "./structural-instances.js";
import { partialFieldRead } from "./partial-assertions.js";
import { answerLinkedCopies, registerLinkedHelper } from "./record-links.js";
import { recordSourceTest } from "./record-sources.js";
import { keyedHelperName } from "./stable-names.js";
import { knownDictionaryWrite, lowerKnownDictionaryWrite } from "./dict-writes.js";
import { OBJECT_PROTOTYPE_KEYS } from "./expressions/relational.js";
import { jsGlobalValueByName } from "./global-values.js";
import { lowerGlobalObjectValue } from "./lower-global-value.js";
import { programMayWriteGlobalName } from "./global-object-writes.js";
import { nodeGlobalObjectReadsRuntimeMembers } from "./node-values.js";
import {
  processExpandoWrite,
  unloweredGlobalObjectMember,
  unloweredGlobalValue,
} from "./node-value-reads.js";
import { processOverrideWrite } from "./process-overrides.js";
import { COMMONJS_MODULE_BINDINGS } from "../builtin-modules.js";
import { lowerTupleAliasDecl } from "./typed-arguments.js";
import {
  islandHandleBinding,
  lowerIslandExpr,
  isIslandRequireSpec,
  lowerIslandRequireAtStatement,
  lowerIslandSubclass,
} from "./lower-node-island.js";
import { isIslandSubclassDecl } from "../../node-islands/boundary.js";
import {
  allBytesArms,
  indexedUnionArms,
  lowerIndexedUnionMember,
  lowerIndexedUnionNumberRead,
  lowerIndexedUnionRead,
} from "./indexed-unions.js";
import {
  anyAssertedUndeclaredWrite,
  declaredMemberOf,
  fenceDatePrototypeWrite,
  isDataViewPrototypeRead,
  isPromisePrototypeRead,
  isCollectionPrototypeRead,
  lowerUnionKeyedRead,
} from "./expressions/property-access.js";
import {
  assertedOptionalExtension,
  hostedStorageView,
  hostsAll,
  recordViewHosted,
} from "./expressions/hosted-narrowing.js";
import { assertedOnlyMemberWrite } from "./expressions/asserted-receiver.js";
import { instanceSlotReadAtDeclaredType } from "./expressions/narrowing.js";
import { assertionViewCopy, bindingIdentityUse, bindingWrite } from "./divergences.js";
import { requestGeneralStreamSurface } from "./general-streams.js";
import { lowerForAwaitDynStream, nodeStreamInterfaceSide } from "./dyn-streams.js";
import { lowerForAwaitValueStream } from "./builtins/hash-stream.js";
import { builtinClassValue } from "./builtins/builtin-class-dyn.js";
import { positionTag } from "./structural-positions.js";
import {
  TYPED_HANDLE_KINDS,
  boxedHandleDeleteReceiver,
  boxedHandleReceiver,
  handleMemberGranted,
  lowerChildPropertyWrite,
  lowerHandlePropertyWrite,
  shadowedCollectionMember,
} from "./handle-properties.js";
import {
  matchAllRowsReadByElements,
  storedMatchAllRowsReadByElements,
} from "./containers/match-row-uses.js";
import { dynUndefinedExpr, nodeThrowExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { isSafeToRepeat } from "./expressions/evaluation-safety.js";
import { markGuardedDeferredFences } from "../../ir/deferred-fence.js";
import { runtimeKeyPatternRead } from "./expressions/keyed-field-targets.js";
import {
  constantDeleteKey,
  erasedDeletePlan,
  lowerDeleteComputedKey,
  lowerDeleteKey,
  lowerErasedDeleteOperand,
  lowerRecordMemberDelete,
} from "./expressions/erased-delete.js";
import { declaresHoistedBinding, staticCondition } from "./static-typeof.js";
import {
  conditionRunsNothing,
  constantCondition,
  pureConstantCondition,
} from "./constant-conditions.js";
import {
  builtinPolyfillGuard,
  isBuiltinPolyfillEarlyExit,
  isDeadBuiltinPolyfill,
  noteBuiltinMemberWrite,
} from "./builtin-member-writes.js";
import { lowerCollectionSpread } from "./containers/collection-methods.js";
import { nonThenable } from "./containers/array-from-async.js";
import { lowerEventObjectPropertyWrite } from "./lower-event-target.js";
import { lowerAbortHandlePropertyWrite } from "./builtins/abort-signal.js";
import {
  literalWrittenKeys,
  lowerDynObjectLiteral,
  writtenKeysArm,
} from "./expressions/object-literals.js";
import { lowerDeclaredMemberLiteral, viewTargetOf } from "./view-literals.js";
import { importMetaBindingSource } from "./import-meta.js";
import { lowerTupleOrEmptyPattern, nullishEmptyPatternSource } from "./nullish-empty-pattern.js";
import { anyResidueReplacedBy } from "./any-collection-residue.js";
import {
  arrayLoop,
  iteratorCanStep,
  iteratorForClose,
  iteratorNext,
  iteratorValue,
  openIterator,
} from "./iterator-consumption.js";
import { notIterableSpelling } from "./iterable-spelling.js";
import { isPrivateSplitConsumer } from "./split-consumers.js";
import { InternalCompilerError } from "../../errors.js";
/* Statement lowering: the statement dispatch (lowerStmt), variable
 * declarations including destructuring patterns, scoped blocks, control
 * flow (if/while/for/for-of/do, switch, try/catch, abrupt completions),
 * explicit resource management, and blocked-binding poisoning. */
import { isWebStreamValueInJavaScript, typeInvolvesWebStream } from "./builtins/web-streams-dyn.js";
import * as ts from "../ts7/adapter.js";
import {
  withoutParentheses,
  withoutParenthesesNonNull,
  withoutParenthesesTypeWrappers,
} from "../outer-expressions.js";
import { isVoidLiteralCast } from "../js-void-initializers.js";
import { lowerOptionalIndex } from "./undefined-index.js";
import {
  PROCESS_STREAM_VALUE_MEMBERS,
  isStdinStreamValue,
  processDataMemberValue,
  processStreamValueMember,
  programReadsExitCode,
} from "./builtins/process.js";
import { heldEnvValueType, refuseHeldEnvCopyHold } from "./builtins/environment.js";
import { isRebindableRequireDecl } from "./rebindable-requires.js";
import { requireInitFlagStmt } from "./require-initialization.js";
import { isJsonRequireDecl } from "./json-require.js";
import { isTimeValueDateDeclaration } from "./date-values.js";
import { bindingSource } from "../binding-source.js";
import { clearPendingPrimitiveReturn, lowerConstructorReturn } from "./constructor-returns.js";
import type { DynamicSlot, Lowerer } from "./lowerer.js";
import {
  unsupportedDiag,
  type ScrDiagnostic,
  type TypeFailureSlot,
} from "../../diagnostics/diagnostic.js";
import { statementGroupKey } from "./type-failure.js";
import { reportUncompiledImportsOf } from "./lower-stdlib.js";
import {
  accessorExportIsExact,
  type CjsConditionalAlias,
  cjsConditionalAliasWriteOf,
  cjsConditionalWholeExportTargetsOf,
  cjsExportEvaluations,
  cjsExportValueByName,
  cjsNamespaceDestructureOf,
  cjsNamespaceTargetOf,
  cjsRequireSnapshotBindingsOf,
  cjsRuntimeWholeExportValueWritesOf,
  cjsTableExportNamesInOrder,
  cjsTableMethodEntry,
  conditionalWholeExportWriteOf,
  inlineProgramRequireOf,
  requireNestedPatternsOf,
  requireRestElementsOf,
  splitRequireAssignmentOf,
  splitRequireBindingOf,
  splitRequireBindingOfIdent,
  splitRequireEarlyReadOf,
  unresolvedRequireThrow,
  wholeExportSymbolOfModule,
  wholeExportValue,
  wholeExportValueOfModuleBinding,
} from "./cjs-inline-require.js";
import {
  cjsExportMemberWriteGlobalOf,
  cjsInFileExportGlobalOf,
  cjsPartialAccessorDefineStmt,
  cjsPartialExportMirror,
  cjsPartialExportRead,
  cjsPartialExportsReplaceStmt,
  isCjsExportsIdentifier,
  isCjsModuleExports,
  isFreshExportsReset,
  isPartialCjsCycleModule,
} from "./cjs-exports-object.js";
import { isDeadTscHelperDecl, tscInteropBindingOfDecl } from "./cjs-tsc-interop.js";
import {
  arrayValueRead,
  arrayValueStore,
  arrayValueType,
  unionArrayValueRead,
  unionArrayValueType,
  unionArmsView,
  unionTupleJoin,
  lowerSafeIndexRead,
} from "./array-values.js";
import {
  lowerForAwaitGenerator,
  lowerForOfGenerator,
  lowerYieldStarStatement,
  type GenType,
} from "./lower-generators.js";
import {
  classAsyncGeneratorIterator,
  isNodeReadableIteratorSource,
  isWebReadableIteratorSource,
  lowerForAwaitBuiltin,
} from "./lower-async-iteration.js";
import {
  BOOL,
  BYTES_U8,
  CAUGHT,
  DATE_T,
  DYN_HANDLE_KINDS,
  DYN,
  F64,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrLibFn,
  type IrLocal,
  type IrStmt,
  type IrType,
  SEARCH_PARAMS_T,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
  isDynTypedRefType,
  isUnitType,
  shapeHasAccessorSlots,
  typeEquals,
  typeKey,
} from "../../ir/ir.js";
import {
  PoisonError,
  boundIdentifiersOf,
  dynFallbackType,
  neverTaintedJsType,
  staticImportNamespaceType,
  tdzStorage,
} from "./lowerer.js";
import { enforceLibBoundary, lowerSurplusCalls } from "./lib-boundary.js";
import { isPrimitiveValueType, lowerPrimitiveBaseDelete } from "./primitive-throws.js";
import {
  cjsExportAssignmentOf,
  cjsExportChainOf,
  cjsVoidInitPreambleReals,
  cjsVoidInitPreambleTargets,
  cjsVoidInitWriteEffect,
  type CjsVoidInitPreamble,
  cjsExportDiscardReason,
  cjsExportTargetLiteral,
  isCjsJsFile,
  isEsModuleStamp,
  isJsSourceFile,
  locOf,
  requireEarlyReference,
  requireSpecOf,
} from "../program.js";
import { callableDeleteKey, callableMemberWriteTarget } from "./callable-properties.js";
import { isStrictCode } from "./strict-mode.js";
import {
  COMPOUND_ASSIGN_OPS,
  type CompoundOp,
  STR_METHODS,
  NARROW_FIRST,
  UNSUPPORTED_STMT,
  isStdlibMember,
  sideEffectFreeOptionValue,
  stdlibGlobalAliasDecl,
  stdlibGlobalAliasNameOf,
  bufferNamespaceMember,
  stdlibGlobalNameOf,
} from "./surfaces.js";
import { isNativeBuiltinValueInitializer, reflectMemberValueRead } from "./lower-builtin-values.js";
import { fenceConsoleMemberValue, isConsoleObjectRead } from "./coercions/console-records.js";
import { consoleMemberWriteExpr, isConsoleMemberTarget } from "./console-overrides.js";
import { isProvenanceSourceFile } from "../provenance-registry.js";
import {
  ambientUndefVarRootOf,
  lowerImportEquals,
  nsUndefRead,
  nsWritableTarget,
  trapDeclRootOf,
  nodeUndefinedGlobalName,
} from "./lower-namespaces.js";
import { fenceReadonlyExpandoWrite } from "./lower-expando.js";
import { lowerFunduleMemberDecl } from "./lower-fundule.js";
import { lowerOwnKeyListScope } from "./own-key-lists.js";
import {
  type ForOfIterProjection,
  lowerForOfArrayIter,
  lowerForOfMap,
  lowerForOfSearchParams,
  lowerForOfSet,
} from "./containers/for-of.js";
import { lowerForOfHelperChain } from "./containers/iterator-helpers.js";
import {
  lowerRecordRestCaptureHelper,
  objectIterOverIndexShape,
} from "./containers/indexed-objects.js";
import { strCharsCall } from "./containers/array-construction.js";
import {
  bindingContextualGenericFnNodeOf,
  bindingGenericFnAliasInfoOf,
  bindingGenericFnInfoOf,
  bindingGenericFnNodeOf,
  genericAliasPresenceStore,
  genericBindingPresenceStore,
  genericBindingStoredValue,
  functionScopedBindingStore,
  implicitLocalFnInfoOf,
  implicitLocalFnNodeOf,
  implicitMethodCallInfersReturn,
  genericLocalClassBinding,
} from "./generic-functions.js";
import {
  bindingNeverReassigned,
  deadUnmappableBinding,
  fileWritesBinding,
  nullishExprUnitOf,
  nullishGenericBindingUnitOf,
} from "./binding-analysis.js";
import { hasExplicitJsDocReturn, returnsOpenJsBinding } from "./function-returns.js";
import { recordKeysArrayCall } from "./lower-calls.js";
import { registerOverloadedCallableAlias } from "./call-signatures.js";
import {
  isMixinFnBinding,
  mixinInstantiationNewType,
  mixinResultBindingClassOf,
} from "./lower-mixins.js";
import type { ClassInfo, ClassIteratorInfo } from "./lower-classes.js";
import { checkRefusedAccessorWrite } from "./class-member-refusals.js";
import {
  isCompiledPrototypeMember,
  isPrototypeMadeBinding,
  isPrototypeViewBinding,
  prototypeMadeSource,
} from "./class-prototypes.js";
import { classStaticDataFor } from "./class-static-data.js";
import { objectFactorySignature } from "./object-factory-new.js";
import { isClassCallback, lowerClassCallbackAssign } from "./class-callbacks.js";
import { classesHoldingOwnCode, classHoldsOwnCode } from "./builtins/errors.js";
import { classForInHasKey, classPropertiesHelper } from "./class-dynamic-dispatch.js";
import {
  classHasIndexSignature,
  genericIfaceBindingKeepsClass,
  lowerClassStaticRead,
  fenceStaticAccessorUpdate,
  staticAccessorFieldTarget,
  staticAccessorWrite,
  staticReceiverClass,
  superConditionLead,
} from "./lower-classes.js";
import {
  lowerStreamUnderscoreAssign,
  lowerStreamWriteAssign,
  streamAsyncDisposeExpr,
  streamClassAliasDecl,
  streamSidesOf,
} from "./lower-stream.js";
import { staticAssertInstanceDecl } from "./assert-instances.js";
import {
  lowerHttpClientFnBindingDecl,
  lowerHttpClientMaxHeadersCountAssignment,
  lowerHttpReqHeaderWrite,
  lowerHttpReqPropertyAssignment,
  lowerHttpResPropertyAssignment,
  lowerHttpServerTimeoutAssignment,
  lowerNetServerMaxConnectionsAssignment,
  lowerServerCloseOverrideAssignment,
} from "./lower-server.js";
import { lowerUrlAssignment } from "./builtins/url.js";
import { isFspGlobCall, lowerFspGlobForAwait } from "./builtins/fs-glob.js";
import { isTimersPromisesIntervalCall } from "./builtins/timers.js";
import {
  isNativeFfiRequire,
  awaitedBuiltinDynamicImportOf,
  builtinMemberRequireDecl,
  builtinNamespaceDestructureModuleOf,
  createRequireBindingDecl,
  createRequireCalleeFileOf,
  createRequireEvaluatedBaseOf,
  createRequireFactoryDecl,
  createRequireNamespaceDecl,
  createRequireProgramModuleDecl,
  createRequireProgramModuleOf,
} from "./builtins/module-bindings.js";
import { createRequireCreatorThrow, lowerNodeModuleCall } from "./builtins/module-resolution.js";
import { registerBuiltinCallableAlias } from "./builtins/callable-aliases.js";
import { builtinClassAliasOwnsNoSlot, registerBuiltinClassAlias } from "./builtins/class-values.js";
import { lowerEnumDeclaration } from "./lower-enums.js";
import {
  abstractPropertyDeclOf,
  aliasTypeofNarrows,
  hasClassPayload,
  isMatchSliceType,
  lowerAbsenceProbe,
  lowerCompoundValueToTarget,
  lowerElementCompoundStatement,
  lowerIncDec,
  lowerIncDecTarget,
  lowerGroupsProjection,
  matchResultNamedGroupsOf,
  runtimeOptionalGuardIds,
  runtimeOptionalTrueIds,
  symbolFieldInfo,
  withRuntimeOptionalNarrowed,
} from "./lower-exprs.js";
import { globalSymbolKey } from "./expressions/global-symbols.js";
import { identifiersNamed } from "./identifier-uses.js";
import { isUntypedArrayType, untypedArrayBindingType } from "./empty-array-places.js";
import { lowerShortCircuitAssignment } from "./expressions/nullish-assignment.js";
import {
  dereferencedElementWrite,
  dynMemberReference,
  jsHoldsDynObject,
  lowerDynMemberAssignment,
  lowerEnvironmentKey,
  lowerNativeFunctionAssignment,
  lowerStrictEquality,
  nodeTypeError,
  unitEffectStatements,
} from "./lower-exprs.js";
import { keptIdentityAssertion } from "./assertion-identity.js";
import { jsArrayHoldsRawValue } from "./expressions/array-literals.js";
import { isNativeProxyInitializer } from "./expressions/native-proxy.js";
import {
  isProxyIdentitySource,
  isRevocablePairType,
  proxyTaintedAssignmentSymbols,
  spreadsProxyIdentity,
} from "./expressions/proxy-sources.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import { lowerUnionFieldDelete, lowerUnionFieldWrite } from "./expressions/union-fields.js";
import {
  UNSUPPORTED,
  isCheckerPanic,
  unsupportedNativeExecutionDiag,
  widthCopyRefusalDiag,
} from "../../diagnostics/diagnostic.js";
import { compilerCrashDiag, noteCrashSite } from "../../diagnostics/crash-site.js";
import { observesDeclaration } from "./observable-write.js";
import {
  isParseArgsDynTypeName,
  isUnitOnlyTsType,
  withUnitArm,
  jsOpenObjectType,
  unitOnlyUnion,
  holdsPrimitiveConstructors,
  isAnyArrayType,
} from "../type-mapper.js";
import { canonicalBuiltinModule } from "../builtin-modules.js";
import { isRelativeSpecifier } from "../workspace-registry.js";
import { probeNodeRequireRefusal } from "../npm.js";
import { constituentTypes } from "../ts7/checker.js";
import { npmStaticAccessorExport, npmStaticPackageOfPath } from "../npm-static.js";
import { constructorStaticValue } from "./builtin-statics.js";
import { packageBuiltWithoutMember } from "./package-built-values.js";
import { fenceNodeModuleMutation, isNodeModuleHandle } from "./lower-node-module.js";
import { builtinConstantsModuleOf } from "./builtins/constants.js";
import { fencePerfEntryKeyWalk, lowerPerfHandlerWrite } from "./builtins/performance.js";
import { fenceX509KeyWalk } from "./builtins/x509.js";
import { classGeneratorIterable } from "./class-iterables.js";
import { iterableUnionOf, lowerForOfIterable } from "./iterable-values.js";
import { refuseDefinedEnvKey, refuseDefinedEnvWrite } from "./builtins/environment.js";
import { sharedInitFlagStores } from "./lower-shared-modules.js";
import { declaredTupleRestStart } from "./tuple-rest.js";
import { guessedOverloadValue } from "./overload-choice.js";

interface UsingRegistration {
  acquire: IrStmt[];
  cleanup: IrStmt[];
  loc: SrcLoc;
}

export interface UsingMarker {
  start: number;
  cleanup: IrStmt[];
  loc: SrcLoc;
}

export function foldUsingMarkers(out: IrStmt[], usingMarkers: UsingMarker[]): void {
  for (let i = usingMarkers.length - 1; i >= 0; i--) {
    const marker = usingMarkers[i]!;
    const body = out.splice(marker.start);
    out.push({
      kind: "tryCatch",
      tryBody: body,
      catchBody: null,
      catchLocalId: null,
      finallyBody: marker.cleanup,
      suppressFinallyErrors: true,
      loc: marker.loc,
    });
  }
}

/** An opted package's directly-returned empty array may take the function's
 * explicit static return element type. This is the common JS accumulator
 * shape (`const result = []; result.push(value); return result`) and is
 * narrower than treating every evolving array in the function alike. */
function npmStaticReturnedEmptyArrayType(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): (IrType & { kind: "array" }) | null {
  if (
    !ts.isIdentifier(decl.name) ||
    decl.initializer === undefined ||
    !ts.isArrayLiteralExpression(decl.initializer) ||
    decl.initializer.elements.nodes.length !== 0 ||
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) ||
    npmStaticPackageOfPath(ts.getSourceFileOfNode(decl).fileName) === null ||
    lowerer.ctx.returnType.kind !== "array"
  ) {
    return null;
  }
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (symbol === undefined) return null;
  let owner: ts.Node | undefined = decl.parent;
  while (owner !== undefined && !ts.isFunctionLike(owner)) owner = owner.parent;
  const ownerBody = owner !== undefined && ts.isFunctionLike(owner) ? owner.body : undefined;
  if (ownerBody === undefined || !ts.isBlock(ownerBody)) return null;
  if (owner && ts.isFunctionLike(owner) && !owner.type && !hasExplicitJsDocReturn(owner))
    return null;
  let returned = false;
  ts.walkPreorder(ownerBody, (node) => {
    if (node !== ownerBody && ts.isFunctionLike(node)) return "skip";
    if (!ts.isReturnStatement(node) || node.expression === undefined) return undefined;
    let expression = node.expression;
    while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
    if (ts.isIdentifier(expression) && lowerer.checker.getSymbolAtLocation(expression) === symbol) {
      returned = true;
      return "stop";
    }
    return undefined;
  });
  return returned ? lowerer.ctx.returnType : null;
}

/** A JS loop cursor in opted package source can be initialized with `T`
 * and later assigned a nullable self link (`cursor = cursor.parent`). Keep
 * that optional value in the local so the next loop condition, rather than
 * the assignment, narrows it. */
function npmStaticOptionalSelfWriteType(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  initial: IrType,
): (IrType & { kind: "union" }) | null {
  if (
    !ts.isIdentifier(decl.name) ||
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) ||
    npmStaticPackageOfPath(ts.getSourceFileOfNode(decl).fileName) === null ||
    initial.kind === "union"
  ) {
    return null;
  }
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (symbol === undefined) return null;
  let owner: ts.Node | undefined = decl.parent;
  while (owner !== undefined && !ts.isFunctionLike(owner)) owner = owner.parent;
  const ownerBody = owner !== undefined && ts.isFunctionLike(owner) ? owner.body : undefined;
  if (ownerBody === undefined || !ts.isBlock(ownerBody)) return null;
  let candidate: (IrType & { kind: "union" }) | null = null;
  let invalid = false;
  ts.walkPreorder(ownerBody, (node) => {
    if (node !== ownerBody && ts.isFunctionLike(node)) return "skip";
    if (ts.isBinaryExpression(node)) {
      let left = node.left;
      while (ts.isParenthesizedExpression(left)) left = left.expression;
      if (ts.isIdentifier(left) && lowerer.checker.getSymbolAtLocation(left) === symbol) {
        if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
          invalid = true;
          return "stop";
        }
        const written = lowerer.mapTypeOf(lowerer.typeOf(node.right));
        if (written !== null && typeEquals(written, initial)) return undefined;
        const arms =
          written?.kind === "union" ? lowerer.unions.get(written.unionId)?.arms : undefined;
        if (
          written?.kind !== "union" ||
          arms === undefined ||
          !arms.some((arm) => typeEquals(arm, initial)) ||
          !arms.every((arm) => typeEquals(arm, initial) || isUnitType(arm)) ||
          (candidate !== null && !typeEquals(candidate, written))
        ) {
          invalid = true;
          return "stop";
        }
        candidate = written;
      }
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      ts.isIdentifier(node.operand) &&
      lowerer.checker.getSymbolAtLocation(node.operand) === symbol
    ) {
      invalid = true;
      return "stop";
    }
    return undefined;
  });
  return invalid ? null : candidate;
}

function isAwaitUsing(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;
}

function stdlibTypeNamed(lowerer: Lowerer, node: ts.Node, name: string): boolean {
  const visit = (t: ts.Type): boolean => {
    if (t.flags & ts.TypeFlags.Union) return constituentTypes(t).some(visit);
    const sym = t.getAliasSymbol() ?? t.getSymbol();
    return (
      sym !== undefined &&
      ts.symbolName(sym) === name &&
      sym.declarations.some((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))
    );
  };
  return visit(lowerer.typeOf(node));
}

function cleanupCall(
  lowerer: Lowerer,
  node: ts.Identifier,
  value: IrExpr,
  awaited: boolean,
): { call: IrExpr; async: boolean } | null {
  const loc = locOf(node);
  if (value.type.kind === "object") {
    const info =
      lowerer.classes.get(value.type.className) ?? lowerer.flushDeferredClass(value.type.className);
    const asyncFound = awaited && info ? lowerer.findMethodOn(info, "sym:asyncDispose") : null;
    const syncFound = info ? lowerer.findMethodOn(info, "sym:dispose") : null;
    const member = asyncFound ? "sym:asyncDispose" : syncFound ? "sym:dispose" : null;
    const found = asyncFound ?? syncFound;
    if (!info || !member || !found) {
      // The runtime stream classes: Readable.prototype and
      // Writable.prototype define [Symbol.asyncDispose] and nothing
      // synchronous.
      if (awaited && info && streamSidesOf(lowerer, info)) {
        return { call: streamAsyncDisposeExpr(lowerer, info, value, loc, node), async: true };
      }
      return null;
    }
    if (found.sig.params.length !== 0) {
      lowerer.unsupported(
        "SC1090",
        node,
        `${member === "sym:asyncDispose" ? "[Symbol.asyncDispose]" : "[Symbol.dispose]"} methods with parameters`,
      );
    }
    return {
      call: lowerer.accessorCall(value.type.className, member, value, [], found.sig.ret, loc),
      async: member === "sym:asyncDispose",
    };
  }
  if (value.type.kind === "fileHandle") {
    if (!awaited)
      lowerer.unsupported(
        "SC1090",
        node,
        "synchronous 'using' with an async-only FileHandle (use 'await using')",
      );
    return {
      call: {
        kind: "libCall",
        fn: "fileHandle.close",
        args: [value],
        type: { kind: "promise", inner: VOID },
        loc,
      },
      async: true,
    };
  }
  if (value.type.kind === "dir") {
    /* [Symbol.dispose] returns without closing when the Dir is already
     * closed; [Symbol.asyncDispose] resolves in that case and otherwise
     * awaits the close promise. */
    if (awaited)
      return {
        call: {
          kind: "libCall",
          fn: "dir.asyncDispose",
          args: [value],
          type: { kind: "promise", inner: VOID },
          loc,
        },
        async: true,
      };
    return {
      call: { kind: "libCall", fn: "dir.dispose", args: [value], type: VOID, loc },
      async: false,
    };
  }
  if (value.type.kind === "mkdtempResult") {
    /* The sync form's object defines [Symbol.dispose] (removeSync) and the
     * promise form's defines [Symbol.asyncDispose] (remove); the statement
     * form picks the hook, as the two declaration types do. */
    if (awaited)
      return {
        call: {
          kind: "libCall",
          fn: "mkdtempResult.asyncDispose",
          args: [value],
          type: { kind: "promise", inner: VOID },
          loc,
        },
        async: true,
      };
    return {
      call: { kind: "libCall", fn: "mkdtempResult.dispose", args: [value], type: VOID, loc },
      async: false,
    };
  }
  if (value.type.kind === "netServer") {
    /* Server.prototype defines only [Symbol.asyncDispose]: closing waits
     * for 'close', and a server that never listened resolves at once. */
    if (!awaited)
      lowerer.unsupported(
        "SC1090",
        node,
        "synchronous 'using' with an async-only net.Server (use 'await using')",
      );
    return {
      call: {
        kind: "libCall",
        fn: "net.serverAsyncDispose",
        args: [value],
        type: { kind: "promise", inner: VOID },
        loc,
      },
      async: true,
    };
  }
  if (value.type.kind === "child") {
    /* ChildProcess[Symbol.dispose]: SIGTERM only while `killed` is false,
     * and the method answers nothing. */
    return {
      call: { kind: "libCall", fn: "child.dispose", args: [value], type: VOID, loc },
      async: false,
    };
  }
  if (value.type.kind === "f64") {
    // `using` calls the handle's own [Symbol.dispose], which clears the
    // timer the handle names whether a mock owns it or the loop does; the
    // global clear functions may be mocked for a different timer API.
    if (stdlibTypeNamed(lowerer, node, "Timeout")) {
      return {
        call: { kind: "libCall", fn: "timers.dispose", args: [value], type: VOID, loc },
        async: false,
      };
    }
    if (stdlibTypeNamed(lowerer, node, "Immediate")) {
      return {
        call: { kind: "libCall", fn: "timers.immediateDispose", args: [value], type: VOID, loc },
        async: false,
      };
    }
    if (stdlibTypeNamed(lowerer, node, "Interface")) {
      return {
        call: { kind: "libCall", fn: "rl.close", args: [value], type: VOID, loc },
        async: false,
      };
    }
  }
  return null;
}

/** The statements that dispose `value` at scope exit. `setup` receives
 * the statements that run at the declaration, after the value is bound. */
function cleanupForValue(
  lowerer: Lowerer,
  node: ts.Identifier,
  value: IrExpr,
  awaited: boolean,
  setup: IrStmt[],
): IrStmt[] {
  const loc = locOf(node);
  if (isUnitType(value.type)) return [];
  if (value.type.kind === "dyn") {
    // A dyn value (an object literal, a Disposable-typed result): the
    // declaration reads and checks its dispose method, and scope exit
    // calls it with the value as `this`.
    const method = lowerer.declareHiddenLocal("%dispose", DYN);
    setup.push({
      kind: "varDecl",
      localId: method.id,
      init: {
        kind: "libCall",
        fn: "dyn.usingMethod",
        args: [value, { kind: "boolLit", value: awaited, type: BOOL, loc }],
        type: DYN,
        loc,
      },
      loc,
    });
    const call: IrExpr = {
      kind: "libCall",
      fn: "dyn.usingDispose",
      args: [{ kind: "varRef", localId: method.id, type: DYN, loc }, value],
      type: DYN,
      loc,
    };
    return [
      {
        kind: "exprStmt",
        expr: awaited
          ? { kind: "libCall", fn: "async.awaitDyn", args: [call], type: DYN, loc }
          : call,
        loc,
      },
    ];
  }
  if (value.type.kind === "union") {
    const def = lowerer.unions.get(value.type.unionId);
    if (!def)
      throw new InternalCompilerError(`lowerer bug: unknown using union ${value.type.unionId}`);
    const out: IrStmt[] = [];
    for (let tag = 0; tag < def.arms.length; tag++) {
      const arm = def.arms[tag]!;
      if (isUnitType(arm)) continue;
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: value.type.unionId,
        tag,
        value,
        type: arm,
        loc,
      };
      if (arm.kind === "dyn")
        lowerer.unsupported("SC1090", node, "disposing a union with an 'unknown' arm");
      const body = cleanupForValue(lowerer, node, narrowed, awaited, setup);
      out.push({
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: value.type.unionId,
          tag,
          negated: false,
          value,
          type: BOOL,
          loc,
        },
        then: body,
        else_: null,
        loc,
      });
    }
    return out;
  }
  const cleanup = cleanupCall(lowerer, node, value, awaited);
  if (!cleanup) {
    lowerer.unsupported(
      "SC1090",
      node,
      `disposing values of type '${lowerer.fmt(value.type)}' (use a class with a zero-parameter [Symbol.dispose] or [Symbol.asyncDispose] method, or a supported Node resource)`,
    );
  }
  const call = cleanup!.call;
  if (cleanup!.async) {
    if (call.type.kind !== "promise" || call.type.inner.kind !== "void") {
      lowerer.unsupported(
        "SC1090",
        node,
        "[Symbol.asyncDispose] methods whose result is not Promise<void>",
      );
    }
    return [{ kind: "exprStmt", expr: { kind: "awaitExpr", value: call, type: VOID, loc }, loc }];
  }
  const out: IrStmt[] = [{ kind: "exprStmt", expr: call, loc }];
  if (awaited)
    out.push({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
      loc,
    });
  return out;
}

const valueExportBindingsByFile = new WeakMap<
  ts.SourceFile,
  { readonly checker: ts.TypeChecker; readonly symbols: ReadonlySet<ts.Symbol> }
>();

let valueExportSpecifierReads = 0;

export function takeValueExportSpecifierReads(): number {
  const reads = valueExportSpecifierReads;
  valueExportSpecifierReads = 0;
  return reads;
}

function valueExportBindings(sf: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.Symbol> {
  const cached = valueExportBindingsByFile.get(sf);
  if (cached !== undefined && cached.checker === checker) return cached.symbols;
  const symbols = new Set<ts.Symbol>();
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly || stmt.moduleSpecifier !== undefined)
      continue;
    const clause = stmt.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) continue;
    for (const element of clause.elements.nodes) {
      if (element.isTypeOnly) continue;
      valueExportSpecifierReads++;
      const exported = checker.getSymbolAtLocation(element.propertyName ?? element.name);
      if (exported === undefined) continue;
      const target =
        (exported.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(exported)
          : exported;
      symbols.add(target);
    }
  }
  valueExportBindingsByFile.set(sf, { checker, symbols });
  return symbols;
}

function namedExportsBinding(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
): boolean {
  return valueExportBindings(sf, checker).has(symbol);
}

function lowerUsingStatement(lowerer: Lowerer, stmt: ts.VariableStatement): UsingRegistration[] {
  if (ts.isCaseClause(stmt.parent) || ts.isDefaultClause(stmt.parent)) {
    lowerer.unsupported(
      "SC1090",
      stmt,
      "'using' declarations directly in switch clauses (wrap the clause body in a block)",
    );
  }
  const awaited = isAwaitUsing(stmt.declarationList);
  if (awaited && !lowerer.ctx.isAsync) {
    lowerer.unsupported(
      "SC1090",
      stmt,
      "'await using' outside an async function or top-level-await module",
    );
  }
  const registrations: UsingRegistration[] = [];
  for (const decl of stmt.declarationList.declarations.nodes) {
    if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);
    if (decl.initializer === undefined)
      lowerer.unsupported("SC1090", decl, "a 'using' declaration without an initializer");
    const acquire = lowerer.lowerVarDecl(decl, false);
    if (!acquire)
      throw new InternalCompilerError("lowerer bug: using declaration emitted no acquisition");
    const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (!symbol) throw new InternalCompilerError("lowerer bug: using declaration has no symbol");
    if (ts.isSourceFile(stmt.parent) && namedExportsBinding(stmt.parent, lowerer.checker, symbol)) {
      registrations.push({ acquire: [acquire], cleanup: [], loc: locOf(decl) });
      continue;
    }
    const binding =
      lowerer.bindingIn(lowerer.ctx, symbol) ?? lowerer.globalsBySymbol.get(symbol) ?? null;
    if (!binding)
      throw new InternalCompilerError("lowerer bug: using declaration has no runtime binding");
    const value = varRef(binding.id, binding.type, locOf(decl.name));
    const setup: IrStmt[] = [];
    const cleanup = cleanupForValue(lowerer, decl.name, value, awaited, setup);
    registrations.push({ acquire: [acquire, ...setup], cleanup, loc: locOf(decl) });
  }
  return registrations;
}

/** `const X = /* @__PURE__ *\/ makeX()` at a module's top level: every
 * declarator initialized by a call (or `new`) carrying the bundler PURE
 * annotation in its leading trivia — the shape --provenance-sources may
 * elide when the whole statement fences (see the catch path below). */
function pureAnnotatedDeadConst(stmt: ts.Statement, sf: ts.SourceFile): boolean {
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return false;
  const flags = stmt.declarationList.flags;
  if ((flags & ts.NodeFlags.Const) === 0 || (flags & ts.NodeFlags.Using) !== 0) return false;
  const decls = stmt.declarationList.declarations.nodes;
  if (decls.length === 0) return false;
  return decls.every((d) => {
    let init = d.initializer;
    if (init === undefined) return false;
    const trivia = sf.text.slice(init.pos, ts.tokenStartOfNode(init));
    if (!trivia.includes("@__PURE__") && !trivia.includes("#__PURE__")) return false;
    // `as` casts are type-world wrappers (`(() => {...})() as unknown as
    // { new (): any }` — cookie's NullObject shape); the runtime
    // expression under them decides.
    while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init)) init = init.expression;
    return ts.isCallExpression(init) || ts.isNewExpression(init);
  });
}

/** --provenance-sources: true when `decl` is a declarator of a
 * pureAnnotatedDeadConst statement in a FETCHED SOURCE module whose
 * declared type has no static mapping — the declaration ELIDES: no
 * global registers, no code emits, no build diagnostic. The `@__PURE__`
 * annotation is the author's own declaration that dropping the unused
 * initializer is safe (the bundler contract — tree-shaken dists of these
 * packages genuinely ship without it), and a REACHED use of the binding
 * still fails the build through its per-site fence (no storage exists to
 * resolve to), so only genuinely-unused bindings ride this. Third-party
 * fetched source only: the program's own TypeScript keeps its compile
 * fences. The type probe's diagnostics roll back — elision must not leak
 * them onto the build — and the elision records ONCE (by position) into
 * provenanceElided for the coverage report's provenance section. Both
 * collectGlobals and lowerVarDecl gate on this, BEFORE the mixin/alias
 * probes that would otherwise claim (and diagnose) the call-initializer
 * shape. */
export function provenanceElidedConstDecl(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  const sf = ts.getSourceFileOfNode(decl);
  if (!isProvenanceSourceFile(sf.fileName)) return false;
  const stmt = decl.parent?.parent;
  if (!ts.isVariableStatement(stmt) || !pureAnnotatedDeadConst(stmt, sf)) return false;
  const diagsBefore = lowerer.diags.length;
  let mapped = false;
  try {
    for (const nameNode of boundIdentifiersOf(decl.name)) {
      if (lowerer.mapTypeOf(lowerer.typeOf(nameNode)) !== null) {
        mapped = true;
        break;
      }
    }
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
  }
  lowerer.diags.length = diagsBefore;
  if (mapped) return false;
  const loc = locOf(decl);
  if (!lowerer.provenanceElided.some((d) => d.loc.file === loc.file && d.loc.start === loc.start)) {
    const name = ts.isIdentifier(decl.name) ? `'${decl.name.text}'` : "a destructured";
    lowerer.provenanceElided.push({
      code: "SC2001",
      message: `the ${name} declaration is a '@__PURE__'-annotated const whose type has no static lowering — elided (the bundler contract licenses dropping the unused initializer); any reached use fences per site`,
      loc,
    });
  }
  return true;
}

/** Lowers statements, one poison catch per statement so one unsupported
 * construct doesn't hide the rest of the file's diagnostics. A single
 * source statement may expand to several IR statements (multi-declaration
 * `let a = 1, b = a + 1;`) but is counted once. */
export function lowerStmts(
  lowerer: Lowerer,
  stmts: readonly ts.Statement[],
  usingMarkersOut?: UsingMarker[],
): IrStmt[] {
  const out: IrStmt[] = [];
  const usingMarkers: UsingMarker[] = [];
  // JAVASCRIPT sources defer their compile fences to runtime (the
  // JS-input design: no annotations exist to change what lowers, so a
  // statement whose construct has no static lowering compiles to a
  // runtimeFence — a catchable, SC-coded throw at the statement's
  // position — instead of failing the whole build). TypeScript keeps
  // compile fences. ICEs (SC9001) always stay compile errors.
  const sf = stmts.length === 0 ? undefined : ts.getSourceFileOfNode(stmts[0]!);
  const deferFences = sf !== undefined && isJsSourceFile(sf);
  // Register this list as open for the forward-capture machinery: a
  // nested function lowering mid-list may pre-declare a LATER const of
  // this list as a TDZ box (predeclareForwardCapture), pushing the
  // scope-entry varDecl into `out` before the current statement's IR.
  const entry = {
    stmts,
    index: 0,
    ctx: lowerer.ctx,
    frame: lowerer.scopes[lowerer.scopes.length - 1]!,
    out,
  };
  lowerer.activeStmtLists.push(entry);
  const inFunction = stmts.length > 0 && enclosedByFunction(stmts[0]!);
  let unreachable = false;
  try {
    for (let i = 0; i < stmts.length; i++) {
      const stmt = stmts[i]!;
      entry.index = i;
      if (unreachable && skipsWhenUnreachable(stmt)) continue;
      // A key list of a typed record that the statements after it only
      // count and compare with names takes those statements with it
      // (own-key-lists.ts).
      if (inFunction && ts.isVariableStatement(stmt)) {
        const ownKeyList = lowerOwnKeyListScope(lowerer, stmts, i);
        if (ownKeyList !== null) {
          for (const lowered of ownKeyList) out.push(lowered);
          break;
        }
      }
      if (inFunction && isAbruptStatement(stmt)) unreachable = true;
      // A guard that always leaves in front of a polyfill of a built-in
      // member (`if (Array.prototype.flat) return;`).
      else if (inFunction && isBuiltinPolyfillEarlyExit(lowerer, stmts, i)) unreachable = true;
      if (!lowerer.suppressStats) lowerer.countStatement(stmt, sf?.fileName);
      const diagsBefore = lowerer.diags.length;
      const sinkMark = lowerer.diagSinkMark();
      const touched = new Set<string>();
      lowerer.failureTouches.push(touched);
      // A refusal of this statement involves a held constructor when the
      // statement meets one before it (held-constructors.ts).
      const touchMark = lowerer.constructorTouchMark;
      lowerer.constructorTouchMark = lowerer.constructorTouches;
      const pendingSlots: DynamicSlot[] = [];
      // A declarator that initializes a forward-captured TDZ box takes it
      // out of tdzPredeclared; a retry after a later declarator degrades
      // must initialize the same box again.
      const tdzBefore = new Map(lowerer.ctx.tdzPredeclared);
      // The first attempt's diagnostics: a statement that still fails
      // after degrading reports them, since a retry does not repeat what
      // lowered once (a poisoned generic instance) and its own diagnostics
      // can miss the failure's cause.
      let firstAttempt: ScrDiagnostic[] | null = null;
      // A JavaScript statement of an implicit-any instance body that is
      // refused lowers once more with its reads through the bound
      // parameters typed by what the bindings declare (bindingTypedRetry),
      // when it has such a read: the statement that would become a fence
      // compiles where that typing is what the refused form lacked. Where
      // the second lowering fails too, in any way, the statement is the
      // fence its first lowering makes, with that lowering's diagnostics
      // and the fences it recorded for the statements nested in it.
      const outBefore = out.length;
      const fencesBefore = lowerer.runtimeFences.length;
      let typedRetry: {
        error: unknown;
        diags: ScrDiagnostic[];
        fences: ScrDiagnostic[];
        running: boolean;
      } | null = null;
      try {
        for (let attempt = 0; ; attempt++) {
          const hits = new Set<number>();
          try {
            lowerer.withPartialHits(hits, () =>
              lowerOneStatement(lowerer, stmt, out, usingMarkers, diagsBefore, deferFences),
            );
            break;
          } catch (e) {
            if (typedRetry !== null && typedRetry.running) {
              typedRetry.running = false;
              lowerer.setBindingTypedRetry(false);
              if (e instanceof InternalCompilerError) noteCrashSite(e, () => locOf(stmt));
              lowerer.restoreFirstAttemptDiags(diagsBefore, typedRetry.diags);
              lowerer.runtimeFences.length = fencesBefore;
              for (const fence of typedRetry.fences) lowerer.runtimeFences.push(fence);
              throw typedRetry.error;
            }
            // Localized failure's statement commit point (design §3.3): a
            // degradable type failure at a local, loop variable or module
            // global degrades that type and the statement lowers again.
            // A declaration this statement flushed inside a probe (where
            // no retry runs) can retry here too.
            firstAttempt ??= lowerer.diags.slice(diagsBefore);
            const giveUp = (): unknown => {
              if (attempt > 0) lowerer.restoreFirstAttemptDiags(diagsBefore, firstAttempt!);
              return e;
            };
            if (
              deferFences &&
              attempt === 0 &&
              e instanceof PoisonError &&
              lowerer.diagSink === null &&
              out.length === outBefore &&
              lowerer.typedRetryApplies(stmt)
            ) {
              typedRetry = {
                error: e,
                diags: firstAttempt,
                fences: lowerer.runtimeFences.slice(fencesBefore),
                running: true,
              };
              lowerer.dropAttemptDiags(diagsBefore);
              lowerer.runtimeFences.length = fencesBefore;
              for (const [symbol, local] of tdzBefore)
                if (!lowerer.ctx.tdzPredeclared.has(symbol))
                  lowerer.ctx.tdzPredeclared.set(symbol, local);
              lowerer.setBindingTypedRetry(true);
              continue;
            }
            if (attempt >= MAX_DEGRADE_RETRIES || deferFences) throw giveUp();
            const slot = lowerer.degradeAtCommit(e, STATEMENT_SLOTS);
            // Pushed-down types the failed attempt mapped widen to the
            // whole slot before anything else is given up.
            if (
              slot === null &&
              !lowerer.reopenFlushedAtCommit(diagsBefore) &&
              !lowerer.widenPartials(hits)
            )
              throw giveUp();
            // A failed attempt adds nothing to `out` but the TDZ boxes
            // forward captures declared (they stay declared), so the
            // retry appends after them.
            lowerer.dropAttemptDiags(diagsBefore);
            if (slot !== null) pendingSlots.push(slot);
            for (const [symbol, local] of tdzBefore)
              if (!lowerer.ctx.tdzPredeclared.has(symbol))
                lowerer.ctx.tdzPredeclared.set(symbol, local);
          }
        }
        for (const slot of pendingSlots) lowerer.noteDynamicSlot(slot);
      } catch (e) {
        // A Go panic inside tsgo, surfaced by the sync channel as a
        // thrown Error (server intact — the prefetch fence's finding):
        // an upstream checker bug reached through this statement's
        // queries. It poisons the statement under a source-anchored
        // diagnostic exactly like a fence — never a crashed CLI.
        // An internal compiler error takes the same road where this
        // statement reports to the build itself: the statement poisons
        // under SC9001 at the innermost node its lowering had reached
        // (diagnostics/crash-site.ts), and the build goes on to report
        // what else is wrong with the program. Inside a capture buffer
        // (a probe, a deferred collection) it keeps propagating, so
        // nothing that discards what it captured can turn a compiler bug
        // into a quiet fallback; the site is noted for whoever reports it.
        if (
          isCheckerPanic(e) ||
          (e instanceof InternalCompilerError && lowerer.diagSink === null)
        ) {
          lowerer.pushDiag(compilerCrashDiag(e, locOf(stmt)));
        } else if (!(e instanceof PoisonError)) {
          if (e instanceof InternalCompilerError) noteCrashSite(e, () => locOf(stmt));
          throw e;
        }
        // A capture buffer that drops its diagnostics (the prototype view's
        // dynamic-receiver attempt) owns this refusal: the member lowers again
        // over its own receiver, and the program judges nothing here.
        if (!lowerer.suppressStats && !lowerer.discardedCapture)
          lowerer.countStatementFailed(stmt, sf?.fileName);
        // Localized failure (report-only): the statement's committed
        // diagnostics that are not themselves type failures or rejected
        // declarations are cascades of the rejected declarations it used.
        const committed =
          lowerer.diagSink === null && !deferFences ? lowerer.diags.slice(diagsBefore) : [];
        if (touched.size > 0) {
          const cause = [...touched];
          for (const d of committed)
            if (d.typeFailure === undefined && d.rejects === undefined) d.cause ??= cause;
        }
        lowerer.noteBlockedBindings(stmt, committed);
        // A statement abandoned over a package the program does not compile
        // names every such package its import() calls load, so one build
        // round decides their islands (reportUncompiledImportsOf). A
        // JavaScript statement keeps its fence, which the island rules read.
        if (!deferFences)
          reportUncompiledImportsOf(
            lowerer,
            stmt,
            lowerer.diagSink !== null
              ? lowerer.diagSink.slice(sinkMark)
              : lowerer.diags.slice(diagsBefore),
          );
        // The runtime-fence conversion (JS sources, direct diagnostics
        // only — a capture wrapper in force means collection owns the
        // report). The statement's diagnostics move OFF the build and
        // onto the fence: executing the statement throws the first
        // one's message, so no diagnostic is dropped — either
        // the statement never runs (Node parity: the construct never
        // executed) or it reports exactly what the compile fence would
        // have said.
        if (deferFences && lowerer.diagSink === null && !lowerer.hardFenceStmts.has(stmt)) {
          const fence = lowerer.deferToRuntimeFence(diagsBefore, stmt, {
            kind: "statement",
            fallback: {
              code: "SC1090",
              message: "this statement uses a construct with no static lowering",
            },
          });
          if (fence) out.push(fence);
        } else {
          // Inside a capture buffer the owner keeps the diagnostics, but
          // the statement still must not vanish from a result it keeps. A
          // JavaScript source gets the same fence it makes outside a buffer;
          // a TypeScript source gets it too, so a member lowered a second
          // time for run-time use holds every statement of its body.
          const fence = lowerer.capturedRuntimeFence(sinkMark, stmt);
          if (fence) out.push(fence);
        }
      } finally {
        if (typedRetry !== null && typedRetry.running) lowerer.setBindingTypedRetry(false);
        lowerer.failureTouches.pop();
        lowerer.constructorTouchMark = touchMark;
      }
    }
    // Each acquisition protects the remainder of its lexical statement
    // list. Folding from the last registration outward produces the
    // spec's LIFO nesting and ensures a later initializer failure only
    // disposes resources acquired before it.
    if (usingMarkersOut === undefined) foldUsingMarkers(out, usingMarkers);
    else usingMarkersOut.push(...usingMarkers);
  } finally {
    lowerer.activeStmtLists.pop();
  }
  return out;
}

/** Localized failure: retries a degradable statement-level type failure
 * at most this many times (each retry degrades one more type). */
const MAX_DEGRADE_RETRIES = 16;

/** The slot kinds lowerStmts' commit point degrades: locals, loop
 * variables and module globals (stage L1), and the parameters and returns
 * of the function expressions, arrows and methods a statement holds
 * (stage L2), and the types of the statement's own expressions: casts,
 * literals with a contextual type, spread clones, temporaries (stage L4). */
const STATEMENT_SLOTS: ReadonlySet<TypeFailureSlot> = new Set<TypeFailureSlot>([
  "local",
  "global",
  "loop",
  "param",
  "return",
  "field",
  "member",
  "expression",
]);

/** One attempt at lowering a statement of lowerStmts into `out`. */
function lowerOneStatement(
  lowerer: Lowerer,
  stmt: ts.Statement,
  out: IrStmt[],
  usingMarkers: UsingMarker[],
  diagsBefore: number,
  deferFences: boolean,
): void {
  let lowered: IrStmt | IrStmt[] | null;
  let appended = false;
  if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Using) !== 0) {
    const registrations = lowerUsingStatement(lowerer, stmt);
    const accounting: IrStmt[] = [];
    for (const registration of registrations) {
      out.push(...registration.acquire);
      accounting.push(...registration.acquire, ...registration.cleanup);
      if (registration.cleanup.length > 0) {
        usingMarkers.push({
          start: out.length,
          cleanup: registration.cleanup,
          loc: registration.loc,
        });
      }
    }
    lowered = accounting;
    appended = true;
  } else {
    lowered = lowerer.lowerStmt(stmt);
  }
  // The lib-boundary chokepoint (lib-boundary.ts): checked-dynamic
  // arguments that reached builtin-call slots without the checked
  // coercion get their dynCheck here, and the uncoercible ones
  // fence — inside this statement's poison window, so a JS fence
  // becomes the statement's runtimeFence exactly like every other
  // deferred rejection.
  if (lowered) {
    const body: IrStmt[] = [];
    if (Array.isArray(lowered)) body.push(...lowered);
    else body.push(lowered);
    const rewritten = lowerSurplusCalls(lowerer, body);
    enforceLibBoundary(lowerer, rewritten);
    if (!appended) out.push(...rewritten);
  }
  // A JS statement that lowered CLEAN can still have flushed
  // DEFERRED collection diagnostics (a symbol lookup on an alias
  // resolves through flushDeferred — informational here, not a
  // blocker of THIS statement): those belong to the runtime-fence
  // ledger, not the build — real uses of the broken declaration
  // meet their own per-site fences.
  if (deferFences && lowerer.diagSink === null && lowerer.diags.length > diagsBefore) {
    const flushed = lowerer.diags.splice(diagsBefore);
    const ice = flushed.filter((d) => d.code === "SC9001");
    for (const d of ice) lowerer.diags.push(d);
    for (const d of flushed) if (d.code !== "SC9001") lowerer.runtimeFences.push(d);
  }
}

/** Whether a statement list belongs to a function body (at any block
 * depth) rather than to a module's top level. */
function enclosedByFunction(stmt: ts.Statement): boolean {
  let owner: ts.Node | undefined = stmt.parent;
  while (owner !== undefined && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
    owner = owner.parent;
  return owner !== undefined && ts.isFunctionLike(owner);
}

/** `return`, `throw`, `break` and `continue`: the rest of the enclosing
 * statement list never runs. */
function isAbruptStatement(stmt: ts.Statement): boolean {
  return (
    ts.isReturnStatement(stmt) ||
    ts.isThrowStatement(stmt) ||
    ts.isBreakStatement(stmt) ||
    ts.isContinueStatement(stmt)
  );
}

/** Statements after an abrupt statement in a function body that lowering
 * skips: they never execute, so neither their unsupported constructs nor the
 * functions they reference become part of the program (production builds of
 * libraries keep development-only code behind `throw` stubs this way).
 * Hoisting keeps its meaning: a reference above the abrupt statement to a
 * later function declaration lowers that declaration eagerly
 * (predeclareForwardFnDecl), and references to a later `var`, `let` or
 * `const` binding resolve through the forward-hoisting machinery to its
 * undefined or TDZ state, which skipping its initializer preserves. Class,
 * enum, module and import/export declarations and generic function
 * declarations still lower. */
function skipsWhenUnreachable(stmt: ts.Statement): boolean {
  if (ts.isFunctionDeclaration(stmt)) return stmt.typeParameters === undefined;
  if (ts.isVariableStatement(stmt))
    return !(stmt.modifiers?.nodes ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  return !(
    ts.isClassDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt) ||
    ts.isModuleDeclaration(stmt) ||
    ts.isImportDeclaration(stmt) ||
    ts.isImportEqualsDeclaration(stmt) ||
    ts.isExportDeclaration(stmt) ||
    ts.isExportAssignment(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt)
  );
}

const TDZ_KINDS = new Set<IrType["kind"]>([
  "func",
  "string",
  "array",
  "record",
  "object",
  "union",
  "map",
  "set",
  "regex",
  "bytes",
  "f64",
  "bool",
  "dyn",
  // A promise's box holds the promise reference (NULL until the declaration
  // initializes it), so a callback the initializer registers that reads the
  // binding after it settles (`const p = Promise.resolve(1).finally(() =>
  // log(p))`) captures the TDZ box like any other refcounted value.
  "promise",
  // The runtime HANDLE kinds — heap, refcounted, pointer-backed like
  // `object`, so the box's NULL sentinel works unchanged. The canonical
  // shape is the const's own initializer capturing the const:
  // `const server = http.createServer(h).listen(0, done)` with `done`
  // reading `server` — a TDZ read until the assign completes, JS exactly.
  "child",
  "childStream",
  "childWriter",
  "netServer",
  "netSocket",
  "dgramSocket",
  "testCtx",
  "httpReq",
  "httpRes",
  "httpClientReq",
  // The h2 handles — `const client = http2.connect(url, mustCall(() =>
  // ...client...))` is the suite's canonical self-capturing const.
  "http2Session",
  "http2Stream",
]);

/** The hoisted-handler shape: a function declared BEFORE a const it
 * captures, in the same (or an enclosing) statement list —
 *
 *   const cleanup = () => { process.removeListener("SIGINT", onSigInt); };
 *   const onSigInt = () => handleSignal("SIGINT");
 *
 * JS hoists the BINDING to scope entry (TDZ) and initializes it at the
 * declaration; a read before initialization throws ReferenceError. Model
 * exactly that: when a reference fails to resolve anywhere on the
 * function stack, look for its declaration LATER in an open statement
 * list — a const with an initializer, pointer-backed type — and
 * pre-declare it there as a TDZ box (varDecl init:null, boxed, tdz),
 * registered in the list's scope frame so resolution finds it and
 * threads captures normally. The source declaration later becomes the
 * initializing `assign` (lowerVarDecl consumes tdzPredeclared). Reads
 * test the box and throw Node's exact catchable ReferenceError while it
 * is empty. Mutable bindings also guard writes; only the declaration's
 * initializing assignment may leave the temporal dead zone. */
export function predeclareForwardCapture(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  const decl = symbol.valueDeclaration;
  if (!decl) return false;
  // The declarator that binds this symbol: a plain one, or the target of a
  // destructuring declarator (`const { hide } = control`, read by a closure
  // created above it — the target is the symbol's value declaration).
  let varDecl: ts.VariableDeclaration;
  let nameNode: ts.BindingName;
  if (ts.isVariableDeclaration(decl) && decl.name !== undefined) {
    varDecl = decl;
    nameNode = decl.name;
  } else if (
    ts.isBindingElement(decl) &&
    decl.name !== undefined &&
    ts.isBindingPattern(decl.parent) &&
    ts.isVariableDeclaration(decl.parent.parent) &&
    decl.parent.parent.name === decl.parent
  ) {
    varDecl = decl.parent.parent;
    nameNode = decl.name;
  } else {
    return false;
  }
  if (!ts.isIdentifier(nameNode)) return false;
  const flags = ts.getCombinedNodeFlags(varDecl);
  if ((flags & ts.NodeFlags.BlockScoped) === 0 || (flags & ts.NodeFlags.Using) !== 0) return false;
  // `let x;` declares a binding JavaScript initializes to undefined at the
  // declaration; it has no initializer to lower, but the box below models
  // the same temporal dead zone, and the declaration itself clears it. A
  // `const` without an initializer is not JavaScript, so it stays out.
  if (!varDecl.initializer && (flags & ts.NodeFlags.Const) !== 0) return false;
  // `const E = EventEmitter` has no storage to box: uses resolve at
  // compile time (builtinClassAliasOf).
  if (builtinClassAliasOwnsNoSlot(lowerer, symbol)) return false;
  // MODULE-scope bindings are pre-registered globals (collectGlobals):
  // references resolve through globalOf after the local search fails, so
  // a TDZ box here would SHADOW the global and never fill (the top-level
  // `const id = setInterval(cb)` self-capture — the global slot is the
  // binding). Function-scope declarations have no global; they predeclare.
  if (lowerer.globalsBySymbol.has(symbol)) return false;
  const varStmt = varDecl.parent?.parent;
  if (!ts.isVariableStatement(varStmt)) return false; // for-initializers stay out
  for (let i = lowerer.activeStmtLists.length - 1; i >= 0; i--) {
    const entry = lowerer.activeStmtLists[i]!;
    const idx = entry.stmts.indexOf(varStmt);
    if (idx < 0) continue;
    // Not forward (already lowered — resolution would have found it) or
    // a direct same-function forward read (tsc's TS2448 rejects those;
    // only reads from NESTED functions belong here). The declaration
    // CURRENTLY lowering counts as forward too: a callback inside the
    // const's own initializer capturing the const (`const server =
    // createServer(h).listen(0, go)` with `go` reading `server`) is a
    // TDZ read until the initializing assign completes — JS exactly.
    if (idx < entry.index || entry.ctx === lowerer.ctx || entry.ctx.tdzPredeclared.has(symbol))
      return false;
    let type = lowerer.irTypeOf(nameNode);
    // An array-destructuring position can be missing at run time (a shorter
    // array): the binding takes the same undefined-armed type the ordinary
    // pattern binding adopts, so the box holds the missing element.
    let widenedBox = false;
    if (ts.isBindingElement(decl) && ts.isArrayBindingPattern(decl.parent)) {
      type = lowerer.runtimeOptionalType(type);
      widenedBox = true;
    }
    if (
      ts.isVariableDeclaration(decl) &&
      isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      decl.initializer !== undefined &&
      (ts.isObjectLiteralExpression(decl.initializer) ||
        (ts.isCallExpression(decl.initializer) &&
          ts.isPropertyAccessExpression(decl.initializer.expression) &&
          decl.initializer.expression.name.text === "assign" &&
          lowerer.isStdlibGlobal(decl.initializer.expression.expression, "Object"))) &&
      lowerer.dynConvertible(type)
    )
      type = DYN;
    // An island handle binding holds a checked-dynamic value whatever its
    // declared type says: its own declaration lowers as one, and so must
    // the slot a closure captured first.
    if (islandHandleBinding(lowerer, nameNode)) type = DYN;
    // So does a binding of a class's prototype view, and one of an object
    // made from that view.
    if (varDecl !== decl) {
      // A destructuring target has no view binding of its own.
    } else if (isPrototypeViewBinding(lowerer, decl) || isPrototypeMadeBinding(lowerer, decl))
      type = DYN;
    if (!TDZ_KINDS.has(type.kind) || isUnitType(type)) return false;
    // `let x;` is undefined once its declaration runs, so the box holds the
    // declared type's undefined-armed form: the declaration initializes it
    // to that arm, and a write after the declaration keeps the slot.
    if (!varDecl.initializer) type = lowerer.runtimeOptionalType(type);
    const name = nameNode.text;
    const count = entry.ctx.localCounters.get(name) ?? 0;
    entry.ctx.localCounters.set(name, count + 1);
    const local: IrLocal = {
      id: `${name}.${count}`,
      name,
      type,
      mutable: (flags & ts.NodeFlags.Const) === 0,
      boxed: true,
      tdz: true,
    };
    entry.ctx.locals.push(local);
    entry.frame.set(symbol, local);
    entry.out.push({ kind: "varDecl", localId: local.id, init: null, loc: locOf(decl) });
    entry.ctx.tdzPredeclared.set(symbol, local);
    // A widened box (an array-destructuring target) keeps its union at
    // reads: the checker types the binding by the element type, which a
    // missing element contradicts. An ordinary forward-captured binding
    // keeps its declared type exactly: a union there admits no undefined,
    // and marking it runtime-optional would answer undefined from a guard
    // that narrowed it. Only a mark the storage can actually answer is
    // legal: the widened type must carry the undefined arm.
    if (
      widenedBox &&
      local.type.kind === "union" &&
      lowerer.armTag(local.type.unionId, UNDEFINED_T) >= 0
    ) {
      const root = lowerer.runtimeOptionalRootOf(local);
      lowerer.runtimeOptionalLocals.add(root);
      lowerer.runtimeOptionalStorageLocals.add(root);
    }
    return true;
  }
  return false;
}

/** The CLASS-DECLARATION twin of predeclareForwardCapture: a function
 * hoisted above a local `class D` (`function make() { return new D(); }`
 * reached through an earlier function) captures the class binding, which
 * is in its temporal dead zone until the class statement runs. The class
 * cannot be collected yet (its heritage may name bindings declared between
 * here and the statement), so the binding is pre-declared as a TDZ box
 * holding the class as a checked-dynamic constructor; the class statement
 * later initializes it, and every reference reads it from there. */
export function predeclareForwardClass(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  const decl = symbol.valueDeclaration;
  if (!decl || !ts.isClassDeclaration(decl) || decl.name === undefined) return false;
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  for (let i = lowerer.activeStmtLists.length - 1; i >= 0; i--) {
    const entry = lowerer.activeStmtLists[i]!;
    const idx = entry.stmts.indexOf(decl);
    if (idx < 0) continue;
    if (idx < entry.index || entry.ctx === lowerer.ctx || entry.ctx.tdzPredeclared.has(symbol))
      return false;
    const name = decl.name.text;
    const count = entry.ctx.localCounters.get(name) ?? 0;
    entry.ctx.localCounters.set(name, count + 1);
    const local: IrLocal = {
      id: `${name}.${count}`,
      name,
      type: DYN,
      mutable: false,
      boxed: true,
      tdz: true,
    };
    entry.ctx.locals.push(local);
    entry.frame.set(symbol, local);
    entry.out.push({ kind: "varDecl", localId: local.id, init: null, loc: locOf(decl) });
    entry.ctx.tdzPredeclared.set(symbol, local);
    return true;
  }
  return false;
}

/** The FUNCTION-DECLARATION twin of predeclareForwardCapture: JS hoists a
 * nested `function f() {}` to scope entry — the binding is LIVE from the
 * first statement, so a reference lexically above the declaration in the
 * SAME function lowers the declaration eagerly at the reference (storage
 * declaration and initializing assignment are pushed before the current
 * statement's IR, registered in the list's scope frame) and the statement
 * loop skips the source statement when it arrives
 * (the owner's hoistedFnDecls). Forward references from nested functions
 * lower the declaration under the owning statement list's context, then
 * resume the caller and thread its captures normally. */
export function predeclareForwardFnDecl(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  const decl = symbol.valueDeclaration;
  if (!decl || !ts.isFunctionDeclaration(decl) || !decl.body || decl.typeParameters?.nodes)
    return false;
  for (let i = lowerer.activeStmtLists.length - 1; i >= 0; i--) {
    const entry = lowerer.activeStmtLists[i]!;
    const idx = entry.stmts.indexOf(decl);
    if (idx < 0) continue;
    // Not forward — already lowered; resolution would have found it.
    if (idx <= entry.index || entry.ctx.hoistedFnDecls.has(decl)) return false;
    // The declaration may live in an ENCLOSING function's open list (a
    // sibling hoisted function calling a later one — mutual recursion):
    // lower it under the OWNER's lexical environment by truncating the
    // function stack to the owning ctx and its scope stack to the list's
    // frame, so the local declares in the right scope and the body's
    // captures thread from the right parents. Both stacks restore
    // afterwards; the reference that triggered this then resolves the
    // fresh local and threads its own captures normally.
    const depth = lowerer.fnStack.indexOf(entry.ctx);
    const frameIdx = entry.ctx.scopes.indexOf(entry.frame);
    if (depth < 0 || frameIdx < 0) return false;
    entry.ctx.hoistedFnDecls.add(decl);
    const fnTail = lowerer.fnStack.splice(depth + 1);
    const scopeTail = entry.ctx.scopes.splice(frameIdx + 1);
    // The hoisted function is kept even when the reference lowers inside
    // a speculative attempt (a probe's temporary diagnostic sink): lower
    // it without that sink, so its failing JS statements keep their
    // runtime fences instead of vanishing from a body that is kept. A
    // declaration that fails as a whole is not kept: its diagnostics go
    // back to the probe.
    const previousSink = lowerer.diagSink;
    const diagsBefore = lowerer.diags.length;
    lowerer.diagSink = null;
    try {
      entry.out.push(lowerer.lowerNestedFunctionDecl(decl));
    } catch (e) {
      entry.ctx.hoistedFnDecls.delete(decl);
      if (previousSink !== null) {
        const flushed = lowerer.diags.splice(diagsBefore);
        for (const d of flushed) previousSink.push(d);
      }
      throw e;
    } finally {
      lowerer.diagSink = previousSink;
      entry.ctx.scopes.push(...scopeTail);
      lowerer.fnStack.push(...fnTail);
    }
    return true;
  }
  return false;
}

/** True when `decl` (a variable declaration or a pattern name inside one)
 * was declared with `var` — no const/let/using flag anywhere on its
 * binding chain. */
export function isVarDeclared(decl: ts.Node): boolean {
  const host = ts.isIdentifier(decl) ? hostVariableDeclarationOf(decl) : decl;
  return host !== null && (ts.getCombinedNodeFlags(host) & ts.NodeFlags.BlockScoped) === 0;
}

/** The VariableDeclaration hosting a binding name (walking out of any
 * enclosing binding patterns), or null when the name belongs to some
 * other declaration form — a parameter pattern, a catch binding. */
function hostVariableDeclarationOf(name: ts.Identifier): ts.VariableDeclaration | null {
  let n: ts.Node | undefined = name.parent;
  while (ts.isBindingElement(n) || ts.isArrayBindingPattern(n) || ts.isObjectBindingPattern(n)) {
    n = n.parent;
  }
  // A catch parameter is a VariableDeclaration of the CatchClause: its
  // bindings are scoped to the clause, and each execution makes new ones.
  return ts.isVariableDeclaration(n) && !ts.isCatchClause(n.parent) ? n : null;
}

/** `for (var x of ...)` loop variables: the ONE function-scoped binding
 * every for-of desugar must ASSIGN per iteration instead of declaring a
 * fresh per-pass local — a captured `var` loop variable is shared by
 * every closure made in the loop (where `let` gets a fresh binding per
 * iteration), and it persists after the loop. Returns the write target
 * (a module global for top-level loops, the hoisted function slot
 * otherwise); null when the binding isn't a `var` identifier. */
export function forOfVarTarget(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  valueType?: IrType,
): { id: string; type: IrType } | null {
  if (!ts.isIdentifier(decl.name) || !isVarDeclared(decl)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (!symbol) return null;
  const g = lowerer.globalsBySymbol.get(symbol);
  if (g) {
    if (valueType?.kind === "dyn" && jsBindingKeepsCheckedObject(lowerer, decl.name, g.type))
      g.type = DYN;
    return g;
  }
  return hoistVarBinding(lowerer, symbol, decl.name, valueType);
}

/** JavaScript: whether an unannotated variable binding whose static type
 * is `type` keeps a checked-dynamic value unconverted. The checker types
 * such a binding by the object it receives (an element of an evolving
 * `[]`, a `find` result, a member of a checked-dynamic object), but the
 * value is an existing checked-dynamic object or array: a record- or
 * array-typed slot would hold a converted copy, so writes through the
 * binding would miss the object other references see, and `===` against
 * them would fail. Block-scoped bindings with an identifier name keep such
 * values by the same rule in lowerVarDecl (preservesObjectIdentity). */
function jsBindingKeepsCheckedObject(
  lowerer: Lowerer,
  nameNode: ts.Identifier,
  type: IrType,
): boolean {
  if (!isJsSourceFile(ts.getSourceFileOfNode(nameNode))) return false;
  const host = hostVariableDeclarationOf(nameNode);
  if (!host || host.type || hasJsTypeAnnotation(host)) return false;
  /* A Module handle is a number in typed storage, but JavaScript reads the
   * object: a binding of `module`, `require.main`, `module.parent` or a
   * `module.children[i]` keeps the checked-dynamic view. */
  if (isNodeModuleHandle(lowerer, nameNode)) return true;
  /* A binding the checker types `never` is an inference artifact — a
   * declaration that does not describe the value a JavaScript runtime
   * produced (a context made with `createContext(null)` and used as an
   * object) — so the binding keeps whatever the value holds. */
  if ((lowerer.typeOf(nameNode).flags & ts.TypeFlags.Never) !== 0) return true;
  const arms = type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
  return (
    arms.some((arm) => arm.kind === "record" || arm.kind === "array") &&
    arms.every((arm) => arm.kind === "record" || arm.kind === "array" || isUnitType(arm))
  );
}

/** Whether a binding name belongs to a JavaScript declaration with no type
 * annotation (a JSDoc annotation included): its checker type is inference,
 * not a promise about the values the program stores. */
function unannotatedJsBinding(nameNode: ts.Identifier): boolean {
  const host = hostVariableDeclarationOf(nameNode);
  return (
    host !== null &&
    !host.type &&
    !hasJsTypeAnnotation(host) &&
    isJsSourceFile(ts.getSourceFileOfNode(nameNode))
  );
}

/** Whether an inferred slot type describes a primitive (or a union of units
 * and primitives): the slots a JavaScript binding keeps a checked-dynamic
 * value in. An object, record, array, collection, class or callable slot
 * keeps its conversion instead — that conversion materializes the value the
 * static code reads (a stream, a class instance, an array), which a raw
 * checked-dynamic snapshot does not provide. */
function jsInferredSlotKeepsDynamic(lowerer: Lowerer, type: IrType): boolean {
  const arms = type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
  return (
    arms.length > 0 &&
    arms.every(
      (arm) =>
        isUnitType(arm) ||
        arm.kind === "f64" ||
        arm.kind === "string" ||
        arm.kind === "bool" ||
        arm.kind === "bigint" ||
        arm.kind === "symbol",
    )
  );
}

/** Whether `node` mentions the binding `symbol` anywhere, nested functions
 * included. */
function mentionsSymbol(lowerer: Lowerer, node: ts.Node, symbol: ts.Symbol): boolean {
  if (ts.isIdentifier(node)) return lowerer.checker.getSymbolAtLocation(node) === symbol;
  return (
    ts.forEachChild(node, (child) =>
      mentionsSymbol(lowerer, child, symbol) ? true : undefined,
    ) === true
  );
}

/** Whether `node` evaluates to an existing value rather than constructing
 * one whose layout a destination directs: not a literal, `new`, function
 * or class expression, nor a conditional with such an arm (an arm that
 * is `null` or `undefined` constructs nothing). */
function existingValueForm(node: ts.Expression, armOfConditional = false): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isConditionalExpression(node))
    return existingValueForm(node.whenTrue, true) && existingValueForm(node.whenFalse, true);
  if (
    armOfConditional &&
    (node.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(node) && node.text === "undefined"))
  )
    return true;
  return !(
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isClassExpression(node) ||
    ts.isLiteralExpression(node) ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

/** JavaScript `var x = e` whose initializer is an existing value: lowers `e`
 * BEFORE minting the hoisted slot, as a block-scoped declaration does. An
 * unannotated JavaScript binding whose initializer answers a
 * checked-dynamic value takes a checked-dynamic slot (the checker's
 * inferred type is not a promise about the value, and a static slot would
 * check a value Node stores), and an existing checked-dynamic object keeps
 * its identity instead of a converted copy. Other values coerce into the
 * planned slot exactly as lowerExprExpecting would. Null when the
 * declaration does not qualify: the slot already exists, the initializer is
 * fresh construction whose layout the slot type directs (existingValueForm;
 * a literal holding an existing checked-dynamic object qualifies), or it
 * refers to the binding itself (hoist-before-init resolves that reference). */
function lowerJsVarFromExisting(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  symbol: ts.Symbol,
): IrStmt | null {
  if (!ts.isIdentifier(decl.name) || !decl.initializer) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl)) || lowerer.ctx.hoistedVars.has(symbol))
    return null;
  if (lowerer.bindingIn(lowerer.ctx, symbol)) return null;
  let node: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node))
    node = node.expression;
  // A literal holding an existing checked-dynamic object builds as a
  // checked-dynamic literal without a destination (lowerArrayLiteral,
  // lowerObjectLiteral): a record- or array-typed slot would copy it.
  const holdsChecked =
    (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) &&
    jsHoldsDynObject(lowerer, node);
  if (!holdsChecked && !existingValueForm(node)) return null;
  const planned = varBindingType(lowerer, decl.name);
  if (
    !planned ||
    !(
      jsBindingKeepsCheckedObject(lowerer, decl.name, planned) ||
      (unannotatedJsBinding(decl.name) && jsInferredSlotKeepsDynamic(lowerer, planned))
    )
  )
    return null;
  if (mentionsSymbol(lowerer, node, symbol)) return null;
  const value = lowerer.lowerExpr(node);
  const local = hoistVarBinding(
    lowerer,
    symbol,
    decl.name,
    value.type.kind === "dyn" ? DYN : undefined,
  );
  return {
    kind: "assign",
    localId: local.id,
    value: lowerer.coerceExistingInto(node, value, local.type),
    loc: locOf(decl),
  };
}

/** Whether `access` reads a member on a binding whose storage is a
 * checked-dynamic value (a JS object another module fills): the read yields
 * the stored value, so a binding initialized by it holds the dynamic value. */
function dynamicStorageReceiver(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  const recv = access.expression;
  if (!ts.isIdentifier(recv)) return false;
  const storage = lowerer.peekLocal(recv)?.type ?? lowerer.globalOf(recv)?.type;
  return storage?.kind === "dyn";
}

/** Whether a JavaScript declaration's object value changes shape after its
 * initializer (jsOpenObjectType, jsObjectBindingExpands) or carries
 * methods, so only the checked-dynamic representation holds it.
 * `inferred` is the declaration's mapped checker type. */
function jsDeclarationExpandsObject(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  inferred: IrType | null,
): boolean {
  const arms =
    inferred?.kind === "union"
      ? (lowerer.unions.get(inferred.unionId)?.arms ?? [])
      : inferred
        ? [inferred]
        : [];
  return (
    (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      decl.initializer !== undefined &&
      ts.isPropertyAccessExpression(decl.initializer) &&
      dynamicStorageReceiver(lowerer, decl.initializer)) ||
    (!decl.type &&
      !hasJsTypeAnnotation(decl) &&
      inferred !== null &&
      jsOpenObjectType(decl, inferred, lowerer.shapes, lowerer.unions).kind === "dyn") ||
    arms.some((arm) => arm.kind === "record" && jsObjectBindingExpands(lowerer, decl, arm)) ||
    arms.some((arm) => arm.kind === "record" && jsObjectLiteralFilledLater(lowerer, decl, arm)) ||
    (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      decl.initializer !== undefined &&
      ts.isObjectLiteralExpression(decl.initializer) &&
      decl.initializer.properties.nodes.some(
        (property) =>
          ts.isMethodDeclaration(property) ||
          ts.isAccessor(property) ||
          (ts.isPropertyAssignment(property) &&
            (ts.isFunctionExpression(property.initializer) ||
              ts.isArrowFunction(property.initializer))),
      ))
  );
}

/** Whether a JavaScript binding's initializer is a fresh array literal that
 * holds a raw value (jsArrayHoldsRawValue: a jsval or checked-dynamic
 * binding). The array keeps the dynamic value, so the binding does too
 * instead of converting the element to the literal's inferred element type. */
function jsArrayInitializerHoldsStoredDyn(
  lowerer: Lowerer,
  initializer: ts.Expression | undefined,
): boolean {
  if (initializer === undefined) return false;
  let e = initializer;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isArrayLiteralExpression(e) && jsArrayHoldsRawValue(lowerer, e);
}

/** The `var` symbol's function-scoped binding TYPE — the declared type at
 * the binding name, with the JS-source fallbacks every mutable binding
 * takes (an empty-object-literal type is checked-dynamic because tsc
 * admits ANY later assignment to it; an unmappable strict type in a JS
 * file rides the dyn fallback). Null when no static type can hold the
 * binding. */
function varBindingType(lowerer: Lowerer, nameNode: ts.Identifier): IrType | null {
  if (
    ts.isVariableDeclaration(nameNode.parent) &&
    isNativeProxyInitializer(lowerer, nameNode.parent.initializer)
  )
    return DYN;
  // A Reflect member read as a value is a checked-dynamic closure that sees
  // the arity of its call, exactly like Node's own member: `Reflect.get(t,
  // k)` defaults the receiver to the target only when the receiver argument
  // is ABSENT. Narrowing the binding to the lib signature's fixed parameters
  // would pad that omitted optional receiver with undefined, erasing the
  // distinction, so the binding keeps the value the namespace answers.
  if (
    ts.isVariableDeclaration(nameNode.parent) &&
    nameNode.parent.name === nameNode &&
    reflectMemberValueRead(lowerer, nameNode.parent.initializer)
  )
    return DYN;
  if (
    isJsSourceFile(ts.getSourceFileOfNode(nameNode)) &&
    ts.isVariableDeclaration(nameNode.parent) &&
    isNativeBuiltinValueInitializer(lowerer, nameNode.parent.initializer)
  )
    return DYN;
  if (
    ts.isVariableDeclaration(nameNode.parent) &&
    !nameNode.parent.type &&
    isPromisePrototypeRead(lowerer, nameNode.parent.initializer)
  )
    return DYN;
  if (
    ts.isVariableDeclaration(nameNode.parent) &&
    !nameNode.parent.type &&
    (isDataViewPrototypeRead(lowerer, nameNode.parent.initializer) ||
      isCollectionPrototypeRead(lowerer, nameNode.parent.initializer))
  )
    return DYN;
  let type = lowerer.mapTypeOf(lowerer.typeOf(nameNode));
  if (type?.kind === "record" && isJsSourceFile(ts.getSourceFileOfNode(nameNode))) {
    const shape = lowerer.shapes.get(type.shapeId);
    if (shape && shape.fields.length === 0 && !shape.indexValue && !shape.tuple) type = DYN;
  }
  if (!type) type = dynFallbackType(lowerer, nameNode, lowerer.typeOf(nameNode));
  if (ts.isVariableDeclaration(nameNode.parent) && nameNode.parent.name === nameNode) {
    type = staticImportNamespaceType(lowerer, nameNode.parent.initializer) ?? type;
  }
  // `var c = void 0` / `var v: undefined`: the unit-only union, as for a
  // `let` binding of the same type (lowerVarDecl). Its undefined arm is the
  // hoisted value and the initializer's value.
  if (
    type?.kind === "void" &&
    isUnitOnlyTsType(lowerer.typeOf(nameNode), lowerer.typeParamResolver)
  )
    type = unitOnlyUnion(lowerer.unions);
  if (!type || type.kind === "void") return null;
  // A JavaScript `var` holds whatever its writes store, as a `let` does:
  // the checker types it by its initializer and checks no later write
  // (`var fraction = 0;`, later `fraction = match[7].slice(0, 3)`), and an
  // object it holds may gain members (`mark.snippet = snippet(mark)`).
  if (
    type.kind !== "dyn" &&
    ts.isVariableDeclaration(nameNode.parent) &&
    nameNode.parent.name === nameNode &&
    isJsSourceFile(ts.getSourceFileOfNode(nameNode)) &&
    (jsBindingHasOpenWrites(lowerer, nameNode.parent) ||
      jsDeclarationExpandsObject(lowerer, nameNode.parent, type) ||
      (!hasJsTypeAnnotation(nameNode.parent) &&
        jsArrayInitializerHoldsStoredDyn(lowerer, nameNode.parent.initializer)))
  )
    return DYN;
  // A binding readable before its first store holds undefined until then.
  const settled = lowerer.runtimeOptionalBindingType(nameNode, type);
  return settled.kind === "dyn" ? (jsVarWriteType(lowerer, nameNode) ?? settled) : settled;
}

/** The static type of an unannotated JavaScript `var` that every read sees
 * stored (storedBeforeReadVars) and whose every write stores an array or a
 * typed array: the union of the written sequence types, which is what the
 * binding holds (`var P, S; if (typed) P = new Int32Array(...); else P =
 * list.slice()`). Element reads, element writes and `length` then dispatch
 * on the arm the value holds instead of taking every one through the
 * checked-dynamic representation. Null when any write could store something
 * else, since the union must hold every stored value: a write the union
 * does not model (a compound assignment, an increment, a destructuring
 * assignment, a `for`-`in`/`of` target, of the binding or of an element),
 * or an element that the binding's own element writes and
 * `push`/`unshift`/`splice`/`fill` calls store and an arm cannot hold. */
function jsVarWriteType(lowerer: Lowerer, nameNode: ts.Identifier): IrType | null {
  const decl = nameNode.parent;
  if (
    !ts.isVariableDeclaration(decl) ||
    decl.name !== nameNode ||
    decl.initializer !== undefined ||
    decl.type !== undefined ||
    !isVarDeclared(decl) ||
    !isJsSourceFile(ts.getSourceFileOfNode(decl))
  )
    return null;
  const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
  // A read that can run before the first store sees undefined, which a
  // sequence union cannot hold.
  if (symbol === undefined || !lowerer.storedBeforeReadVars.has(symbol)) return null;
  // Every declaration is a bare `var` name (a function declaration or an
  // expando assignment of the same symbol stores a value no write shows).
  if (
    !(symbol.declarations ?? []).every(
      (d) =>
        ts.isVariableDeclaration(d) &&
        ts.isIdentifier(d.name) &&
        d.initializer === undefined &&
        d.type === undefined &&
        !(d.parent !== undefined && storesByLoop(d.parent)),
    )
  )
    return null;
  let scope: ts.Node = decl;
  for (let p: ts.Node | undefined = decl.parent; p !== undefined; p = p.parent)
    if (ts.isSourceFile(p) || (ts.isFunctionLike(p) && p.body !== undefined)) {
      scope = p;
      break;
    }
  // Probing a JavaScript write never fails the build: a type the mapper
  // refuses is a write the union cannot model.
  const mapped = (node: ts.Expression): IrType | null => {
    try {
      return lowerer.mapTypeOf(lowerer.typeOf(node));
    } catch (e) {
      if (e instanceof PoisonError) return null;
      throw e;
    }
  };
  const arms: IrType[] = [];
  /** The values element writes and mutating calls store through the
   * binding (null for a call that stores none). */
  const elements: { value: ts.Expression | null; method: string | null }[] = [];
  let valid = true;
  // A use only a single storage answers: a union of sequences lowers its
  // element reads and writes by a numeric index and its `length` read, and
  // not its methods, other properties or `for`-`in` keys.
  let singleStorageUse = false;
  const addArms = (written: IrType | null): void => {
    const list =
      written?.kind === "union"
        ? (lowerer.unions.get(written.unionId)?.arms ?? [])
        : written === null
          ? []
          : [written];
    if (list.length === 0 || !list.every((arm) => arm.kind === "array" || arm.kind === "bytes")) {
      valid = false;
      return;
    }
    for (const arm of list) if (!arms.some((other) => typeEquals(other, arm))) arms.push(arm);
  };
  const outermost = (node: ts.Node): ts.Node => {
    let n = node;
    while (ts.isParenthesizedExpression(n.parent) && n.parent.expression === n) n = n.parent;
    return n;
  };
  ts.walkPreorder(scope, (node) => {
    if (!valid) return "stop";
    if (!ts.isIdentifier(node) || node.text !== nameNode.text) return undefined;
    if (ts.isVariableDeclaration(node.parent) && node.parent.name === node) return undefined;
    // A shorthand property's name (`({ P } = o)`) refers to the binding
    // through the shorthand-value symbol.
    const shorthand = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node;
    const referenced = shorthand
      ? lowerer.checker.getShorthandAssignmentValueSymbol(node.parent)
      : lowerer.checker.getSymbolAtLocation(node);
    if (referenced !== symbol) return undefined;
    const target = outermost(node);
    const parent = target.parent;
    if (parent === undefined) return undefined;
    if (jsDestructuringTarget(target) || storesByLoop(target) || updatesInPlace(target)) {
      valid = false;
      return undefined;
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === target &&
      ts.isAssignmentOperator(parent.operatorToken.kind)
    ) {
      // A compound assignment reads the value it rewrites; a narrowing
      // store the union does not model leaves the binding dynamic.
      if (parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken) valid = false;
      else addArms(mapped(parent.right));
      return undefined;
    }
    if (ts.isForInStatement(parent) && parent.expression === target) singleStorageUse = true;
    // `P[i] = v`: a store into the value's own elements. A compound or
    // increment store, a destructuring store and a loop head's store are
    // left to the dynamic representation, which performs every one.
    if (ts.isElementAccessExpression(parent) && parent.expression === target) {
      if (mapped(parent.argumentExpression)?.kind !== "f64") singleStorageUse = true;
      const access = outermost(parent);
      const user = access.parent;
      if (jsDestructuringTarget(access) || storesByLoop(access) || updatesInPlace(access))
        valid = false;
      else if (
        user !== undefined &&
        ts.isBinaryExpression(user) &&
        user.left === access &&
        ts.isAssignmentOperator(user.operatorToken.kind)
      ) {
        if (user.operatorToken.kind === ts.SyntaxKind.EqualsToken)
          elements.push({ value: user.right, method: null });
        else valid = false;
      }
      return undefined;
    }
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === target &&
      (parent.name.text !== "length" || jsWriteTarget(outermost(parent)))
    )
      singleStorageUse = true;
    // `P.push(v)` and the other calls that store their arguments.
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === target &&
      STORING_SEQUENCE_METHODS.has(parent.name.text)
    ) {
      const call = outermost(parent).parent;
      if (
        call !== undefined &&
        ts.isCallExpression(call) &&
        outermost(call.expression) === outermost(parent)
      ) {
        const method = parent.name.text;
        const args = call.arguments.nodes;
        const stored =
          method === "fill" ? args.slice(0, 1) : method === "splice" ? args.slice(2) : args;
        for (const value of stored) {
          if (ts.isSpreadElement(value)) valid = false;
          else elements.push({ value, method });
        }
        if (stored.length === 0) elements.push({ value: null, method });
      }
    }
    return undefined;
  });
  if (!valid || arms.length === 0 || (arms.length > 1 && singleStorageUse)) return null;
  for (const { value, method } of elements) {
    const written = value === null ? null : mapped(value);
    for (const arm of arms) {
      // A typed array converts what it stores to a number, and has no
      // `push`, `unshift` or `splice` (Node's TypeError is the dynamic tier's).
      if (arm.kind === "bytes") {
        if (method !== null && method !== "fill") return null;
        if (value !== null && written?.kind !== "f64") return null;
        continue;
      }
      if (arm.kind !== "array") return null;
      if (value === null || arm.elem.kind === "dyn") continue;
      if (written === null || !typeEquals(written, arm.elem)) return null;
    }
  }
  return arms.length === 1 ? arms[0]! : { kind: "union", unionId: lowerer.unions.intern(arms) };
}

/** Array and typed-array methods that store their arguments as elements. */
const STORING_SEQUENCE_METHODS: ReadonlySet<string> = new Set([
  "push",
  "unshift",
  "splice",
  "fill",
]);

/** `node` is a target of a destructuring assignment (`[a, node] = xs`,
 * `({ k: node } = o)`, `[node = d] = xs`, `for ([node] of pairs)`). */
function jsDestructuringTarget(node: ts.Node): boolean {
  let n: ts.Node = node;
  let nested = false;
  for (;;) {
    const p = n.parent;
    if (p === undefined) return false;
    if (ts.isParenthesizedExpression(p)) {
      n = p;
      continue;
    }
    if (
      ts.isArrayLiteralExpression(p) ||
      ts.isObjectLiteralExpression(p) ||
      ts.isShorthandPropertyAssignment(p) ||
      ts.isSpreadElement(p) ||
      ts.isSpreadAssignment(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === n)
    ) {
      nested = true;
      n = p;
      continue;
    }
    const assigns =
      ts.isBinaryExpression(p) &&
      p.left === n &&
      p.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    // A default (`[node = d]`, `{ k: node = d }`) stands where an element does.
    const element = p.parent;
    if (
      assigns &&
      element !== undefined &&
      (ts.isArrayLiteralExpression(element) ||
        (ts.isPropertyAssignment(element) && element.initializer === p))
    ) {
      n = p;
      continue;
    }
    if (!nested) return false;
    return assigns || storesByLoop(n);
  }
}

/** `node` is stored by an assignment of any kind, an increment, a
 * destructuring assignment or a `for`-`in`/`of` head. */
function jsWriteTarget(node: ts.Node): boolean {
  const p = node.parent;
  return (
    (p !== undefined &&
      ts.isBinaryExpression(p) &&
      p.left === node &&
      ts.isAssignmentOperator(p.operatorToken.kind)) ||
    updatesInPlace(node) ||
    storesByLoop(node) ||
    jsDestructuringTarget(node)
  );
}

/** `node` is the target a `for`-`in` or `for`-`of` head stores (`for (node of xs)`). */
function storesByLoop(node: ts.Node): boolean {
  const p = node.parent;
  return (
    p !== undefined && (ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === node
  );
}

/** `node++`, `--node` and the like. */
function updatesInPlace(node: ts.Node): boolean {
  const p = node.parent;
  return (
    p !== undefined &&
    (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
    (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
  );
}

/** `var` declarations hoist to their FUNCTION: the binding exists across
 * the whole enclosing function body regardless of block position, and
 * every same-name `var` in that function is the SAME binding (tsc merges
 * the declarations into one symbol, so symbol-keyed resolution gets the
 * merge automatically). This mints the one function-scoped slot on first
 * encounter: an IrLocal registered in the function's ROOT scope frame
 * (never popped by block exits) whose `varDecl` is PUSHED into the
 * function-root statement list at the current position — everything
 * already lowered never referenced the symbol (resolution would have
 * found it), so the position is observationally function entry. Types
 * with an undefined arm initialize to the interned undefined (JS's
 * hoisted value — reads before the first assignment are `undefined`, and
 * tsc's flow analysis rejects such reads for every OTHER type); the rest
 * start empty, their pre-assignment reads impossible by that analysis.
 * A `var` merging with a PARAMETER of the same name (one symbol in JS
 * and in tsc's binder) resolves to the parameter's slot — `var x = 2`
 * simply overwrites the argument, exactly Node. The source declaration
 * lowers to a plain `assign` (see lowerVarDecl), so a declaration inside
 * a loop re-ASSIGNS the one binding per pass and never resets it — the
 * classic capture semantics fall out: closures made in a loop share the
 * single boxed binding, where `let` gets a fresh box per iteration. */
function hoistVarBinding(
  lowerer: Lowerer,
  symbol: ts.Symbol,
  nameNode: ts.Identifier,
  valueType?: IrType,
): IrLocal {
  const existing = lowerer.ctx.hoistedVars.get(symbol);
  if (existing) return existing;
  // The parameter merge: the symbol already binds a function-root local.
  const bound = lowerer.bindingIn(lowerer.ctx, symbol);
  if (bound) {
    lowerer.ctx.hoistedVars.set(symbol, bound);
    return bound;
  }
  let type = varBindingType(lowerer, nameNode);
  // The first value stored is checked-dynamic: an unannotated JavaScript
  // primitive slot keeps it (the checker's inferred type is not a promise
  // about the value), and an existing checked-dynamic object keeps its
  // identity (jsBindingKeepsCheckedObject). A checked-dynamic slot holds
  // undefined natively, so no runtime-optional widening applies.
  const keepsChecked =
    valueType?.kind === "dyn" &&
    type !== null &&
    ((unannotatedJsBinding(nameNode) && jsInferredSlotKeepsDynamic(lowerer, type)) ||
      jsBindingKeepsCheckedObject(lowerer, nameNode, type));
  if (keepsChecked) {
    type = DYN;
    // Reads answer the stored value instead of narrowing it to the
    // checker's inferred type (isJsWidenedBinding in identifiers.ts).
    lowerer.jsWidenedBindings.add(symbol);
    lowerer.runtimeOptionalBindingTypes.set(symbol, DYN);
  }
  if (!type) lowerer.badType(nameNode, lowerer.typeOf(nameNode));
  const root = lowerer.activeStmtLists.find((e) => e.ctx === lowerer.ctx);
  if (!root)
    throw new InternalCompilerError("lowerer bug: var hoisting with no open statement list");
  const name = nameNode.text;
  const count = lowerer.ctx.localCounters.get(name) ?? 0;
  lowerer.ctx.localCounters.set(name, count + 1);
  const local: IrLocal = {
    id: `${name}.${count}`,
    name,
    type,
    mutable: true,
    source: bindingSource(nameNode),
  };
  lowerer.ctx.locals.push(local);
  lowerer.ctx.scopes[0]!.set(symbol, local);
  if (!keepsChecked) noteEarlyReadVar(lowerer, symbol, local);
  // A checked-dynamic slot holds the dyn undefined (a NULL dyn is a
  // trap); everything else rides unassignedSlotInit (interned union arm,

  const wrapped =
    type.kind === "dyn"
      ? dynUndefinedExpr(locOf(nameNode))
      : lowerer.unassignedSlotInit(type, locOf(nameNode));
  root.out.push({ kind: "varDecl", localId: local.id, init: wrapped, loc: locOf(nameNode) });
  lowerer.ctx.hoistedVars.set(symbol, local);
  return local;
}

/** Whether a JavaScript `var` declaration may keep an existing
 * checked-dynamic value: the declaration is unannotated, the static type is
 * a record or array, and the initializer may answer an existing value
 * (`jsBindingKeepsCheckedObject`; lowerJsVarFromExisting lowers the
 * initializer first for exactly those forms). Such a slot is
 * checked-dynamic even though the static type is narrower, and only the
 * lowered initializer could say so, so a slot declared before it takes the
 * checked-dynamic form up front. Fresh construction keeps the declared
 * type. */
function varInitMayKeepChecked(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  type: IrType,
): boolean {
  if (decl.initializer === undefined) return false;
  const nameNode = ts.isIdentifier(decl.name) ? decl.name : null;
  if (nameNode === null || !jsBindingKeepsCheckedObject(lowerer, nameNode, type)) return false;
  let node: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node))
    node = node.expression;
  const holdsChecked =
    (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) &&
    jsHoldsDynObject(lowerer, node);
  return holdsChecked || existingValueForm(node);
}

/** The forward twin of hoistVarBinding, entered from resolution failure: a
 * reference to a `var` whose declaration statement has not lowered yet —
 * a read/write lexically above the declaration in the same function
 * (legal under tsc exactly when the type carries `undefined`), or a
 * nested function created above it that captures the binding. JS gives
 * such reads `undefined`, never a TDZ error, so the hoisted slot must
 * hold `undefined` from function entry — which is only honest for
 * undefined-armed union types (the interned arm) and checked-dynamic
 * bindings (the dyn undefined). A narrower type starts the slot EMPTY
 * (no bit pattern for `undefined`) when var-hoisting proved every read of
 * the binding runs after its first store: the forward reference can only
 * observe the assigned value, exactly as its own declaration's hoisting
 * relies on. A declaration that may keep an existing checked-dynamic value
 * takes that checked-dynamic slot instead (varInitMayKeepChecked), since
 * only the lowered initializer could have said so. Anything else returns
 * false and the reference lands on the named fence in
 * rejectUnresolvedSymbol. */
export function predeclareForwardVar(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  // Module-scope vars already have their global storage.
  if (lowerer.globalsBySymbol.has(symbol)) return false;
  const decl = symbol.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !isVarDeclared(decl)) return false;
  const nameNode = ts.isIdentifier(decl.name) ? decl.name : null;
  if (!nameNode) {
    // Pattern-declared vars forward-hoist per bound NAME; find this
    // symbol's own identifier inside the pattern.
    return false;
  }
  // The owning function: the innermost OPEN statement list containing an
  // ancestor of the declaration (statement lists never cross function
  // boundaries, so its ctx is the var's function).
  const ancestors = new Set<ts.Node>();
  for (let n: ts.Node | undefined = decl; n !== undefined; n = n.parent) ancestors.add(n);
  let owner: (typeof lowerer.activeStmtLists)[number] | null = null;
  for (let i = lowerer.activeStmtLists.length - 1; i >= 0 && owner === null; i--) {
    const entry = lowerer.activeStmtLists[i]!;
    if (entry.stmts.some((s) => ancestors.has(s))) owner = entry;
  }
  if (!owner) return false;
  const ctx = owner.ctx;
  if (ctx.hoistedVars.has(symbol)) return false; // would have resolved
  // Only a slot that can hold `undefined` can carry pre-initialization
  // reads: an undefined-armed union or a native checked-value binding. A
  // narrow type predeclares too when every read of the binding runs after
  // its first store — the slot then starts empty, unobservable there.
  let type = varBindingType(lowerer, nameNode);
  if (!type) return false;
  let wrapped =
    type.kind === "dyn"
      ? dynUndefinedExpr(locOf(decl))
      : lowerer.unassignedSlotInit(type, locOf(decl));
  if (!wrapped) {
    if (!lowerer.forwardStoredVars.has(symbol)) return false;
    // A declaration that may keep an existing checked-dynamic value takes a
    // checked-dynamic slot wherever it is declared; the static type alone
    // would convert the value into a copy.
    if (varInitMayKeepChecked(lowerer, decl, type)) {
      type = DYN;
      wrapped = dynUndefinedExpr(locOf(decl));
    }
  }
  const root = lowerer.activeStmtLists.find((e) => e.ctx === ctx)!;
  const name = nameNode.text;
  const count = ctx.localCounters.get(name) ?? 0;
  ctx.localCounters.set(name, count + 1);
  const local: IrLocal = {
    id: `${name}.${count}`,
    name,
    type,
    mutable: true,
    source: bindingSource(decl.name),
  };
  ctx.locals.push(local);
  ctx.scopes[0]!.set(symbol, local);
  noteEarlyReadVar(lowerer, symbol, local);
  root.out.push({ kind: "varDecl", localId: local.id, init: wrapped, loc: locOf(decl) });
  ctx.hoistedVars.set(symbol, local);
  return true;
}

/** A `var`, or a `let` declared without an initializer, readable before its
 * first store (the runtime-optional analysis widened it): reads keep the
 * undefined-armed value. */
function noteEarlyReadVar(lowerer: Lowerer, symbol: ts.Symbol, local: IrLocal): void {
  if (!lowerer.earlyReadVars.has(symbol)) return;
  const root = lowerer.runtimeOptionalRootOf(local);
  lowerer.runtimeOptionalLocals.add(root);
  lowerer.runtimeOptionalStorageLocals.add(root);
}

/** Records the symbols a poisoned DECLARATION statement would have bound
 * (identifier and pattern names alike, for-initializers included) so
 * later references report the SC2004 cascade. Registered bindings win:
 * lowerVarDecl's salvage path declares the local when it can, and
 * resolution checks locals/globals before the fallthroughs consult
 * blockedBindings. */
export function noteBlockedBindings(
  lowerer: Lowerer,
  stmt: ts.Statement,
  diags: readonly ScrDiagnostic[] = [],
): void {
  let list: ts.VariableDeclarationList | null = null;
  if (ts.isVariableStatement(stmt)) list = stmt.declarationList;
  else if (
    (ts.isForStatement(stmt) || ts.isForOfStatement(stmt) || ts.isForInStatement(stmt)) &&
    stmt.initializer !== undefined &&
    ts.isVariableDeclarationList(stmt.initializer)
  ) {
    list = stmt.initializer;
  }
  if (!list) return;
  // Localized failure (report-only): the bindings form one failure group,
  // the statement, whose diagnostics are the group's.
  const group = statementGroupKey(stmt);
  let bound = false;
  for (const decl of list.declarations.nodes) {
    for (const nameNode of boundIdentifiersOf(decl.name)) {
      const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
      if (!symbol) continue;
      lowerer.blockedBindings.add(symbol);
      if (!lowerer.rejectedGroups.has(symbol)) lowerer.rejectedGroups.set(symbol, group);
      bound = true;
    }
  }
  if (bound) for (const d of diags) d.rejects ??= group;
}

/** True when a reference/assignment fell through resolution because the
 * binding's DECLARATION never compiled: a poisoned declaration statement
 * (blockedBindings) or a deferred-diagnostic declaration (a blocked
 * signature/class/global — deferred now, flushed earlier this pass, or
 * flushed by the emit pass). */
export function isBlockedBinding(lowerer: Lowerer, symbol: ts.Symbol | null): boolean {
  if (!symbol) return false;
  const blocked =
    lowerer.blockedBindings.has(symbol) ||
    lowerer.deferredDiags.has(symbol) ||
    lowerer.flushedSymbols.has(symbol) ||
    lowerer.alreadyFlushed.has(symbol);
  if (blocked) lowerer.touchRejected(symbol);
  return blocked;
}

/** Lowers a statement in a fresh lexical scope (if/while/for bodies). */
export function lowerScopedBlock(lowerer: Lowerer, stmt: ts.Statement): IrStmt[] {
  lowerer.scopes.push(new Map());
  try {
    return withRuntimeOptionalScope(lowerer, () =>
      ts.isBlock(stmt) ? lowerer.lowerStmts(stmt.statements.nodes) : lowerer.lowerStmts([stmt]),
    );
  } finally {
    lowerer.scopes.pop();
  }
}

function withRuntimeOptionalScope<T>(lowerer: Lowerer, lower: () => T): T {
  lowerer.runtimeOptionalLocals.beginScope();
  try {
    return lower();
  } finally {
    // A guard inside one branch or loop body proves presence only for
    // its remaining statements. Keep assignments that reactivated a
    // slot, and restore every absence possibility from the outer scope.
    lowerer.runtimeOptionalLocals.endScope();
  }
}

/** `lbl: stmt` — labeled statements. A label chain collapses to one name
 * list (`a: b: while ...` — both names target the same loop, JS-exact).
 * Loops and switches take the labels DIRECTLY (a labeled continue needs
 * the loop's own continue point — the condition/update — and a labeled
 * switch-break its end): pendingLabels hands them to the construct's own
 * lowering, which consumes them before lowering anything nested (so an
 * inner loop can never steal them). Every other labeled statement wraps
 * in a labeled BLOCK — `break lbl` exits it (the only jump tsc allows to
 * target a non-loop label), and a label nothing jumps to is just the
 * statement itself. Loop shapes whose lowering is a label-free desugar
 * (container/matchAll/stdin for-ofs, union switches) DROP the labels
 * after consuming them: an unused label costs nothing, and a labeled
 * jump naming one fences by name at the jump site instead of compiling
 * against the wrong target. */
function lowerLabeled(lowerer: Lowerer, stmt: ts.LabeledStatement): IrStmt | IrStmt[] | null {
  const labels: string[] = [];
  let inner: ts.Statement = stmt;
  while (ts.isLabeledStatement(inner)) {
    labels.push(inner.label.text);
    inner = inner.statement;
  }
  if (
    ts.isWhileStatement(inner) ||
    ts.isDoStatement(inner) ||
    ts.isForStatement(inner) ||
    ts.isForOfStatement(inner) ||
    ts.isForInStatement(inner) ||
    ts.isSwitchStatement(inner)
  ) {
    lowerer.pendingLabels = labels;
    try {
      return lowerer.lowerStmt(inner);
    } finally {
      // Defensive: a path that never consumed them must not leak labels
      // into whatever lowers next.
      lowerer.pendingLabels = null;
    }
  }
  const body = lowerer.inCtl("block", () => lowerer.lowerScopedBlock(inner), labels);
  return { kind: "block", body, labels, loc: locOf(stmt) };
}

// Value kinds a `throw` converts to a checked-dynamic value, so the catch
// binding sees the thrown object rather than a type-erased reference.
const THROWN_AS_DYN: ReadonlySet<IrType["kind"]> = new Set([
  "array",
  "union",
  "map",
  "set",
  "bytes",
  "func",
  "regex",
  "date",
  "promise",
]);

/** A `return` at the top level of a CommonJS module (preflight admits it
 * there only): it ends the module's evaluation, and its value is
 * evaluated and discarded, as Node's module wrapper does. Bindings
 * declared after it stay uninitialized when it is taken, which only code
 * that exists by then can observe: a function created before the return,
 * or a hoisted function declaration. A module whose such functions read a
 * later binding, or that assigns exports after the return, keeps a
 * refusal. Null for a return inside a function. */
function lowerModuleLevelReturn(lowerer: Lowerer, stmt: ts.ReturnStatement): IrStmt | null {
  let top: ts.Node = stmt;
  while (top.parent !== undefined && !ts.isSourceFile(top.parent)) {
    if (ts.isFunctionLike(top.parent) || ts.isClassStaticBlockDeclaration(top.parent)) return null;
    top = top.parent;
  }
  const sf = top.parent;
  if (sf === undefined || !ts.isSourceFile(sf)) return null;
  const stmts = sf.statements.nodes;
  const index = stmts.indexOf(top as ts.Statement);
  const later = stmts.slice(index + 1);
  if (later.some((s) => cjsExportAssignmentOf(s) !== null)) {
    lowerer.unsupported(
      "SC1090",
      stmt,
      "a top-level return in a CommonJS module that assigns exports after it",
    );
  }
  const laterBindings = laterModuleBindings(lowerer, later);
  if (laterBindings.size > 0) {
    // Functions that exist when the return is taken: every function in the
    // statements up to the return, and the hoisted declarations after it.
    const reachable = [
      ...stmts.slice(0, index + 1),
      ...later.filter((s) => ts.isFunctionDeclaration(s)),
    ];
    const read = reachable
      .map((s) => functionReadOf(lowerer, s, laterBindings, ts.isFunctionDeclaration(s)))
      .find((r) => r !== null);
    if (read) {
      lowerer.unsupported(
        "SC1090",
        read,
        `reading '${read.text}', declared after a top-level CommonJS return, from a function that can run once the return is taken`,
      );
    }
  }
  const loc = locOf(stmt);
  const ret: IrStmt = { kind: "return", value: null, loc };
  // A module whose whole export is chosen at run time records what
  // module.exports holds here: a top-level return ends the module, so an
  // ESM default import binds this value.
  const snapshot = lowerer.cjsRuntimeExportSnapshotOf(sf);
  const exportSlot = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
  const store: IrStmt[] = [
    ...(snapshot !== null && exportSlot !== null
      ? [
          {
            kind: "assign" as const,
            localId: snapshot.id,
            value: { kind: "varRef" as const, localId: exportSlot.id, type: DYN, loc },
            loc,
          },
        ]
      : []),
  ];
  if (!stmt.expression)
    return store.length === 0 ? ret : { kind: "block", body: [...store, ret], loc };
  return {
    kind: "block",
    body: [{ kind: "exprStmt", expr: lowerer.lowerExpr(stmt.expression), loc }, ...store, ret],
    loc,
  };
}

/** The module-scope bindings `stmts` declare: variables and classes, with
 * `var` declarations in nested blocks. Bindings inside functions are not
 * module-scope and are skipped. */
function laterModuleBindings(lowerer: Lowerer, stmts: readonly ts.Statement[]): Set<ts.Symbol> {
  const bindings = new Set<ts.Symbol>();
  const addName = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      const symbol = lowerer.checker.getSymbolAtLocation(name);
      if (symbol) bindings.add(symbol);
      return;
    }
    for (const element of name.elements.nodes) {
      if (ts.isBindingElement(element) && element.name) addName(element.name);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)) return;
    if (ts.isVariableDeclaration(node)) addName(node.name);
    if (ts.isClassDeclaration(node) && node.name) addName(node.name);
    ts.forEachChild(node, visit);
  };
  for (const stmt of stmts) visit(stmt);
  return bindings;
}

/** The first identifier inside a function or class in `node` (anywhere in
 * `node` when `inFunction`) that reads one of `bindings`, or null. */
function functionReadOf(
  lowerer: Lowerer,
  node: ts.Node,
  bindings: ReadonlySet<ts.Symbol>,
  inFunction: boolean,
): ts.Identifier | null {
  if (inFunction && ts.isIdentifier(node)) {
    const symbol = lowerer.resolveValueSymbol(node);
    return symbol && bindings.has(symbol) ? node : null;
  }
  // Class bodies count as functions: field initializers run per instance.
  const nested =
    inFunction ||
    ts.isFunctionLike(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node);
  return (
    ts.forEachChild(
      node,
      (child) => functionReadOf(lowerer, child, bindings, nested) ?? undefined,
    ) ?? null
  );
}

/** `ret` with a constructor's publishing epilogue run where the return
 * completes: after the operand evaluates (a constructor returns void, so a
 * valued operand only runs for its effects) and before the return hands
 * control to any `finally` block. */
function withConstructorEpilogue(ret: IrStmt, epilogue: IrStmt[], loc: SrcLoc): IrStmt {
  const body = ret.kind === "block" ? [...ret.body] : [ret];
  const last = body.at(-1);
  if (last?.kind !== "return") return { kind: "block", body: [...body, ...epilogue], loc };
  const before = body.slice(0, -1);
  if (last.value === null) return { kind: "block", body: [...before, ...epilogue, last], loc };
  return {
    kind: "block",
    body: [
      ...before,
      { kind: "exprStmt", expr: last.value, loc },
      ...epilogue,
      { kind: "return", value: null, loc },
    ],
    loc,
  };
}

export function lowerStmt(lowerer: Lowerer, stmt: ts.Statement): IrStmt | IrStmt[] | null {
  if (ownPrototypeResetStatement(lowerer, stmt))
    return { kind: "block", body: [], loc: locOf(stmt) };
  if (ts.isClassDeclaration(stmt) && isIslandSubclassDecl(stmt))
    return lowerIslandSubclass(lowerer, stmt);
  if (ts.isClassDeclaration(stmt)) {
    if (!stmt.name) lowerer.unsupported("SC1090", stmt, "anonymous local class declarations");
    const info = lowerer.lowerClassExpressionInfo(stmt);
    // An earlier hoisted function captured the class: its TDZ box exists.
    const symbol = lowerer.checker.getSymbolAtLocation(stmt.name);
    const pre = symbol ? lowerer.ctx.tdzPredeclared.get(symbol) : undefined;
    if (pre) {
      const value = lowerer.coerceToExpected(lowerer.lowerClassExpression(stmt), DYN);
      lowerer.ctx.tdzPredeclared.delete(symbol!);
      return { kind: "assign", localId: pre.id, value, initializes: true, loc: locOf(stmt) };
    }
    const type: IrType = { kind: "classval", className: info.def.name };
    const local = lowerer.declareLocal(stmt.name, stmt.name.text, type, true);
    // Static members of a function-local class run while the class value is
    // built and may read the class by name: the class value assigns the
    // binding before them.
    if (info.localClass && (info.runtimeStatics || info.runtimePrototypeMembers))
      return [
        { kind: "varDecl", localId: local.id, init: null, loc: locOf(stmt) },
        { kind: "exprStmt", expr: lowerer.lowerClassExpression(stmt, local), loc: locOf(stmt) },
      ];
    const init = lowerer.lowerClassExpression(stmt);
    return { kind: "varDecl", localId: local.id, init, loc: locOf(stmt) };
  }
  if (ts.isVariableStatement(stmt)) {
    // `declare const` — ambient: no storage, no init (collectGlobals
    // skipped it; reads throw Node's ReferenceError at the access).
    const first = stmt.declarationList.declarations.nodes[0];
    if (first && ts.getCombinedModifierFlags(first) & ts.ModifierFlags.Ambient) return null;
    return lowerer.lowerVarStatement(stmt);
  }
  if (ts.isExpressionStatement(stmt)) {
    // A package-installed prototype member lowered to a static class
    // method (prototype-augmentation.ts): the class carries it now, so the
    // runtime installation would only add the same function twice.
    const call = withoutParentheses(stmt.expression);
    if (ts.isCallExpression(call) && lowerer.installedPrototypeDefines.has(call))
      return { kind: "block", body: [], loc: locOf(stmt) };
    return lowerer.lowerExprStatement(stmt.expression);
  }
  // `export default <expr>` (top-level only — preflight admitted it):
  // the assignment of the module's pre-registered `default` global.
  if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
    return lowerer.lowerDefaultExport(stmt);
  }
  if (ts.isIfStatement(stmt)) {
    // `if (super(), test)`: the super call runs as a statement, then the
    // test decides.
    const lead = superConditionLead(stmt.expression);
    const leading = lead ? lowerer.lowerExprStatement(lead.left) : null;
    const test = lead ? lead.right : stmt.expression;
    // A feature test that guards a polyfill of a built-in member Node 24
    // has (`if (!Array.prototype.at) { Array.prototype.at = … }`) has one
    // answer, and neither the test nor the polyfill lowers
    // (builtin-member-writes.ts); a test with an operand that runs for its
    // effects still lowers. An arm that declares a hoisted binding has to
    // lower for it, so its guard is not decided here.
    const polyfill = builtinPolyfillGuard(
      lowerer,
      test,
      stmt.thenStatement,
      stmt.elseStatement,
      declaresHoistedBinding,
    );
    const lowerTest = (): IrExpr =>
      polyfill === null || !polyfill.pure
        ? lowerer.lowerCondition(test)
        : { kind: "boolLit", value: polyfill.value, type: BOOL, loc: locOf(test) };
    // A global-detection condition (static-typeof.ts) folds; its untaken
    // arm is code Node never runs and does not lower, unless it declares a
    // hoisted binding.
    const detected = polyfill?.value ?? staticCondition(lowerer, test);
    // Nor does the untaken arm of a constant condition
    // (constant-conditions.ts): the statement is its taken arm, after the
    // test when the test can throw (a `const` read before its declaration).
    const constant = detected === null ? constantCondition(lowerer, test) : null;
    const decided = detected ?? constant;
    if (decided !== null) {
      const taken = decided ? stmt.thenStatement : stmt.elseStatement;
      const untaken = decided ? stmt.elseStatement : stmt.thenStatement;
      if (untaken === undefined || !declaresHoistedBinding(untaken)) {
        // A condition that is pure as well as constant (pureConstantCondition)
        // runs nothing: lowering it would only rebuild the literal it already
        // answers, so it is decided before the test lowers.
        const pure = constant !== null && pureConstantCondition(lowerer, test);
        const cond: IrExpr = pure
          ? { kind: "boolLit", value: decided, type: BOOL, loc: locOf(test) }
          : lowerTest();
        const arm = taken === undefined ? [] : lowerer.lowerScopedBlock(taken);
        const folded: IrStmt =
          constant !== null
            ? {
                kind: "block",
                body: conditionRunsNothing(lowerer, test, cond)
                  ? arm
                  : [{ kind: "exprStmt", expr: cond, loc: locOf(test) }, ...arm],
                loc: locOf(stmt),
              }
            : decided
              ? { kind: "if", cond, then: arm, else_: null, loc: locOf(stmt) }
              : { kind: "if", cond, then: [], else_: arm, loc: locOf(stmt) };
        return leading ? { kind: "block", body: [leading, folded], loc: locOf(stmt) } : folded;
      }
    }
    const cond = lowerTest();
    // Aliased-typeof narrows (ms's `var type = typeof val` guard): the
    // then-branch lowers under what a TRUE condition proves, the
    // else-branch under a FALSE one — the var/let alias narrowing the
    // checker only performs for consts (aliasTypeofNarrows).
    const then = lowerer.narrowingAliases(aliasTypeofNarrows(lowerer, test, true), () =>
      withRuntimeOptionalNarrowed(lowerer, runtimeOptionalTrueIds(lowerer, test), () =>
        lowerer.lowerScopedBlock(stmt.thenStatement),
      ),
    );
    const else_ = stmt.elseStatement
      ? lowerer.narrowingAliases(aliasTypeofNarrows(lowerer, test, false), () =>
          withRuntimeOptionalNarrowed(lowerer, runtimeOptionalGuardIds(lowerer, test, false), () =>
            lowerer.lowerScopedBlock(stmt.elseStatement!),
          ),
        )
      : null;
    for (const local of falsyExitRuntimeOptionalLocals(lowerer, stmt)) {
      lowerer.runtimeOptionalLocals.delete(lowerer.runtimeOptionalRootOf(local));
    }
    const lowered: IrStmt = { kind: "if", cond, then, else_, loc: locOf(stmt) };
    return leading ? { kind: "block", body: [leading, lowered], loc: locOf(stmt) } : lowered;
  }
  if (ts.isWhileStatement(stmt)) {
    const labels = lowerer.takeLabels();
    const cond = lowerer.lowerCondition(stmt.expression);
    const body = lowerer.inCtl(
      "loop",
      () =>
        withRuntimeOptionalNarrowed(lowerer, runtimeOptionalTrueIds(lowerer, stmt.expression), () =>
          lowerer.lowerScopedBlock(stmt.statement),
        ),
      labels,
    );
    return { kind: "while", cond, body, ...(labels && { labels }), loc: locOf(stmt) };
  }
  if (ts.isDoStatement(stmt)) {
    // Source order: body first, then the condition.
    const labels = lowerer.takeLabels();
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    const cond = lowerer.lowerCondition(stmt.expression);
    return { kind: "doWhile", body, cond, ...(labels && { labels }), loc: locOf(stmt) };
  }
  if (ts.isSwitchStatement(stmt)) return lowerer.lowerSwitch(stmt);
  if (ts.isForStatement(stmt)) return lowerer.lowerForStatement(stmt);
  if (ts.isForOfStatement(stmt)) return lowerer.lowerForOf(stmt);
  if (ts.isLabeledStatement(stmt)) return lowerLabeled(lowerer, stmt);
  if (ts.isReturnStatement(stmt)) {
    const moduleReturn = lowerModuleLevelReturn(lowerer, stmt);
    if (moduleReturn) return moduleReturn;
    // Implicit-any instance RETURN INFERENCE (function-returns.ts
    // resolveInferredReturn): the value lowers BARE and the statement
    // records itself — the post-pass settles the instance's return type
    // over every recorded return and wraps them in place. A VOID-typed
    // value (`return log(x)`) evaluates for effect and returns JS's
    // undefined: the expression statement plus a recorded bare return.
    if (lowerer.ctx.inferReturn) {
      const value = stmt.expression ? lowerer.lowerExpr(stmt.expression) : null;
      if (value !== null && value.kind === "seqExpr" && value.type.kind === "undefinedT") {
        const bare: IrStmt = { kind: "return", value: null, loc: locOf(stmt) };
        lowerer.ctx.inferReturn.entries.push({ stmt: bare, node: null });
        return {
          kind: "block",
          body: [...unitEffectStatements(value), bare],
          loc: locOf(stmt),
        };
      }
      if (value !== null && value.type.kind === "void") {
        const bare: IrStmt = { kind: "return", value: null, loc: locOf(stmt) };
        lowerer.ctx.inferReturn.entries.push({ stmt: bare, node: null });
        return {
          kind: "block",
          body: [{ kind: "exprStmt", expr: value, loc: locOf(stmt) }, bare],
          loc: locOf(stmt),
        };
      }
      const rec: IrStmt = { kind: "return", value, loc: locOf(stmt) };
      lowerer.ctx.inferReturn.entries.push({ stmt: rec, node: stmt.expression ?? null });
      return rec;
    }
    // A bare `return;` in a union-returning function yields undefined
    // (JS), which the undefined arm carries — tsc only allows the bare
    // form when the return type includes undefined/void. A CHECKED-
    // DYNAMIC return slot holds the dyn undefined directly (the
    // appendImplicitUndefinedReturn rule). JavaScript signatures include
    // observed empty returns even when JSDoc omits undefined. Any remaining
    // incompatible boundary keeps the ordinary per-statement refusal.
    let value: IrExpr | null = null;
    // A derived constructor that can record a pending TypeError on a
    // primitive return drops it when a return of its own completes: a
    // `finally` block's `return;`, `return undefined` or `return this`
    // replaces the earlier completion instead of leaving it pending. The
    // drop follows the operand, which may throw — an operand that throws
    // never completes the return, so a `finally` that catches it and then
    // finishes resumes the earlier primitive return (and its TypeError).
    const withClearedPending = (ret: IrStmt): IrStmt => {
      const clear = clearPendingPrimitiveReturn(lowerer, stmt);
      if (clear.length === 0) return ret;
      const loc = locOf(stmt);
      const body = ret.kind === "block" ? ret.body : [ret];
      const last = body.at(-1);
      if (last?.kind !== "return") return { kind: "block", body: [...clear, ret], loc };
      const before = body.slice(0, -1);
      if (last.value === null) return { kind: "block", body: [...before, ...clear, last], loc };
      // A constructor returns void, so a valued operand only evaluates for
      // effect — ahead of the drop, since a `return this.fail()` inside a
      // `finally` that catches the throw never completes.
      return {
        kind: "block",
        body: [
          ...before,
          { kind: "exprStmt", expr: last.value, loc },
          ...clear,
          { kind: "return", value: null, loc },
        ],
        loc,
      };
    };
    if (stmt.expression) {
      // A constructor's returned object replaces the constructed `this`.
      if (lowerer.currentClass?.ctor) {
        const constructorReturn = lowerConstructorReturn(lowerer, stmt);
        if (constructorReturn !== null) return constructorReturn;
      }
      const returned = withClearedPending(lowerer.lowerReturnStmt(stmt.expression, locOf(stmt)));
      // `return this` or a primitive (`undefined`) from a constructor whose
      // `this` may have been rebound answers that `this`: it is published
      // as a bare return publishes it, once the operand has run — the
      // operand may construct another instance of the class, and the
      // method the operand calls may publish that construction's result.
      const epilogue = lowerer.ctx.constructorEpilogue?.("return");
      if (epilogue !== undefined) return withConstructorEpilogue(returned, epilogue, locOf(stmt));
      return returned;
    } else if (lowerer.ctx.returnType.kind === "union") {
      value = lowerer.wrappedUndefined(lowerer.ctx.returnType, locOf(stmt));
      if (value === null) {
        lowerer.unsupported(
          "SC1090",
          stmt,
          `bare 'return' where the declared return type is '${lowerer.fmt(lowerer.ctx.returnType)}' (JS hands the caller undefined, which this representation cannot hold — return a value, or widen the declared return type with undefined)`,
        );
      }
    } else if (lowerer.ctx.returnType.kind === "dyn") {
      value = dynUndefinedExpr(locOf(stmt));
    } else if (lowerer.ctx.returnType.kind !== "void") {
      lowerer.unsupported(
        "SC1090",
        stmt,
        `bare 'return' where the declared return type is '${lowerer.fmt(lowerer.ctx.returnType)}' (JS hands the caller undefined, which this representation cannot hold — return a value, or widen the declared return type with undefined)`,
      );
    }
    // An async generator's bare return has no operand to await.
    if (lowerer.ctx.isAsync === true && lowerer.ctx.generator)
      return withClearedPending({ kind: "return", value, awaited: true, loc: locOf(stmt) });
    // A constructor whose `this` may have been rebound publishes it first.
    const epilogue = lowerer.ctx.constructorEpilogue?.("return");
    if (epilogue !== undefined)
      return {
        kind: "block",
        body: [...epilogue, withClearedPending({ kind: "return", value, loc: locOf(stmt) })],
        loc: locOf(stmt),
      };
    return withClearedPending({ kind: "return", value, loc: locOf(stmt) });
  }
  if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
    const kw = ts.isBreakStatement(stmt) ? ("break" as const) : ("continue" as const);
    if (stmt.label) {
      // tsc already validated the label RESOLVES (a matching enclosing
      // labeled statement exists; continue's target is a loop). What can
      // still be missing is OUR side: a labeled statement whose lowering
      // is a desugar that doesn't carry labels (the exotic for-of
      // desugars) never registered them in ctl — fence by name there
      // rather than compile the jump against the wrong target.
      const label = stmt.label.text;
      const target = [...lowerer.ctx.ctl].reverse().find((c) => c.labels?.includes(label));
      if (!target || (kw === "continue" && target.kind !== "loop")) {
        lowerer.unsupported(
          "SC1050",
          stmt,
          `'${kw} ${label}' targeting this statement form (the labeled statement lowers through a desugar that has no label point)`,
        );
      }
      return { kind: kw, label, loc: locOf(stmt) };
    }
    // tsc rejects break outside loops/switches and continue outside loops,
    // so the context is always valid here (the validator re-checks).
    return { kind: kw, loc: locOf(stmt) };
  }
  if (ts.isThrowStatement(stmt)) {
    // `throw e` of a catch binding is a RETHROW: the saved exception is
    // re-raised exactly (kind and payload preserved), whatever the
    // checker narrowed e to at this point (same value either way, and
    // the snapshot keeps un-narrowed rethrows working).
    const caughtLocal = lowerer.caughtLocalOf(stmt.expression);
    if (caughtLocal) {
      return { kind: "rethrow", localId: caughtLocal.id, loc: locOf(stmt) };
    }
    // Exception-representable values move into the runtime's exception
    // cell. `throw f()` of a void call has no value.
    // A thrown object or array literal has no declared type: it is built as
    // a dynamic object, so the catch binding's checked casts adopt it
    // (lowerer.untypedLiteralContext).
    let literal: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(literal)) literal = literal.expression;
    let value =
      (ts.isObjectLiteralExpression(literal) || ts.isArrayLiteralExpression(literal)) &&
      lowerer.untypedLiteralContext(literal)
        ? lowerer.lowerExprExpecting(stmt.expression, DYN)
        : lowerer.lowerExpr(stmt.expression);
    if (value.type.kind === "void")
      lowerer.badType(stmt.expression, lowerer.typeOf(stmt.expression));
    // Preserve primitive reasons and readable record identity across the
    // untyped catch boundary. Unit literals have no standalone native
    // value, and native reference payloads otherwise lose their shape.
    if (isUnitType(value.type) || value.type.kind === "symbol" || value.type.kind === "bigint") {
      value = lowerer.coerceToExpected(value, DYN);
    } else if (value.type.kind === "record" && lowerer.dynConvertible(value.type)) {
      value = { kind: "dynFrom", value, liveRef: true, type: DYN, loc: locOf(stmt.expression) };
    } else if (THROWN_AS_DYN.has(value.type.kind) && lowerer.dynConvertible(value.type)) {
      // Arrays, Maps, Sets, typed arrays, Buffers, functions, regexes,
      // Dates, promises and unions over them keep their identity and
      // contents the same way: the catch binding, `typeof`, `instanceof`,
      // `Array.isArray`, inspection and typed views read the thrown object.
      // A thrown promise is still a promise where it is caught: its `then`
      // is there, it can be awaited, and it is the promise that was thrown.
      value = lowerer.coerceInto(stmt.expression, value, DYN);
    }
    // A dyn throw rides the REF cell arm (scr_throw_ref over the checked-dynamic tree
    // node — identity preserved through catch bindings, caughtToDyn
    // passes it back by reference). The JS-lane traced-call shape:
    // `throw err` where err arrived as a dyn argument. instanceof
    // narrowing over the payload stays false (the checked-dynamic tree's %error encoding
    // is not a hierarchy object — SEMANTICS.md).
    return { kind: "throw", value, loc: locOf(stmt) };
  }
  if (ts.isTryStatement(stmt)) return lowerer.lowerTry(stmt);
  if (ts.isBlock(stmt)) {
    return { kind: "block", body: lowerer.lowerScopedBlock(stmt), loc: locOf(stmt) };
  }
  if (ts.isEmptyStatement(stmt)) return null;
  // Type-world declarations in statement position (an interface/alias
  // inside a block or function — the top-level ones never reach
  // lowerStmt): no runtime artifact; shapes intern on demand at use
  // sites through mapType.
  if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return null;
  // `export = x` — the CommonJS export-assignment form (tsc only accepts
  // it in CJS-shaped modules/.d.ts): named, not the generic syntax
  // fence.
  if (ts.isExportAssignment(stmt) && stmt.isExportEquals) {
    lowerer.unsupported(
      "SC1090",
      stmt,
      "'export =' assignments (use named ESM exports: export function f() {} / export const x = ...)",
    );
  }
  // A body-less nested declaration is an OVERLOAD SIGNATURE (nested
  // `declare` is a parse error, so nothing else is body-less here):
  // type-world, lowers to nothing — the implementation's statement
  // declares the local, and calls flow through its ABI.
  if (ts.isFunctionDeclaration(stmt) && !stmt.body) return null;
  if (ts.isFunctionDeclaration(stmt)) {
    // Already lowered eagerly by the forward-hoisting machinery
    // (predeclareForwardFnDecl) — its declaration and assignment are in
    // the list's output.
    if (lowerer.ctx.hoistedFnDecls.has(stmt)) return null;
    return lowerer.lowerNestedFunctionDecl(stmt);
  }
  // Enum declarations: constant-member enums emit nothing (member reads
  // fold at their sites); computed members fence — see lower-enums.ts.
  if (ts.isEnumDeclaration(stmt)) return lowerEnumDeclaration(lowerer, stmt);

  if (ts.isForInStatement(stmt)) return lowerForIn(lowerer, stmt);

  // `import a = A` / `export import a = N.y` (entity form): pure alias
  // plumbing — references resolve through the checker; the require form
  // and mutable-target aliases fence (lower-namespaces.ts).
  if (ts.isImportEqualsDeclaration(stmt)) return lowerImportEquals(lowerer, stmt);

  const entry = UNSUPPORTED_STMT[stmt.kind];
  if (entry)
    lowerer.unsupported(
      entry.code as DiagnosticCode & keyof typeof UNSUPPORTED,
      stmt,
      entry.feature,
    );
  lowerer.unsupported("SC1090", stmt, `syntax '${ts.syntaxKindName(stmt.kind)}'`);
}

/** A variable statement may carry several declarators (`let a = 1,
 * b = a + 1;`): each lowers to its own varDecl IN ORDER, so later
 * initializers see earlier bindings (JS-exact). `var` declarators ride
 * the same path — their "declaration" is an assignment into the
 * function-scoped hoisted slot (hoistVarBinding), so the mutability flag
 * passed down covers let AND var. */
export function lowerVarStatement(lowerer: Lowerer, stmt: ts.VariableStatement): IrStmt[] {
  const list = stmt.declarationList;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet =
    (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
  return list.declarations.nodes.flatMap((decl) => {
    const lowered = lowerVarDeclarator(lowerer, stmt, decl, isConst, isLet);
    // A require binding earlier code can read is initialized from here on
    // (require-initialization.ts).
    const initialized = requireInitFlagStmt(lowerer, decl);
    const sharedFlags = sharedInitFlagStores(lowerer, decl);
    return [...lowered, ...(initialized ? [initialized] : []), ...sharedFlags];
  });
}

/** The statements a require() declaration evaluates where it sits: the
 * dependency's guarded initializer, then the destructured bindings it
 * snapshots (a nested declaration included — Node reads each pattern
 * element from the exports object once, so a binding never tracks a later
 * export write or re-runs a getter). */
function lowerRequireDeclaration(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  spec: string,
  isLet: boolean,
  /** A NESTED declaration binds locals: every pattern element is read from
   * the exports object once, where the declaration sits, so a binding never
   * tracks a later export write or re-runs a getter (Node's destructuring
   * reads each property at the pattern). The top-level form relies on the
   * export globals, snapshotting only the entries it detects as live. */
  snapshotAll = false,
): IrStmt[] {
  const init = lowerer.requireInitStmt(spec, decl);
  const out: IrStmt[] = init ? [init] : [];
  // The binding leaves its TDZ when the require returns (the done flag the
  // early-reference reads test is false while the module evaluates).
  if (ts.isIdentifier(decl.name)) {
    const symbol =
      lowerer.checker.getSymbolAtLocation(decl.name) ??
      lowerer.resolveValueSymbol(decl.name) ??
      undefined;
    const done = symbol === undefined ? undefined : lowerer.requireTdzDoneBySymbol.get(symbol);
    if (done !== undefined)
      out.push({
        kind: "assign",
        localId: done.id,
        value: { kind: "boolLit", value: true, type: BOOL, loc: locOf(decl) },
        loc: locOf(decl),
      });
  }
  // A binding of a partial require() cycle module keeps the exports
  // object this require answered (per-requirer identity).
  if (ts.isIdentifier(decl.name)) {
    const symbol =
      lowerer.checker.getSymbolAtLocation(decl.name) ??
      lowerer.resolveValueSymbol(decl.name) ??
      undefined;
    const capture = symbol === undefined ? undefined : lowerer.cjsPartialRequireObjects.get(symbol);
    const exportsThis = capture === undefined ? undefined : lowerer.cjsExportsThis.get(capture.dep);
    if (capture !== undefined && exportsThis !== undefined)
      out.push({
        kind: "assign",
        localId: capture.object.id,
        value: { kind: "varRef", localId: exportsThis.id, type: DYN, loc: locOf(decl) },
        loc: locOf(decl),
      });
  }
  // A require binding the file reassigns: the module's value is stored in
  // the checked-dynamic storage the binding owns, and the assignment
  // replaces it (rebindable-requires.ts). A top-level binding stores it in
  // the module global collectGlobals registered; a `var` inside a function
  // (React's development jsx-runtime reassigns its IIFE's require result)
  // stores it in the function-scoped hoisted slot.
  if (ts.isIdentifier(decl.name) && isRebindableRequireDecl(lowerer, decl)) {
    const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
    let global = symbol === undefined ? undefined : lowerer.globalsBySymbol.get(symbol);
    // A `var` in a block at the module's top level is module-scoped (it
    // hoists past the block), but collectGlobals registers only direct
    // top-level statements. Give it the module global it owns, so the
    // declaration stores the module's value there and the assignment
    // replaces it (signal-exit's `else { var EE = require("events") }`).
    if (global === undefined && symbol !== undefined && !nestedRequireRebindPosition(decl)) {
      const sf = ts.getSourceFileOfNode(decl);
      const rawTag = lowerer.fileTag.get(sf) ?? "";
      const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
      const g: IrGlobal = {
        id: `%g.${tag}%requireRebind.${decl.name.text}.${positionTag(lowerer, decl)}`,
        name: decl.name.text,
        type: DYN,
        mutable: true,
      };
      lowerer.globalsBySymbol.set(symbol, g);
      lowerer.globalsList.push(g);
      global = g;
    }
    const nested = global === undefined && nestedRequireRebindPosition(decl);
    if (global !== undefined || nested) {
      const stored =
        symbol === undefined ? null : requireReboundValue(lowerer, decl, decl.name, spec);
      if (stored === null) {
        lowerer.unsupported(
          "SC1090",
          decl,
          `reassigning '${decl.name.text}', a require() binding whose module value has no static representation`,
        );
      }
      if (global !== undefined) {
        // A block-level `var` the nested walk already registered keeps its
        // own mapped type (a `string[]`, a module value): store the
        // module's whole export at that layout rather than the
        // checked-dynamic box. When the export's shape differs from the
        // registered type, widen the slot to the checked-dynamic storage
        // the rebindable machinery uses everywhere else.
        let value = stored!;
        if (global.type.kind !== "dyn") {
          const dep =
            lowerer.facts.importedModule(ts.getSourceFileOfNode(decl), spec, "require") ??
            lowerer.facts.npmStaticModule(ts.getSourceFileOfNode(decl), spec, "require");
          const whole = dep === null ? null : wholeExportValue(lowerer, dep, decl);
          if (whole !== null && typeEquals(whole.type, global.type)) value = whole;
          else global.type = DYN;
        }
        out.push({ kind: "assign", localId: global.id, value, loc: locOf(decl) });
        return out;
      }
      lowerer.runtimeOptionalBindingTypes.set(symbol!, DYN);
      lowerer.jsWidenedBindings.add(symbol!);
      const local = hoistVarBinding(lowerer, symbol!, decl.name, stored!.type);
      if (local.type.kind !== "dyn") {
        lowerer.unsupported(
          "SC1090",
          decl,
          `reassigning '${decl.name.text}', a require() binding the function reads before its declaration`,
        );
      }
      out.push({ kind: "assign", localId: local.id, value: stored!, loc: locOf(decl) });
      return out;
    }
  }
  // Snapshot bindings and nested patterns evaluate in pattern order,
  // immediately after the required module has initialized.
  const snapshots = cjsRequireSnapshotBindingsOf(lowerer, decl);
  const nested = new Set(requireNestedPatternsOf(decl));
  if (ts.isObjectBindingPattern(decl.name)) {
    for (const element of decl.name.elements.nodes) {
      const binding = snapshots?.bindings.get(element);
      if (binding !== undefined) {
        out.push(lowerCjsBindingSnapshot(lowerer, snapshots!.dep, binding.name, binding.key));
      } else if (nested.has(element)) {
        // The export is read once: a getter export runs once, however
        // many names the nested pattern binds.
        const key = element.propertyName as ts.Identifier;
        const value = lowerer.lowerExpr(key);
        let source = (): IrExpr => lowerer.lowerExpr(key);
        if (!isSafeToRepeat(value)) {
          const loc = locOf(element);
          const saved = lowerer.declareHiddenLocal("%requireNested", value.type);
          out.push({ kind: "varDecl", localId: saved.id, init: value, loc });
          source = () => varRef(saved.id, value.type, loc);
        }
        lowerer.lowerBindingPattern(
          element.name as ts.ObjectBindingPattern,
          source,
          value.type,
          isLet,
          out,
        );
      } else if (
        snapshotAll &&
        ts.isIdentifier(element.name) &&
        element.dotDotDotToken === undefined
      ) {
        const keyNode = element.propertyName ?? element.name;
        if (!(ts.isIdentifier(keyNode) || ts.isStringLiteralLike(keyNode))) {
          lowerer.unsupported(
            "SC1090",
            element,
            "require() destructuring with a runtime or effectful computed key",
          );
        }
        const patternDep =
          decl.initializer === undefined ? null : lowerer.cjsModuleRefDepOf(decl.initializer);
        const value =
          patternDep === null
            ? null
            : cjsExportValueByName(lowerer, patternDep, keyNode.text, element);
        if (value === null) {
          lowerer.unsupported(
            "SC1090",
            element,
            `destructuring the export '${keyNode.text}' of a CommonJS module binding (it has no static value)`,
          );
        }
        lowerer.bindPatternTarget(element.name, value, isLet, out);
      } else if (
        ts.isComputedPropertyName(element.propertyName) &&
        lowerer.foldedStringKeyOf(element.propertyName.expression) === null &&
        decl.initializer !== undefined &&
        lowerer.cjsModuleRefDepOf(decl.initializer) !== null
      ) {
        lowerer.unsupported(
          "SC1090",
          element.propertyName,
          "require() destructuring with a runtime or effectful computed key",
        );
      }
    }
  }
  // `const { a, ...rest } = require("./m")`: Node copies the module's
  // remaining own enumerable exports into a fresh object at the
  // require, in the exports object's own key order. The table's
  // statically known members are exactly those properties, each read
  // from its export global into a dynamic object (the binding's own
  // checker type is `any`, so this is its represented form).
  for (const element of requireRestElementsOf(decl)) {
    const dep = lowerer.cjsRequireRestTableOf(decl);
    const names = dep === null ? null : cjsTableExportNamesInOrder(lowerer, dep);
    if (dep === null || names === null) {
      lowerer.unsupported(
        "SC1090",
        element,
        `the exports object of '${spec}' as a value (its exports do not form a static table)`,
      );
    }
    const consumed = new Set<string>();
    for (const sib of (element.parent as ts.ObjectBindingPattern).elements.nodes) {
      if (sib === element || sib.dotDotDotToken !== undefined || sib.name === undefined) continue;
      const keyNode = sib.propertyName ?? sib.name;
      if (!(ts.isIdentifier(keyNode) || ts.isStringLiteralLike(keyNode))) {
        lowerer.unsupported(
          "SC1090",
          element,
          "rest bindings beside computed keys (the copied set is a runtime fact)",
        );
      }
      consumed.add(keyNode.text);
    }
    const loc = locOf(element);
    const fields: { key: IrExpr; value: IrExpr }[] = [];
    for (const name of names) {
      if (consumed.has(name)) continue;
      const value = cjsExportValueByName(lowerer, dep, name, element);
      if (value === null) {
        lowerer.unsupported(
          "SC1090",
          element,
          `the exports object of '${spec}' as a value (its export '${name}' has no static value)`,
        );
      }
      fields.push({
        key: strLit(name, loc),
        value: lowerer.coerceToExpected(value, DYN),
      });
    }
    lowerer.bindPatternTarget(
      element.name!,
      { kind: "dynObjLit", fields, type: DYN, loc },
      isLet,
      out,
    );
  }
  return out;
}

/** Whether a declaration sits inside a function body (its rebound require
 * storage is a function-scoped local) rather than at the module's top
 * level (where collectGlobals registered a module global). */
function nestedRequireRebindPosition(decl: ts.VariableDeclaration): boolean {
  for (let node: ts.Node | undefined = decl.parent; node !== undefined; node = node.parent) {
    if (ts.isFunctionLike(node)) return true;
    if (ts.isSourceFile(node)) return false;
  }
  return false;
}

/** Whether `init` is a call whose callee's declared result is a raw JS
 * value (`var out = process(u)` where `process` returns an array literal
 * holding a reused binding): the binding takes checked-dynamic storage, as
 * the checker's inferred union describes only the callee's spelling. */
export function rawCallAnswer(lowerer: Lowerer, init: ts.Expression): boolean {
  let call: ts.Expression = init;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  if (!ts.isCallExpression(call)) return false;
  let callee: ts.Expression = call.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (!ts.isIdentifier(callee)) return false;
  const symbol = lowerer.resolveValueSymbol(callee);
  const decl = symbol?.valueDeclaration;
  if (decl === undefined || !ts.isSignatureDeclaration(decl)) return false;
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  const answer = lowerer.declaredReturnType(decl, decl);
  if (answer.kind !== "dyn" && answer.kind !== "jsval") return false;
  // Only a callee whose body ANSWERS an open JavaScript binding (a bare
  // reference, or an array/object literal holding one) has a result the
  // checker's spelling undercounts. A checked-dynamic object answer with no
  // such return (the closure of `makeCounter`, a record) converts into the
  // checker's callable or record type faithfully and keeps its static slot.
  return returnsOpenJsBinding(lowerer, decl);
}

function lowerVarDeclarator(
  lowerer: Lowerer,
  stmt: ts.VariableStatement,
  decl: ts.VariableDeclaration,
  isConst: boolean,
  isLet: boolean,
): IrStmt[] {
  // `const x = dynValue as T` whose every use reads a declared member
  // (dyn-cast-bindings.ts): the probe and its hidden locals belong to the
  // enclosing statement list, where the reads that consult them live.
  if (ts.isIdentifier(decl.name) && !isVarDeclared(decl) && lenientDynCastBinding(lowerer, decl)) {
    // A `var` hoists to the function; the lenient storage lives in the
    // declaring statement list, so var bindings keep the checked conversion.
    const global = lowerer.globalOf(decl.name) ?? null;
    const stmts = lenientCastBindingStatements(lowerer, decl, decl.name.text, isLet, global);
    if (stmts !== null) {
      if (global !== null) global.type = DYN;
      return stmts;
    }
  }
  // An EXPORTED member of a function+namespace merge: its value is an own
  // property of the merged function object, written here at its source
  // position (lower-fundule.ts) — no module global exists for it.
  const funduleStore = lowerFunduleMemberDecl(lowerer, decl);
  if (funduleStore !== null) return funduleStore;
  // `var m; m = require("./x")`: the declaration is alias plumbing; the
  // assignment owns the module's run-once %init (cjs-inline-require.ts).
  // A read that code before the assignment can reach keeps Node's hoisted
  // `undefined` divergence visible at build time, like a var require
  // declaration below runnable code.
  const split = splitRequireBindingOf(lowerer, decl);
  if (split !== null) {
    const early = splitRequireEarlyReadOf(lowerer, split);
    if (early !== null) {
      lowerer.unsupported(
        "SC1013",
        early,
        `var require() binding '${(decl.name as ts.Identifier).text}' below code that can reach it (Node reads undefined before the require runs, which is not modeled — assign the require above the code that can run first)`,
      );
    }
    return [];
  }
  // The canonical ESM bridge to a compiled program module. Like a
  // top-level CommonJS require declaration, the binding is alias
  // plumbing while the dependency evaluates at this statement's
  // exact position through its run-once initializer.
  if (isConst && createRequireProgramModuleDecl(lowerer, decl.name, decl.initializer)) {
    if (!ts.isSourceFile(stmt.parent)) {
      lowerer.unsupported(
        "SC1090",
        decl,
        "createRequire program-module bindings outside the module's top level (move the binding to the top of the file; side-effect-only requires may remain nested)",
      );
    }
    const target = createRequireProgramModuleOf(lowerer, decl.initializer)!;
    const init = lowerer.requireInitStmt(target.spec, decl);
    return init ? [init] : [];
  }
  // tsc's interop bindings (`const x_1 = __importDefault(require("./m"))`)
  // are require bindings (cjs-tsc-interop.ts): the module's %init here.
  if (ts.isSourceFile(stmt.parent)) {
    const interop = tscInteropBindingOfDecl(lowerer, decl);
    if (interop !== null) {
      const init = lowerer.requireInitStmt(interop.spec, decl);
      return init ? [init] : [];
    }
    if (isDeadTscHelperDecl(lowerer, stmt)) return [];
  }
  // A require binding of a module whose whole export is chosen at run time
  // keeps its own storage: Node's require answered a value at this position,
  // and a replacement the module performs later does not change the binding
  // (a require created after the replacement answers the replacement).
  if (decl.initializer !== undefined && ts.isIdentifier(decl.name)) {
    const req = inlineProgramRequireOf(lowerer, decl.initializer);
    if (req !== null && lowerer.cjsRuntimeWholeExportModule(req.dep)) {
      const symbol = lowerer.resolveValueSymbol(decl.name);
      if (symbol !== null) {
        lowerer.runtimeOptionalBindingTypes.set(symbol, DYN);
        lowerer.jsWidenedBindings.add(symbol);
        lowerer.cjsRuntimeRequireBindings.add(symbol);
      }
      const lowered = lowerer.lowerVarDecl(decl, isLet);
      return lowered ? [lowered] : [];
    }
  }
  // CommonJS require declarations (JS files): at the module's top
  // level the BINDINGS are alias plumbing (no storage;
  // resolveValueSymbol routes the reads), but the require itself is
  // Node's inline module evaluation — a relative require lowers to the
  // required module's guarded %init call at exactly this position
  // (first require runs the body, later ones are cache hits; builtins
  // load nothing). Binding requires anywhere else would need lazily-
  // initialized alias storage this model doesn't represent; named
  // fence.
  if (
    decl.initializer !== undefined &&
    requireSpecOf(decl.initializer) !== null &&
    !isNativeFfiRequire(lowerer, decl.initializer) &&
    !isJsonRequireDecl(lowerer, decl) &&
    isJsSourceFile(ts.getSourceFileOfNode(decl))
  ) {
    const spec = requireSpecOf(decl.initializer)!;
    if (lowerer.externalTypes.has(spec)) lowerer.externalHostFence(spec, decl, false);
    // A relative path that names no file: Node throws at the declaration,
    // before the binding exists, wherever the declaration sits.
    const missing = unresolvedRequireThrow(lowerer, decl.initializer, spec, VOID);
    if (missing !== null) return [{ kind: "exprStmt", expr: missing, loc: locOf(decl) }];
    if (ts.isSourceFile(stmt.parent)) {
      // `const x = require("<island>")` and `const { name } = …`: the
      // island module loads here, at the statement (lower-node-island.ts).
      const island = lowerIslandRequireAtStatement(lowerer, decl);
      if (island !== null) return [island];
      return lowerRequireDeclaration(lowerer, decl, spec, isLet);
    }
    // A `var` in a block at the module's top level hoists to module
    // scope: a require binding the file reassigns owns module storage
    // there, so the declaration stores the module's value like a
    // top-level one does.
    if (
      isRebindableRequireDecl(lowerer, decl) &&
      !nestedRequireRebindPosition(decl) &&
      ts.isIdentifier(decl.name)
    )
      return lowerRequireDeclaration(lowerer, decl, spec, isLet);
    // A nested BUILTIN require (`get inFreeBSDJail() { const { execSync }
    // = require('child_process'); ... }` — test/common's lazy-getter
    // idiom): builtins load nothing, so the statement is PURE alias
    // plumbing wherever it sits — the bindings resolve through the
    // same routing top-level requires use, and no statement remains.
    // Relative requires keep the fence: their module-init-at-position
    // semantics needs storage this model doesn't represent.
    // A nested require of an island package is an ordinary binding of the
    // island module, loaded at the statement (lower-node-island.ts).
    if (isIslandRequireSpec(lowerer, ts.getSourceFileOfNode(decl).fileName, spec)) {
      const lowered = lowerer.lowerVarDecl(decl, isLet);
      return lowered ? [lowered] : [];
    }
    if (canonicalBuiltinModule(spec) !== null) {
      return canonicalBuiltinModule(spec) === "punycode"
        ? [lowerer.punycodeRequireWarning(decl)]
        : [];
    }
    // A nested require of a compiled program module: the dependency's
    // guarded %init evaluates here, so the module runs on its first
    // require and answers its cache afterwards, as in Node. The binding is
    // alias plumbing like its top-level form — its reads resolve through
    // the dependency's export globals.
    const dep =
      lowerer.facts.importedModule(ts.getSourceFileOfNode(decl), spec, "require") ??
      lowerer.facts.npmStaticModule(ts.getSourceFileOfNode(decl), spec, "require");
    if (dep !== null) {
      const init = lowerer.requireInitStmt(spec, decl);
      if (init !== null) return lowerRequireDeclaration(lowerer, decl, spec, isLet, true);
    }
    lowerer.unsupported(
      "SC1090",
      decl,
      "require() with bindings outside the module's top level (move it to the top of the file)",
    );
  }
  // `const { NGHTTP2_CANCEL } = http2.constants` — a destructure over
  // the baked constants table: alias plumbing, no storage (uses read
  // their literals via builtinConstantBindingOf; collectGlobals skipped
  // the globals by the same test). The initializer still evaluates where
  // the declaration sits when it is an awaited literal import
  // (`(await import("node:crypto")).constants`), so the await and its
  // microtask hop happen here.
  if (
    decl.initializer !== undefined &&
    lowerer.builtinConstantsDestructureDecl(decl.name, decl.initializer)
  ) {
    const load = lowerer.builtinReceiverLoad(decl.initializer, locOf(decl));
    return load === null ? [] : [load];
  }
  if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
    // `const { createSign } = crypto` over a builtin NAMESPACE binding:
    // alias plumbing (builtinImportOf routes the reads) — no statement.
    // `await import("node:crypto")` sources the same namespace, but the
    // await is an observable step: the import evaluates where the
    // declaration sits and its namespace is dropped, leaving the bindings
    // pure aliases.
    if (builtinNamespaceDestructureModuleOf(lowerer, decl) !== null) {
      const awaited = awaitedBuiltinDynamicImportOf(lowerer, decl.initializer!);
      return awaited === null
        ? []
        : [{ kind: "exprStmt", expr: lowerer.lowerExpr(awaited.awaited), loc: locOf(decl) }];
    }
    // `const { A, B } = ns` over a CommonJS module binding: each name
    // snapshots the named export's value here (cjs-inline-require.ts).
    {
      const nsDestructure = cjsNamespaceDestructureOf(lowerer, decl);
      if (nsDestructure !== null) {
        return nsDestructure.elements.map((element) =>
          lowerCjsBindingSnapshot(lowerer, nsDestructure.dep, element.name, element.key),
        );
      }
    }
    return lowerer.lowerDestructuringDecl(decl, isLet);
  }
  // STORED protocol values with statically closed representations:
  // numeric value iterators retain source/cursor/done hidden locals; a
  // matchAll drain retains its companion index array so a later
  // for-of can serve `m.index`. Both are const-only interceptions.
  const numericIterator = lowerNumericIteratorDecl(lowerer, decl, isConst);
  if (numericIterator) return numericIterator;
  const drained = lowerMatchAllDrainDecl(lowerer, decl, isConst);
  if (drained) return drained;
  /* TypeScript's `void` says a value is not meant to be used, not that it is
   * undefined: a void-declared method of a checked-dynamic receiver keeps
   * its runtime answer (MessagePort.postMessage answers true), so the
   * binding takes dynamic storage rather than a checked cast to
   * null | undefined that would throw on the real value. */
  if (
    decl.initializer !== undefined &&
    ts.isIdentifier(decl.name) &&
    (voidDeclaredDynCall(lowerer, decl.initializer) ||
      initializerAnswersCheckedDynamic(lowerer, decl.initializer))
  ) {
    const symbol = lowerer.resolveValueSymbol(decl.name);
    if (symbol !== null) {
      lowerer.runtimeOptionalBindingTypes.set(symbol, DYN);
      // Read as the storage holds it: the truthiness expression's value is
      // checked-dynamic, not the checker's declared type.
      if (initializerAnswersCheckedDynamic(lowerer, decl.initializer))
        lowerer.jsWidenedBindings.add(symbol);
    }
  }
  const lowered = lowerer.lowerVarDecl(decl, isLet);
  return lowered ? [lowered] : [];
}

/** Whether `expr` answers a checked-dynamic value because a truthiness
 * test inside it reads a void-typed call's runtime value (tsc-codes.ts
 * TS1345): the operator's result is the dyn value, so a binding initialized
 * from it must store dyn rather than coerce to the checker's declared type
 * (a plain object answer would throw a string conversion). */
function initializerAnswersCheckedDynamic(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) {
      e = e.expression;
      continue;
    }
    break;
  }
  if (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    return operandAnswersCheckedDynamic(lowerer, e.left) ||
      operandAnswersCheckedDynamic(lowerer, e.right)
      ? true
      : initializerAnswersCheckedDynamic(lowerer, e.left) ||
          initializerAnswersCheckedDynamic(lowerer, e.right);
  }
  return operandAnswersCheckedDynamic(lowerer, e);
}

/** Whether an operand of a logical pair is a void-typed call whose result
 * the 1345 opinion reads at run time (the awaited or direct form). */
function operandAnswersCheckedDynamic(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e))
    e = e.expression;
  if (!ts.isCallExpression(e) && !ts.isAwaitExpression(e)) return false;
  return lowerer.opinionAt(expr, 1345);
}

/** Whether `expr` is a call through a checked-dynamic receiver whose
 * declared type is void: the callee's runtime value is checked-dynamic, so a
 * void-declared result may still be a real value. */
function voidDeclaredDynCall(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
  if ((lowerer.typeOf(e).flags & ts.TypeFlags.Void) === 0) return false;
  let receiver: ts.Expression = e.expression.expression;
  while (ts.isParenthesizedExpression(receiver) || ts.isNonNullExpression(receiver))
    receiver = receiver.expression;
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  return mapped !== null && mapped.kind === "dyn";
}

function lowerCjsBindingSnapshot(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  name: ts.Identifier,
  key: string,
): IrStmt {
  const target = lowerer.globalOf(name);
  // The live exports object of a partial require() cycle: the binding
  // snapshots the member as it stands at this require (Node's
  // destructuring read, its warning for a missing member included).
  const partial = cjsPartialExportRead(lowerer, dep, key, name);
  const value = partial ?? cjsExportValueByName(lowerer, dep, key, name);
  if (target === null || value === null) {
    lowerer.unsupported(
      "SC1090",
      name,
      `destructuring the export '${key}' of a CommonJS module binding (it has no static value)`,
    );
  }
  return {
    kind: "assign",
    localId: target.id,
    value: typeEquals(value.type, target.type)
      ? value
      : lowerer.coerceInto(name, value, target.type),
    loc: locOf(name),
    ...("tdz" in target && target.tdz ? { initializes: true as const } : {}),
  };
}

/** The numeric indexed source of a built-in value-iterator expression:
 * `numbers.values()` or the equivalent
 * `numbers[Symbol.iterator]()`, where numbers is number[] or one of the
 * represented typed arrays (including Uint8Array). This is deliberately
 * a syntax + provenance test rather than a mapping for the iterator
 * object: it has observable mutable protocol state, represented by
 * hidden locals only while a stored binding stays in one function. */
export function numericIteratorSourceOf(
  lowerer: Lowerer,
  expr: ts.Expression | undefined,
): ts.Expression | null {
  if (expr === undefined) return null;
  let init = expr;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isCallExpression(init) || init.questionDotToken || init.arguments.nodes.length !== 0)
    return null;

  let receiver: ts.Expression | null = null;
  if (
    ts.isPropertyAccessExpression(init.expression) &&
    !init.expression.questionDotToken &&
    init.expression.name.text === "values" &&
    lowerer.isStdlibMember(init.expression)
  ) {
    receiver = init.expression.expression;
  } else if (
    ts.isElementAccessExpression(init.expression) &&
    !init.expression.questionDotToken &&
    init.expression.argumentExpression !== undefined
  ) {
    let key = init.expression.argumentExpression;
    while (ts.isParenthesizedExpression(key)) key = key.expression;
    if (
      ts.isPropertyAccessExpression(key) &&
      lowerer.stdlibGlobalMember(key, "Symbol") === "iterator"
    ) {
      receiver = init.expression.expression;
    }
  }
  if (receiver === null) return null;
  const sourceT = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  return (sourceT?.kind === "array" && sourceT.elem.kind === "f64") || sourceT?.kind === "bytes"
    ? receiver
    : null;
}

/** A stored numeric value iterator does not become a first-class IR
 * value. Its standard-library provenance proves the built-in iterator
 * shape, so the declaration snapshots the indexed source and initializes
 * the exact mutable protocol state:
 *
 *   const %source = numbers; let %index = 0; let %done = false;
 *
 * A same-function for-of resolves the binding symbol through
 * numericIterators and drives these locals. Other value uses retain the
 * iterator-object fence. */
function lowerNumericIteratorDecl(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  isConst: boolean,
): IrStmt[] | null {
  if (!isConst || !ts.isIdentifier(decl.name)) return null;
  const sourceNode = numericIteratorSourceOf(lowerer, decl.initializer);
  if (sourceNode === null) return null;
  const sym = lowerer.checker.getSymbolAtLocation(decl.name);
  if (!sym || lowerer.ctx.tdzPredeclared.has(sym)) return null;
  const source = lowerer.lowerExpr(sourceNode);
  if (
    !(
      (source.type.kind === "array" && source.type.elem.kind === "f64") ||
      source.type.kind === "bytes"
    )
  ) {
    lowerer.badType(sourceNode, lowerer.typeOf(sourceNode));
  }
  const loc = locOf(decl);
  const indexedSource = lowerer.declareHiddenLocal("%numiterSource", source.type);
  const index = lowerer.declareHiddenLocal("%numiterIndex", F64);
  const done = lowerer.declareHiddenLocal("%numiterDone", BOOL);
  index.mutable = true;
  done.mutable = true;
  lowerer.numericIterators.set(sym, {
    sourceLocalId: indexedSource.id,
    sourceType: source.type,
    indexLocalId: index.id,
    doneLocalId: done.id,
    ctx: lowerer.ctx,
  });
  return [
    { kind: "varDecl", localId: indexedSource.id, init: source, loc },
    { kind: "varDecl", localId: index.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
    {
      kind: "varDecl",
      localId: done.id,
      init: { kind: "boolLit", value: false, type: BOOL, loc },
      loc,
    },
  ];
}

/** The stored-drain interception behind lowerVarStatement: lowers
 * `const rows = s.matchAll(re)` (a direct stdlib matchAll initializer on
 * a plain const identifier local) as the companion-index drain and
 * registers the binding symbol in matchAllDrainIndexes. Null when the
 * shape doesn't apply — the ordinary declaration path owns it. */
function lowerMatchAllDrainDecl(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  isConst: boolean,
): IrStmt[] | null {
  if (!isConst || !ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
  const call = directMatchAllCallOf(lowerer, decl.initializer);
  if (!call) return null;
  const sym = lowerer.checker.getSymbolAtLocation(decl.name);
  if (!sym || lowerer.globalsBySymbol.has(sym) || lowerer.ctx.tdzPredeclared.has(sym)) return null;
  const rowsT = arrayOf(arrayOf(STRING));
  const declared = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
  if (!declared || !typeEquals(declared, rowsT)) return null;
  const loc = locOf(decl);
  const access = call.expression as ts.PropertyAccessExpression;
  const receiver = lowerer.lowerExpr(access.expression);
  const re = lowerer.lowerExpr(call.arguments.nodes[0]!);
  const idxsT = arrayOf(F64);
  const idxs = lowerer.declareHiddenLocal("%midxs", idxsT);
  const local = lowerer.declareLocal(decl.name, decl.name.text, rowsT, false);
  lowerer.matchAllDrainIndexes.set(sym, { idxsLocalId: idxs.id, ctx: lowerer.ctx });
  return [
    {
      kind: "varDecl",
      localId: idxs.id,
      init: { kind: "arrayLit", elems: [], type: idxsT, loc },
      loc,
    },
    {
      kind: "varDecl",
      localId: local.id,
      init: {
        kind: "regexIntrinsic",
        method: storedMatchAllRowsReadByElements(lowerer, decl)
          ? "matchAllCapturesInto"
          : "matchAllInto",
        receiver,
        args: [re, { kind: "varRef", localId: idxs.id, type: idxsT, loc }],
        type: rowsT,
        loc,
      },
      loc,
    },
  ];
}

/** Whether a checker type belongs to node:util.parseArgs's dyn-backed
 * declaration family. Module ancestry disambiguates short private helper
 * names such as `Token` from names in other standard-library modules. */
export function isParseArgsDynCheckerType(lowerer: Lowerer, type: ts.Type): boolean {
  const widened = lowerer.checker.getBaseTypeOfLiteralType(type);
  const declarationBelongs = (d: ts.Node): boolean => {
    if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(d))) return false;
    let inParseArgsType = false;
    for (let node: ts.Node | undefined = d.parent; node; node = node.parent) {
      if (
        (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
        isParseArgsDynTypeName(node.name.text)
      ) {
        inParseArgsType = true;
      }
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
        return inParseArgsType && (node.name.text === "util" || node.name.text === "node:util");
      }
    }
    return false;
  };
  const sym = widened.getAliasSymbol() ?? widened.getSymbol();
  if (
    sym &&
    isParseArgsDynTypeName(ts.symbolName(sym)) &&
    sym.declarations.some(declarationBelongs)
  ) {
    return true;
  }
  // A discriminant check erases the token alias and leaves one anonymous
  // object arm. Its properties still point into the parseArgs alias, which
  // is the same stable signal the dotted-member bridge uses.
  return lowerer.checker
    .getPropertiesOfType(widened)
    .some((p) => p.declarations.some(declarationBelongs));
}

/** Destructuring declarations, desugared as sugar over indexed/field
 * reads: the initializer evaluates ONCE into a hidden temp, then each
 * bound name declares (or assigns its pre-registered module global) from
 * a read of that temp — `const [a, b] = arr` reads indices 0 and 1,
 * `const { x, y: z } = rec` reads the fields, nested patterns recurse
 * through their own temps. Sources are arrays and records; array reads
 * inherit the array divergence (a pattern longer than the array traps
 * where JS binds undefined). Defaults, rest elements, and computed keys
 * are fenced — each would need machinery beyond a read (an undefined
 * test, surplus packing, dynamic lookup). */
/** Whether `expr` is `Proxy.revocable(...)`, or a binding that holds the
 * record it returned. That record's `proxy` field is the Proxy identity and
 * its `revoke` closure clears it, so storing the record in a typed layout
 * (copying the proxy's target) would lose the revocation. */
function isProxyRevocableSource(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAssertionExpression(e)
    ) {
      e = e.expression as ts.Expression;
      continue;
    }
    break;
  }
  if (isRevocablePairType(lowerer, lowerer.typeOf(e))) return true;
  if (ts.isIdentifier(e)) {
    const symbol = lowerer.checker.getSymbolAtLocation(e);
    if (symbol !== undefined && lowerer.proxyRevocableSymbols.has(symbol)) return true;
  }
  return (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === "revocable" &&
    ts.isIdentifier(e.expression.expression) &&
    lowerer.isStdlibGlobal(e.expression.expression, "Proxy")
  );
}

/** Symbols some `=` assignment in `sf` writes a Proxy-tainted value to. A
 * binding assigned such a value later (`let pair: T; pair =
 * Proxy.revocable(...)`) still has to keep checked-dynamic storage from its
 * declaration: materializing the record at the assignment would copy the
 * target and run the handler's traps there. */
/** The member name when `expr` reads `proxy` or `revoke` from a
 * Proxy.revocable record: both members are the live revocable values, so a
 * binding of the read must keep checked-dynamic storage. */
function revocablePairMember(
  lowerer: Lowerer,
  expr: ts.Expression | undefined,
): "proxy" | "revoke" | null {
  if (!expr) return null;
  let e = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAssertionExpression(e)
    ) {
      e = e.expression as ts.Expression;
      continue;
    }
    break;
  }
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken !== undefined) return null;
  if (e.name.text !== "proxy" && e.name.text !== "revoke") return null;
  return isProxyRevocableSource(lowerer, e.expression) ? e.name.text : null;
}

function proxyBindingElementKeepsDyn(
  el: ts.BindingElement,
  proxySource: boolean,
  revocableSource: boolean,
): boolean {
  if (proxySource && el.dotDotDotToken) return true;
  if (!revocableSource) return false;
  const key = el.propertyName ?? el.name;
  return ts.isIdentifier(key) && key.text === "proxy";
}

export function lowerDestructuringDecl(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  isLet: boolean,
): IrStmt[] {
  const loc = locOf(decl);
  if (!decl.initializer) {
    // tsc already rejects this (TS1182); defensive.
    lowerer.unsupported("SC1031", decl);
  }
  // A STDLIB-GLOBAL source in a JavaScript file (`const { subtle } =
  // globalThis.crypto`, `const { Console } = console` — the suite's
  // webcrypto/console prologues): each element binds a member IDENTITY
  // TOKEN, the identifier chokepoint's rule one member deep — see
  // stdlibGlobalMemberDestructure. Checked before the initializer
  // lowers: the whole-global spelling would answer the global's own
  // token (a string), and the pattern would meet the string fences
  // below blaming the token's carrier type instead of the global.
  {
    const tokenBound = stdlibGlobalMemberDestructure(lowerer, decl, isLet);
    if (tokenBound !== null) return tokenBound;
  }
  // `const [a, b] = pair ?? []`: the tuple's positions or, from the empty
  // literal, undefined, each read when its binding is reached.
  {
    const positional = lowerTupleOrEmptyPattern(lowerer, decl.name, decl.initializer, isLet);
    if (positional !== null) return positional;
  }
  let init =
    importMetaBindingSource(lowerer, decl.name, decl.initializer) ??
    nullishEmptyPatternSource(lowerer, decl.name, decl.initializer) ??
    lowerer.lowerExpr(decl.initializer);
  // `const { table } = console`: each element names a console key as a
  // value, which only the output members are (console-records.ts).
  if (isConsoleObjectRead(init) && ts.isObjectBindingPattern(decl.name)) {
    for (const element of decl.name.elements.nodes) {
      const key = element.propertyName ?? element.name;
      if (ts.isIdentifier(key) || ts.isStringLiteral(key))
        fenceConsoleMemberValue(lowerer, key.text, element);
    }
  }
  const parseArgsDynObject =
    init.type.kind === "dyn" &&
    isParseArgsDynCheckerType(lowerer, lowerer.typeOf(decl.initializer));
  // An `any`-origin source destructures through a represented record or
  // array shape, or through the checked-dynamic value it lowered to: the
  // pattern reads members (or iterates) the dyn value exactly as a
  // JavaScript file's pattern does, with the same per-site runtime fences
  // (null/undefined sources throw Node's TypeError). Primitive and unit
  // sources keep their own fences below; other carriers keep this one.
  if (
    lowerer.anyOrigin(decl.initializer) &&
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    init.type.kind !== "record" &&
    init.type.kind !== "array" &&
    init.type.kind !== "dyn"
  ) {
    // A class instance destructures through the checked-dynamic value it
    // boxes to: the pattern names its members (methods, accessors, fields)
    // with the runtime's own lookups, as a JavaScript file's pattern does.
    if (init.type.kind === "object" || hasClassPayload(lowerer, init.type))
      init = lowerer.coerceInto(decl.initializer, init, DYN);
    else lowerer.anyOpFence("destructuring", decl);
  }
  // An IR-string source the CHECKER does not type as a string: the
  // string lowerings below would read a value (its length, its code
  // points) the program's own types do not describe. The fence names
  // the checker's type.
  if (
    init.type.kind === "string" &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !checkerStringSource(lowerer, decl.initializer)
  ) {
    lowerer.unsupported(
      "SC1031",
      decl.name,
      ts.isArrayBindingPattern(decl.name)
        ? `array destructuring of non-array values (the source is '${lowerer.checker.typeToString(lowerer.typeOf(decl.initializer))}'-typed)`
        : `object destructuring of non-record values (the source is '${lowerer.checker.typeToString(lowerer.typeOf(decl.initializer))}'-typed)`,
    );
  }
  // Primitive destructuring requires JS wrapper coercion. Only string
  // patterns fully handled by staticStringPattern have native lowering.
  if (
    (init.type.kind === "f64" ||
      init.type.kind === "bool" ||
      init.type.kind === "string" ||
      isUnitType(init.type)) &&
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !(
      init.type.kind === "string" &&
      staticStringPattern(lowerer, decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern)
    )
  ) {
    {
      lowerer.pushDiag(
        unsupportedNativeExecutionDiag(
          `destructuring '${lowerer.fmt(init.type)}' values through JavaScript wrapper coercion`,
          locOf(decl),
        ),
      );
      throw new PoisonError();
    }
  }
  // A unit-typed source in a JavaScript file (`const [a] = null`,
  // `const { a } = undefined`): the IR has no standalone unit value, so
  // the hidden source temp cannot hold it. The checked-dynamic form of
  // the same value can, and the pattern lowering below throws Node's
  // destructuring TypeError before any binding, spelled the way V8
  // spells the source. A call whose inferred return type is `void` holds
  // `undefined` at run time, so it takes the undefined arm the same way
  // (and never gives the temp a `void` slot, which has no LLVM type).
  const unitSource =
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    (isUnitType(init.type) || init.type.kind === "void")
      ? init.type.kind === "void"
        ? "undefinedT"
        : (init.type.kind as "nullT" | "undefinedT")
      : null;
  if (unitSource !== null) init = lowerer.coerceToExpected(init, DYN);
  const out: IrStmt[] = [];
  const proxySource = isProxyIdentitySource(lowerer, decl.initializer);
  const revocableSource = isProxyRevocableSource(lowerer, decl.initializer);
  const keepDynElement = (el: ts.BindingElement): boolean =>
    proxyBindingElementKeepsDyn(el, proxySource, revocableSource);
  // A `proxy` member taken from a `Proxy.revocable` record is itself a Proxy
  // identity: later spreads and typed reads of that binding must keep the
  // live proxy instead of copying its target.
  if (revocableSource && ts.isObjectBindingPattern(decl.name)) {
    for (const el of decl.name.elements.nodes) {
      if (el.dotDotDotToken) continue;
      const key = el.propertyName ?? el.name;
      if (!(ts.isIdentifier(key) && key.text === "proxy")) continue;
      if (!ts.isIdentifier(el.name)) continue;
      const proxySymbol = lowerer.checker.getSymbolAtLocation(el.name);
      if (proxySymbol !== undefined) lowerer.proxyValueSymbols.add(proxySymbol);
    }
  }
  // V8's destructuring TypeError spells STATIC sources: an identifier
  // source reads "<name> is not iterable", an identifier-callee call
  // "<name> is not a function or its return value is not iterable";
  // everything else (property reads, method calls, parameters) gets the
  // runtime kind wording — exactly V8's CallPrinter behavior. The DYN
  // pattern arm and the unit arms of a narrowed union consume this. A
  // bare `null` literal is the one static source V8 spells without a
  // name ("null is not iterable"); a parenthesized one gets the generic
  // runtime wording, so only the bare keyword qualifies.
  const src = decl.initializer!;
  const dynSpell = ts.isIdentifier(src)
    ? `${src.text} is not iterable`
    : ts.isCallExpression(src) && ts.isIdentifier(src.expression)
      ? `${src.expression.text} is not a function or its return value is not iterable`
      : unitSource === "nullT" && src.kind === ts.SyntaxKind.NullKeyword
        ? "null is not iterable"
        : undefined;
  // JS: a union source with exactly ONE destructurable arm beside unit
  // arms (`nameAndArgs.match(re)` — `RegExpMatchArray | null`, the
  // always-matches idiom) destructures through a VALIDATED narrow: the
  // unit arms throw Node's TypeError, through the checks a dyn source
  // takes (RequireObjectCoercible for an object pattern, GetIterator for
  // an array pattern). An object pattern whose source has no V8
  // spelling keeps the fence. TypeScript keeps the fence: narrowing
  // first is the annotated fix. An object pattern over a union with
  // several data arms beside its unit arms (`number | Entry | null`)
  // checks the unit arms the same way and reads the keys from the union.
  if (isJsSourceFile(ts.getSourceFileOfNode(decl)) && init.type.kind === "union") {
    const def = lowerer.unions.get(init.type.unionId);
    const dataArms = (def?.arms ?? []).filter((a) => !isUnitType(a));
    const arm = dataArms[0];
    const single =
      dataArms.length === 1 && arm !== undefined && (arm.kind === "array" || arm.kind === "record");
    const several =
      dataArms.length > 1 &&
      ts.isObjectBindingPattern(decl.name) &&
      def !== undefined &&
      def.arms.some(isUnitType);
    if (def !== undefined && arm !== undefined && (single || several)) {
      const tag = def.arms.indexOf(arm);
      const unionId = init.type.unionId;
      const utmp = lowerer.declareHiddenLocal("%destrU", init.type);
      out.push({ kind: "varDecl", localId: utmp.id, init, loc });
      const uref: IrExpr = { kind: "varRef", localId: utmp.id, type: init.type, loc };
      // The failure branch holds one of the unit arms: the check reads it
      // as the dyn null or undefined it is, so the data arm needs no dyn
      // form (a record holding a generator has none).
      const unitValue = (): IrExpr => {
        const unitOf = (t: IrType): IrExpr =>
          lowerer.coerceToExpected(
            { kind: "unitLit", unit: t.kind === "nullT" ? "null" : "undefined", type: t, loc },
            DYN,
          );
        const units = def.arms.filter(isUnitType);
        const last = units[units.length - 1]!;
        return units.slice(0, -1).reduceRight<IrExpr>(
          (rest, t) => ({
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId,
              tag: def.arms.indexOf(t),
              negated: false,
              value: uref,
              type: BOOL,
              loc,
            },
            then: unitOf(t),
            else_: rest,
            type: DYN,
            loc,
          }),
          unitOf(last),
        );
      };
      const spelling = destrSpellingOf(src);
      const check: IrExpr | null = ts.isArrayBindingPattern(decl.name)
        ? {
            kind: "dynIterN",
            value: unitValue(),
            count: decl.name.elements.nodes.length,
            ...(dynSpell ? { notIterableMessage: dynSpell } : {}),
            type: DYN,
            loc,
          }
        : firstReadsWithDefault(decl.name as ts.ObjectBindingPattern)
          ? firstKeyRead(lowerer, decl.name as ts.ObjectBindingPattern, unitValue, loc)
          : spelling !== null
            ? {
                kind: "dynDestrCheck",
                value: unitValue(),
                spelling,
                ...firstPatternProp(lowerer, decl.name as ts.ObjectBindingPattern),
                type: DYN,
                loc,
              }
            : null;
      const unitArmTest = (): IrExpr =>
        def.arms
          .map((a, index): IrExpr | null =>
            isUnitType(a)
              ? {
                  kind: "unionIsTag",
                  unionId,
                  tag: index,
                  negated: false,
                  value: uref,
                  type: BOOL,
                  loc,
                }
              : null,
          )
          .filter((test): test is IrExpr => test !== null)
          .reduce((left, right) => ({ kind: "logical", op: "||", left, right, type: BOOL, loc }));
      out.push({
        kind: "if",
        cond: single
          ? {
              kind: "unionIsTag",
              unionId: init.type.unionId,
              tag,
              negated: true,
              value: uref,
              type: BOOL,
              loc,
            }
          : unitArmTest(),
        then: [
          ...(check !== null ? [{ kind: "exprStmt" as const, expr: check, loc }] : []),
          {
            kind: "runtimeFence",
            code: "SC1031",
            message: `destructuring a null/undefined value (Node throws TypeError here)`,
            loc,
          },
        ],
        else_: null,
        loc,
      });
      init = single
        ? { kind: "unionNarrow", unionId: init.type.unionId, tag, value: uref, type: arm, loc }
        : uref;
    }
  }
  const groupsSource = matchGroupsPatternSource(
    lowerer,
    decl.name,
    init,
    () => matchResultNamedGroupsOf(lowerer, decl.initializer!),
    loc,
  );
  if (groupsSource !== null) init = groupsSource;
  const tmp = lowerer.declareHiddenLocal("%destr", init.type);
  out.push({ kind: "varDecl", localId: tmp.id, init, loc });
  // A TypeScript `any` source destructured through its checked-dynamic
  // value: RequireObjectCoercible with V8's own TypeError ("Cannot
  // destructure property 'a' of 'f(...)' as it is null.") for the source
  // spellings the assignment form reproduces; other sources are refused,
  // as in the assignment form. A JavaScript object pattern over a dyn
  // source checks the source first in the same way when V8 can spell it,
  // so a null or undefined source throws Node's message before any key
  // is read or evaluated; other sources keep their per-read errors. V8
  // skips the check when the first element has a default and a static
  // key: the read of that key throws ("Cannot read properties of null
  // (reading 'a')"), and so does the lowering's.
  // A unit-typed null source needs no spelling machinery: V8 names the
  // literal itself, "null", whether or not it is parenthesized (an
  // `undefined` source is an identifier and spells itself).
  const sourceSpelling =
    destrSpellingOf(decl.initializer) ??
    (unitSource === "nullT" && isNullLiteralSource(decl.initializer) ? "null" : null);
  const jsSourceCheck =
    init.type.kind === "dyn" &&
    ts.isObjectBindingPattern(decl.name) &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    sourceSpelling !== null;
  if (
    (jsSourceCheck ||
      (init.type.kind === "dyn" &&
        ts.isObjectBindingPattern(decl.name) &&
        !isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        lowerer.anyOrigin(decl.initializer))) &&
    !firstReadsWithDefault(decl.name as ts.ObjectBindingPattern)
  ) {
    const spelling = sourceSpelling;
    if (spelling === null) {
      lowerer.unsupported(
        "SC1031",
        decl.initializer,
        "destructuring declaration from an `any` source whose expression spelling is unsupported (use a variable, ordinary property chain, or ordinary call)",
      );
    }
    out.push({
      kind: "exprStmt",
      expr: {
        kind: "dynDestrCheck",
        value: { kind: "varRef", localId: tmp.id, type: init.type, loc },
        spelling,
        ...firstPatternProp(lowerer, decl.name as ts.ObjectBindingPattern),
        type: init.type,
        loc,
      },
      loc,
    });
  }
  lowerer.lowerBindingPattern(
    decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern,
    () => ({ kind: "varRef", localId: tmp.id, type: init.type, loc }),
    init.type,
    isLet,
    out,
    dynSpell,
    parseArgsDynObject,
    keepDynElement,
  );
  return out;
}

/** `const { groups } = re.exec(s)!` / `const { groups: { year } } = m`
 * — every pattern element binds `groups` off a match row whose regex is
 * statically known. The slice (or a JavaScript callback's dynamic row)
 * has no record shape of its own, so the groups projection
 * (lowerGroupsProjection — the same record `m.groups` reads produce)
 * wraps one level in a synthesized `{ groups: ... }` record and the
 * ordinary record destructure serves the pattern — aliases and nested
 * patterns included. Only named-group regexes take the wrap: a
 * group-less regex destructures `groups: undefined` in Node (a nested
 * pattern then throws), which the fence reports honestly instead. Null
 * when the pattern or the row does not qualify. */
export function matchGroupsPatternSource(
  lowerer: Lowerer,
  pattern: ts.BindingName,
  row: IrExpr,
  groupsOf: () => { name: string; index: number }[] | null,
  loc: SrcLoc,
): IrExpr | null {
  if (
    !ts.isObjectBindingPattern(pattern) ||
    pattern.elements.nodes.length === 0 ||
    !(row.type.kind === "dyn"
      ? isJsSourceFile(ts.getSourceFileOfNode(pattern))
      : isMatchSliceType(lowerer, row.type)) ||
    !pattern.elements.nodes.every((el) => {
      if (el.dotDotDotToken !== undefined || el.name === undefined) return false;
      const prop = el.propertyName;
      if (prop === undefined) return ts.isIdentifier(el.name) && el.name.text === "groups";
      return (ts.isIdentifier(prop) || ts.isStringLiteral(prop)) && prop.text === "groups";
    })
  )
    return null;
  const groups = groupsOf();
  if (groups === null || groups.length === 0) return null;
  const proj = lowerGroupsProjection(lowerer, row, groups, loc);
  const outerShape = lowerer.shapes.intern(
    [{ name: "groups", type: proj.type }],
    false,
    undefined,
    ["groups"],
  );
  return {
    kind: "recordLit",
    fields: [{ name: "groups", value: proj }],
    type: { kind: "record", shapeId: outerShape },
    loc,
  };
}

/** One pattern level: emits a declaration (or global assignment) per
 * bound name, recursing through hidden temps for nested patterns. */
export function lowerBindingPattern(
  lowerer: Lowerer,
  pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  srcType: IrType,
  isLet: boolean,
  out: IrStmt[],
  dynSpell?: string,
  allowDynObject = false,
  keepDynElement?: (el: ts.BindingElement) => boolean,
): void {
  if (ts.isObjectBindingPattern(pattern)) {
    const patternType = lowerer.typeOf(pattern);
    const patternSymbol = patternType.getSymbol();
    allowDynObject ||=
      patternSymbol !== undefined &&
      ts.symbolName(patternSymbol) === "SegmentData" &&
      lowerer.isStdlibSymbol(patternSymbol);
    allowDynObject ||=
      (patternType.flags & ts.TypeFlags.Object) !== 0 &&
      lowerer.mapTypeOf(patternType)?.kind === "dyn";
    allowDynObject ||= (patternType.flags & ts.TypeFlags.Any) !== 0;
  }
  const present = patternSourceValue(
    lowerer,
    srcRef(),
    ts.isArrayBindingPattern(pattern),
    out,
    locOf(pattern),
    dynSpell,
  );
  if (!typeEquals(present.type, srcType)) {
    lowerer.lowerBindingPattern(
      pattern,
      () => present,
      present.type,
      isLet,
      out,
      dynSpell,
      allowDynObject,
      keepDynElement,
    );
    return;
  }
  if (ts.isArrayBindingPattern(pattern)) {
    lowerer.fenceStaticHeadersIteration(pattern);
    if (
      srcType.kind === "union" &&
      lowerer.unions
        .get(srcType.unionId)
        ?.arms.every(
          (arm) =>
            arm.kind === "array" ||
            arm.kind === "string" ||
            (arm.kind === "record" && lowerer.shapes.get(arm.shapeId)?.tuple === true),
        ) &&
      lowerer.unions.get(srcType.unionId)!.arms.some((arm) => arm.kind !== "string")
    ) {
      for (let i = 0; i < pattern.elements.nodes.length; i++) {
        const el = pattern.elements.nodes[i]!;
        if (ts.isOmittedExpression(el) || el.name === undefined) continue;
        if (el.dotDotDotToken)
          lowerer.unsupported("SC1031", el, "rest elements over a union of array or tuple layouts");
        const loc = locOf(el);
        let value = unionArrayValueRead(lowerer, srcRef(), numLit(i, loc), loc, (text) =>
          strCharsCall(text, loc),
        );
        if (!value)
          lowerer.unsupported(
            "SC1031",
            el,
            "array or tuple union elements without a common native representation",
          );
        if (el.initializer) value = applyBindingDefault(lowerer, el, value);
        lowerer.bindPatternTarget(el.name, value, isLet, out);
      }
      return;
    }
    // Tuple sources: each position is a field read of the tuple's record
    // shape — the positional twin of object destructuring below.
    const tupleShape = srcType.kind === "record" ? lowerer.shapes.get(srcType.shapeId) : undefined;
    if (srcType.kind === "record" && tupleShape?.tuple) {
      pattern.elements.nodes.forEach((el, i) => {
        // Holes: OmittedExpression in 5.9.3, a nameless BindingElement in
        // 7 (parity finding 2) — either way the position is skipped.
        if (ts.isOmittedExpression(el) || el.name === undefined) return;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          // `[head, ...rest]` over a TUPLE: the tail packs FRESH under
          // the checker's own rest type — a tuple record of the
          // remaining positions, or an array when the checker widens
          // them. JS's surplus packing is a fresh array too, so mutation
          // through the rest binding never reaches the source; nested
          // rest patterns (`[...[a, b]]`) destructure the packed tail.
          lowerer.bindPatternTarget(
            el.name,
            tupleRestValue(lowerer, el, srcRef, srcType, tupleShape, i),
            isLet,
            out,
          );
          return;
        }
        const fieldType = tupleShape.fields.find((f) => f.name === String(i))?.type;
        if (!fieldType) {
          // tsc rejects patterns longer than the tuple; `as` smuggling
          // lands here — except a DEFAULTED position, where tsc types
          // the binding from the default and JS always takes it (the
          // read past the tuple is undefined).
          if (el.initializer) {
            const bodyT = patternBindingType(lowerer, el.name);
            if (bodyT && bodyT.kind !== "void") {
              lowerer.bindPatternTarget(
                el.name,
                lowerer.lowerExprExpecting(el.initializer, bodyT),
                isLet,
                out,
              );
              return;
            }
          }
          lowerer.unsupported("SC1031", el, "destructuring past the end of a tuple");
        }
        let value: IrExpr = {
          kind: "recordGet",
          obj: srcRef(),
          shapeId: srcType.shapeId,
          field: String(i),
          type: fieldType,
          loc,
        };
        // Tuple positions always exist, so the default fires exactly
        // when the position holds the undefined arm (JS's rule — null
        // never triggers it); on positions with no undefined arm the
        // default is dead code and never evaluates, exactly JS.
        if (el.initializer) value = applyBindingDefault(lowerer, el, value);
        lowerer.bindPatternTarget(el.name, value, isLet, out);
      });
      return;
    }
    // Class iterables (`var [a, b] = new SymbolIterator`): one protocol
    // step per pattern position, in order — holes consume a step too,
    // exactly JS. The value field binds WITHOUT a done test: a position
    // past a TERMINATING iterator's end binds the final result's value
    // where Node binds undefined (numbered divergence — the corpus
    // shape, `done: false` self-iterators, never terminates).
    {
      const citPat = lowerer.classIteratorOf(srcType);
      if (citPat) {
        const loc = locOf(pattern);
        const it = lowerer.declareHiddenLocal("%dit", citPat.iterT);
        out.push({
          kind: "varDecl",
          localId: it.id,
          init: lowerer.classIteratorOpenCall(citPat, srcRef(), loc),
          loc,
        });
        const itRef = (): IrExpr => ({ kind: "varRef", localId: it.id, type: citPat.iterT, loc });
        for (const el of pattern.elements.nodes) {
          const stepLoc = locOf(el);
          const step = lowerer.classIteratorNextCall(citPat, itRef(), null, stepLoc);
          if (ts.isOmittedExpression(el) || el.name === undefined) {
            out.push({ kind: "exprStmt", expr: step, loc: stepLoc });
            continue;
          }
          if (el.dotDotDotToken) {
            // `[a, ...rest]`: the tail drains whatever the OPEN iterator
            // still yields — a fresh array, JS's surplus packing.
            lowerer.bindPatternTarget(
              el.name,
              lowerer.classIteratorRestDrainCall(citPat, itRef(), stepLoc),
              isLet,
              out,
            );
            continue;
          }
          if (el.initializer) {
            lowerer.unsupported("SC1031", el, "binding defaults over class iterables");
          }
          const rl = lowerer.declareHiddenLocal("%dir", citPat.resultT);
          out.push({ kind: "varDecl", localId: rl.id, init: step, loc: stepLoc });
          const value: IrExpr = {
            kind: "recordGet",
            obj: { kind: "varRef", localId: rl.id, type: citPat.resultT, loc: stepLoc },
            shapeId: citPat.resultT.shapeId,
            field: "value",
            type: citPat.valueT,
            loc: stepLoc,
          };
          lowerer.bindPatternTarget(el.name, value, isLet, out);
        }
        return;
      }
    }
    // STRING sources (`const [a, b] = str`): array destructuring walks
    // the STRING ITERATOR — code points, astral characters whole —
    // which is Array.from(string)'s own machinery (str.codePoints), so the
    // source splits once into a hidden chars array and the pattern
    // lowers as an array pattern over string[]. Positions, holes,
    // defaults (with the bounds test), rest (the remaining code points
    // pack fresh — JS's surplus packing builds a new array too), and
    // nested patterns all ride the array machinery below — which also
    // means a position past the LAST code point inherits the array
    // divergence (the read traps where JS binds undefined; a DEFAULTED
    // position carries its bounds test and fires exactly there).
    // Callers vetted the source as a checker-typed string: an IR string
    // the checker types otherwise fences before reaching here.
    if (srcType.kind === "string") {
      const loc = locOf(pattern);
      const charsT = arrayOf(STRING);
      const chars = lowerer.declareHiddenLocal("%dchars", charsT);
      out.push({
        kind: "varDecl",
        localId: chars.id,
        init: strCharsCall(srcRef(), loc),
        loc,
      });
      lowerer.lowerBindingPattern(
        pattern,
        () => ({ kind: "varRef", localId: chars.id, type: charsT, loc }),
        charsT,
        isLet,
        out,
      );
      return;
    }
    // DYN sources (`const [a, b] = d` over a dyn value, `([_, code]) =>`
    // params destructuring dyn callback arguments — the suite harness's
    // _expectWarning shapes): the source packs ONCE through the spread
    // walk (dyn.iterPack — arrays element-by-element, strings by code
    // point, bytes by byte; every other kind throws V8's destructuring
    // TypeError, the compile-time spelling when the source has one),
    // then positions bind the pack's index keys as dyn values — reads
    // past the end bind undefined, exactly JS. Defaults fire on the checked-dynamic tree
    // undefined (JS's rule); rest elements keep the fence (surplus
    // packing over the checked-dynamic tree needs a slice the IR does not spell yet).
    if (srcType.kind === "dyn") {
      const loc = locOf(pattern);
      const pack = lowerer.declareHiddenLocal("%dpack", DYN);
      out.push({
        kind: "varDecl",
        localId: pack.id,
        init: pattern.elements.nodes.some(
          (element) => ts.isBindingElement(element) && element.dotDotDotToken,
        )
          ? {
              kind: "libCall",
              fn: "dyn.destructureRest",
              args: [srcRef(), { kind: "strLit", value: dynSpell ?? "", type: STRING, loc }],
              type: DYN,
              loc,
            }
          : {
              kind: "dynIterN",
              value: srcRef(),
              count: pattern.elements.nodes.length,
              ...(dynSpell ? { notIterableMessage: dynSpell } : {}),
              type: DYN,
              loc,
            },
        loc,
      });
      pattern.elements.nodes.forEach((el, i) => {
        if (ts.isOmittedExpression(el) || el.name === undefined) return; // hole: the position skips
        const elLoc = locOf(el);
        if (el.dotDotDotToken) {
          lowerer.bindPatternTarget(
            el.name,
            {
              kind: "dynInvoke",
              recv: varRef(pack.id, DYN, elLoc),
              method: "slice",
              calleeName: "Array.prototype.slice",
              args: [lowerer.coerceToExpected(numLit(i, elLoc), DYN)],
              type: DYN,
              loc: elLoc,
            },
            isLet,
            out,
          );
          return;
        }
        let value: IrExpr = {
          kind: "dynKeyGet",
          key: { kind: "strLit", value: String(i), type: STRING, loc: elLoc },
          value: { kind: "varRef", localId: pack.id, type: DYN, loc: elLoc },
          type: DYN,
          loc: elLoc,
        };
        if (el.initializer) {
          // The default fires exactly on the dyn undefined (JS's rule),
          // its value converting into the checked-dynamic tree like any dyn-slot value.
          const rl = lowerer.declareHiddenLocal("%delem", DYN);
          out.push({ kind: "varDecl", localId: rl.id, init: value, loc: elLoc });
          const dflt = lowerer.coerceInto(el.initializer, lowerer.lowerExpr(el.initializer), DYN);
          if (dflt.type.kind !== "dyn") {
            lowerer.unsupported(
              "SC1031",
              el.initializer,
              `defaults of '${lowerer.fmt(dflt.type)}' type over checked-dynamic sources (the value cannot convert into the checked-dynamic tree)`,
            );
          }
          value = {
            kind: "ternary",
            cond: {
              kind: "dynTest",
              test: "undefined",
              value: varRef(rl.id, DYN, elLoc),
              type: BOOL,
              loc: elLoc,
            },
            then: dflt,
            else_: varRef(rl.id, DYN, elLoc),
            type: DYN,
            loc: elLoc,
          };
        }
        lowerer.bindPatternTarget(el.name, value, isLet, out);
      });
      return;
    }
    // Represented typed arrays are dense numeric iterables. Destructuring
    // reads their elements in index order; a rest binding drains to a
    // fresh number[] (never another typed array), exactly the iterator
    // protocol's Array accumulation.
    if (srcType.kind === "bytes") {
      pattern.elements.nodes.forEach((el, i) => {
        if (ts.isOmittedExpression(el) || el.name === undefined) return;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          if (el.initializer) {
            lowerer.unsupported("SC1031", el, "defaults on rest elements");
          }
          const all: IrExpr = {
            kind: "bytesIntrinsic",
            method: "toArray",
            receiver: srcRef(),
            args: [],
            type: arrayOf(F64),
            loc,
          };
          const value: IrExpr = {
            kind: "arrIntrinsic",
            method: "slice",
            receiver: all,
            args: [{ kind: "numLit", value: i, type: F64, loc }],
            type: arrayOf(F64),
            loc,
          };
          lowerer.bindPatternTarget(el.name, value, isLet, out);
          return;
        }
        let value: IrExpr = {
          kind: "bytesIntrinsic",
          method: "get",
          receiver: srcRef(),
          args: [{ kind: "numLit", value: i, type: F64, loc }],
          type: F64,
          loc,
        };
        if (el.initializer) {
          value = arrayPositionDefault(lowerer, el, value, srcRef, i, F64, out);
        }
        lowerer.bindPatternTarget(el.name, value, isLet, out);
      });
      return;
    }
    // Map and Set sources (`const [[k, v], ...rest] = map`): the iterator
    // yields the collection's entries (Map pairs) or values in order, so
    // the source snapshots ONCE into that array — the spread's own
    // machinery — and the pattern lowers as an array pattern over it,
    // like the string case above. Element defaults keep a fence: they
    // run between iterator steps and could mutate the live collection.
    if (srcType.kind === "map" || srcType.kind === "set") {
      const defaulted = pattern.elements.nodes.find(
        (el): el is ts.BindingElement =>
          ts.isBindingElement(el) && el.initializer !== undefined && !el.dotDotDotToken,
      );
      if (defaulted)
        lowerer.unsupported("SC1031", defaulted, "binding defaults over Map/Set sources");
      const snapshot = lowerCollectionSpread(
        lowerer,
        srcRef(),
        pattern as unknown as ts.Expression,
      );
      if (snapshot && snapshot.type.kind === "array") {
        const loc = locOf(pattern);
        const snapshotT = snapshot.type;
        const entries = lowerer.declareHiddenLocal("%dentries", snapshotT);
        out.push({ kind: "varDecl", localId: entries.id, init: snapshot, loc });
        lowerer.lowerBindingPattern(
          pattern,
          () => ({ kind: "varRef", localId: entries.id, type: snapshotT, loc }),
          snapshotT,
          isLet,
          out,
        );
        return;
      }
    }
    if (srcType.kind !== "array") {
      lowerer.unsupported(
        "SC1031",
        pattern,
        `array destructuring of non-array values (the source is ${srcType.kind}-typed)`,
      );
    }
    // JS's array iterator latches: once a positional read finds the index
    // past the end, every later position is undefined however much an
    // earlier default's side effects grew the source. A pattern whose
    // element can run program code carries a hidden `%destrDone` flag from
    // that element on (arrayLatchStart): its own step latches before its
    // default or nested pattern runs, so a later position never sees what
    // that code appended. The pure positions before it keep their plain
    // reads.
    const latchStart = arrayLatchStart(
      pattern.elements.nodes.map((el) => {
        if (ts.isOmittedExpression(el) || el.name === undefined)
          return { readable: false, runsUserCode: false };
        return { readable: true, runsUserCode: bindingElementRunsUserCode(lowerer, el) };
      }),
    );
    const done = latchStart < 0 ? null : declareDestructuringDoneFlag(lowerer, locOf(pattern), out);
    pattern.elements.nodes.forEach((el, i) => {
      const loc = locOf(el);
      const inRange =
        done !== null && i >= latchStart
          ? destructuringPositionInRange(
              lowerer,
              out,
              done,
              () => arrayLengthRead(srcRef(), loc),
              i,
              loc,
            )
          : null;
      if (ts.isOmittedExpression(el) || el.name === undefined) return;
      // Array rest drains values from the iterator, so holes become
      // present undefined in the fresh tail. Nested rest patterns then
      // destructure that materialized copy. A done iterator's tail is
      // empty whatever the source grew to.
      if (el.dotDotDotToken) {
        if (el.initializer) {
          lowerer.unsupported("SC1031", el, "defaults on rest elements"); // tsc rejects; defensive
        }
        let value = arrayRestValue(srcRef(), i, srcType, loc);
        if (inRange) {
          value = {
            kind: "ternary",
            cond: inRange,
            then: value,
            else_: { kind: "arrayLit", elems: [], type: srcType, loc },
            type: srcType,
            loc,
          };
        }
        lowerer.bindPatternTarget(el.name, value, isLet, out);
        return;
      }
      const position: IrExpr = { kind: "numLit", value: i, type: F64, loc };
      let value: IrExpr = lowerSafeIndexRead(
        lowerer,
        srcRef() as IrExpr & { type: { kind: "array" } },
        position,
        loc,
      ) ?? {
        kind: "arrayGet",
        arr: srcRef(),
        index: position,
        type: srcType.elem,
        loc,
      };
      if (inRange) value = latchedArrayRead(lowerer, value, inRange) ?? value;
      // An array position may also sit PAST THE END — JS reads undefined
      // there and the default fires, where scriptc's plain array read
      // traps — so a defaulted position carries its own bounds test.
      if (el.initializer) {
        value = arrayPositionDefault(
          lowerer,
          el,
          value,
          srcRef,
          i,
          srcType.elem,
          out,
          inRange ?? undefined,
        );
      }
      lowerer.bindPatternTarget(el.name, value, isLet, out);
    });
    return;
  }
  if (pattern.elements.nodes.length === 0) {
    // `var {} = e`, `for (const {} of ns)`: RequireObjectCoercible and
    // nothing else — a pure no-op past the source's own evaluation for
    // every statically non-nullish kind, record or not (the assignment
    // path's rule); possibly-nullish sources would throw in JS and keep
    // a fence.
    //
    // A CHECKED-DYNAMIC source still owes that step at runtime: an empty
    // object pattern over null/undefined throws RequireObjectCoercible,
    // and an empty array pattern throws GetIterator's "is not iterable".
    // Nothing else about the pattern is observable, so the fence is the
    // whole lowering.
    if (srcType.kind === "dyn") {
      const unitLoc = locOf(pattern);
      const isObject = ts.isObjectBindingPattern(pattern);
      for (const unit of ["null", "undefined"] as const) {
        // V8 describes an argument-derived source by its type ("object
        // null"); a bare non-empty pattern names its source instead, but
        // those reads throw on their own before this check could fire.
        const described = unit === "null" ? "object null" : "undefined";
        const message = isObject
          ? `Cannot destructure '${described}' as it is ${unit}.`
          : `${described} is not iterable (cannot read property Symbol(Symbol.iterator))`;
        out.push({
          kind: "if",
          cond: { kind: "dynTest", test: unit, value: srcRef(), type: BOOL, loc: unitLoc },
          then: [
            {
              kind: "exprStmt",
              expr: nodeThrowExpr(1, "", message, VOID, unitLoc),
              loc: unitLoc,
            },
          ],
          else_: null,
          loc: unitLoc,
        });
      }
      return;
    }
    if (
      isUnitType(srcType) ||
      (srcType.kind === "union" &&
        (lowerer.unions.get(srcType.unionId)?.arms.some(isUnitType) ?? true))
    ) {
      lowerer.unsupported(
        "SC1031",
        pattern,
        "empty-pattern destructuring from a possibly-nullish source (JS throws TypeError when it is null/undefined at runtime — narrow first)",
      );
    }
    return;
  }
  // A CHECKED-DYNAMIC source in a JavaScript file (`const { x } = anyValue`
  // — the Node-suite subscriber-payload idiom): each element is the
  // per-site dyn member read (dynKeyGet — Node's TypeError on a nullish
  // source, the undefined answer for absent members), with the JS
  // default applied exactly when the read answers undefined (lazily,
  // like a defaulted parameter). Bindings are dyn (the checker's `any`),
  // nested object patterns recurse through this same branch. TS files
  // keep the fence — annotations exist there. node:util.parseArgs is the
  // scoped TypeScript exception: its declared result/token types are
  // deliberately carried by the checked-dynamic tree, so their ordinary
  // object patterns use the same exact keyed-read desugar.
  if (
    srcType.kind === "union" &&
    isJsSourceFile(ts.getSourceFileOfNode(pattern)) &&
    lowerer.dynConvertible(srcType)
  ) {
    lowerer.lowerBindingPattern(
      pattern,
      () => lowerer.coerceToExpected(srcRef(), DYN),
      DYN,
      isLet,
      out,
      dynSpell,
      allowDynObject,
    );
    return;
  }
  // A class in a JavaScript file, destructured through its own name
  // (`const { ANY, parse } = Comparator`): each element is the static
  // read `Comparator.ANY` — the static getter, field or method as Node
  // reads it, with the element's default applied when the read answers
  // undefined. Other class-valued sources keep the refusal below.
  if (
    srcType.kind === "classval" &&
    ts.isObjectBindingPattern(pattern) &&
    isJsSourceFile(ts.getSourceFileOfNode(pattern)) &&
    lowerClassValuePattern(lowerer, pattern, isLet, out)
  )
    return;
  if (srcType.kind === "dyn") {
    // A runtime computed first key evaluates after RequireObjectCoercible:
    // a nullish source throws before the key's side effects run. Later
    // keys follow a read that already threw.
    if (ts.isObjectBindingPattern(pattern) && startsWithRuntimeKey(lowerer, pattern)) {
      const loc = locOf(pattern);
      for (const unit of ["null", "undefined"] as const) {
        out.push({
          kind: "if",
          cond: { kind: "dynTest", test: unit, value: srcRef(), type: BOOL, loc },
          then: [
            {
              kind: "exprStmt",
              expr: nodeThrowExpr(1, "", `Cannot read properties of ${unit}`, VOID, loc),
              loc,
            },
          ],
          else_: null,
          loc,
        });
      }
    }
    // A rest element excludes every sibling key, including one a computed
    // key evaluated at its own element position: `const { [key]: a, ...r }`.
    // The saved ToPropertyKey result is reused, so the expression and its
    // conversion run once and a symbol key still compares by identity.
    const computedKeys = new Map<ts.BindingElement, IrExpr>();
    for (const el of pattern.elements.nodes) {
      if (el.name === undefined) continue;
      const loc = locOf(el);
      if (el.dotDotDotToken) {
        const keys: IrExpr[] = [];
        for (const sibling of pattern.elements.nodes) {
          if (sibling === el || sibling.dotDotDotToken) continue;
          const evaluatedKey = computedKeys.get(sibling);
          if (evaluatedKey !== undefined) {
            keys.push(evaluatedKey);
            continue;
          }
          const key = sibling.propertyName ?? sibling.name;
          const name =
            ts.isIdentifier(key) ||
            ts.isStringLiteralLike(key) ||
            ts.isNumericLiteral(key) ||
            ts.isComputedPropertyName(key)
              ? patternKeyNameOf(lowerer, key as ts.PropertyName)
              : null;
          if (name === null)
            lowerer.unsupported("SC1031", sibling, "rest bindings beside runtime computed keys");
          keys.push({
            kind: "dynFrom",
            value: { kind: "strLit", value: name, type: STRING, loc },
            type: DYN,
            loc,
          });
        }
        lowerer.bindPatternTarget(
          el.name,
          {
            kind: "libCall",
            fn: "dyn.objectRest",
            args: [srcRef(), { kind: "dynArrLit", elems: keys, type: DYN, loc }],
            type: DYN,
            loc,
          },
          isLet,
          out,
          allowDynObject,
          keepDynElement?.(el) ?? false,
        );
        continue;
      }
      const prop = el.propertyName ?? el.name;
      const propName =
        ts.isIdentifier(prop) ||
        ts.isComputedPropertyName(prop) ||
        ts.isStringLiteralLike(prop) ||
        ts.isNumericLiteral(prop)
          ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
          : null;
      // A runtime computed key (`{ [name]: v }`) reads the live property.
      const runtime =
        propName === null && ts.isComputedPropertyName(prop)
          ? runtimeKeyPatternRead(lowerer, prop.expression, srcRef(), out, loc)
          : null;
      if (propName === null && runtime === null) {
        lowerer.unsupported(
          "SC1031",
          el,
          "destructuring with computed keys that do not fold to one property name",
        );
      }
      if (runtime !== null) computedKeys.set(el, runtime.key);
      let value: IrExpr = runtime?.value ?? {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: propName!, type: STRING, loc },
        value: srcRef(),
        type: DYN,
        loc,
      };
      if (el.initializer) {
        // The default fires exactly on the undefined read, evaluated
        // lazily (the ternary arm), like a defaulted dyn parameter.
        const readTmp = lowerer.declareHiddenLocal("%destr", DYN);
        out.push({ kind: "varDecl", localId: readTmp.id, init: value, loc });
        const readRef: IrExpr = { kind: "varRef", localId: readTmp.id, type: DYN, loc };
        value = {
          kind: "ternary",
          cond: { kind: "dynTest", test: "undefined", value: readRef, type: BOOL, loc },
          then: lowerer.coerceInto(el.initializer, lowerer.lowerExpr(el.initializer), DYN),
          else_: readRef,
          type: DYN,
          loc,
        };
      }
      lowerer.bindPatternTarget(
        el.name,
        value,
        isLet,
        out,
        allowDynObject,
        keepDynElement?.(el) ?? false,
      );
    }
    return;
  }
  // A CLASS-INSTANCE source (`const { previous, next } = path` —
  // the path-walker idiom): the desugar IS JS's — one member read
  // per element, left to right, at the element's pattern position:
  // declared fields read their slots and accessor properties call
  // their getters through the same fieldGetExpr dispatch as dotted
  // reads (base-chain accessors and setter-only rejections resolve
  // identically). Rest elements, methods, and names no class on the
  // chain declares keep named fences (a detached method would lose its
  // receiver without an error; JS binds the prototype function).
  if (srcType.kind === "object") {
    const info =
      lowerer.classes.get(srcType.className) ?? lowerer.flushDeferredClass(srcType.className);
    if (info) {
      for (const el of pattern.elements.nodes) {
        if (el.name === undefined) continue;
        const loc = locOf(el);
        if (el.dotDotDotToken) {
          // `{ a, ...rest }` over a class instance: the remaining
          // instance FIELDS pack fresh (classInstanceRestValue — JS's
          // CopyDataProperties copies own enumerable properties, which
          // for a class instance are exactly the fields).
          const consumed = new Set<string>();
          for (const sib of pattern.elements.nodes) {
            if (sib === el || sib.name === undefined || sib.dotDotDotToken) continue;
            const keyNode = sib.propertyName ?? (ts.isIdentifier(sib.name) ? sib.name : null);
            if (keyNode === null) continue; // defensive: a pattern target always carries a propertyName
            const folded = patternKeyNameOf(lowerer, keyNode);
            if (folded === null) {
              lowerer.unsupported(
                "SC1031",
                el,
                "rest bindings beside computed keys (the consumed set is a runtime fact)",
              );
            }
            consumed.add(folded);
          }
          lowerer.bindPatternTarget(
            el.name,
            classInstanceRestValue(
              lowerer,
              el,
              srcRef,
              srcType,
              info,
              consumed,
              patternBindingType(lowerer, el.name),
            ),
            isLet,
            out,
          );
          continue;
        }
        const prop = el.propertyName ?? el.name;
        const propName =
          ts.isIdentifier(prop) ||
          ts.isComputedPropertyName(prop) ||
          ts.isStringLiteralLike(prop) ||
          ts.isNumericLiteral(prop)
            ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
            : null;
        if (propName === null) {
          lowerer.unsupported(
            "SC1031",
            el,
            "destructuring with computed keys that do not fold to one property name",
          );
        }
        const fieldType = info.fields.get(propName);
        const getF = fieldType === undefined ? lowerer.findMethodOn(info, `get:${propName}`) : null;
        const setF = fieldType === undefined ? lowerer.findMethodOn(info, `set:${propName}`) : null;
        let value: IrExpr;
        if (fieldType !== undefined) {
          value = lowerer.fieldGetExpr(
            {
              container: "class",
              obj: srcRef(),
              className: srcType.className,
              field: propName,
              fieldType,
            },
            loc,
            el,
          );
          // A read of a field an untyped delete can remove runs a prototype
          // getter when the field is absent: the default's ternary mentions
          // its operand twice (test + present arm), so evaluate it once, as
          // JS's GetValue does.
          if (el.initializer && !isSafeToRepeat(value)) {
            const got = lowerer.declareHiddenLocal("%dget", value.type);
            out.push({ kind: "varDecl", localId: got.id, init: value, loc });
            value = { kind: "varRef", localId: got.id, type: value.type, loc };
          }
        } else if (getF || setF) {
          value = lowerer.fieldGetExpr(
            {
              container: "accessor",
              obj: srcRef(),
              className: srcType.className,
              field: propName,
              fieldType: getF ? getF.sig.ret : setF!.sig.params[0]!.type,
            },
            loc,
            el,
          );
          // A defaulted GETTER result lands in a hidden temp first: the
          // default's ternary mentions its operand twice (test + present
          // arm), and JS calls the getter once per element.
          if (el.initializer) {
            const got = lowerer.declareHiddenLocal("%dget", value.type);
            out.push({ kind: "varDecl", localId: got.id, init: value, loc });
            value = { kind: "varRef", localId: got.id, type: value.type, loc };
          }
        } else if (
          classHasIndexSignature(info) &&
          !isCompiledPrototypeMember(lowerer, info, propName)
        ) {
          // A class with an index signature: a name no class on the chain
          // declares is the member read of that name, an own property of
          // the instance in its checked-dynamic view (absent reads
          // undefined).
          value = {
            kind: "dynKeyGet",
            value: lowerer.coerceToExpected(srcRef(), DYN),
            key: { kind: "strLit", value: propName, type: STRING, loc },
            type: DYN,
            loc,
          };
        } else {
          lowerer.unsupported(
            "SC1031",
            el,
            lowerer.findMethodOn(info, propName)
              ? `destructuring the method '${propName}' (a detached method loses its receiver — call it through the instance)`
              : `destructuring the property '${propName}' the class '${info.def.jsName ?? info.def.name}' does not declare`,
          );
        }
        if (el.initializer) value = applyBindingDefault(lowerer, el, value);
        lowerer.bindPatternTarget(el.name, value, isLet, out);
      }
      return;
    }
  }
  // A STRING source under an OBJECT pattern (`const { length } = str`):
  // JS reads through the wrapper object, whose one own DATA property is
  // `length` — the strLen intrinsic, exact, renames and (dead) defaults
  // included (length always exists and is never undefined, so a default
  // never evaluates — JS's rule). Everything else on the wrapper is a
  // prototype METHOD (detached, it loses its receiver) or absent (the
  // read is undefined, which the binding's type cannot hold) — named
  // fences either way; rest packs the wrapper's own INDICES (JS's
  // CopyDataProperties copies one property per code UNIT) and fences
  // naming that. Callers vetted the source as a checker-typed string.
  if (srcType.kind === "string") {
    for (const el of pattern.elements.nodes) {
      if (el.name === undefined) continue;
      const loc = locOf(el);
      if (el.dotDotDotToken) {
        lowerer.unsupported(
          "SC1031",
          el,
          "rest bindings over string sources (JS packs the wrapper's per-code-unit indices — split with [...s] instead)",
        );
      }
      const prop = el.propertyName ?? el.name;
      const propName =
        ts.isIdentifier(prop) ||
        ts.isComputedPropertyName(prop) ||
        ts.isStringLiteralLike(prop) ||
        ts.isNumericLiteral(prop)
          ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
          : null;
      if (propName === null) {
        lowerer.unsupported(
          "SC1031",
          el,
          "destructuring with computed keys that do not fold to one property name",
        );
      }
      if (propName !== "length") {
        lowerer.unsupported(
          "SC1031",
          el,
          Object.hasOwn(STR_METHODS, propName)
            ? `destructuring the method '${propName}' of a string (a detached method loses its receiver — call it through the value)`
            : `destructuring the property '${propName}' strings do not carry as data ('length' is the one own data property)`,
        );
      }
      let value: IrExpr = {
        kind: "strIntrinsic",
        method: "length",
        receiver: srcRef(),
        args: [],
        type: F64,
        loc,
      };
      if (el.initializer) value = applyBindingDefault(lowerer, el, value);
      lowerer.bindPatternTarget(el.name, value, isLet, out);
    }
    return;
  }
  if (
    srcType.kind === "array" &&
    isMatchSliceType(lowerer, srcType) &&
    isRegexMatchResultPattern(lowerer, pattern)
  ) {
    lowerMatchResultObjectPattern(lowerer, pattern, srcRef, srcType, isLet, out);
    return;
  }
  if (srcType.kind === "array" && isArrayPositionPattern(lowerer, pattern)) {
    lowerArrayPositionObjectPattern(lowerer, pattern, srcRef, srcType, isLet, out);
    return;
  }
  const nsSource = lowerer.sourceFileOfModuleNamespace(srcType);
  if (nsSource !== null) {
    lowerModuleNamespacePattern(lowerer, pattern, nsSource, isLet, out);
    return;
  }
  if (srcType.kind === "url") {
    lowerUrlObjectPattern(lowerer, pattern, srcRef, isLet, out);
    return;
  }
  if (
    srcType.kind === "union" &&
    !isJsSourceFile(ts.getSourceFileOfNode(pattern)) &&
    lowerer.unions
      .get(srcType.unionId)
      ?.arms.every((arm) => arm.kind === "record" || arm.kind === "object")
  ) {
    const arms = lowerer.unions.get(srcType.unionId)!.arms;
    if (!unionObjectPatternFits(lowerer, pattern, arms)) {
      // NARROW FIRST: the checker may have refined the union at this
      // very site (`if (u.kind === "a") { const { x } = u }`, an `in`
      // guard) while the IR value keeps the stored, wider union. Bind
      // the narrowed view once and destructure that.
      const view = narrowedUnionPatternSource(
        lowerer,
        pattern,
        present,
        srcType.unionId,
        locOf(pattern),
      );
      if (view !== null) {
        const tmp = lowerer.declareHiddenLocal("%destrN", view.type);
        out.push({ kind: "varDecl", localId: tmp.id, init: view, loc: locOf(pattern) });
        lowerer.lowerBindingPattern(
          pattern,
          () => ({ kind: "varRef", localId: tmp.id, type: view.type, loc: locOf(pattern) }),
          view.type,
          isLet,
          out,
          dynSpell,
          allowDynObject,
        );
        return;
      }
    }
    lowerUnionObjectPattern(lowerer, pattern, srcRef, srcType, isLet, out);
    return;
  }
  if (srcType.kind === "procStream") {
    lowerProcessStreamObjectPattern(lowerer, pattern, srcRef, isLet, out);
    return;
  }
  if (srcType.kind !== "record") {
    lowerer.unsupported(
      "SC1031",
      pattern,
      srcType.kind === "object"
        ? "object destructuring of class instances (read the fields directly — accessors make the desugar observable)"
        : `object destructuring of non-record values (the source is ${srcType.kind}-typed)`,
    );
  }
  const shape = lowerer.shapes.get(srcType.shapeId);
  if (!shape)
    throw new InternalCompilerError(`lowerer bug: destructuring unknown shape ${srcType.shapeId}`);
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue; // 7 spells elisions as nameless elements
    // `{ a, ...rest }`: the rest binds a FRESH record of the unconsumed
    // fields (JS's CopyDataProperties makes a fresh object too, own
    // enumerable values copied at destructure time), the checker's own
    // rest type naming exactly which fields remain.
    if (el.dotDotDotToken) {
      lowerer.bindPatternTarget(
        el.name,
        objectRestValue(lowerer, el, srcRef, srcType, shape),
        isLet,
        out,
      );
      continue;
    }
    const prop = el.propertyName ?? el.name;
    // Identifier keys spell themselves; string/numeric-literal and
    // FOLDABLE computed keys (`{ [k]: v }` where k's checker type
    // spells one property name — pure expressions only) resolve to the
    // same static field name tsc late-bound. Runtime-valued keys fence.
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (propName === null) {
      // A runtime computed key (`{ [name]: v }`): the keyed read of an
      // index-signature entry, of the declared field a literal-union key
      // names, or of a JavaScript record's live property.
      const runtimeRead = ts.isComputedPropertyName(prop)
        ? runtimeKeyPatternRead(lowerer, prop.expression, srcRef(), out, locOf(el))
        : null;
      if (runtimeRead === null) {
        lowerer.unsupported(
          "SC1031",
          el,
          "destructuring with computed keys that do not fold to one property name",
        );
      }
      const value = el.initializer
        ? applyBindingDefault(lowerer, el, runtimeRead.value)
        : runtimeRead.value;
      lowerer.bindPatternTarget(el.name, value, isLet, out);
      continue;
    }
    // An ACCESSOR property (%get:/%set: closure slots): the element's
    // read IS a getter call — once, at the element's pattern position
    // (JS reads destructured properties left to right). A setter-only
    // property keeps the read fence (Node binds undefined, which the
    // property's type cannot hold).
    const getSlotT = shape.fields.find((f) => f.name === `%get:${propName}`)?.type;
    if (getSlotT !== undefined || shape.fields.some((f) => f.name === `%set:${propName}`)) {
      if (getSlotT?.kind !== "func") {
        lowerer.unsupported(
          "SC1031",
          el,
          `destructuring the setter-only property '${propName}' (Node would bind undefined)`,
        );
      }
      const loc = locOf(el);
      const closure: IrExpr = {
        kind: "recordGet",
        obj: srcRef(),
        shapeId: srcType.shapeId,
        field: `%get:${propName}`,
        type: getSlotT,
        loc,
      };
      // The getter call IS the element's read; a default applies to its
      // RESULT exactly like a data field's (undefined-arm test, lazy).
      // The result lands in a hidden temp first: the default's ternary
      // mentions its operand twice (test + present arm), and the getter
      // must run ONCE (JS calls it once per element).
      let accessorValue: IrExpr = {
        kind: "callValue",
        callee: closure,
        args: [],
        type: getSlotT.ret,
        loc,
      };
      if (el.initializer) {
        const got = lowerer.declareHiddenLocal("%dget", accessorValue.type);
        out.push({ kind: "varDecl", localId: got.id, init: accessorValue, loc });
        accessorValue = applyBindingDefault(lowerer, el, {
          kind: "varRef",
          localId: got.id,
          type: accessorValue.type,
          loc,
        });
      }
      lowerer.bindPatternTarget(el.name, accessorValue, isLet, out);
      continue;
    }
    const fieldType = shape.fields.find((f) => f.name === propName)?.type;
    if (!fieldType && shape.indexValue !== undefined && !shape.tuple) {
      // An UNDECLARED key of an INDEX-SIGNATURE shape (`const { m, n, p }
      // = ....groups` over `{ [key: string]: string }` — the groups
      // record, `Record<string, T>` tables generally): the overflow-map
      // read, exactly the dot access's recordKeyGet — a missing key binds
      // the undefined arm (where a default applies like any field's).
      const loc = locOf(el);
      const readType =
        shape.indexValue.kind === "dyn"
          ? shape.indexValue
          : (lowerer.withUndefinedArmOf(shape.indexValue) ?? shape.indexValue);
      let value: IrExpr = {
        kind: "recordKeyGet",
        obj: srcRef(),
        shapeId: srcType.shapeId,
        key: { kind: "strLit", value: propName, type: STRING, loc },
        overflowOnly: true,
        type: readType,
        loc,
      };
      if (el.initializer) value = applyBindingDefault(lowerer, el, value);
      lowerer.bindPatternTarget(el.name, value, isLet, out);
      continue;
    }
    if (!fieldType && isJsSourceFile(ts.getSourceFileOfNode(el))) {
      // Inferred JavaScript shapes can omit optional own properties and
      // inherit values from their prototype. Read the live checked view.
      const loc = locOf(el);
      let value: IrExpr = {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(srcRef(), DYN),
        key: { kind: "strLit", value: propName, type: STRING, loc },
        type: DYN,
        loc,
      };
      if (el.initializer) value = applyBindingDefault(lowerer, el, value);
      lowerer.bindPatternTarget(el.name, value, isLet, out);
      continue;
    }
    if (!fieldType) {
      // A property only an ASSERTED intersection declares
      // (`{ icons } = item as T & { icons?: unknown }`): the assertion is
      // erased to the bound layout, which does not carry it, but the value
      // Node destructures may. The read binds what the record can answer
      // for the property, the type's undefined otherwise.
      const missing = assertedOnlyFieldRead(
        lowerer,
        propName,
        srcType,
        srcRef,
        patternBindingType(lowerer, el.name),
        locOf(el),
      );
      if (missing !== null) {
        lowerer.bindPatternTarget(
          el.name,
          el.initializer ? applyBindingDefault(lowerer, el, missing) : missing,
          isLet,
          out,
        );
        continue;
      }
      // The pattern names a field the source SHAPE does not carry —
      // `for (let {x = 1} of [{}])` (signature 08): tsc types the binding
      // from the DEFAULT, and under JS the read is always undefined, so
      // the default IS the binding when one exists (nested patterns
      // destructure it). Without a default there is no value these
      // bindings' types can hold — a named fence, never a lowerer-bug
      // throw.
      if (el.initializer) {
        const bodyT = patternBindingType(lowerer, el.name);
        if (bodyT && bodyT.kind !== "void") {
          lowerer.bindPatternTarget(
            el.name,
            lowerer.lowerExprExpecting(el.initializer, bodyT),
            isLet,
            out,
          );
          continue;
        }
      }
      lowerer.unsupported(
        "SC1031",
        el,
        `destructuring the field '${propName}' the source's shape does not carry`,
      );
    }
    const loc = locOf(el);
    let value: IrExpr = {
      kind: "recordGet",
      obj: srcRef(),
      shapeId: srcType.shapeId,
      field: propName,
      type: fieldType,
      loc,
    };
    // A field some partial record assertion leaves unwritten (a partial
    // record view, partial-assertions.ts): the element read throws the
    // catchable TypeError instead of reading a slot the view lacks.
    value = partialFieldRead(lowerer, srcRef(), srcType.shapeId, propName, fieldType, loc) ?? value;
    // `{ tld = "localhost" }`: the element default applies exactly when
    // the field holds the undefined arm — the same undefined test and
    // narrow/retag as a defaulted parameter's prologue (declareParams).
    // The default evaluates LAZILY (ternary arm), in element order, so
    // it may reference names bound by EARLIER elements (`{ tld =
    // "localhost", tlds = [tld] }` — JS's left-to-right rule; the
    // earlier locals are already declared). A default on a field with
    // no undefined arm is dead code and never evaluates, exactly JS.
    // Nested-pattern targets take the same defaulted value and
    // destructure it (bindPatternTarget recurses).
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** Destructuring a missing array element throws before reading members.
 * Only unwrap a union after testing every nullish arm; this also keeps
 * dense record/tuple callbacks on their existing payload representation. */
function patternSourceValue(
  lowerer: Lowerer,
  value: IrExpr,
  arrayPattern: boolean,
  out: IrStmt[],
  loc: SrcLoc,
  spelling?: string,
): IrExpr {
  if (value.type.kind !== "union") return value;
  const unionId = value.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms;
  const present = arms?.filter((arm) => !isUnitType(arm));
  if (
    !arms ||
    !present?.length ||
    present.length === arms.length ||
    (present.length > 1 &&
      !(arrayPattern
        ? present.every((arm) => arm.kind === "array")
        : present.every((arm) => arm.kind === "record" || arm.kind === "object")))
  )
    return value;
  for (const [tag, arm] of arms.entries()) {
    if (!isUnitType(arm)) continue;
    const unit = arm.kind === "undefinedT" ? "undefined" : "null";
    const message = arrayPattern
      ? (spelling ?? `${unit} is not iterable (cannot read property Symbol(Symbol.iterator))`)
      : `Cannot destructure ${unit}`;
    out.push({
      kind: "if",
      cond: { kind: "unionIsTag", unionId, tag, value, negated: false, type: BOOL, loc },
      then: [
        {
          kind: "throw",
          value: {
            kind: "libCall",
            fn: "error.new",
            args: [{ kind: "strLit", value: message, type: STRING, loc }],
            type: { kind: "object", className: "%TypeError" },
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    });
  }
  if (present.length === 1) {
    return {
      kind: "unionNarrow",
      unionId,
      tag: lowerer.armTag(unionId, present[0]!),
      value,
      type: present[0]!,
      loc,
    };
  }
  const type: IrType = { kind: "union", unionId: lowerer.unions.intern(present) };
  return lowerer.coerceToExpected(value, type);
}

/** The type a pattern element binds at — the checker's type of the bound
 * identifier, or of the nested pattern itself (its implied type). Null
 * when the type has no static mapping or checked JS fallback. */
function patternBindingType(lowerer: Lowerer, name: ts.BindingName): IrType | null {
  const type = lowerer.typeOf(name);
  return (
    lowerer.mapTypeOf(type) ??
    (isJsSourceFile(ts.getSourceFileOfNode(name)) ? dynFallbackType(lowerer, name, type) : null)
  );
}

/** The value one element reads from a record shape for a property the
 * shape does NOT declare: an asserted intersection (`item as T & {icons?:
 * unknown}`) declares properties the assertion erases back to the bound
 * layout, so the static shape is narrower than the value Node reads from.
 *
 * The value can still answer for the property: a checked conversion keeps
 * the source's undeclared own properties beside the record
 * (record-sources.ts), and a narrowed copy links to the record it came from
 * (record-links.ts). Both are settled only at finalization, so the read is
 * one interned `%rec.qfield.<n>(r)` per (source shape, key, binding type):
 * its body starts as the type's static undefined and gains one `return` per
 * answering surface then. A site the two mechanisms cannot answer keeps the
 * static undefined, which is what Node binds for a value without the
 * property.
 *
 * Null where the site keeps its existing lowering: a hybrid source already
 * reads its overflow (`indexValue`), a name on `Object.prototype` is never
 * an own property (Node reads the inherited value, which the static form's
 * undefined does not reproduce), and a binding type that cannot hold
 * undefined is the required-asserted-field representation gap (a slot that
 * cannot hold the value Node would bind). */
export function assertedOnlyFieldRead(
  lowerer: Lowerer,
  propName: string,
  srcType: IrType & { kind: "record" },
  srcRef: () => IrExpr,
  bodyT: IrType | null,
  loc: SrcLoc,
): IrExpr | null {
  if (OBJECT_PROTOTYPE_KEYS.has(propName)) return null;
  if (bodyT === null || bodyT.kind === "void") return null;
  const undefinedArmed = bodyT.kind === "union" && lowerer.armTag(bodyT.unionId, UNDEFINED_T) >= 0;
  if (bodyT.kind !== "dyn" && !undefinedArmed) return null;
  const key = `qfield:${srcType.shapeId}:${propName}:${typeKey(bodyT)}`;
  let name = lowerer.valueHelpers.get(key);
  if (name === undefined) {
    name = keyedHelperName(lowerer, "%rec.qfield", key);
    lowerer.valueHelpers.set(key, name);
    const recT: IrType = srcType;
    const statics: IrExpr =
      bodyT.kind === "dyn"
        ? dynUndefinedExpr(loc)
        : (lowerer.wrappedUndefined(bodyT, loc) ?? dynUndefinedExpr(loc));
    const fn: IrFunction = {
      name,
      params: [{ localId: "r.0", name: "r", type: recT }],
      returnType: bodyT,
      locals: [{ id: "r.0", name: "r", type: recT, mutable: false }],
      body: [{ kind: "return", value: statics, loc }],
      loc,
    };
    // `r.<key>` through the record's live view: the capsule of a record
    // that kept a source starts from that view (scr_dyn.h's
    // scr_record_source_view), and a composed linked copy declares the key.
    const viewRead = (value: IrExpr): IrExpr => {
      const got: IrExpr = {
        kind: "dynKeyGet",
        value: { kind: "dynFrom", value, liveRef: true, type: DYN, loc },
        key: { kind: "strLit", value: propName, type: STRING, loc },
        type: DYN,
        loc,
      };
      return bodyT.kind === "dyn" ? got : { kind: "dynCheck", value: got, type: bodyT, loc };
    };
    const receiver = varRef("r.0", recT, loc);
    lowerer.linkedHelperFinalizers.push((sourced) => {
      // Links first: answerLinkedCopies prepends, and a kept source is
      // tested on the record itself, before any composed copy.
      answerLinkedCopies(lowerer, fn, srcType.shapeId, (composed) => [
        { kind: "return", value: viewRead(composed), loc },
      ]);
      if (sourced.has(srcType.shapeId))
        fn.body = [
          {
            kind: "if",
            cond: recordSourceTest(receiver, loc),
            then: [{ kind: "return", value: viewRead(receiver), loc }],
            else_: null,
            loc,
          },
          ...fn.body,
        ];
    });
    registerLinkedHelper(lowerer, fn, srcType.shapeId, "custom");
    lowerer.liftedFns.push(fn);
  }
  return { kind: "call", callee: name, args: [srcRef()], type: bodyT, loc };
}

const INTEGER_LIKE_KEY = /^(0|[1-9][0-9]{0,9})$/;

/** A declared integer-like field name in a rest copy's own frame: JS orders
 * integer-like own keys first, ACROSS the declared and overflow stores, so a
 * reshape that walks the declared fields before the source's overflow cannot
 * reproduce Node's key order (the rule Object.keys' index-shape lowering
 * already fences on). Callers use it only where the site fenced before the
 * rest capture existed. */
function fenceIntegerKeyRest(
  lowerer: Lowerer,
  blame: ts.Node,
  fields: readonly { name: string }[],
): void {
  if (!fields.some((f) => INTEGER_LIKE_KEY.test(f.name) && Number(f.name) <= 4294967294)) return;
  lowerer.unsupported(
    "SC1031",
    blame,
    "rest bindings over index-signature sources that declare an integer-like field name (JS orders integer keys first, across the declared and overflow keys)",
  );
}

/** `const { a, b: c } = ns` / `const { f } = await import("./m")` over
 * a program module's namespace: each element reads the export exactly
 * like `ns.a` does — the member resolves to the exporter's own binding
 * (nsMemberIdentOf's rule), read once at the pattern's position, so the
 * bound name holds the export's value at that moment (destructuring
 * copies; it does not alias the live binding). The namespace value
 * itself was already evaluated into the pattern's temp, so its side
 * effects (the dynamic import) keep their order. Rest elements would
 * materialize the namespace object and keep their fence. The exports
 * come from the source's module, not from the pattern's type: an
 * annotation can name another module with a compatible shape. */
function lowerModuleNamespacePattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  source: ts.SourceFile,
  isLet: boolean,
  out: IrStmt[],
): void {
  const moduleSym = lowerer.checker.getSymbolAtLocation(source);
  if (moduleSym === undefined) {
    lowerer.unsupported(
      "SC1031",
      pattern,
      "destructuring a module namespace without a module symbol",
    );
  }
  const nsType = lowerer.checker.getTypeOfSymbol(moduleSym);
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over module namespaces (the namespace object is not materialized — bind the exports you need by name)",
      );
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    let exported =
      propName === null ? undefined : lowerer.checker.getPropertyOfType(nsType, propName);
    if (exported !== undefined && exported.flags & ts.SymbolFlags.Alias) {
      exported = lowerer.checker.getAliasedSymbol(exported);
    }
    const declared = exported?.valueDeclaration?.name as ts.Node | undefined;
    let value: IrExpr;
    if (declared !== undefined && ts.isIdentifier(declared)) {
      value = lowerer.lowerExpr(declared);
    } else {
      // An unnamed default: the module's registered global of the export
      // symbol holds the value (the same storage a default import reads).
      const defaultSym = propName === "default" ? defaultExportSymbolOf(lowerer, source) : null;
      const global =
        (exported === undefined ? undefined : lowerer.globalsBySymbol.get(exported)) ??
        (defaultSym === null ? undefined : lowerer.globalsBySymbol.get(defaultSym));
      if (global !== undefined) {
        value = { kind: "varRef", localId: global.id, type: global.type, loc: locOf(el) };
      } else {
        // An unnamed FUNCTION default interns a zero-capture closure under its
        // collected signature (what a default import reads).
        const sig =
          (exported === undefined ? undefined : lowerer.fnSigsBySymbol.get(exported)) ??
          (defaultSym === null ? undefined : lowerer.fnSigsBySymbol.get(defaultSym));
        if (sig !== undefined) {
          lowerer.noteEdge(sig.name);
          value = {
            kind: "closure",
            fnName: sig.name,
            captures: [],
            type: funcTypeFromParamShapes(sig.params, sig.returnType),
            loc: locOf(el),
          };
        } else {
          // An unnamed CLASS default has neither a global nor a signature:
          // its registered class object is the value, as the dotted read and
          // the computed namespace read answer.
          const info =
            (exported === undefined ? undefined : lowerer.classBySymbol.get(exported)) ??
            (defaultSym === null ? undefined : lowerer.classBySymbol.get(defaultSym));
          if (info === undefined) {
            lowerer.unsupported(
              "SC1031",
              el,
              "destructuring module namespace members that are not named value exports",
            );
          }
          value = lowerer.classValueRef(info, el);
        }
      }
    }
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** The URL getters an object pattern reads (`const { protocol, hostname }
 * = new URL(text)`), each a read of the URL's current serialization. */
const URL_PATTERN_GETTERS: Record<string, IrLibFn> = {
  href: "url.href",
  origin: "url.origin",
  protocol: "url.protocol",
  username: "url.username",
  password: "url.password",
  host: "url.host",
  hostname: "url.hostname",
  port: "url.port",
  pathname: "url.pathname",
  search: "url.search",
  hash: "url.hash",
};

/** An object pattern over a URL: each element reads its getter in pattern
 * order, as `url.name` does; `searchParams` binds the URL's live view.
 * Methods and rest elements stay fenced. */
/** `const { isTTY, columns } = stream` over a process stream value
 * (`process.stdout`, `process.stderr`, a parameter or alias of that type):
 * each element is the member read `stream.<name>` of that value
 * (processStreamValueMember), so a pattern and the spelled reads answer
 * alike: the terminal members are undefined off a terminal, and the
 * bindings carry that arm (the optional-read pass widens them). Members
 * the stream value does not answer as data, methods among them (a
 * detached method loses the stream it writes to), keep a fence that names
 * them. */
function lowerProcessStreamObjectPattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  isLet: boolean,
  out: IrStmt[],
): void {
  // `const { isRaw } = process.stdin`: the read side's members are stdin's.
  const sourceNode = ts.isVariableDeclaration(pattern.parent)
    ? pattern.parent.initializer
    : undefined;
  const stdin = sourceNode !== undefined && isStdinStreamValue(lowerer, sourceNode);
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over a process stream (its properties belong to the stream object, which a rest element would have to copy)",
      );
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    const loc = locOf(el);
    let value =
      propName === null ? null : processStreamValueMember(lowerer, propName, srcRef(), loc, stdin);
    if (value === null) {
      lowerer.unsupported(
        "SC1031",
        el,
        propName === null
          ? "destructuring with computed keys that do not fold to one property name"
          : `destructuring '${propName}' from a process stream (${PROCESS_STREAM_VALUE_MEMBERS.join(", ")} are the members a stream value answers; call methods through the stream)`,
      );
    }
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

function lowerUrlObjectPattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  isLet: boolean,
  out: IrStmt[],
): void {
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over URL sources (a URL's properties are prototype getters, which rest elements do not copy)",
      );
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    const loc = locOf(el);
    let value: IrExpr;
    if (propName !== null && Object.hasOwn(URL_PATTERN_GETTERS, propName)) {
      value = {
        kind: "libCall",
        fn: URL_PATTERN_GETTERS[propName]!,
        args: [srcRef()],
        type: STRING,
        loc,
      };
    } else if (propName === "searchParams") {
      value = {
        kind: "libCall",
        fn: "url.searchParams",
        args: [srcRef()],
        type: SEARCH_PARAMS_T,
        loc,
      };
    } else {
      lowerer.unsupported(
        "SC1031",
        el,
        propName === null
          ? "destructuring with computed keys that do not fold to one property name"
          : `destructuring '${propName}' from a URL (${Object.keys(URL_PATTERN_GETTERS).join(", ")} and searchParams are the supported URL properties)`,
      );
    }
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** The fresh record for `{ a, ...rest }` over a UNION source: per arm,
 * the unconsumed fields copied out at destructure time into a fresh
 * record of the checker's arm-wise rest type, selected by the runtime
 * tag. Null-safe answer: an arm whose remaining fields do not spell an
 * arm of the checker's rest type keeps the named fence. */
function unionObjectRestValue(
  lowerer: Lowerer,
  el: ts.BindingElement,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "union" },
  arms: readonly IrType[],
): IrExpr {
  const loc = locOf(el);
  const restT = patternBindingType(lowerer, el.name!);
  const fence: (why: string) => never = (why) => lowerer.unsupported("SC1031", el, why);
  if (restT === null) {
    fence(`rest bindings over union sources (${NARROW_FIRST})`);
  }
  // The consumed set is the pattern's literal keys: a computed sibling
  // would make it a runtime fact.
  const consumed = new Set<string>();
  const pattern = el.parent;
  if (ts.isObjectBindingPattern(pattern)) {
    for (const sib of pattern.elements.nodes) {
      if (sib === el || sib.dotDotDotToken) continue;
      const key = sib.propertyName ?? sib.name;
      if (key && ts.isComputedPropertyName(key)) {
        fence("rest bindings beside computed keys (the consumed set is a runtime fact)");
      }
      if (key && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key))) {
        consumed.add(key.text);
      }
    }
  }
  const pieces: { tag: number; value: IrExpr }[] = [];
  for (let tag = 0; tag < arms.length; tag++) {
    const arm = arms[tag]!;
    if (arm.kind !== "record") {
      fence(`rest bindings over union sources (${NARROW_FIRST})`);
    }
    const shape = lowerer.shapes.get(arm.shapeId);
    if (!shape) {
      fence(
        "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)",
      );
    }
    const rem = shape.fields.filter((f) => !consumed.has(f.name));
    if (rem.some((f) => f.name.startsWith("%"))) {
      fence("rest bindings over accessor shapes (the entries are closures, not data)");
    }
    const armRef: IrExpr = {
      kind: "unionNarrow",
      unionId: srcType.unionId,
      tag,
      value: srcRef(),
      type: arm,
      loc,
    };
    // An INDEX-SIGNATURE arm packs through the same `%rec.rest` capture
    // reshape the single-shape path uses, into the arm's source-derived
    // hybrid (its remaining declared fields plus its own overflow slot).
    let packed: IrExpr;
    if (shape.indexValue !== undefined) {
      fenceIntegerKeyRest(lowerer, el, rem);
      const derivedId = lowerer.shapes.intern(
        rem.map((f) => ({ ...f })),
        false,
        shape.indexValue,
        (shape.declaredOrder ?? shape.fields.map((f) => f.name)).filter((n) =>
          rem.some((f) => f.name === n),
        ),
      );
      const helper = lowerRecordRestCaptureHelper(
        lowerer,
        arm.shapeId,
        derivedId,
        [...consumed],
        loc,
      );
      if (helper === null) {
        fence(
          "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)",
        );
      }
      packed = {
        kind: "call",
        callee: helper,
        args: [armRef],
        type: { kind: "record", shapeId: derivedId },
        loc,
      };
    } else {
      packed = lowerer.keyOrder.copy(
        {
          kind: "recordLit",
          fields: rem.map((f) => ({
            name: f.name,
            value: lowerer.presenceKeepingCopy(
              armRef,
              arm.shapeId,
              f.name,
              {
                kind: "recordGet",
                obj: armRef,
                shapeId: arm.shapeId,
                field: f.name,
                type: f.type,
                loc,
              },
              loc,
              f,
            ),
          })),
          type: {
            kind: "record",
            shapeId: lowerer.shapes.intern(rem.map((f) => ({ ...f }))),
          },
          loc,
        },
        arm.shapeId,
      );
    }
    const coerced = lowerer.coerceInto(el, packed, restT);
    if (!typeEquals(coerced.type, restT)) {
      fence(
        `rest bindings over union sources (the remaining fields of an arm do not spell an arm of '${lowerer.fmt(restT)}')`,
      );
    }
    pieces.push({ tag, value: coerced });
  }
  let result: IrExpr | null = null;
  for (let i = pieces.length - 1; i >= 0; i--) {
    const piece = pieces[i]!;
    result =
      result === null
        ? piece.value
        : {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId: srcType.unionId,
              tag: piece.tag,
              negated: false,
              value: srcRef(),
              type: BOOL,
              loc,
            },
            then: piece.value,
            else_: result,
            type: restT,
            loc,
          };
  }
  if (result === null) {
    fence(`rest bindings over union sources (${NARROW_FIRST})`);
  }
  return result;
}

/** The one type every arm declares for `propName`, or null when an arm
 * does not declare it (or types it differently, or not at all). */
function unionPatternCommonType(
  lowerer: Lowerer,
  arms: readonly IrType[],
  propName: string,
): IrType | null {
  let common: IrType | null = null;
  for (const arm of arms) {
    let ft: IrType | undefined;
    if (arm.kind === "record") {
      ft = lowerer.shapes.get(arm.shapeId)?.fields.find((f) => f.name === propName)?.type;
    } else if (arm.kind === "object") {
      ft = lowerer.classes.get(arm.className)?.fields.get(propName);
    }
    if (!ft || ft.kind === "void" || isUnitType(ft) || (common && !typeEquals(common, ft))) {
      return null;
    }
    common = ft;
  }
  return common;
}

/** Whether the unionDisc fast path lowers this pattern over these arms
 * unchanged: no rest element, and every element's key folds to one name
 * every arm declares with one type. */
function unionObjectPatternFits(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  arms: readonly IrType[],
): boolean {
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) return false;
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (propName === null) return false;
    if (unionPatternCommonType(lowerer, arms, propName) === null) return false;
  }
  return true;
}

/** The CHECKER-NARROWED view of a destructuring source: `if (u.kind ===
 * "a") { const { x } = u }` or an `in` guard refines the type at the
 * pattern's own site, while the IR value keeps the stored (wider) union
 * and the un-narrowed lowering. Bind the value to the narrowed sub-union
 * — a trusted arm extraction for one arm, a re-tag with the excluded
 * arms as traps for a sub-union — so the pattern reads the arms the
 * checker proved. Null when the checker did not narrow, when the
 * refinement is an intersection of stored records (hostedStorageView
 * keeps that layout), or when nothing was excluded. */
function narrowedUnionPatternSource(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  value: IrExpr,
  fromId: string,
  loc: SrcLoc,
): IrExpr | null {
  const from = lowerer.unions.get(fromId);
  if (!from) return null;
  const narrowed = lowerer.irTypeOf(pattern);
  if (narrowed.kind === "void" || isUnitType(narrowed)) return null;
  const siteArms =
    narrowed.kind === "union" ? lowerer.unions.get(narrowed.unionId)?.arms : [narrowed];
  if (!siteArms || siteArms.length === 0) return null;
  const allowed = new Set<number>();
  for (const arm of siteArms) {
    const tag = lowerer.armTag(fromId, arm);
    // Not a stored arm: a checker intersection that refines the stored
    // records, which keeps the value's layout.
    if (tag < 0) return hostedStorageView(lowerer, value, narrowed, loc);
    allowed.add(tag);
  }
  if (allowed.size === 0 || allowed.size === from.arms.length) return null;
  if (allowed.size === 1) {
    const tag = [...allowed][0]!;
    // A generic instance's binding the checker did not narrow: the record
    // is the view its constraint gives every arm, and each other arm still
    // arrives. The extraction is the checked one, which throws the
    // TypeError of a value the pattern's type does not name, and the build
    // names the pattern (SC6015).
    if (patternOverInstanceBinding(lowerer, pattern, fromId, narrowed)) {
      const helper = lowerer.narrowedArmHelper(fromId, from.arms[tag]!, loc);
      if (helper) {
        lowerer.noteStrandedInstanceArm(
          pattern,
          lowerer.checker.typeToString(lowerer.typeOf(pattern)),
          from.arms.filter((arm, other) => other !== tag && !isUnitType(arm)).length,
        );
        return lowerer.checkedNarrowCall(helper, value, from.arms[tag]!, loc);
      }
    }
    // The checker proved the tag; the extraction traps on a mismatch
    // instead of reading another arm.
    return { kind: "unionNarrow", unionId: fromId, tag, value, type: from.arms[tag]!, loc };
  }
  const arms = from.arms.filter((_, tag) => allowed.has(tag));
  const subId = lowerer.unions.transform(from, arms);
  const helper = lowerer.narrowedRetagHelper(pattern, fromId, subId, loc);
  if (!helper) return null;
  return {
    kind: "call",
    callee: helper,
    args: [value],
    type: { kind: "union", unionId: subId },
    loc,
  };
}

/** Whether `pattern` destructures a generic instance's binding that the
 * checker did not narrow, while the slot `fromId` holds the pattern's
 * record `site` among several value arms: the variable of a declaration
 * read at its declared type (instanceSlotReadAtDeclaredType), or the
 * elements of a `for…of` over a binding typed by a type parameter. */
function patternOverInstanceBinding(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  fromId: string,
  site: IrType,
): boolean {
  if (lowerer.typeParamBindings === null || site.kind !== "record") return false;
  const declaration = pattern.parent;
  if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
  const values = lowerer.unions.get(fromId)?.arms.filter((arm) => !isUnitType(arm)) ?? [];
  if (values.length < 2) return false;
  let source = declaration.initializer;
  while (source && ts.isParenthesizedExpression(source)) source = source.expression;
  if (source)
    return instanceSlotReadAtDeclaredType(lowerer, source, fromId, lowerer.typeOf(source), site);
  const loop = declaration.parent?.parent;
  if (!loop || !ts.isForOfStatement(loop)) return false;
  let iterated = loop.expression;
  while (ts.isParenthesizedExpression(iterated)) iterated = iterated.expression;
  if (!ts.isIdentifier(iterated)) return false;
  const symbol = lowerer.resolveValueSymbol(iterated);
  if (!symbol) return false;
  const declared = lowerer.checker.getTypeOfSymbol(symbol);
  const isVariable = (type: ts.Type): boolean => (type.flags & ts.TypeFlags.Instantiable) !== 0;
  return (
    isVariable(declared) ||
    (lowerer.checker.isArrayType(declared) &&
      lowerer.checker.getTypeArguments(declared as ts.TypeReference).some(isVariable))
  );
}

/** An object pattern over a union of records and class instances
 * (`function f({ kind, path }: Add | Remove)`): each element reads a data
 * field through the runtime tag, as `value.field` does — the shared
 * `unionDisc` when every arm declares it with one type, else the
 * `unionKeyGet` join (an arm that does not declare the key answers
 * undefined, as JS reads it). A rest element packs each arm's unconsumed
 * fields into a fresh record. Class arms still need same-typed fields. */
function lowerUnionObjectPattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "union" },
  isLet: boolean,
  out: IrStmt[],
): void {
  const arms = lowerer.unions.get(srcType.unionId)?.arms ?? [];
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) {
      // `{ a, ...rest }` over a union: each arm packs its own unconsumed
      // fields into a FRESH record (JS's CopyDataProperties makes a fresh
      // object too), and the checker's rest type is the union of those
      // per-arm packs. The tag decides which pack runs.
      lowerer.bindPatternTarget(
        el.name,
        unionObjectRestValue(lowerer, el, srcRef, srcType, arms),
        isLet,
        out,
      );
      continue;
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (propName === null) {
      lowerer.unsupported(
        "SC1031",
        el,
        "destructuring with computed keys that do not fold to one property name",
      );
    }
    const common = unionPatternCommonType(lowerer, arms, propName);
    let value: IrExpr;
    if (common !== null) {
      value = {
        kind: "unionDisc",
        unionId: srcType.unionId,
        field: propName,
        value: srcRef(),
        type: common,
        loc: locOf(el),
      };
    } else {
      // The unionDisc generalization (`unionKeyGet`): each arm answers
      // its own declared type and an arm that does not declare the
      // key answers undefined — exactly JS's desugar, which reads a
      // missing property as undefined.
      const loc = locOf(el);
      const joined = lowerUnionKeyedRead(
        lowerer,
        el,
        srcType.unionId,
        srcRef(),
        { kind: "strLit", value: propName, type: STRING, loc },
        propName,
        true,
      );
      if (joined === null) {
        lowerer.unsupported(
          "SC1031",
          el,
          `destructuring '${propName}' from a union whose arms answer it with types that have no combined representation (every arm's '${
            propName
          }' must join into one union — ${NARROW_FIRST})`,
        );
      }
      value = joined;
    }
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** Whether a pattern's first element has a computed key that does not
 * fold to one property name, so the key evaluates at run time. */
function startsWithRuntimeKey(lowerer: Lowerer, pattern: ts.ObjectBindingPattern): boolean {
  const first = pattern.elements.nodes[0];
  const key = first?.dotDotDotToken === undefined ? first?.propertyName : undefined;
  return (
    key !== undefined && ts.isComputedPropertyName(key) && patternKeyNameOf(lowerer, key) === null
  );
}

function patternKeyNameOf(lowerer: Lowerer, prop: ts.PropertyName): string | null {
  if (ts.isIdentifier(prop) || ts.isPrivateIdentifier(prop)) return prop.text;
  if (ts.isComputedPropertyName(prop)) return lowerer.foldedStringKeyOf(prop.expression);
  // A numeric-literal key spells JS's canonical ToPropertyKey form
  // directly (`{ 2: x }` names the field "2") — a pattern position is
  // not an expression, so the checker-type fold below does not apply.
  if (ts.isNumericLiteral(prop)) return String(Number(prop.text));
  if (ts.isStringLiteral(prop) || ts.isNoSubstitutionTemplateLiteral(prop)) {
    return lowerer.foldedStringKeyOf(prop);
  }
  return null;
}

/** True when an object pattern destructures a regex match result: the
 * checker types its source as the standard library's RegExpExecArray or
 * RegExpMatchArray. */
function isRegexMatchResultPattern(lowerer: Lowerer, pattern: ts.ObjectBindingPattern): boolean {
  const parent = pattern.parent;
  const source =
    ts.isVariableDeclaration(parent) && parent.initializer !== undefined
      ? lowerer.typeOf(parent.initializer)
      : lowerer.typeOf(pattern);
  const type = lowerer.checker.getNonNullableType(source);
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  return (
    symbol !== undefined &&
    (ts.symbolName(symbol) === "RegExpExecArray" || ts.symbolName(symbol) === "RegExpMatchArray") &&
    lowerer.isStdlibSymbol(symbol)
  );
}

/** `const { 0: whole, 1: first, index, input, groups } = re.exec(s)!`: an
 * object pattern over a regex match result. The result is an honest
 * string[] slice whose `index` and `input` are the special-form reads that
 * `m.index` and `m.input` lower to; numeric keys are the positional reads
 * of the equivalent array pattern, and `groups` is the projection `m.groups`
 * builds when the regex is statically known. Rest elements, defaults on
 * the special properties, and every other key keep a named fence. */
function lowerMatchResultObjectPattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "array" },
  isLet: boolean,
  out: IrStmt[],
): void {
  let groups: { name: string; index: number }[] | null | undefined;
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    const loc = locOf(el);
    if (el.dotDotDotToken) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over regex match results (the rest copies the positions and the index, input and groups properties — destructure them by name)",
      );
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (propName === null) {
      lowerer.unsupported(
        "SC1031",
        el,
        "destructuring with computed keys that do not fold to one property name",
      );
    }
    let value: IrExpr;
    if (ARRAY_POSITION_KEY.test(propName)) {
      value = arrayPositionBinding(lowerer, el, srcRef, srcType, Number(propName), out);
    } else if (propName === "index" || propName === "input") {
      if (el.initializer) {
        lowerer.unsupported(
          "SC1031",
          el,
          `binding defaults on the '${propName}' of a regex match result`,
        );
      }
      value = lowerer.maybeNarrow(
        {
          kind: "dynKeyGet",
          value: lowerer.coerceToExpected(srcRef(), DYN),
          key: { kind: "strLit", value: propName, type: STRING, loc },
          type: DYN,
          loc,
        },
        el.name,
      );
    } else if (propName === "groups") {
      if (groups === undefined) {
        const parent = pattern.parent;
        groups =
          ts.isVariableDeclaration(parent) && parent.initializer !== undefined
            ? matchResultNamedGroupsOf(lowerer, parent.initializer)
            : null;
      }
      if (el.initializer) {
        lowerer.unsupported(
          "SC1031",
          el,
          "binding a default on the 'groups' of a regex match result",
        );
      }
      if (groups === null || groups.length === 0) {
        // An untraced regex (a pattern built at run time, a helper's
        // return): the match result the runtime produced carries its
        // named-groups object (undefined for a pattern without names).
        value = lowerer.maybeNarrow(
          {
            kind: "libCall",
            fn: "regex.resultProp",
            args: [srcRef(), { kind: "strLit", value: "groups", type: STRING, loc }],
            type: DYN,
            loc,
          },
          el.name,
        );
        // The lib declares every named group `string`, but a group that
        // did not participate holds undefined at run time (Node's own
        // answer), and a group-less pattern answers undefined for the
        // object. Keep the binding checked-dynamic: a copy into the
        // declared record would reject those undefined values.
        const symbol = lowerer.checker.getSymbolAtLocation(el.name);
        if (symbol !== undefined) {
          const g = lowerer.globalsBySymbol.get(symbol);
          if (g !== undefined) g.type = DYN;
          else lowerer.runtimeOptionalBindingTypes.set(symbol, DYN);
        }
      } else {
        value = lowerGroupsProjection(lowerer, srcRef(), groups, loc);
      }
    } else {
      lowerer.unsupported(
        "SC1031",
        el,
        `destructuring the property '${propName}' of a regex match result (numeric positions, index, input and groups compile)`,
      );
    }
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** A canonical array index key (the numeric positions an object pattern
 * reads off an array). */
const ARRAY_POSITION_KEY = /^(?:0|[1-9]\d{0,8})$/;

/** The positional read `{ <index>: x }` takes off an array: the element,
 * undefined past the end, with the binding default applied. */
function arrayPositionBinding(
  lowerer: Lowerer,
  el: ts.BindingElement,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "array" },
  index: number,
  out: IrStmt[],
): IrExpr {
  const loc = locOf(el);
  const position: IrExpr = { kind: "numLit", value: index, type: F64, loc };
  const value = lowerSafeIndexRead(lowerer, srcRef(), position, loc) ?? {
    kind: "arrayGet",
    arr: srcRef(),
    index: position,
    type: srcType.elem,
    loc,
  };
  return el.initializer
    ? arrayPositionDefault(lowerer, el, value, srcRef, index, srcType.elem, out)
    : value;
}

/** Whether every element of an object pattern over an array names a
 * numeric position or `length` (`const { 0: a, 1: b, length } =
 * s.split(".")`), with no rest element. */
function isArrayPositionPattern(lowerer: Lowerer, pattern: ts.ObjectBindingPattern): boolean {
  return pattern.elements.nodes.every((el) => {
    if (el.name === undefined) return true;
    if (el.dotDotDotToken) return false;
    const prop = el.propertyName ?? el.name;
    if (
      !ts.isIdentifier(prop) &&
      !ts.isComputedPropertyName(prop) &&
      !ts.isStringLiteralLike(prop) &&
      !ts.isNumericLiteral(prop)
    )
      return false;
    const name = patternKeyNameOf(lowerer, prop as ts.PropertyName);
    return name !== null && (name === "length" || ARRAY_POSITION_KEY.test(name));
  });
}

/** An object pattern of positions and `length` over an array: each
 * position is the read the equivalent array pattern makes, and `length`
 * the array's length (always present, so its default never runs). */
function lowerArrayPositionObjectPattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "array" },
  isLet: boolean,
  out: IrStmt[],
): void {
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    const name = patternKeyNameOf(lowerer, (el.propertyName ?? el.name) as ts.PropertyName)!;
    const value: IrExpr =
      name === "length"
        ? {
            kind: "arrIntrinsic",
            method: "length",
            receiver: srcRef(),
            args: [],
            type: F64,
            loc: locOf(el),
          }
        : arrayPositionBinding(lowerer, el, srcRef, srcType, Number(name), out);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
}

/** Decode one non-rest object-assignment property into its static source
 * field, destination expression, and optional default initializer. */
function destructuringPropertyOf(
  lowerer: Lowerer,
  prop: ts.ObjectLiteralElementLike,
): { fieldName: string; bindTo: ts.Expression; defaultInit: ts.Expression | null } {
  if (ts.isShorthandPropertyAssignment(prop)) {
    return {
      fieldName: (prop.name as ts.Identifier).text,
      bindTo: prop.name as ts.Identifier,
      defaultInit: prop.objectAssignmentInitializer ?? null,
    };
  }
  if (!ts.isPropertyAssignment(prop)) {
    lowerer.unsupported(
      "SC1031",
      prop,
      "destructuring assignment with getter/setter or method properties",
    );
  }
  const folded = patternKeyNameOf(lowerer, prop.name);
  if (folded === null) {
    lowerer.unsupported(
      "SC1031",
      prop,
      "destructuring assignment with computed keys that do not fold to one property name",
    );
  }
  let bindTo = prop.initializer;
  let defaultInit: ts.Expression | null = null;
  if (ts.isBinaryExpression(bindTo) && bindTo.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    defaultInit = bindTo.right;
    bindTo = bindTo.left;
  }
  return { fieldName: folded, bindTo, defaultInit };
}

/** True when the CHECKER types this expression as a string in every arm
 * (unions of string-likes included). The IR carries builtin IDENTITY
 * TOKENS as strings too (`globalThis.crypto` taken as a value in a JS
 * file, or a local that adopted such a value's carrier type), and those
 * must never reach the string-source destructuring lowerings — the
 * callers fence with the checker's own type name instead. */
function checkerStringSource(lowerer: Lowerer, e: ts.Expression): boolean {
  const stringLike = (t: ts.Type): boolean => {
    if ((t.flags & ts.TypeFlags.StringLike) !== 0) return true;
    if (t.isUnionType()) return ts.constituentTypes(t).every(stringLike);
    return false;
  };
  return stringLike(lowerer.typeOf(e));
}

function staticStringPattern(
  lowerer: Lowerer,
  pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
): boolean {
  if (ts.isArrayBindingPattern(pattern)) {
    return pattern.elements.nodes.every((el) => {
      if (ts.isOmittedExpression(el) || el.name === undefined) return true;
      if (el.dotDotDotToken) {
        // The rest binds string[]: identifier targets and nested ARRAY
        // patterns ride the array machinery; an object pattern over the
        // packed array keeps its fence.
        return ts.isIdentifier(el.name) || ts.isArrayBindingPattern(el.name);
      }
      if (ts.isIdentifier(el.name)) return true;
      return staticStringPattern(lowerer, el.name);
    });
  }
  return pattern.elements.nodes.every((el) => {
    if (el.name === undefined) return true;
    if (el.dotDotDotToken || !ts.isIdentifier(el.name)) return false;
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    return propName === "length";
  });
}

/** The stdlib globals whose members destructure to their MEMBER VALUES:
 * the globals no member of which has a call lowering keyed on the global's
 * spelling, so a detached member is the value the property spelling reads
 * and loses nothing. Globals with member surfaces keyed on the receiver
 * (Math.max, JSON.stringify, process.env, console.log) stay OUT: those
 * patterns keep an eager fence naming the global. `console` is the one
 * split surface: its five CALL members fence by name, while the rest
 * (`Console` — the suite's constructor-identity probe) bind their values. */
const MEMBER_VALUE_GLOBALS: ReadonlySet<string> = new Set(["crypto"]);
const CONSOLE_CALL_MEMBERS: ReadonlySet<string> = new Set([
  "log",
  "info",
  "debug",
  "error",
  "warn",
]);

/** `const { subtle } = globalThis.crypto`, `const { Console } = console`,
 * `const { crypto } = globalThis` — an object pattern over a STDLIB
 * GLOBAL in a JavaScript file (the suite's webcrypto/console
 * prologues): each plain element binds the value the property spelling
 * of the same member reads, so identity flows agree across destructures
 * and with `global.member`. A member of GLOBALTHIS that is itself a
 * canonical global (`const { crypto } = globalThis` — `declare var`
 * globals are properties of `typeof globalThis`, stdlib-provenance-checked
 * so user script globals stay out) binds the global's own value AND
 * registers in stdlibGlobalAliases — the destructured twin of
 * stdlibGlobalAliasDecl — so receiver-position uses resolve through every
 * surface exactly like the bare global (`const { Math } = globalThis;
 * Math.max(...)` is Math.max). A member with no native value binds what
 * Node's kind of value calls for (node-value-reads.ts): a function that
 * refuses when it is called, undefined for a name Node does not have, or
 * the pattern is refused by name. A binding is never a stand-in string.
 *
 * Everything this rule does NOT claim over a stdlib-global source
 * fences HERE, naming the global: rest (the member set is not statically
 * enumerable), defaults (member presence is not statically testable),
 * nested patterns, computed keys, members of the SURFACED globals
 * (detached members lose their receiver-keyed lowerings), and
 * `var`/TDZ-predeclared bindings. Null only when the source is not a
 * stdlib global at all, or in TypeScript files (the identifier chokepoint
 * fences the global there first). */
function stdlibGlobalMemberDestructure(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  isLet: boolean,
): IrStmt[] | null {
  if (decl.initializer === undefined || !isJsSourceFile(ts.getSourceFileOfNode(decl))) return null;
  const globalName = stdlibGlobalNameOf(lowerer, decl.initializer);
  if (globalName === null) return null;
  // `workerData` is a value (the data the worker was started with), not an
  // API surface: its members destructure as any untyped value's do.
  if (globalName === "workerData") return null;
  if (!ts.isObjectBindingPattern(decl.name)) {
    lowerer.unsupported(
      "SC1031",
      decl.name,
      `array destructuring of the builtin global '${globalName}' (builtin globals are not iterable)`,
    );
  }
  if (isVarDeclared(decl)) {
    lowerer.unsupported(
      "SC1031",
      decl.name,
      `var-declared patterns over the builtin global '${globalName}'`,
    );
  }
  const srcT = lowerer.typeOf(decl.initializer);
  const binds: {
    name: ts.Identifier;
    alias: string | null;
    g: IrGlobal | undefined;
    /** The value the member read binds. */
    value: IrExpr;
  }[] = [];
  for (const el of decl.name.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken) {
      lowerer.unsupported(
        "SC1031",
        el,
        `rest bindings over the builtin global '${globalName}' (the member set is not statically enumerable)`,
      );
    }
    if (el.initializer !== undefined) {
      lowerer.unsupported(
        "SC1031",
        el,
        `binding defaults over the builtin global '${globalName}' (member presence is not statically testable)`,
      );
    }
    if (!ts.isIdentifier(el.name)) {
      lowerer.unsupported("SC1031", el, `nested patterns over the builtin global '${globalName}'`);
    }
    const prop = el.propertyName ?? el.name;
    const propName =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (propName === null) {
      lowerer.unsupported(
        "SC1031",
        el,
        "destructuring with computed keys that do not fold to one property name",
      );
    }
    let alias: string | null = null;
    let value: IrExpr | null = null;
    if (globalName === "globalThis") {
      // A CommonJS module binding is a variable of each module, not a
      // property of the global object: Node binds undefined, in every
      // module kind, and the binding's slot has the type the declaration
      // gives the name, which cannot hold it.
      if (COMMONJS_MODULE_BINDINGS.has(propName)) {
        lowerer.unsupported(
          "SC1031",
          el,
          `destructuring '${propName}' from the global object (Node binds undefined: the CommonJS module bindings are variables of each module, not properties of the global object)`,
        );
      }
      // The member must BE a stdlib global (user script vars are
      // properties of `typeof globalThis` too — their values are real
      // and this rule has none to give).
      const member = lowerer.checker.getPropertyOfType(srcT, propName);
      if (member === undefined || !lowerer.isStdlibSymbol(member)) {
        lowerer.unsupported(
          "SC1031",
          el,
          `destructuring the non-builtin member '${propName}' of 'globalThis'`,
        );
      }
      const canonical = ts.symbolName(member) === "global" ? "globalThis" : ts.symbolName(member);
      alias = canonical;
      // The values the bare and `globalThis.X` spellings read: the
      // global's own value (jsGlobalValueByName), undefined for a name the
      // global object does not hold in Node 24, and for the rest what
      // Node's kind of value calls for (node-value-reads.ts). A name the
      // program installs on the global object (`globalThis.localStorage = …`)
      // is read from the object, as the property spelling reads it.
      const absentByDefault =
        nodeUndefinedGlobalName(canonical) || COMMONJS_MODULE_BINDINGS.has(canonical);
      if (absentByDefault && programMayWriteGlobalName(lowerer, canonical, el)) {
        alias = null;
        value = {
          kind: "dynKeyGet",
          value: lowerGlobalObjectValue(lowerer, decl.initializer, locOf(el)),
          key: { kind: "strLit", value: canonical, type: STRING, loc: locOf(el) },
          type: DYN,
          loc: locOf(el),
        };
      } else
        value =
          jsGlobalValueByName(lowerer, canonical, locOf(el)) ??
          (absentByDefault
            ? dynUndefinedExpr(locOf(el))
            : unloweredGlobalValue(lowerer, canonical, el, locOf(el)));
    } else if (globalName === "Error" && propName === "stackTraceLimit") {
      // `const { stackTraceLimit } = Error`: the limit is program state the
      // runtime stores, not a method keyed on its receiver, so a detached
      // binding reads the value the property spelling reads (fieldTarget's
      // errorStackLimit container). The binding takes that value once, which
      // is what a save, disable and restore in `finally` needs. Other
      // members of the constructor keep their own lowerings and fences.
      value = { kind: "libCall", fn: "error.stackLimitGet", args: [], type: F64, loc: locOf(el) };
    } else if (globalName === "crypto" && propName === "subtle") {
      // `const { subtle } = crypto`: the SubtleCrypto object. The binding
      // names it for the member lowerings (`subtle.digest(...)` is
      // `crypto.subtle.digest(...)`, webcrypto.ts) and holds the object the
      // property spelling reads.
      alias = "crypto.subtle";
      value = {
        kind: "dynKeyGet",
        value: { kind: "libCall", fn: "webcrypto.object", args: [], type: DYN, loc: locOf(el) },
        key: { kind: "strLit", value: "subtle", type: STRING, loc: locOf(el) },
        type: DYN,
        loc: locOf(el),
      };
    } else if (
      (globalName === "console" && !CONSOLE_CALL_MEMBERS.has(propName)) ||
      MEMBER_VALUE_GLOBALS.has(globalName)
    ) {
      // A member no call lowering is keyed on: what Node has under the
      // name decides, as for the property spelling (node-value-reads.ts).
      value = unloweredGlobalObjectMember(lowerer, globalName, propName, el, locOf(el));
      // A name the census does not list on an object application code can
      // extend (`const { customProp } = crypto`) binds what the object holds
      // at run time, exactly as the read `crypto.customProp` answers it: the
      // initializer is a stdlib global here, so lowering it again runs
      // nothing.
      if (value === null && nodeGlobalObjectReadsRuntimeMembers(globalName))
        value = {
          kind: "dynKeyGet",
          value: lowerer.coerceToExpected(lowerer.lowerExpr(decl.initializer), DYN),
          key: { kind: "strLit", value: propName, type: STRING, loc: locOf(el) },
          type: DYN,
          loc: locOf(el),
        };
      if (value === null)
        lowerer.unsupported(
          "SC1031",
          el,
          `destructuring the member '${propName}' of the builtin global '${globalName}'`,
        );
    } else if (
      globalName === "process" &&
      ts.isIdentifier(el.name) &&
      (value = processDataMemberValue(lowerer, propName, el.name, locOf(el))) !== null
    ) {
      // A data member reads its value once, exactly like the spelled
      // `process.<member>` read the destructuring performs.
    } else if (
      globalName === "process" &&
      propName === "cwd" &&
      (value = lowerer.lowerBuiltinCallableValue(
        { module: "process", member: propName },
        locOf(el),
      )) !== null
    ) {
      // process.cwd reads the directory when it is called, so the detached
      // function is the same one every other spelling reads.
    } else if (
      (value = constructorStaticValue(lowerer, globalName, propName, locOf(el))) !== null
    ) {
      // A static member that reads as a function value (`const { isArray }
      // = Array`, `const { keys, entries } = Object`): the binding holds
      // the value the spelled read `Array.isArray` answers, which takes its
      // argument and no receiver.
    } else if (nodeGlobalObjectReadsRuntimeMembers(globalName)) {
      // An unlisted member of an object application code can extend
      // (`const { customProp } = Array`) binds what the object holds at run
      // time, exactly as the read `Array.customProp` answers it: the
      // initializer is a stdlib global here, so lowering it again runs
      // nothing.
      value = {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(lowerer.lowerExpr(decl.initializer), DYN),
        key: { kind: "strLit", value: propName, type: STRING, loc: locOf(el) },
        type: DYN,
        loc: locOf(el),
      };
    } else {
      lowerer.unsupported(
        "SC1031",
        el,
        `destructuring the member '${propName}' of the builtin global '${globalName}' (a detached member loses its receiver-keyed lowering — call it through the global)`,
      );
    }
    const symbol = lowerer.checker.getSymbolAtLocation(el.name);
    if (!symbol || lowerer.ctx.tdzPredeclared.has(symbol)) {
      lowerer.unsupported(
        "SC1031",
        el,
        `bindings with predeclared slots over the builtin global '${globalName}'`,
      );
    }
    const g = lowerer.globalsBySymbol.get(symbol);
    if (value === null) lowerer.noLowering(`${globalName}.${propName}`, el);
    binds.push({ name: el.name, alias, g, value });
  }
  const out: IrStmt[] = [];
  for (const b of binds) {
    const loc = locOf(b.name);
    if (b.alias !== null) {
      const symbol = lowerer.checker.getSymbolAtLocation(b.name);
      if (symbol) lowerer.stdlibGlobalAliases.set(symbol, b.alias);
    }
    if (b.g !== undefined) {
      out.push({
        kind: "assign",
        localId: b.g.id,
        value: lowerer.coerceInto(b.name, b.value, b.g.type),
        ...(b.g.tdz ? { initializes: true as const } : {}),
        loc,
      });
    } else {
      const local = lowerer.declareLocal(b.name, b.name.text, b.value.type, isLet);
      out.push({ kind: "varDecl", localId: local.id, init: b.value, loc });
    }
  }
  return out;
}

/** `const { ANY, parse } = Comparator` in a JavaScript file, where the
 * declaration's initializer names the class exactly (staticReceiverClass):
 * one static read per element, left to right. False, with nothing
 * emitted, for other sources (a parameter or nested pattern over a class
 * value), which keep the class-value refusal. */
function lowerClassValuePattern(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  isLet: boolean,
  out: IrStmt[],
): boolean {
  const decl = pattern.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer === undefined) return false;
  let receiver: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
  const info = staticReceiverClass(lowerer, receiver);
  if (info === null) return false;
  for (const el of pattern.elements.nodes) {
    if (el.name === undefined) continue;
    if (el.dotDotDotToken)
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over class values (the rest object copies the class's own enumerable statics)",
      );
    const prop = el.propertyName ?? el.name;
    const name =
      ts.isIdentifier(prop) ||
      ts.isComputedPropertyName(prop) ||
      ts.isStringLiteralLike(prop) ||
      ts.isNumericLiteral(prop)
        ? patternKeyNameOf(lowerer, prop as ts.PropertyName)
        : null;
    if (name === null)
      lowerer.unsupported(
        "SC1031",
        el,
        "destructuring with computed keys that do not fold to one property name",
      );
    if (name === "prototype" || name.startsWith("#"))
      lowerer.unsupported("SC1031", el, `destructuring '${name}' from a class value`);
    let value = lowerClassStaticRead(lowerer, info, name, receiver, receiver);
    if (value === null)
      lowerer.unsupported(
        "SC1031",
        el,
        `destructuring the property '${name}' the class '${info.def.jsName ?? info.def.name}' does not declare as a static`,
      );
    if (el.initializer) value = applyBindingDefault(lowerer, el, value);
    lowerer.bindPatternTarget(el.name, value, isLet, out);
  }
  return true;
}

/** `x = dflt` on a pattern position whose source value always EXISTS
 * (tuple positions, record fields): JS evaluates the default exactly
 * when the value is undefined — the undefined-arm ternary, lazy, so
 * earlier elements' bindings are referenceable and a default on a value
 * with no undefined arm is dead code that never evaluates (both JS's
 * rules; null never triggers a default). Returns the defaulted value at
 * the binding's own type — identifier bindings and nested patterns
 * alike (the caller's bindPatternTarget recurses through the latter). */
export function applyBindingDefault(
  lowerer: Lowerer,
  el: ts.BindingElement,
  value: IrExpr,
): IrExpr {
  const name = el.name!; // callers skip nameless elisions
  if (value.type.kind === "dyn") {
    const loc = value.loc;
    const local = lowerer.declareHiddenLocal("%bindingDefault", DYN);
    const ref = varRef(local.id, DYN, loc);
    const result: IrExpr = {
      kind: "ternary",
      cond: { kind: "dynTest", test: "undefined", value: ref, type: BOOL, loc },
      then: lowerer.lowerExprExpecting(el.initializer!, DYN),
      else_: ref,
      type: DYN,
      loc,
    };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
      result,
      type: DYN,
      loc,
    };
  }
  if (value.type.kind !== "union") return value; // no undefined arm: dead default
  if (lowerer.armTag(value.type.unionId, UNDEFINED_T) < 0) return value;
  const bodyT = patternBindingType(lowerer, name);
  if (!bodyT || bodyT.kind === "void") lowerer.badType(name, lowerer.typeOf(name));
  return undefArmDefault(lowerer, el, el.initializer!, value, bodyT);
}

/** The undefined-arm default core: `value` (a union carrying an undefined
 * arm) tests for that arm; the default expression fills it, a present
 * value narrows/re-tags into `bodyT`. Shared by pattern elements,
 * destructuring assignment, and the array-position bounds machinery. */
function undefArmDefault(
  lowerer: Lowerer,
  blame: ts.Node,
  init: ts.Expression,
  value: IrExpr,
  bodyT: IrType,
): IrExpr {
  const fieldType = value.type;
  if (fieldType.kind !== "union") return value; // no undefined arm: dead default
  const undefTag = lowerer.armTag(fieldType.unionId, UNDEFINED_T);
  if (undefTag < 0) return value;
  const loc = value.loc;
  const isUndef: IrExpr = {
    kind: "unionIsTag",
    unionId: fieldType.unionId,
    tag: undefTag,
    negated: false,
    value,
    type: BOOL,
    loc,
  };
  if (typeEquals(bodyT, fieldType)) {
    // The default may ITSELF be undefined-armed: the binding keeps the
    // full union, present values pass through unchanged.
    const dflt = lowerer.lowerExprExpecting(init, bodyT);
    return { kind: "ternary", cond: isUndef, then: dflt, else_: value, type: bodyT, loc };
  }
  let present: IrExpr | null = null;
  if (bodyT.kind === "dyn" && lowerer.dynConvertible(fieldType)) {
    // The undefined arm is handled by the ternary. A present JSON-safe
    // union can cross into the binding's checked-dynamic slot.
    present = lowerer.coerceInto(blame, value, bodyT);
  } else if (bodyT.kind === "union") {
    const retag = lowerer.unionRetagHelper(fieldType.unionId, bodyT.unionId, loc);
    if (retag) present = { kind: "call", callee: retag, args: [value], type: bodyT, loc };
  } else {
    // Single-arm binding: sound only when the field is exactly
    // `bodyT | undefined` — a wider field keeps the fence (a narrow
    // would misread a stranded arm).
    const def = lowerer.unions.get(fieldType.unionId);
    const tag = lowerer.armTag(fieldType.unionId, bodyT);
    if (def && def.arms.length === 2 && tag >= 0) {
      present = { kind: "unionNarrow", unionId: fieldType.unionId, tag, value, type: bodyT, loc };
    }
  }
  if (!present) {
    lowerer.unsupported(
      "SC1031",
      blame,
      `defaults binding '${lowerer.fmt(fieldType)}' fields as '${lowerer.fmt(bodyT)}'`,
    );
  }
  const dflt = lowerer.lowerExprExpecting(init, bodyT);
  return { kind: "ternary", cond: isUndef, then: dflt, else_: present, type: bodyT, loc };
}

/** A default expression that runs no program code and cannot reach the
 * destructuring source: a literal, `null`/`true`/`false`, `void 0`, or a
 * plain binding read. Such a default cannot grow the source array, so the
 * positions after it keep their plain reads (zero cost). */
function patternDefaultIsPure(e: ts.Expression): boolean {
  const node = withoutParentheses(e);
  if (
    ts.isLiteralExpression(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return true;
  if (ts.isIdentifier(node)) return true;
  return ts.isVoidExpression(node) && patternDefaultIsPure(node.expression);
}

/** Whether one element of a BINDING pattern can run program code between
 * the pattern's positional reads: an impure default, a nested pattern
 * holding one or a checked-dynamic member read (a getter), or a computed
 * key that is itself impure. */
function bindingElementRunsUserCode(lowerer: Lowerer, el: ts.BindingElement): boolean {
  if (el.name === undefined) return false;
  if (el.initializer !== undefined && !patternDefaultIsPure(el.initializer)) return true;
  return ts.isIdentifier(el.name) ? false : bindingPatternRunsUserCode(lowerer, el.name);
}

function bindingPatternRunsUserCode(
  lowerer: Lowerer,
  pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern,
): boolean {
  if (ts.isObjectBindingPattern(pattern)) {
    // Each member of a checked-dynamic source is the runtime's keyed read,
    // which can run a getter.
    let dynamic = true;
    try {
      dynamic = lowerer.mapTypeOf(lowerer.typeOf(pattern))?.kind === "dyn";
    } catch {
      dynamic = true; // a type the checker cannot answer: assume a getter
    }
    if (dynamic) return true;
  }
  return pattern.elements.nodes.some((el) => {
    if (ts.isOmittedExpression(el) || el.name === undefined) return false;
    if (bindingElementRunsUserCode(lowerer, el)) return true;
    const key = el.propertyName;
    return (
      key !== undefined && ts.isComputedPropertyName(key) && !patternDefaultIsPure(key.expression)
    );
  });
}

type ArrayPatternEffects = {
  readable: boolean;
  runsUserCode: boolean;
  runsBeforeStep?: boolean;
};

/** Classify code that can run before the step (a member reference), or
 * afterward (a default, a setter, or a nested pattern). */
function assignmentElementEffects(el: ts.Expression): ArrayPatternEffects {
  if (ts.isOmittedExpression(el)) return { readable: false, runsUserCode: false };
  const node = withoutParentheses(el);
  const defaulted =
    ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  const target = withoutParentheses(
    defaulted ? node.left : ts.isSpreadElement(node) ? node.expression : node,
  );
  return {
    readable: true,
    runsUserCode: !ts.isIdentifier(target) || (defaulted && !patternDefaultIsPure(node.right)),
    runsBeforeStep: ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target),
  };
}

/** Pick the first step that must track exhaustion, or -1 for plain reads.
 * A target reference can grow the source before its own step, so start at
 * the previous position. A default, setter, or nested pattern can grow it
 * after the step, so start at its own position if a later read can observe
 * the growth. With no effects before that first tracked step, checking
 * the length there also detects any earlier exhaustion. */
function arrayLatchStart(elements: readonly ArrayPatternEffects[]): number {
  let laterRead = false;
  let start = -1;
  for (let i = elements.length - 1; i >= 0; i--) {
    const element = elements[i]!;
    if (element.runsBeforeStep && i > 0) start = i - 1;
    else if (element.runsUserCode && laterRead) start = i;
    laterRead ||= element.readable;
  }
  return start;
}

/** Declares an array pattern's hidden `%destrDone` latch, false. */
function declareDestructuringDoneFlag(
  lowerer: Lowerer,
  loc: SrcLoc,
  out: IrStmt[],
): { id: string } {
  const flag = lowerer.declareHiddenLocal("%destrDone", BOOL, true);
  out.push({
    kind: "varDecl",
    localId: flag.id,
    init: { kind: "boolLit", value: false, type: BOOL, loc },
    loc,
  });
  return { id: flag.id };
}

/** One array pattern position's in-range test under the latch (the
 * iterator step): false once an earlier position was past the end, and it
 * latches that state here so a source grown afterwards never yields a later
 * element. Call it at the step's turn: after an assignment target's
 * reference is evaluated, before the position's default, nested pattern,
 * or setter runs. */
function destructuringPositionInRange(
  lowerer: Lowerer,
  out: IrStmt[],
  done: { id: string },
  lengthOf: () => IrExpr,
  index: number,
  loc: SrcLoc,
): IrExpr {
  const doneRef = (): IrExpr => varRef(done.id, BOOL, loc);
  const inRange = lowerer.declareHiddenLocal("%dinRange", BOOL);
  out.push({
    kind: "varDecl",
    localId: inRange.id,
    init: {
      kind: "logical",
      op: "&&",
      left: { kind: "unary", op: "!", operand: doneRef(), type: BOOL, loc },
      right: {
        kind: "bin",
        op: "<",
        left: numLit(index, loc),
        right: lengthOf(),
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    },
    loc,
  });
  // `inRange` is already false once done, so the step's result alone is
  // the new latch.
  out.push({
    kind: "assign",
    localId: done.id,
    value: { kind: "unary", op: "!", operand: varRef(inRange.id, BOOL, loc), type: BOOL, loc },
    loc,
  });
  return varRef(inRange.id, BOOL, loc);
}

/** A positional read guarded by the latch: undefined once the pattern's
 * iterator is done, at the read's own type. Null when the read's type has
 * no undefined to answer with (the default's own bounds test carries the
 * latch instead). */
function latchedArrayRead(lowerer: Lowerer, read: IrExpr, inRange: IrExpr): IrExpr | null {
  const missing =
    read.type.kind === "dyn"
      ? dynUndefinedExpr(read.loc)
      : lowerer.wrappedUndefined(read.type, read.loc);
  if (!missing) return null;
  return {
    kind: "ternary",
    cond: inRange,
    then: read,
    else_: missing,
    type: read.type,
    loc: read.loc,
  };
}

/** An array source's `length`, read through the intrinsic its kind owns. */
function arrayLengthRead(source: IrExpr, loc: SrcLoc): IrExpr {
  return source.type.kind === "bytes"
    ? {
        kind: "bytesIntrinsic",
        method: "length",
        receiver: source,
        args: [],
        type: F64,
        loc,
      }
    : { kind: "arrIntrinsic", method: "length", receiver: source, args: [], type: F64, loc };
}

/** An array binding default tests the value produced by the read. Holes,
 * out-of-range positions, and explicit undefined share the same arm.
 * Typed-array reads retain the separate bounds check below. */
function arrayPositionDefault(
  lowerer: Lowerer,
  el: ts.BindingElement,
  read: IrExpr,
  srcRef: () => IrExpr,
  index: number,
  elemT: IrType,
  out: IrStmt[],
  /** The latched in-range test (destructuringPositionInRange) of a pattern
   * whose earlier element can grow the source; the bounds test below then
   * carries the latch instead of reading the length again. */
  inRangeOverride?: IrExpr,
): IrExpr {
  const name = el.name!; // callers skip nameless elisions
  const bodyT = patternBindingType(lowerer, name);
  if (!bodyT || bodyT.kind === "void") lowerer.badType(name, lowerer.typeOf(name));
  return arrayPositionDefaultValue(
    lowerer,
    name,
    el.initializer!,
    read,
    srcRef,
    index,
    elemT,
    bodyT,
    out,
    inRangeOverride,
  );
}

/** The array-position default core (the bounds test + undefined-arm
 * machinery), shared with destructuring ASSIGNMENT, whose target type
 * arrives from the existing binding instead of the checker. */
function arrayPositionDefaultValue(
  lowerer: Lowerer,
  blame: ts.Node,
  init: ts.Expression,
  read: IrExpr,
  srcRef: () => IrExpr,
  index: number,
  elemT: IrType,
  bodyT: IrType,
  out: IrStmt[],
  /** The caller's latched in-range test, when the pattern needs one. */
  inRangeOverride?: IrExpr,
): IrExpr {
  const loc = read.loc;
  if (read.type.kind === "union" && lowerer.armTag(read.type.unionId, UNDEFINED_T) >= 0) {
    const tmp = lowerer.declareHiddenLocal("%delem", read.type);
    out.push({ kind: "varDecl", localId: tmp.id, init: read, loc });
    return undefArmDefault(lowerer, blame, init, varRef(tmp.id, read.type, loc), bodyT);
  }
  // The unit-only element (a declared-empty-tuple source riding the
  // array representation): every read is undefined — the default IS the
  // binding.
  if (isUnitType(elemT)) {
    return lowerer.lowerExprExpecting(init, bodyT);
  }
  const inRange: IrExpr =
    inRangeOverride === undefined
      ? {
          kind: "bin",
          op: "<",
          left: { kind: "numLit", value: index, type: F64, loc },
          right: arrayLengthRead(srcRef(), loc),
          type: BOOL,
          loc,
        }
      : inRangeOverride;
  const undefTag = elemT.kind === "union" ? lowerer.armTag(elemT.unionId, UNDEFINED_T) : -1;
  if (elemT.kind === "union" && undefTag >= 0) {
    const wrapped = lowerer.wrappedUndefined(elemT, loc);
    if (!wrapped) lowerer.badType(blame, lowerer.typeOf(blame)); // defensive: the arm was just found
    const tmp = lowerer.declareHiddenLocal("%delem", elemT);
    out.push({
      kind: "varDecl",
      localId: tmp.id,
      init: { kind: "ternary", cond: inRange, then: read, else_: wrapped, type: elemT, loc },
      loc,
    });
    return undefArmDefault(
      lowerer,
      blame,
      init,
      { kind: "varRef", localId: tmp.id, type: elemT, loc },
      bodyT,
    );
  }
  // No undefined arm in bounds: the default fires exactly past the end.
  return {
    kind: "ternary",
    cond: inRange,
    then: lowerer.coerceInto(blame, read, bodyT),
    else_: lowerer.lowerExprExpecting(init, bodyT),
    type: bodyT,
    loc,
  };
}

/** Array rest copies values and materializes holes. Removing the prefix
 * through the copying splice primitive preserves the payload ABI. */
function arrayRestValue(receiver: IrExpr, from: number, type: IrType, loc: SrcLoc): IrExpr {
  return {
    kind: "arrIntrinsic",
    method: "toSpliced",
    receiver,
    args: [numLit(0, loc), numLit(from, loc), { kind: "arrayLit", elems: [], type, loc }],
    type,
    loc,
  };
}

/** The fresh tail for `[head, ...rest]` over a TUPLE source, packed under
 * the checker's own rest type: an ARRAY of the remaining positions (each
 * read coercing into the element type) or a tuple RECORD when the
 * positions stay heterogeneous. Both are fresh copies — exactly JS's
 * surplus packing, which builds a new array. */
function tupleRestValue(
  lowerer: Lowerer,
  el: ts.BindingElement,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "record" },
  shape: import("../../ir/ir.js").IrRecordShape,
  from: number,
): IrExpr {
  if (el.initializer) {
    lowerer.unsupported("SC1031", el, "defaults on rest elements"); // tsc rejects; defensive
  }
  const restT = patternBindingType(lowerer, el.name!); // callers skip nameless elisions
  return tupleTailValue(lowerer, el, srcRef, srcType, shape, from, restT);
}

/** The tuple-tail packing core, shared with destructuring ASSIGNMENT
 * (whose rest type arrives from the existing binding). */
function tupleTailValue(
  lowerer: Lowerer,
  blame: ts.Node,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "record" },
  shape: import("../../ir/ir.js").IrRecordShape,
  from: number,
  restT: IrType | null,
): IrExpr {
  const loc = locOf(blame);
  const reads: IrExpr[] = [];
  for (let j = from; j < shape.fields.length; j++) {
    const field = shape.fields.find((f) => f.name === String(j));
    if (!field) break; // defensive: tuple shapes are densely positional
    reads.push({
      kind: "recordGet",
      obj: srcRef(),
      shapeId: srcType.shapeId,
      field: field.name,
      type: field.type,
      loc,
    });
  }
  if (restT?.kind === "array") {
    return {
      kind: "arrayLit",
      elems: reads.map((r) => lowerer.coerceInto(blame, r, restT.elem)),
      type: restT,
      loc,
    };
  }
  if (restT?.kind === "record") {
    const restShape = lowerer.shapes.get(restT.shapeId);
    if (restShape?.tuple && restShape.fields.length === reads.length) {
      return {
        kind: "recordLit",
        fields: reads.map((r, j) => {
          const f = restShape.fields.find((x) => x.name === String(j))!;
          return { name: f.name, value: lowerer.coerceInto(blame, r, f.type) };
        }),
        type: restT,
        loc,
      };
    }
  }
  lowerer.unsupported(
    "SC1031",
    blame,
    restT
      ? `rest elements packing this tuple's tail as '${lowerer.fmt(restT)}'`
      : "rest elements whose packed type has no static mapping",
  );
}

/** The fresh record for `{ a, ...rest }` over a RECORD source: the
 * checker's rest type names exactly the unconsumed fields, and each
 * copies out of the source at destructure time (JS's CopyDataProperties
 * is a fresh object of copied values too, so mutations through the rest
 * binding never reach the source — and records have no getters to make
 * the copy observable). An INDEX-SIGNATURE source or rest type takes the
 * interned `%rec.rest` capture reshape with the pattern's literal keys as
 * its exclusion set (lowerRecordRestCaptureHelper), which enumerates the
 * source's remaining declared fields and overflow entries exactly as the
 * source's own Object.keys does. A rest type that is CLOSED over such a
 * source keeps a named fence: the undeclared entries have no slot. */
function objectRestValue(
  lowerer: Lowerer,
  el: ts.BindingElement,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "record" },
  shape: {
    fields: readonly { name: string; type: IrType }[];
    indexValue?: IrType;
    declaredOrder?: readonly string[];
  },
): IrExpr {
  const loc = locOf(el);
  const restT = patternBindingType(lowerer, el.name!); // callers skip nameless elisions
  // The consumed set is the pattern's literal sibling keys: a computed
  // sibling would make it a runtime fact and fences.
  const consumed = new Set<string>();
  let computedSibling = false;
  if (ts.isObjectBindingPattern(el.parent)) {
    for (const sib of el.parent.elements.nodes) {
      if (sib === el || sib.dotDotDotToken) continue;
      const key = sib.propertyName ?? sib.name;
      if (key && ts.isComputedPropertyName(key)) computedSibling = true;
      else if (key && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key)))
        consumed.add(key.text);
    }
  }
  // A DYN rest type is the top-type spelling (`const { ...rest } = src`
  // where the checker's rest type is `{}` — every field consumed, or the
  // empty-source `const { ...empty } = {}`): CopyDataProperties still
  // builds a fresh object of the UNCONSUMED fields, so pack them as the
  // record they are and ride the ordinary record→dyn conversion into the
  // binding. Computed sibling keys would make the consumed set a runtime
  // fact, and reserved accessor slots are closures, not data — both fence.
  if (restT?.kind === "dyn") {
    const rem = shape.fields.filter((f) => !consumed.has(f.name));
    if (computedSibling || rem.some((f) => f.name.startsWith("%"))) {
      lowerer.unsupported(
        "SC1031",
        el,
        computedSibling
          ? "rest bindings beside computed keys (the consumed set is a runtime fact)"
          : "rest bindings over index-signature or accessor shapes (the entries would need overflow packing)",
      );
    }
    // An INDEX-SIGNATURE source packs into the source-derived hybrid (the
    // remaining declared fields plus the source's own overflow slot), so
    // the undeclared entries survive the copy.
    if (shape.indexValue !== undefined) {
      fenceIntegerKeyRest(lowerer, el, rem);
      const derivedId = lowerer.shapes.intern(
        rem.map((f) => ({ ...f })),
        false,
        shape.indexValue,
        (shape.declaredOrder ?? shape.fields.map((f) => f.name)).filter((n) =>
          rem.some((f) => f.name === n),
        ),
      );
      const helper = lowerRecordRestCaptureHelper(
        lowerer,
        srcType.shapeId,
        derivedId,
        [...consumed],
        loc,
      );
      if (helper !== null) {
        return lowerer.coerceInto(
          el,
          {
            kind: "call",
            callee: helper,
            args: [srcRef()],
            type: { kind: "record", shapeId: derivedId },
            loc,
          },
          DYN,
        );
      }
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over index-signature or accessor shapes (the entries would need overflow packing)",
      );
    }
    const packed: IrExpr = {
      kind: "recordLit",
      fields: rem.map((f) => ({
        name: f.name,
        value: lowerer.presenceKeepingCopy(
          srcRef(),
          srcType.shapeId,
          f.name,
          {
            kind: "recordGet",
            obj: srcRef(),
            shapeId: srcType.shapeId,
            field: f.name,
            type: f.type,
            loc,
          },
          loc,
          f,
        ),
      })),
      type: {
        kind: "record",
        shapeId: lowerer.shapes.intern(rem.map((f) => ({ ...f }))),
      },
      loc,
    };
    return lowerer.coerceInto(el, packed, DYN);
  }
  if (restT?.kind !== "record") {
    lowerer.unsupported(
      "SC1031",
      el,
      restT
        ? `rest bindings packing the remaining fields as '${lowerer.fmt(restT)}' (only plain record types pack)`
        : "rest bindings whose packed type has no static mapping (only plain record types pack)",
    );
  }
  const restShape = lowerer.shapes.get(restT.shapeId);
  if (!restShape)
    throw new InternalCompilerError(
      `lowerer bug: rest binding over unknown shape ${restT.shapeId}`,
    );
  if (restShape.indexValue !== undefined || shape.indexValue !== undefined) {
    // An INDEX-SIGNATURE source or rest type: the capture reshape with the
    // pattern's literal keys excluded. A CLOSED rest type over a source
    // with an overflow slot has nowhere to put the undeclared entries.
    if (computedSibling) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings beside computed keys (the consumed set is a runtime fact)",
      );
    }
    fenceIntegerKeyRest(lowerer, el, restShape.fields);
    // Reserved accessor slots are closures, not data: the reshape copies
    // declared values, and JS's copy would call the getters.
    if (shape.fields.some((f) => f.name.startsWith("%"))) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over accessor shapes (the entries are closures, not data)",
      );
    }
    if (restShape.indexValue === undefined) {
      lowerer.unsupported(
        "SC1031",
        el,
        `rest bindings packing an index-signature source into the closed rest type '${lowerer.fmt(restT)}' (its undeclared keys have no slot)`,
      );
    }
    const helper = lowerRecordRestCaptureHelper(
      lowerer,
      srcType.shapeId,
      restT.shapeId,
      [...consumed],
      loc,
    );
    if (helper === null) {
      lowerer.unsupported(
        "SC1031",
        el,
        "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)",
      );
    }
    return { kind: "call", callee: helper, args: [srcRef()], type: restT, loc };
  }
  const fields = restShape.fields.map((f) => {
    const srcField = shape.fields.find((s) => s.name === f.name);
    if (!srcField) {
      lowerer.unsupported(
        "SC1031",
        el,
        `the rest field '${f.name}' the source's shape does not carry`,
      );
    }
    const read: IrExpr = {
      kind: "recordGet",
      obj: srcRef(),
      shapeId: srcType.shapeId,
      field: srcField.name,
      type: srcField.type,
      loc,
    };
    return {
      name: f.name,
      value: lowerer.presenceKeepingCopy(
        srcRef(),
        srcType.shapeId,
        srcField.name,
        lowerer.coerceInto(el, read, f.type),
        loc,
        f,
      ),
    };
  });
  return lowerer.keyOrder.copy({ kind: "recordLit", fields, type: restT, loc }, srcType.shapeId);
}

/** The fresh record for `{ a, ...rest }` over a CLASS-INSTANCE source:
 * JS's CopyDataProperties copies the OWN ENUMERABLE properties — the
 * instance FIELDS, base chain included, in property-creation order
 * (base constructors assign theirs first) — and never the prototype
 * members (methods and accessors stay behind; the checker's rest type
 * excludes them too, so the two sides agree). The packed record must
 * agree with the checker's rest type field-for-field — a non-public
 * field IS copied by JS but the rest type cannot name it (undiagnosed
 * divergence; fence) — and key-for-key in ORDER: the packed shape's
 * JSON/Object.keys order is first-seen global metadata, and a checker
 * rest type that reorders (own-before-inherited) would make the
 * enumeration surfaces diverge from Node, so it fences instead of
 * reordering. Runtime-provided chains (Error/EventEmitter/
 * stream roots) carry runtime-internal state no record copy can
 * reproduce — fenced. ES-#private fields are own but non-enumerable:
 * JS skips them and so does the packing. */
function classInstanceRestValue(
  lowerer: Lowerer,
  blame: ts.Node,
  srcRef: () => IrExpr,
  srcType: IrType & { kind: "object" },
  info: ClassInfo,
  consumed: Set<string>,
  restT: IrType | null,
): IrExpr {
  const loc = locOf(blame);
  if (info.symbolFields?.size) {
    lowerer.unsupported(
      "SC1031",
      blame,
      "rest bindings over class instances with symbol-keyed fields (the copied symbols have no record form)",
    );
  }
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinError || c.builtinEmitter || c.builtinStream || c.builtinEventTarget) {
      lowerer.unsupported(
        "SC1031",
        blame,
        "rest bindings over runtime-provided class instances (Error/EventEmitter/stream internals have no record form)",
      );
    }
  }
  if (restT?.kind !== "record") {
    lowerer.unsupported(
      "SC1031",
      blame,
      restT
        ? `rest bindings packing the remaining properties as '${lowerer.fmt(restT)}' (only plain record types pack)`
        : "rest bindings whose packed type has no static mapping (only plain record types pack)",
    );
  }
  const restShape = lowerer.shapes.get(restT.shapeId);
  if (!restShape)
    throw new InternalCompilerError(
      `lowerer bug: rest binding over unknown shape ${restT.shapeId}`,
    );
  if (restShape.indexValue || restShape.tuple) {
    lowerer.unsupported(
      "SC1031",
      blame,
      "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)",
    );
  }
  const remaining = info.def.fields.filter(
    (f) => !f.name.startsWith("#") && !f.name.startsWith("%") && !consumed.has(f.name),
  );
  for (const f of remaining) {
    if (!restShape.fields.some((rf) => rf.name === f.name)) {
      lowerer.unsupported(
        "SC1031",
        blame,
        `rest bindings over instances of '${info.def.jsName ?? info.def.name}' (JS copies the non-public field '${f.name}' into the rest object, which the rest type cannot name)`,
      );
    }
  }
  for (const rf of restShape.fields) {
    if (!remaining.some((f) => f.name === rf.name)) {
      lowerer.unsupported(
        "SC1031",
        blame,
        `the rest field '${rf.name}' is not an instance field of '${info.def.jsName ?? info.def.name}'`,
      );
    }
  }
  const emitOrder = restShape.declaredOrder ?? restShape.fields.map((f) => f.name);
  const orderMatches = (order: readonly string[]): boolean =>
    order.length === remaining.length && order.every((n, i) => n === remaining[i]!.name);
  const deferOrderCheck =
    lowerer.instantiationContext !== null &&
    lowerer.onEdge !== null &&
    !isJsSourceFile(ts.getSourceFileOfNode(blame));
  if (!deferOrderCheck) {
    if (!orderMatches(emitOrder)) {
      lowerer.unsupported(
        "SC1031",
        blame,
        "rest bindings over class instances whose packed key order cannot match Node's (Object.keys/JSON.stringify would enumerate the copied fields in a different order)",
      );
    }
  } else {
    // Retained reachability can learn about an earlier source-order body
    // only while a generic instance lowers. Always defer this metadata-only
    // check until that worklist closes: the initial order can settle from
    // wrong to right OR from right to wrong. Unlike emitted helper bodies,
    // there is no IR to rebuild here — only the settled support decision
    // matters.
    const context = lowerer.instantiationContext;
    const countFailure = !lowerer.suppressStats;
    const sf = ts.getSourceFileOfNode(blame);
    lowerer.shapeOrderMetadataFinalizers.push(() => {
      const current = lowerer.shapes.get(restT.shapeId) ?? restShape;
      const currentOrder = current.declaredOrder ?? current.fields.map((f) => f.name);
      if (orderMatches(currentOrder)) return;
      lowerer.requiresHistoricalOrderRelower = true;
      const previous = lowerer.instantiationContext;
      lowerer.instantiationContext = context;
      try {
        if (countFailure) {
          lowerer.stats.statementsFailed++;
          lowerer.bumpFileStat(sf.fileName, "failed");
        }
        lowerer.pushDiag({
          code: "SC1031",
          message:
            "rest bindings over class instances whose packed key order cannot match Node's " +
            "(Object.keys/JSON.stringify would enumerate the copied fields in a different order) are not supported yet",
          loc: locOf(blame),
        });
      } finally {
        lowerer.instantiationContext = previous;
      }
    });
  }
  const fields = remaining.map((f) => {
    const fieldType = info.fields.get(f.name) ?? f.type;
    const read = lowerer.fieldGetExpr(
      { container: "class", obj: srcRef(), className: srcType.className, field: f.name, fieldType },
      loc,
      blame,
    );
    const restFT = restShape.fields.find((rf) => rf.name === f.name)!.type;
    return { name: f.name, value: lowerer.coerceInto(blame, read, restFT) };
  });
  return { kind: "recordLit", fields, type: restT, loc };
}

export function checkBindingElement(
  lowerer: Lowerer,
  el: ts.BindingElement,
  allowDefault = false,
): void {
  if (el.dotDotDotToken) {
    lowerer.unsupported(
      "SC1031",
      el,
      "rest elements in destructuring patterns over checked-value sources",
    );
  }
  if (el.initializer && !allowDefault) {
    lowerer.unsupported(
      "SC1031",
      el,
      "defaults in destructuring positions over checked-value sources",
    );
  }
}

export function bindPatternTarget(
  lowerer: Lowerer,
  name: ts.BindingName,
  value: IrExpr,
  isLet: boolean,
  out: IrStmt[],
  allowDynObject = false,
  keepDyn = false,
): void {
  const loc = value.loc;
  if (ts.isIdentifier(name)) {
    const symbol = lowerer.checker.getSymbolAtLocation(name);
    const g = symbol ? lowerer.globalsBySymbol.get(symbol) : undefined;
    if (g) {
      if (
        value.type.kind === "dyn" &&
        (keepDyn || jsBindingKeepsCheckedObject(lowerer, name, g.type))
      )
        g.type = DYN;
      out.push({
        kind: "assign",
        localId: g.id,
        value: lowerer.coerceInto(name, value, g.type),
        ...(g.tdz ? { initializes: true as const } : {}),
        loc,
      });
      return;
    }
    // A `var`-declared pattern name assigns its function-scoped hoisted
    // slot — `var [a, b] = pair` writes the same bindings a plain
    // `var a = pair[0]` would (hoistVarBinding merges redeclarations).
    // VariableDeclaration hosts only: parameter patterns (also routed
    // here by declareParams) carry no block-scope flag either, but their
    // bindings are the parameters' own.
    if (symbol && hostVariableDeclarationOf(name) !== null && isVarDeclared(name)) {
      const hoisted = hoistVarBinding(lowerer, symbol, name, value.type);
      out.push({
        kind: "assign",
        localId: hoisted.id,
        value: lowerer.coerceInto(name, value, hoisted.type),
        loc,
      });
      return;
    }
    // Preserve checked-value pattern bindings when the inferred type
    // cannot represent them without a refusal or an alias-breaking copy.
    // A name destructured from a container of an evolving array
    // (evolvingArrayHold) may hold the array, which the checker types by
    // the elements written before it.
    const dynStays =
      value.type.kind === "dyn" &&
      (keepDyn ||
        (() => {
          const mapped = lowerer.mapTypeOf(lowerer.typeOf(name));
          return mapped === null || jsBindingKeepsCheckedObject(lowerer, name, mapped);
        })() ||
        readsHeldEvolvingArray(lowerer, name));
    // A pattern binding the checker types `never` has no value of its own
    // to represent: `never` is the uninhabited placeholder the checker
    // leaves where it cannot say what the read holds (a JavaScript pattern
    // over an untyped source is the common case), and never's f64 spelling
    // is the cheapest dead slot, not a conversion. The read IS a runtime
    // value, so bind it at its own type — the declarator's exhaustiveness-
    // witness rule, one target at a time. Without this, destructuring a
    // checked-dynamic member lowers every bound name through `js.toF64`
    // and throws "expected number" for the string the object holds.
    const neverBinding =
      lowerer.checker.isNeverType(lowerer.typeOf(name)) &&
      value.type.kind !== "void" &&
      !isUnitType(value.type);
    let type = neverBinding
      ? value.type
      : dynStays
        ? DYN
        : (lowerer.runtimeOptionalBindingType(name, lowerer.irTypeOf(name)) ??
          lowerer.irTypeOf(name));
    if (type.kind === "void") lowerer.badType(name, lowerer.typeOf(name));
    // Inside a generic instance the checker types a pattern's names from
    // the DECLARED source type, which still mentions the type parameters,
    // while the value comes from the instance's own parameter: the record
    // the call's resolved signature gave. A member the declared type only
    // holds through a type parameter (a mapped type over a template of it)
    // is missing from the mapped declared type and present in the value.
    // The binding is the value's record then: a copy into the narrower one
    // would answer undefined for a member the object holds.
    if (
      lowerer.typeParamBindings !== null &&
      type.kind === "record" &&
      value.type.kind === "record" &&
      value.type.shapeId !== type.shapeId &&
      refinesDeclaredRecord(lowerer, value.type, type)
    )
      type = value.type;
    // Array destructuring positions are ordinary indexed reads. When the
    // checker was built without noUncheckedIndexedAccess it still spells
    // the binding as the bare element type, but the runtime value carries
    // the same `T | undefined` possibility as a direct array read. Adopt
    // that union for an unannotated pattern binding so undefined survives
    // through later locals, templates, operators, and narrowing instead
    // of being extracted with a checked arm read.
    let runtimeOptional = false;
    // The optional-read pre-pass may already have widened the binding to
    // that union; its reads still need the runtime-optional treatment.
    if (
      !dynStays &&
      value.type.kind === "union" &&
      lowerer.armTag(value.type.unionId, UNDEFINED_T) >= 0 &&
      (typeEquals(lowerer.stripUndefinedArm(value.type), type) ||
        (typeEquals(value.type, type) &&
          typeEquals(lowerer.stripUndefinedArm(value.type), lowerer.irTypeOf(name))))
    ) {
      type = value.type;
      runtimeOptional = true;
    }
    // A closure created above this declaration captured the binding first:
    // its TDZ box exists, and this binding fills it (the simple declarator's
    // rule, one target at a time).
    const pre = symbol ? lowerer.ctx.tdzPredeclared.get(symbol) : undefined;
    if (pre !== undefined) {
      lowerer.ctx.tdzPredeclared.delete(symbol!);
      out.push({
        kind: "assign",
        localId: pre.id,
        value: lowerer.coerceInto(name, value, pre.type),
        initializes: true,
        loc,
      });
      // A widened box (an array-destructuring target) keeps its union at
      // reads: the checker types the binding by the element type, which a
      // missing element contradicts. Only a box wider than the checker's
      // binding type was widened (an ordinary forward-captured target keeps
      // its declared type, undefined arm or not), and only a box whose
      // storage really carries the undefined arm may be marked.
      if (
        pre.type.kind === "union" &&
        lowerer.armTag(pre.type.unionId, UNDEFINED_T) >= 0 &&
        !typeEquals(pre.type, lowerer.irTypeOf(name))
      ) {
        const root = lowerer.runtimeOptionalRootOf(pre);
        lowerer.runtimeOptionalLocals.add(root);
        lowerer.runtimeOptionalStorageLocals.add(root);
      }
      return;
    }
    const coerced = lowerer.coerceInto(name, value, type);
    const local = lowerer.declareLocal(name, name.text, type, isLet);
    out.push({ kind: "varDecl", localId: local.id, init: coerced, loc });
    if (runtimeOptional) {
      const runtimeOptionalRoot = lowerer.runtimeOptionalRootOf(local);
      lowerer.runtimeOptionalLocals.add(runtimeOptionalRoot);
      lowerer.runtimeOptionalStorageLocals.add(runtimeOptionalRoot);
    }
    return;
  }
  const tmp = lowerer.declareHiddenLocal("%destr", value.type);
  out.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
  lowerer.lowerBindingPattern(
    name,
    () => ({ kind: "varRef", localId: tmp.id, type: value.type, loc }),
    value.type,
    isLet,
    out,
    undefined,
    allowDynObject,
  );
}

/** Whether record `stored` holds every field of record `declared` at the
 * same type and more fields besides, both plain records (no tuple, no
 * index signature): reads and writes of the declared members mean the same
 * on either, so a binding may be the stored one. */
function refinesDeclaredRecord(
  lowerer: Lowerer,
  stored: IrType & { kind: "record" },
  declared: IrType & { kind: "record" },
): boolean {
  const have = lowerer.shapes.get(stored.shapeId);
  const want = lowerer.shapes.get(declared.shapeId);
  if (!have || !want || have.tuple || want.tuple) return false;
  if (have.indexValue !== undefined || want.indexValue !== undefined) return false;
  if (have.fields.length <= want.fields.length) return false;
  return want.fields.every((field) => {
    const held = have.fields.find((f) => f.name === field.name);
    return (
      held !== undefined && typeEquals(held.type, field.type) && held.optional === field.optional
    );
  });
}

/** For-loop initializers evaluate declarators from left to right. The LLVM
 * loop emitter keeps their scope alive and freshens every captured let
 * binding before the first condition and each subsequent update. */
export function lowerVarDeclList(
  lowerer: Lowerer,
  list: ts.VariableDeclarationList,
): IrStmt | null {
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  if (!isConst && !isLet) {
    const out = list.declarations.nodes.flatMap((decl) => {
      // `for (var {} = {}, [a] = xs; ...)`: pattern declarators ride the
      // declaration desugar (var names assign their hoisted slots).
      if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
        return lowerer.lowerDestructuringDecl(decl, true);
      }
      const lowered = lowerer.lowerVarDecl(decl, true);
      return lowered ? [lowered] : [];
    });
    if (out.length === 0) return null; // `for (var x; ...)` — the hoisted binding needs no init statement
    if (out.length === 1) return out[0]!;
    return { kind: "block", body: out, loc: locOf(list) };
  }
  const out: IrStmt[] = [];
  for (const decl of list.declarations.nodes) {
    if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
      // The pattern desugars to a flat statement list whose bindings are
      // ordinary head declarations (`for (let [a, b] = xs; ...)`: `%destr`
      // plus `a`, `b`), so the loop emitter finds them as head lets and
      // freshens the captured ones per iteration like any other
      // declarator (emit-statements: capturedLets).
      out.push(...lowerer.lowerDestructuringDecl(decl, isLet));
      continue;
    }
    const lowered = lowerer.lowerVarDecl(decl, isLet);
    if (!lowered)
      throw new InternalCompilerError("lowerer bug: for-init declarator resolved to a global");
    out.push(lowered);
  }
  return out.length === 1 ? out[0]! : { kind: "block", body: out, loc: locOf(list) };
}

/** The type of an unannotated TypeScript binding initialized with `[]`
 * whose element type evolves: the checker types the declaration as
 * `never[]` or `any[]` and each later read by the elements written before
 * it, and reads inside closures as the unsettled array. When every read
 * with a settled element type maps to the same array type, the binding has
 * that type. When reads disagree, a write (`xs.push(v)`, `xs.unshift(v)`,
 * `xs.push(...values)`, `xs[i] = v`) stores a value that type's element does
 * not hold, or the binding is reassigned, it is checked-dynamic, as the same
 * binding is at module scope. Null for other bindings. */
function evolvingArrayType(lowerer: Lowerer, decl: ts.VariableDeclaration): IrType | null {
  if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) return null;
  let initializer: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
  if (!ts.isArrayLiteralExpression(initializer) || initializer.elements.nodes.length !== 0)
    return null;
  const unsettled = (t: ts.Type): boolean => {
    if (!lowerer.checker.isArrayType(t)) return false;
    const elem = lowerer.checker.getTypeArguments(t as ts.TypeReference)[0];
    return elem !== undefined && (elem.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0;
  };
  if (!unsettled(lowerer.typeOf(decl.name))) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (symbol === undefined) return null;
  const owner = (node: ts.Node): ts.Node => {
    let n: ts.Node | undefined = node.parent;
    while (n !== undefined && !ts.isFunctionLike(n) && !ts.isSourceFile(n)) n = n.parent;
    return n ?? ts.getSourceFileOfNode(node);
  };
  const scope = owner(decl);
  let result: IrType | null = null;
  // The values the binding's writes store, checked against the element
  // type once the reads settle it.
  const written: ts.Expression[] = [];
  // The file's identifiers are indexed by name once (identifiersNamed), so
  // each binding resolves only the uses spelled like it. A shorthand
  // property (`{ xs }`) is a use too.
  for (const node of identifiersNamed(lowerer, ts.getSourceFileOfNode(decl), decl.name.text)) {
    if (
      node === decl.name ||
      node.pos < scope.pos ||
      node.end > scope.end ||
      (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? lowerer.checker.getShorthandAssignmentValueSymbol(node.parent)
        : lowerer.checker.getSymbolAtLocation(node)) !== symbol
    )
      continue;
    let target: ts.Node = node;
    while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
    const parent = target.parent;
    const reassigned =
      ts.isBinaryExpression(parent) &&
      parent.left === target &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    if (reassigned) return DYN;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === target &&
      (parent.name.text === "push" || parent.name.text === "unshift") &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    )
      written.push(...parent.parent.arguments.nodes);
    else if (
      ts.isElementAccessExpression(parent) &&
      parent.expression === target &&
      ts.isBinaryExpression(parent.parent) &&
      parent.parent.left === parent &&
      parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      written.push(parent.parent.right);
    const t = lowerer.typeOf(node);
    if (unsettled(t)) continue;
    const mapped = lowerer.mapTypeOf(t);
    if (!mapped || mapped.kind !== "array" || (result !== null && !typeEquals(result, mapped)))
      return DYN;
    result = mapped;
  }
  if (result === null || result.kind !== "array") return DYN;
  // The element types a write stores: its value's, or for a spread
  // (`xs.push(...values)`) the source array's element or tuple's elements.
  // Another spread source stores elements this check cannot see.
  const storedTypes = (value: ts.Expression): ts.Type[] | null => {
    if (!ts.isSpreadElement(value)) return [lowerer.typeOf(value)];
    const source = lowerer.typeOf(value.expression);
    if (lowerer.checker.isArrayType(source) || lowerer.checker.isTupleType(source))
      return [...lowerer.checker.getTypeArguments(source as ts.TypeReference)];
    return null;
  };
  for (const value of written) {
    const stored = storedTypes(value);
    if (stored === null) return DYN;
    for (const type of stored) {
      const t = lowerer.mapTypeOf(lowerer.checker.getBaseTypeOfLiteralType(type));
      if (!t || (!typeEquals(t, result.elem) && lowerer.widthLiftPlan(t, result.elem) === null))
        return DYN;
    }
  }
  return result;
}

/** How a TypeScript expression holds an evolving array binding whose reads
 * disagree (evolvingArrayType answers checked-dynamic): "evolving" for the
 * binding itself, "alias" for an unannotated binding initialized with it or
 * with an alias of it (`const alias = xs`), and "container" for an object or
 * array literal with it as a property, element or spread source at any
 * depth (`{ items: xs }`, `[xs]`), an unannotated binding initialized with
 * or destructured from such a literal, and a property or element read of a
 * container (`box.items`). The checker types an alias or container by the
 * elements written before it was taken, but it holds the same array. Null
 * for other expressions. */
function evolvingArrayHold(
  lowerer: Lowerer,
  expr: ts.Expression,
  depth = 0,
): "evolving" | "alias" | "container" | null {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (depth >= 8) return null;
  const binding = (symbol: ts.Symbol | undefined): "evolving" | "alias" | "container" | null => {
    const source = symbol?.valueDeclaration;
    // A name destructured from a container (`const { items } = box`) may
    // be the array or another container.
    if (source !== undefined && ts.isBindingElement(source) && ts.isIdentifier(source.name)) {
      const host = hostVariableDeclarationOf(source.name);
      return host !== null &&
        !host.type &&
        host.initializer !== undefined &&
        evolvingArrayHold(lowerer, host.initializer, depth + 1) === "container"
        ? "container"
        : null;
    }
    if (source === undefined || !ts.isVariableDeclaration(source) || source.type) return null;
    const evolved = evolvingArrayType(lowerer, source);
    if (evolved !== null) return evolved.kind === "dyn" ? "evolving" : null;
    if (source.initializer === undefined) return null;
    const held = evolvingArrayHold(lowerer, source.initializer, depth + 1);
    return held === "evolving" ? "alias" : held;
  };
  if (ts.isIdentifier(expr)) return binding(lowerer.checker.getSymbolAtLocation(expr));
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr))
    return evolvingArrayHold(lowerer, expr.expression, depth + 1) === "container"
      ? "container"
      : null;
  // A spread of the array itself (`{ ...xs }`, `[...xs]`) copies its
  // elements, as in Node; a spread of a container copies its references.
  if (ts.isObjectLiteralExpression(expr)) {
    for (const property of expr.properties.nodes) {
      const held = ts.isPropertyAssignment(property)
        ? evolvingArrayHold(lowerer, property.initializer, depth + 1)
        : ts.isShorthandPropertyAssignment(property)
          ? binding(lowerer.checker.getShorthandAssignmentValueSymbol(property))
          : ts.isSpreadAssignment(property) &&
              evolvingArrayHold(lowerer, property.expression, depth + 1) === "container"
            ? "container"
            : null;
      if (held !== null) return "container";
    }
    return null;
  }
  if (ts.isArrayLiteralExpression(expr)) {
    for (const element of expr.elements.nodes) {
      const held = ts.isSpreadElement(element)
        ? evolvingArrayHold(lowerer, element.expression, depth + 1) === "container"
          ? "container"
          : null
        : evolvingArrayHold(lowerer, element, depth + 1);
      if (held !== null) return "container";
    }
  }
  return null;
}

/** Whether a TypeScript expression is an alias or container of an evolving
 * array binding whose reads disagree (evolvingArrayHold). Its value is
 * checked-dynamic, and the checker's type for it lists only the elements
 * written before it was taken, so element reads through it stay
 * checked-dynamic instead of checking against that type. */
export function readsHeldEvolvingArray(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return false;
  const held = evolvingArrayHold(lowerer, expr);
  return held === "alias" || held === "container";
}

/** Whether a TypeScript object or array literal holds an evolving array
 * binding whose reads disagree (evolvingArrayHold), so it builds as a
 * checked-dynamic literal that keeps the array. */
export function holdsEvolvingArray(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return false;
  return evolvingArrayHold(lowerer, expr) === "container";
}

/** An unannotated binding initialized with an evolving array binding whose
 * reads disagree, or with an alias or container of one (evolvingArrayHold):
 * it takes the array's checked-dynamic type, so it sees the later writes.
 * Null for other bindings. */
function evolvingArrayHolderType(lowerer: Lowerer, decl: ts.VariableDeclaration): IrType | null {
  if (decl.initializer === undefined) return null;
  return evolvingArrayHold(lowerer, decl.initializer) === null ? null : DYN;
}

/** Whether evaluating `expr` can answer `undefined` from an indexed read the
 * checker types as its element type: an array's missing element, a string
 * index past the end, or an absent record key. The lowering of every such
 * read widens its result with `undefined`, so a value derived from one can
 * hold it even when the checker's type does not. Nested functions and class
 * bodies are skipped: their element reads do not run as part of this value. */
function expressionMayReadAbsentElement(lowerer: Lowerer, expr: ts.Expression): boolean {
  let found = false;
  ts.walkPreorder(expr, (node) => {
    if (found) return "stop";
    if (ts.isFunctionLike(node) || ts.isClassLikeDeclaration(node)) return "skip";
    if (ts.isElementAccessExpression(node)) {
      const receiver = lowerer.typeOf(node.expression);
      if (lowerer.checker.isTupleType(receiver) && ts.isNumericLiteral(node.argumentExpression)) {
        // A rest binding's array length is caller-controlled: even a
        // tuple-typed rest parameter (`...xs: [string, ...string[]]`) can
        // receive fewer arguments through a cast or a JavaScript caller.
        let restReceiver: ts.Expression = node.expression;
        while (ts.isParenthesizedExpression(restReceiver)) restReceiver = restReceiver.expression;
        if (ts.isIdentifier(restReceiver)) {
          const decl = lowerer.checker.getSymbolAtLocation(restReceiver)?.valueDeclaration;
          if (decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined) {
            found = true;
            return "stop";
          }
        }
        const ref = receiver as ts.TypeReference;
        const flags = (ref.elementFlags as ts.ElementFlags[] | undefined) ?? [];
        const elements = lowerer.checker.getTypeArguments(ref);
        const index = Number(node.argumentExpression.text);
        // A rest/variadic slot can be absent at every position from the
        // rest onward (`[string, ...string[]]` -> 1, 2, ...), and a
        // homogeneous rest tuple (`[...string[]]`) starts at 0. Without
        // element flags, the rest slot is the array-typed element.
        const restFlag = ts.ElementFlags.Rest | ts.ElementFlags.Variadic;
        const declaredRest = declaredTupleRestStart(lowerer, node.expression);
        const restIndex =
          declaredRest ??
          (flags.length > 0
            ? flags.findIndex((flag) => (flag & restFlag) !== 0)
            : elements.findIndex((element) => lowerer.checker.isArrayType(element)));
        if (index >= 0) {
          if (restIndex >= 0 && index >= restIndex) {
            // Rest slot: absent-capable.
          } else if (flags.length > 0) {
            // Only a REQUIRED position before the rest is present; an
            // optional or past-the-end position keeps the absent arm.
            if (index < flags.length && (flags[index]! & ts.ElementFlags.Required) !== 0)
              return undefined;
          } else if (index < elements.length) {
            return undefined;
          }
        }
      }
      found = true;
      return "stop";
    }
    return undefined;
  });
  return found;
}

/** A single static type for an initializer-less `let` without an
 * annotation whose later plain writes all agree. An evolving local reads as
 * `undefined` until control flow proves a write, so a scalar slot is sound
 * only when every ordinary use already has that concrete flow type (or an
 * arm of it). A write of `null` or `undefined` joins the written type as an
 * optional arm (`let stat; try { stat = lstatSync(".") } catch { stat = null }`
 * holds `Stats | null`). A write's call counts when its signature is
 * declared in the standard library, whose return types are declared rather
 * than inferred from JavaScript. A closure capture can observe the local
 * before an outer assignment, and the checker leaves captured evolving lets
 * broad: a captured runtime handle (`let child; if (...) child = spawn(...)`)
 * takes the handle or `undefined`, which nested functions read as a
 * checked-dynamic value (closureDynLets), and other captured bindings stay
 * checked-dynamic. */
export function inferredEvolvingLetType(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): IrType | null {
  if (!ts.isIdentifier(decl.name)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  const scope = decl.parent?.parent?.parent;
  if (symbol === undefined || (!ts.isBlock(scope) && !ts.isSourceFile(scope))) return null;
  // Another module reads an exported binding, which this scan does not see.
  if (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export) return null;

  // A shorthand property's name (`{ width }`) resolves to the property
  // symbol, but it reads the binding: the checker's shorthand-value symbol.
  const refersToBinding = (node: ts.Identifier): boolean =>
    (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? lowerer.checker.getShorthandAssignmentValueSymbol(node.parent)
      : lowerer.checker.getSymbolAtLocation(node)) === symbol;
  const isPlainAssignmentTarget = (node: ts.Identifier): boolean => {
    let target: ts.Expression = node;
    while (ts.isParenthesizedExpression(target.parent) && target.parent.expression === target) {
      target = target.parent;
    }
    const parent = target.parent;
    return (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === target
    );
  };
  const captures = (fn: ts.Node): boolean => {
    let captured = false;
    ts.walkPreorder(fn, (node) => {
      if (node !== fn && ts.isIdentifier(node) && refersToBinding(node)) {
        captured = true;
        return "stop";
      }
      return undefined;
    });
    return captured;
  };

  const writes: { type: IrType; mayReadAbsentElement: boolean }[] = [];
  const reads: ts.Identifier[] = [];
  let invalid = false;
  let captured = false;
  // The capturing closure being scanned: reads inside one carry the
  // checker's broad type, so only its writes are collected.
  let closure: ts.Node | null = null;
  const visit = (node: ts.Node): void | "skip" | "stop" => {
    if (node !== scope && node !== closure && ts.isFunctionLike(node)) {
      if (captures(node)) {
        captured = true;
        const outer = closure;
        closure = node;
        ts.walkPreorder(node, visit);
        closure = outer;
      }
      return "skip";
    }
    // A compound assignment (`x += 1`) reads and rewrites the binding
    // through an operator this scan does not model; a comparison
    // (`x === null`) only reads it, and the read check below covers that.
    if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
      let left = node.left;
      while (ts.isParenthesizedExpression(left)) left = left.expression;
      if (ts.isIdentifier(left) && lowerer.checker.getSymbolAtLocation(left) === symbol) {
        if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
          invalid = true;
          return "stop";
        }
        if (ts.isCallExpression(node.right) && !stdlibDeclaredCall(lowerer, node.right)) {
          invalid = true;
          return "stop";
        }
        const mapped = lowerer.mapTypeOf(lowerer.typeOf(node.right));
        if (!mapped || mapped.kind === "dyn" || mapped.kind === "void") {
          invalid = true;
          return "stop";
        }
        // An indexed read lowers with an undefined arm even though the
        // checker types it as the element type (a regex capture that did not
        // participate, a hole, a key past the end). The binding's storage
        // must hold that arm.
        writes.push({
          type: mapped,
          mayReadAbsentElement: expressionMayReadAbsentElement(lowerer, node.right),
        });
      }
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      ts.isIdentifier(node.operand) &&
      lowerer.checker.getSymbolAtLocation(node.operand) === symbol
    ) {
      invalid = true;
      return "stop";
    }
    if (
      closure === null &&
      ts.isIdentifier(node) &&
      node !== decl.name &&
      refersToBinding(node) &&
      !isPlainAssignmentTarget(node)
    ) {
      reads.push(node);
    }
    return undefined;
  };
  ts.walkPreorder(scope, visit);
  // A write of an already-unioned value contributes its arms, so a call
  // declared `Stats | null` reads the same as separate value and unit
  // writes.
  const armsOf = (t: IrType): readonly IrType[] =>
    t.kind === "union" ? (lowerer.unions.get(t.unionId)?.arms ?? [t]) : [t];
  const valueArms: IrType[] = [];
  const unitArms: IrType[] = [];
  for (const write of writes) {
    for (const arm of armsOf(write.type)) {
      const seen = isUnitType(arm) ? unitArms : valueArms;
      if (!seen.some((other) => typeEquals(other, arm))) seen.push(arm);
    }
    if (write.mayReadAbsentElement && !unitArms.some((other) => typeEquals(other, UNDEFINED_T)))
      unitArms.push(UNDEFINED_T);
  }
  const value = valueArms[0];
  if (invalid || value === undefined || valueArms.length > 1) return null;
  const arms = [value];
  if (unitArms.length > 0) {
    // An evolving local reads as `undefined` before control flow proves a
    // write, so the optional storage carries that arm as well.
    arms.push(UNDEFINED_T);
    for (const unit of unitArms) {
      if (unit.kind !== "undefinedT") arms.push(unit);
    }
  }
  const storage: IrType =
    arms.length === 1 ? value : { kind: "union", unionId: lowerer.unions.intern(arms) };
  // The binding's storage carries an absent arm the checker's narrowed
  // reads drop; presence tests and consumers must observe the stored value.
  if (storage.kind === "union" && lowerer.armTag(storage.unionId, UNDEFINED_T) >= 0) {
    lowerer.runtimeOptionalBindingTypes.set(symbol, storage);
    lowerer.runtimeOptionalAssignedSymbols.add(symbol);
  }
  // A narrowed read sees an arm, or a sub-union of arms, of the storage.
  if (
    !reads.every((read) => {
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(read));
      return (
        mapped !== null && armsOf(mapped).every((arm) => arms.some((own) => typeEquals(own, arm)))
      );
    })
  )
    return null;
  if (!captured) return storage;
  if (!DYN_HANDLE_KINDS.has(value.kind)) return null;
  lowerer.closureDynLets.add(symbol);
  // A nested function can read the binding before the outer assignment:
  // the optional arm is what the checked-dynamic read of the closure sees.
  return storage.kind === "union"
    ? storage
    : { kind: "union", unionId: lowerer.unions.intern([value, UNDEFINED_T]) };
}

/** Whether a call's resolved signature is declared in the standard library
 * (`spawn(...)`), so its declared return type is the value's type. Calls of
 * JavaScript functions, and implicit generic methods, infer theirs, and a
 * `require(...)` result is a module rather than a value of its type. */
function stdlibDeclaredCall(lowerer: Lowerer, call: ts.CallExpression): boolean {
  if (implicitMethodCallInfersReturn(lowerer, call) || requireSpecOf(call) !== null) return false;
  const declaration = lowerer.checker.getResolvedSignature(call)?.declaration;
  return declaration !== undefined && lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration));
}

/** The expression a binding whose storage is checked-dynamic lowers: the
 * Object.create call behind a prototype-made binding (`const made =
 * Object.create(C.prototype) as C`), whose cast the checked-dynamic storage
 * subsumes, else the initializer itself. */
function dynamicBindingInitializer(lowerer: Lowerer, decl: ts.VariableDeclaration): ts.Expression {
  const made = prototypeMadeSource(lowerer, decl);
  return made !== null && isPrototypeMadeBinding(lowerer, decl) ? made : decl.initializer!;
}

/** A lenient cast binding's statements: the dynamic value keeps Node's
 * object, a fit probe runs the SAME dynCheck under a catch, and the typed
 * record it builds holds the value when it fits. Member reads branch on
 * the fits flag (dyn-cast-bindings.ts). */
function lenientCastBindingStatements(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  name: string,
  isLet: boolean,
  global: IrLocal | null,
): IrStmt[] | null {
  const cast = assertionInitializerOf(decl);
  const target = lenientCastTarget(lowerer, decl);
  if (cast === null || target === null || lowerer.shapes.get(target.shapeId) === undefined)
    return null;
  noteDoubleAssertionWarning(lowerer, cast);
  const loc = locOf(decl);
  const operand = lowerer.lowerExprExpecting(cast.expression, DYN);
  // Only a fresh operand can be snapshotted: nothing else reaches it, so
  // a typed record and later dynamic reads cannot disagree. A shared
  // operand keeps its reads on the dynamic value, which Node's aliases
  // mutate.
  const fresh = freshDynSource(lowerer, cast, operand);
  const source = lowerer.declareHiddenLocal("%castSource", DYN);
  const binding = global ?? lowerer.declareLocal(decl.name as ts.Identifier, name, DYN, isLet);
  const sourceRef = (): IrExpr => ({ kind: "varRef", localId: source.id, type: DYN, loc });
  const storeBinding: IrStmt =
    global === null
      ? { kind: "varDecl", localId: binding.id, init: sourceRef(), loc }
      : {
          kind: "assign",
          localId: binding.id,
          value: sourceRef(),
          ...(global.tdz ? { initializes: true as const } : {}),
          loc,
        };
  if (!fresh) {
    recordLenientCastStorage(decl, { source, record: null, fits: null });
    return [{ kind: "varDecl", localId: source.id, init: operand, loc }, storeBinding];
  }
  const record = lowerer.declareHiddenLocal("%castRecord", target, true);
  const fits = lowerer.declareHiddenLocal("%castFits", BOOL, true);
  recordLenientCastStorage(decl, { source, record, fits });
  return [
    { kind: "varDecl", localId: source.id, init: operand, loc },
    storeBinding,
    {
      kind: "varDecl",
      localId: fits.id,
      init: { kind: "boolLit", value: true, type: BOOL, loc },
      loc,
    },
    // The probe assigns the typed record inside the catch region. Only a
    // declaration registers the local's slot for scope cleanup, and an
    // assignment alone moves the conversion result out of temporary
    // cleanup, so the record and everything it holds would leak on every
    // return. The empty initializer keeps the slot null until the fit
    // branch stores it; the release at scope end answers null.
    { kind: "varDecl", localId: record.id, init: null, loc },
    {
      kind: "tryCatch",
      tryBody: [
        {
          kind: "assign",
          localId: record.id,
          value: dynCastValue(lowerer, cast, sourceRef(), target),
          loc,
        },
      ],
      catchBody: [
        {
          kind: "assign",
          localId: fits.id,
          value: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
      ],
      catchLocalId: null,
      finallyBody: null,
      loc,
    },
  ];
}

export function lowerVarDecl(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  isLet: boolean,
): IrStmt | null {
  // --provenance-sources: an elided pure-annotated dead const emits
  // nothing (collectGlobals registered no global by the same test —
  // see provenanceElidedConstDecl). Checked FIRST: the mixin/alias
  // probes below would otherwise claim the call-initializer shape and
  // put its fences on the build.
  if (provenanceElidedConstDecl(lowerer, decl)) return null;

  // A TRAP declaration — the initializer's chain roots at an
  // ambient-undefined name (`declare function factory...; const make =
  // factory<T>()`): Node throws the root's ReferenceError while
  // evaluating the initializer, module init unwinds THERE, and nothing
  // after — including every reference to this binding — ever runs. The
  // statement lowers to exactly that throw; the binding registers as a
  // trap (references lower to the same never-reached shape), and no
  // storage or type mapping is needed for a value that never exists.
  // Written bindings keep ordinary storage (trapDeclRootOf) — the
  // initializer read still lowers to the root's throw below.
  {
    const root = trapDeclRootOf(lowerer, decl);
    if (root !== null) {
      for (const nameNode of boundIdentifiersOf(decl.name)) {
        const sym = lowerer.checker.getSymbolAtLocation(nameNode);
        if (sym) lowerer.trapBindings.add(sym);
      }
      return {
        kind: "exprStmt",
        expr: nsUndefRead(lowerer, root.text, decl.initializer!, F64),
        loc: locOf(decl),
      };
    }
  }
  if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);
  if (decl.initializer !== undefined && isNativeProxyInitializer(lowerer, decl.initializer)) {
    const proxySymbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (proxySymbol !== undefined) lowerer.proxyValueSymbols.add(proxySymbol);
  }
  if (decl.initializer !== undefined && isProxyRevocableSource(lowerer, decl.initializer)) {
    const revocableSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (revocableSymbol !== undefined) lowerer.proxyRevocableSymbols.add(revocableSymbol);
  }
  if (decl.initializer !== undefined && spreadsProxyIdentity(lowerer, decl.initializer)) {
    const spreadSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (spreadSymbol !== undefined) lowerer.proxySpreadSymbols.add(spreadSymbol);
  }
  // Only the `proxy` member is a live Proxy identity; `revoke` converts
  // into a typed function slot like any other dynamic closure.
  if (
    decl.initializer !== undefined &&
    revocablePairMember(lowerer, decl.initializer) === "proxy"
  ) {
    const memberSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (memberSymbol !== undefined) {
      lowerer.proxyPairMemberSymbols.add(memberSymbol);
      lowerer.proxyValueSymbols.add(memberSymbol);
    }
  }
  // A binding that holds `process.env` under any type but the env record
  // is a snapshot copy whose reads would drift from Node's live table
  // (refuseHeldEnvCopyHold); refuse it here, at the hold itself.
  refuseHeldEnvCopyHold(lowerer, decl.name, decl);
  {
    const alias = lowerTupleAliasDecl(lowerer, decl);
    if (alias) return alias;
  }

  // A Date local whose identity no use observes stores its time value.
  if (isTimeValueDateDeclaration(lowerer, decl)) {
    const loc = locOf(decl);
    const date = lowerer.lowerExprExpecting(decl.initializer!, DATE_T);
    const local = lowerer.declareLocal(
      decl.name,
      decl.name.text,
      F64,
      isLet || lowerer.timeValueDateWrites.has(decl),
    );
    lowerer.timeValueDateLocals.add(local);
    const init: IrExpr = { kind: "libCall", fn: "date.getTime", args: [date], type: F64, loc };
    return { kind: "varDecl", localId: local.id, init, loc };
  }

  // A NULLISH generic binding (`const i: I<A & B> = null as any` — the
  // declared type has no mapping, the value is provably null/undefined
  // forever): no storage exists; reads know the value (member reads and
  // method calls lower to Node's exact TypeError, nullish-to-nullish
  // flows to nothing), so the declaration emits nothing.
  if (
    nullishGenericBindingUnitOf(lowerer, lowerer.checker.getSymbolAtLocation(decl.name) ?? null) !==
    null
  ) {
    return null;
  }

  // A DEAD unmappable binding (`var xs2: typeof Array;`, the write-only
  // `var f2: { <T, U>(x: T, y: U): T }`): never read anywhere in the
  // program, its initializer (if any) a side-effect-free value — Node
  // materializes the value and drops it, zero observable effect — so
  // the declaration emits nothing instead of fencing on a type the
  // program never consumes.
  if (
    deadUnmappableBinding(lowerer, lowerer.checker.getSymbolAtLocation(decl.name) ?? null, decl)
  ) {
    return null;
  }

  // An initializer-LESS declaration named `module` or `exports` at the
  // top level of an import/export-free TS file shadows the CommonJS
  // wrapper binding: Node hosts such a file as CJS, where
  // `var module: any;` leaves the REAL module object visible (var
  // re-declaration keeps the wrapper's value) — a compiled module would
  // read undefined where Node reads the module object, so the shape
  // fences instead of diverging. Files with ESM syntax have no wrapper
  // and keep the plain-variable lowering.
  if (
    !decl.initializer &&
    (decl.name.text === "module" || decl.name.text === "exports") &&
    ts.isVariableStatement(decl.parent?.parent) &&
    ts.isSourceFile(decl.parent?.parent?.parent) &&
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !ts
      .getSourceFileOfNode(decl)
      .statements.nodes.some(
        (s) =>
          ts.isImportDeclaration(s) ||
          ts.isExportDeclaration(s) ||
          ts.isExportAssignment(s) ||
          (ts.canHaveModifiers(s) &&
            ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true),
      )
  ) {
    lowerer.unsupported(
      "SC1090",
      decl.name,
      `initializer-less top-level declarations named '${decl.name.text}' in an import/export-free file (Node hosts the file as CommonJS, where the wrapper's own binding keeps its value — the declaration reads as the module object there, which has no lowering; rename the variable or give it an initializer)`,
    );
  }

  // `const requestFn = cond ? https.request : http.request`: calls through
  // the binding lower as the runtime-secure client. A condition that is not
  // a stable identifier read is evaluated once, here, into a hidden bool.
  const clientFnDecl = lowerHttpClientFnBindingDecl(lowerer, decl);
  if (clientFnDecl !== false) return clientFnDecl;

  // `const asyncFn = promisify(supportedBuiltin)`: the binding registers
  // a static callable projection; calls route to the target's promise
  // lowering and the declaration emits no runtime slot.
  if (lowerer.registerPromisifiedBuiltinDecl(decl.name, decl.initializer)) return null;

  // `const inspect = require("util").inspect` — a named import in const
  // clothing: builtinImportOf resolves uses through the module tables;
  // the declaration is alias plumbing and emits nothing (collectGlobals
  // skipped its global by the same test).
  if (builtinMemberRequireDecl(decl.name, decl.initializer)) return null;

  // `const require = createRequire(import.meta.url)` — compile-time
  // plumbing: each call through the binding resolves per site
  // (lowerCreateRequireCall); no storage, no code (collectGlobals
  // skipped its global by the same test). A RUN-TIME base is still
  // evaluated here, as Node evaluates it at the declaration: its side
  // effects happen and its throws unwind the module, even though the
  // loader value stays the deferred fence.
  if (createRequireBindingDecl(lowerer, decl.name, decl.initializer)) {
    // A statically invalid base makes no loader at all: Node throws its
    // argument error here, at the declaration, before any use of the
    // binding, so the declaration lowerings that keep only the base must
    // not evaluate it as a plain value.
    const invalid = createRequireCreatorThrow(lowerer, decl.initializer, locOf(decl.initializer!));
    if (invalid !== null) return { kind: "exprStmt", expr: invalid, loc: locOf(decl.initializer!) };
    const base = createRequireEvaluatedBaseOf(lowerer, decl.initializer);
    return base === null
      ? null
      : { kind: "exprStmt", expr: lowerer.lowerExpr(base), loc: locOf(base) };
  }

  // `const { createRequire: cr } = require("node:module")` — the factory
  // binding is the same compile-time plumbing (its calls take the
  // run-time-base fence; createRequireFactoryBinding).
  if (createRequireFactoryDecl(lowerer, decl.name, decl.initializer)) return null;

  // `const fs = require("node:fs")` through that binding — a builtin
  // namespace import in const clothing: alias plumbing, no storage
  // (builtinNamespaceModuleOf resolves member uses).
  if (!isLet && createRequireNamespaceDecl(lowerer, decl.name, decl.initializer)) return null;

  // `const { NGHTTP2_CANCEL } = http2.constants` — a destructure over
  // the baked constants table: alias plumbing, no storage (uses read
  // their literals via builtinConstantBindingOf; collectGlobals skipped
  // the globals by the same test). The initializer still evaluates where
  // the declaration sits when it is an awaited literal import
  // (`(await import("node:crypto")).constants`), so the await and its
  // microtask hop happen here.
  if (
    decl.initializer !== undefined &&
    lowerer.builtinConstantsDestructureDecl(decl.name, decl.initializer)
  )
    return lowerer.builtinReceiverLoad(decl.initializer, locOf(decl));

  // `const Writable = stream.Writable` — a stream class through the
  // namespace binding: alias plumbing, no storage (uses resolve through
  // builtinStreamInfoOf's alias following).
  if (!isLet && streamClassAliasDecl(lowerer, decl.name, decl.initializer)) return null;

  // `const a = new Assert(<literal options>)` used only for method calls:
  // a static instance whose calls lower with its options (assert-instances.ts);
  // the declaration emits nothing (collectGlobals skipped its global by the
  // same test).
  if (!isLet && staticAssertInstanceDecl(lowerer, decl.name, decl.initializer) !== null)
    return null;

  // `const process = globalThis.process` — a stdlib-global snapshot:
  // alias plumbing (see stdlibGlobalAliasDecl), no storage, no code.
  const stableStdlibAlias =
    !isLet ||
    stdlibBufferVarAlias(lowerer, decl) ||
    (ts.isVariableDeclarationList(decl.parent) &&
      (decl.parent.flags & ts.NodeFlags.Let) !== 0 &&
      ts.isIdentifier(decl.name) &&
      stdlibGlobalAliasNameOf(lowerer, decl.initializer) !== null &&
      (() => {
        const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
        return symbol !== undefined && bindingNeverReassigned(lowerer.bindingScope(), symbol, decl);
      })());
  if (stableStdlibAlias && stdlibGlobalAliasDecl(lowerer, decl.name, decl.initializer)) {
    // A WebCrypto alias names a member of an initializer's receiver. When
    // that receiver is not a plain spelling, evaluate it where it is
    // written: a call, its arguments, getters and exceptions are Node's,
    // and alias plumbing that emits no code would drop them.
    const effectBase =
      decl.initializer !== undefined ? webcryptoAliasEffectBase(lowerer, decl.initializer) : null;
    if (effectBase !== null)
      return { kind: "exprStmt", expr: lowerer.lowerExpr(effectBase), loc: locOf(effectBase) };
    return null;
  }

  // `const f = <T>(x: T) => x` — a generic function value binding: the
  // initializer monomorphizes per call-site-resolved signature exactly
  // like a generic function declaration (bindingGenericFnInfoOf —
  // file-scope declarations registered at collection, block-scoped ones
  // here, before any use in source order can lower), the binding has no
  // runtime value, and the statement emits nothing. Non-qualifying
  // shapes (reassigned bindings, declarations inside functions) fence
  // by name inside; a collection-time report dedupes.
  {
    const gfnNode = bindingGenericFnNodeOf(decl) ?? bindingContextualGenericFnNodeOf(lowerer, decl);
    if (gfnNode) {
      const info = bindingGenericFnInfoOf(lowerer, decl, gfnNode);
      // A nested function that lowered before this declaration read the
      // binding as an ordinary TDZ box (predeclareForwardCapture); the
      // declaration initializes it, so those reads see the function once
      // it runs and a ReferenceError before.
      const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
      const pre = symbol ? lowerer.ctx.tdzPredeclared.get(symbol) : undefined;
      if (pre) {
        const value = genericBindingStoredValue(lowerer, decl, info);
        lowerer.ctx.tdzPredeclared.delete(symbol!);
        return { kind: "assign", localId: pre.id, value, initializes: true, loc: locOf(decl) };
      }
      // A binding declared inside a function that the program reads as a
      // VALUE stores one fresh closure here, so every read in one call of
      // the enclosing function answers the same function object.
      const stored = functionScopedBindingStore(lowerer, decl, info);
      if (stored !== null) return stored;
      return genericBindingPresenceStore(info, decl);
    }
  }

  // `const h = id` — an ALIAS of a generic function: the alias's symbol
  // registers the target's info (calls and pinned values resolve like
  // the target's own name) and the binding has no runtime value of its own,
  // so the statement emits nothing but the flag of a module-scope alias
  // whose reads can run before it (genericAliasPresenceStore). A closure
  // over the frame that read the alias before this declaration did resolve
  // to an ordinary TDZ box, and JavaScript has the alias hold the target's
  // one function object: the box takes that value here.
  const aliasInfo = bindingGenericFnAliasInfoOf(lowerer, decl);
  if (aliasInfo) {
    const aliasSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
    const preAlias = aliasSymbol ? lowerer.ctx.tdzPredeclared.get(aliasSymbol) : undefined;
    if (preAlias && decl.initializer !== undefined) {
      const value = lowerer.lowerGenericFnValue(decl.initializer, aliasInfo);
      lowerer.ctx.tdzPredeclared.delete(aliasSymbol!);
      return { kind: "assign", localId: preAlias.id, value, initializes: true, loc: locOf(decl) };
    }
    return genericAliasPresenceStore(lowerer, decl);
  }

  // `const stored = overloadedDeclaration`: no runtime slot is needed;
  // calls project onto the declaration's implementation ABI and value
  // reads reuse its interned closure identity.
  if (!isLet && registerOverloadedCallableAlias(lowerer, decl)) return null;
  if (!isLet && registerBuiltinCallableAlias(lowerer, decl.name, decl.initializer)) return null;
  if (registerBuiltinClassAlias(lowerer, decl.name, decl.initializer)) return null;

  // `const knownBy = (cmd) => ...` — an IMPLICIT-ANY function-value
  // binding in npm-static JS (function-scope bindings register here, in
  // source order before any use can lower; file-scope ones registered at
  // collection): calls monomorphize per argument types like a generic
  // binding, the binding has no runtime value, and the statement emits
  // nothing. Non-qualifying shapes (captures, reassignment, typed
  // params) answered null and keep today's closure story.
  {
    const implicitNode = implicitLocalFnNodeOf(lowerer, decl);
    if (implicitNode) {
      implicitLocalFnInfoOf(lowerer, decl, implicitNode);
      return null;
    }
  }

  // `const M = (Base: Ctor) => class extends Base {…}` — a NON-generic
  // mixin function binding: no runtime value exists (calls instantiate
  // per site — lower-mixins.ts); the statement emits nothing
  // (collectGlobals skipped its global by the same test).
  if (!isLet && isMixinFnBinding(lowerer, decl)) return null;

  // `const Thing1 = Tagged(Derived)` — a mixin RESULT binding
  // (registered like a class declaration by collectGlobals; block-scoped
  // spellings fence inside the instantiation's position check): the
  // binding IS the instantiation's immortal class object — no storage,
  // no code. The demand here is idempotent (cached per call site) and
  // owns the diagnostics when the instantiation fences.
  if (!isLet && ts.isIdentifier(decl.name) && decl.initializer !== undefined) {
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (
      ts.isCallExpression(init) &&
      mixinResultBindingClassOf(lowerer, lowerer.checker.getSymbolAtLocation(decl.name))
    ) {
      return null;
    }
  }

  // File-scope declarations were pre-registered as module globals: the
  // "declaration" inside the init function is just the first assignment
  // (statics are zero/NULL-initialized; uninitialized globals need no
  // statement at all).
  const declSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
  // A binding some later assignment fills with a Proxy-tainted value keeps
  // checked-dynamic storage from its declaration.
  const proxyTaintedWrite =
    declSymbol !== undefined &&
    (lowerer.proxyTaintedSymbols.has(declSymbol) ||
      proxyTaintedAssignmentSymbols(lowerer, ts.getSourceFileOfNode(decl)).has(declSymbol));
  const proxyPairMemberWrite =
    declSymbol !== undefined && lowerer.proxyPairMemberSymbols.has(declSymbol);
  const g = ts.isIdentifier(decl.name)
    ? lowerer.globalOf(decl.name)
    : declSymbol
      ? lowerer.globalsBySymbol.get(declSymbol)
      : undefined;
  if (g) {
    let promotedGlobal = lowerer.runtimeOptionalBindingType(decl.name, g.type);
    if (
      g.type.kind === "func" &&
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      decl.initializer !== undefined &&
      ts.isIdentifier(decl.initializer)
    ) {
      const sig = lowerer.fnSigOf(decl.initializer);
      if (sig) {
        promotedGlobal = {
          ...g.type,
          params: sig.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
          ret: sig.returnType,
        };
      }
    }
    if (!typeEquals(promotedGlobal, g.type)) g.type = promotedGlobal;
    if (proxyTaintedWrite || proxyPairMemberWrite) g.type = DYN;
    if (!decl.initializer) {
      // `let x: string | undefined;` at file scope: READABLE before any
      // assignment — JS gives undefined, so the slot must hold the
      // interned undefined arm, not stay NULL (a tag test on NULL would
      // fault). A `let x: string;` that code can read before its first
      // store was widened to that union (var-hoisting.ts) and takes the
      // same statement. Other uninitialized globals need none: every read
      // of them runs after a store.
      // `var x: string | undefined;` emits nothing HERE: its undefined
      // arm was assigned at the file init's entry (lowerFileInit's var
      // hoisting), and re-running the statement — a declaration inside
      // a loop — must NOT reset the persisting binding.
      if (isVarDeclared(decl)) return null;
      // Checked-value globals hold native undefined; typed slots use
      // unassignedSlotInit's union arms.
      const wrapped =
        g.type.kind === "dyn"
          ? dynUndefinedExpr(locOf(decl))
          : lowerer.unassignedSlotInit(g.type, locOf(decl));
      if (wrapped) return { kind: "assign", localId: g.id, value: wrapped, loc: locOf(decl) };
      return null;
    }
    // `const x = dynValue as T` whose every use reads a declared member:
    // the assertion erases, so the global holds the dynamic value
    // (dyn-cast-bindings.ts).
    if (
      ts.isIdentifier(decl.name) &&
      !isVarDeclared(decl) &&
      lenientDynCastBinding(lowerer, decl)
    ) {
      // A module-level `var` hoists to the module; its lenient storage
      // lives in the declaring statement list, so it keeps the checked
      // conversion like every other var.
      g.type = DYN;
      const stmts = lenientCastBindingStatements(lowerer, decl, decl.name.text, false, g);
      if (stmts !== null) return { kind: "block", body: stmts, loc: locOf(decl) };
    }
    // `const files = pkg.list()`: an undeclared island object stays a
    // handle (lower-node-island.ts), so the binding holds it as dyn, and a
    // binding of a class's prototype view holds the prototype object.
    if (
      ts.isIdentifier(decl.name) &&
      (islandHandleBinding(lowerer, decl.name) ||
        isPrototypeViewBinding(lowerer, decl) ||
        isPrototypeMadeBinding(lowerer, decl))
    ) {
      g.type = DYN;
      return {
        kind: "assign",
        localId: g.id,
        value: lowerer.coerceToExpected(
          lowerer.lowerExpr(dynamicBindingInitializer(lowerer, decl)),
          DYN,
        ),
        ...(g.tdz ? { initializes: true as const } : {}),
        loc: locOf(decl),
      };
    }
    // An OBJECT-LITERAL module binding a `new Proxy(binding, …)` uses as
    // its target is the Proxy's own property table, not a typed record
    // capsule. A function target keeps its closure type.
    let proxyTargetLiteral: ts.ObjectLiteralExpression | null = null;
    if (declSymbol !== undefined && lowerer.isNativeProxyTargetSymbol(declSymbol)) {
      let source: ts.Expression = decl.initializer;
      while (ts.isParenthesizedExpression(source)) source = source.expression;
      if (ts.isObjectLiteralExpression(source)) proxyTargetLiteral = source;
    }
    const proxyTargetGlobal = proxyTargetLiteral !== null;
    if (proxyTargetGlobal) g.type = DYN;
    // A `Proxy.revocable` result's checked-dynamic record holds the live
    // Proxy identity (and the closure that revokes it); a typed layout
    // would copy the target's properties at the construction site.
    if (
      declSymbol !== undefined &&
      (lowerer.proxyRevocableSymbols.has(declSymbol) || lowerer.proxySpreadSymbols.has(declSymbol))
    )
      g.type = DYN;
    const guardedRead = isGuardedRecordRead(lowerer, decl)
      ? lowerAbsenceProbe(lowerer, decl.initializer)
      : null;
    const raw =
      guardedRead ??
      (proxyTargetLiteral !== null
        ? lowerDynObjectLiteral(lowerer, proxyTargetLiteral)
        : lowerVariableInitializer(
            lowerer,
            decl.initializer,
            g.type.kind === "dyn" &&
              (isNativeBuiltinValueInitializer(lowerer, decl.initializer) ||
                ts.isArrayLiteralExpression(decl.initializer) ||
                ts.isObjectLiteralExpression(decl.initializer))
              ? DYN
              : undefined,
            g.type,
          ));
    // After the initializer lowers, so every type this check maps is one the
    // program's own lowering has already mapped, in its order.
    if (guardedRead === null) refuseStoredLiteralCopy(lowerer, decl);
    if (
      isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      raw.type.kind === "dyn" &&
      (g.type.kind === "record" ||
        g.type.kind === "object" ||
        // `const p = Promise.all.call(C, xs)` in JavaScript: the call runs
        // the specification's algorithm with `C`'s capability and returns
        // whatever `C` constructed, a foreign instance the checker still
        // calls `Promise<T>`. The binding holds that value as dyn; a
        // native-promise check would reject it (t262-db B3).
        (g.type.kind === "promise" && isJsPromiseStaticCall(raw)) ||
        (ts.isIdentifier(decl.name) &&
          jsBindingKeepsCheckedObject(lowerer, decl.name, g.type) &&
          (existingValueForm(decl.initializer) || jsHoldsDynObject(lowerer, decl.initializer))))
    )
      g.type = DYN;
    // %Set.prototype% and %Map.prototype% are ordinary objects the checker
    // types Set<any> / Map<any, any>.
    if (
      isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      isCollectionPrototypeRead(lowerer, decl.initializer)
    )
      g.type = DYN;
    // A file-scope statSync/lstatSync/fstatSync call lowered to the run-time
    // options ladder answers a checked-dynamic Stats, BigIntStats or
    // undefined (the options pick the member table and the missing-entry
    // policy at the call), so an unannotated binding holds that box instead
    // of the checker's static stats union (lowerVarDecl's local rule).
    if (
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      raw.type.kind === "dyn" &&
      lowerer.dynStatCalls.has(withoutParentheses(decl.initializer))
    )
      g.type = DYN;
    if (
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      raw.type.kind === "dyn" &&
      lowerer.dynPromptReads.has(withoutParenthesesNonNull(decl.initializer))
    ) {
      g.type = DYN;
      if (declSymbol !== undefined) lowerer.jsWidenedBindings.add(declSymbol);
    }
    g.type = inferredOptionalRecordType(lowerer, decl, g.type, raw.type);
    // A module const keeps its initializer's record or array layout, as a
    // function's const does (keepsInitializerLayout). An annotated module
    // binding keeps it when the annotation admits only values that layout
    // stores (annotatedLayoutFits), so both names stay one object; an
    // exported binding keeps its declared type, which a library build calls
    // it by (layoutReturnType).
    if (
      !isVarDeclared(decl) &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
      keepsInitializerLayout(lowerer, decl.initializer, raw.type, g.type)
    ) {
      g.type = raw.type;
      notePreservedLayout(lowerer, decl);
    } else if (
      !isVarDeclared(decl) &&
      !isExportedDeclaration(decl) &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
      callResultKeepsLayout(lowerer, decl, raw.type, g.type)
    ) {
      g.type = raw.type;
    } else if (
      !isVarDeclared(decl) &&
      !isExportedDeclaration(decl) &&
      annotatedKeepsLayoutTarget(decl) &&
      annotatedLayoutFits(lowerer, raw.type, g.type)
    ) {
      g.type = raw.type;
      notePreservedLayout(lowerer, decl);
    } else if (
      !isVarDeclared(decl) &&
      !isExportedDeclaration(decl) &&
      annotatedKeepsLayoutTarget(decl)
    ) {
      refuseWidenedDeclaration(lowerer, decl, raw.type, g.type);
    }
    // The same for a module const initialized by an assertion: the value's
    // storage already answers the asserted view (narrowing.ts), so the
    // module holds that layout and writes through it reach the object.
    if (
      !isVarDeclared(decl) &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
      assertionKeepsStorageLayout(lowerer, decl, raw.type, g.type)
    ) {
      g.type = raw.type;
      notePreservedLayout(lowerer, decl);
    }
    if (
      !isVarDeclared(decl) &&
      keepsCheckedDynamicValue(lowerer, decl.initializer, raw.type, g.type)
    )
      g.type = raw.type;
    if (jsCollectionKeepsLayout(decl, raw.type, g.type)) g.type = raw.type;
    const arithmetic =
      raw.type.kind === "union" ? lowerer.unions.get(raw.type.unionId)?.arms : undefined;
    if (
      arithmetic?.length === 2 &&
      arithmetic.every((a) => a.kind === "f64" || a.kind === "string" || a.kind === "bool") &&
      (lowerer.runtimeOptionalArithmeticTypes.has(decl.initializer) ||
        lowerer.runtimeOptionalBindingType(decl.name)?.kind === "union" ||
        (g.type.kind === "string" &&
          arithmetic.some((a) => a.kind === "f64") &&
          arithmetic.some((a) => a.kind === "string")))
    ) {
      g.type = raw.type;
      lowerer.runtimeOptionalArithmeticGlobals.add(g);
    }
    // A JavaScript module binding holds the checked-dynamic view
    // (`/* @type {ScriptcModule | undefined} */ const parent = module.parent`
    // included): the handle the declaration names cannot hold it.
    if (g.type.kind !== "dyn" && isJsSourceFile(ts.getSourceFileOfNode(decl))) {
      let view = raw;
      while (view.kind === "seqExpr") view = view.result;
      if (view.kind === "dynFrom") view = view.value;
      if (view.kind === "dynCheck" && view.value.type.kind === "dyn") view = view.value;
      if (
        view.type.kind === "dyn" &&
        (view.kind === "libCall"
          ? view.fn.startsWith("module.dyn")
          : isNodeModuleHandle(lowerer, decl.name))
      )
        g.type = DYN;
    }
    // An inferred module binding that stores a read of a field an untyped
    // delete can remove holds the read's undefined arm, as an unannotated
    // local does (a JavaScript file's unchecked binding took the
    // checked-dynamic storage the widened-binding analysis gave it).
    if (
      !decl.type &&
      !hasJsTypeAnnotation(decl) &&
      raw.type.kind === "union" &&
      lowerer.armTag(raw.type.unionId, UNDEFINED_T) >= 0 &&
      typeEquals(lowerer.stripUndefinedArm(raw.type), g.type)
    ) {
      // The absence the checker does not admit needs storage that can hold it.
      // A lexical binding's slot is its TDZ guard, a pointer, so it takes the
      // checked-dynamic value there (tdzStorage); a `var` keeps the union.
      g.type = tdzStorage(g, raw.type);
      lowerer.runtimeOptionalGlobals.add(g);
    }
    const init = lowerer.coerceInto(decl.initializer, raw, g.type);
    // A module binding of a closure that never reads `this` is receiver-free
    // wherever it is read, and a module record literal remembers which of its
    // function fields are: adapters of those values call without a dynamic
    // receiver and stay static under --strict.
    if (init.kind === "closure" && lowerer.callReceiverFreeValue(init)) {
      lowerer.receiverFreeGlobalBindings.add(g.id);
    } else if (init.kind === "recordLit" && !recordBindingIsRewritten(lowerer, decl)) {
      const receiverFree: string[] = [];
      for (const field of init.fields)
        if (lowerer.callReceiverFreeValue(field.value)) receiverFree.push(field.name);
      if (receiverFree.length > 0)
        lowerer.receiverFreeGlobalRecordFields.set(g.id, JSON.stringify(receiverFree.sort()));
    } else if (
      init.type.kind === "record" &&
      decl.initializer !== undefined &&
      ts.isCallExpression(decl.initializer)
    ) {
      const fields = callReturnsReceiverFreeRecord(lowerer, decl.initializer);
      if (fields !== null)
        lowerer.receiverFreeGlobalRecordFields.set(g.id, JSON.stringify([...fields].sort()));
    }
    refuseAssertionViewWrite(lowerer, decl);
    return {
      kind: "assign",
      localId: g.id,
      value: init,
      ...(g.tdz ? { initializes: true as const } : {}),
      loc: locOf(decl),
    };
  }

  // A forward-captured binding pre-declared as a TDZ box (an earlier
  // function in this scope captured it — predeclareForwardCapture): the
  // binding and its scope-entry varDecl already exist; the source
  // declaration is the one initializing `assign` into the shared box. The
  // box stays pre-declared until the initializer lowers: a statement the
  // commit point lowers again (localized failure) initializes the same box.
  const pre = declSymbol ? lowerer.ctx.tdzPredeclared.get(declSymbol) : undefined;
  if (pre && decl.initializer) {
    const init = lowerer.lowerExprExpecting(decl.initializer, pre.type);
    lowerer.ctx.tdzPredeclared.delete(declSymbol!);
    return { kind: "assign", localId: pre.id, value: init, initializes: true, loc: locOf(decl) };
  }

  // `var x = e` — an ASSIGNMENT into the function-scoped hoisted slot
  // (hoistVarBinding mints it on first encounter and pushes its varDecl
  // at the function root). Hoist-before-init so `var f = function () {
  // f(); }` resolves the self-reference to the binding it initializes.
  // `var x;` alone emits nothing: the binding exists (undefined-armed
  // types already hold the interned undefined arm), and a declaration
  // re-run in a loop must not reset the persisting value.
  if (isVarDeclared(decl) && declSymbol) {
    const fromExisting = lowerJsVarFromExisting(lowerer, decl, declSymbol);
    if (fromExisting) return fromExisting;
    // A JavaScript `var` whose initializer is an array holding a raw JS
    // value (a jsval local, or a checked-dynamic one the checker still
    // types narrowly) stores the checked-dynamic array: the checker's
    // inferred element type would convert the value on the way in and
    // throw where Node stores it (`var lane = u.lane & -1; lane = u.cb;
    // var arr = [lane]`).
    const rawElements =
      decl.type === undefined &&
      isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !lowerer.checkedJsFile(ts.getSourceFileOfNode(decl)) &&
      decl.initializer !== undefined &&
      jsArrayHoldsRawValue(lowerer, decl.initializer);
    const revocableHold =
      decl.initializer !== undefined &&
      (isProxyRevocableSource(lowerer, decl.initializer) ||
        spreadsProxyIdentity(lowerer, decl.initializer));
    const local = hoistVarBinding(
      lowerer,
      declSymbol,
      decl.name,
      rawElements || revocableHold || proxyTaintedWrite || proxyPairMemberWrite ? DYN : undefined,
    );
    if (!decl.initializer) return null;
    const init = lowerer.lowerExprExpecting(decl.initializer, local.type);
    return { kind: "assign", localId: local.id, value: init, loc: locOf(decl) };
  }

  if (!decl.initializer) {
    // A forward-captured `let x;` pre-declared as a TDZ box
    // (predeclareForwardCapture): the binding and its scope-entry varDecl
    // already exist, and running this declaration initializes them to
    // undefined, exactly as JavaScript leaves the temporal dead zone here.
    const pre = declSymbol ? lowerer.ctx.tdzPredeclared.get(declSymbol) : undefined;
    if (pre) {
      lowerer.ctx.tdzPredeclared.delete(declSymbol!);
      const init =
        pre.type.kind === "dyn"
          ? dynUndefinedExpr(locOf(decl))
          : lowerer.unassignedSlotInit(pre.type, locOf(decl))!;
      return { kind: "assign", localId: pre.id, value: init, initializes: true, loc: locOf(decl) };
    }
    // `let x: number;` — declared, uninitialized. tsc rejects a read before
    // assignment in the declaring function's own code (TS2454) and an
    // uninitialized const (TS1155). It checks no read inside a nested
    // function and none behind `let x!: number`: a binding such a read can
    // reach before its first store was widened to hold undefined
    // (var-hoisting.ts), and reads keep that value (noteEarlyReadVar).
    // Unannotated `let x;` is an evolving `any` — the checked-dynamic
    // binding fallback (irTypeOf → dynFallbackType) unless its writes agree
    // on a type.
    // Undefined-armed unions (`let x: string | undefined;`) are readable
    // immediately (the type covers the unassigned state), so they
    // initialize to the interned undefined arm like an omitted optional.
    let type = lowerer.irTypeOf(decl.name);
    if (proxyTaintedWrite) type = DYN;
    const earlyRead = declSymbol !== undefined && lowerer.earlyReadVars.has(declSymbol);
    if (earlyRead) type = lowerer.runtimeOptionalBindingType(decl.name, type);
    if (type.kind === "dyn" && isLet && decl.type === undefined) {
      type = inferredEvolvingLetType(lowerer, decl) ?? type;
    }
    // A JSDoc-typed `let` the program writes values outside the annotation
    // to holds them (analyzeJsWidenedBindings), annotated or not.
    if (declSymbol !== undefined && lowerer.jsWidenedBindings.has(declSymbol)) type = DYN;
    // `var v: void;` / `let x: undefined;` — a unit-only binding rides
    // the unit-only union (its undefined arm is the unassigned state,
    // which is also the only state).
    if (
      type.kind === "void" &&
      isUnitOnlyTsType(lowerer.typeOf(decl.name), lowerer.typeParamResolver)
    ) {
      type = unitOnlyUnion(lowerer.unions);
    }
    if (type.kind === "void") lowerer.badType(decl.name, lowerer.typeOf(decl.name));
    const local = lowerer.declareLocal(decl.name, decl.name.text, type, isLet);
    if (
      type.kind === "union" &&
      lowerer.armTag(type.unionId, UNDEFINED_T) >= 0 &&
      !isUnitType(lowerer.stripUndefinedArm(type))
    ) {
      // The declaration admits undefined beside other arms: reads keep the
      // stored value (a missing read may fill it) instead of re-tagging it
      // to a checker-narrowed arm.
      const root = lowerer.runtimeOptionalRootOf(local);
      lowerer.runtimeOptionalLocals.add(root);
      lowerer.runtimeOptionalStorageLocals.add(root);
    }
    if (earlyRead) noteEarlyReadVar(lowerer, declSymbol, local);
    // tsc's definite-assignment analysis never guards `any` reads, so
    // uninitialized checked-value bindings must hold native undefined.
    const init =
      type.kind === "dyn"
        ? dynUndefinedExpr(locOf(decl))
        : lowerer.unassignedSlotInit(type, locOf(decl));
    return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
  }

  // `const x = dynValue as T` whose every use reads a declared member:
  // TypeScript erases the assertion, so the binding holds the dynamic value
  // and each read answers the member's actual value (dyn-cast-bindings.ts).
  if (ts.isIdentifier(decl.name) && !isVarDeclared(decl) && lenientDynCastBinding(lowerer, decl)) {
    const stmts = lenientCastBindingStatements(lowerer, decl, decl.name.text, isLet, null);
    if (stmts !== null) return { kind: "block", body: stmts, loc: locOf(decl) };
  }

  if (
    ts.isIdentifier(decl.name) &&
    (islandHandleBinding(lowerer, decl.name) ||
      isPrototypeViewBinding(lowerer, decl) ||
      isPrototypeMadeBinding(lowerer, decl))
  ) {
    const init = lowerer.coerceToExpected(
      lowerer.lowerExpr(dynamicBindingInitializer(lowerer, decl)),
      DYN,
    );
    const local = lowerer.declareLocal(decl.name, decl.name.text, DYN, isLet);
    return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
  }
  // `Proxy.revocable(...)`'s record keeps checked-dynamic storage: its
  // `proxy` field is the revocable Proxy identity, which a typed layout
  // would replace with a copy of the target (and materializing it would run
  // the handler's traps at the construction site, before any use).
  if (
    ts.isIdentifier(decl.name) &&
    declSymbol !== undefined &&
    (lowerer.proxyRevocableSymbols.has(declSymbol) ||
      lowerer.proxySpreadSymbols.has(declSymbol) ||
      lowerer.proxyPairMemberSymbols.has(declSymbol))
  ) {
    const init = lowerer.coerceToExpected(lowerer.lowerExprExpecting(decl.initializer!, DYN), DYN);
    const local = lowerer.declareLocal(decl.name, decl.name.text, DYN, isLet);
    return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
  }

  // Initializer first: `const f = () => ...` should report the arrow
  // function (with its hint), not the unmappable declared type. If it
  // poisons, still declare the local when its type is representable, so
  // later references to this name don't produce cascading errors.
  const inferredObjectType = isJsSourceFile(ts.getSourceFileOfNode(decl))
    ? lowerer.mapTypeOf(lowerer.typeOf(decl.name))
    : null;
  const inferredObjectArms =
    inferredObjectType?.kind === "union"
      ? (lowerer.unions.get(inferredObjectType.unionId)?.arms ?? [])
      : inferredObjectType
        ? [inferredObjectType]
        : [];
  const expandsObject = jsDeclarationExpandsObject(lowerer, decl, inferredObjectType);
  // A binding initialized with a CommonJS module's whole export holds that
  // export object itself: the local has no static shape to be unboxed into
  // (unboxing would copy it, so `a === lib` would answer false where Node
  // answers true).
  let holdsCjsModuleValue = false;
  if (!decl.type && !hasJsTypeAnnotation(decl) && decl.initializer !== undefined) {
    let source: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(source)) source = source.expression;
    holdsCjsModuleValue = ts.isIdentifier(source) && lowerer.cjsLocalModuleBindingOf(source);
  }
  // An OBJECT-LITERAL binding a `new Proxy(binding, …)` uses as its target
  // is the Proxy's own property table: build it as the checked-dynamic
  // object the traps read and write, not as a typed record capsule. A
  // function target keeps its closure type (a function is a valid target).
  let proxyTargetLiteral: ts.ObjectLiteralExpression | null = null;
  if (
    declSymbol !== undefined &&
    decl.initializer !== undefined &&
    lowerer.isNativeProxyTargetSymbol(declSymbol)
  ) {
    let source: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(source)) source = source.expression;
    if (ts.isObjectLiteralExpression(source)) proxyTargetLiteral = source;
  }
  const proxyTargetBinding = proxyTargetLiteral !== null;
  let proxyTargetInit: IrExpr | null = null;
  if (proxyTargetLiteral !== null)
    proxyTargetInit = lowerDynObjectLiteral(lowerer, proxyTargetLiteral);
  let init: IrExpr;
  try {
    init =
      proxyTargetInit ??
      (holdsCjsModuleValue ||
      expandsObject ||
      (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        !decl.type &&
        isNativeBuiltinValueInitializer(lowerer, decl.initializer))
        ? lowerer.lowerExprExpecting(decl.initializer, DYN)
        : immediatelyGuardedAbsenceProbe(lowerer, decl)
          ? (lowerAbsenceProbe(lowerer, decl.initializer) ?? lowerer.lowerExpr(decl.initializer))
          : emptyAnyArrayInitializer(lowerer, decl)
            ? lowerer.lowerExprExpecting(decl.initializer, DYN)
            : lowerVariableInitializer(
                lowerer,
                decl.initializer,
                decl.type &&
                  (lowerer.typeOf(decl.name).flags & ts.TypeFlags.Never) === 0 &&
                  !annotatedKeepsLayoutTarget(decl)
                  ? annotatedInitializerTarget(lowerer, decl.name)
                  : !decl.type &&
                      !hasJsTypeAnnotation(decl) &&
                      guessedOverloadValue(lowerer, decl.initializer)
                    ? DYN
                    : undefined,
                bindingSlot(lowerer, decl),
              ));
  } catch (e) {
    if (e instanceof PoisonError) {
      const salvaged = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
      if (salvaged && salvaged.kind !== "void") {
        lowerer.declareLocal(decl.name, decl.name.text, salvaged, isLet);
      }
    }
    throw e;
  }
  // After the initializer lowers, so every type this check maps is one the
  // program's own lowering has already mapped, in its order.
  refuseStoredLiteralCopy(lowerer, decl);
  // A dyn initializer under an unmappable declared type (`const ws =
  // pkg.workspaces` — the lowering world types the unknown-receiver read
  // `any`, which a static build cannot hold): the VALUE is a dyn
  // subtree, so the local stays dyn — later narrowing tests and checked
  // casts read it like any JSON.parse result.
  // A binding type (`const cmd = ['pwd', []]` infers (string | never[])[])
  // is inference residue, not element information — unmappable, so the
  // dyn initializer keeps the binding checked-dynamic.
  const bindingTainted = neverTaintedJsType(lowerer, decl.name, lowerer.typeOf(decl.name));
  let type =
    (bindingTainted ? null : lowerer.mapTypeOf(lowerer.typeOf(decl.name))) ??
    staticImportNamespaceType(lowerer, decl.initializer) ??
    (init.type.kind === "moduleNs" ? init.type : null) ??
    (init.type.kind === "dyn" ? DYN : null);
  // A Proxy target's storage is the Proxy's own checked-dynamic property
  // table, whatever the checker infers for the literal.
  if (proxyTargetBinding) type = DYN;
  if (proxyTaintedWrite) type = DYN;
  // `const made = new V()` where V is a mixin RESULT binding: the checker
  // types the value by the class expression the mixin body returns, but the
  // constructed value is that call site's INSTANTIATION. The binding keeps
  // the value's layout (mixinInstantiationNewType).
  if (!decl.type && type?.kind === "object" && init.type.kind === "object") {
    const constructed = mixinInstantiationNewType(lowerer, decl);
    if (constructed && typeEquals(constructed, init.type)) type = constructed;
  }
  // A statSync/lstatSync/fstatSync call lowered to the run-time options
  // ladder answers a checked-dynamic Stats, BigIntStats or undefined (the
  // options pick the member table and the missing-entry policy at the call),
  // so an unannotated binding holds that box instead of the checker's static
  // stats union.
  if (
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    init.type.kind === "dyn" &&
    lowerer.dynStatCalls.has(withoutParentheses(decl.initializer))
  )
    type = DYN;
  if (
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    init.type.kind === "dyn" &&
    lowerer.dynPromptReads.has(withoutParenthesesNonNull(decl.initializer))
  ) {
    type = DYN;
    if (declSymbol !== undefined) lowerer.jsWidenedBindings.add(declSymbol);
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    init.type.kind === "func"
  )
    type = init.type;
  // Promise.prototype is an ordinary object the checker types Promise<any>.
  if (!decl.type && !hasJsTypeAnnotation(decl) && isPromisePrototypeRead(lowerer, decl.initializer))
    type = DYN;
  // %Set.prototype% and %Map.prototype% are ordinary objects the checker
  // types Set<any> / Map<any, any>.
  if (
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    isCollectionPrototypeRead(lowerer, decl.initializer)
  )
    type = DYN;
  // DataView.prototype (and its members) is likewise the prototype OBJECT,
  // though the checker types it DataView, whose lowering is a bytes view:
  // the binding holds the object the read lowered to.
  if (
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    isDataViewPrototypeRead(lowerer, decl.initializer)
  )
    type = DYN;
  // A binding initialized with a CommonJS module's whole export holds that
  // export object itself: Node's object, the same one every requirer reads.
  // Unboxing the checked-dynamic object into the checker's static shape
  // would copy it, so `a === lib` would answer false where Node answers
  // true. The local keeps the value instead.
  if (holdsCjsModuleValue) type = DYN;
  // A Reflect member read as a value is a checked-dynamic closure that sees
  // the arity of its call, exactly like Node's own member: `Reflect.get(t,
  // k)` defaults the receiver to the target only when the receiver argument
  // is ABSENT. Narrowing the binding to the lib signature's fixed parameters
  // would pad that omitted optional receiver with undefined, erasing the
  // distinction, so the binding keeps the value the namespace answers.
  if (!decl.type && !hasJsTypeAnnotation(decl) && reflectMemberValueRead(lowerer, decl.initializer))
    type = DYN;
  // A web stream value in JavaScript keeps its checked-dynamic identity.
  if (
    init.type.kind === "dyn" &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    decl.initializer !== undefined &&
    (isWebStreamValueInJavaScript(lowerer, decl.initializer) ||
      (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        typeInvolvesWebStream(lowerer, lowerer.typeOf(decl.name))))
  )
    type = DYN;
  // An unannotated TypeScript binding whose checker type carries `any`
  // inference residue (`Map<any, any>` from an untyped `new Map()` joined
  // into the initializer's type) takes the initializer's own layout when
  // that layout replaces only the residue: `any` admits every use, and the
  // value has that layout.
  if (
    !decl.type &&
    type !== null &&
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !typeEquals(type, init.type) &&
    anyResidueReplacedBy(lowerer, type, init.type)
  )
    type = init.type;
  if (jsCollectionKeepsLayout(decl, init.type, type)) type = init.type;
  // A const whose initializer has another record or array layout than the
  // binding's type keeps the initializer's layout: converting would copy the
  // value, so the binding would not be the value its initializer names.
  if (
    !isLet &&
    type !== null &&
    keepsInitializerLayout(lowerer, decl.initializer, init.type, type)
  ) {
    type = init.type;
    notePreservedLayout(lowerer, decl);
  } else if (!isLet && type !== null && callResultKeepsLayout(lowerer, decl, init.type, type)) {
    type = init.type;
  }
  // An index-signature binding whose assertion of an existing value lowered
  // to that value (narrowing.ts keeps it instead of answering a copy whose
  // keys live in a map of its own) keeps the value too: converting it here
  // would take every write through the binding with it.
  if (keepsCheckedDynamicValue(lowerer, decl.initializer, init.type, type)) type = init.type;
  // A JavaScript binding assigned values outside its declared type
  // (analyzeJsWidenedBindings in lowerer.ts) holds them as checked-dynamic.
  {
    const symbol = lowerer.resolveValueSymbol(decl.name);
    if (symbol && lowerer.jsWidenedBindings.has(symbol)) type = DYN;
  }
  // A typed-arguments function expression (typed-arguments.ts): the
  // checker types the binding variadic, but its value has the fixed
  // signature every use asserts.
  if (
    !decl.type &&
    init.type.kind === "func" &&
    (lowerer.typedArgumentsLambdas.has(withoutParenthesesTypeWrappers(decl.initializer)) ||
      lowerer.nullishFuncResults.has(withoutParenthesesTypeWrappers(decl.initializer)))
  )
    type = init.type;
  // An unannotated binding of an array the checker leaves untyped
  // (`const mid = o.files` over `{ files: [] }`): `never[]` names no
  // element, so the binding is the array it is initialized with, at the
  // element type that array was given where it was written
  // (empty-array-places.ts), not never's f64 element array.
  if (!decl.type && type !== null && !isJsSourceFile(ts.getSourceFileOfNode(decl))) {
    const alias = untypedArrayBindingType(lowerer, decl.name, lowerer.typeOf(decl.name));
    if (alias !== null) type = alias;
    else if (
      type.kind === "array" &&
      init.type.kind === "array" &&
      !typeEquals(type, init.type) &&
      isUntypedArrayType(lowerer.checker, lowerer.typeOf(decl.name))
    )
      type = init.type;
  }
  // A TypeScript lambda whose closure returns the runtime result (a missing
  // read, a `??` default of another type) instead of the checker's bare
  // return type: the binding keeps the checker's parameters and takes the
  // closure's result.
  if (
    !decl.type &&
    type?.kind === "func" &&
    init.type.kind === "func" &&
    (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
    lowerer.runtimeOptionalFunctionReturns.has(decl.initializer)
  )
    type = { ...type, ret: init.type.ret };
  if (
    lowerer.implicitParamTypes !== null &&
    init.type.kind === "dyn" &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    npmStaticPackageOfPath(ts.getSourceFileOfNode(decl).fileName) !== null
  ) {
    type = DYN;
  }
  const preservesObjectIdentity =
    init.type.kind === "dyn" &&
    (inferredObjectType?.kind === "record" ||
      inferredObjectType?.kind === "array" ||
      (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        inferredObjectArms.some((arm) => arm.kind === "record") &&
        inferredObjectArms.every((arm) => isUnitType(arm) || arm.kind === "record")) ||
      (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        inferredObjectType !== null &&
        (inferredObjectType.kind === "date" ||
          inferredObjectType.kind === "func" ||
          inferredObjectType.kind === "object" ||
          jsOpenObjectType(decl, inferredObjectType, lowerer.shapes, lowerer.unions).kind ===
            "dyn")) ||
      (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        inferredObjectType !== null &&
        (inferredObjectType.kind === "void" ||
          isUnitType(inferredObjectType) ||
          (inferredObjectType.kind === "union" &&
            lowerer.unions.get(inferredObjectType.unionId)?.arms.every(isUnitType))))) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl);
  // The binding of an assertion of the global object holds that object,
  // whatever its asserted type (assertion-identity.ts).
  const keepsAssertedObject =
    init.type.kind === "dyn" &&
    !decl.type &&
    keptIdentityAssertion(lowerer, decl.initializer) !== undefined;
  // `const p = Promise.all.call(C, xs)` in JavaScript: the checked-dynamic
  // promise-static call returns whatever `C` constructed — a foreign
  // instance, not the `Promise<T>` the checker infers from the signature —
  // so the binding holds it as dyn (t262-db B3).
  const keepsPromiseStaticValue =
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    isJsPromiseStaticCall(init);
  if (
    expandsObject ||
    preservesObjectIdentity ||
    keepsAssertedObject ||
    keepsPromiseStaticValue ||
    (isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      !decl.type &&
      isNativeBuiltinValueInitializer(lowerer, decl.initializer))
  ) {
    type = DYN;
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    init.type.kind === "array" &&
    init.type.elem.kind === "dyn" &&
    (ts.isNewExpression(decl.initializer) || ts.isCallExpression(decl.initializer)) &&
    lowerer.isStdlibGlobal(decl.initializer.expression, "Array")
  ) {
    type = init.type;
  }
  // A JS `let x = {}`: TS's empty-object-literal type admits ANY later
  // non-nullish assignment (`envs = {}`, later `envs =
  // Object.fromEntries(...)` — tsc accepts every such write, since
  // everything is assignable to `{}`), so the static EMPTY struct shape
  // cannot hold the binding's future. The binding is checked-dynamic
  // instead (irTypeOf's JS story): writes dynFrom, typed exits dynCheck.
  // Const keeps the static empty record — no reassignment exists.
  if (isLet && type?.kind === "record" && isJsSourceFile(ts.getSourceFileOfNode(decl))) {
    const shape = lowerer.shapes.get(type.shapeId);
    if (shape && shape.fields.length === 0 && !shape.indexValue && !shape.tuple) type = DYN;
  }
  if (
    isLet &&
    type !== null &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    (type.kind === "object" || type.kind === "symbol" || jsBindingHasOpenWrites(lowerer, decl))
  ) {
    type = DYN;
  }
  const returnedEmptyArrayType = npmStaticReturnedEmptyArrayType(lowerer, decl);
  if (returnedEmptyArrayType !== null) {
    type = returnedEmptyArrayType;
    init = lowerer.lowerExprExpecting(decl.initializer, returnedEmptyArrayType);
  }
  // A JS `const leaked = [];` (the evolving-array idiom — test/common's
  // leak ledger): tsc types the binding by its LATER pushes, but this
  // frontend answers the declaration name with the uninhabited never[],
  // whose f64-element representation cannot hold the binding's future —
  // pushes of anything non-numeric would fence and typed exits would
  // mismatch the checker's evolved reads downstream. The binding is
  // checked-dynamic instead (the `let x = {}` stance, and lower-modules'
  // file-scope evolving-array rule): pushes ride the dyn array, typed
  // exits dynCheck.
  if (
    returnedEmptyArrayType === null &&
    (type === null || type.kind === "array") &&
    isJsSourceFile(ts.getSourceFileOfNode(decl))
  ) {
    let initExpr: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(initExpr)) initExpr = initExpr.expression;
    if (ts.isArrayLiteralExpression(initExpr) && initExpr.elements.nodes.length === 0) {
      const t = lowerer.typeOf(decl.name);
      if (lowerer.checker.isArrayType(t)) {
        const elem = lowerer.checker.getTypeArguments(t as ts.TypeReference)[0];
        if (elem !== undefined && (elem.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0)
          type = DYN;
      }
    }
  }
  // A TypeScript `const nodes = [];` filled by later writes: the checker
  // types each read by the elements written before it (evolvingArrayType).
  if (
    returnedEmptyArrayType === null &&
    !decl.type &&
    !isJsSourceFile(ts.getSourceFileOfNode(decl))
  ) {
    const evolved = evolvingArrayType(lowerer, decl) ?? evolvingArrayHolderType(lowerer, decl);
    if (evolved !== null) {
      type = evolved;
      init = lowerer.lowerExprExpecting(decl.initializer, evolved);
    }
  }
  // An unannotated binding holding an OOB-SAFE indexed read (`elem |
  // undefined`) where the checker spells the bare element: the binding
  // adopts the runtime-honest union. This covers both inferred package JS
  // and TypeScript's fresh-array probe idioms; an explicit annotation keeps
  // the caller's checked slot contract.
  let runtimeOptional = false;
  if (
    type !== null &&
    init.type.kind === "union" &&
    lowerer.armTag(init.type.unionId, UNDEFINED_T) >= 0
  ) {
    const present = lowerer.stripUndefinedArm(init.type);
    if (!typeEquals(present, type) && lowerer.widthLiftPlan(present, type) !== null) {
      // Null for a slot that takes no undefined arm: the checked dynamic
      // already holds undefined, so it keeps its own type.
      const widened = lowerer.withUndefinedArmOf(type);
      if (widened && lowerer.widthLiftPlan(init.type, widened) !== null) {
        type = widened;
        runtimeOptional = true;
      }
    }
  }
  if (
    type !== null &&
    init.type.kind === "union" &&
    lowerer.armTag(init.type.unionId, UNDEFINED_T) >= 0 &&
    typeEquals(lowerer.stripUndefinedArm(init.type), type)
  ) {
    type = init.type;
    runtimeOptional = true;
  }
  if (
    type?.kind === "array" &&
    init.type.kind === "array" &&
    init.type.elem.kind === "union" &&
    lowerer.armTag(init.type.elem.unionId, UNDEFINED_T) >= 0 &&
    typeEquals(lowerer.stripUndefinedArm(init.type.elem), type.elem)
  ) {
    type = init.type;
    runtimeOptional = true;
  }
  if (type !== null) type = inferredOptionalRecordType(lowerer, decl, type, init.type);
  // A JS binding whose checker type spells a FUNCTION but whose VALUE is
  // already checked-dynamic (`const cb = mustCall(fn)` — the helper's
  // return rides its own box): keep the box. Extracting into the spelled
  // static signature would wrap an arity-narrowing adapter that DROPS
  // arguments JS would deliver; calls through the dyn binding take the
  // boxed thunk's JS arity instead.
  if (
    type?.kind === "func" &&
    init.type.kind === "dyn" &&
    (isJsSourceFile(ts.getSourceFileOfNode(decl)) ||
      (!decl.type &&
        !hasJsTypeAnnotation(decl) &&
        type.rest === true &&
        type.restAbi === undefined &&
        !holdsPrimitiveConstructors(lowerer.typeOf(decl.name), lowerer.typeCtx)))
  ) {
    type = DYN;
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    init.type.kind === "dyn" &&
    (type?.kind === "record" || type?.kind === "object")
  )
    type = DYN;
  // A checker-`any` CONST whose initializer lowered to a STATIC type
  // (`const name = rawName ? rawName.replace(...) : null` — the
  // dyn-receiver machinery and the any-ternary join answer static IR):
  // adopt the initializer's type. Checker-`any[]` decls take the same
  // rule (`const tlds = Array.isArray(u) ? u : [u]` — tsc's readonly
  // Array.isArray quirk types the ternary any[], while the arms lower
  // to the union's real array arm; readonly fixed-tuple narrows adopt
  // their tuple record likewise). Const only — an evolving-`any`
  // `let` may be reassigned a different shape later; genuine `any`
  // only — every other unmappable keeps its own diagnostic.
  const checkerAny = (lowerer.typeOf(decl.name).flags & ts.TypeFlags.Any) !== 0;
  // An annotation the checker could not resolve (a package type alias that
  // reads as `any`) over an empty object literal: the binding is a
  // dictionary the code fills by key (`files[name] = entry`), which the
  // empty struct the literal would adopt cannot hold. It holds the
  // checked-dynamic object instead.
  let emptyAnyDictionary = false;
  if (checkerAny && decl.type && !isLet && init.type.kind === "record") {
    let lit: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(lit)) lit = lit.expression;
    const shape = lowerer.shapes.get(init.type.shapeId);
    if (
      ts.isObjectLiteralExpression(lit) &&
      lit.properties.nodes.length === 0 &&
      shape &&
      shape.fields.length === 0 &&
      !shape.indexValue
    ) {
      type = DYN;
      emptyAnyDictionary = true;
    }
  }
  if (
    !emptyAnyDictionary &&
    (type === null || (type.kind === "dyn" && checkerAny)) &&
    !isLet &&
    (checkerAny ||
      (lowerer.checkerAnyArray(decl.name) && lowerer.isArrayValueType(init.type)) ||
      // JS declarations carry no annotations: an unmappable inferred
      // type (a union with a fence-folded arm — the typeof-'bigint'
      // dual-mode ternary) adopts the initializer's static type, the
      // same rule genuine `any` consts take.
      (type === null && isJsSourceFile(ts.getSourceFileOfNode(decl)))) &&
    init.type.kind !== "void" &&
    init.type.kind !== "caught" &&
    !isUnitType(init.type)
  ) {
    type = init.type;
  }
  // `const B = factory(1)` inside a generic instance: the factory's local
  // class for the instance the call names.
  if (!type && !isLet) type = genericLocalClassBinding(lowerer, decl.name);
  if (!type) {
    // The JS declaration fallback (irTypeOf's story): the binding holds
    // the checked-dynamic kind when even the initializer's type has no
    // static home.
    const js = dynFallbackType(lowerer, decl.name, lowerer.typeOf(decl.name));
    if (js) type = js;
  }
  if (!type) lowerer.badType(decl.name, lowerer.typeOf(decl.name));
  // A JavaScript `const m = new Map(seed)` the lowering built at the
  // checked-dynamic slots its seed could prove: an entry spread the
  // checker types as an ordinary array (an untyped `map(function () {
  // return [k, v]; })` result) makes the inferred Map slot types a guess,
  // and Node stores every entry's own key and value. The binding takes the
  // layout its initializer actually has, like a checker-`any` const; an
  // annotation, JSDoc or explicit type arguments keep their declared
  // layout (lower-classes widens only the unannotated forms).
  if (
    type !== null &&
    type.kind === "map" &&
    init.type.kind === "map" &&
    !typeEquals(type, init.type) &&
    !isLet &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl)
  )
    type = init.type;
  let settledType: IrType = type;
  if (
    !isLet &&
    isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
    !hasJsTypeAnnotation(decl) &&
    decl.initializer &&
    ts.isNewExpression(decl.initializer)
  ) {
    settledType =
      init.type.kind === "dyn"
        ? DYN
        : (objectFactorySignature(lowerer, decl.initializer)?.returnType ?? settledType);
  }
  const arithmeticType = decl.initializer
    ? lowerer.runtimeOptionalArithmeticTypes.get(decl.initializer)
    : undefined;
  const isStringArithmeticUnion = (t: IrType): boolean => {
    if (t.kind !== "union") return false;
    const arms = lowerer.unions.get(t.unionId)?.arms;
    return (
      !!arms &&
      arms.length === 2 &&
      arms.some((a) => a.kind === "f64") &&
      arms.some((a) => a.kind === "string")
    );
  };
  const runtimeStringArithmetic =
    (arithmeticType !== undefined && typeEquals(arithmeticType, init.type)) ||
    (settledType.kind === "string" && isStringArithmeticUnion(init.type)) ||
    (init.type.kind === "union" &&
      typeEquals(lowerer.runtimeOptionalBindingType(decl.name, settledType), init.type) &&
      lowerer.unions
        .get(init.type.unionId)
        ?.arms.every((a) => a.kind === "f64" || a.kind === "string" || a.kind === "bool") === true);
  if (runtimeStringArithmetic) {
    settledType = init.type;
  }
  const optionalSelfWriteType = isLet
    ? npmStaticOptionalSelfWriteType(lowerer, decl, settledType)
    : null;
  settledType =
    expandsObject || preservesObjectIdentity || keepsAssertedObject
      ? DYN
      : lowerer.runtimeOptionalBindingType(decl.name, settledType);
  if (optionalSelfWriteType !== null) settledType = optionalSelfWriteType;
  if (returnedEmptyArrayType !== null) settledType = returnedEmptyArrayType;
  // Exhaustiveness witnesses (`const unreachable: never = value`) have
  // no useful checker layout, but their initializer still has a runtime
  // representation. Preserve it instead of forcing never's numeric
  // placeholder onto a recursive union or string. Keeping the value also
  // preserves behavior when an explicit assertion makes this reachable.
  if (
    !isLet &&
    lowerer.checker.isNeverType(lowerer.typeOf(decl.name)) &&
    init.type.kind !== "void" &&
    !isUnitType(init.type)
  ) {
    settledType = init.type;
  }
  // `const x: void = undefined` / `let y: undefined = undefined`: the
  // unit-only union — the initializer's unit literal wraps into its arm
  // like any optional completion. A generic visitor can bind the slot's
  // T to void; consult that binding before deciding its value layout.
  // coerceInto preserves a void call's effects before wrapping undefined.
  if (
    settledType.kind === "void" &&
    isUnitOnlyTsType(lowerer.typeOf(decl.name), lowerer.typeParamResolver)
  ) {
    settledType = unitOnlyUnion(lowerer.unions);
  }
  if (settledType.kind === "void") lowerer.badType(decl.name, lowerer.typeOf(decl.name));

  // `const runner = options.runner || defaultRunner`: the checker types
  // the || as the union/merge of two structurally-compatible function
  // types — a signature whose RETURN is the arms' union, or the
  // spawnRes-returning one — while the VALUE the || produced is the
  // record-returning arm every consumer reads. Adopt the init's type
  // when the parameters agree and the declared return either contains
  // the init's return as a union arm or is the opaque spawnRes the
  // adapter converts (nothing coerces INTO either declared form).
  if (
    settledType.kind === "func" &&
    init.type.kind === "func" &&
    !typeEquals(settledType, init.type)
  ) {
    const initFn = init.type;
    const paramsAgree =
      settledType.params.length === initFn.params.length &&
      settledType.params.every((p, i) => typeEquals(p, initFn.params[i]!));
    const retUnionArm =
      settledType.ret.kind === "union" && lowerer.armTag(settledType.ret.unionId, initFn.ret) >= 0;
    if (
      paramsAgree &&
      (retUnionArm || lowerer.spawnResFnAdapterPlan(settledType, initFn) !== null)
    ) {
      settledType = init.type;
    }
  }
  // The downstream twin: `const result = runner(cmd, args)` where the
  // checker still sees the merged signature — its return union pairs
  // the structural record with the OPAQUE spawnRes, a fiction no read
  // can narrow (spawnRes has no discriminant). The VALUE is statically
  // the record arm, so the local adopts it; flows into the union slot
  // re-wrap via the ordinary arm coercion.
  if (settledType.kind === "union" && init.type.kind === "record") {
    const arms = lowerer.unions.get(settledType.unionId)?.arms ?? [];
    if (
      arms.length === 2 &&
      arms.some((a) => a.kind === "spawnRes") &&
      arms.some((a) => typeEquals(a, init.type))
    ) {
      settledType = init.type;
    }
  }
  // `const view = route as Route & { order: number }`: the asserted type
  // refines the record arms the value is stored in (the assertion keeps
  // that value, see hosted-narrowing.ts). The binding keeps the stored
  // type, so writes through it reach the asserted object. An annotation
  // the stored type hosts (`const view: Route & { order: number } = ...`)
  // keeps it too: coercing into the annotated layout would copy the
  // value and read members the writes have not created yet.
  if (!isLet && assertionKeepsStorageLayout(lowerer, decl, init.type, settledType)) {
    settledType = init.type;
    notePreservedLayout(lowerer, decl);
  }
  // Inside a generic instance an unannotated `const` read from the
  // instance's own values (`const row = reading.row`) is the value's record
  // where that record holds the declared one and more: the checker's type
  // for the name still mentions the type parameters, and the members only a
  // type parameter names are missing from it (bindPatternTarget has the
  // same rule for the names of a pattern).
  if (
    !isLet &&
    decl.type === undefined &&
    lowerer.typeParamBindings !== null &&
    settledType.kind === "record" &&
    init.type.kind === "record" &&
    init.type.shapeId !== settledType.shapeId &&
    refinesDeclaredRecord(lowerer, init.type, settledType)
  ) {
    settledType = init.type;
  }
  // An exact class behind a generic interface keeps its native
  // representation so generic calls can specialize against its body.
  if (
    (settledType.kind === "record" || settledType.kind === "dyn") &&
    init.type.kind === "object" &&
    genericIfaceBindingKeepsClass(lowerer, decl, settledType)
  ) {
    settledType = init.type;
  }
  // A TDZ box minted DURING this very initializer (a callback inside it
  // captured this binding — predeclareForwardCapture's current-statement
  // case): the binding and its scope-entry varDecl already exist, so
  // this declaration is the initializing `assign` into the shared box,
  // not a fresh local.
  const preSelf = declSymbol ? lowerer.ctx.tdzPredeclared.get(declSymbol) : undefined;
  if (preSelf) {
    lowerer.ctx.tdzPredeclared.delete(declSymbol!);
    init = lowerer.coerceInto(decl.initializer, init, preSelf.type);
    return {
      kind: "assign",
      localId: preSelf.id,
      value: init,
      initializes: true,
      loc: locOf(decl),
    };
  }
  if (
    !runtimeOptional &&
    !runtimeStringArithmetic &&
    annotatedKeepsLayoutTarget(decl) &&
    annotatedLayoutFits(lowerer, init.type, settledType)
  ) {
    settledType = init.type;
    notePreservedLayout(lowerer, decl);
  } else if (!runtimeOptional && !runtimeStringArithmetic && annotatedKeepsLayoutTarget(decl)) {
    refuseWidenedDeclaration(lowerer, decl, init.type, settledType);
  }
  // A checked-dynamic Module view (what JavaScript `module`, `require.main`,
  // `module.parent` and a `module.children[i]` answer) is Node's object, not
  // the numeric handle the checker declares for the module type: the binding
  // keeps the dynamic type, so `const m = require.main` holds the view.
  {
    let view = init;
    while (view.kind === "seqExpr") view = view.result;
    if (view.kind === "dynFrom") view = view.value;
    // An ANNOTATED module binding (`/** @type {ScriptcModule | undefined} */`)
    // arrives wrapped in the declared union: the view inside is still the
    // value the binding holds.
    if (view.kind === "dynCheck" && view.value.type.kind === "dyn") view = view.value;
    const moduleView = view.kind === "libCall" && view.fn.startsWith("module.dyn");
    if (
      view.type.kind === "dyn" &&
      settledType.kind !== "dyn" &&
      (moduleView || isNodeModuleHandle(lowerer, decl.name))
    )
      settledType = DYN;
  }
  // A checked conversion of a checked-dynamic value into a JavaScript
  // primitive slot: an unannotated JavaScript binding's type is inference,
  // not a promise about the value (`const dispatcher = SharedInternals.A` —
  // `null` to the checker, a fiber at run time), so the binding keeps the
  // value the initializer answered, as Node does, instead of the check. An
  // object, record, array or class slot keeps its conversion, which
  // materializes the value the static code reads (a stream, a class
  // instance); a raw checked-dynamic snapshot does not provide its members.
  if (
    settledType.kind !== "dyn" &&
    jsInferredSlotKeepsDynamic(lowerer, settledType) &&
    !decl.type &&
    !hasJsTypeAnnotation(decl) &&
    isJsSourceFile(ts.getSourceFileOfNode(decl))
  ) {
    // The initializer's sequence statements run in order (a comma can hold
    // an effect before the value); only the FINAL checked conversion is
    // dropped. Unwrap the last value in place and keep every statement.
    const finalValue = (expr: IrExpr): IrExpr =>
      expr.kind === "seqExpr" ? finalValue(expr.result) : expr;
    const unwrapFinal = (expr: IrExpr, replacement: IrExpr): IrExpr =>
      expr.kind === "seqExpr"
        ? { ...expr, result: unwrapFinal(expr.result, replacement), type: replacement.type }
        : replacement;
    const value = finalValue(init);
    // A numeric slot over a value the lowering left checked-dynamic (`a - b`,
    // `a & b`, `-a`, `~a`, `a++`, `o.v++` or `x -= b` over an `any` operand,
    // or a call whose JavaScript result is dynamic): tsc infers Number, but
    // BigInt operands answer a BigInt, so the binding keeps the value too.
    const unchecked =
      value.kind === "dynCheck" && value.value.type.kind === "dyn"
        ? value.value
        : value.type.kind === "dyn" && settledType.kind === "f64"
          ? value
          : undefined;
    if (unchecked !== undefined) {
      settledType = DYN;
      init = unwrapFinal(init, unchecked);
      if (declSymbol !== undefined) {
        // Reads answer the stored value instead of narrowing it to the
        // checker's inferred type (isJsWidenedBinding in identifiers.ts).
        lowerer.jsWidenedBindings.add(declSymbol);
        lowerer.runtimeOptionalBindingTypes.set(declSymbol, DYN);
      }
    }
  }
  // A non-null asserted dictionary read may still hold undefined at run
  // time (`const value = record[key]!`). An unannotated binding keeps the
  // read's undefined-bearing union, so `typeof`, string conversion and
  // arithmetic observe the missing key as Node does; coercing it to the
  // checker's number would trap on the undefined a lying assertion left.
  if (
    decl.type === undefined &&
    init.type.kind === "union" &&
    lowerer.armTag(init.type.unionId, UNDEFINED_T) >= 0
  ) {
    let asserted: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(asserted)) asserted = asserted.expression;
    if (ts.isNonNullExpression(asserted)) {
      let read: ts.Expression = asserted.expression;
      while (ts.isParenthesizedExpression(read)) read = read.expression;
      if (
        ts.isElementAccessExpression(read) &&
        lowerer.checker
          .getIndexInfosOfType(lowerer.typeOf(read.expression))
          .some((info) => (info.keyType.flags & (ts.TypeFlags.Number | ts.TypeFlags.String)) !== 0)
      )
        settledType = init.type;
    }
  }
  // Slot coercion: `const r: A | B = bValue;` wraps implicitly; width
  // subtyping (`const p: {a: number} = wider;`) is rejected, not coerced.
  init = lowerer.coerceInto(decl.initializer, init, settledType);
  refuseAssertionViewWrite(lowerer, decl);
  const local = lowerer.declareLocal(decl.name, decl.name.text, settledType, isLet);
  // A `const` bound to a closure that never reads `this` is receiver-free
  // wherever the binding is read (as a nested function declaration already
  // records); adapters may call it without a dynamic receiver.
  if (!isLet && init.kind === "closure" && lowerer.callReceiverFreeValue(init)) {
    lowerer.ctx.localClosureFunctions.set(local.id, init.fnName);
  }
  // A `const` holding an object literal remembers which of its function
  // fields never read `this`, so a later record width copy of this value can
  // adapt them without a dynamic call receiver (see recordWidthHelper).
  if (!isLet && init.kind === "recordLit" && !recordBindingIsRewritten(lowerer, decl)) {
    let receiverFree: Set<string> | undefined;
    for (const field of init.fields) {
      if (!lowerer.callReceiverFreeValue(field.value)) continue;
      if (receiverFree === undefined) receiverFree = new Set<string>();
      receiverFree.add(field.name);
    }
    if (receiverFree !== undefined) lowerer.ctx.localReceiverFreeFields.set(local.id, receiverFree);
  }
  // A call whose declared function returns the same receiver-free record
  // literal answers those fields too (`const app = runApp(...)`).
  if (
    !isLet &&
    init.type.kind === "record" &&
    decl.initializer !== undefined &&
    ts.isCallExpression(decl.initializer)
  ) {
    const fields = callReturnsReceiverFreeRecord(lowerer, decl.initializer);
    if (fields !== null) lowerer.ctx.localReceiverFreeFields.set(local.id, fields);
  }
  if (runtimeStringArithmetic && init.type.kind === "union") {
    lowerer.runtimeOptionalArithmeticLocals.add(lowerer.runtimeOptionalRootOf(local));
  }
  if (runtimeOptional) {
    const runtimeOptionalRoot = lowerer.runtimeOptionalRootOf(local);
    lowerer.runtimeOptionalLocals.add(runtimeOptionalRoot);
    lowerer.runtimeOptionalStorageLocals.add(runtimeOptionalRoot);
  }
  return { kind: "varDecl", localId: local.id, init, loc: locOf(decl) };
}

/** Whether a JavaScript binding keeps the Map or Set its initializer built
 * when the checker's inferred type has another layout: `new Map([["a", xs],
 * ["b", ys]])` takes V from the FIRST entry, so the later entries differ and,
 * with checkJs off, are type errors the checker reports nowhere. The
 * lowering built the map from every entry, so the initializer's layout is
 * the one the value really has; there is no layout mapping between the two,
 * and converting would store a map the program did not build. */
/** The expression a WebCrypto alias initializer must evaluate where it is
 * written: the receiver of the member the alias names, when that receiver is
 * not a plain spelling. Null for an identifier or a property chain over one,
 * which evaluates nothing. */
function webcryptoAliasEffectBase(lowerer: Lowerer, init: ts.Expression): ts.Expression | null {
  const name = stdlibGlobalAliasNameOf(lowerer, init);
  if (name !== "crypto" && name !== "crypto.subtle") return null;
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken) return null;
  let base: ts.Expression = e.expression;
  while (ts.isParenthesizedExpression(base)) base = base.expression;
  if (
    ts.isPropertyAccessExpression(base) &&
    !base.questionDotToken &&
    base.name.text === "webcrypto"
  ) {
    base = base.expression;
    while (ts.isParenthesizedExpression(base)) base = base.expression;
  }
  let probe: ts.Expression = base;
  for (;;) {
    if (ts.isPropertyAccessExpression(probe) && !probe.questionDotToken) {
      probe = probe.expression;
      while (ts.isParenthesizedExpression(probe)) probe = probe.expression;
      continue;
    }
    return ts.isIdentifier(probe) ? null : base;
  }
}

function jsCollectionKeepsLayout(
  decl: ts.VariableDeclaration,
  actual: IrType,
  declared: IrType | null,
): boolean {
  if (decl.type !== undefined || hasJsTypeAnnotation(decl)) return false;
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  if (declared === null || declared.kind !== actual.kind) return false;
  if (actual.kind !== "map" && actual.kind !== "set") return false;
  return !typeEquals(declared, actual);
}

/** Whether an annotated declaration whose initializer names an existing
 * value should be lowered for the initializer's own layout first
 * (namesExistingValue), so the declaration can keep that layout when
 * annotatedLayoutFits holds. */
function annotatedKeepsLayoutTarget(decl: ts.VariableDeclaration): boolean {
  if (decl.type === undefined && !hasJsTypeAnnotation(decl)) return false;
  return decl.initializer !== undefined && namesExistingValue(decl.initializer);
}

/** Whether an unannotated `const` initialized by a call keeps the layout of
 * the value the call answered. A call can answer an existing object whose
 * layout is not the one the binding's inferred type maps to:
 * `Object.assign(target, source)` answers `target` itself, and the checker
 * types the result as the target intersected with the source, which makes a
 * member the source supplies required. When the value's layout stores every
 * value that inferred type admits (annotatedLayoutFits), converting it would
 * only copy the object, so the binding would not be the object the call
 * answered: a write through it would miss the target and `===` would be
 * false. The binding keeps the value's layout instead, as a declaration
 * annotated with such a type does; a member read through it narrows the
 * slot to the member's type where it is used. */
function callResultKeepsLayout(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  value: IrType,
  inferred: IrType,
): boolean {
  if (decl.type !== undefined || hasJsTypeAnnotation(decl)) return false;
  if (decl.initializer === undefined || typeEquals(value, inferred)) return false;
  let e = decl.initializer;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e)) return false;
  return annotatedLayoutFits(lowerer, value, inferred);
}

/** Whether the declaration sits in an exported variable statement: a
 * library build reaches the binding through its declared type. */
function isExportedDeclaration(decl: ts.VariableDeclaration): boolean {
  const statement = decl.parent?.parent;
  if (statement === undefined) return false;
  return ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;
}

/** Whether two array types differ only in the optional-element mark, which
 * typeEquals ignores: `(T | undefined)[]` of a primitive T stores T elements
 * like `T[]`, but its element reads are optional (element-access.ts). A
 * kept layout would drop that read and the declared type, so a binding
 * declared with the mark keeps the declared type. */
function optionalElementMarksDiffer(kept: IrType, declared: IrType): boolean {
  return (
    kept.kind === "array" &&
    declared.kind === "array" &&
    (kept.optionalElements === true) !== (declared.optionalElements === true)
  );
}

/** Whether every value the declared type admits can be stored in the
 * initializer's layout: the same type, a `dyn` slot, a union that holds every
 * declared arm, or a record or array whose fields hold up recursively. Only
 * layouts that differ in field representation qualify (sameFieldsForCopy):
 * a projection drops fields, and a value declared with fewer fields keeps
 * the declared layout. */
function annotatedLayoutFits(lowerer: Lowerer, kept: IrType, declared: IrType): boolean {
  if (optionalElementMarksDiffer(kept, declared)) return false;
  if (typeEquals(kept, declared)) return true;
  if (lowerer.isRuntimeOptionalRecordVariant(kept, declared)) return false;
  if (kept.kind !== "record" || declared.kind !== "record") return false;
  if (!sameFieldsForCopy(lowerer, kept, declared)) return false;
  if (lowerer.recordWidthPlan(kept.shapeId, declared.shapeId) === null) return false;
  return slotHoldsDeclared(lowerer, kept, declared, new Set());
}

function slotHoldsDeclared(
  lowerer: Lowerer,
  kept: IrType,
  declared: IrType,
  assumed: Set<string>,
): boolean {
  if (optionalElementMarksDiffer(kept, declared)) return false;
  if (typeEquals(kept, declared)) return true;
  if (kept.kind === "dyn") return true;
  if (kept.kind === "union") {
    const slots = lowerer.unions.get(kept.unionId)?.arms ?? [];
    const values =
      declared.kind === "union" ? (lowerer.unions.get(declared.unionId)?.arms ?? []) : [declared];
    return values.every((arm) => slots.some((slot) => typeEquals(slot, arm)));
  }
  if (kept.kind === "record" && declared.kind === "record") {
    const pair = `${kept.shapeId}>${declared.shapeId}`;
    if (assumed.has(pair)) return true;
    assumed.add(pair);
    const keptShape = lowerer.shapes.get(kept.shapeId);
    const declaredShape = lowerer.shapes.get(declared.shapeId);
    if (!keptShape || !declaredShape || keptShape.tuple || declaredShape.tuple) return false;
    if (keptShape.indexValue || declaredShape.indexValue) return false;
    // A declared value may carry fields the kept layout lacks; only a
    // layout that differs in representation can store it.
    if (!sameFieldsForCopy(lowerer, kept, declared)) return false;
    return declaredShape.fields.every((field) => {
      const slot = keptShape.fields.find((keptField) => keptField.name === field.name);
      return slot !== undefined && slotHoldsDeclared(lowerer, slot.type, field.type, assumed);
    });
  }
  if (kept.kind === "array" && declared.kind === "array")
    return slotHoldsDeclared(lowerer, kept.elem, declared.elem, assumed);
  return false;
}

/** The field that makes a declaration of a `kept` value as `declared` a
 * copy: both layouts name the same fields, and a declared field cannot be
 * stored in the value's field (`{ next: string }` declared as
 * `{ next: string | number }`). The declared layout admits values the
 * value's layout cannot hold, so no single storage serves both names. Null
 * for pairs whose fields all hold (the layout is kept) and for layouts
 * that drop or add fields (a projection). */
function widenedCopyOf(
  lowerer: Lowerer,
  kept: IrType,
  declared: IrType,
): { field: string; kept: string; declared: string } | null {
  if (kept.kind !== "record" || declared.kind !== "record") return null;
  if (typeEquals(kept, declared)) return null;
  const from = lowerer.shapes.get(kept.shapeId);
  const to = lowerer.shapes.get(declared.shapeId);
  if (!from || !to || from.tuple || to.tuple || from.indexValue || to.indexValue) return null;
  if (from.fields.length !== to.fields.length) return null;
  if (lowerer.recordWidthPlan(kept.shapeId, declared.shapeId) === null) return null;
  for (const field of to.fields) {
    const slot = from.fields.find((candidate) => candidate.name === field.name);
    if (!slot) return null;
    if (!slotHoldsDeclared(lowerer, slot.type, field.type, new Set())) {
      return {
        field: field.name,
        kept: lowerer.fmt(slot.type),
        declared: lowerer.fmt(field.type),
      };
    }
  }
  return null;
}

/** Refuse an annotated declaration the program writes through when its
 * conversion is the widening copy widenedCopyOf names (SC2021): the write
 * would reach only the copy, while under Node both names are one object. */
function refuseWidenedDeclaration(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  kept: IrType,
  declared: IrType,
): void {
  const widened = widenedCopyOf(lowerer, kept, declared);
  if (widened === null || !observesDeclaration(lowerer, decl)) return;
  const checker = lowerer.checker;
  const sourceType = checker.getTypeAtLocation(decl.initializer!);
  const source = checker.typeToString(sourceType);
  const targetType = lowerer.typeOf(decl.name);
  const target = checker.typeToString(targetType);
  const keptField = checker.getPropertyOfType(sourceType, widened.field);
  const keptText = keptField
    ? checker.typeToString(checker.getTypeOfSymbolAtLocation(keptField, decl.initializer!))
    : widened.kept;
  const declaredField = checker.getPropertyOfType(targetType, widened.field);
  const declaredText = declaredField
    ? checker.typeToString(checker.getTypeOfSymbolAtLocation(declaredField, decl.name))
    : widened.declared;
  lowerer.pushDiag(
    widthCopyRefusalDiag(
      "declaration",
      source,
      target,
      `the declared field '${widened.field}' is '${declaredText}' and the value's field is '${keptText}', so a write through the declared name would reach only the copy`,
      `declare the value with the declared type ('${target}') so both names are the same object, or make the shape a class`,
      locOf(decl.initializer!),
    ),
  );
  throw new PoisonError();
}

/** Refuse an annotated literal initializer that stores an existing value in
 * a declared slot the literal would copy, when the program writes through
 * the binding (SC2021). Null-property and method members are not stores. */
function refuseStoredLiteralCopy(lowerer: Lowerer, decl: ts.VariableDeclaration): void {
  if (decl.type === undefined && !hasJsTypeAnnotation(decl)) return;
  const init = decl.initializer;
  if (init === undefined) return;
  if (!literalStoresExistingValue(init)) return;
  if (!observesDeclaration(lowerer, decl)) return;
  const slot = copiedLiteralSlot(lowerer, init);
  if (slot === null) return;
  lowerer.pushDiag(
    widthCopyRefusalDiag(
      "literal",
      slot.source,
      slot.target,
      `the field copy is a new object, so a write through '${slot.field}' would reach only the copy`,
      `declare the stored value with the field's type ('${slot.target}') so the literal holds that object, or make the shape a class`,
      locOf(slot.node),
    ),
  );
  throw new PoisonError();
}

/** Whether a literal initializer stores at least one value that names an
 * existing object (the cheap syntactic prefilter for the checker walk). */
function literalStoresExistingValue(init: ts.Expression): boolean {
  const values = ts.isObjectLiteralExpression(init)
    ? objectLiteralValues(init)
    : ts.isArrayLiteralExpression(init)
      ? [...init.elements.nodes]
      : [];
  return values.some((value) => namesExistingValue(value));
}

function objectLiteralValues(lit: ts.ObjectLiteralExpression): ts.Expression[] {
  const values: ts.Expression[] = [];
  for (const property of lit.properties.nodes) {
    if (ts.isPropertyAssignment(property)) values.push(property.initializer);
    else if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name))
      values.push(property.name);
  }
  return values;
}

/** The first property value or element of an annotated literal initializer
 * that names an existing record the declared slot converts by copying. */
function copiedLiteralSlot(
  lowerer: Lowerer,
  init: ts.Expression,
): { source: string; field: string; target: string; node: ts.Expression } | null {
  const checker = lowerer.checker;
  const read = (value: ts.Expression, field: string) => {
    if (!namesExistingValue(value)) return null;
    // Only object-typed pairs can convert between record layouts, so a
    // nullish or primitive value (or contextual type) is skipped before
    // either type is mapped: neither is part of this conversion.
    const valueType = checker.getTypeAtLocation(value);
    if ((valueType.flags & ts.TypeFlags.Object) === 0) return null;
    const contextual = checker.getContextualType(value);
    if (contextual === undefined || (contextual.flags & ts.TypeFlags.Object) === 0) return null;
    const from = lowerer.mapTypeOf(valueType);
    const to = lowerer.mapTypeOf(contextual);
    if (!from || !to || from.kind !== "record" || to.kind !== "record") return null;
    if (typeEquals(from, to)) return null;
    if (lowerer.recordWidthPlan(from.shapeId, to.shapeId) === null) return null;
    return {
      source: checker.typeToString(checker.getTypeAtLocation(value)),
      field,
      target: checker.typeToString(contextual),
      node: value,
    };
  };
  if (ts.isObjectLiteralExpression(init)) {
    for (const property of init.properties.nodes) {
      const name =
        ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)
          ? property.name
          : undefined;
      if (name === undefined || (!ts.isIdentifier(name) && !ts.isStringLiteral(name))) continue;
      const value = ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isIdentifier(property.name)
          ? property.name
          : undefined;
      if (value === undefined) continue;
      const found = read(value, name.text);
      if (found !== null) return found;
    }
    return null;
  }
  if (ts.isArrayLiteralExpression(init)) {
    for (const [index, value] of init.elements.nodes.entries()) {
      const found = read(value, `[${index}]`);
      if (found !== null) return found;
    }
  }
  return null;
}

/** The type a local binding gives a function literal that initializes it:
 * the type of the name (the annotation's, or the checker's for an
 * unannotated TypeScript binding), with the parameters the optional-read
 * analysis widened for values a missing element can leave undefined. Every
 * later read of the binding spells that type. Undefined when the
 * initializer is not a function literal or the type has no lowering; the
 * literal then keeps its own signature. */
function bindingSlot(lowerer: Lowerer, decl: ts.VariableDeclaration): IrType | undefined {
  let init = decl.initializer;
  while (init && (ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init)))
    init = init.expression;
  if (!init || !(ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return undefined;
  if (!ts.isIdentifier(decl.name) || isJsSourceFile(ts.getSourceFileOfNode(decl))) return undefined;
  const type = lowerer.typeOf(decl.name);
  if ((type.flags & ts.TypeFlags.Never) !== 0) return undefined;
  const mapped = lowerer.mapTypeOf(type);
  return mapped ? lowerer.runtimeOptionalBindingType(decl.name, mapped) : undefined;
}

/** The destination an annotated declaration builds its initializer for:
 * the declared type, or the record layout the optional-read analysis
 * widened for fields a missing element can leave undefined. */
/** `const list: any[] = []`: the annotation has no mapping of its own and
 * the literal no element type, so the binding took the literal's
 * element-less array and every later `push` failed. The declared type is
 * what the program stores, as for `unknown[]`: the binding holds the
 * dynamic empty array. A filled literal keeps its own element type. */
function emptyAnyArrayInitializer(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!decl.type || !decl.initializer || isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  const literal = withoutParentheses(decl.initializer);
  return (
    ts.isArrayLiteralExpression(literal) &&
    literal.elements.nodes.length === 0 &&
    isAnyArrayType(lowerer.typeOf(decl.name), lowerer.checker)
  );
}

function annotatedInitializerTarget(lowerer: Lowerer, name: ts.Identifier): IrType | undefined {
  const declared = lowerer.mapTypeOf(lowerer.typeOf(name));
  if (!declared) return undefined;
  const widened = lowerer.runtimeOptionalBindingType(name, declared);
  return lowerer.isRuntimeOptionalRecordVariant(widened, declared) ? widened : declared;
}

// lib.d.ts declares named captures as strings, but nonparticipating captures
// are undefined. Inferred index records retain that runtime representation;
// explicit annotations still require a checked conversion at the boundary.
function inferredOptionalRecordType(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  declared: IrType,
  actual: IrType,
): IrType {
  if (decl.type || hasJsTypeAnnotation(decl)) return declared;
  const symbol = ts.isIdentifier(decl.name) ? lowerer.resolveValueSymbol(decl.name) : undefined;
  if (symbol && lowerer.runtimeOptionalRecordsKeptDeclared.has(symbol)) return declared;
  if (lowerer.isRuntimeOptionalRecordVariant(actual, declared)) return actual;
  if (declared.kind !== "record" || actual.kind !== "record") return declared;
  const target = lowerer.shapes.get(declared.shapeId);
  const source = lowerer.shapes.get(actual.shapeId);
  if (
    !target ||
    !source ||
    target.fields.length ||
    source.fields.length ||
    target.tuple ||
    source.tuple ||
    !target.indexValue ||
    source.indexValue?.kind !== "union" ||
    lowerer.armTag(source.indexValue.unionId, UNDEFINED_T) < 0 ||
    !typeEquals(lowerer.stripUndefinedArm(source.indexValue), target.indexValue)
  )
    return declared;
  return actual;
}

/** Whether a lowered initializer is the checked-dynamic `Promise.<static>.call(C, …)`
 * call (lower-calls.ts, JavaScript sources only). Its result is whatever `C`
 * constructed, so a binding the checker typed `Promise<T>` holds it as dyn. */
function isJsPromiseStaticCall(value: IrExpr): boolean {
  // Surplus arguments evaluate as statements before the call, so the
  // initializer is a sequence expression whose result is the call.
  let result = value;
  while (result.kind === "seqExpr") result = result.result;
  return result.kind === "libCall" && result.fn === "promise.genericStatic";
}

/** The destination a fresh literal should build at when the declaration's
 * slot supplies one and the checker's contextual type names a wider layout
 * (an assertion or a satisfies target): the union slot whose arm the
 * literal's written keys name, or the declared array layout. Undefined when
 * the literal is not that shape or the contextual type already is the slot,
 * so every other initializer keeps its current path. */
function freshLiteralSlotTarget(
  lowerer: Lowerer,
  node: ts.Expression,
  slot: IrType | undefined,
): IrType | undefined {
  if (slot === undefined) return undefined;
  let literal: ts.Expression = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(literal) ||
      ts.isNonNullExpression(literal) ||
      ts.isSatisfiesExpression(literal) ||
      ts.isAsExpression(literal) ||
      ts.isTypeAssertion(literal)
    )
      literal = literal.expression;
    else break;
  }
  if (ts.isObjectLiteralExpression(literal) && slot.kind === "union") {
    const def = lowerer.unions.get(slot.unionId);
    const arm = def ? writtenKeysArm(lowerer, def, literalWrittenKeys(lowerer, literal)) : null;
    return arm ? slot : undefined;
  }
  if (ts.isArrayLiteralExpression(literal) && slot.kind === "array") {
    // Only a target the source names (an annotation, an assertion or a
    // satisfies clause) can be wider than the literal's own layout. A binding
    // the checker inferred from this literal has no contextual type, and its
    // slot is the checker's reading of the same values: it can be narrower
    // than they lower to (a missing array element reads undefined while it is
    // typed as the element), so the literal keeps building its own layout.
    const contextual = lowerer.checker.getContextualType(literal);
    if (contextual === undefined) return undefined;
    const mapped = lowerer.mapTypeOf(contextual);
    return mapped && typeEquals(mapped, slot) ? undefined : slot;
  }
  return undefined;
}

function lowerVariableInitializer(
  lowerer: Lowerer,
  node: ts.Expression,
  expected?: IrType,
  slot?: IrType,
): IrExpr {
  let value = node;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertion(value) ||
    ts.isSatisfiesExpression(value)
  ) {
    value = value.expression;
  }
  // An explicit destination supplies the layout for fresh construction,
  // including either arm of a conditional. Existing values still pass
  // through the normal conversion and alias-preservation rules.
  if (!ts.isObjectLiteralExpression(value)) {
    // Empty Map/Set construction can use its destination, but class
    // instances must retain their nominal layout for generic dispatch.
    const empty = expected ? lowerer.emptyCollectionFor(node, expected) : null;
    if (empty) return lowerer.coerceInto(node, empty, expected!);
    // A function literal takes the signature of the binding it initializes
    // (`slot`: the binding's type where that is known before the
    // initializer lowers), so the binding holds it without an adapter.
    return ts.isArrayLiteralExpression(value) || ts.isConditionalExpression(value)
      ? lowerer.lowerExprExpecting(node, expected ?? freshLiteralSlotTarget(lowerer, node, slot))
      : lowerer.lowerAtSlot(node, slot);
  }

  // An untyped binding whose literal the checker has proven against one
  // closed record type (`const held: unknown = {…} satisfies T`): the value
  // is built in that type's layout and stored boxed, so a read back at that
  // type takes the object itself (lowerer.contextualRecordLayout).
  if (expected?.kind === "dyn" || (expected === undefined && slot?.kind === "dyn")) {
    const declared = lowerer.contextualRecordLayout(value);
    if (declared) return lowerer.coerceInto(node, lowerer.lowerObjectLiteral(value, declared), DYN);
  }

  if (expected?.kind === "dyn") {
    // The dynamic object of a checked-identity view holds its array and
    // object members at their declared types (view-literals.ts).
    const contextual = isJsSourceFile(ts.getSourceFileOfNode(value))
      ? undefined
      : lowerer.checker.getContextualType(value);
    const view = contextual !== undefined && viewTargetOf(lowerer, contextual) !== null;
    return lowerDynObjectLiteral(lowerer, value, undefined, false, view);
  }

  const previous = new Map<ts.Expression, IrExpr | undefined>();
  for (const property of value.properties.nodes) {
    if (!ts.isPropertyAssignment(property) || !ts.isComputedPropertyName(property.name)) continue;
    const keyNode = property.name.expression;
    const optional =
      lowerer.runtimeOptionalIdentifierValue(keyNode)?.value ?? lowerAbsenceProbe(lowerer, keyNode);
    if (!optional || lowerer.runtimeOptionalWidening(optional.type, STRING) === null) continue;
    previous.set(keyNode, lowerer.chainRecvByNode.get(keyNode));
    lowerer.chainRecvByNode.set(keyNode, lowerer.ensureString(optional, keyNode));
  }
  try {
    return lowerer.lowerExprExpecting(
      node,
      expected ?? freshLiteralSlotTarget(lowerer, node, slot),
    );
  } finally {
    for (const [keyNode, prior] of previous) {
      if (prior) lowerer.chainRecvByNode.set(keyNode, prior);
      else lowerer.chainRecvByNode.delete(keyNode);
    }
  }
}

/** A JS object literal that leaves out a required field of the binding's
 * inferred record: tsc types `var p = {}; p.id = id;` by the members later
 * assignments add, so the object only gains them after its initializer, and
 * until then it is not a value of that record. Keep it a checked-dynamic
 * object, as an object that gains keys outside the record is. */
function jsObjectLiteralFilledLater(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  type: IrType & { kind: "record" },
): boolean {
  if (decl.type || !decl.initializer || !isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  let initializer = decl.initializer;
  while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
  if (!ts.isObjectLiteralExpression(initializer) || hasJsTypeAnnotation(decl)) return false;
  const shape = lowerer.shapes.get(type.shapeId);
  if (!shape || shape.tuple) return false;
  const given = new Set<string>();
  for (const property of initializer.properties.nodes) {
    if (ts.isSpreadAssignment(property)) return false;
    const name = property.name;
    if (name === undefined) return false;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
      given.add(name.text);
    else return false;
  }
  // A field whose type holds undefined reads as it would before the write.
  const holdsUndefined = (t: IrType): boolean =>
    t.kind === "dyn" ||
    t.kind === "undefinedT" ||
    (t.kind === "union" && lowerer.armTag(t.unionId, UNDEFINED_T) >= 0);
  return shape.fields.some(
    (field) => !given.has(field.name) && !field.name.startsWith("%") && !holdsUndefined(field.type),
  );
}

/** A JS object literal's inferred fields do not close its later storage.
 * Keep the original native object when writes add keys or delete fields;
 * converting it to a fixed record would discard that behavior. */
function jsObjectBindingExpands(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  type: IrType & { kind: "record" },
): boolean {
  if (
    decl.type ||
    !decl.initializer ||
    !ts.isIdentifier(decl.name) ||
    !isJsSourceFile(ts.getSourceFileOfNode(decl))
  )
    return false;
  let initializer = decl.initializer;
  while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
  if (!ts.isObjectLiteralExpression(initializer) && !ts.isCallExpression(initializer)) return false;
  if (hasJsTypeAnnotation(decl)) return false;
  // A generic clone retains its declared T contract. Its instantiated
  // record is also the factory's return/capture layout; it is not an
  // anonymous JavaScript object whose fields came only from inference.
  if (lowerer.typeParamResolver(lowerer.typeOf(decl.name)) !== null) return false;
  const symbol = lowerer.resolveValueSymbol(decl.name);
  const shape = lowerer.shapes.get(type.shapeId);
  if (!symbol || !shape) return false;
  const names = new Set(shape.fields.map((field) => field.name));
  let scope: ts.Node = decl;
  while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  // The scope's alias edges (`const b = a` makes `b` an alias of `a`), read
  // in one pass, then followed from `symbol`: a chain of aliases costs one
  // walk of the scope, not one per alias it adds.
  const annotated = jsTypeAnnotationMemo();
  const edges = new Map<ts.Symbol, ts.Symbol[]>();
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      !node.type &&
      !annotated(node)
    ) {
      const source = withoutParentheses(node.initializer);
      const sourceSymbol = ts.isIdentifier(source) ? lowerer.resolveValueSymbol(source) : undefined;
      const alias = lowerer.resolveValueSymbol(node.name);
      if (sourceSymbol && alias) {
        const targets = edges.get(sourceSymbol);
        if (targets) targets.push(alias);
        else edges.set(sourceSymbol, [alias]);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(scope);
  const aliases = new Set([symbol]);
  const pending = [symbol];
  for (let index = 0; index < pending.length; index++)
    for (const alias of edges.get(pending[index]!) ?? [])
      if (!aliases.has(alias)) {
        aliases.add(alias);
        pending.push(alias);
      }
  let expands = false;
  const property = (node: ts.Node): string | null | undefined => {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node))
      return undefined;
    const receiver = withoutParentheses(node.expression);
    const receiverSymbol = ts.isIdentifier(receiver)
      ? lowerer.resolveValueSymbol(receiver)
      : undefined;
    if (!receiverSymbol || !aliases.has(receiverSymbol)) return undefined;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    return ts.isStringLiteral(node.argumentExpression) ||
      ts.isNumericLiteral(node.argumentExpression)
      ? node.argumentExpression.text
      : null;
  };
  const visit = (node: ts.Node): void => {
    if (expands) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const name = property(node.left);
      if (name === null || (name !== undefined && !names.has(name))) expands = true;
      // `state = { _tag: "Done", right }` stores an object with properties
      // the initializer's shape lacks; later reads of them must see them.
      const target = withoutParentheses(node.left);
      const value = withoutParentheses(node.right);
      const targetSymbol = ts.isIdentifier(target) ? lowerer.resolveValueSymbol(target) : undefined;
      if (
        targetSymbol &&
        aliases.has(targetSymbol) &&
        ts.isObjectLiteralExpression(value) &&
        value.properties.nodes.some(
          (field) =>
            !(ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) ||
            !(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)) ||
            !names.has(field.name.text),
        )
      )
        expands = true;
    }
    if (ts.isDeleteExpression(node) && property(node.expression) !== undefined) expands = true;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "setPrototypeOf" &&
      lowerer.isStdlibGlobal(node.expression.expression, "Object")
    ) {
      const target = node.arguments.nodes[0];
      const sym =
        target && ts.isIdentifier(target) ? lowerer.resolveValueSymbol(target) : undefined;
      if (sym && aliases.has(sym)) expands = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return expands;
}

/** The source text that leads a declarator in its statement: everything
 * before the statement for the first declarator, and from the previous
 * declarator's end for the others. The checker applies a statement-level
 * JSDoc to the first declarator alone, so a later declarator's own tag is
 * the only one that speaks for it. */
function declaratorLeadingText(decl: ts.VariableDeclaration): string | null {
  const list = decl.parent;
  if (list === undefined || !ts.isVariableDeclarationList(list)) return null;
  const statement = list.parent;
  if (statement === undefined) return null;
  const declarations = list.declarations.nodes;
  const index = declarations.indexOf(decl);
  const from = index > 0 ? declarations[index - 1]!.end : statement.pos;
  return ts.getSourceFileOfNode(decl).text.slice(from, ts.tokenStartOfNode(decl));
}

export function hasJsTypeAnnotation(decl: ts.VariableDeclaration): boolean {
  const list = decl.parent;
  const statement = list?.parent;
  if (!statement) return false;
  if (!ts.isVariableDeclarationList(list))
    return ts.sourceTextRangeMatches(
      ts.getSourceFileOfNode(decl),
      statement.pos,
      ts.tokenStartOfNode(decl),
      /@type\b/,
      ts.LEADING_SPAN,
    );
  return jsTypeAnnotatedDeclarators(list, decl).at(-1) ?? false;
}

/** hasJsTypeAnnotation for each declarator of `list` in order, up to and
 * including `last` (all of them without it), in one pass over the list's
 * text: the text that leads up to a declarator is the text that leads up to
 * the one before it, that declarator, and what follows it, so each stretch
 * is read once. An earlier declarator's cast of `void <literal>` (the
 * spelling the file-system shadow serves for `var v = void 0`,
 * js-void-initializers.ts) types that initializer: its comment is not an
 * annotation of the declarators after it, so the text read starts again
 * after it, but an annotation before it still speaks for every later one. */
export function jsTypeAnnotatedDeclarators(
  list: ts.VariableDeclarationList,
  last?: ts.VariableDeclaration,
): boolean[] {
  const answers: boolean[] = [];
  const statement = list.parent;
  if (!statement) return answers;
  const source = ts.getSourceFileOfNode(list);
  // `from` is where the text not read yet starts: the end of a token (the
  // statement's `pos` or a void cast's end) or a declarator's first token.
  let from = statement.pos;
  let span = ts.LEADING_SPAN;
  // An `@type` since the start or the last void cast: it annotates the
  // declarators until the next void cast...
  let seen = false;
  // ...and one before a void cast annotates every declarator after it.
  let sticky = false;
  for (const decl of list.declarations.nodes) {
    if (!sticky && !seen) {
      const start = ts.tokenStartOfNode(decl);
      seen = ts.sourceTextRangeMatches(source, from, start, /@type\b/, span);
      from = start;
      span = ts.UP_TO_TOKEN_SPAN;
    }
    answers.push(sticky || seen);
    if (decl === last) break;
    if (!sticky && isVoidLiteralCast(decl.initializer)) {
      sticky = seen;
      seen = false;
      from = decl.end;
      span = ts.LEADING_SPAN;
    }
  }
  return answers;
}

/** hasJsTypeAnnotation through a memo kept for one analysis: the first
 * question about a declarator of a list answers every declarator of that
 * list in one pass (jsTypeAnnotatedDeclarators), so a walk that asks about
 * many declarators of one long list reads its text once instead of once per
 * declarator. Keep the memo no longer than the analysis that made it. */
export function jsTypeAnnotationMemo(
  onListRead?: (declarators: number) => void,
): (decl: ts.VariableDeclaration) => boolean {
  const answers = new Map<ts.Node, boolean>();
  return (decl) => {
    let answer = answers.get(decl);
    if (answer !== undefined) return answer;
    const list = decl.parent;
    if (list !== undefined && ts.isVariableDeclarationList(list)) {
      const listAnswers = jsTypeAnnotatedDeclarators(list);
      const declarations = list.declarations.nodes;
      for (let index = 0; index < declarations.length; index++)
        answers.set(declarations[index]!, listAnswers[index] ?? false);
      onListRead?.(declarations.length);
    }
    answer = answers.get(decl) ?? hasJsTypeAnnotation(decl);
    answers.set(decl, answer);
    return answer;
  };
}

/** Whether shape inference typed the declaration (an `@type` tag in a
 * comment the overlay wrote): the analysis proved the value never reaches
 * code it does not model, so the typed representation keeps its identity. */
export function hasShapeOverlayType(decl: ts.VariableDeclaration): boolean {
  const text = declaratorLeadingText(decl);
  return text !== null && /\/\*\*[^*]*@type\b[^*]*@scriptcShape\b/.test(text);
}

/** The `for (x of <source>)` head sources each owner writes into a name,
 * collected by the same single walk as jsBindingWrites (a pure index over
 * the source, so it needs no unit-journal entry). */
const jsForOfHeadSources = new WeakMap<
  ts.Node,
  Map<string, { target: ts.Identifier; source: ts.Expression }[]>
>();

/** The assignments to a declaration's binding in its function (or file),
 * `=` and compound alike. Null when the name has no symbol. */
function jsBindingWrites(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  name: ts.Identifier,
): ts.BinaryExpression[] | null {
  const symbol = lowerer.resolveValueSymbol(name);
  if (!symbol) return null;
  let owner: ts.Node = decl;
  while (owner.parent && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
  let writes = lowerer.jsBindingWritesByOwner.get(owner);
  if (!writes) {
    const indexed = new Map<string, ts.BinaryExpression[]>();
    const loopHeads = new Map<string, { target: ts.Identifier; source: ts.Expression }[]>();
    ts.walkPreorder(owner, (node) => {
      if (ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer)) {
        let target: ts.Node = node.initializer;
        while (ts.isParenthesizedExpression(target)) target = target.expression;
        if (ts.isIdentifier(target)) {
          const entry = { target, source: node.expression };
          const entries = loopHeads.get(target.text);
          if (entries) entries.push(entry);
          else loopHeads.set(target.text, [entry]);
        }
        return;
      }
      if (
        !ts.isBinaryExpression(node) ||
        node.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
        node.operatorToken.kind > ts.SyntaxKind.LastAssignment ||
        !ts.isIdentifier(node.left)
      )
        return;
      const entries = indexed.get(node.left.text);
      if (entries) entries.push(node);
      else indexed.set(node.left.text, [node]);
    });
    writes = indexed;
    lowerer.jsBindingWritesByOwner.set(owner, writes);
    jsForOfHeadSources.set(owner, loopHeads);
  }
  return (writes.get(name.text) ?? []).filter(
    (node) => lowerer.resolveValueSymbol(node.left as ts.Identifier) === symbol,
  );
}

/** Whether an UNTYPED `for (x of …)` head without a declaration writes
 * elements of an untyped iterable into `x` (the analyseJsWidenedBindings
 * rule): those writes store whatever the iterable answered, so a binding
 * they reach has no static type to convert back to. */
function jsBindingForOfHeadIsOpen(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  name: ts.Identifier,
): boolean {
  const symbol = lowerer.resolveValueSymbol(name);
  if (!symbol) return false;
  let owner: ts.Node = decl;
  while (owner.parent && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
  return (jsForOfHeadSources.get(owner)?.get(name.text) ?? []).some(({ target, source }) => {
    if (lowerer.resolveValueSymbol(target) !== symbol) return false;
    const type = lowerer.typeOf(ts.isParenthesizedExpression(source) ? source.expression : source);
    return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  });
}

/** Whether a JavaScript binding always holds a string: the checker types it
 * as one, and every write appends to it (`result += part`), which yields a
 * string whatever the part is. */
export function jsBindingAppendsOnly(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(decl.name)) return false;
  if (lowerer.mapTypeOf(lowerer.typeOf(decl.name))?.kind !== "string") return false;
  const writes = jsBindingWrites(lowerer, decl, decl.name);
  return (
    writes !== null &&
    writes.every((node) => node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
  );
}

/** Inferred JS scalar initializers do not constrain later writes through
 * an any-valued callback. Keep those bindings open, including captured writes. */
export function jsBindingHasOpenWrites(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(decl)) ||
    decl.type ||
    hasJsTypeAnnotation(decl) ||
    !ts.isIdentifier(decl.name)
  )
    return false;
  const candidates = jsBindingWrites(lowerer, decl, decl.name);
  if (candidates === null) return false;
  // A `for (x of u.list)` head without a declaration is a write too, which
  // the assignment scan above does not see.
  if (jsBindingForOfHeadIsOpen(lowerer, decl, decl.name)) return true;
  if (
    candidates.some(
      (node) =>
        (lowerer.typeOf(node.right).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0,
    )
  )
    return true;
  // A `+=` of a string, or of a value that may be one, turns a number or
  // boolean binding into a string (`n += "px"`); the checker keeps the
  // declared type.
  const mayBeString = (type: ts.Type): boolean =>
    type.flags & ts.TypeFlags.Union
      ? constituentTypes(type).some(mayBeString)
      : (type.flags & ts.TypeFlags.StringLike) !== 0;
  if (
    candidates.some(
      (node) =>
        node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
        mayBeString(lowerer.typeOf(node.right)),
    )
  ) {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
    if (declared?.kind === "f64" || declared?.kind === "bool") return true;
  }
  // A write that can store null or undefined into a binding the checker
  // types as a primitive (`offset = match[3] || null`): JavaScript files
  // are checked without strict null checks, so the declared type does not
  // admit them.
  // The declared type is mapped only when such a write exists.
  if (
    candidates.some(
      (node) => node.operatorToken.kind === ts.SyntaxKind.EqualsToken && mayBeNullish(node.right),
    )
  ) {
    const primitive = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
    if (primitive?.kind === "string" || primitive?.kind === "f64" || primitive?.kind === "bool")
      return true;
  }
  // A plain JavaScript write of a value the declared type cannot hold (the
  // checker does not report it): buffer-crc32 replaces its number[] table
  // with `new Int32Array(table)`. Only a different representation counts;
  // writes that coerce into the declared type keep it.
  // A write whose checker type is the declaration's own maps to the same
  // representation; the declared type is mapped only for the others.
  const declaredType = lowerer.typeOf(decl.name);
  const differing = candidates.filter(
    (node) =>
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      lowerer.typeOf(node.right) !== declaredType,
  );
  if (differing.length === 0) return false;
  const declared = lowerer.mapTypeOf(declaredType);
  if (declared === null || declared.kind === "dyn" || declared.kind === "union") return false;
  return differing.some((node) => {
    const written = lowerer.mapTypeOf(lowerer.typeOf(node.right));
    // A union a primitive binding cannot hold (`x = c ? 1 : "a"` into
    // `var x = 0`).
    if (
      written?.kind === "union" &&
      (declared.kind === "f64" || declared.kind === "bool" || declared.kind === "string")
    )
      return true;
    return (
      written !== null &&
      written.kind !== "dyn" &&
      written.kind !== "union" &&
      !isUnitType(written) &&
      lowerer.dynConvertible(written) &&
      lowerer.dynConvertible(declared) &&
      !typeEquals(written, declared) &&
      (written.kind !== declared.kind || written.kind === "bytes")
    );
  });
}

/** Whether `node` can evaluate to null or undefined by its form: the
 * literals, `void`, and conditional or logical expressions with such an
 * operand in result position. */
function mayBeNullish(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (node.kind === ts.SyntaxKind.NullKeyword || ts.isVoidExpression(node)) return true;
  if (ts.isIdentifier(node)) return node.text === "undefined";
  if (ts.isConditionalExpression(node))
    return mayBeNullish(node.whenTrue) || mayBeNullish(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken ||
      op === ts.SyntaxKind.AmpersandAmpersandToken
    )
      return (
        mayBeNullish(node.right) ||
        (op === ts.SyntaxKind.AmpersandAmpersandToken && mayBeNullish(node.left))
      );
    if (op === ts.SyntaxKind.CommaToken) return mayBeNullish(node.right);
  }
  return false;
}

function immediatelyGuardedAbsenceProbe(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  const guard = immediateAbsenceGuard(lowerer, decl);
  // `if (!x)`: the falsy test sees a missing value.
  if (guard === "falsy") return true;
  // `if (x === undefined)` and its spellings compare the binding with the
  // missing value itself, so the read must be able to produce it. Only
  // index-signature record reads take this form: array reads already
  // carry their undefined arm, and their ordinary lowering keeps its
  // bounds proofs.
  return guard === "compare" && isIndexSignatureRecordRead(lowerer, decl);
}

/** A file-scope or block-scope `let e = map[k]` over an index-signature
 * record whose next statement guards `e` for absence (`if (e ===
 * undefined)`, `if (!e)`, ...): the get-or-create idiom. Its read keeps the
 * missing key as undefined even without noUncheckedIndexedAccess. */
export function isGuardedRecordRead(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  return immediateAbsenceGuard(lowerer, decl) !== null && isIndexSignatureRecordRead(lowerer, decl);
}

function isIndexSignatureRecordRead(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!decl.initializer) return false;
  let init = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isElementAccessExpression(init)) return false;
  // Under noUncheckedIndexedAccess the checker already spells the missing
  // arm, and the ordinary read carries it.
  const read = lowerer.typeOf(init);
  if (
    (read.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
    (read.isUnionType() &&
      ts.constituentTypes(read).some((t) => (t.flags & ts.TypeFlags.Undefined) !== 0))
  )
    return false;
  const receiver = lowerer.mapTypeOf(lowerer.typeOf(init.expression));
  const shape = receiver?.kind === "record" ? lowerer.shapes.get(receiver.shapeId) : undefined;
  return !!shape && !shape.tuple && !!shape.indexValue && shape.indexValue.kind !== "dyn";
}

/** How the statement right after an unannotated declaration tests the
 * declared binding for absence: `if (!x)` ("falsy"), or a comparison with
 * the missing value — `x === undefined`, `x == null`, `x !== void 0`,
 * `typeof x === "undefined"` and their mirrored and negated spellings
 * ("compare"). Null for anything else. */
function immediateAbsenceGuard(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): "falsy" | "compare" | null {
  if (decl.type || !ts.isIdentifier(decl.name) || !decl.initializer) return null;
  const statement = decl.parent?.parent;
  if (!statement || !ts.isVariableStatement(statement)) return null;
  const container = statement.parent;
  const statements =
    ts.isBlock(container) || ts.isSourceFile(container) ? container.statements.nodes : null;
  if (!statements) return null;
  const index = statements.indexOf(statement);
  const next = index >= 0 ? statements[index + 1] : undefined;
  if (!next || !ts.isIfStatement(next)) return null;
  const binding = lowerer.resolveValueSymbol(decl.name);
  const isBinding = (node: ts.Expression): boolean => {
    const operand = withoutParentheses(node);
    return ts.isIdentifier(operand) && lowerer.resolveValueSymbol(operand) === binding;
  };
  const condition = withoutParentheses(next.expression);
  if (ts.isPrefixUnaryExpression(condition))
    return condition.operator === ts.SyntaxKind.ExclamationToken && isBinding(condition.operand)
      ? "falsy"
      : null;
  if (!ts.isBinaryExpression(condition)) return null;
  const op = condition.operatorToken.kind;
  const strict =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  const loose =
    op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!strict && !loose) return null;
  const isUndefined = (node: ts.Expression): boolean => {
    const operand = withoutParentheses(node);
    if (ts.isVoidExpression(operand)) return true;
    return (
      ts.isIdentifier(operand) &&
      operand.text === "undefined" &&
      (lowerer.typeOf(operand).flags & ts.TypeFlags.Undefined) !== 0
    );
  };
  const isNull = (node: ts.Expression): boolean =>
    withoutParentheses(node).kind === ts.SyntaxKind.NullKeyword;
  const missing = (node: ts.Expression): boolean => isUndefined(node) || (loose && isNull(node));
  const isTypeofBinding = (node: ts.Expression): boolean => {
    const operand = withoutParentheses(node);
    return ts.isTypeOfExpression(operand) && isBinding(operand.expression);
  };
  const isUndefinedTag = (node: ts.Expression): boolean => {
    const operand = withoutParentheses(node);
    return ts.isStringLiteralLike(operand) && operand.text === "undefined";
  };
  const { left, right } = condition;
  return (isBinding(left) && missing(right)) ||
    (missing(left) && isBinding(right)) ||
    (isTypeofBinding(left) && isUndefinedTag(right)) ||
    (isUndefinedTag(left) && isTypeofBinding(right))
    ? "compare"
    : null;
}

function falsyExitRuntimeOptionalLocals(lowerer: Lowerer, stmt: ts.IfStatement): IrLocal[] {
  if (stmt.elseStatement) return [];
  let tail = stmt.thenStatement;
  while (ts.isBlock(tail)) {
    const last = tail.statements.nodes[tail.statements.nodes.length - 1];
    if (!last) return [];
    tail = last;
  }
  const exits =
    ts.isReturnStatement(tail) ||
    ts.isThrowStatement(tail) ||
    ts.isContinueStatement(tail) ||
    ts.isBreakStatement(tail);
  return exits ? runtimeOptionalGuardIds(lowerer, stmt.expression, false) : [];
}

/** JS-exact switch (see docs/ir.md): one shared lexical scope for all case
 * bodies, lazy source-order test evaluation, fall-through. tsc has already
 * checked case-test comparability (TS2678) — the kind check below is the
 * backstop for cases tsc lets through (e.g. `unknown as` casts). */
export function lowerSwitch(lowerer: Lowerer, stmt: ts.SwitchStatement): IrStmt {
  // Consume labels before a nested statement can claim them. All switch
  // forms keep their own break target, including union comparisons.
  const labels = lowerer.takeLabels();
  const disc = lowerer.lowerExpr(stmt.expression);
  return withRuntimeOptionalNarrowed(
    lowerer,
    runtimeOptionalGuardIds(lowerer, stmt.expression, null),
    () => {
      const dk = disc.type.kind;
      if (dk === "dyn") return lowerDynSwitch(lowerer, stmt, disc, labels);
      // A unit-typed discriminant (`switch (null)`, `switch (undefined)`):
      // the IR has no standalone unit value, so the snapshot local cannot
      // hold it. The checked-dynamic form of the same value can, and the
      // dynamic switch compares every case test with Node's strict
      // equality (unit tests by kind, the rest through dynScalarEq).
      if (isUnitType(disc.type))
        return lowerDynSwitch(lowerer, stmt, lowerer.coerceToExpected(disc, DYN), labels);
      if (dk === "union") return lowerUnionSwitch(lowerer, stmt, disc, labels);
      // Objects, arrays, functions and other references match their cases
      // with ===, which compares them by identity. In JavaScript, a case
      // test of another type (a namespace enum member read through an
      // untyped object) compares with === too.
      const mixedJsCases =
        isJsSourceFile(ts.getSourceFileOfNode(stmt)) &&
        stmt.caseBlock.clauses.nodes.some(
          (clause) =>
            ts.isCaseClause(clause) &&
            tryLowerExpression(lowerer, clause.expression)?.type.kind !== dk,
        );
      if ((dk !== "f64" && dk !== "string" && dk !== "bool") || mixedJsCases)
        return lowerBranchSwitch(lowerer, stmt, disc, labels, (stableDisc, test, expression) =>
          lowerStrictEquality(
            lowerer,
            expression,
            stmt.expression,
            expression,
            stableDisc,
            test,
            false,
            locOf(expression),
          ),
        );
      // The whole case-body sequence is ONE lexical scope in JS: a bare `let`
      // in one case is visible in later cases.
      lowerer.scopes.push(new Map());
      try {
        const cases: { test: IrExpr | null; body: IrStmt[] }[] = [];
        for (const clause of stmt.caseBlock.clauses.nodes) {
          let test: IrExpr | null = null;
          if (ts.isCaseClause(clause)) {
            test = lowerer.lowerExpr(clause.expression);
            if (test.type.kind !== dk) {
              lowerer.unsupported(
                "SC1090",
                clause.expression,
                "switch case tests of a different type than the discriminant",
              );
            }
          }
          cases.push({
            test,
            body: lowerer.inCtl(
              "switch",
              () =>
                withRuntimeOptionalScope(lowerer, () =>
                  lowerer.lowerStmts(clause.statements.nodes),
                ),
              labels,
            ),
          });
        }
        return { kind: "switch", disc, cases, ...(labels && { labels }), loc: locOf(stmt) };
      } finally {
        lowerer.scopes.pop();
      }
    },
  );
}

/** Compare a union discriminant through a boolean switch. The native switch
 * already implements lazy case tests, shared scope, fallthrough and jumps;
 * keeping that control-flow node avoids rebinding an early break to a loop. */
function lowerUnionSwitch(
  lowerer: Lowerer,
  stmt: ts.SwitchStatement,
  disc: IrExpr,
  labels: string[] | undefined,
): IrStmt {
  if (disc.type.kind !== "union") throw new InternalCompilerError("lowerer bug: non-union disc");
  const unionType = disc.type;
  if (!lowerer.eqComparableUnion(unionType.unionId)) {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      "switch on a union whose arms do not have static equality",
    );
  }
  return lowerBranchSwitch(lowerer, stmt, disc, labels, (stableDisc, test, expression) => {
    const unitTest =
      test.kind === "unitLit"
        ? lowerer.lowerUnitComparison(stableDisc, test, false, locOf(expression))
        : null;
    return (
      unitTest ?? {
        kind: "unionEq",
        unionId: unionType.unionId,
        negated: false,
        sameValue: false,
        left: stableDisc,
        right: lowerer.coerceInto(expression, test, unionType),
        type: BOOL,
        loc: locOf(expression),
      }
    );
  });
}

/** A checked-dynamic switch whose tests have native strict-equality
 * answers. Scalar tests use dynScalarEq; null/undefined use dyn kind tests.
 * Other case values retain the existing unknown-switch fence. */
function lowerDynSwitch(
  lowerer: Lowerer,
  stmt: ts.SwitchStatement,
  disc: IrExpr,
  labels: string[] | undefined,
): IrStmt {
  return lowerBranchSwitch(lowerer, stmt, disc, labels, (stableDisc, test, expression) => {
    if (test.kind === "unitLit") {
      return {
        kind: "dynTest",
        test: test.unit,
        value: stableDisc,
        type: BOOL,
        loc: locOf(expression),
      };
    }
    if (!lowerer.dynConvertible(test.type)) {
      lowerer.unsupported(
        "SC1100",
        expression,
        "switch case values that cannot compare strictly with 'unknown'",
      );
    }
    // A string, number or boolean test compares with the discriminant's
    // payload in place, as `value === "literal"` does: boxing the test
    // allocated a dyn for every case the switch passed through.
    const scalar = test.type.kind;
    if (scalar === "string" || scalar === "f64" || scalar === "bool") {
      return {
        kind: "dynScalarEq",
        left: stableDisc,
        right: test,
        type: BOOL,
        loc: locOf(expression),
      };
    }
    return {
      kind: "dynScalarEq",
      left: stableDisc,
      right: lowerer.coerceInto(expression, test, DYN),
      type: BOOL,
      loc: locOf(expression),
    };
  });
}

function lowerBranchSwitch(
  lowerer: Lowerer,
  stmt: ts.SwitchStatement,
  disc: IrExpr,
  labels: string[] | undefined,
  compare: (disc: IrExpr, test: IrExpr, expression: ts.Expression) => IrExpr,
): IrStmt {
  const loc = locOf(stmt);
  // Even a plain variable must be snapshotted: a case expression can write
  // it before the next comparison, without changing the switch value.
  const temp = lowerer.declareHiddenLocal("%switch", disc.type);
  const stableDisc = varRef(temp.id, disc.type, loc);
  // Calls/assignments in a case test may mutate a captured discriminant
  // binding. The checker still narrows that binding as if it were the
  // snapshot. Keep the original tagged value in those case bodies.
  const effectful = stmt.caseBlock.clauses.nodes.some(
    (clause) =>
      ts.isCaseClause(clause) &&
      !ts.isStringLiteral(clause.expression) &&
      !ts.isNumericLiteral(clause.expression) &&
      !ts.isIdentifier(clause.expression) &&
      clause.expression.kind !== ts.SyntaxKind.NullKeyword &&
      clause.expression.kind !== ts.SyntaxKind.TrueKeyword &&
      clause.expression.kind !== ts.SyntaxKind.FalseKeyword,
  );
  let binding = stmt.expression;
  while (ts.isParenthesizedExpression(binding)) binding = binding.expression;
  const symbol =
    effectful && ts.isIdentifier(binding) ? lowerer.resolveValueSymbol(binding) : undefined;
  const alreadyUnstable = symbol != null && lowerer.unstableSwitchBindings.has(symbol);
  if (symbol) lowerer.unstableSwitchBindings.add(symbol);
  lowerer.scopes.push(new Map());
  try {
    const cases = stmt.caseBlock.clauses.nodes.map((clause) => ({
      test: ts.isCaseClause(clause)
        ? compare(stableDisc, lowerer.lowerExpr(clause.expression), clause.expression)
        : null,
      body: lowerer.inCtl(
        "switch",
        () => withRuntimeOptionalScope(lowerer, () => lowerer.lowerStmts(clause.statements.nodes)),
        labels,
      ),
    }));
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: temp.id, init: disc, loc },
        {
          kind: "switch",
          disc: { kind: "boolLit", value: true, type: BOOL, loc },
          cases,
          ...(labels && { labels }),
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
    if (symbol && !alreadyUnstable) lowerer.unstableSwitchBindings.delete(symbol);
  }
}

/** try/catch/finally:
 * - `catch { }` (bindingless) discards the thrown value on entry.
 * - `catch (e)` binds it as a CAUGHT local — a snapshot of the exception
 *   cell, which holds a typed throw's payload as it was thrown, so the
 *   narrowing tests (`e instanceof C`, `typeof e === "string"`), the reads
 *   under them (caughtRead bridges those with caughtNarrow, verified at
 *   run time like unionNarrow) and rethrow (`throw e`) never box. Every
 *   other read converts the snapshot to the checked-dynamic value it
 *   holds, with the thrown object's identity, and is an ordinary
 *   `unknown` value from there; assignments to the binding are fenced.
 *   The `: any` / `: unknown` annotations tsc admits both lower the same
 *   way (tsc narrows either through the tests). Captures retain the
 *   snapshot beyond the catch scope.
 * - `catch ([a])` / `catch ({ p })` binds the thrown value through a
 *   destructuring pattern: the exception cell keeps its hidden CAUGHT
 *   local, and the pattern reads its checked-dynamic view
 *   (caughtToDyn), so a JS catch parameter that destructures lowers the
 *   way the same pattern does over an `any` source.
 * - `finally` runs on normal completion, exception paths, and every
 *   abrupt completion that crosses it. Return values are snapshotted
 *   before cleanup; an abrupt completion inside the finally replaces the
 *   pending one, matching JavaScript completion-record semantics.
 * Each block is its own lexical scope (the binding lives in a scope
 * WRAPPING the catch block, like the spec's catch environment). */
export function lowerTry(lowerer: Lowerer, stmt: ts.TryStatement): IrStmt {
  const tryBody = lowerer.lowerScopedBlock(stmt.tryBlock);
  // A deferred refusal in the block of a `try` that has a `catch` is the
  // program's own handler's to deal with: the build names it and the run
  // does not report it (ir/deferred-fence.ts).
  if (stmt.catchClause) markGuardedDeferredFences(tryBody);
  let catchBody: IrStmt[] | null = null;
  let catchLocalId: string | null = null;
  if (stmt.catchClause) {
    const vd = stmt.catchClause.variableDeclaration;
    if (vd && ts.isIdentifier(vd.name)) {
      lowerer.scopes.push(new Map());
      try {
        const local = lowerer.declareLocal(vd.name, vd.name.text, CAUGHT, false);
        catchLocalId = local.id;
        catchBody = lowerer.lowerScopedBlock(stmt.catchClause.block);
      } finally {
        lowerer.scopes.pop();
      }
    } else {
      lowerer.scopes.push(new Map());
      try {
        if (vd) {
          // `catch ([a])` / `catch ({ a })`: the thrown value crosses into
          // the checked-dynamic tree and the pattern binds through the same
          // per-read fences a dyn source takes — GetIterator for an array
          // pattern (positions past the end bind undefined, an iterator
          // with values left closes) and RequireObjectCoercible plus keyed
          // reads for an object pattern. The hidden CAUGHT local is the
          // exception cell every other catch path binds; the dyn conversion
          // is its identity-preserving view (caughtToDyn).
          const loc = locOf(vd);
          const local = lowerer.declareHiddenLocal("%caught", CAUGHT);
          catchLocalId = local.id;
          const tmp = lowerer.declareHiddenLocal("%destr", DYN);
          const out: IrStmt[] = [
            {
              kind: "varDecl",
              localId: tmp.id,
              init: { kind: "caughtToDyn", value: varRef(local.id, CAUGHT, loc), type: DYN, loc },
              loc,
            },
          ];
          // V8 spells the catch parameter's source '.catch' in the
          // RequireObjectCoercible TypeError ("Cannot destructure property
          // 'a' of '.catch' as it is null."), except when the first element
          // has a default: V8 reads that key first, so a nullish source
          // throws the read's TypeError, which the pattern's own first read
          // throws.
          if (ts.isObjectBindingPattern(vd.name) && !firstReadsWithDefault(vd.name))
            out.push({
              kind: "exprStmt",
              expr: {
                kind: "dynDestrCheck",
                value: varRef(tmp.id, DYN, loc),
                spelling: ".catch",
                ...firstPatternProp(lowerer, vd.name),
                type: DYN,
                loc,
              },
              loc,
            });
          lowerer.lowerBindingPattern(
            vd.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern,
            () => varRef(tmp.id, DYN, loc),
            DYN,
            true, // catch bindings are mutable
            out,
          );
          catchBody = [...out, ...lowerer.lowerScopedBlock(stmt.catchClause.block)];
        } else {
          catchBody = lowerer.lowerScopedBlock(stmt.catchClause.block);
        }
      } finally {
        lowerer.scopes.pop();
      }
    }
  }
  const loweredFinally = stmt.finallyBlock ? lowerer.lowerScopedBlock(stmt.finallyBlock) : null;
  // A constructor publishes the instance it ends with where a `return`
  // completes; its `finally` blocks run after that, and a construction in
  // one publishes its own result. Publish this constructor's instance once
  // the `finally` finishes, so the read that follows the constructor still
  // answers it (constructor-returns.ts publishConstructorResult).
  const finallyPublish =
    loweredFinally === null ? undefined : lowerer.ctx.constructorEpilogue?.("finally");
  const finallyBody =
    loweredFinally === null || finallyPublish === undefined
      ? loweredFinally
      : [...loweredFinally, ...finallyPublish];
  return {
    kind: "tryCatch",
    tryBody,
    catchBody,
    catchLocalId,
    finallyBody,
    loc: locOf(stmt),
  };
}

/** Statement-position `delete`: process.env keys → process.envUnset
 * (unsetenv), pure `Record<string, T>` keys → recordKeyDelete (the
 * overflow Map delete), declared OPTIONAL fields → the field's ABSENT
 * state (the slot reads undefined and no longer counts as an own
 * property). Everything else
 * fences with the honest reason — a required record field is a struct slot
 * with no ABSENT state, a class field is part of the instance's fixed
 * layout, and an optional `unknown`/`any` field maps to the
 * checked-dynamic slot, which has no ABSENT state yet. */
function lowerDeleteStatement(lowerer: Lowerer, expr: ts.DeleteExpression): IrStmt {
  const loc = locOf(expr);
  let target: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (!ts.isElementAccessExpression(target) && !ts.isPropertyAccessExpression(target)) {
    lowerer.unsupported("SC1090", expr, "'delete' of non-property expressions");
  }
  // Deleting a member of `Date.prototype` is a write through the read-only
  // prototype value (property-access.ts's fence).
  fenceDatePrototypeWrite(lowerer, target);
  fenceNodeModuleMutation(lowerer, target, "delete");
  if (ts.isPropertyAccessExpression(target) && target.name.text === "cause") {
    const field = lowerer.fieldTarget(target);
    if (field?.container === "errorCause") {
      return {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "error.deleteCause", args: [field.obj], type: VOID, loc },
        loc,
      };
    }
  }
  const globalKey = ts.isElementAccessExpression(target)
    ? globalSymbolKey(lowerer, target.expression, target.argumentExpression)
    : null;
  if (globalKey)
    return {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "dyn.globalSymbolDelete", args: [globalKey], type: VOID, loc },
      loc,
    };
  const lowerKey = (): IrExpr => {
    if (ts.isPropertyAccessExpression(target)) return lowerDeleteKey(lowerer, target);
    const keyNode = (target as ts.ElementAccessExpression).argumentExpression;
    return lowerer.isProcessEnv(target.expression) ||
      heldEnvValueType(lowerer, target.expression) !== null
      ? lowerEnvironmentKey(lowerer, keyNode)
      : lowerDeleteComputedKey(lowerer, keyNode);
  };
  if (
    lowerer.isProcessEnv(target.expression) ||
    heldEnvValueType(lowerer, target.expression) !== null
  ) {
    if (ts.isElementAccessExpression(target))
      refuseDefinedEnvKey(lowerer, target.argumentExpression, target);
    // A dynamic key keeps Node's delete trap semantics: a Symbol removes
    // nothing (and never converts), anything else ToStrings first.
    if (
      ts.isElementAccessExpression(target) &&
      lowerer.mapTypeOf(lowerer.typeOf(target.argumentExpression))?.kind !== "string"
    ) {
      const key = lowerer.lowerExprExpecting(target.argumentExpression, DYN);
      return {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "process.envUnsetDyn", args: [key], type: VOID, loc },
        loc,
      };
    }
    const key = lowerKey();
    refuseDefinedEnvWrite(lowerer, key, target);
    return {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "process.envUnset", args: [key], type: VOID, loc },
      loc,
    };
  }
  // `delete u.f` on a union of records that every arm declares `f` optional
  // on: dispatch over the arms and write each slot's ABSENT state (the
  // monomorphic optional-field delete). Required fields, class arms and
  // other receivers keep their own fences below.
  if (ts.isPropertyAccessExpression(target)) {
    const unionDelete = lowerUnionFieldDelete(lowerer, target);
    if (unionDelete) return unionDelete;
  }
  // A delete through a chain of type assertions addresses the operand the
  // assertions erase to (`(o as View).k` names `o`): the asserted view's
  // conversion may build a copying width record, and the delete would land
  // on that temporary. Delete in place from the operand when its own stored
  // layout holds the member as a deletable slot; a view that names a member
  // the layout does not hold has nothing to delete, so refuse by name. An
  // operand that may be nullish is narrowed to its record first.
  const erased = erasedDeletePlan(lowerer, target);
  if (erased !== null && "refuse" in erased) {
    lowerer.unsupported("SC1090", target, erased.refuse);
  }
  let obj =
    erased !== null && "operand" in erased
      ? lowerErasedDeleteOperand(lowerer, erased, target)
      : lowerer.lowerExpr(target.expression);
  // A PRIMITIVE receiver: `delete` runs ToObject on the base AFTER the key,
  // and the base's type decides the answer — null and undefined throw
  // Node's TypeError, `?.` on a nullish base short-circuits to `true`
  // without evaluating the key, and every other primitive deletes from its
  // ToObject wrapper (a String's indexes and `length` refuse the delete).
  if (isPrimitiveValueType(obj.type)) {
    return {
      kind: "exprStmt",
      expr: lowerPrimitiveBaseDelete(lowerer, expr, target, obj, VOID),
      loc,
    };
  }
  // `delete this.stack` in an Error subclass that declares a `stack`
  // accessor (quickjs-wasi's JSException): V8 gives each error an own
  // `stack` that shadows the accessor, and the delete removes it so reads
  // reach the accessor. Compiled errors keep the trace internally and
  // class dispatch already reads the accessor, so only the receiver's
  // evaluation remains.
  if (
    obj.type.kind === "object" &&
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "stack"
  ) {
    let accessor = false;
    let errorBase = false;
    for (let c = lowerer.classes.get(obj.type.className); c; c = c.base ?? undefined) {
      if (c.builtinError) {
        errorBase = true;
        break;
      }
      if (c.methods.has("get:stack")) accessor = true;
    }
    if (accessor && errorBase) return { kind: "exprStmt", expr: obj, loc };
  }
  // A stream instance's hook is an ordinary own property in Node
  // (`delete t._write`): remove it from the same stream hook state the
  // machinery reads, before the class-callback property bag below claims
  // the name, so the class's prototype hook stays the fallback.
  {
    const hookKey = constantDeleteKey(lowerer, target);
    const info = obj.type.kind === "object" ? lowerer.classes.get(obj.type.className) : undefined;
    if (
      info !== undefined &&
      hookKey !== null &&
      (hookKey === "_flush" ||
        hookKey === "_final" ||
        hookKey === "_transform" ||
        hookKey === "_write" ||
        hookKey === "_writev") &&
      !info.fields.has(hookKey) &&
      lowerer.findMethodOn(info, `get:${hookKey}`) === null &&
      streamSidesOf(lowerer, info) !== null
    ) {
      const hookDelete: IrExpr = {
        kind: "libCall",
        fn: "stream.hookDelete",
        args: [obj, strLit(hookKey, loc)],
        type: BOOL,
        loc,
      };
      // The class-view copy the define wrote (a compiler-emitted
      // subclass's, not a plain capsule's) is removed by the runtime along
      // with the hook state. A class property bag the program's
      // defineProperty wrote into is the table class reads consult, so
      // delete the entry there as well; otherwise the read still answers
      // the deleted getter's value.
      {
        const stable = isSafeToRepeat(obj)
          ? null
          : lowerer.declareHiddenLocal("%hookOwner", obj.type);
        const receiver = stable === null ? obj : varRef(stable.id, obj.type, loc);
        const body: IrStmt[] = [];
        if (stable !== null) body.push({ kind: "varDecl", localId: stable.id, init: obj, loc });
        body.push({
          kind: "exprStmt",
          expr: { ...hookDelete, args: [receiver, strLit(hookKey, loc)] },
          loc,
        });
        // A stream subclass without dynamic properties has no class
        // property table: the read-only helper answers undefined, and
        // deleting from that would throw where Node's delete of an absent
        // own property answers true. Guard the table read.
        const bag = lowerer.declareHiddenLocal("%hookBag", DYN);
        body.push({
          kind: "varDecl",
          localId: bag.id,
          init: {
            kind: "call",
            callee: classPropertiesHelper(lowerer, loc, true).name,
            args: [lowerer.coerceToExpected(receiver, DYN)],
            type: DYN,
            loc,
          },
          loc,
        });
        body.push({
          kind: "if",
          cond: {
            kind: "dynTest",
            test: "undefined",
            value: varRef(bag.id, DYN, loc),
            type: BOOL,
            loc,
          },
          then: [],
          else_: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "dyn.keyDelete",
                args: [
                  varRef(bag.id, DYN, loc),
                  strLit(hookKey, loc),
                  { kind: "boolLit", value: isStrictCode(expr), type: BOOL, loc },
                ],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          loc,
        });
        return { kind: "block", body, loc };
      }
    }
  }
  if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && obj.type.kind === "object") {
    const info = lowerer.classes.get(obj.type.className);
    const keyType = ts.isElementAccessExpression(target)
      ? lowerer.typeOf(target.argumentExpression)
      : null;
    const name = ts.isPropertyAccessExpression(target)
      ? target.name.text
      : keyType?.isStringLiteralType()
        ? keyType.value
        : null;
    if (info && name !== null && isClassCallback(lowerer, info, name)) {
      obj = {
        kind: "call",
        callee: classPropertiesHelper(lowerer, loc).name,
        args: [lowerer.coerceToExpected(obj, DYN)],
        type: DYN,
        loc,
      };
    }
  }
  if (
    obj.type.kind === "func" &&
    lowerer.dynConvertible(obj.type) &&
    (isJsSourceFile(ts.getSourceFileOfNode(expr)) || callableDeleteKey(lowerer, target))
  ) {
    obj = lowerer.coerceToExpected(obj, DYN);
  }
  // A typed handle in a program that adds properties to handles: the
  // delete removes an entry of its property table (scr_dyn_handle_props.c).
  {
    const boxed = boxedHandleDeleteReceiver(lowerer, obj);
    if (boxed) {
      const strict = { kind: "boolLit", value: isStrictCode(expr), type: BOOL, loc } as const;
      if (ts.isElementAccessExpression(target)) {
        return {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keyDeleteComputed",
            args: [boxed, lowerer.lowerExprExpecting(target.argumentExpression, DYN), strict],
            type: VOID,
            loc,
          },
          loc,
        };
      }
      return {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keyDelete",
          args: [boxed, lowerKey(), strict],
          type: VOID,
          loc,
        },
        loc,
      };
    }
  }
  if (obj.type.kind === "dyn") {
    const strict = { kind: "boolLit", value: isStrictCode(expr), type: BOOL, loc } as const;
    if (ts.isElementAccessExpression(target)) {
      const key = lowerer.lowerExprExpecting(target.argumentExpression, DYN);
      return {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keyDeleteComputed",
          args: [obj, key, strict],
          type: VOID,
          loc,
        },
        loc,
      };
    }
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keyDelete",
        args: [obj, lowerKey(), strict],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  // The constant property key of the target: dot access, a literal
  // bracket, or an element access whose key is a literal-typed binding
  // (`const key = "a"; delete r[key]`) — the same stance a keyed record
  // read/write takes (literalFieldKeys): identifier evaluation is pure, so
  // skipping it matches JavaScript.
  const constantKey = constantDeleteKey(lowerer, target);
  if (obj.type.kind === "record") {
    return lowerRecordMemberDelete(lowerer, expr, target, obj, lowerKey);
  }
  // A class field lives in the instance's fixed layout: there is no
  // per-field presence state for a delete to write, so Object.keys,
  // `in`, and JSON.stringify would keep reporting the field where Node
  // drops it. Name that reason instead of the generic receiver fence.
  if (
    obj.type.kind === "object" &&
    constantKey !== null &&
    lowerer.classes.get(obj.type.className)?.fields.has(constantKey)
  ) {
    lowerer.unsupported(
      "SC1090",
      expr,
      "'delete' of class fields (an instance's fields are its fixed layout — there is no per-field presence state, so Object.keys, 'in', and JSON.stringify would still report a deleted field; only optional record fields (`f?: T`) and Record<string, T> keys delete)",
    );
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    `'delete' on '${lowerer.fmt(obj.type)}' receivers (process.env keys, pure Record<string, T> keys, and optional record fields delete)`,
  );
}

/** True when the `var`/`let` binding `nameNode` names cannot change after
 * the top-level CommonJS export statement `exportNode` that exports it by
 * reference, so importers read the value Node copies at the export: its
 * module's top level declares it once, with an initializer that runs
 * before the export, and nothing assigns it. The initializer runs earlier
 * in the same module, or in a module the exporting module required before
 * the export (`var hljs = require('./core'); module.exports = hljs;` over
 * highlight.js's `var highlight = HLJS({}); module.exports = highlight;`). */
function unchangedAfterExport(
  lowerer: Lowerer,
  nameNode: ts.Identifier,
  exportNode: ts.Node,
): boolean {
  const topLevelDeclaration = (symbol: ts.Symbol): ts.VariableDeclaration | null => {
    const decl = symbol.declarations.length === 1 ? symbol.declarations[0]! : undefined;
    return decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      decl.initializer !== undefined &&
      ts.isVariableDeclarationList(decl.parent) &&
      ts.isVariableStatement(decl.parent.parent) &&
      ts.isSourceFile(decl.parent.parent.parent)
      ? decl
      : null;
  };
  const exportFile = ts.getSourceFileOfNode(exportNode);
  let exportStatement: ts.Node = exportNode;
  for (let parent = exportNode.parent; parent !== undefined && !ts.isSourceFile(parent);) {
    if (ts.isFunctionLike(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent))
      return false;
    exportStatement = parent;
    parent = parent.parent;
  }
  const runsBeforeExport = (decl: ts.VariableDeclaration): boolean => {
    const statement = decl.parent?.parent;
    return statement?.parent === exportFile && statement.end <= exportStatement.pos;
  };
  const sym = lowerer.resolveValueSymbol(nameNode);
  const decl = sym ? topLevelDeclaration(sym) : null;
  if (!sym || !decl) return false;
  const resolve = (ident: ts.Identifier): ts.Symbol | null => lowerer.resolveValueSymbol(ident);
  if (ts.getSourceFileOfNode(decl) === exportFile) {
    // Writes that already ran before the export statement are in the value
    // Node copies there; only a later write would change what an importer
    // reading the aliased binding sees.
    if (fileWritesBinding(sym, exportFile, resolve, exportStatement.getStart(exportFile)))
      return false;
    return runsBeforeExport(decl);
  }
  if (!bindingNeverReassigned(lowerer.bindingScope(), sym, decl)) return false;
  // A binding of another module: the exporting module's own binding
  // `nameNode` names holds that module's require, evaluated before the
  // export, and this file does not assign the binding either.
  const local = lowerer.checker.getSymbolAtLocation(nameNode);
  const localDecl = local ? topLevelDeclaration(local) : null;
  if (!localDecl || !runsBeforeExport(localDecl)) return false;
  let init: ts.Expression = localDecl.initializer!;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (
    !ts.isCallExpression(init) ||
    !ts.isIdentifier(init.expression) ||
    init.expression.text !== "require" ||
    init.arguments.nodes.length !== 1 ||
    !ts.isStringLiteralLike(init.arguments.nodes[0]!)
  )
    return false;
  return !fileWritesBinding(sym, exportFile, (ident) => lowerer.resolveValueSymbol(ident));
}

/** `fn.constructor = value` in a JavaScript source, where the checker sees
 * that the receiver is a function (a builder library replaces the name on
 * the function it returns): an own property of the function, as on any
 * object. The runtime's generic write refuses the name on a function it
 * meets only at run time, because typed code may read `constructor` of a
 * function value without consulting its property table; a JavaScript
 * source reads the name through the table (property-access.ts), so the
 * write is exact there. Null for every other assignment. */
function lowerFunctionConstructorWrite(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression,
  value: ts.Expression,
): IrExpr | null {
  if (target.questionDotToken || target.name.text !== "constructor") return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(target))) return null;
  const receiverType = lowerer.typeOf(target.expression);
  if (
    lowerer.checker.getCallSignatures(receiverType).length === 0 ||
    lowerer.checker.getConstructSignatures(receiverType).length > 0
  )
    return null;
  const receiver = lowerer.lowerExpr(target.expression);
  if (receiver.type.kind !== "dyn" && receiver.type.kind !== "func") return null;
  const stored = lowerer.coerceInto(value, lowerer.lowerExpr(value), DYN);
  if (stored.type.kind !== "dyn") return null;
  const loc = locOf(target);
  return {
    kind: "libCall",
    fn: "dyn.fnOwnSet",
    args: [
      lowerer.coerceInto(target.expression, receiver, DYN),
      { kind: "strLit", value: "constructor", type: STRING, loc: locOf(target.name) },
      stored,
    ],
    type: VOID,
    loc,
  };
}

/** A preamble write's elision: nothing for a pure `void 0`, and the `void`
 * operand's evaluation for an effectful one (its value is discarded at the
 * original statement position too). */
function cjsVoidInitElision(lowerer: Lowerer, preamble: CjsVoidInitPreamble, loc: SrcLoc): IrStmt {
  if (preamble.effect === null) return { kind: "block", body: [], loc };
  return { kind: "exprStmt", expr: lowerer.lowerExpr(preamble.effect), loc };
}

/** Whether a `void 0` preamble write's targets may be elided: every target
 * is either a static slot that cannot hold undefined (where the write would
 * otherwise trap) or a slot the module entry initializes to undefined (a
 * member some path leaves unassigned, so eliding leaves exactly Node's
 * transient value). Dynamic storage that starts as an uninitialized trap,
 * and explicitly optional storage without an entry init, keep their
 * ordinary lowering. */
function cjsVoidInitTargetsElidable(
  lowerer: Lowerer,
  targets: readonly ts.PropertyAccessExpression[],
): boolean {
  for (const target of targets) {
    const g = cjsInFileExportGlobalOf(lowerer, target);
    if (!g) return false;
    const entryInit = lowerer.varGlobalEntryInits.get(ts.getSourceFileOfNode(target))?.includes(g);
    if (entryInit === true) continue;
    if (g.type.kind === "dyn" || g.type.kind === "void") return false;
    const widened = withUnitArm(g.type, "undefinedT", lowerer.unions) ?? g.type;
    if (typeEquals(widened, g.type)) return false;
  }
  return true;
}

/** Whether `expr` is the assignment of a top-level CommonJS export
 * statement, which lowerCjsExportStatement owns (its object mirror
 * included). */
function isTopLevelCjsExportStatement(expr: ts.BinaryExpression): boolean {
  const stmt = expr.parent;
  return (
    stmt !== undefined &&
    ts.isExpressionStatement(stmt) &&
    ts.isSourceFile(stmt.parent!) &&
    cjsExportAssignmentOf(stmt)?.expr === expr
  );
}

/** A top-level CommonJS export statement (see cjsExportAssignmentOf):
 * `exports.f = <expr>` and each expression-valued property of
 * `module.exports = { ... }` assign their pre-registered export globals
 * at this statement's source position (the `export default` shape);
 * identifier/shorthand properties lower to nothing — importers resolve
 * through them to the referenced declarations (resolveValueSymbol).
 * Everything the subset doesn't model keeps a named fence. */
function lowerCjsExportStatement(
  lowerer: Lowerer,
  cjs: NonNullable<ReturnType<typeof cjsExportAssignmentOf>>,
): IrStmt {
  const loc = locOf(cjs.expr);
  // Statements Node discards (a member attached to an exports object that a
  // `module.exports =` assignment replaced) still EVALUATE their value, and
  // the write lands on the replaced object. The checker models the member as
  // a live export, so shipping its answer would diverge: evaluate the value
  // and drop the member. A partial require cycle is the one case where the
  // replaced object escaped (a cyclic importer holds it), so the write goes
  // to the module's live exports object, exactly where Node puts it.
  {
    const stmt = cjs.expr.parent;
    const discarded = ts.isExpressionStatement(stmt) ? cjsExportDiscardReason(stmt) : null;
    if (discarded !== null) {
      const sf = ts.getSourceFileOfNode(cjs.expr);
      const loc = locOf(cjs.expr);
      if (cjs.kind === "member" && isPartialCjsCycleModule(lowerer, sf)) {
        const name = ts.isIdentifier(cjs.name) ? cjs.name.text : null;
        if (name !== null) {
          const value = lowerer.lowerExpr(cjs.value);
          return {
            kind: "block",
            body: cjsPartialExportMirror(lowerer, sf, name, value, cjs.value, loc),
            loc,
          };
        }
      }
      // No one can observe the replaced object: the value's evaluation is
      // all Node's statement does.
      const valueNode = cjs.kind === "member" ? cjs.value : cjs.expr.right;
      return { kind: "exprStmt", expr: lowerer.lowerExpr(valueNode), loc };
    }
  }
  // A whole export that stands for an accessor installed as `module.exports`
  // (npm-static-cjs-exports-accessor.ts) holds the getter's value for the
  // module's first `require()`. Node runs the getter again for every later
  // one and answers each a value of its own: every requiring module keeps
  // its own (accessorRequirerSlot), and the shapes that scheme does not
  // cover are refused.
  if (cjs.kind === "table") {
    const sf = ts.getSourceFileOfNode(cjs.expr);
    if (
      npmStaticAccessorExport(sf.fileName) &&
      !accessorExportIsExact(cjsExportEvaluations(lowerer, sf))
    )
      lowerer.unsupported(
        "SC1090",
        cjs.expr,
        "an accessor installed as 'module.exports' in a module that is required where the call can run more than once, twice from one module, or both required and imported (Node runs the getter for every require() and answers each a value of its own)",
      );
  }
  const assignExport = (nameNode: ts.Node, value: ts.Expression, root?: IrGlobal): IrStmt => {
    const symbol =
      lowerer.checker.getSymbolAtLocation(nameNode) ??
      (ts.isIdentifier(nameNode) || ts.isPrivateIdentifier(nameNode)
        ? lowerer.cjsModuleExportSymbol(ts.getSourceFileOfNode(cjs.expr), nameNode.text)
        : undefined);
    const g = symbol ? lowerer.globalsBySymbol.get(symbol) : undefined;
    if (!g) {
      // Registration reported the blocker (or the name form is beyond
      // the subset); re-lower the value so its OWN diagnostic wins.
      lowerer.lowerExpr(value);
      lowerer.badType(value, lowerer.typeOf(value));
    }
    const lowered = lowerer.lowerExprExpecting(value, g.type);
    if (root?.type.kind !== "dyn" || !ts.isIdentifier(nameNode)) {
      const assign: IrStmt = { kind: "assign", localId: g.id, value: lowered, loc: locOf(value) };
      const mirrored =
        ts.isIdentifier(nameNode) &&
        isPartialCjsCycleModule(lowerer, ts.getSourceFileOfNode(cjs.expr));
      if (!mirrored) return assign;
      const mirror = (source: IrExpr): IrStmt[] =>
        cjsPartialExportMirror(
          lowerer,
          ts.getSourceFileOfNode(cjs.expr),
          nameNode.text,
          source,
          value,
          locOf(value),
        );
      // The mirror consumes the value a second time: an effectful
      // initializer runs once, into a hidden local both writes read.
      if (isSafeToRepeat(lowered))
        return { kind: "block", body: [assign, ...mirror(lowered)], loc: locOf(value) };
      const saved = lowerer.declareHiddenLocal("%cjsExportValue", g.type);
      const savedRef: IrExpr = {
        kind: "varRef",
        localId: saved.id,
        type: g.type,
        loc: locOf(value),
      };
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: saved.id, init: lowered, loc: locOf(value) },
          { kind: "assign", localId: g.id, value: savedRef, loc: locOf(value) },
          ...mirror(savedRef),
        ],
        loc: locOf(value),
      };
    }
    // A factory whole export is represented by its checked-dynamic root.
    // A later `module.exports.name = value` mutates THAT same object in
    // Node; the separate export global exists only so named-import and
    // lexer-visible member paths have a static snapshot. Evaluate the
    // RHS once, perform the observable object write first (it may throw
    // if a factory returned a primitive), then publish the snapshot.
    const saved = lowerer.declareHiddenLocal("%cjsMember", g.type);
    const savedRef = (): IrExpr => ({
      kind: "varRef",
      localId: saved.id,
      type: g.type,
      loc: locOf(value),
    });
    const dynValue = lowerer.coerceInto(value, savedRef(), DYN);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: saved.id, init: lowered, loc: locOf(value) },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keySet",
            args: [
              { kind: "varRef", localId: root.id, type: DYN, loc },
              { kind: "strLit", value: nameNode.text, type: STRING, loc: locOf(nameNode) },
              dynValue,
            ],
            type: VOID,
            loc,
          },
          loc,
        },
        { kind: "assign", localId: g.id, value: savedRef(), loc: locOf(value) },
      ],
      loc,
    };
  };
  if (cjs.kind === "member") {
    if (!ts.isIdentifier(cjs.name)) {
      lowerer.unsupported("SC1090", cjs.name, "computed or private export names");
    }
    // A member export naming a CLASS declaration is alias plumbing (no
    // storage — collectGlobals skipped it; importers re-resolve through
    // cjsMemberExportClassSymbol): the statement lowers to nothing.
    if (lowerer.cjsMemberExportClassSymbol(cjs.expr) !== null) {
      // An inline require still evaluates its module here.
      const req = inlineProgramRequireOf(lowerer, cjs.value);
      const init = req !== null ? lowerer.requireInitStmt(req.spec, req.call) : null;
      // The class value itself is the export: a partial cycle's live
      // exports object holds the constructor, so a later read through a
      // module binding answers it instead of undefined. Outside a partial
      // cycle the alias lowers to nothing, and the class value is never
      // lowered (it would add statements the program does not run).
      const classFile = ts.getSourceFileOfNode(cjs.expr);
      const mirror = isPartialCjsCycleModule(lowerer, classFile)
        ? cjsPartialExportMirror(
            lowerer,
            classFile,
            cjs.name.text,
            lowerer.lowerExpr(cjs.value),
            cjs.value,
            locOf(cjs.value),
          )
        : [];
      if (mirror.length === 0) return init ?? { kind: "block", body: [], loc };
      return { kind: "block", body: [...(init === null ? [] : [init]), ...mirror], loc: loc };
    }
    // The tsc VOID-INIT PREAMBLE (`exports.leaf = void 0;` with the real
    // `exports.leaf = leaf;` further down — every tsc-emitted dist file
    // opens its exports this way): the export global takes its value at
    // the REAL assignment, and pushing undefined through a typed slot
    // here would trap at module load. Node's only observable difference
    // is a transient undefined between the two statements — reads in
    // that window are the declaring module's own top-level code, which
    // the real assignment's position already orders. Preambles with no
    // later real assignment keep the ordinary path (the export IS
    // undefined then).
    {
      const preamble = cjsVoidInitPreambleTargets(cjs.expr);
      // The preamble's real assignments may sit inside a conditional
      // (`if (…) { exports.now = f } else { exports.now = g }`): every path
      // past the statement assigns the export, and a static slot without an
      // undefined arm cannot hold the transient value. A later top-level
      // real assignment elides the write even for other storage. Both keep
      // an effectful `void` operand's evaluation.
      if (
        preamble !== null &&
        (cjsVoidInitPreambleReals(cjs) !== null ||
          cjsVoidInitTargetsElidable(lowerer, preamble.targets))
      )
        return cjsVoidInitElision(lowerer, preamble, loc);
      if (cjsVoidInitPreambleReals(cjs) !== null) {
        const effect = cjsVoidInitWriteEffect(cjs.expr);
        return effect === null
          ? { kind: "block", body: [], loc }
          : { kind: "exprStmt", expr: lowerer.lowerExpr(effect), loc };
      }
    }
    const sf = ts.getSourceFileOfNode(cjs.expr);
    let table = lowerer.cjsWholeExportTables.get(sf);
    if (table === undefined) {
      let found: ts.BinaryExpression | null = null;
      for (const stmt of sf.statements.nodes) {
        const whole = cjsExportAssignmentOf(stmt);
        if (whole?.kind !== "table" || cjsExportDiscardReason(stmt) !== null) continue;
        found = whole.expr;
      }
      table = found;
      lowerer.cjsWholeExportTables.set(sf, table);
    }
    let root: IrGlobal | undefined;
    if (table !== null) root = lowerer.globalsByDeclNode.get(table);
    // A module whose whole export a run-time write chooses (a UMD wrapper, or
    // a bundler's `cond && (module.exports = value)`): `module.exports.md = v`
    // mutates the value that write stored, which the module's checked-dynamic
    // export slot holds. The observable object write and the export global's
    // snapshot both come from that slot value.
    if (root === undefined) {
      const slot = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
      if (slot !== null) root = slot;
    }
    // A CHAIN `exports.a = exports.b = value`: Node evaluates the value
    // once, assigns the innermost member first, and every member holds
    // the same value. Each member is its own export global
    // (collectGlobals registers the inner ones too).
    {
      const chain = cjsExportChainOf(cjs.expr);
      if (chain !== null && root?.type.kind !== "dyn") {
        const globalOfName = (nameNode: ts.Identifier): IrGlobal => {
          const symbol =
            lowerer.checker.getSymbolAtLocation(nameNode) ??
            lowerer.cjsModuleExportSymbol(sf, nameNode.text);
          const g = symbol ? lowerer.globalsBySymbol.get(symbol) : undefined;
          if (!g) {
            lowerer.lowerExpr(chain.value);
            lowerer.badType(chain.value, lowerer.typeOf(chain.value));
          }
          return g;
        };
        const inner = chain.names[chain.names.length - 1]!;
        const innerG = globalOfName(inner);
        const body: IrStmt[] = [
          {
            kind: "assign",
            localId: innerG.id,
            value: lowerer.lowerExprExpecting(chain.value, innerG.type),
            loc: locOf(chain.value),
          },
        ];
        for (let i = chain.names.length - 2; i >= 0; i--) {
          const g = globalOfName(chain.names[i]!);
          const read: IrExpr = { kind: "varRef", localId: innerG.id, type: innerG.type, loc };
          body.push({
            kind: "assign",
            localId: g.id,
            value: typeEquals(g.type, innerG.type)
              ? read
              : lowerer.coerceInto(chain.value, read, g.type),
            loc,
          });
        }
        // Every member of the chain holds the one value; a partial cycle's
        // live exports object takes each of them.
        if (isPartialCjsCycleModule(lowerer, sf)) {
          for (const nameNode of chain.names) {
            const g = globalOfName(nameNode);
            body.push(
              ...cjsPartialExportMirror(
                lowerer,
                sf,
                nameNode.text,
                { kind: "varRef", localId: g.id, type: g.type, loc },
                chain.value,
                loc,
              ),
            );
          }
        }
        return { kind: "block", body, loc };
      }
    }
    return assignExport(cjs.name, cjs.value, root);
  }
  let tableObj = cjs.obj;
  let resolvedTarget = false;
  if (!tableObj) {
    // `module.exports = common` / `= new Proxy(common, handler)` — the
    // identifier/Proxy spellings of a table export: the resolved const
    // literal IS the table (alias plumbing + accessor lifts; the Proxy's
    // traps never run — every access is statically resolved, and any
    // access the target's type rejects never compiled). The properties
    // were already evaluated by the const's own declaration, so this
    // statement may not RE-evaluate anything: expression-valued entries
    // (which the direct-table lowering assigns here) keep a fence.
    tableObj = cjsExportTargetLiteral(cjs.expr.right, ts.getSourceFileOfNode(cjs.expr));
    resolvedTarget = tableObj !== null;
    if (!tableObj) {
      const single = lowerCjsSingleValueExport(lowerer, cjs.expr, loc);
      if (single) return single;
      lowerer.unsupported(
        "SC1090",
        cjs.expr,
        "'module.exports =' with a non-literal value (export a class/function/const identifier, a scalar literal, or a literal table: module.exports = { f, g })",
      );
    }
  }
  const table = tableObj!;
  const body: IrStmt[] = [];
  // A module of a require() cycle replaces its live exports object at this
  // statement, exactly where Node does; entries land in the fresh object.
  const replace = cjsPartialExportsReplaceStmt(lowerer, ts.getSourceFileOfNode(cjs.expr), loc);
  // Identifier-valued properties are alias plumbing (importers resolve
  // through to the declaration) — EXACT for const/function bindings, a
  // live-binding lie for `let`: Node copies the VALUE into the table at
  // this statement, so later reassignments are invisible to importers.
  // Mutable bindings fence instead of diverging from Node.
  const fenceMutable = (nameNode: ts.Identifier): void => {
    const sym = lowerer.resolveValueSymbol(nameNode);
    const g = sym ? lowerer.globalsBySymbol.get(sym) : undefined;
    if (g?.mutable && !unchangedAfterExport(lowerer, nameNode, cjs.expr)) {
      lowerer.unsupported(
        "SC1090",
        nameNode,
        `exporting the mutable 'let' binding '${nameNode.text}' by reference (Node copies its VALUE at this statement — declare it const, or export a function that reads it)`,
      );
    }
  };
  if (replace !== null) body.push(replace);
  // Accessor entries installed on the live exports object once per key.
  const accessorDefined = new Set<string>();
  for (const prop of table.properties.nodes) {
    if (ts.isShorthandPropertyAssignment(prop)) {
      const shorthandName = prop.name as ts.Identifier;
      fenceMutable(shorthandName);
      body.push(
        ...cjsPartialExportMirror(
          lowerer,
          ts.getSourceFileOfNode(cjs.expr),
          shorthandName.text,
          lowerer.lowerExpr(shorthandName),
          shorthandName,
          locOf(prop),
        ),
      );
      continue; // alias plumbing
    }
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)) {
      fenceMutable(prop.initializer);
      const name = prop.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
        body.push(
          ...cjsPartialExportMirror(
            lowerer,
            ts.getSourceFileOfNode(cjs.expr),
            name.text,
            lowerer.lowerExpr(prop.initializer),
            prop.initializer,
            locOf(prop),
          ),
        );
      continue;
    }
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
      // A resolved-target table's expression entries were EVALUATED by
      // the const's own declaration; assigning here would re-run them.
      if (resolvedTarget) {
        lowerer.unsupported(
          "SC1090",
          prop,
          "expression-valued entries in an exported-const table (module.exports = table — bind the value to its own const and export the name)",
        );
      }
      body.push(assignExport(prop.name, prop.initializer));
      continue;
    }
    // METHOD entries: the export global holds the method's function,
    // created at this statement like a function-expression entry. Node
    // calls it with `this` bound to the table, which the static export
    // table cannot represent, so a body that uses `this` keeps a fence.
    {
      const method = cjsTableMethodEntry(prop);
      if (method !== null && !resolvedTarget) {
        lowerer.rejectThisInObjectMethod(method.body);
        const symbol =
          lowerer.checker.getSymbolAtLocation(method.name) ??
          lowerer.cjsModuleExportSymbol(ts.getSourceFileOfNode(cjs.expr), method.name.text);
        const g = symbol ? lowerer.globalsBySymbol.get(symbol) : undefined;
        if (g) {
          const fn = lowerer.lowerLambda(method);
          const lowered = typeEquals(fn.type, g.type) ? fn : lowerer.coerceInto(method, fn, g.type);
          body.push({ kind: "assign", localId: g.id, value: lowered, loc: locOf(method) });
          if (ts.isIdentifier(method.name) || ts.isStringLiteralLike(method.name))
            body.push(
              ...cjsPartialExportMirror(
                lowerer,
                ts.getSourceFileOfNode(cjs.expr),
                method.name.text,
                lowered,
                method,
                locOf(method),
              ),
            );
          continue;
        }
      }
    }
    // ACCESSOR entries: the static table has no storage (reads lift the
    // getter as a module-level function and call it per read —
    // cjsExportAccessorRead; writes through the setter keep their fence at
    // the write site). A partial cycle's live exports object needs the
    // descriptor itself, so a read through a module binding runs the
    // getter like Node's exports object does.
    if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
      const name = prop.name;
      if (
        isPartialCjsCycleModule(lowerer, ts.getSourceFileOfNode(cjs.expr)) &&
        (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
        !accessorDefined.has(name.text)
      ) {
        accessorDefined.add(name.text);
        const siblings = table.properties.nodes.filter(
          (other) =>
            (ts.isGetAccessorDeclaration(other) || ts.isSetAccessorDeclaration(other)) &&
            (ts.isIdentifier(other.name) || ts.isStringLiteralLike(other.name)) &&
            other.name.text === name.text,
        );
        const getter = siblings.find(ts.isGetAccessorDeclaration) ?? null;
        const setter = siblings.find(ts.isSetAccessorDeclaration) ?? null;
        const define = cjsPartialAccessorDefineStmt(
          lowerer,
          ts.getSourceFileOfNode(cjs.expr),
          name.text,
          getter,
          setter,
          loc,
        );
        if (define !== null) body.push(define);
      }
      continue;
    }
    // `...require('spec')` SPREAD entries are star-re-export plumbing
    // (the bundler-emitted CJS canonical table — npm-static-rewrite.ts):
    // importers of the spread names resolve statically through the
    // TARGET module's own export machinery (the checker chases the
    // spread; explicit member entries carry the values), and the module
    // LOAD itself rides the ordinary import edge preflight collected —
    // so no runtime copy exists to emit and the entry lowers to nothing.
    if (ts.isSpreadAssignment(prop)) {
      let inner: ts.Expression = prop.expression;
      while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
      if (requireSpecOf(inner) !== null) {
        // The spread still EVALUATES the module, at its place among the
        // table's entries (a program module joins the graph through this
        // inline require; cjs-inline-require.ts).
        const req = inlineProgramRequireOf(lowerer, inner);
        const init = req !== null ? lowerer.requireInitStmt(req.spec, req.call) : null;
        if (init !== null && !resolvedTarget) body.push(init);
        continue;
      }
    }
    lowerer.unsupported(
      "SC1090",
      prop,
      "module.exports table entries beyond plain 'name: value' properties (methods, accessors, spreads, computed names)",
    );
  }
  return { kind: "block", body, loc };
}

/** `module.exports = <single value>` — Node's whole-export REPLACEMENT by a
 * non-table value: the requirer's binding IS the value (`const Countdown =
 * require('./countdown'); new Countdown(...)` constructs the class). An
 * identifier naming a program class, function, or immutable global is pure
 * alias plumbing — tsc's export-assignment model makes requirer bindings
 * alias straight to the original declaration symbol, so the class registry,
 * function signatures, and globals all apply unchanged — and the statement
 * lowers to nothing. A scalar-literal value has no declaration for aliases
 * to land on: it assigns the pre-registered export global keyed by this
 * statement (collectGlobals; requirer aliases resolve to the checker's
 * `export=` symbol, whose declaration node IS this statement — globalOf's
 * node fallback). Mutable `let` bindings fence: Node copies the VALUE at
 * this statement, while alias plumbing would read the live binding — the
 * exported-table lowering's rule. Null for every shape beyond the subset
 * (the caller's generic fence). */
/** `l = require("./x")` of a module-local variable whose value is chosen at
 * run time among static export tables (react-dom/server.node.js): the
 * require runs the table's module, then each member slot takes that table's
 * value — what Node's `l` holds after this statement, so the member reads the
 * file performs later answer the executed branch. A member the table assigns
 * afterwards forwards to the slots (cjsConditionalExportMirrors). */
function lowerCjsConditionalAliasWrite(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  alias: CjsConditionalAlias,
): IrStmt | null {
  const write = alias.writes.find((entry) => entry.assign === expr);
  const slots = lowerer.cjsConditionalAliasGlobals.get(alias.symbol);
  if (write === undefined || slots === undefined) return null;
  const loc = locOf(expr);
  const body: IrStmt[] = [];
  const init = lowerer.requireInitStmt(write.req.spec, write.req.call);
  if (init !== null) body.push(init);
  for (const name of alias.names) {
    const g = slots.get(name);
    const value = cjsExportValueByName(lowerer, write.req.dep, name, expr);
    if (!g || value === null) return null;
    body.push({
      kind: "assign",
      localId: g.id,
      value: lowerer.coerceInto(expr, value, g.type),
      loc,
    });
  }
  // Record which table was taken, after the copies: `l` is that table's own
  // exports object, so a member the table assigns later forwards to these
  // slots while they are its own.
  const select = lowerer.cjsConditionalAliasSelectGlobals.get(alias.symbol);
  if (select !== undefined) {
    const index = alias.writes.indexOf(write);
    body.push({ kind: "assign", localId: select.id, value: numLit(index + 1, loc), loc });
  }
  return { kind: "block", body, loc };
}

/** `module.exports = require("./x")` in a module that chooses between
 * statically known export tables when it runs (react/index.js's
 * `if (prod) module.exports = require("./prod.cjs") else …`): the require
 * evaluates at this position, then the module's export slots take the
 * chosen table's member values — collectGlobals registered one slot per
 * member the tables share. Importer reads of every member then answer what
 * Node answers. Null when the statement is not one of the module's
 * static-table choices (the caller keeps its refusal). */
function lowerCjsConditionalWholeExportStatement(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrStmt | null {
  const sf = ts.getSourceFileOfNode(expr);
  const targets = cjsConditionalWholeExportTargetsOf(lowerer, sf);
  if (targets === null) return null;
  const index = targets.findIndex((entry) => entry.assign === expr);
  if (index < 0) return null;
  const target = targets[index]!;
  const loc = locOf(expr);
  const body: IrStmt[] = [];
  const init = lowerer.requireInitStmt(target.req.spec, target.req.call);
  if (init !== null) body.push(init);
  for (const name of target.names) {
    const g = lowerer.cjsConditionalWholeExportSlotOf(sf, name) ?? undefined;
    if (!g) return null;
    if (!target.ownNames.includes(name)) {
      // A member this arm's table does not export is absent from Node's new
      // exports object: the slot takes undefined, even when an assignment
      // that ran earlier in the module had filled it.
      // A checked-dynamic slot holds its own undefined; a union slot holds
      // the undefined arm (unassignedSlotInit answers only the latter).
      const unset =
        g.type.kind === "dyn" ? dynUndefinedExpr(loc) : lowerer.unassignedSlotInit(g.type, loc);
      if (unset === null) return null;
      body.push({ kind: "assign", localId: g.id, value: unset, loc });
      continue;
    }
    const value = cjsExportValueByName(lowerer, target.req.dep, name, expr);
    if (value === null) return null;
    body.push({
      kind: "assign",
      localId: g.id,
      value: lowerer.coerceInto(expr, value, g.type),
      loc,
    });
  }
  // The wrapper's module.exports object IS the chosen table's object: a
  // binding of the wrapper read or written as a value must reach that live
  // object, so a mutation through it is visible to later reads (the copied
  // member slots below serve named imports, which Node snapshots).
  {
    const wrapperObject = lowerer.cjsExportsObjects.get(sf);
    const tableFile = cjsNamespaceTargetOf(lowerer, target.req.dep) ?? target.req.dep;
    const tableObject = lowerer.cjsExportsObjects.get(tableFile);
    if (wrapperObject !== undefined && tableObject !== undefined)
      body.push({
        kind: "assign",
        localId: wrapperObject.id,
        value: varRef(tableObject.id, DYN, loc),
        loc,
      });
  }
  // Record which table was taken, after the copies: a member the table
  // assigns later forwards to these slots only while they are its own.
  const select = lowerer.cjsConditionalWholeExportSelectGlobals.get(sf);
  if (select !== undefined) {
    body.push({ kind: "assign", localId: select.id, value: numLit(index + 1, loc), loc });
  }
  return { kind: "block", body, loc };
}

/** `module.exports = <value>` at a run-time position of a module whose
 * whole export is chosen that way (a UMD wrapper or a condition): the value
 * is evaluated where Node evaluates it and stored in the module's
 * checked-dynamic export slot, so every later read by the module or a
 * requirer answers what Node's module.exports holds. Null for every other
 * statement and module. */
function lowerCjsRuntimeWholeExportValueStatement(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrStmt | null {
  const sf = ts.getSourceFileOfNode(expr);
  const slot = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
  if (slot === null) return null;
  const writes = cjsRuntimeWholeExportValueWritesOf(lowerer, sf);
  if (writes === null || !writes.includes(expr)) return null;
  return {
    kind: "assign",
    localId: slot.id,
    value: lowerer.lowerExprExpecting(expr.right, DYN),
    loc: locOf(expr),
  };
}

/** `module.exports.name = value` as the export statement it would be on its
 * own, for the comma-list elements a conditional whole export runs beside the
 * write: the export global's snapshot and the observable write on the export
 * value both come from the same value, as at the module's top level. Null for
 * every other expression (an `exports.name =` write lands on the wrapper's
 * original exports object, which the generic expression lowering already
 * does). */
function moduleExportsMemberWriteOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): NonNullable<ReturnType<typeof cjsExportAssignmentOf>> | null {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  const left = e.left;
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  const receiver = left.expression;
  if (!ts.isPropertyAccessExpression(receiver) || !isCjsModuleExports(lowerer, receiver))
    return null;
  return { kind: "member", name: left.name, value: e.right, expr: e };
}

/** The statement form of a conditional whole-export write
 * (`cond && (module.exports = value)`, or `cond || (...)`): evaluate the
 * condition once, then store the value in the module's checked-dynamic export
 * slot when Node's short-circuit evaluation reaches the right operand. A
 * bundler emits this shape for an environment-dependent export (React 19's
 * development bundles). Null when the module has no export slot or the
 * classifier did not accept the write. */
function lowerCjsConditionalWholeExportValueStatement(
  lowerer: Lowerer,
  expr: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  const conditional = conditionalWholeExportWriteOf(expr);
  if (conditional === null) return null;
  const sf = ts.getSourceFileOfNode(expr);
  const slot = lowerer.cjsRuntimeWholeExportValueSlotOf(sf);
  if (slot === null) return null;
  const writes = cjsRuntimeWholeExportValueWritesOf(lowerer, sf);
  if (writes === null || !writes.includes(conditional.write)) return null;
  const condition = lowerer.declareHiddenLocal("%cjsExportCondition", DYN);
  const store: IrStmt = {
    kind: "assign",
    localId: slot.id,
    value: lowerer.lowerExprExpecting(conditional.write.right, DYN),
    loc,
  };
  // Every other element of the comma list runs where Node evaluates it, in
  // source order; the write's position is the slot store. A member attached
  // through `module.exports` is an export statement of its own: it publishes
  // the export global and writes the property on the export value.
  const branch: IrStmt[] = conditional.elements.map((element, index) => {
    if (index === conditional.writeIndex) return store;
    const exportMember = moduleExportsMemberWriteOf(lowerer, element);
    return exportMember !== null
      ? lowerCjsExportStatement(lowerer, exportMember)
      : lowerExprStatement(lowerer, element);
  });
  const test: IrExpr = {
    kind: "libCall",
    fn: "dyn.truthy",
    args: [varRef(condition.id, DYN, loc)],
    type: BOOL,
    loc,
  };
  return {
    kind: "block",
    body: [
      {
        kind: "varDecl",
        localId: condition.id,
        init: lowerer.lowerExprExpecting(conditional.condition, DYN),
        loc,
      },
      {
        kind: "if",
        cond: test,
        then: conditional.op === "&&" ? branch : [],
        else_: conditional.op === "&&" ? null : branch,
        loc,
      },
    ],
    loc,
  };
}

function lowerCjsSingleValueExport(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrStmt | null {
  let rhs: ts.Expression = expr.right;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  // `module.exports = require("./x")`: the module re-exports x's exports.
  // Requirers resolve through the checker's alias to x's own export
  // machinery; this statement is x's evaluation at this position.
  {
    const req = inlineProgramRequireOf(lowerer, rhs);
    // With later member exports (`module.exports.extra = …`) the module
    // extends that object, so it keeps the factory root registration.
    if (req !== null && !lowerer.globalsByDeclNode.has(expr))
      return lowerer.requireInitStmt(req.spec, req.call) ?? { kind: "block", body: [], loc };
  }
  if (ts.isIdentifier(rhs)) {
    // A table re-export forwards its members without materializing the
    // namespace object. The binding's require already initialized it.
    if (cjsNamespaceTargetOf(lowerer, ts.getSourceFileOfNode(expr)) !== null) {
      return { kind: "block", body: [], loc };
    }
    const split = splitRequireBindingOfIdent(lowerer, rhs);
    if (split !== null) {
      if (wholeExportSymbolOfModule(lowerer, split.dep) === null) {
        lowerer.unsupported(
          "SC1090",
          rhs,
          `the exports object of '${split.spec}' as a value (its exports compile to a static table: read require(${JSON.stringify(split.spec)}).member directly)`,
        );
      }
      const root = lowerer.globalsByDeclNode.get(expr);
      if (root !== undefined) {
        return {
          kind: "assign",
          localId: root.id,
          value: lowerer.lowerExprExpecting(rhs, root.type),
          loc: locOf(rhs),
        };
      }
      return { kind: "block", body: [], loc };
    }
    // A binding of a single-value module (`var $gOPD = require("./gOPD");
    // module.exports = $gOPD`): the export IS that module's whole-export
    // value, which requirer reads lower through wholeExportValue — alias
    // plumbing, and the binding's own statement already evaluated the
    // module.
    if (wholeExportValueOfModuleBinding(lowerer, rhs) !== null)
      return { kind: "block", body: [], loc };
    const sym = lowerer.resolveValueSymbol(rhs);
    if (!sym) return null;
    if (
      lowerer.classBySymbol.has(sym) ||
      lowerer.fnSigsBySymbol.has(sym) ||
      lowerer.genericFnsBySymbol.has(sym)
    ) {
      return { kind: "block", body: [], loc };
    }
    // A require binding (`const x = require("./x"); module.exports = x`)
    // re-exports that module exactly like the inline form (the binding's
    // own statement already evaluated it), and a builtin global
    // (`module.exports = TypeError`) is the global itself: requirer
    // bindings alias straight through to it, so nothing is stored.
    if (sym.declarations.some((d) => ts.isSourceFile(d)) || lowerer.isStdlibSymbol(sym)) {
      return { kind: "block", body: [], loc };
    }
    const g = lowerer.globalsBySymbol.get(sym);
    if (g) {
      // A source that is REASSIGNED in this module has a snapshot slot
      // keyed by this statement (collectGlobals): Node stores the VALUE
      // here, so the export keeps its own storage and requirers read it.
      const slot = lowerer.globalsByDeclNode.get(expr);
      if (slot !== undefined) {
        return {
          kind: "assign",
          localId: slot.id,
          value: lowerer.lowerExprExpecting(rhs, slot.type),
          loc: locOf(rhs),
        };
      }
      if (g.mutable && !unchangedAfterExport(lowerer, rhs, expr)) {
        lowerer.unsupported(
          "SC1090",
          rhs,
          `exporting the mutable 'let' binding '${rhs.text}' by reference (Node copies its VALUE at this statement — declare it const, or export a function that reads it)`,
        );
      }
      return { kind: "block", body: [], loc };
    }
    // A require binding of another module's whole export whose value lives
    // in that module's snapshot global (`const snap = require("./w");
    // module.exports = snap`, where w exports a reassigned binding): the
    // binding already names that storage, so this statement exports the
    // same value and requirer bindings reconnect to the same slot.
    if (sym.declarations.some((d) => lowerer.globalsByDeclNode.has(d)))
      return { kind: "block", body: [], loc };
    // A binding with no module storage and no alias target (an inferred
    // union or otherwise unmappable type): the export is the snapshot
    // global collectGlobals registered at this statement.
    const snapshot = lowerer.globalsByDeclNode.get(expr);
    if (snapshot !== undefined)
      return {
        kind: "assign",
        localId: snapshot.id,
        value: lowerer.lowerExprExpecting(rhs, snapshot.type),
        loc: locOf(rhs),
      };
    return null;
  }
  // `module.exports = class …{}` — the whole export IS the class
  // (requirers construct their binding: `const C = require('./x');
  // new C()`). The expression collects as a program class right here —
  // its statics queue at this statement, JS's evaluation point — and the
  // statement itself is pure alias plumbing: requirer bindings and
  // in-file `module.exports` references resolve to the class through
  // its symbols (classBySymbol via the export symbol registered below,
  // or the expression's own symbol through propertyAssignedClassInfoOf),
  // so no storage assigns. NamedEvaluation gives these classes name ""
  // (the LHS is a property, not a binding) — Node's answer exactly.
  if (ts.isClassExpression(rhs)) {
    const info = lowerer.lowerClassExpressionInfo(rhs);
    const exportSym = lowerer.checker.getSymbolAtLocation(expr.left);
    if (exportSym && !lowerer.classBySymbol.has(exportSym))
      lowerer.classBySymbol.set(exportSym, info);
    return { kind: "exprStmt", expr: lowerer.lowerClassExpression(rhs), loc };
  }
  const g = lowerer.globalsByDeclNode.get(expr);
  if (!g) return null;
  return {
    kind: "assign",
    localId: g.id,
    value: lowerer.lowerExprExpecting(rhs, g.type),
    loc: locOf(rhs),
  };
}

/** Expression-position statements: assignments, calls. Shared with
 * for-loop init/update. Parens unwrap first — `(x = v);` is the plain
 * assignment, and `({ a, b } = e);` (destructuring ASSIGNMENT, which JS
 * requires parenthesized in statement position) lands in the
 * object-literal-target branch below. */
/** dereferencedElementWrite in statement position. */
function lowerDereferencedElementWrite(lowerer: Lowerer, expr: ts.BinaryExpression): IrStmt | null {
  const write = dereferencedElementWrite(lowerer, expr);
  if (write === null) return null;
  const loc = locOf(expr);
  return {
    kind: "block",
    body: [
      ...write.stmts,
      {
        kind: "if",
        cond: write.present,
        then: [
          lowerer.withExpressionOverrides(write.overrides, () => lowerExprStatement(lowerer, expr)),
        ],
        else_: [{ kind: "exprStmt", expr: nodeTypeError(write.message, VOID, loc), loc }],
        loc,
      },
    ],
    loc,
  };
}

/** Whether a TypeScript receiver held as a checked-dynamic value is known to
 * be a promise the compiled program made: a `const` whose initializer,
 * under its assertions, has a compiled promise type (`new Promise(...) as
 * Promise<T> & { settle(value: T): void }`, a `Promise<T>` parameter
 * asserted to such a type). A promise a Node island handed over is an island object
 * and keeps its members; nothing here names one. */
function holdsCompiledPromise(lowerer: Lowerer, receiver: ts.Expression): boolean {
  if (isJsSourceFile(ts.getSourceFileOfNode(receiver))) return false;
  const name = withoutParenthesesTypeWrappers(receiver);
  if (!ts.isIdentifier(name)) return false;
  const declaration = lowerer.checker.getSymbolAtLocation(name)?.declarations[0];
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined ||
    declaration.parent === undefined ||
    !ts.isVariableDeclarationList(declaration.parent) ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  )
    return false;
  const made = withoutParenthesesTypeWrappers(declaration.initializer);
  return lowerer.mapTypeOf(lowerer.typeOf(made))?.kind === "promise";
}

/** `p.member = value` where `p` holds a promise the compiled program made
 * (holdsCompiledPromise): the value is evaluated, as Node evaluates it
 * before the write, and the statement then throws the catchable SC1090
 * error that names the write and what to write instead. The refusal is on
 * the deferred list (runtimeFences), so a coverage report shows it. */
function compiledPromiseMemberWrite(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression,
  right: ts.Expression,
): IrStmt {
  const loc = locOf(target);
  const member = target.name.text;
  const value = lowerer.lowerExprExpecting(right, DYN);
  const held = lowerer.declareHiddenLocal("%promiseMember", DYN);
  const diag = unsupportedDiag(
    "SC1090",
    locOf(target),
    `writing '${member}' on a promise the program made (Node adds the member to the promise object, and a compiled promise holds no members of its own: keep the members beside the promise, such as returning \`{ promise, ${member} }\`)`,
  );
  lowerer.runtimeFences.push(diag);
  return {
    kind: "block",
    body: [
      { kind: "varDecl", localId: held.id, init: value, loc },
      lowerer.runtimeFenceStmt(diag, target, undefined),
    ],
    loc,
  };
}

/** `leaf`, when given, may lower an expression that is not a conditional
 * (the statement itself, or an arm of a discarded conditional at any
 * depth) in its own way; null leaves it to the statement lowering. */
export function lowerExprStatement(
  lowerer: Lowerer,
  expr: ts.Expression,
  leaf?: (expr: ts.Expression) => IrStmt | null,
): IrStmt {
  const stmtNode = expr.parent;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  // A polyfill of a built-in member Node 24 has never runs and lowers to
  // nothing; any other write to a built-in member is recorded for the check
  // at the end of lowering (builtin-member-writes.ts) and lowers as usual.
  if (isDeadBuiltinPolyfill(lowerer, expr)) return { kind: "block", body: [], loc: locOf(expr) };
  noteBuiltinMemberWrite(lowerer, expr);
  // Node islands (scope-B NI-4): writes and calls on island values.
  if (lowerer.nodeIslands !== null) {
    const island = lowerIslandExpr(lowerer, expr);
    if (island !== null) return { kind: "exprStmt", expr: island, loc: locOf(expr) };
  }
  // A discarded conditional has no value to merge: represent its lazy
  // branch selection directly as statement control flow. In particular,
  // both arms may be void calls (`flag ? emitA() : emitB()`), for which a
  // value-shaped void ternary has no IR representation. Preserve the same
  // narrowing environments as a source if statement, and lower only a
  // statically selected arm when the condition folded without effects.
  if (ts.isConditionalExpression(expr)) {
    const cond = lowerer.lowerCondition(expr.condition);
    if (cond.kind === "boolLit") {
      return lowerExprStatement(lowerer, cond.value ? expr.whenTrue : expr.whenFalse, leaf);
    }
    const then = lowerer.narrowingAliases(aliasTypeofNarrows(lowerer, expr.condition, true), () =>
      withRuntimeOptionalNarrowed(lowerer, runtimeOptionalTrueIds(lowerer, expr.condition), () => [
        lowerExprStatement(lowerer, expr.whenTrue, leaf),
      ]),
    );
    const else_ = lowerer.narrowingAliases(
      aliasTypeofNarrows(lowerer, expr.condition, false),
      () => [lowerExprStatement(lowerer, expr.whenFalse, leaf)],
    );
    return { kind: "if", cond, then, else_, loc: locOf(expr) };
  }
  if (leaf !== undefined) {
    const lowered = leaf(expr);
    if (lowered !== null) return lowered;
  }
  // Assignment statements over the no-storage binding families:
  //   - `f1 = f2` where the RHS roots at an ambient-undefined name:
  //     Node evaluates the RHS first and dies on the root's
  //     ReferenceError before any binding is touched — the statement IS
  //     that throw;
  //   - `a = b` between NULLISH generic bindings: the value is known
  //     and the target has no storage — nothing happens;
  //   - a write to a DEAD binding (registration proved every write's
  //     RHS side-effect-free): Node builds the value and drops it —
  //     nothing happens.
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(expr.left)
  ) {
    const rhsRoot = ambientUndefVarRootOf(lowerer, expr.right);
    if (rhsRoot !== null) {
      return {
        kind: "exprStmt",
        expr: nsUndefRead(lowerer, rhsRoot.text, expr.right, F64),
        loc: locOf(expr),
      };
    }
    const targetSym = lowerer.resolveValueSymbol(expr.left);
    if (targetSym !== null) {
      if (
        nullishGenericBindingUnitOf(lowerer, targetSym) !== null &&
        nullishExprUnitOf(lowerer, expr.right) !== null
      ) {
        return { kind: "block", body: [], loc: locOf(expr) };
      }
      if (lowerer.deadBindings.has(targetSym)) {
        return { kind: "block", body: [], loc: locOf(expr) };
      }
    }
  }
  // `l = require("./x")` of a module-local variable whose whole value is
  // chosen at run time among static export tables (react-dom/server's
  // shape): the require initializes the table's module, then every member
  // slot takes that table's member (cjs-inline-require.ts).
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(expr.left) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr))
  ) {
    const alias = cjsConditionalAliasWriteOf(lowerer, expr);
    if (alias !== null) {
      const lowered = lowerCjsConditionalAliasWrite(lowerer, expr, alias);
      if (lowered !== null) return lowered;
    }
  }
  // A bare module-namespace binding in STATEMENT position (`ns;` for
  // `import * as ns from ...` — the corpus's canonical "the import
  // linked" assertion): Node evaluates an initialized binding (namespace
  // bindings initialize at link, never TDZ — mid-cycle self-references
  // included) and discards the value — zero observable effect, whatever
  // the target module's kind (compiled ESM, a CJS facade, or an edge the
  // program's startup crash precedes). A no-op, exactly Node. VALUE
  // positions keep the first-class-namespace fences.
  if (ts.isIdentifier(expr)) {
    const sym = lowerer.checker.getSymbolAtLocation(expr);
    if (sym !== undefined && sym.declarations.some((d) => ts.isNamespaceImport(d))) {
      return { kind: "block", body: [], loc: locOf(expr) };
    }
  }
  // `yield* inner();` — statement-position delegation desugars to the
  // forwarding loop (lower-generators), dropping the completed value.
  {
    const delegated = lowerYieldStarStatement(lowerer, expr);
    if (delegated) return delegated;
  }
  // CommonJS module statements in a JS file: the module machinery owns
  // them. A bare `require("./x");` is a side-effect load — it lowers to
  // the required module's guarded %init call at exactly this position,
  // WHEREVER it sits (top level, inside a top-level if, inside a
  // function — Node evaluates the module at the first require and cache-
  // hits after); builtin requires load nothing and lower to a no-op.
  // Export assignments assign their pre-registered export globals
  // (collectGlobals); identifier/shorthand table properties are pure
  // alias plumbing and lower to nothing.
  const topLevelJs =
    stmtNode !== undefined &&
    ts.isExpressionStatement(stmtNode) &&
    ts.isSourceFile(stmtNode.parent) &&
    isJsSourceFile(stmtNode.parent);
  // createRequire's side-effect program-module form uses the same inline
  // run-once initializer as a CommonJS require statement. The expression
  // has no represented namespace value in statement position.
  if (ts.isCallExpression(expr)) {
    const created = createRequireProgramModuleOf(lowerer, expr);
    if (created !== null) {
      return (
        lowerer.requireInitStmt(created.spec, expr) ?? { kind: "block", body: [], loc: locOf(expr) }
      );
    }
    // syncBuiltinESMExports() is the other compiler-only statement: the
    // call validates its zero-argument shape, then refreshes the events
    // module's ES module namespace copy of defaultMaxListeners, the one
    // builtin export a program can change.
    const bi = ts.isIdentifier(expr.expression)
      ? lowerer.builtinImportOf(expr.expression)
      : ts.isPropertyAccessExpression(expr.expression)
        ? lowerer.builtinMemberOf(expr.expression)
        : null;
    if (bi?.module === "module" && bi.member === "syncBuiltinESMExports") {
      const loc = locOf(expr);
      lowerNodeModuleCall(lowerer, expr, bi, loc);
      return {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "emitter.esmSync", args: [], type: VOID, loc },
        loc,
      };
    }
  }
  if (
    requireSpecOf(expr) !== null &&
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    // A binding NAMED require made by createRequire is not the CJS
    // global — the expression path owns it (lowerCreateRequireCall).
    createRequireCalleeFileOf(lowerer, expr.expression) === null
  ) {
    const sf = ts.getSourceFileOfNode(expr);
    const spec = requireSpecOf(expr)!;
    if (lowerer.externalTypes.has(spec)) lowerer.externalHostFence(spec, expr, false);
    // A bare require of a package NOTHING INSTALLED resolves, in ANY
    // CommonJS JS file (the export-assignment spellings tsgo marks
    // external included): Node throws MODULE_NOT_FOUND at exactly this
    // site (message with the one-entry require stack), CATCHABLE — the
    // optional-dependency try/require pattern. The compiled statement
    // IS that throw, wherever it sits.
    if (isCjsJsFile(sf, lowerer.program)) {
      if (!isRelativeSpecifier(spec) && canonicalBuiltinModule(spec) === null) {
        const refusal = probeNodeRequireRefusal(sf.fileName, spec);
        if (refusal !== null) {
          // The same throw as the expression form (cjs-inline-require):
          // an Error carrying Node's MODULE_NOT_FOUND code.
          const loc = locOf(expr);
          return {
            kind: "exprStmt",
            expr: nodeThrowExpr(0, "MODULE_NOT_FOUND", refusal.message, VOID, loc),
            loc,
          };
        }
      }
    }
    if (isCjsJsFile(sf, lowerer.program)) {
      const init = lowerer.requireInitStmt(spec, expr);
      if (init) return init;
      // A relative path that names no file throws the same way; a builtin
      // or a JSON document evaluates nothing.
      const missing = unresolvedRequireThrow(lowerer, expr, spec, VOID);
      if (missing !== null) return { kind: "exprStmt", expr: missing, loc: locOf(expr) };
      return { kind: "block", body: [], loc: locOf(expr) };
    }
    if (topLevelJs) return { kind: "block", body: [], loc: locOf(expr) };
    lowerer.unsupported(
      "SC1090",
      expr,
      "require() outside the module's top level (move it to the top of the file)",
    );
  }
  // `var x = module.exports = <value>` — the chained whole-export
  // declaration (cjsExportAssignmentOf's declaration spelling): module.exports
  // has its own export slot (collectGlobals registers it keyed by this
  // assignment), assigned here from the value the declaration already
  // evaluated; the declarator is an ordinary binding initialized from the
  // same value. Reassigning the declarator later therefore leaves the
  // export alone, as in Node.
  {
    let top: ts.Node = expr;
    while (top.parent !== undefined && ts.isParenthesizedExpression(top.parent)) top = top.parent;
    const declNode = top.parent;
    const ownerStmt = declNode?.parent?.parent;
    if (
      declNode !== undefined &&
      ts.isVariableDeclaration(declNode) &&
      ownerStmt !== undefined &&
      ts.isVariableStatement(ownerStmt) &&
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      cjsExportAssignmentOf(ownerStmt)?.expr === expr
    ) {
      // A later `module.exports =` replaces this export before any importer
      // reads it (collectGlobals registers no slot then); the declarator
      // still takes the value at its own initializer.
      if (cjsExportDiscardReason(ownerStmt) !== null)
        return { kind: "block", body: [], loc: locOf(expr) };
      let rhs: ts.Expression = expr.right;
      while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
      // A class expression's value is the class itself: the declarator's
      // initializer already evaluated it (the held value), so only the
      // export symbol names the collected class.
      if (ts.isClassExpression(rhs)) {
        const info = lowerer.lowerClassExpressionInfo(rhs);
        const exportSym = lowerer.checker.getSymbolAtLocation(expr.left);
        if (exportSym && !lowerer.classBySymbol.has(exportSym))
          lowerer.classBySymbol.set(exportSym, info);
        return { kind: "block", body: [], loc: locOf(expr) };
      }
      // A require value already ran the module's initializer while the
      // declaration evaluated it; importers of a re-exported module resolve
      // through that module's own export machinery. A registered root slot
      // (later member exports extend the object) still takes the required
      // module's exports value: Node's module.exports IS that object, and
      // the member writes below must reach it instead of an unset root.
      if (inlineProgramRequireOf(lowerer, rhs) !== null && !lowerer.globalsByDeclNode.has(expr))
        return { kind: "block", body: [], loc: locOf(expr) };
      const single = lowerCjsSingleValueExport(lowerer, expr, locOf(expr));
      if (single !== null) return single;
    }
  }
  // Replacing the export object (or rebinding `exports`) anywhere but a
  // top-level statement makes the module's exports depend on which path
  // ran (`cond ? module.exports = a : module.exports = b`, an
  // environment-dependent branch); the static export table has one shape.
  // A branch whose value is a require of a module with a static table is
  // the exception: every arm names the same members, so each member's slot
  // takes the arm that ran (react/index.js's shape).
  if (
    !topLevelJs &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (isCjsModuleExports(lowerer, expr.left) || isCjsExportsIdentifier(lowerer, expr.left))
  ) {
    if (isCjsModuleExports(lowerer, expr.left)) {
      const lowered = lowerCjsConditionalWholeExportStatement(lowerer, expr);
      if (lowered !== null) return lowered;
      const runtimeValue = lowerCjsRuntimeWholeExportValueStatement(lowerer, expr);
      if (runtimeValue !== null) return runtimeValue;
    }
    lowerer.unsupported(
      "SC1090",
      expr.left,
      isCjsModuleExports(lowerer, expr.left)
        ? "replacing module.exports outside a top-level statement (a conditional or environment-dependent export object)"
        : "rebinding 'exports' outside a top-level statement (a conditional or environment-dependent export object)",
    );
  }
  if (topLevelJs && ts.isExpressionStatement(stmtNode)) {
    // `cond && (module.exports = value)` (React 19's development bundles):
    // the write runs when the short circuit reaches it, so the statement
    // stores the value in the module's export slot under the same condition.
    {
      const conditional = lowerCjsConditionalWholeExportValueStatement(
        lowerer,
        stmtNode.expression,
        locOf(stmtNode),
      );
      if (conditional !== null) return conditional;
    }
    if (isFreshExportsReset(lowerer, stmtNode)) {
      const fresh = cjsPartialExportsReplaceStmt(
        lowerer,
        ts.getSourceFileOfNode(stmtNode),
        locOf(expr),
      );
      return { kind: "block", body: fresh === null ? [] : [fresh], loc: locOf(expr) };
    }
    // Any other `exports = …` rebinds the wrapper's exports binding: the
    // members later attached through it belong to the new value.
    if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isCjsExportsIdentifier(lowerer, expr.left) &&
      cjsExportAssignmentOf(stmtNode)?.kind !== "table"
    ) {
      lowerer.unsupported(
        "SC1090",
        expr.left,
        "rebinding 'exports' without module.exports (exports = value): members attached through 'exports' afterwards are properties of that value, which module.exports does not hold — write exports = module.exports = value",
      );
    }
    const cjs = cjsExportAssignmentOf(stmtNode);
    if (cjs) {
      const lowered = lowerCjsExportStatement(lowerer, cjs);
      // A module whose exports object some code takes follows the write.
      const mirror = cjsExportStatementObjectWrites(lowerer, stmtNode);
      if (mirror.length === 0) return lowered;
      return { kind: "block", body: [lowered, ...mirror], loc: locOf(expr) };
    }
    // The tsc CJS interop stamp — `Object.defineProperty(exports,
    // "__esModule", { value: true });` at a module's top — lowers to
    // NOTHING: the compiled module system has no reflective exports
    // object to mark, and the marker's one job (import interop) is
    // already modeled statically by the checker and the CJS lexer link
    // check. Every tsc-emitted dist file opens with it, and the generic
    // defineProperty fence would throw at module load.
    if (isEsModuleStamp(expr))
      return (
        cjsEsModuleStampObjectWrite(lowerer, stmtNode) ?? {
          kind: "block",
          body: [],
          loc: locOf(expr),
        }
      );
  }
  // Statement-position `delete` — the two honest receivers: process.env
  // keys (unsetenv(3) — later reads and spawned children observe the
  // removal, exactly Node) and PURE index-signature records (an overflow
  // Map delete; hybrids fence — a declared struct slot cannot be
  // removed). JS's boolean result is constant true in these shapes, and
  // statement position discards it anyway; value-position deletes keep
  // the expression fence.
  if (ts.isDeleteExpression(expr)) return lowerDeleteStatement(lowerer, expr);
  // Statement-position `void e` — the fire-and-forget idiom (`void
  // poll();`, `void main();` — lint-visible "I meant to drop this
  // promise"): the operand evaluates for effect and the undefined result
  // is unobservable here, so it lowers as the operand statement itself.
  // Value-position `void` keeps the syntax fence (a standalone undefined
  // VALUE needs a union slot to live in).
  if (ts.isVoidExpression(expr)) return lowerExprStatement(lowerer, expr.expression);
  if (ts.isBinaryExpression(expr)) {
    const opKind = expr.operatorToken.kind;
    // Statement-position comma (`({} = a, [] = a);`, `i++, j++` in a
    // for-incrementor): every operand runs for effect in source order and
    // every value is discarded — one ordered block of the operand statement
    // lowerings. Chains associate left, so the operands are one left spine:
    // walk it iteratively instead of recursing through `expr.left`, whose
    // frame per operand overflows on the long chains generated JavaScript
    // contains. Each operand still lowers through this entry, in source
    // order, so the other operand lowerings are unchanged.
    if (opKind === ts.SyntaxKind.CommaToken) {
      const operands: ts.Expression[] = [expr.right];
      let left: ts.Expression = expr.left;
      for (;;) {
        while (ts.isParenthesizedExpression(left)) left = left.expression;
        if (!ts.isBinaryExpression(left) || left.operatorToken.kind !== ts.SyntaxKind.CommaToken)
          break;
        operands.push(left.right);
        left = left.left;
      }
      operands.push(left);
      operands.reverse();
      return {
        kind: "block",
        body: operands.map((operand) => lowerExprStatement(lowerer, operand)),
        loc: locOf(expr),
      };
    }
    if (
      opKind === ts.SyntaxKind.EqualsToken ||
      (opKind >= ts.SyntaxKind.FirstCompoundAssignment &&
        opKind <= ts.SyntaxKind.LastCompoundAssignment)
    ) {
      const urlWrite = lowerUrlAssignment(lowerer, expr);
      if (urlWrite) return { kind: "exprStmt", expr: urlWrite, loc: locOf(expr) };
    }
    if (opKind === ts.SyntaxKind.EqualsToken) {
      // `console.log = replacement` / `console[key] = replacement`: the
      // override map direct console calls and named member reads consult
      // (console-overrides.ts). Element targets reach the same hook in
      // lowerElementWrite.
      if (
        (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
        isConsoleMemberTarget(lowerer, expr.left)
      )
        return {
          kind: "exprStmt",
          expr: consoleMemberWriteExpr(lowerer, expr.left, expr.right, locOf(expr)),
          loc: locOf(expr),
        };
      // A write through `Date.prototype` or one of its members keeps its
      // fence: the prototype value is a read surface (property-access.ts).
      if (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left))
        fenceDatePrototypeWrite(lowerer, expr.left);
      const staticPrivateWrite = lowerStaticPrivateAssignment(lowerer, expr);
      if (staticPrivateWrite)
        return { kind: "exprStmt", expr: staticPrivateWrite, loc: locOf(expr) };
      // `fn.constructor = value` on a function value in JavaScript.
      if (ts.isPropertyAccessExpression(expr.left)) {
        const own = lowerFunctionConstructorWrite(lowerer, expr.left, expr.right);
        if (own) return { kind: "exprStmt", expr: own, loc: locOf(expr) };
      }
      // A member of a module whose exports object some code takes is
      // written through that object (cjs-exports-object-value.ts).
      if (ts.isPropertyAccessExpression(expr.left) && !isTopLevelCjsExportStatement(expr)) {
        const viaObject = lowerCjsExportsObjectWrite(
          lowerer,
          expr.left,
          expr.right,
          cjsExportMemberWriteGlobalOf(lowerer, expr.left),
        );
        if (viaObject) return { kind: "exprStmt", expr: viaObject, loc: locOf(expr) };
      }
      const callableWrite = lowerNativeFunctionAssignment(lowerer, expr);
      if (callableWrite) return { kind: "exprStmt", expr: callableWrite, loc: locOf(expr) };
      // Expando function members (`foo.bar = 12`, `foo[SYM] = v` on a
      // module-level function/callable const): the write is the closure's
      // own-property table store, like any other callable member; the
      // read-only function members keep their fault fence.
      if (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left))
        fenceReadonlyExpandoWrite(lowerer, expr.left);
      {
        const dereferenced = lowerDereferencedElementWrite(lowerer, expr);
        if (dereferenced) return dereferenced;
      }
      if (ts.isElementAccessExpression(expr.left)) {
        // req.headers[name] = value — the headers object Node mutates.
        const headerWrite = lowerHttpReqHeaderWrite(lowerer, expr.left, expr.right, locOf(expr));
        if (headerWrite) return headerWrite;
        return lowerer.lowerElementWrite(expr);
      }
      if (ts.isPropertyAccessExpression(expr.left)) {
        fenceNodeModuleMutation(lowerer, expr.left, "assignment");
        // `signal.onabort = handler` on a typed AbortSignal.
        {
          const abortWrite = lowerAbortHandlePropertyWrite(lowerer, expr.left, expr.right);
          if (abortWrite) return { kind: "exprStmt", expr: abortWrite, loc: locOf(expr) };
        }
        {
          const perfWrite = lowerPerfHandlerWrite(lowerer, expr.left, expr.right);
          if (perfWrite) return { kind: "exprStmt", expr: perfWrite, loc: locOf(expr) };
        }
        // The writable Event accessors on Event subclass instances.
        {
          const eventWrite = lowerEventObjectPropertyWrite(lowerer, expr.left, expr.right);
          if (eventWrite) return { kind: "exprStmt", expr: eventWrite, loc: locOf(expr) };
        }
        // Native arrays have a writable length property. The runtime grows
        // by creating holes and truncates with RC-aware removal; keep this
        // as a statement operation so invalid lengths can use the normal
        // pending-exception path.
        if (!expr.left.questionDotToken && expr.left.name.text === "length") {
          const arrayType = lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression));
          if (arrayType?.kind === "array") {
            const arr = lowerer.lowerExpr(expr.left.expression);
            // A JavaScript value keeps its array as a checked-dynamic value
            // when its declared `Array` type reaches it that way (a parameter
            // of an untyped source): the write is the dynamic property write
            // Node's `length` set makes, with the array-length rules the
            // runtime applies, not a native array operation on storage this
            // value does not have.
            if (arr.type.kind === "dyn") {
              return {
                kind: "exprStmt",
                expr: lowerDynMemberAssignment(lowerer, expr, arr),
                loc: locOf(expr),
              };
            }
            if (arr.type.kind !== "array") {
              lowerer.unsupported(
                "SC1090",
                expr.left.expression,
                "writing the length of an array-typed value without native array storage",
              );
            }
            const length = lowerer.lowerExprExpecting(expr.right, F64);
            return { kind: "arraySetLength", arr, length, loc: locOf(expr) };
          }
        }
        // `process.env.NAME = v` — setenv(3): later env reads and spawned
        // children observe the write, exactly Node. Values are strings
        // (Node stringifies everything; a non-string RHS fences instead
        // of diverging from Node). The computed-key form lands in
        // lowerElementWrite.
        // The same setenv for a value HELD from process.env (`const env =
        // process.env; env.X = v`): the hold aliases the live table, as
        // Node's does.
        if (
          !expr.left.questionDotToken &&
          (lowerer.isProcessEnv(expr.left.expression) ||
            heldEnvValueType(lowerer, expr.left.expression) !== null)
        ) {
          const loc = locOf(expr);
          const key: IrExpr = {
            kind: "strLit",
            value: expr.left.name.text,
            type: STRING,
            loc: locOf(expr.left.name),
          };
          refuseDefinedEnvWrite(lowerer, key, expr.left);
          // Node ToStrings the assigned value (a Symbol throws).
          if (lowerer.mapTypeOf(lowerer.typeOf(expr.right))?.kind === "string") {
            const value = lowerer.lowerExpr(expr.right);
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "process.envSet", args: [key, value], type: VOID, loc },
              loc,
            };
          }
          const value = lowerer.lowerExprExpecting(expr.right, DYN);
          return {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "process.envSetDyn", args: [key, value], type: VOID, loc },
            loc,
          };
        }
        if (expr.left.expression.kind === ts.SyntaxKind.SuperKeyword) {
          // `super.x = v`: the base chain's SETTER, called directly over
          // this method's own `this` — super dispatch is static in JS.
          return lowerer.lowerSuperAccessorWrite(expr.left, expr.right, locOf(expr));
        }

        // wrapper.close = fn — the net.Server close-override idiom
        // (routed to lower-server; the generic fences stay for
        // everything else).
        {
          const closeOverride = lowerServerCloseOverrideAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (closeOverride) return closeOverride;
        }
        // req.method / req.url / req.headers — IncomingMessage's own data
        // properties (util/dev/server.ts builds a request this way).
        {
          const reqProp = lowerHttpReqPropertyAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (reqProp) return reqProp;
        }
        // res.statusCode = 404 / res.statusMessage = "..." — Node's
        // writable ServerResponse properties (same routing).
        {
          const resProp = lowerHttpResPropertyAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (resProp) return resProp;
        }
        // server.timeout / keepAliveTimeout / headersTimeout /
        // requestTimeout — the writable numeric http.Server fields.
        {
          const timeoutProp = lowerHttpServerTimeoutAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (timeoutProp) return timeoutProp;
        }
        // server.maxConnections / server.maxHeadersCount /
        // server.maxRequestsPerSocket — writable server limits.
        {
          const capProp = lowerNetServerMaxConnectionsAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (capProp) return capProp;
        }
        // request.maxHeadersCount — the client's header-line budget.
        {
          const clientLimit = lowerHttpClientMaxHeadersCountAssignment(
            lowerer,
            expr.left,
            expr.right,
            locOf(expr),
          );
          if (clientLimit) return clientLimit;
        }
        // `N.x = v` — a namespace-qualified write: exported `let`
        // members are module globals, so the qualified spelling assigns
        // exactly like the bare one inside the namespace body.
        if (!expr.left.questionDotToken) {
          const nsT = nsWritableTarget(lowerer, expr.left);
          if (nsT) {
            const value = lowerer.lowerExprExpecting(expr.right, nsT.type);
            return { kind: "assign", localId: nsT.id, value, loc: locOf(expr) };
          }
        }
        // `C.x = v` — a static-field write through the DECLARING class's
        // own name: the field's module global assigns. Writes through a
        // SUBCLASS name (`D.x = v` creates an OWN property on D in JS —
        // different storage) and through class VALUES (the same dynamic
        // story) are named fences instead of an incorrect global write.
        if (
          !expr.left.questionDotToken &&
          (ts.isIdentifier(expr.left.expression) ||
            expr.left.expression.kind === ts.SyntaxKind.ThisKeyword)
        ) {
          // The receiver must BE the class exactly (its name, or a
          // const binding holding a class expression) — a general class
          // VALUE could hold a subclass, where JS creates an own
          // property instead of writing this storage.
          const classInfo = lowerer.exactClassOfReceiver(expr.left.expression);
          if (classInfo) {
            const data = classStaticDataFor(
              lowerer,
              classInfo,
              expr.left.name.text,
              locOf(expr.left),
            );
            if (data) {
              const loc = locOf(expr);
              const key: IrExpr = { kind: "strLit", value: expr.left.name.text, type: STRING, loc };
              const value = lowerer.lowerExprExpecting(expr.right, DYN);
              return {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.keySet",
                  args: [data, key, value],
                  type: VOID,
                  loc,
                },
                loc,
              };
            }
            // `C.x = v` where the static `x` is an accessor: the setter runs.
            {
              const viaSetter = staticAccessorWrite(
                lowerer,
                classInfo,
                expr.left.name.text,
                expr.right,
                expr.left,
                locOf(expr),
              );
              if (viaSetter) return { kind: "exprStmt", expr: viaSetter, loc: locOf(expr) };
            }
            const found = lowerer.findStaticOn(classInfo, expr.left.name.text);
            if (found?.field !== undefined) {
              if (found.declarer !== classInfo) {
                lowerer.unsupported(
                  "SC1090",
                  expr.left,
                  `assigning the inherited static '${expr.left.name.text}' through a subclass name (JS creates an OWN property on the subclass — assign through '${found.declarer.def.jsName ?? found.declarer.def.name}' instead)`,
                );
              }
              if (found.field.readonly) {
                lowerer.unsupported(
                  "SC1090",
                  expr.left,
                  `assigning the readonly static '${expr.left.name.text}'`,
                );
              }
              const value = lowerer.lowerExprExpecting(expr.right, found.field.type);
              return { kind: "assign", localId: found.field.globalId, value, loc: locOf(expr) };
            }
          } else {
            const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression));
            // A runtime-provided class (`Error.stackTraceLimit = 0`) keeps
            // its static lowering below.
            if (recvT?.kind === "classval" && !lowerer.classes.get(recvT.className)?.def.runtime) {
              // A static write through a class VALUE: sound exactly when
              // the value can only BE the declaring class — a LEAF class
              // (no strict descendants can flow into the slot, so JS's
              // own-property creation lands on the declarer) whose OWN
              // field it is. That is the decorator-mutates-statics shape
              // (`t.count = 0` inside `@count`). Everything else keeps
              // the pointed dynamic-story fences.
              const vInfo = lowerer.classes.get(recvT.className);
              const vFound = vInfo ? lowerer.findStaticOn(vInfo, expr.left.name.text) : null;
              if (
                vInfo &&
                vFound?.field !== undefined &&
                vFound.declarer === vInfo &&
                vInfo.subclasses.length === 0 &&
                !vFound.field.readonly
              ) {
                const value = lowerer.lowerExprExpecting(expr.right, vFound.field.type);
                return { kind: "assign", localId: vFound.field.globalId, value, loc: locOf(expr) };
              }
              if (vInfo && vFound?.field !== undefined && vFound.field.readonly) {
                lowerer.unsupported(
                  "SC1090",
                  expr.left,
                  `assigning the readonly static '${expr.left.name.text}'`,
                );
              }
              lowerer.unsupported(
                "SC1090",
                expr.left,
                `assigning the static '${expr.left.name.text}' through a class value (JS creates an OWN property on the runtime class — assign through the declaring class's name${vInfo && vInfo.subclasses.length > 0 ? ", which subclasses here" : ""})`,
              );
            }
          }
        }
        // `h.onDone = cb` on a CHECKED-DYNAMIC receiver (a JS `let h =
        // {}` evolving object, an implicit-any param, a dyn member
        // chain): the dyn keyed write — the value converts INTO dyn
        // (closures box), the runtime sets the member on OBJ receivers
        // and throws Node's TypeErrors on the rest. The receiver is
        // PROBED (tryLowerExpression) and claimed exactly when it lowers to
        // dyn; typed receivers keep their own lowerings and fences. A
        // private name is the field of its class (fieldTarget).
        if (!expr.left.questionDotToken && !ts.isPrivateIdentifier(expr.left.name)) {
          const recv = tryLowerExpression(lowerer, expr.left.expression);
          if (recv && recv.type.kind === "dyn") {
            // A member added to a promise the program made (`const p = new
            // Promise(...) as Promise<T> & { settle(value: T): void };
            // p.settle = ...`): Node adds it to the promise object, and a
            // compiled promise holds no members of its own. The statement
            // evaluates its right-hand side and then throws the refusal by
            // name, so a write that never runs costs the program nothing.
            if (holdsCompiledPromise(lowerer, expr.left.expression))
              return compiledPromiseMemberWrite(lowerer, expr.left, expr.right);
            const loc = locOf(expr);
            if (knownDictionaryWrite(lowerer, expr.left.expression, expr.right))
              return {
                kind: "exprStmt",
                expr: lowerKnownDictionaryWrite(
                  lowerer,
                  expr.left.expression,
                  recv,
                  expr.left.name.text,
                  expr.right,
                  loc,
                ),
                loc,
              };
            const key: IrExpr = {
              kind: "strLit",
              value: expr.left.name.text,
              type: STRING,
              loc: locOf(expr.left.name),
            };
            // A fresh literal stored into a member of a checked-identity
            // view is built at the member's declared type and held by
            // reference, so a typed read of the member answers that value
            // (view-literals.ts).
            const value =
              (viewTargetOf(lowerer, lowerer.typeOf(expr.left.expression)) !== null
                ? lowerDeclaredMemberLiteral(lowerer, expr.right)
                : null) ?? lowerer.lowerExprExpecting(expr.right, DYN);
            // A write of `.length` on a TypeScript value whose declared type is an array applies the
            // runtime's array-length rules to an array, where the value at run time is one:
            // `dyn.arrayLengthSet`. The property-bag analysis (int32-slots.ts provenArrayValue)
            // reads the call as an array-only store only where the receiver is proven a real array,
            // so a value that reached an array-typed slot through `any` keeps the class's bag; the
            // feature scan (runtime-features.ts writeArgs) still sees a spelled large length. A
            // JavaScript source's inferred array type does not keep the value an array, so it keeps
            // the generic write.
            const arrayLength =
              expr.left.name.text === "length" &&
              !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
              lowerer.checker.isArrayType(lowerer.typeOf(expr.left.expression));
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: arrayLength ? "dyn.arrayLengthSet" : "dyn.keySet",
                args: [recv, key, value],
                type: VOID,
                loc,
              },
              loc,
            };
          }
        }
        // `events.defaultMaxListeners = v` in STATEMENT position — the
        // module-property write Node validates (the lowerBinary
        // expression twin): the value crosses into the checked-dynamic tree, the runtime
        // ladder throws Node's exact errors, valid numbers apply.
        if (!expr.left.questionDotToken && expr.left.name.text === "defaultMaxListeners") {
          const bi = lowerer.builtinMemberOf(expr.left);
          if (bi && bi.module === "events" && bi.member === "defaultMaxListeners") {
            const loc = locOf(expr);
            const rhs = lowerer.lowerExpr(expr.right);
            if (
              rhs.type.kind === "dyn" ||
              rhs.kind === "unitLit" ||
              lowerer.dynConvertible(rhs.type)
            ) {
              const dynVal: IrExpr =
                rhs.type.kind === "dyn" ? rhs : { kind: "dynFrom", value: rhs, type: DYN, loc };
              return {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "emitter.setDefaultMaxChk",
                  args: [
                    dynVal,
                    { kind: "strLit", value: "defaultMaxListeners", type: STRING, loc },
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              };
            }
          }
        }
        if (
          !expr.left.questionDotToken &&
          lowerer.stdlibGlobalMember(expr.left, "Buffer") === "poolSize"
        ) {
          const loc = locOf(expr);
          const value = lowerer.lowerExprExpecting(expr.right, F64);
          return {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "buffer.setPoolSize", args: [value], type: VOID, loc },
            loc,
          };
        }
        if (
          !expr.left.questionDotToken &&
          lowerer.stdlibGlobalMember(expr.left, "process") === "exitCode"
        ) {
          const loc = locOf(expr);
          // The setter's conversion (a numeric string, '' throwing,
          // null/undefined clearing) decides the static route: numbers
          // take the typed validator, everything else the checked-dynamic
          // conversion.
          const type = lowerer.mapTypeOf(lowerer.typeOf(expr.right));
          if (type?.kind === "f64") {
            const value = lowerer.lowerExprExpecting(expr.right, F64);
            const fn = programReadsExitCode(lowerer)
              ? "process.setExitCodeTracked"
              : "process.setExitCode";
            return {
              kind: "exprStmt",
              expr: { kind: "libCall", fn, args: [value], type: VOID, loc },
              loc,
            };
          }
          const value = lowerer.lowerExprExpecting(expr.right, DYN);
          const fn = programReadsExitCode(lowerer)
            ? "process.setExitCodeDynTracked"
            : "process.setExitCodeDyn";
          return {
            kind: "exprStmt",
            expr: { kind: "libCall", fn, args: [value], type: VOID, loc },
            loc,
          };
        }
        if (!expr.left.questionDotToken) {
          // process.debugPort = port: Node's Int32Value conversion, the
          // 0-or-1024..65535 gate (ERR_OUT_OF_RANGE) and a refused write
          // leaving the previous value.
          if (lowerer.stdlibGlobalMember(expr.left, "process") === "debugPort") {
            const loc = locOf(expr);
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.setDebugPort",
                args: [lowerer.lowerExprExpecting(expr.right, DYN)],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          const flag = lowerer.stdlibGlobalMember(expr.left, "process");
          if (
            flag === "noDeprecation" ||
            flag === "throwDeprecation" ||
            flag === "traceDeprecation" ||
            flag === "traceProcessWarnings"
          ) {
            const loc = locOf(expr);
            const value = lowerer.lowerExprExpecting(expr.right, DYN);
            const slot =
              flag === "noDeprecation"
                ? 0
                : flag === "throwDeprecation"
                  ? 1
                  : flag === "traceDeprecation"
                    ? 2
                    : 3;
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.setDeprecationFlag",
                args: [numLit(slot, loc), value],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          // process.emitWarning = fn: an ordinary writable property. Later
          // process.emitWarning(...) calls, and the warnings Node's own
          // modules emit through process.emitWarning, call the replacement
          // instead (silencing them when it does nothing).
          if (flag === "emitWarning") {
            const loc = locOf(expr);
            let rhs: ts.Expression = expr.right;
            while (
              ts.isParenthesizedExpression(rhs) ||
              ts.isAsExpression(rhs) ||
              ts.isSatisfiesExpression(rhs)
            )
              rhs = rhs.expression;
            const value = lowerer.lowerExprExpecting(rhs, DYN);
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.setEmitWarning",
                args: [value],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          // process.title = name: libuv's uv_set_process_title (the
          // runtime truncates to the original argument area on POSIX).
          if (flag === "title") {
            const loc = locOf(expr);
            // Node ToStrings the assigned value (a Symbol throws).
            if (lowerer.mapTypeOf(lowerer.typeOf(expr.right))?.kind === "string") {
              const value = lowerer.lowerExpr(expr.right);
              return {
                kind: "exprStmt",
                expr: { kind: "libCall", fn: "process.setTitle", args: [value], type: VOID, loc },
                loc,
              };
            }
            const value = lowerer.lowerExprExpecting(expr.right, DYN);
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.setTitleDyn",
                args: [value],
                type: VOID,
                loc,
              },
              loc,
            };
          }
        }
        // `r._read = fn` / `w._write = fn` (and the other underscore
        // methods) on a runtime-stream-rooted receiver: Node's
        // own-property shadow of the prototype method — the runtime
        // callback slot swaps its closure (collection fences subclass
        // fields with these names, so no field target can split-brain).
        {
          const viaStream = lowerStreamUnderscoreAssign(lowerer, expr);
          if (viaStream) return viaStream;
        }
        // `stream.write = fn` on a Transform or PassThrough: the stream's
        // write slot, which every later write and a bound Console reach
        // (lower-stream.ts).
        {
          const viaStream = lowerStreamWriteAssign(lowerer, expr);
          if (viaStream) return viaStream;
        }
        if (
          expr.left.name.text === "lastIndex" &&
          lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression))?.kind === "regex"
        ) {
          const loc = locOf(expr);
          return {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "regex.resetLastIndex",
              args: [
                lowerer.lowerExpr(expr.left.expression),
                lowerer.lowerExprExpecting(expr.right, F64),
              ],
              type: VOID,
              loc,
            },
            loc,
          };
        }
        const unionWrite = lowerUnionFieldWrite(lowerer, expr.left, expr.right);
        if (unionWrite) return { kind: "exprStmt", expr: unionWrite, loc: locOf(expr) };
        // A member only the asserted type declares is refused before any
        // field target: the checker's type names a slot the stored record
        // does not have, so a target built from it addresses a field the
        // receiver's shape lacks. `(view).member` and `view!.member` reach
        // the same refusal as `view.member`.
        assertedOnlyMemberWrite(lowerer, expr.left.expression, expr.left.name.text, expr.left);
        // `fn.name = v` on a typed CALLABLE, the inherited protocol names
        // included: the write creates the own data property JS creates, so
        // it is the closure's table store (callable-properties.ts) even when
        // the value's type only inherits the name (`fn.call = f` shadows
        // Function.prototype.call). Every other target keeps its own path.
        if (!ts.isPrivateIdentifier(expr.left.name)) {
          const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression));
          const callableWrite =
            recvT?.kind === "func" ? callableMemberWriteTarget(lowerer, expr.left, recvT) : null;
          if (callableWrite) {
            const value = lowerer.lowerExprExpecting(expr.right, callableWrite.fieldType);
            return lowerer.fieldSetStmt(callableWrite, value, locOf(expr), expr.left);
          }
        }
        // A member of a baked constants object is read-only in Node
        // (`perf_hooks.constants.NODE_PERFORMANCE_GC_MAJOR = 1` throws its
        // TypeError), and the table's names bake where a source spells
        // them rather than living on the value: the write is refused like
        // any other non-variable. zlib.constants and crypto.constants reach
        // the same refusal below (their readonly fields give no field
        // target).
        if (builtinConstantsModuleOf(lowerer, expr.left.expression) !== null) {
          lowerer.unsupported("SC1090", expr.left, "assignment to non-variables");
        }
        // `process.emit = fn` / `process.reallyExit = fn`: the EventEmitter
        // emission the program replaces (process-overrides.ts).
        {
          const override = processOverrideWrite(lowerer, expr.left, expr.right, locOf(expr));
          if (override !== null) return override;
        }
        // `process.<member> = v` for a member Node's process object does
        // not model: an own property on the process object's extensible
        // table (signal-exit's `process.__signal_exit_emitter__`).
        {
          const expando = processExpandoWrite(lowerer, expr.left, expr.right, locOf(expr));
          if (expando) return { kind: "exprStmt", expr: expando, loc: locOf(expr) };
        }
        const target = lowerer.fieldTarget(expr.left);
        if (target) {
          checkRefusedAccessorWrite(lowerer, target, expr.left.name);
          const value = lowerer.lowerExprExpecting(expr.right, target.fieldType);
          refuseCopiedStore(lowerer, expr.left, target.fieldType, expr.right);
          return lowerer.fieldSetStmt(target, value, locOf(expr), expr.left);
        }
        const callback = lowerClassCallbackAssign(lowerer, expr);
        if (callback) return callback;
        // A write to an ABSTRACT property through an abstract-typed
        // receiver: the read fence's write twin (the declaration is
        // erased at runtime — no shared slot exists to write).
        if (abstractPropertyDeclOf(lowerer, expr.left)) {
          lowerer.unsupported(
            "SC1090",
            expr.left,
            `writing the abstract property '${expr.left.name.text}' through a '${lowerer.checker.typeToString(lowerer.typeOf(expr.left.expression))}'-typed receiver (abstract property declarations are erased at runtime, so no shared slot exists — type the receiver as the concrete class, or declare an abstract accessor pair instead)`,
          );
        }
        if (!expr.left.questionDotToken) {
          const recv = tryLowerExpression(lowerer, expr.left.expression);
          if (
            recv &&
            (recv.type.kind === "dyn" ||
              // A class constructor's `prototype` is non-writable: Node
              // evaluates the receiver and the value, then throws a TypeError
              // from the store. The runtime's class function table keeps the
              // slot non-writable, so the checked store produces exactly that
              // throw (and a plain function held by the slot keeps JS's
              // writable behavior). Compile it instead of refusing the build:
              // the throw happens only where Node's does.
              (expr.left.name.text === "prototype" && recv.type.kind === "classval") ||
              (isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
                recv.type.kind === "union" &&
                lowerer.dynConvertible(recv.type)))
          ) {
            const loc = locOf(expr);
            if (knownDictionaryWrite(lowerer, expr.left.expression, expr.right)) {
              return {
                kind: "exprStmt",
                expr: lowerKnownDictionaryWrite(
                  lowerer,
                  expr.left.expression,
                  recv,
                  expr.left.name.text,
                  expr.right,
                  loc,
                ),
                loc,
              };
            }
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "dyn.keySet",
                args: [
                  lowerer.coerceInto(expr.left.expression, recv, DYN),
                  { kind: "strLit", value: expr.left.name.text, type: STRING, loc },
                  lowerer.lowerExprExpecting(expr.right, DYN),
                ],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          if (recv?.type.kind === "child" && isJsSourceFile(ts.getSourceFileOfNode(expr)))
            return lowerChildPropertyWrite(lowerer, recv, expr.left, expr.right, locOf(expr));
          // `m.label = 1` over a typed handle in JavaScript: an undeclared
          // member name is a property table entry, and so is a member name
          // the program shadows (scr_dyn_handle_props.c). The grant query
          // (a whole-program census) waits for a handle-typed receiver.
          if (
            !lowerer.checker.getPropertyOfType(
              lowerer.typeOf(expr.left.expression),
              expr.left.name.text,
            ) ||
            (recv !== null &&
              TYPED_HANDLE_KINDS.has(recv.type.kind) &&
              handleMemberGranted(lowerer, expr.left.expression, expr.left.name.text))
          ) {
            const boxed = boxedHandleReceiver(lowerer, recv);
            if (boxed)
              return lowerHandlePropertyWrite(
                lowerer,
                boxed,
                { kind: "strLit", value: expr.left.name.text, type: STRING, loc: locOf(expr) },
                expr.right,
                locOf(expr),
              );
          }
          // `err.code = v` on an Error value (`err as Error & { code?:
          // string }`): typed reads come from the runtime error's code
          // slot, so the write lands there. A value that is not statically
          // a string checks at runtime: strings take the slot, anything
          // else clears it and stays a dynamic own property. The
          // system-error members (errno, syscall, path, dest) read
          // through the checked-dynamic node and keep the dynamic write, as
          // do JavaScript files, whose reads use that node too.
          // A class that keeps `code` itself (a field, or a name declared
          // without storage by an index signature or a `declare` field,
          // which it reads from the instance's checked-dynamic view) takes
          // the write there too (the fallback below), whatever view of the
          // instance spells it.
          const instanceOwnsCode =
            recv?.type.kind === "object" && classHoldsOwnCode(lowerer, recv.type.className);
          if (
            !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
            recv?.type.kind === "object" &&
            lowerer.isErrorRootedClass(recv.type.className) &&
            expr.left.name.text === "code" &&
            !instanceOwnsCode
          ) {
            const loc = locOf(expr);
            // A receiver typed as a base class can hold an instance of a
            // class that keeps `code` itself (a field, or an own property
            // of the instance): that instance takes the write through its
            // checked-dynamic view, every other error through the slot.
            const holders = classesHoldingOwnCode(lowerer, recv.type.className);
            if (holders.length > 0) {
              const target = lowerer.declareHiddenLocal("%codeTarget", recv.type);
              const written = lowerer.declareHiddenLocal("%codeValue", DYN);
              const targetRef = (): IrExpr => varRef(target.id, recv.type, loc);
              const writtenRef = (): IrExpr => varRef(written.id, DYN, loc);
              const isHolder = holders
                .map((className): IrExpr => ({
                  kind: "instanceOf",
                  value: targetRef(),
                  className,
                  type: BOOL,
                  loc,
                }))
                .reduce((acc, test) => ({
                  kind: "logical",
                  op: "||",
                  left: acc,
                  right: test,
                  type: BOOL,
                  loc,
                }));
              const viaInstance: IrStmt = {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.keySet",
                  args: [
                    lowerer.coerceToExpected(targetRef(), DYN),
                    { kind: "strLit", value: "code", type: STRING, loc },
                    writtenRef(),
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              };
              const viaSlot: IrStmt = {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "error.setCodeDyn",
                  args: [targetRef(), writtenRef()],
                  type: VOID,
                  loc,
                },
                loc,
              };
              // One expression holds both locals for as long as the write
              // needs them.
              return {
                kind: "exprStmt",
                expr: {
                  kind: "seqExpr",
                  stmts: [
                    { kind: "varDecl", localId: target.id, init: recv, loc },
                    {
                      kind: "varDecl",
                      localId: written.id,
                      init: lowerer.lowerExprExpecting(expr.right, DYN),
                      loc,
                    },
                    { kind: "if", cond: isHolder, then: [viaInstance], else_: [viaSlot], loc },
                  ],
                  result: { kind: "boolLit", value: true, type: BOOL, loc },
                  type: BOOL,
                  loc,
                },
                loc,
              };
            }
            const stringValue = isStringTyped(lowerer.typeOf(expr.right));
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: stringValue ? "error.setCode" : "error.setCodeDyn",
                args: [recv, lowerer.lowerExprExpecting(expr.right, stringValue ? STRING : DYN)],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          if (recv?.type.kind === "object" && recv.type.className === "%Error") {
            const loc = locOf(expr);
            return {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "dyn.keySet",
                args: [
                  lowerer.coerceToExpected(recv, DYN),
                  { kind: "strLit", value: expr.left.name.text, type: STRING, loc },
                  lowerer.lowerExprExpecting(expr.right, DYN),
                ],
                type: VOID,
                loc,
              },
              loc,
            };
          }
          if (recv && isDynTypedRefType(recv.type)) {
            const info = lowerer.classes.get(recv.type.className);
            if (
              info &&
              !info.def.runtime &&
              !info.builtinError &&
              !info.builtinEmitter &&
              !info.builtinStream &&
              !isCompiledPrototypeMember(lowerer, info, expr.left.name.text)
            ) {
              const loc = locOf(expr);
              return {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.keySet",
                  args: [
                    lowerer.coerceToExpected(recv, DYN),
                    { kind: "strLit", value: expr.left.name.text, type: STRING, loc },
                    lowerer.lowerExprExpecting(expr.right, DYN),
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              };
            }
          }
        }
        // Dot WRITE to an undeclared key of an index-signature shape:
        // the same deliberate fence as the dotted read, with the same
        // fix in the message (brackets are the index-signature form).
        const recvIr = lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression));
        if (recvIr?.kind === "record") {
          const shape = lowerer.shapes.get(recvIr.shapeId);
          if (
            shape?.indexValue &&
            shape.fields.length === 0 &&
            declaredMemberOf(lowerer, expr.left.expression, expr.left.name.text)
          ) {
            // A declared member of a literal stored as a pure index-signature
            // record (dictSpreadLiteralShape): a keyed write of that key.
            const loc = locOf(expr);
            const obj = lowerer.lowerExpr(expr.left.expression);
            if (obj.type.kind === "record") {
              const value = lowerer.intoIndexValueSlot(
                lowerer.lowerExprExpecting(expr.right, shape.indexValue),
                shape.indexValue,
                expr.right,
              );
              return {
                kind: "recordKeySet",
                obj,
                shapeId: obj.type.shapeId,
                key: { kind: "strLit", value: expr.left.name.text, type: STRING, loc },
                value,
                loc,
              };
            }
          }
          if (
            shape?.indexValue &&
            !shape.fields.some(
              (f) => f.name === (expr.left as ts.PropertyAccessExpression).name.text,
            )
          ) {
            lowerer.unsupported(
              "SC1090",
              expr.left,
              `dot writes to index-signature keys (spell it r["${expr.left.name.text}"] = v — brackets are the index-signature form)`,
            );
          }
        }
      }
      if (ts.isObjectLiteralExpression(expr.left) || ts.isArrayLiteralExpression(expr.left)) {
        // Destructuring ASSIGNMENT to existing bindings:
        // `({ dir, port } = await discoverState());`, `[a, b = 0, ...rest] = t` —
        // the RHS evaluates once into a hidden temp, then each target
        // assigns in source order (the assignment twin of
        // lowerDestructuringDecl); lowerDestructuringAssignParts has the
        // full supported-forms contract.
        const parts = lowerDestructuringAssignParts(lowerer, expr.left, expr.right, locOf(expr));
        return { kind: "block", body: parts.stmts, loc: locOf(expr) };
      }
      // `exports.x = v` inside a function updates the member's export
      // global (cjs-exports-object.ts).
      if (ts.isPropertyAccessExpression(expr.left)) {
        const g = cjsExportMemberWriteGlobalOf(lowerer, expr.left);
        if (g) {
          const loc = locOf(expr);
          // A `void 0` preamble write whose every continuing path assigns
          // this export later, in a slot that cannot hold undefined, is
          // elided instead of trapping at load; an effectful `void` operand
          // still runs.
          {
            const preamble = cjsVoidInitPreambleTargets(expr);
            if (preamble !== null && cjsVoidInitTargetsElidable(lowerer, preamble.targets))
              return cjsVoidInitElision(lowerer, preamble, loc);
          }
          const value = lowerer.lowerExprExpecting(expr.right, g.type);
          if (!lowerer.hasCjsConditionalExportMirrors(g.id)) {
            const assign: IrStmt = { kind: "assign", localId: g.id, value, loc };
            const memberName = expr.left.name?.text ?? "";
            const mirror = (source: IrExpr): IrStmt[] =>
              cjsPartialExportMirror(
                lowerer,
                ts.getSourceFileOfNode(expr),
                memberName,
                source,
                expr.right,
                loc,
              );
            const pending = mirror(value);
            if (pending.length === 0) return assign;
            // One evaluation of the written value, both stores read the
            // hidden local.
            if (isSafeToRepeat(value)) return { kind: "block", body: [assign, ...pending], loc };
            const tmp = lowerer.declareHiddenLocal("%exportValue", value.type);
            const stored = varRef(tmp.id, value.type, loc);
            return {
              kind: "block",
              body: [
                { kind: "varDecl", localId: tmp.id, init: value, loc },
                { kind: "assign", localId: g.id, value: stored, loc },
                ...mirror(stored),
              ],
              loc,
            };
          }
          // A module that chose this table for its own `module.exports` while
          // it ran answers Node's shared exports object: the member keeps
          // following the write. The temp keeps the RHS evaluated once.
          const tmp = lowerer.declareHiddenLocal("%exportValue", value.type);
          const stored = varRef(tmp.id, value.type, loc);
          return {
            kind: "block",
            body: [
              { kind: "varDecl", localId: tmp.id, init: value, loc },
              { kind: "assign", localId: g.id, value: stored, loc },
              ...lowerer.cjsConditionalExportMirrorStmts(g.id, stored, expr.right, loc),
            ],
            loc,
          };
        }
      }
      // process.stdout.write = fn (and stderr): replace the stream object's
      // write slot. Every later write to the stream — console output, typed
      // write calls (programPatchesStdio), runtime writers — goes through it.
      if (ts.isPropertyAccessExpression(expr.left) && expr.left.name.text === "write") {
        const recv = expr.left.expression;
        const stream = ts.isPropertyAccessExpression(recv)
          ? lowerer.stdlibGlobalMember(recv, "process")
          : null;
        if (stream === "stdout" || stream === "stderr") {
          const loc = locOf(expr);
          return {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.keySet",
              args: [
                {
                  kind: "libCall",
                  fn: "process.stdioSlot",
                  args: [numLit(stream === "stdout" ? 1 : 2, loc)],
                  type: DYN,
                  loc,
                },
                strLit("write", locOf(expr.left.name)),
                lowerer.lowerExprExpecting(expr.right, DYN),
              ],
              type: VOID,
              loc,
            },
            loc,
          };
        }
      }
      // A member write on a process stream value (`out.write = fn` where
      // `out: NodeJS.WriteStream` holds stdout or stderr, `out.columns =
      // 132`): a write on the stream object the value names, as a write
      // through `process.stdin` already is. The object keeps `write` (the
      // slot above); a member it does not keep is refused by name when the
      // statement runs.
      if (
        ts.isPropertyAccessExpression(expr.left) &&
        !expr.left.questionDotToken &&
        !ts.isPrivateIdentifier(expr.left.name) &&
        !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        lowerer.mapTypeOf(lowerer.typeOf(expr.left.expression))?.kind === "procStream"
      ) {
        const out = lowerer.lowerExpr(expr.left.expression);
        if (out.type.kind === "procStream") {
          const loc = locOf(expr);
          return {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.keySet",
              args: [
                lowerer.coerceToExpected(out, DYN),
                strLit(expr.left.name.text, locOf(expr.left.name)),
                lowerer.lowerExprExpecting(expr.right, DYN),
              ],
              type: VOID,
              loc,
            },
            loc,
          };
        }
      }
      // A dotted write of a property the static type does not declare
      // (`__expected.index = 0` on a string[] literal, `record.extra = v`)
      // in a JavaScript source file: JavaScript creates an own property on
      // the object, and the checked-dynamic layer is where such properties
      // live — the array's named-property table and a record's live view
      // keep them, and both refreshes and later reads see them (the write
      // twin of the member read's `dynKeyGet` fallback). A name the static
      // type DOES declare keeps its own lowering: a typed read would bypass
      // the added property, so the explicit fence stays.
      if (
        ts.isPropertyAccessExpression(expr.left) &&
        !expr.left.questionDotToken &&
        !ts.isPrivateIdentifier(expr.left.name) &&
        isJsSourceFile(ts.getSourceFileOfNode(expr))
      ) {
        const recv = tryLowerExpression(lowerer, expr.left.expression);
        if (
          recv &&
          recv.type.kind !== "dyn" &&
          lowerer.jsDynamicMemberTarget(recv.type) &&
          !lowerer.checker.getSymbolAtLocation(expr.left)
        ) {
          const loc = locOf(expr);
          return {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.keySet",
              args: [
                lowerer.coerceToExpected(recv, DYN),
                { kind: "strLit", value: expr.left.name.text, type: STRING, loc },
                lowerer.lowerExprExpecting(expr.right, DYN),
              ],
              type: VOID,
              loc,
            },
            loc,
          };
        }
      }
      if (ts.isPropertyAccessExpression(expr.left) && !expr.left.questionDotToken) {
        const undeclared = anyAssertedUndeclaredWrite(lowerer, expr.left);
        if (undeclared !== null) lowerer.unsupported("SC1090", expr.left, undeclared);
      }
      if (ts.isPropertyAccessExpression(expr.left) && !ts.isPrivateIdentifier(expr.left.name)) {
        const built = packageBuiltWithoutMember(
          lowerer,
          expr.left.expression,
          expr.left.name.text,
          "writing",
        );
        if (built !== null) lowerer.unsupported("SC1090", expr.left, built);
      }
      if (!ts.isIdentifier(expr.left)) {
        lowerer.unsupported("SC1090", expr.left, "assignment to non-variables");
      }
      const splitAssign = splitRequireAssignmentOf(lowerer, expr);
      if (splitAssign !== null) {
        const init = lowerer.requireInitStmt(splitAssign.spec, splitAssign.call);
        const body: IrStmt[] = init === null ? [] : [init];
        // A split binding of a partial cycle module keeps the exports
        // object this require answered, not the target's later one.
        const capture = lowerer.checker.getSymbolAtLocation(expr.left);
        const owned =
          capture === undefined ? undefined : lowerer.cjsPartialRequireObjects.get(capture);
        const exportsThis = owned === undefined ? undefined : lowerer.cjsExportsThis.get(owned.dep);
        if (owned !== undefined && exportsThis !== undefined)
          body.push({
            kind: "assign",
            localId: owned.object.id,
            value: { kind: "varRef", localId: exportsThis.id, type: DYN, loc: locOf(expr) },
            loc: locOf(expr),
          });
        return { kind: "block", body, loc: locOf(expr) };
      }
      const target = lowerer.resolveWritable(expr.left);
      if (!target) {
        const write = strictUndeclaredWriteValue(lowerer, expr.left, expr.right, locOf(expr));
        if (write !== null) return { kind: "exprStmt", expr: write, loc: locOf(expr) };
        lowerer.rejectUnresolved(
          expr.left,
          `assignment to '${expr.left.text}' (not a writable local or module global)`,
        );
      }
      const value = lowerer.lowerExprExpecting(expr.right, target.type);
      refuseCopiedStore(lowerer, expr.left, target.type, expr.right);
      const runtimeOptionalRoot = lowerer.runtimeOptionalRootOf(target);
      if (lowerer.runtimeOptionalStorageLocals.has(runtimeOptionalRoot))
        lowerer.runtimeOptionalLocals.add(runtimeOptionalRoot);
      return { kind: "assign", localId: target.id, value, loc: locOf(expr) };
    }
    if (
      opKind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
      opKind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
      opKind === ts.SyntaxKind.BarBarEqualsToken
    ) {
      return {
        kind: "exprStmt",
        expr: lowerShortCircuitAssignment(lowerer, expr),
        loc: locOf(expr),
      };
    }
    const compound = COMPOUND_ASSIGN_OPS[opKind];
    if (compound !== undefined) {
      // Desugar `x op= e` to `x = x op e` — reads x before e, like JS.
      if (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left))
        fenceDatePrototypeWrite(lowerer, expr.left);
      if (ts.isElementAccessExpression(expr.left)) {
        // `this[kLimit] += v` — a declared symbol-keyed class field is
        // the dotted compound in element spelling. Array and byte-view
        // elements use the sequenced indexed compound path.
        if (symbolFieldInfo(lowerer, expr.left)) {
          return lowerer.lowerFieldCompound(expr.left, compound, expr.right, locOf(expr));
        }
        return lowerElementCompoundStatement(lowerer, expr, compound);
      }
      if (ts.isPropertyAccessExpression(expr.left)) {
        // `N.x += v` — the namespace-qualified spelling of a module-
        // global compound assign (nsWritableTarget resolves the member's
        // global; everything else keeps the field path). Expando function
        // members (`foo.count += 1`) are callable-member table data.
        if (!expr.left.questionDotToken) {
          fenceReadonlyExpandoWrite(lowerer, expr.left);
          // A static accessor whose getter/setter pair can lower takes the
          // field-compound path below; anything else keeps the named fence.
          if (staticAccessorFieldTarget(lowerer, expr.left) === null)
            fenceStaticAccessorUpdate(lowerer, expr.left);
          const nsT = nsWritableTarget(lowerer, expr.left);
          if (nsT) return lowerCompoundToTarget(lowerer, expr, compound, nsT);
        }
        return lowerer.lowerFieldCompound(expr.left, compound, expr.right, locOf(expr));
      }
      if (!ts.isIdentifier(expr.left)) {
        lowerer.unsupported("SC1090", expr.left, "assignment to non-variables");
      }
      const target = lowerer.resolveWritable(expr.left);
      if (!target) {
        const compoundWrite = strictUndeclaredCompound(
          lowerer,
          expr.left,
          expr,
          compound,
          locOf(expr),
        );
        if (compoundWrite !== null)
          return { kind: "exprStmt", expr: compoundWrite, loc: locOf(expr) };
        const referenceError = strictUndeclaredWriteExpr(lowerer, expr.left, locOf(expr));
        if (referenceError !== null)
          return {
            kind: "block",
            body: [{ kind: "exprStmt", expr: referenceError, loc: locOf(expr) }],
            loc: locOf(expr),
          };
        lowerer.rejectUnresolved(
          expr.left,
          `assignment to '${expr.left.text}' (not a writable local or module global)`,
        );
      }
      return lowerCompoundToTarget(lowerer, expr, compound, target);
    }
    if (
      opKind >= ts.SyntaxKind.FirstCompoundAssignment &&
      opKind <= ts.SyntaxKind.LastCompoundAssignment
    ) {
      lowerer.unsupported("SC1090", expr, "this compound assignment operator");
    }
  }
  if (
    (ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)) &&
    (expr.operator === ts.SyntaxKind.PlusPlusToken ||
      expr.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    if (ts.isPropertyAccessExpression(expr.operand) || ts.isElementAccessExpression(expr.operand)) {
      fenceDatePrototypeWrite(lowerer, expr.operand);
      // Statement and value positions share ToNumeric and reference order.
      // Namespace globals retain their direct binding path below.
      if (ts.isPropertyAccessExpression(expr.operand))
        fenceReadonlyExpandoWrite(lowerer, expr.operand);
      const binding = ts.isPropertyAccessExpression(expr.operand)
        ? nsWritableTarget(lowerer, expr.operand)
        : null;
      if (binding) return lowerIncDecToTarget(lowerer, expr, binding);
      return {
        kind: "exprStmt",
        expr: lowerIncDec(lowerer, expr, ts.isPrefixUnaryExpression(expr)),
        loc: locOf(expr),
      };
    }
    // Statement position only: pre/post distinction is unobservable, so
    // numeric bindings retain the simple `x = x ± 1` loop form.
    if (!ts.isIdentifier(expr.operand)) {
      lowerer.unsupported("SC1090", expr.operand, "increment/decrement of non-variables");
    }
    const target = lowerer.resolveWritable(expr.operand);
    if (!target) lowerer.unsupported("SC1090", expr.operand, "increment/decrement of this target");
    return lowerIncDecToTarget(lowerer, expr, target);
  }
  // A DISCARDED pure read/call over the standard-library globals: Node
  // evaluates it and throws the value away with zero observable effect,
  // so the statement lowers to nothing. Value positions keep every
  // fence — only the discard makes these exact.
  if (droppedPureStdlibStatement(lowerer, expr)) {
    return { kind: "block", body: [], loc: locOf(expr) };
  }
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    // A right operand without a value (`skip || (flag ? warnA() : warnB())`,
    // where both arms are void calls) leaves the logical nothing to join:
    // it is the branch `if (!skip) ...` wherever its result is discarded,
    // a for loop's initializer and update included.
    if (needsNoValue(lowerer, expr.right)) return lowerLogicalBranch(lowerer, expr);
    if (stmtNode !== undefined && ts.isExpressionStatement(stmtNode))
      return lowerDiscardedLogical(lowerer, expr);
  }
  const value = lowerer.lowerExpr(expr);
  // A bare unit-literal statement (`undefined;`): a pure no-op in JS,
  // and the IR has no bare-unit VALUE outside a union wrap — drop it
  // instead of tripping the validator's bare-unitLit rule.
  if (value.kind === "unitLit") return { kind: "block", body: [], loc: locOf(expr) };
  return { kind: "exprStmt", expr: value, loc: locOf(expr) };
}

/** A discarded `a && b` / `a || b` statement (the minifier's `if`). The
 * value form lowers first, exactly as before. Only when it fails on the
 * logical's own result type — the operands have no common representation
 * (jose's `(!m || m[4] && m[1]) && invalid()` joins a boolean, a string
 * and undefined into the checker's `string`) — does the statement lower
 * as the control flow it is: `if (a) b;` / `if (!a) b;`, a condition test
 * that needs no result value. Diagnostics outside the statement, and
 * internal errors, keep the original failure. */
function lowerDiscardedLogical(lowerer: Lowerer, expr: ts.BinaryExpression): IrStmt {
  const diagsBefore = lowerer.diags.length;
  try {
    const value = lowerer.lowerExpr(expr);
    if (value.kind === "unitLit") return { kind: "block", body: [], loc: locOf(expr) };
    return { kind: "exprStmt", expr: value, loc: locOf(expr) };
  } catch (e) {
    // A probe (a capture buffer is active) keeps its failure: its owner
    // picks another lowering, exactly as before.
    if (!(e instanceof PoisonError) || lowerer.diagSink !== null) throw e;
    const added = lowerer.diags.slice(diagsBefore);
    const file = ts.getSourceFileOfNode(expr).fileName;
    const start = ts.tokenStartOfNode(expr);
    const local =
      added.length > 0 &&
      added.every(
        (d) =>
          d.code !== "SC9001" &&
          d.loc.file === file &&
          d.loc.start >= start &&
          d.loc.end <= expr.end,
      );
    if (!local) throw e;
    lowerer.diags.length = diagsBefore;
  }
  return lowerLogicalBranch(lowerer, expr);
}

/** True when the discarded `expr` needs no value: its type maps to void,
 * or it is a logical or comma expression whose last operand needs none. A
 * discarded logical whose right operand needs no value lowers as a branch
 * that runs the operand as a statement. */
function needsNoValue(lowerer: Lowerer, expr: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.CommaToken)
  )
    return needsNoValue(lowerer, expr.right);
  // A conditional whose arms produce no value (`tag ? warnA() : flag ?
  // warnB() : warnC()`): the checker may spell the whole expression `any`
  // through one arm (`value && (warnB(), warnC())` with an untyped
  // `value`), so the type test below cannot see the void join. Its value
  // is discarded in statement position either way, and the value form
  // would build a void ternary the IR cannot hold.
  if (ts.isConditionalExpression(expr)) {
    // A never-returning arm keeps the conditional's void-type fallback: the
    // statement form is not this early return's to claim (each arm may be
    // any non-void shape there), so leave those conditionals to the caller's
    // value-form path and its control-flow retry.
    const neverArm = (arm: ts.Expression): boolean => {
      let value = arm;
      while (ts.isParenthesizedExpression(value)) value = value.expression;
      if (ts.isConditionalExpression(value))
        return neverArm(value.whenTrue) || neverArm(value.whenFalse);
      return (lowerer.typeOf(value).flags & ts.TypeFlags.Never) !== 0;
    };
    if (neverArm(expr.whenTrue) || neverArm(expr.whenFalse)) return false;
    return needsNoValue(lowerer, expr.whenTrue) && needsNoValue(lowerer, expr.whenFalse);
  }
  const type = lowerer.typeOf(expr);
  return (
    (type.flags & (ts.TypeFlags.Void | ts.TypeFlags.TypeParameter)) !== 0 &&
    lowerer.mapTypeOf(type)?.kind === "void"
  );
}

/** `a && b` as `if (a) b;` and `a || b` as `if (!a) b;`, with `b` lowered
 * as a statement under the narrowing `a` gives it. */
function lowerLogicalBranch(lowerer: Lowerer, expr: ts.BinaryExpression): IrStmt {
  const and = expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
  const cond = lowerer.lowerCondition(expr.left);
  if (cond.kind === "boolLit") {
    return cond.value === and
      ? lowerExprStatement(lowerer, expr.right)
      : { kind: "block", body: [], loc: locOf(expr) };
  }
  const right = (): IrStmt[] =>
    lowerer.narrowingAliases(aliasTypeofNarrows(lowerer, expr.left, and), () =>
      and
        ? withRuntimeOptionalNarrowed(lowerer, runtimeOptionalTrueIds(lowerer, expr.left), () => [
            lowerExprStatement(lowerer, expr.right),
          ])
        : [lowerExprStatement(lowerer, expr.right)],
    );
  return and
    ? { kind: "if", cond, then: right(), else_: [], loc: locOf(expr) }
    : { kind: "if", cond, then: [], else_: right(), loc: locOf(expr) };
}

/** True for a statement-position expression whose evaluation cannot be
 * observed once the value is discarded:
 *   - a property/element READ (`?.` included) whose receiver IS a
 *     standard-library global (`Array.toString;`, `Array["toString"];`,
 *     `global.x;`) — builtin globals have no effectful getters, and an
 *     element key must itself be side-effect-free;
 *   - a CALL of a lowered PURE method on `Array.prototype` /
 *     `String.prototype` with side-effect-free arguments
 *     (`Array.prototype.slice(0, 1);` — slice over the shared EMPTY
 *     prototype array/string allocates a copy Node discards too).
 * The receiver must be the GLOBAL itself (name + provenance, via
 * stdlibGlobalNameOf) — user shadows and computed receivers keep their
 * ordinary lowerings and fences. */
function droppedPureStdlibStatement(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (ts.isCallExpression(expr)) {
    const callee = withoutParentheses(expr.expression);
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (!PURE_PROTOTYPE_METHODS.has(callee.name.text)) return false;
    const proto = withoutParentheses(callee.expression);
    if (!ts.isPropertyAccessExpression(proto) || proto.name.text !== "prototype") return false;
    if (!isStdlibMember(lowerer, proto) || !isStdlibMember(lowerer, callee)) return false;
    const root = stdlibGlobalNameOf(lowerer, withoutParentheses(proto.expression));
    if (root !== "Array" && root !== "String") return false;
    return expr.arguments.nodes.every((a) => sideEffectFreeOptionValue(a));
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return stdlibGlobalNameOf(lowerer, withoutParentheses(expr.expression)) !== null;
  }
  if (ts.isElementAccessExpression(expr)) {
    return (
      stdlibGlobalNameOf(lowerer, withoutParentheses(expr.expression)) !== null &&
      sideEffectFreeOptionValue(expr.argumentExpression)
    );
  }
  return false;
}

/** The prototype-receiver methods the discard rule accepts: each is pure
 * (no receiver mutation, no user code — a fresh value from an empty
 * receiver) at every arity the lib declares. */
const PURE_PROTOTYPE_METHODS: ReadonlySet<string> = new Set([
  "slice",
  "concat",
  "indexOf",
  "includes",
  "toString",
  "valueOf",
]);

/** The shared tail of statement-position `x++` / `x--` over a resolved
 * variable/global target (pre/post is unobservable there): the
 * `x = x ± 1` desugar, serving the bare-identifier form and the
 * namespace-qualified spelling (`N.x++`). */
function lowerIncDecToTarget(
  lowerer: Lowerer,
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  target: { id: string; type: IrType },
): IrStmt {
  const loc = locOf(expr);
  const op = expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
  const readTarget: IrExpr = { kind: "varRef", localId: target.id, type: target.type, loc };
  if (target.type.kind !== "f64")
    return { kind: "exprStmt", expr: lowerIncDecTarget(lowerer, expr, target, false), loc };
  const computed: IrExpr = {
    kind: "bin",
    op,
    left: readTarget,
    right: { kind: "numLit", value: 1, type: F64, loc },
    type: F64,
    loc,
  };
  return { kind: "assign", localId: target.id, value: computed, loc };
}

/** The shared tail of `x op= e` over a resolved variable/global target —
 * desugared to `x = x op e` (x read before e, like JS). Serves the bare-
 * identifier form and the namespace-qualified spelling (`N.x += v`),
 * whose target is the member's module global. */
function lowerCompoundToTarget(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  compound: CompoundOp,
  target: { id: string; type: IrType },
): IrStmt {
  return {
    kind: "assign",
    localId: target.id,
    value: lowerCompoundValueToTarget(lowerer, expr, compound, target),
    loc: locOf(expr),
  };
}

/** `({ a, b: x } = e);`, `[a, b = 0, ...rest] = xs;` — destructuring
 * assignment to EXISTING writable bindings, statement position, from a
 * PRE-LOWERED source: for-of expression heads hand the per-iteration
 * element in directly (no RHS expression exists there, so
 * checked-dynamic sources fence — V8's TypeError spells the source
 * text). Plain assignment statements ride
 * lowerDestructuringAssignParts, which keeps the RHS expression for
 * that spelling. */
export function lowerDestructuringAssign(
  lowerer: Lowerer,
  target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
  init: IrExpr,
  blame: ts.Node,
  loc: SrcLoc,
): IrStmt {
  const parts = destructuringAssignInto(lowerer, target, init, null, blame, loc);
  return { kind: "block", body: parts.stmts, loc };
}

/** An object pattern whose first element has a default and a static key
 * (`{ a = 1 }`, `{ a: b = 1 }`): V8 reads that key without checking the
 * source first, so a null or undefined source throws the read's TypeError. */
function firstReadsWithDefault(pattern: ts.ObjectBindingPattern): boolean {
  const first = pattern.elements.nodes[0];
  return (
    first !== undefined &&
    first.dotDotDotToken === undefined &&
    first.initializer !== undefined &&
    !(first.propertyName !== undefined && ts.isComputedPropertyName(first.propertyName))
  );
}

/** The read of the first key of a pattern that `firstReadsWithDefault`
 * accepts, over a dyn source: on null or undefined it throws the read's
 * TypeError, as V8 does. Null when the key has no static name. */
function firstKeyRead(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
  source: () => IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  const { firstProp } = firstPatternProp(lowerer, pattern);
  if (firstProp === undefined) return null;
  return {
    kind: "dynKeyGet",
    key: { kind: "strLit", value: firstProp, type: STRING, loc },
    value: source(),
    type: DYN,
    loc,
  };
}

/** The first property V8 names in an object pattern's destructuring
 * TypeError ("Cannot destructure property 'a' of ..."): an identifier,
 * string or numeric first key. A computed first key, a rest element or
 * an empty pattern takes the bare (source-only) form. */
function firstPatternProp(
  lowerer: Lowerer,
  pattern: ts.ObjectBindingPattern,
): { firstProp?: string } {
  const first = pattern.elements.nodes[0];
  const firstKey =
    first === undefined || first.dotDotDotToken !== undefined
      ? undefined
      : (first.propertyName ?? first.name);
  const firstProp =
    firstKey === undefined || ts.isComputedPropertyName(firstKey)
      ? undefined
      : (patternKeyNameOf(lowerer, firstKey as ts.PropertyName) ?? undefined);
  return firstProp !== undefined ? { firstProp } : {};
}

/** True when an object assignment pattern's first property reads with a
 * default (`({ a = 1 } = v)`, `({ a: b = 1 } = v)`). V8 then lets the
 * keyed read throw ("Cannot read properties of null (reading 'a')")
 * instead of the pattern's RequireObjectCoercible check, the same way
 * `firstReadsWithDefault` skips the declaration's check. A computed first
 * key does not: its key expression is evaluated after the pattern's check,
 * so the check still throws first. */
function firstAssignReadsWithDefault(target: ts.ObjectLiteralExpression): boolean {
  const first = target.properties.nodes[0];
  if (first === undefined) return false;
  if (ts.isShorthandPropertyAssignment(first))
    return first.objectAssignmentInitializer !== undefined;
  return (
    ts.isPropertyAssignment(first) &&
    !ts.isComputedPropertyName(first.name) &&
    ts.isBinaryExpression(first.initializer) &&
    first.initializer.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** Parentheses and the type-only wrappers are not part of the emitted
 * JavaScript expression V8 prints. */
function withoutTypeWrappers(e: ts.Expression): ts.Expression {
  let x = e;
  while (
    ts.isParenthesizedExpression(x) ||
    ts.isAsExpression(x) ||
    ts.isSatisfiesExpression(x) ||
    ts.isTypeAssertion(x) ||
    ts.isNonNullExpression(x)
  ) {
    x = x.expression;
  }
  return x;
}

/** V8's spelling of a destructuring RHS in its TypeError message
 * ("Cannot destructure 'a' as it is undefined.") — plain identifiers
 * spell their name (parens unwrap), `this`, property chains and
 * identifier or numeric element reads spell their source, awaited and
 * yielded values spell "(intermediate value)", and calls append an
 * ellipsis to a supported callee spelling, with a function or arrow
 * literal callee reading as "(intermediate value)". Other CallPrinter
 * forms keep a fence. */
function destrSpellingOf(rhs: ts.Expression): string | null {
  // Parentheses and the type-only wrappers are not part of the emitted
  // JavaScript expression V8 prints.
  const e = withoutTypeWrappers(rhs);
  if (ts.isIdentifier(e)) return e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return "this";
  // V8 prints an awaited or yielded operand as "(intermediate value)".
  if (ts.isAwaitExpression(e) || ts.isYieldExpression(e)) return "(intermediate value)";
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken) {
    const base = destrSpellingOf(e.expression);
    return base === null ? null : `${base}.${e.name.text}`;
  }
  // `table[key]` and `list[0]`; V8 prints a numeric key in its canonical
  // number form (`o[1.50]` reads "o[1.5]"), and a string key as a property
  // name with its text decoded (`o["a.b"]` and `o[\`a.b\`]` read "o.a.b").
  // The message builder takes the source spelling as a C string, so a key
  // holding NUL keeps the refusal.
  if (ts.isElementAccessExpression(e) && !e.questionDotToken) {
    const base = destrSpellingOf(e.expression);
    const key = e.argumentExpression;
    if (base === null) return null;
    if (ts.isIdentifier(key)) return `${base}[${key.text}]`;
    if (ts.isNumericLiteral(key)) return `${base}[${String(Number(key.text))}]`;
    if (
      (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) &&
      !key.text.includes("\0")
    )
      return `${base}.${key.text}`;
    return null;
  }
  if (ts.isCallExpression(e) && !e.questionDotToken) {
    // A call whose callee is a function or arrow literal reads as V8's
    // placeholder for an expression with no source spelling of its own
    // ("(intermediate value)(...)"), which is what an inline IIFE
    // destructuring source gets in Node.
    const callee = destrSpellingOf(e.expression);
    if (callee !== null) return `${callee}(...)`;
    return intermediateValueCallee(e.expression) ? "(intermediate value)(...)" : null;
  }
  return null;
}

/** True for a callee V8's CallPrinter renders as the intermediate-value
 * placeholder instead of reading source text: a function or arrow
 * literal. */
function intermediateValueCallee(e: ts.Expression): boolean {
  const callee = withoutTypeWrappers(e);
  return ts.isFunctionExpression(callee) || ts.isArrowFunction(callee);
}

/** True when an expression is a `null` literal once parentheses and the
 * type-only wrappers are removed — the one source V8's destructuring
 * TypeErrors name without a spelling ("Cannot destructure property 'a'
 * of 'null' as it is null."). */
function isNullLiteralSource(e: ts.Expression): boolean {
  return withoutTypeWrappers(e).kind === ts.SyntaxKind.NullKeyword;
}

/** Destructuring ASSIGNMENT (existing bindings — the declaration twin is
 * lowerDestructuringDecl): the RHS evaluates ONCE into a hidden temp,
 * each target assigns in source order, and the parts' VALUE is the
 * temp — JS's assignment-expression value is the RHS value, so the same
 * parts serve statement position (block) and expression position
 * (seqExpr). Object patterns cover shorthand/renamed identifier targets
 * over record sources and checked-dynamic sources (keyed reads behind
 * V8's exact RequireObjectCoercible TypeError); array patterns cover
 * identifier targets with optional defaults over arrays, tuples, and
 * checked-dynamic sources (dynIterN's GetIterator semantics), elisions,
 * a sole leading rest whose operand is itself an array pattern
 * (`[...[a, b = 0]] = t` consumes the same elements as the inner
 * pattern alone), and the EMPTY patterns (`({} = e)` requires object-
 * coercibility, `[] = e` requires iterability — both pure for sources
 * whose static type already proves it). Object patterns over record
 * sources take defaults (`{ x = 1 }` — the undefined-arm test against
 * the TARGET's own type) and rest (`{ ...bar }` — the unconsumed fields
 * pack into a fresh record, JS's CopyDataProperties stance); array
 * patterns take defaults everywhere (arrays carry the bounds test JS's
 * past-the-end undefined demands) and rest packing the tail fresh
 * (array slices, tuple tails). Nesting, computed keys, and member
 * targets keep fences. */
export function lowerDestructuringAssignParts(
  lowerer: Lowerer,
  target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
  rhs: ts.Expression,
  loc: SrcLoc,
): { stmts: IrStmt[]; value: IrExpr } {
  if (ts.isArrayLiteralExpression(target)) {
    lowerer.fenceStaticHeadersIteration(rhs);
  } else {
    lowerer.fenceFetchObjectAssignment(target, rhs);
  }
  return destructuringAssignInto(lowerer, target, lowerer.lowerExpr(rhs), rhs, rhs, loc);
}

/** The shared assignment-destructuring core: `init` is the once-lowered
 * source, `rhs` its source EXPRESSION when one exists (null for
 * pre-lowered sources — for-of expression heads — where V8's
 * source-spelling TypeError machinery cannot apply), `blame` the node
 * fences point at. */
function destructuringAssignInto(
  lowerer: Lowerer,
  target: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
  init: IrExpr,
  rhs: ts.Expression | null,
  blame: ts.Node,
  loc: SrcLoc,
): { stmts: IrStmt[]; value: IrExpr } {
  if (init.type.kind === "union") {
    const source = lowerer.declareHiddenLocal("%destrSource", init.type);
    const out: IrStmt[] = [{ kind: "varDecl", localId: source.id, init, loc }];
    const value = varRef(source.id, init.type, loc);
    const present = patternSourceValue(
      lowerer,
      value,
      ts.isArrayLiteralExpression(target),
      out,
      loc,
    );
    if (!typeEquals(present.type, init.type)) {
      const sub = destructuringAssignInto(lowerer, target, present, rhs, blame, loc);
      return { stmts: [...out, ...sub.stmts], value };
    }
  }
  // Two sources in JS files keep fences naming the truth: a STDLIB
  // GLOBAL (`({ subtle } = globalThis.crypto)`) — the declaration path
  // binds member values into FRESH bindings, but assignment targets
  // carry their own checker-typed slots — and an IR string the checker
  // does not type as a string, which the string lowerings below would
  // read as text. Empty
  // patterns stay pure (RequireObjectCoercible/GetIterator hold for
  // globals and strings alike).
  {
    const patternEmpty = ts.isObjectLiteralExpression(target)
      ? target.properties.nodes.length === 0
      : target.elements.nodes.length === 0;
    if (!patternEmpty && rhs !== null && isJsSourceFile(ts.getSourceFileOfNode(rhs))) {
      const globalName = stdlibGlobalNameOf(lowerer, rhs);
      if (globalName !== null) {
        lowerer.unsupported(
          "SC1031",
          blame,
          `destructuring assignment from the builtin global '${globalName}' (bind the members with a const destructuring declaration instead)`,
        );
      }
      if (init.type.kind === "string" && !checkerStringSource(lowerer, rhs)) {
        lowerer.unsupported(
          "SC1031",
          blame,
          ts.isArrayLiteralExpression(target)
            ? `array destructuring assignment from non-array values (the source is '${lowerer.checker.typeToString(lowerer.typeOf(rhs))}'-typed)`
            : `destructuring assignment from non-record values (the source is '${lowerer.checker.typeToString(lowerer.typeOf(rhs))}'-typed)`,
        );
      }
    }
  }
  // A unit-typed source in a JavaScript file (`[a] = null`,
  // `({ a } = undefined)`): the declaration path's reasoning — the IR has
  // no standalone unit value, so the hidden temp takes the
  // checked-dynamic form instead, where the array path's GetIterator and
  // the object path's RequireObjectCoercible throw Node's TypeError
  // before any target assigns.
  const unitSource =
    (init.type.kind === "nullT" || init.type.kind === "undefinedT" || init.type.kind === "void") &&
    rhs !== null &&
    isJsSourceFile(ts.getSourceFileOfNode(rhs))
      ? init.type.kind === "void"
        ? "undefinedT"
        : (init.type.kind as "nullT" | "undefinedT")
      : null;
  if (unitSource !== null) init = lowerer.coerceToExpected(init, DYN);
  const tmp = lowerer.declareHiddenLocal("%destr", init.type);
  const out: IrStmt[] = [{ kind: "varDecl", localId: tmp.id, init, loc }];
  const tmpRef = (): IrExpr => ({ kind: "varRef", localId: tmp.id, type: init.type, loc });
  const value = tmpRef();
  // A literal source of this statement (an array literal for an array
  // pattern, an object literal for an object pattern) is evaluated in full
  // before the first target is assigned, and no target can name the new
  // value: what each target receives does not depend on the writes.
  let source = rhs;
  while (source !== null && ts.isParenthesizedExpression(source)) source = source.expression;
  const literalSource =
    source !== null &&
    (ts.isArrayLiteralExpression(target)
      ? ts.isArrayLiteralExpression(source)
      : ts.isObjectLiteralExpression(source));
  const assignTarget = (
    targetNode: ts.Expression,
    targetBlame: ts.Node,
    dflt: ts.Expression | null,
    valueOf: (targetT: IrType | null) => IrExpr,
  ): void =>
    lowerAssignTargetInto(lowerer, out, targetNode, targetBlame, dflt, valueOf, literalSource);
  if (ts.isArrayLiteralExpression(target)) {
    lowerArrayAssignInto(lowerer, out, target, tmpRef, blame, loc, literalSource);
    return { stmts: out, value };
  }
  if (init.type.kind === "dyn") {
    // V8's exact destructuring TypeError (it names the SOURCE and, for
    // non-empty patterns, the first property), then keyed reads — GetV
    // answers undefined for absent members and primitive receivers.

    // An RHS that is ITSELF a destructuring assignment (`({} = {x} = a)`)
    // already proved the value coercible — its own pattern threw first
    // if it wasn't — so the outer check is dead code and needs no
    // spelling.
    let rhsInner = rhs;
    while (rhsInner !== null && ts.isParenthesizedExpression(rhsInner))
      rhsInner = rhsInner.expression;
    const checkedByInner =
      rhsInner !== null &&
      ts.isBinaryExpression(rhsInner) &&
      rhsInner.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isObjectLiteralExpression(rhsInner.left) || ts.isArrayLiteralExpression(rhsInner.left));
    if (!checkedByInner && rhs !== null && !firstAssignReadsWithDefault(target)) {
      const spelling =
        destrSpellingOf(rhs) ??
        (unitSource === "nullT" && isNullLiteralSource(rhs) ? "null" : null);
      if (spelling === null) {
        lowerer.unsupported(
          "SC1031",
          blame,
          "destructuring assignment from a checked-dynamic source whose expression spelling is unsupported (use a variable, ordinary property chain, or ordinary call)",
        );
      }
      // The first property V8 names in the message follows the assignment
      // path's key rule, spelled the same way the declaration path spells
      // it: an identifier, string or numeric first key (canonical
      // ToPropertyKey form) names itself, while a computed first key, a
      // rest element or an empty pattern takes the bare source-only form.
      let firstProp: string | undefined;
      const p0 = target.properties.nodes[0];
      if (p0 !== undefined) {
        if (ts.isShorthandPropertyAssignment(p0)) {
          firstProp = patternKeyNameOf(lowerer, p0.name) ?? undefined;
        } else if (ts.isPropertyAssignment(p0) && !ts.isComputedPropertyName(p0.name)) {
          firstProp = patternKeyNameOf(lowerer, p0.name) ?? undefined;
        }
      }
      out.push({
        kind: "exprStmt",
        expr: {
          kind: "dynDestrCheck",
          value: tmpRef(),
          spelling,
          ...(firstProp !== undefined ? { firstProp } : {}),
          type: init.type,
          loc,
        },
        loc,
      });
    }
    for (const prop of target.properties.nodes) {
      const piece = destructAssignPiece(lowerer, prop);
      const propLoc = locOf(prop);
      let read: IrExpr = {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: piece.field, type: STRING, loc: propLoc },
        value: tmpRef(),
        type: DYN,
        loc: propLoc,
      };
      if (piece.dflt !== undefined) {
        // `{ x = 1 }` / `{ x: y = 1 }`: the default fires on the undefined
        // read and is evaluated lazily, exactly the declaration path's
        // checked-dynamic default.
        const readTmp = lowerer.declareHiddenLocal("%destr", DYN);
        out.push({ kind: "varDecl", localId: readTmp.id, init: read, loc: propLoc });
        const readRef: IrExpr = { kind: "varRef", localId: readTmp.id, type: DYN, loc: propLoc };
        read = {
          kind: "ternary",
          cond: { kind: "dynTest", test: "undefined", value: readRef, type: BOOL, loc: propLoc },
          then: lowerer.coerceInto(piece.dflt, lowerer.lowerExpr(piece.dflt), DYN),
          else_: readRef,
          type: DYN,
          loc: propLoc,
        };
      }
      out.push({
        kind: "assign",
        localId: piece.target.id,
        value: lowerer.coerceInto(prop, read, piece.target.type),
        loc: propLoc,
      });
    }
    if (rhs === null && target.properties.nodes.length === 0) {
      // A pattern with no reads still owes the source's own coercion, and a
      // PRE-LOWERED source (`for ({} of …)`) has no source text: V8 reads
      // the value instead of spelling it ("Cannot read properties of null").
      for (const unit of ["null", "undefined"] as const) {
        out.push({
          kind: "if",
          cond: { kind: "dynTest", test: unit, value: tmpRef(), type: BOOL, loc },
          then: [
            {
              kind: "exprStmt",
              expr: nodeThrowExpr(1, "", `Cannot read properties of ${unit}`, VOID, loc),
              loc,
            },
          ],
          else_: null,
          loc,
        });
      }
    }
    return { stmts: out, value };
  }
  if (target.properties.nodes.length === 0) {
    // `({} = e)`: RequireObjectCoercible and nothing else. A source the
    // type system already proves non-nullish is a pure no-op past the
    // RHS's own evaluation; possibly-nullish unions would throw in JS
    // and keep a fence.
    if (
      init.type.kind === "union" &&
      (lowerer.unions.get(init.type.unionId)?.arms.some(isUnitType) ?? true)
    ) {
      lowerer.unsupported(
        "SC1031",
        blame,
        "empty-pattern destructuring from a possibly-nullish source (JS throws TypeError when it is null/undefined at runtime — narrow first)",
      );
    }
    return { stmts: out, value };
  }
  // A CLASS-INSTANCE source (`({ a, b } = inst)`): the declaration
  // path's desugar in assignment position — one member read per
  // element, left to right (declared fields read their slots, accessor
  // properties call their getters through the same fieldGetExpr
  // dispatch), defaults against the TARGET's own type, rest packing
  // the remaining instance fields (classInstanceRestValue). Methods
  // and names no class on the chain declares keep the declaration
  // path's named fences.
  if (init.type.kind === "object") {
    const objT = init.type;
    if (!lowerer.classes.get(objT.className)) lowerer.flushDeferredClass(objT.className);
    const info = lowerer.classes.get(objT.className);
    if (info) {
      for (const prop of target.properties.nodes) {
        const propLoc = locOf(prop);
        if (ts.isSpreadAssignment(prop)) {
          let restTo: ts.Expression = prop.expression;
          while (ts.isParenthesizedExpression(restTo)) restTo = restTo.expression;
          const consumed = new Set<string>();
          for (const p of target.properties.nodes) {
            if (ts.isShorthandPropertyAssignment(p)) consumed.add((p.name as ts.Identifier).text);
            else if (ts.isPropertyAssignment(p)) {
              const n = patternKeyNameOf(lowerer, p.name);
              if (n !== null) consumed.add(n);
            }
          }
          if (!ts.isIdentifier(restTo)) {
            assignTarget(restTo, prop, null, (targetT) =>
              classInstanceRestValue(lowerer, prop, tmpRef, objT, info, consumed, targetT),
            );
            continue;
          }
          const targetBinding = lowerer.resolveWritable(restTo);
          if (!targetBinding) {
            lowerer.rejectUnresolved(
              restTo,
              `assignment to '${restTo.text}' (not a writable local or module global)`,
            );
          }
          const packed = classInstanceRestValue(
            lowerer,
            prop,
            tmpRef,
            objT,
            info,
            consumed,
            targetBinding.type,
          );
          out.push({
            kind: "assign",
            localId: targetBinding.id,
            value: lowerer.coerceInto(prop, packed, targetBinding.type),
            loc: propLoc,
          });
          continue;
        }
        const decoded = destructuringPropertyOf(lowerer, prop);
        const { fieldName } = decoded;
        let { bindTo } = decoded;
        const dfltInit = decoded.defaultInit;
        const dflt = dfltInit;
        const readOf = (targetT: IrType | null): IrExpr => {
          const fieldType = info.fields.get(fieldName);
          const getF =
            fieldType === undefined ? lowerer.findMethodOn(info, `get:${fieldName}`) : null;
          const setF =
            fieldType === undefined ? lowerer.findMethodOn(info, `set:${fieldName}`) : null;
          let v: IrExpr;
          if (fieldType !== undefined) {
            v = lowerer.fieldGetExpr(
              {
                container: "class",
                obj: tmpRef(),
                className: objT.className,
                field: fieldName,
                fieldType,
              },
              propLoc,
              prop,
            );
            // A read of a field an untyped delete can remove runs a
            // prototype getter when the field is absent: the default's
            // ternary mentions its operand twice (test + present arm), so
            // evaluate it once, as JS's GetValue does.
            if (dflt && targetT && !isSafeToRepeat(v)) {
              const got = lowerer.declareHiddenLocal("%dget", v.type);
              out.push({ kind: "varDecl", localId: got.id, init: v, loc: propLoc });
              v = { kind: "varRef", localId: got.id, type: v.type, loc: propLoc };
            }
          } else if (getF || setF) {
            v = lowerer.fieldGetExpr(
              {
                container: "accessor",
                obj: tmpRef(),
                className: objT.className,
                field: fieldName,
                fieldType: getF ? getF.sig.ret : setF!.sig.params[0]!.type,
              },
              propLoc,
              prop,
            );
            // A defaulted getter result temps first — the default's
            // ternary mentions its operand twice, and JS calls the
            // getter once per element.
            if (dflt && targetT) {
              const got = lowerer.declareHiddenLocal("%dget", v.type);
              out.push({ kind: "varDecl", localId: got.id, init: v, loc: propLoc });
              v = { kind: "varRef", localId: got.id, type: v.type, loc: propLoc };
            }
          } else {
            lowerer.unsupported(
              "SC1031",
              prop,
              lowerer.findMethodOn(info, fieldName)
                ? `destructuring the method '${fieldName}' (a detached method loses its receiver — call it through the instance)`
                : `destructuring the property '${fieldName}' the class '${info.def.jsName ?? info.def.name}' does not declare`,
            );
          }
          if (dflt && targetT) v = undefArmDefault(lowerer, prop, dflt, v, targetT);
          return v;
        };
        while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
        if (!ts.isIdentifier(bindTo)) {
          assignTarget(bindTo, prop, dfltInit, readOf);
          continue;
        }
        let targetBinding: { id: string; type: IrType } | null;
        if (ts.isShorthandPropertyAssignment(prop)) {
          const valueSymbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
          const local = valueSymbol ? lowerer.resolveKey(valueSymbol, bindTo) : null;
          const g = valueSymbol ? lowerer.globalsBySymbol.get(valueSymbol) : undefined;
          targetBinding = local
            ? { id: local.id, type: local.type }
            : g
              ? { id: g.id, type: g.type }
              : null;
        } else {
          targetBinding = lowerer.resolveWritable(bindTo);
        }
        if (!targetBinding) {
          lowerer.rejectUnresolved(
            bindTo,
            `assignment to '${bindTo.text}' (not a writable local or module global)`,
          );
        }
        out.push({
          kind: "assign",
          localId: targetBinding.id,
          value: lowerer.coerceInto(prop, readOf(targetBinding.type), targetBinding.type),
          loc: propLoc,
        });
      }
      return { stmts: out, value };
    }
  }
  // A STRING source under an object ASSIGNMENT pattern (`({ length: n }
  // = s)`): the declaration path's wrapper rule in assignment position —
  // `length` is the wrapper's one own data property (the strLen
  // intrinsic; a default is dead code — length always exists and is
  // never undefined, so JS never evaluates it either); identifier,
  // property, and element targets ride the shared target plumbing.
  // Methods, unknown names, computed keys, spreads, and accessor
  // properties keep the declaration path's named fences. Callers vetted
  // the source as a checker-typed string.
  if (init.type.kind === "string") {
    for (const prop of target.properties.nodes) {
      const propLoc = locOf(prop);
      if (ts.isSpreadAssignment(prop)) {
        lowerer.unsupported(
          "SC1031",
          prop,
          "rest bindings over string sources (JS packs the wrapper's per-code-unit indices — split with [...s] instead)",
        );
      }
      const decoded = destructuringPropertyOf(lowerer, prop);
      const { fieldName } = decoded;
      let { bindTo } = decoded;
      if (fieldName !== "length") {
        lowerer.unsupported(
          "SC1031",
          prop,
          Object.hasOwn(STR_METHODS, fieldName)
            ? `destructuring the method '${fieldName}' of a string (a detached method loses its receiver — call it through the value)`
            : `destructuring the property '${fieldName}' strings do not carry as data ('length' is the one own data property)`,
        );
      }
      const readOf = (): IrExpr => ({
        kind: "strIntrinsic",
        method: "length",
        receiver: tmpRef(),
        args: [],
        type: F64,
        loc: propLoc,
      });
      while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
      if (!ts.isIdentifier(bindTo)) {
        assignTarget(bindTo, prop, null, readOf);
        continue;
      }
      let targetBinding: { id: string; type: IrType } | null;
      if (ts.isShorthandPropertyAssignment(prop)) {
        const valueSymbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
        const local = valueSymbol ? lowerer.resolveKey(valueSymbol, bindTo) : null;
        const g = valueSymbol ? lowerer.globalsBySymbol.get(valueSymbol) : undefined;
        targetBinding = local
          ? { id: local.id, type: local.type }
          : g
            ? { id: g.id, type: g.type }
            : null;
      } else {
        targetBinding = lowerer.resolveWritable(bindTo);
      }
      if (!targetBinding) {
        lowerer.rejectUnresolved(
          bindTo,
          `assignment to '${bindTo.text}' (not a writable local or module global)`,
        );
      }
      out.push({
        kind: "assign",
        localId: targetBinding.id,
        value: lowerer.coerceInto(prop, readOf(), targetBinding.type),
        loc: propLoc,
      });
    }
    return { stmts: out, value };
  }
  if (init.type.kind !== "record") {
    lowerer.unsupported(
      "SC1031",
      blame,
      init.type.kind === "object"
        ? "destructuring assignment from class instances (read the fields directly — accessors make the desugar observable)"
        : `destructuring assignment from non-record values (the source is ${init.type.kind}-typed)`,
    );
  }
  const srcType = init.type;
  const shape = lowerer.shapes.get(srcType.shapeId);
  if (!shape)
    throw new InternalCompilerError(`lowerer bug: destructuring unknown shape ${srcType.shapeId}`);
  for (const prop of target.properties.nodes) {
    // Shorthand `{ a }` assigns local a from field a; `{ a: x }` assigns
    // x from field a (a PropertyAssignment whose initializer is the
    // target — JS reuses the literal syntax with inverted roles).
    let bindTo: ts.Expression;
    let dfltInit: ts.Expression | null = null;
    if (ts.isSpreadAssignment(prop)) {
      // `{ a, ...bar }`: the fields no OTHER property consumed pack into
      // a fresh record (JS's CopyDataProperties makes a fresh object of
      // copied values too), then assign like any record value.
      let restTo: ts.Expression = prop.expression;
      while (ts.isParenthesizedExpression(restTo)) restTo = restTo.expression;
      const consumed = new Set<string>();
      let computedSibling = false;
      for (const p of target.properties.nodes) {
        if (p === prop) continue;
        if (ts.isShorthandPropertyAssignment(p)) consumed.add((p.name as ts.Identifier).text);
        else if (ts.isPropertyAssignment(p)) {
          const n = patternKeyNameOf(lowerer, p.name);
          if (n !== null) consumed.add(n);
          else if (ts.isComputedPropertyName(p.name)) computedSibling = true;
        }
      }
      const remaining = shape.fields.filter((f) => !consumed.has(f.name));
      const restOrder = shape.declaredOrder?.filter((n) => !consumed.has(n));
      let packed: IrExpr;
      if (shape.indexValue !== undefined) {
        // An INDEX-SIGNATURE source: the `%rec.rest` capture reshape into
        // the source-derived hybrid (its remaining declared fields plus its
        // own overflow slot), exactly the destructuring form's copy.
        if (computedSibling) {
          lowerer.unsupported(
            "SC1031",
            prop,
            "rest bindings beside computed keys (the consumed set is a runtime fact)",
          );
        }
        if (remaining.some((f) => f.name.startsWith("%"))) {
          lowerer.unsupported(
            "SC1031",
            prop,
            "rest bindings over accessor shapes (the entries are closures, not data)",
          );
        }
        fenceIntegerKeyRest(lowerer, prop, remaining);
        const derivedId = lowerer.shapes.intern(
          remaining.map((f) => ({ ...f })),
          false,
          shape.indexValue,
          restOrder,
        );
        if (restOrder !== undefined) {
          lowerer.shapeOrderMetadataFinalizers.push(
            lowerer.shapes.declaredOrderFinalizer(derivedId, restOrder, () =>
              lowerer.shapes
                .get(srcType.shapeId)
                ?.declaredOrder?.filter(
                  (n) => !consumed.has(n) && remaining.some((f) => f.name === n),
                ),
            ),
          );
        }
        const helper = lowerRecordRestCaptureHelper(
          lowerer,
          srcType.shapeId,
          derivedId,
          [...consumed],
          locOf(prop),
        );
        if (helper === null) {
          lowerer.unsupported(
            "SC1031",
            prop,
            "rest bindings over index-signature shapes (the undeclared entries would need overflow packing)",
          );
        }
        packed = {
          kind: "call",
          callee: helper,
          args: [{ kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) }],
          type: { kind: "record", shapeId: derivedId },
          loc: locOf(prop),
        };
      } else {
        const restShapeId = lowerer.shapes.intern(
          remaining.map((f) => ({ ...f })),
          false,
          undefined,
          restOrder,
        );
        if (restOrder !== undefined) {
          lowerer.shapeOrderMetadataFinalizers.push(
            lowerer.shapes.declaredOrderFinalizer(restShapeId, restOrder, () =>
              lowerer.shapes.get(srcType.shapeId)?.declaredOrder?.filter((n) => !consumed.has(n)),
            ),
          );
        }
        packed = lowerer.keyOrder.copy(
          {
            kind: "recordLit",
            fields: remaining.map(
              (f): Extract<IrExpr, { kind: "recordLit" }>["fields"][number] => ({
                name: f.name,
                // A field the source lacks keeps the rest copy absent too.
                value: lowerer.presenceKeepingCopy(
                  { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
                  srcType.shapeId,
                  f.name,
                  {
                    kind: "recordGet",
                    obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
                    shapeId: srcType.shapeId,
                    field: f.name,
                    type: f.type,
                    loc: locOf(prop),
                  },
                  locOf(prop),
                  f,
                ),
              }),
            ),
            type: { kind: "record", shapeId: restShapeId },
            loc: locOf(prop),
          },
          srcType.shapeId,
        );
      }
      /** A CLOSED rest target has nowhere to put the source's undeclared
       * entries; refuse rather than let the coercion drop them. */
      const checkRestTarget = (targetT: IrType | null): void => {
        if (shape.indexValue === undefined || targetT === null) return;
        if (targetT.kind === "dyn") return;
        if (
          targetT.kind === "record" &&
          lowerer.shapes.get(targetT.shapeId)?.indexValue !== undefined
        )
          return;
        lowerer.unsupported(
          "SC1031",
          prop,
          `rest assignments packing an index-signature source into '${lowerer.fmt(targetT)}' (its undeclared keys have no slot)`,
        );
      };
      if (!ts.isIdentifier(restTo)) {
        // `({ a, ...box.rest } = src)` — the rest packs identically and
        // lands through the property/element write machinery.
        assignTarget(restTo, prop, null, (targetT) => {
          checkRestTarget(targetT);
          return packed;
        });
        continue;
      }
      const targetBinding = lowerer.resolveWritable(restTo);
      if (!targetBinding) {
        lowerer.rejectUnresolved(
          restTo,
          `assignment to '${restTo.text}' (not a writable local or module global)`,
        );
      }
      checkRestTarget(targetBinding.type);
      out.push({
        kind: "assign",
        localId: targetBinding.id,
        value: lowerer.coerceInto(prop, packed, targetBinding.type),
        loc: locOf(prop),
      });
      continue;
    }
    const decoded = destructuringPropertyOf(lowerer, prop);
    const fieldName = decoded.fieldName;
    bindTo = decoded.bindTo;
    dfltInit = decoded.defaultInit;
    while (ts.isParenthesizedExpression(bindTo)) bindTo = bindTo.expression;
    if (!ts.isIdentifier(bindTo)) {
      // Nested patterns and property/element targets: the element's
      // value (default applied at the target's own type) lands through
      // the shared non-variable machinery.
      const fieldT = shape.fields.find((f) => f.name === fieldName)?.type;
      const dflt = dfltInit;
      assignTarget(bindTo, prop, dflt, (targetT) => {
        if (!fieldT) {
          // The defaulted read of a field the shape does not carry is
          // always undefined — the default IS the value (the identifier
          // path's rule below).
          if (dflt && targetT) return lowerer.lowerExprExpecting(dflt, targetT);
          lowerer.unsupported(
            "SC1031",
            prop,
            `destructuring the field '${fieldName}' the source shape does not carry`,
          );
        }
        let v: IrExpr = {
          kind: "recordGet",
          obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
          shapeId: srcType.shapeId,
          field: fieldName,
          type: fieldT,
          loc: locOf(prop),
        };
        if (dflt && targetT) v = undefArmDefault(lowerer, prop, dflt, v, targetT);
        return v;
      });
      continue;
    }
    // Shorthand names resolve to the PROPERTY symbol at their location;
    // the VALUE symbol (the binding being assigned) comes from the
    // checker's shorthand-specific query. Renamed targets are ordinary
    // identifier references.
    let targetBinding: { id: string; type: IrType } | null;
    if (ts.isShorthandPropertyAssignment(prop)) {
      const valueSymbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
      const local = valueSymbol ? lowerer.resolveKey(valueSymbol, bindTo) : null;
      const g = valueSymbol ? lowerer.globalsBySymbol.get(valueSymbol) : undefined;
      targetBinding = local
        ? { id: local.id, type: local.type }
        : g
          ? { id: g.id, type: g.type }
          : null;
    } else {
      targetBinding = lowerer.resolveWritable(bindTo);
    }
    if (!targetBinding) {
      lowerer.rejectUnresolved(
        bindTo,
        `assignment to '${bindTo.text}' (not a writable local or module global)`,
      );
    }
    const fieldType = shape.fields.find((f) => f.name === fieldName)?.type;
    if (!fieldType) {
      // A defaulted target over a field the shape does not carry: the
      // read is always undefined, so the default IS the assignment (the
      // declaration path's rule).
      if (dfltInit) {
        out.push({
          kind: "assign",
          localId: targetBinding.id,
          value: lowerer.lowerExprExpecting(dfltInit, targetBinding.type),
          loc: locOf(prop),
        });
        continue;
      }
      lowerer.unsupported(
        "SC1031",
        prop,
        `destructuring the field '${fieldName}' the source shape does not carry`,
      );
    }
    let value: IrExpr = {
      kind: "recordGet",
      obj: { kind: "varRef", localId: tmp.id, type: srcType, loc: locOf(prop) },
      shapeId: srcType.shapeId,
      field: fieldName,
      type: fieldType,
      loc: locOf(prop),
    };
    // `{ x = 1 }`: the default fires exactly when the field holds the
    // undefined arm (JS's rule), against the TARGET binding's own type.
    if (dfltInit) value = undefArmDefault(lowerer, prop, dfltInit, value, targetBinding.type);
    out.push({
      kind: "assign",
      localId: targetBinding.id,
      value: lowerer.coerceInto(prop, value, targetBinding.type),
      loc: locOf(prop),
    });
  }
  return { stmts: out, value };
}

function lowerAssignTargetInto(
  lowerer: Lowerer,
  out: IrStmt[],
  targetNode: ts.Expression,
  blame: ts.Node,
  dflt: ts.Expression | null,
  valueOf: (targetT: IrType | null) => IrExpr,
  /** The pattern's source is a literal of the same statement
   * (destructuringAssignInto): the value this target receives cannot depend
   * on the pattern's own writes. */
  literalSource = false,
  /** The same value read from the source itself at this element's turn,
   * when the source can be (lowerArrayAssignInto); every later element of
   * the pattern is read that way too. */
  liveValueOf?: (targetT: IrType | null) => IrExpr,
): void {
  let t = targetNode;
  while (ts.isParenthesizedExpression(t)) t = t.expression;
  const loc = locOf(t);
  if (ts.isObjectLiteralExpression(t) || ts.isArrayLiteralExpression(t)) {
    if (dflt) {
      lowerer.unsupported(
        "SC1031",
        blame,
        "defaults on nested patterns in destructuring assignment (bind a variable with the default, then destructure it)",
      );
    }
    const sub = destructuringAssignInto(lowerer, t, valueOf(null), null, blame, loc);
    out.push(...sub.stmts);
    return;
  }
  if (ts.isPropertyAccessExpression(t) && !t.questionDotToken) {
    const ft = lowerer.fieldTarget(t);
    if (ft) {
      // The receiver temps FIRST: JS evaluates the target reference
      // before reading the element's value, so a side-effecting
      // receiver (`f().x`) must run before the source read the
      // defaulted value machinery may emit.
      const recv = lowerer.declareHiddenLocal("%dtRecv", ft.obj.type);
      out.push({ kind: "varDecl", localId: recv.id, init: ft.obj, loc });
      const value = lowerer.coerceInto(blame, valueOf(ft.fieldType), ft.fieldType);
      out.push(
        lowerer.fieldSetStmt(
          { ...ft, obj: { kind: "varRef", localId: recv.id, type: ft.obj.type, loc } },
          value,
          loc,
          t,
        ),
      );
      return;
    }
  }
  if (ts.isElementAccessExpression(t) && !t.questionDotToken) {
    const recvT = lowerer.mapTypeOf(lowerer.typeOf(t.expression));
    if (recvT?.kind === "array") {
      const arr = lowerer.lowerExpr(t.expression);
      if (arr.type.kind === "array") {
        const recv = lowerer.declareHiddenLocal("%dtRecv", arr.type);
        out.push({ kind: "varDecl", localId: recv.id, init: arr, loc });
        const index = lowerOptionalIndex(
          lowerer,
          lowerer.lowerExpr(t.argumentExpression),
          locOf(t.argumentExpression),
          t.argumentExpression,
        );
        if (index.type.kind !== "f64") {
          lowerer.unsupported("SC1090", t.argumentExpression, "indexing with non-number keys");
        }
        const idx = lowerer.declareHiddenLocal("%dtIdx", F64);
        out.push({ kind: "varDecl", localId: idx.id, init: index, loc });
        const value = valueOf(recvT.elem);
        const stored = lowerer.declareHiddenLocal("%dtValue", value.type);
        out.push({ kind: "varDecl", localId: stored.id, init: value, loc });
        out.push(
          arrayValueStore(
            lowerer,
            varRef(recv.id, arr.type, loc),
            varRef(idx.id, F64, loc),
            varRef(stored.id, value.type, loc),
            recvT.elem,
            loc,
          ),
        );
        return;
      }
    } else if (recvT?.kind === "bytes") {
      // A typed-array element (`[a[i], b[i]] = [h, l]`): the receiver, then
      // the index, then the value, as the plain element write `b[i] = v`
      // stores it (an f64 the runtime coerces; invalid indices are ignored).
      const arr = lowerer.lowerExpr(t.expression);
      if (arr.type.kind === "bytes") {
        const recv = lowerer.declareHiddenLocal("%dtRecv", arr.type);
        out.push({ kind: "varDecl", localId: recv.id, init: arr, loc });
        const index = lowerer.lowerExpr(t.argumentExpression);
        if (index.type.kind !== "f64") {
          lowerer.unsupported("SC1090", t.argumentExpression, "indexing with non-number keys");
        }
        const idx = lowerer.declareHiddenLocal("%dtIdx", F64);
        out.push({ kind: "varDecl", localId: idx.id, init: index, loc });
        out.push({
          kind: "bytesSet",
          arr: varRef(recv.id, arr.type, loc),
          index: varRef(idx.id, F64, loc),
          value: lowerer.coerceInto(blame, valueOf(F64), F64),
          loc,
        });
        return;
      }
    } else if (recvT?.kind === "record") {
      // Tuple positions and a constant key naming a declared field are
      // field writes (the element-write lowering's own rule); runtime keys
      // keep the fence below.
      const shape = lowerer.shapes.get(recvT.shapeId);
      // The same constant-key resolution a plain keyed write makes: a
      // syntactic literal AND a pure expression whose checker type proves
      // one property name (a literal-typed const, a folded template) spell
      // one key. The declared field must win for both — otherwise the
      // folded key would write an overflow entry that shadows the field and
      // skips the field's own type validation.
      const keyText = lowerer.foldedStringKeyOf(t.argumentExpression);
      const field = keyText !== null ? shape?.fields.find((f) => f.name === keyText) : undefined;
      if (field) {
        const obj = lowerer.lowerExpr(t.expression);
        if (obj.type.kind === "record") {
          const recv = lowerer.declareHiddenLocal("%dtRecv", obj.type);
          out.push({ kind: "varDecl", localId: recv.id, init: obj, loc });
          const value = lowerer.coerceInto(blame, valueOf(field.type), field.type);
          out.push({
            kind: "recordSet",
            obj: { kind: "varRef", localId: recv.id, type: obj.type, loc },
            shapeId: recvT.shapeId,
            field: field.name,
            value,
            loc,
          });
          return;
        }
      }
      if (shape?.indexValue !== undefined) {
        // An index-signature key (`for (dict["k"] of xs)`): the same keyed
        // write `dict["k"] = v` makes, through the overflow entry. A
        // constant key naming no declared field can only hit the overflow,
        // so no collision with a declared field is validated; a runtime
        // key may name any field, so every field must be able to take the
        // index signature's value (the same gate the plain keyed write
        // makes, and a fence rather than an IR the validator rejects).
        const overflowOnly = keyText !== null;
        const writable =
          overflowOnly ||
          (shape.indexValue.kind === "dyn"
            ? shape.fields.every((f) => lowerer.dynConvertible(f.type))
            : shape.fields.every((f) => typeEquals(f.type, shape.indexValue!)));
        if (!writable) {
          lowerer.unsupported(
            "SC1090",
            t,
            `dynamic keyed writes to '${lowerer.fmt(recvT)}' (a declared field's type cannot take the index signature's value at runtime)`,
          );
        }
        const obj = lowerer.lowerExpr(t.expression);
        if (obj.type.kind === "record") {
          const recv = lowerer.declareHiddenLocal("%dtRecv", obj.type);
          out.push({ kind: "varDecl", localId: recv.id, init: obj, loc });
          let key: IrExpr;
          if (keyText !== null) {
            key = { kind: "strLit", value: keyText, type: STRING, loc };
          } else {
            key = lowerer.lowerExpr(t.argumentExpression);
            if (key.type.kind !== "string") {
              lowerer.unsupported("SC1090", t.argumentExpression, "indexing with non-string keys");
            }
            const idx = lowerer.declareHiddenLocal("%dtIdx", STRING);
            out.push({ kind: "varDecl", localId: idx.id, init: key, loc });
            key = varRef(idx.id, STRING, loc);
          }
          const value = lowerer.intoIndexValueSlot(
            valueOf(shape.indexValue),
            shape.indexValue,
            blame,
          );
          out.push({
            kind: "recordKeySet",
            obj: { kind: "varRef", localId: recv.id, type: obj.type, loc },
            shapeId: recvT.shapeId,
            key,
            value,
            ...(overflowOnly ? { overflowOnly: true as const } : {}),
            loc,
          });
          return;
        }
      }
    }
  }
  // A member of a checked-dynamic receiver (an untyped object or array of a
  // JavaScript source: `[o.a, o.b] = [o.b, o.a]`, `[xs[i], xs[j]] = …`):
  // the keyed write an assignment to that member makes. The reference is
  // evaluated before the element's value is read, as for the typed targets
  // above, and the key is coerced at the write.
  if (
    (ts.isElementAccessExpression(t) ||
      (ts.isPropertyAccessExpression(t) && ts.isIdentifier(t.name))) &&
    !t.questionDotToken
  ) {
    const recv = tryLowerExpression(lowerer, t.expression);
    if (recv?.type.kind === "dyn") {
      // Node reads each part of the source at its turn, after the earlier
      // targets were assigned, and this write may reach the source
      // (`[o.list[1], o.list[0]] = o.list`). A literal of the statement is
      // complete before the first write and no target names it; an untyped
      // array is read at this element's turn. Any other source may have
      // been read or copied ahead of the writes.
      const read = literalSource ? valueOf : liveValueOf;
      if (read === undefined) {
        lowerer.unsupported(
          "SC1031",
          targetNode,
          "destructuring assignment into a member of an untyped object from a source that is neither an untyped array nor a literal of the statement (the source's parts may be read or copied before the first write here, where Node reads each one after the previous write: assign from an array or object literal, or write the parts out)",
        );
      }
      const reference = dynMemberReference(lowerer, t, recv, loc);
      out.push(...reference.stmts);
      out.push(reference.store(lowerer.coerceInto(blame, read(DYN), DYN)));
      return;
    }
  }
  lowerer.unsupported(
    "SC1031",
    targetNode,
    "destructuring assignment to targets with no static write form (assign a variable, then write the parts out)",
  );
}

/** The writes a for-of/for-in head's non-declaration target makes for one
 * element (or key): a pre-declared binding, a destructuring assignment, or a
 * member write (a typed field, an array or bytes element, a tuple position,
 * or a checked-dynamic member). The value is read before the target's
 * reference is evaluated, as Node's assignment does after it obtains the
 * iteration value. Null when the target has no static write form. */
export function loopTargetWrites(
  lowerer: Lowerer,
  target: ts.Expression,
): ((value: IrExpr) => IrStmt[]) | null {
  let t: ts.Node = target;
  while (ts.isParenthesizedExpression(t)) t = t.expression;
  const loc = locOf(t);
  if (ts.isObjectLiteralExpression(t) || ts.isArrayLiteralExpression(t))
    return (value) => [
      lowerDestructuringAssign(
        lowerer,
        t as ts.ArrayLiteralExpression | ts.ObjectLiteralExpression,
        value,
        t,
        loc,
      ),
    ];
  if (ts.isIdentifier(t)) {
    const writable = lowerer.resolveWritable(t);
    if (writable === null) return null;
    return (value) => [
      {
        kind: "assign",
        localId: writable.id,
        value: lowerer.coerceInto(t as ts.Expression, value, writable.type),
        loc,
      },
    ];
  }
  if (
    (ts.isPropertyAccessExpression(t) && !t.questionDotToken) ||
    (ts.isElementAccessExpression(t) && !t.questionDotToken)
  )
    return (value) => {
      const out: IrStmt[] = [];
      lowerAssignTargetInto(lowerer, out, t as ts.Expression, t, null, () => value, true);
      return out;
    };
  return null;
}

function destructAssignPiece(
  lowerer: Lowerer,
  prop: ts.ObjectLiteralElementLike,
): { field: string; target: { id: string; type: IrType }; dflt?: ts.Expression } {
  let fieldName: string;
  let bindTo: ts.Expression;
  let dflt: ts.Expression | undefined;
  if (ts.isShorthandPropertyAssignment(prop)) {
    // `{ x = 1 }`: the shorthand's default (the checker's name resolution
    // still answers the outer binding through the shorthand).
    dflt = prop.objectAssignmentInitializer;
    fieldName = (prop.name as ts.Identifier).text;
    bindTo = prop.name as ts.Identifier;
  } else if (ts.isPropertyAssignment(prop)) {
    // Identifier, literal, and foldable computed keys resolve statically.
    const folded = patternKeyNameOf(lowerer, prop.name);
    if (folded === null) {
      lowerer.unsupported(
        "SC1031",
        prop,
        "destructuring assignment with computed keys that do not fold to one property name",
      );
    }
    fieldName = folded ?? "";
    // `{ x: y = 1 }`: a defaulted target, the AssignmentPattern spelling.
    bindTo = prop.initializer;
    if (ts.isBinaryExpression(bindTo) && bindTo.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      dflt = bindTo.right;
      bindTo = bindTo.left;
    }
  } else {
    lowerer.unsupported("SC1031", prop, "destructuring assignment with rest or spread properties");
  }
  if (!ts.isIdentifier(bindTo)) {
    lowerer.unsupported(
      "SC1031",
      bindTo,
      "destructuring assignment to nested patterns or non-variable targets (assign a variable, then write the parts out)",
    );
  }
  let target: { id: string; type: IrType } | null;
  if (ts.isShorthandPropertyAssignment(prop)) {
    const valueSymbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop) ?? null;
    const local = valueSymbol ? lowerer.resolveKey(valueSymbol, bindTo) : null;
    const g = valueSymbol ? lowerer.globalsBySymbol.get(valueSymbol) : undefined;
    target = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
  } else {
    target = lowerer.resolveWritable(bindTo);
  }
  if (!target) {
    lowerer.rejectUnresolved(
      bindTo,
      `assignment to '${bindTo.text}' (not a writable local or module global)`,
    );
  }
  return { field: fieldName, target, ...(dflt !== undefined ? { dflt } : {}) };
}

/** The ARRAY half of destructuring assignment: element assigns from a
 * tuple/array/checked-dynamic source pushed into `out` (see
 * lowerDestructuringAssignParts). Holes skip, defaults carry the array
 * bounds test (JS reads undefined past the end), rest packs the tail
 * fresh (array slices, tuple tails). */
function lowerArrayAssignInto(
  lowerer: Lowerer,
  out: IrStmt[],
  target: ts.ArrayLiteralExpression,
  tmpRef: () => IrExpr,
  blame: ts.Node,
  loc: SrcLoc,
  /** The source is an array literal of this statement (destructuringAssignInto). */
  literalSource = false,
): void {
  let srcType = tmpRef().type;
  // Only an array source can be grown by a target's or a default's side
  // effects; a string splits into a fresh chars array below, and a tuple,
  // bytes, or checked-dynamic source has its own read discipline.
  const sourceCanGrow = srcType.kind === "array";
  // A STRING source (`[a, b] = s`): the declaration path's rule in
  // assignment position — the string iterator's code-point split
  // (str.codePoints, astral characters whole) into a hidden chars array,
  // then the pattern proceeds as an array pattern over string[]
  // (defaults with the bounds test, rest packing the remaining code
  // points, elisions; positions past the last code point inherit the
  // array divergence). The EMPTY pattern skips the split — GetIterator
  // + close, nothing observable — through the iterable early-return
  // below. Callers vetted the source as a checker-typed string.
  if (srcType.kind === "string" && target.elements.nodes.length > 0) {
    const charsT = arrayOf(STRING);
    const chars = lowerer.declareHiddenLocal("%dchars", charsT);
    out.push({
      kind: "varDecl",
      localId: chars.id,
      init: strCharsCall(tmpRef(), loc),
      loc,
    });
    tmpRef = () => ({ kind: "varRef", localId: chars.id, type: charsT, loc });
    srcType = charsT;
  }
  // A sole leading rest whose operand is ITSELF an array pattern
  // (`[...[a, b = 0]] = t`): the rest collects every element, then the
  // inner pattern destructures the collection — over arrays/tuples that
  // consumes exactly the elements the inner pattern alone would, so the
  // unwrap is exact. Identifier rest operands pack in the element loop
  // below.
  let elements: readonly ts.Expression[] = target.elements.nodes;
  if (
    elements.length === 1 &&
    ts.isSpreadElement(elements[0]!) &&
    ts.isArrayLiteralExpression(elements[0]!.expression)
  ) {
    elements = elements[0]!.expression.elements.nodes;
  }
  // The element-read builder per source kind; null when the source
  // cannot destructure.
  const shape = srcType.kind === "record" ? lowerer.shapes.get(srcType.shapeId) : undefined;
  const isTuple = shape?.tuple === true;
  let elemsRef: (() => IrExpr) | null = null;
  // Node reads each element at its turn, after the earlier targets were
  // assigned. The elements read ahead below are those values as long as no
  // assignment can change the source. Once a target that can (a member of
  // an untyped object) is about to be assigned, this element and every
  // later one read the source itself (liveReadOf): an array's iterator
  // reads it by index, so the indexed read is the step. A source that is
  // not an array has no such read and is refused when the statement runs.
  let live = false;
  let liveGuardAt = -1;
  if (srcType.kind === "dyn") {
    // Read the pattern's width through the native iterator with Node's
    // TypeErrors. The empty pattern only validates iterability.
    const iterTmp = lowerer.declareHiddenLocal("%destrIter", srcType);
    out.push({
      kind: "varDecl",
      localId: iterTmp.id,
      init: { kind: "dynIterN", value: tmpRef(), count: elements.length, type: srcType, loc },
      loc,
    });
    liveGuardAt = out.length;
    elemsRef = () => ({ kind: "varRef", localId: iterTmp.id, type: srcType, loc });
  } else if (srcType.kind !== "array" && srcType.kind !== "bytes" && !isTuple) {
    if (
      elements.length === 0 &&
      (srcType.kind === "string" || srcType.kind === "map" || srcType.kind === "set")
    ) {
      // `[] = e` over a statically-iterable source: GetIterator +
      // immediate close — no user code can observe it, so evaluating
      // the RHS is the whole statement.
      return;
    }
    lowerer.unsupported(
      "SC1031",
      blame,
      `array destructuring assignment from non-array values (the source is ${lowerer.fmt(srcType)}-typed)`,
    );
  }
  const elemRead = (i: number, at: ts.Node): IrExpr => {
    if (elemsRef) {
      if (live && liveGuardAt >= 0) {
        out.splice(liveGuardAt, 0, {
          kind: "if",
          cond: { kind: "dynTest", test: "array", value: tmpRef(), type: BOOL, loc },
          then: [],
          else_: [
            lowerer.runtimeFenceStmt(undefined, at, {
              code: "SC1031",
              message:
                "destructuring assignment into a member of an untyped object from an untyped iterable that is not an array (its values are read ahead of the writes here, where Node steps the iterator between them: spread it into an array literal on the right, or write the parts out)",
            }),
          ],
          loc,
        });
        liveGuardAt = -1;
      }
      const elems = live ? tmpRef() : elemsRef();

      return {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: String(i), type: STRING, loc: locOf(at) },
        value: elems,
        type: DYN,
        loc: locOf(at),
      };
    }
    if (isTuple) {
      const fieldType = shape!.fields.find((f) => f.name === String(i))?.type;
      if (!fieldType) {
        lowerer.unsupported(
          "SC1031",
          at,
          `destructuring the element ${i} the source tuple does not carry`,
        );
      }
      return {
        kind: "recordGet",
        obj: tmpRef(),
        shapeId: (srcType as IrType & { kind: "record" }).shapeId,
        field: String(i),
        type: fieldType,
        loc: locOf(at),
      };
    }
    if (srcType.kind === "bytes") {
      return {
        kind: "bytesIntrinsic",
        method: "get",
        receiver: tmpRef(),
        args: [{ kind: "numLit", value: i, type: F64, loc: locOf(at) }],
        type: F64,
        loc: locOf(at),
      };
    }
    // Assignment patterns consume the same values as binding patterns.
    const elemType = (srcType as IrType & { kind: "array" }).elem;
    return arrayValueRead(lowerer, tmpRef(), numLit(i, locOf(at)), elemType, locOf(at));
  };
  // Track exhaustion before a target reference, default, or setter can
  // obscure it. A read steps after evaluating its receiver and key, and an
  // elision steps without reading an element.
  const latchStart =
    sourceCanGrow && elemsRef === null && !isTuple
      ? arrayLatchStart(elements.map(assignmentElementEffects))
      : -1;
  const done = latchStart < 0 ? null : declareDestructuringDoneFlag(lowerer, loc, out);
  elements.forEach((el, i) => {
    const stepInRange = (): IrExpr | null =>
      done !== null && i >= latchStart
        ? destructuringPositionInRange(
            lowerer,
            out,
            done,
            () => arrayLengthRead(tmpRef(), locOf(el)),
            i,
            locOf(el),
          )
        : null;
    if (ts.isOmittedExpression(el)) {
      stepInRange();
      return;
    }
    let targetNode: ts.Expression = el;
    let defaultNode: ts.Expression | null = null;
    let isRest = false;
    if (ts.isSpreadElement(el)) {
      // `[a, ...rest]`: the tail packs FRESH (JS's surplus packing
      // builds a new array) — array slices, tuple tails under the
      // target's own type. Checked-value sources keep the fence because
      // this path has no native array drain.
      if (elemsRef) {
        lowerer.unsupported(
          "SC1031",
          el,
          "rest elements in destructuring assignment from checked-dynamic sources (collect with .slice() instead)",
        );
      }
      isRest = true;
      targetNode = el.expression;
    } else if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      // `[x = 1]` in assignment position parses as the assignment
      // `x = 1` in the element slot.
      targetNode = el.left;
      defaultNode = el.right;
    }
    while (ts.isParenthesizedExpression(targetNode)) targetNode = targetNode.expression;
    // The element's (defaulted) value at the target's own type — shared
    // by variable, property/element, and nested-pattern targets (the
    // latter receive null: no single binding type exists there, and
    // defaults on nested targets fence in the shared machinery).
    const readOf = (targetT: IrType | null): IrExpr => {
      // The iterator step: lowerAssignTargetInto calls readOf once, after it
      // emitted the target's reference.
      const inRange = stepInRange();
      if (isRest) {
        if (srcType.kind === "bytes") {
          const all: IrExpr = {
            kind: "bytesIntrinsic",
            method: "toArray",
            receiver: tmpRef(),
            args: [],
            type: arrayOf(F64),
            loc: locOf(el),
          };
          return {
            kind: "arrIntrinsic",
            method: "slice",
            receiver: all,
            args: [{ kind: "numLit", value: i, type: F64, loc: locOf(el) }],
            type: arrayOf(F64),
            loc: locOf(el),
          };
        }
        const tail = isTuple
          ? tupleTailValue(
              lowerer,
              el,
              tmpRef,
              srcType as IrType & { kind: "record" },
              shape!,
              i,
              targetT,
            )
          : arrayRestValue(tmpRef(), i, srcType, locOf(el));
        // A done iterator's tail is empty, whatever the source grew to.
        if (!inRange) return tail;
        const freshTail: IrType = tail.type;
        return {
          kind: "ternary",
          cond: inRange,
          then: tail,
          else_: { kind: "arrayLit", elems: [], type: freshTail, loc: locOf(el) },
          type: freshTail,
          loc: locOf(el),
        };
      }
      if (
        isTuple &&
        defaultNode !== null &&
        targetT !== null &&
        !shape!.fields.some((f) => f.name === String(i))
      ) {
        // Past the tuple's end the read is always undefined — the default
        // IS the assignment (JS evaluates it unconditionally there).
        return lowerer.lowerExprExpecting(defaultNode, targetT);
      }
      // Defaults: JS applies the default ONLY when the element reads
      // undefined. A checked-dynamic element tests at runtime; a tuple
      // position tests its undefined arm (a never-undefined field makes
      // the default dead — JS would not evaluate it either); an array
      // position carries the bounds test (past the end JS reads
      // undefined where the plain read would trap).
      let read = elemRead(i, el);
      if (inRange) read = latchedArrayRead(lowerer, read, inRange) ?? read;
      if (defaultNode !== null) {
        if (read.type.kind === "dyn") {
          const boundary = read.type;
          const elemTmp = lowerer.declareHiddenLocal("%destrElem", boundary);
          out.push({ kind: "varDecl", localId: elemTmp.id, init: read, loc: locOf(el) });
          const elemVar = (): IrExpr => ({
            kind: "varRef",
            localId: elemTmp.id,
            type: boundary,
            loc: locOf(el),
          });
          const isUndef: IrExpr = {
            kind: "dynTest",
            test: "undefined",
            value: elemVar(),
            type: BOOL,
            loc: locOf(el),
          };
          const dflt = lowerer.lowerExpr(defaultNode);
          read = {
            kind: "ternary",
            cond: isUndef,
            then: lowerer.coerceInto(defaultNode, dflt, DYN),
            else_: elemVar(),
            type: boundary,
            loc: locOf(el),
          };
        } else if (targetT !== null) {
          read = isTuple
            ? undefArmDefault(lowerer, el, defaultNode, read, targetT)
            : arrayPositionDefaultValue(
                lowerer,
                el,
                defaultNode,
                read,
                tmpRef,
                i,
                srcType.kind === "bytes" ? F64 : (srcType as IrType & { kind: "array" }).elem,
                targetT,
                out,
                inRange ?? undefined,
              );
        }
      }
      return read;
    };
    if (!ts.isIdentifier(targetNode)) {
      lowerAssignTargetInto(
        lowerer,
        out,
        targetNode,
        el,
        defaultNode,
        readOf,
        literalSource,
        elemsRef !== null && !isRest
          ? (targetT) => {
              live = true;
              return readOf(targetT);
            }
          : undefined,
      );
      return;
    }
    const targetBinding = lowerer.resolveWritable(targetNode);
    if (!targetBinding) {
      lowerer.rejectUnresolved(
        targetNode,
        `assignment to '${targetNode.text}' (not a writable local or module global)`,
      );
    }
    out.push({
      kind: "assign",
      localId: targetBinding.id,
      value: lowerer.coerceInto(el, readOf(targetBinding.type), targetBinding.type),
      loc: locOf(el),
    });
  });
}

/** `for (const x of arr)` — arrays only. The lib types strings and Maps
 * as iterable too, so those for-ofs typecheck and are fenced below with
 * specific diagnostics; other iterables fail on their types. The loop
 * variable is a fresh const binding per iteration (its own scope, like a
 * loop body). */
/** Whether a `for await` head is untyped: the checker answers any or
 * unknown, or a type that maps to a checked-dynamic value. */
function isUntypedIterable(lowerer: Lowerer, node: ts.Expression): boolean {
  const type = lowerer.typeOf(node);
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  return lowerer.mapTypeOf(type)?.kind === "dyn";
}

function collectionIteratorCall(
  lowerer: Lowerer,
  head: ts.Expression,
): { proj: ForOfIterProjection; receiver: ts.Expression } | null {
  if (
    !ts.isCallExpression(head) ||
    head.arguments.nodes.length !== 0 ||
    head.questionDotToken ||
    !ts.isPropertyAccessExpression(head.expression) ||
    head.expression.questionDotToken
  )
    return null;
  const name = head.expression.name.text;
  if (name !== "keys" && name !== "values" && name !== "entries") return null;
  if (
    !lowerer.isStdlibMember(head.expression) ||
    shadowedCollectionMember(lowerer, head.expression)
  )
    return null;
  return { proj: name, receiver: head.expression.expression };
}

function lowerForAwaitCollection(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  labels?: string[],
): IrStmt | null {
  if (!lowerer.ctx.isAsync || isJsSourceFile(stmt.getSourceFile())) return null;
  let head: ts.Expression = stmt.expression;
  while (ts.isParenthesizedExpression(head)) head = head.expression;
  const view = collectionIteratorCall(lowerer, head);
  const source = view === null ? head : view.receiver;
  const sourceT = lowerer.mapTypeOf(lowerer.typeOf(source));
  if (sourceT === null) return null;
  if (sourceT.kind === "string") {
    if (view !== null) return null;
    return lowerForOfString(lowerer, stmt, lowerer.lowerExpr(source), labels, true);
  }
  if (sourceT.kind !== "set" && sourceT.kind !== "map") return null;
  const proj = view === null ? undefined : view.proj;
  const yieldsPair =
    sourceT.kind === "map" ? proj === undefined || proj === "entries" : proj === "entries";
  const yielded = yieldsPair
    ? null
    : sourceT.kind === "map"
      ? proj === "keys"
        ? sourceT.key
        : sourceT.value
      : sourceT.elem;
  if (yielded !== null && !nonThenable(lowerer, yielded)) {
    lowerer.unsupported(
      "SC1070",
      stmt.expression,
      `for-await over ${sourceT.kind === "map" ? "Map" : "Set"} values that may be promises or thenables`,
    );
  }
  const container = lowerer.lowerExpr(source);
  if (container.type.kind === "map")
    return lowerForOfMap(lowerer, stmt, container, container.type, proj, true, labels);
  if (container.type.kind === "set")
    return lowerForOfSet(lowerer, stmt, container, container.type, proj, true, labels);
  return null;
}

/** `for (const x of map.get(k) ?? [])`: the receiver's checker type is one
 * non-array iterable beside `never[]` — the array literal's type, whose only
 * value is the empty array (`never` is uninhabited), so that arm yields
 * nothing at all. The loop walks the iterable arm under its tag test and the
 * empty-array arm runs zero iterations. An ARRAY iterable never needs this:
 * `T[] | never[]` reduces in the checker to `T[]`, never being assignable to
 * T. A union of two inhabited iterables has no single element type and keeps
 * its existing fence. */
function lowerForOfEmptyArrayArm(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr,
  iterSrc: ts.Expression,
  labels?: string[],
): IrStmt | null {
  if (iterable.type.kind !== "union" || stmt.awaitModifier !== undefined) return null;
  const { checker } = lowerer;
  const widened = lowerer.typeOf(iterSrc);
  if (!widened.isUnionType()) return null;
  const parts = ts.constituentTypes(widened);
  if (parts.length !== 2) return null;
  const neverArrays = parts.filter((part) => {
    if (!checker.isArrayType(part)) return false;
    const elem = checker.getTypeArguments(part as ts.TypeReference)[0];
    return elem !== undefined && (elem.flags & ts.TypeFlags.Never) !== 0;
  });
  if (neverArrays.length !== 1) return null;
  const other = parts.find((part) => part !== neverArrays[0]);
  if (other === undefined) return null;
  const armT = lowerer.mapTypeOf(other);
  if (armT === null) return null;
  if (armT.kind !== "set" && armT.kind !== "map" && armT.kind !== "string") return null;
  const tag = lowerer.armTag(iterable.type.unionId, armT);
  if (tag < 0) return null;
  const loc = locOf(stmt);
  // The tag test and the walk read the source once: a call or getter in the
  // head runs one time, and the loop walks the value the test saw.
  const source = lowerer.declareHiddenLocal("%forOfEmptyArm", iterable.type);
  const sourceRef: IrExpr = { kind: "varRef", localId: source.id, type: iterable.type, loc };
  const narrowed: IrExpr = {
    kind: "unionNarrow",
    unionId: iterable.type.unionId,
    tag,
    value: sourceRef,
    type: armT,
    loc,
  };
  const loop: IrStmt =
    armT.kind === "set"
      ? lowerForOfSet(lowerer, stmt, narrowed, armT)
      : armT.kind === "map"
        ? lowerForOfMap(lowerer, stmt, narrowed, armT)
        : lowerForOfString(lowerer, stmt, narrowed, labels);
  return {
    kind: "block",
    body: [
      { kind: "varDecl", localId: source.id, init: iterable, loc },
      {
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: iterable.type.unionId,
          tag,
          negated: false,
          value: sourceRef,
          type: BOOL,
          loc,
        },
        then: [loop],
        else_: null,
        loc,
      },
    ],
    loc,
  };
}

export function lowerForOf(lowerer: Lowerer, stmt: ts.ForOfStatement): IrStmt {
  // Labels consume HERE (nested statements must never see them). The
  // plain array/string paths carry them; the container/matchAll/stdin
  // desugars drop them — a labeled jump naming those loops fences at the
  // jump site (no label point exists in their desugared shape).
  const labels = lowerer.takeLabels();
  // A synchronous array iterator is also valid in `for await`. Its values
  // take the async-from-sync path below; other async sources retain their
  // dedicated request protocols.
  if (stmt.awaitModifier) {
    let head: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(head)) head = head.expression;
    if (isFspGlobCall(lowerer, head)) return lowerFspGlobForAwait(lowerer, stmt, head);
    if (isTimersPromisesIntervalCall(lowerer, head)) {
      const iterable = lowerer.lowerExpr(head);
      if (iterable.type.kind === "generator" && iterable.type.async) {
        return lowerForAwaitGenerator(
          lowerer,
          stmt,
          iterable as IrExpr & { type: GenType },
          labels,
        );
      }
    }
  }
  const awaitArray =
    !!stmt.awaitModifier && lowerer.mapTypeOf(lowerer.typeOf(stmt.expression))?.kind === "array";
  if (stmt.awaitModifier && !awaitArray) {
    // A web ReadableStream's and a Node readable's iterator views both type
    // as AsyncIterableIterator, which lowers like the async protocols — but
    // the loop consumes each view through its own lowering
    // (lowerForAwaitBuiltin below).
    if (
      !isWebReadableIteratorSource(lowerer, stmt.expression) &&
      !isNodeReadableIteratorSource(lowerer, stmt.expression)
    ) {
      const genT =
        lowerer.stageSourceType(stmt.expression) ??
        lowerer.mapTypeOf(lowerer.typeOf(stmt.expression));
      if (genT?.kind === "generator" && genT.async) {
        const iterable = lowerer.lowerExpr(stmt.expression);
        if (iterable.type.kind === "generator" && iterable.type.async) {
          return lowerForAwaitGenerator(
            lowerer,
            stmt,
            iterable as IrExpr & { type: GenType },
            labels,
          );
        }
      }
    }
    {
      const opened = classAsyncGeneratorIterator(lowerer, stmt.expression);
      if (opened) return lowerForAwaitGenerator(lowerer, stmt, opened, labels);
    }
    if (
      ts.isPropertyAccessExpression(stmt.expression) &&
      lowerer.stdlibGlobalMember(stmt.expression, "process") === "stdin"
    ) {
      return lowerForAwaitStdin(lowerer, stmt);
    }
    // NodeJS.WritableStream is what @types/node answers for pipeline()
    // with a function destination, whose value is a PassThrough.
    if (nodeStreamInterfaceSide(lowerer, lowerer.typeOf(stmt.expression)) === "w") {
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(stmt.expression));
      const sides =
        mapped?.kind === "object"
          ? streamSidesOf(lowerer, lowerer.classes.get(mapped.className))
          : null;
      if (sides !== "r" && sides !== "rw")
        lowerer.noLowering(
          "for await over a NodeJS.WritableStream",
          stmt.expression,
          "type the stream as the readable class it is: pipeline() answers a PassThrough for a function destination (pipeline(...) as PassThrough, or a JSDoc @type)",
        );
    }
    // A checked-dynamic NodeJS.ReadableStream iterates its native stream,
    // and a Hash, Hmac, Cipheriv or Decipheriv iterates its Transform.
    const dynStream =
      lowerForAwaitDynStream(lowerer, stmt, () => lowerForAwaitBuiltin(lowerer, stmt)) ??
      lowerForAwaitValueStream(lowerer, stmt, () => lowerForAwaitBuiltin(lowerer, stmt));
    if (dynStream) return dynStream;
    const builtin = lowerForAwaitBuiltin(lowerer, stmt);
    if (builtin) return builtin;
    const collection = lowerForAwaitCollection(lowerer, stmt, labels);
    if (collection) return collection;
    // An untyped value (a JavaScript async generator whose recursive
    // return the checker types `any`): a compiled async generator steps
    // natively; any other value takes the checked-dynamic async protocol.
    // A synchronous generator, and in JavaScript any other head that
    // reaches here, takes the same protocol: values of a synchronous
    // iterator are awaited as the async-from-sync iterator awaits them, and
    // a value that is not iterable throws Node's TypeError.
    const headT = lowerer.mapTypeOf(lowerer.typeOf(stmt.expression));
    // A class instance whose [Symbol.asyncIterator]() (or
    // [Symbol.iterator]()) returns an iterator object takes the same
    // checked-dynamic protocol over the boxed instance.
    const headClass = headT?.kind === "object" ? lowerer.classes.get(headT.className) : undefined;
    const classAsync =
      headClass !== undefined && lowerer.findMethodOn(headClass, "sym:asyncIterator") !== null;
    // Without [Symbol.asyncIterator], the loop opens [Symbol.iterator]() and
    // awaits its values, as the async-from-sync iterator does.
    const classSync =
      headClass !== undefined &&
      !classAsync &&
      lowerer.findMethodOn(headClass, "sym:iterator") !== null;
    const classIterable = classAsync || classSync;
    // An http2 stream is Node's Duplex: the loop opens the runtime
    // Symbol.asyncIterator over the boxed stream handle (scr_http2.c).
    const h2Stream = headT?.kind === "http2Stream";
    const syncGenerator =
      (headT?.kind === "generator" && headT.async !== true) ||
      classIterable ||
      isJsSourceFile(stmt.getSourceFile());
    if (
      lowerer.ctx.isAsync &&
      (syncGenerator || h2Stream || isUntypedIterable(lowerer, stmt.expression))
    ) {
      const iterable = lowerer.lowerExpr(stmt.expression);
      if (iterable.type.kind === "generator" && iterable.type.async)
        return lowerForAwaitGenerator(
          lowerer,
          stmt,
          iterable as IrExpr & { type: GenType },
          labels,
        );
      if (iterable.type.kind === "dyn") return lowerForOfDyn(lowerer, stmt, iterable, labels, true);
      if (
        (iterable.type.kind === "generator" ||
          h2Stream ||
          classIterable ||
          isJsSourceFile(stmt.getSourceFile())) &&
        lowerer.dynConvertible(iterable.type)
      )
        return lowerForOfDyn(
          lowerer,
          stmt,
          lowerer.coerceToExpected(iterable, DYN),
          labels,
          true,
          classSync && iterable.type.kind === "object",
        );
    }
    // A NodeJS.ReadableStream iterates as the general Readable.
    requestGeneralStreamSurface(lowerer, stmt.expression);
    lowerer.unsupported(
      "SC1070",
      stmt,
      "'for await' over this value (supported: fsPromises.watch, typed async generators, represented class async iterators, process.stdin, and Node/Web readable streams)",
    );
  }
  if (awaitArray && !lowerer.ctx.isAsync) {
    lowerer.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  lowerer.fenceStaticHeadersIteration(stmt.expression);
  // A stored numeric value iterator declared in this function keeps its
  // built-in protocol state in hidden locals (lowerVarStatement). The
  // iterator's own [Symbol.iterator]() returns itself, so for-of resumes
  // that cursor rather than starting another indexed-source walk.
  {
    let src: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(src)) src = src.expression;
    if (ts.isIdentifier(src)) {
      const sym = lowerer.resolveValueSymbol(src);
      const state = sym ? lowerer.numericIterators.get(sym) : undefined;
      if (state && state.ctx === lowerer.ctx) {
        return lowerForOfStoredNumericIterator(lowerer, stmt, state, labels);
      }
    }
  }
  // A head that is a chain of iterator-helper stages runs as one loop
  // over the chain's source.
  {
    const fused = lowerForOfHelperChain(lowerer, stmt, labels);
    if (fused) return fused;
  }
  // `for (const k of m.keys())` / `.values()` / `.entries()`: the
  // iterator methods consumed DIRECTLY by a for-of head ride the
  // container's live walk — exactly `for..of m` with the projection
  // applied (JS's container iterators are live views, so the desugar's
  // add-visited/delete-skipped contract is the iterator's own). Stored
  // iterator OBJECTS still have no lowering — the drain-hint fence
  // stays for every other position. A member the program's JavaScript gave
  // the collection (a grant) is no builtin view: the head keeps the
  // ordinary lowering, which dispatches the call through the handle's box.
  {
    let src: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(src)) src = src.expression;
    const view = collectionIteratorCall(lowerer, src);
    if (view) {
      const { proj, receiver } = view;
      const recv = lowerer.mapTypeOf(lowerer.typeOf(receiver));
      if (recv?.kind === "map" || recv?.kind === "set") {
        const container = lowerer.lowerExpr(receiver);
        if (container.type.kind === "map") {
          return lowerForOfMap(lowerer, stmt, container, container.type, proj);
        }
        if (container.type.kind === "set") {
          return lowerForOfSet(lowerer, stmt, container, container.type, proj);
        }
      }
      // URLSearchParams projections ride the same head-consumed rule:
      // the live index walk with the projection applied.
      if (recv?.kind === "searchParams") {
        return lowerForOfSearchParams(lowerer, stmt, lowerer.lowerExpr(receiver), proj);
      }
      // ARRAY keys()/entries() projections: the live index walk yielding
      // the index or the [index, element] pair.
      // `values` falls through to the receiver unwrap below.
      if (recv?.kind === "array" && (proj === "keys" || proj === "entries")) {
        const container = lowerer.lowerExpr(receiver);
        if (container.type.kind === "array") {
          return lowerForOfArrayIter(lowerer, stmt, container, proj);
        }
      }
      // A fixed tuple's keys()/entries(): the same walk over its positions,
      // each read when the walk reaches it. `values` falls through to the
      // receiver unwrap below, like an array's.
      if (
        recv?.kind === "record" &&
        lowerer.shapes.get(recv.shapeId)?.tuple &&
        (proj === "keys" || proj === "entries")
      ) {
        const container = lowerer.lowerExpr(receiver);
        if (container.type.kind === "record" && lowerer.shapes.get(container.type.shapeId)?.tuple) {
          return lowerForOfArrayIter(lowerer, stmt, container, proj);
        }
      }
      // Typed arrays expose the same live indexed iterator projections.
      // Their fixed length makes the walk simpler, but the yielded keys
      // and [key, numeric value] pairs are identical to Array's.
      if (recv?.kind === "bytes" && (proj === "keys" || proj === "entries")) {
        const container = lowerer.lowerExpr(receiver);
        if (container.type.kind === "bytes") {
          return lowerForOfArrayIter(lowerer, stmt, container, proj);
        }
      }
    }
  }
  // `for (const m of s.matchAll(re))` — direct call or a stored-const
  // drain (`const rows = s.matchAll(re); for (const m of rows)`) — with
  // a plain const identifier binding: the drain records each match's
  // UTF-16 start index into a COMPANION array, and `m.index` in the
  // body reads the current row's entry — the one shape where
  // RegExpExecArray.index has a lowering (rows are honest string[]
  // slices everywhere else). const only: a reassigned `let` binding
  // would decouple the row from its index.
  {
    let src: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(src)) src = src.expression;
    const constIdentBinding =
      ts.isVariableDeclarationList(stmt.initializer) &&
      (stmt.initializer.flags & ts.NodeFlags.Const) !== 0 &&
      ts.isIdentifier(stmt.initializer.declarations.nodes[0]!.name);
    if (constIdentBinding) {
      const call = directMatchAllCallOf(lowerer, src);
      if (call) return lowerForOfMatchAll(lowerer, stmt, call, null);
      if (ts.isIdentifier(src)) {
        const sym = lowerer.resolveValueSymbol(src);
        const drain = sym ? lowerer.matchAllDrainIndexes.get(sym) : undefined;
        // Same-function walks only: hidden locals don't cross closure
        // boundaries — elsewhere the plain array walk (and the .index
        // fence) applies.
        if (drain && drain.ctx === lowerer.ctx) {
          return lowerForOfMatchAll(lowerer, stmt, null, {
            rows: lowerer.lowerExpr(src),
            idxsLocalId: drain.idxsLocalId,
          });
        }
      }
    }
  }
  // A DIRECT built-in value-iterator expression needs no first-class
  // iterator object. The numeric recognizer covers number[] / typed
  // arrays and both values/default spellings; retain the established
  // generic Array.prototype.values() unwrap for every other T[] too.
  // Stored numeric values took the retained-state path above.
  let iterSrc = numericIteratorSourceOf(lowerer, stmt.expression);
  if (iterSrc === null) {
    let e: ts.Expression = stmt.expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (
      ts.isCallExpression(e) &&
      !e.questionDotToken &&
      e.arguments.nodes.length === 0 &&
      ts.isPropertyAccessExpression(e.expression) &&
      !e.expression.questionDotToken &&
      e.expression.name.text === "values" &&
      lowerer.isStdlibMember(e.expression)
    ) {
      const valuesOf = lowerer.mapTypeOf(lowerer.typeOf(e.expression.expression));
      if (
        valuesOf?.kind === "array" ||
        (valuesOf?.kind === "record" && lowerer.shapes.get(valuesOf.shapeId)?.tuple === true)
      )
        iterSrc = e.expression.expression;
    }
  }
  iterSrc ??= stmt.expression;
  let iterable = lowerer.lowerExpr(iterSrc);
  {
    const iterableUnion = iterableUnionOf(lowerer, iterable.type);
    if (iterableUnion) return lowerForOfIterable(lowerer, stmt, iterable, iterableUnion, labels);
  }
  {
    const emptyArrayArm = lowerForOfEmptyArrayArm(lowerer, stmt, iterable, iterSrc, labels);
    if (emptyArrayArm) return emptyArrayArm;
  }
  let tupleSource: {
    shapeId: string;
    fields: { name: string; type: IrType }[];
    elem: IrType;
  } | null = null;
  // A union of native arrays (`string[] | Chunk[]`): one walk over the
  // value, whose length and element reads dispatch on the arm the value
  // holds. `elem` is the join of the arms' element values.
  let arrayUnionSource: {
    unionId: string;
    arms: readonly IrType[];
    elem: IrType;
    /** Some arms are tuples, read at the cursor's position. */
    moving: boolean;
  } | null = null;
  // A nested loop receiver can be an OOB-safe array read from the outer
  // loop (`for (const row of grid) for (const cell of row)`). The checker
  // sees the inner value as an array, while its runtime slot retains
  // undefined. An Array.isArray guard can also select the array from a
  // node | node[] | undefined slot. Map lookups and optional fields also
  // retain nullable runtime slots after a guard selects a concrete
  // iterable. Validate the selected arm before choosing its iteration
  // protocol; unchecked null assertions still throw at runtime.
  const checkerIterable = lowerer.mapTypeOf(lowerer.typeOf(iterSrc));
  if (
    iterable.type.kind === "union" &&
    checkerIterable !== null &&
    (checkerIterable.kind === "array" ||
      checkerIterable.kind === "map" ||
      checkerIterable.kind === "set" ||
      checkerIterable.kind === "bytes" ||
      checkerIterable.kind === "string" ||
      checkerIterable.kind === "searchParams" ||
      checkerIterable.kind === "generator" ||
      checkerIterable.kind === "object" ||
      (checkerIterable.kind === "record" && lowerer.shapes.get(checkerIterable.shapeId)?.tuple))
  ) {
    const helper = lowerer.narrowedArmHelper(
      iterable.type.unionId,
      checkerIterable,
      locOf(iterSrc),
    );
    if (helper)
      iterable = {
        kind: "call",
        callee: helper,
        args: [iterable],
        type: checkerIterable,
        loc: locOf(iterSrc),
      };
  }
  // A union of tuples and arrays the checker reads as one array, or whose
  // elements all have one type: the loop reads each position of the value
  // itself when it reaches it (unionArmsView), as it does for one tuple, so
  // it sees what its own body writes.
  let unionArmsLoop = false;
  if (!stmt.awaitModifier) {
    const view = unionArmsView(
      lowerer,
      iterSrc,
      iterable,
      checkerIterable?.kind === "array" ? checkerIterable : unionTupleJoin(lowerer, iterable.type),
      locOf(iterSrc),
    );
    if (view) {
      iterable = view;
      unionArmsLoop = view.type.kind === "union";
    }
  }
  if (iterable.type.kind === "bytes" || indexedUnionArms(lowerer, iterable.type)) {
    return lowerForOfBytes(lowerer, stmt, iterable, labels);
  }
  if (iterable.type.kind !== "array") {
    // The lib types strings as iterable too, so those for-ofs typecheck;
    // only arrays, Maps, and Sets have a lowering. Named specifically —
    // the blanket type fence would blame the TYPE, which is itself supported.
    if (iterable.type.kind === "string") {
      // JS's string iterator walks code POINTS, not units: each pass
      // yields the whole character (two UTF-16 units for astral chars,
      // where charAt returns one surrogate half).
      return lowerForOfString(lowerer, stmt, iterable, labels);
    }
    if (iterable.type.kind === "map") {
      // Maps iterate [key, value] entries with the forEach desugar's
      // live-iteration contract.
      return lowerForOfMap(lowerer, stmt, iterable, iterable.type);
    }
    if (iterable.type.kind === "set") {
      return lowerForOfSet(lowerer, stmt, iterable, iterable.type);
    }
    if (iterable.type.kind === "searchParams") {
      // URLSearchParams iterates [name, value] pairs with the live
      // index walk.
      return lowerForOfSearchParams(lowerer, stmt, iterable);
    }
    if (iterable.type.kind === "generator") {
      // Generators drive through the .next()/.return() protocol — the
      // desugared while over genResume (lower-generators).
      return lowerForOfGenerator(
        lowerer,
        stmt,
        iterable as IrExpr & { type: IrType & { kind: "generator" } },
        labels,
      );
    }
    if (iterable.type.kind === "object") {
      // A [Symbol.iterator] generator method: the loop drives the
      // generator it returns.
      const generator = classGeneratorIterable(lowerer, iterable);
      if (generator)
        return lowerForOfGenerator(
          lowerer,
          stmt,
          generator as IrExpr & { type: IrType & { kind: "generator" } },
          labels,
        );
      // Class iterables ([Symbol.iterator]() + next() — classIteratorOf)
      // drive the same protocol with ordinary method calls.
      const cit = lowerer.classIteratorOf(iterable.type, { records: true, close: true });
      if (cit) return lowerForOfClassIterator(lowerer, stmt, iterable, cit, labels);
      // A declared [Symbol.iterator] whose shape classIteratorOf refused
      // (an `any`-typed iterator or result, a declared return()/throw()):
      // name the protocol, not the class.
      const info = lowerer.classes.get(iterable.type.className);
      // In JavaScript the inferred shape is often a union of result
      // objects: the loop runs the iterator protocol over the boxed value.
      if (
        info &&
        isJsSourceFile(ts.getSourceFileOfNode(stmt)) &&
        lowerer.findMethodOn(info, "sym:iterator")
      )
        return lowerForOfDyn(
          lowerer,
          stmt,
          lowerer.coerceInto(stmt.expression, iterable, DYN),
          labels,
        );
      if (info && lowerer.findMethodOn(info, "sym:iterator")) {
        lowerer.unsupported(
          "SC1090",
          stmt.expression,
          `for-of over this [Symbol.iterator] shape (the method must take no parameters and return an object whose zero-parameter next() returns a { value, done? } record with a boolean done, and whose return(), if any, takes no parameters and returns an object)`,
        );
      }
    }
    if (iterable.type.kind === "record" && lowerer.shapes.get(iterable.type.shapeId)?.tuple) {
      // Retain the tuple once and read positions lazily through the
      // indexed loop below. Copying positions into an array would hide
      // writes made by earlier iterations and reject computed receivers.
      const shape = lowerer.shapes.get(iterable.type.shapeId)!;
      const fields = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
      const first = fields[0]?.type;
      const homogeneous =
        first !== undefined && fields.every((field) => typeEquals(field.type, first));
      const arms: IrType[] = [];
      if (!homogeneous) {
        for (const field of fields) {
          const types =
            field.type.kind === "union"
              ? lowerer.unions.get(field.type.unionId)!.arms
              : [field.type];
          for (const type of types) if (!arms.some((arm) => typeEquals(arm, type))) arms.push(type);
        }
      }
      const elem = homogeneous
        ? first
        : arms.length === 1
          ? arms[0]
          : arms.length > 1
            ? { kind: "union" as const, unionId: lowerer.unions.intern(arms) }
            : undefined;
      if (elem === undefined) {
        lowerer.noLowering(
          "for-of over tuples",
          stmt.expression,
          "tuple positions must have represented value types",
        );
      }
      tupleSource = { shapeId: iterable.type.shapeId, fields, elem };
    }

    // A CHECKED-DYNAMIC iterable (`unknown[]`, the collapsed
    // `(string | object)[]`, JSON-parsed values): a checked IteratorRecord
    // binds each yielded dyn value. Under `for await` (a JavaScript array
    // literal mixing promises and plain values) the async-from-sync rules
    // await each value.
    if (iterable.type.kind === "dyn") {
      return lowerForOfDyn(lowerer, stmt, iterable, labels, stmt.awaitModifier !== undefined);
    }
    if (tupleSource === null) {
      // Every arm is an array, so JavaScript runs the same array iterator
      // whichever arm the value holds: the live length bounds the walk and
      // each position reads through its own arm's element representation.
      // Arms of another iterable kind (a Set, a string, a tuple) run other
      // protocols and keep the fence.
      const arrayArms = (type: IrType | null): readonly IrType[] | null => {
        if (type?.kind !== "union" || stmt.awaitModifier) return null;
        const arms = lowerer.unions.get(type.unionId)?.arms;
        return arms !== undefined && arms.length > 1 && arms.every((arm) => arm.kind === "array")
          ? arms
          : null;
      };
      // A slot that keeps other arms where the checker sees only the arrays
      // (an optional member a guard narrowed): the checked narrowing first,
      // as for a single array above.
      if (
        iterable.type.kind === "union" &&
        checkerIterable?.kind === "union" &&
        arrayArms(iterable.type) === null &&
        arrayArms(checkerIterable) !== null
      ) {
        const helper = lowerer.narrowedRetagHelper(
          iterSrc,
          iterable.type.unionId,
          checkerIterable.unionId,
          locOf(iterSrc),
        );
        if (helper)
          iterable = {
            kind: "call",
            callee: helper,
            args: [iterable],
            type: checkerIterable,
            loc: locOf(iterSrc),
          };
      }
      const arms =
        arrayArms(iterable.type) ??
        (unionArmsLoop && iterable.type.kind === "union"
          ? (lowerer.unions.get(iterable.type.unionId)?.arms ?? null)
          : null);
      const moving = unionArmsLoop && arms !== null && arms.some((arm) => arm.kind !== "array");
      const elem =
        arms === null ? null : unionArrayValueType(lowerer, iterable.type, null, false, moving);
      if (iterable.type.kind !== "union" || arms === null || elem === null)
        lowerer.badType(stmt.expression, lowerer.typeOf(stmt.expression));
      arrayUnionSource = { unionId: iterable.type.unionId, arms, elem, moving };
    }
  }
  const elementType =
    iterable.type.kind === "array"
      ? iterable.type.elem
      : tupleSource !== null
        ? tupleSource.elem
        : arrayUnionSource!.elem;
  const privateSplit = !awaitArray && isPrivateSplitConsumer(lowerer, iterSrc, iterable);
  // An array the optional-read analysis proved free of holes and stored
  // undefined yields its payload directly, with no per-element state test.
  const presentElements =
    tupleSource === null &&
    arrayUnionSource === null &&
    !privateSplit &&
    !awaitArray &&
    elementType.kind !== "dyn" &&
    lowerer.presentElementLoops.has(stmt) &&
    !lowerer.instanceLoopHoldsMissing(stmt);
  const yieldedT =
    tupleSource === null && arrayUnionSource === null && !privateSplit && !presentElements
      ? arrayValueType(lowerer, elementType)
      : elementType;
  let elemValueT = yieldedT;
  let awaitPromiseTag: number | null = null;
  if (awaitArray) {
    let promiseElem: (IrType & { kind: "promise" }) | null = null;
    if (elementType.kind === "promise") {
      promiseElem = elementType;
    } else if (elementType.kind === "union") {
      const arms = lowerer.unions.get(elementType.unionId)?.arms;
      if (arms?.length === 2 && arms.some((arm) => arm.kind === "undefinedT")) {
        const arm = arms.find((candidate) => candidate.kind === "promise");
        if (arm?.kind === "promise") promiseElem = arm;
      }
    }
    if (
      promiseElem &&
      yieldedT.kind === "union" &&
      !["void", "union", "dyn", "undefinedT", "nullT"].includes(promiseElem.inner.kind)
    ) {
      awaitPromiseTag = lowerer.armTag(yieldedT.unionId, promiseElem);
      elemValueT = lowerer.withUndefinedArm(promiseElem.inner);
    } else if (!nonThenable(lowerer, elementType)) {
      lowerer.unsupported(
        "SC1070",
        stmt.expression,
        "for-await over array values that may be promises or thenables",
      );
    }
  }
  // Native arrays retain their payload ABI; the loop binds the value yielded
  // by Get, which is undefined for both holes and present undefined slots.
  const forValues = (localId: string, body: IrStmt[]): IrStmt => {
    const loc = locOf(stmt);
    if (privateSplit) {
      return { kind: "forOf", localId, iterable, body, ...(labels && { labels }), loc };
    }
    const sourceT = iterable.type;
    const source = lowerer.declareHiddenLocal("%arrayIterator", sourceT);
    const cursor = lowerer.declareHiddenLocal("%arrayCursor", F64);
    cursor.mutable = true;
    const needsClose = awaitArray
      ? lowerer.declareHiddenLocal("%arrayIteratorNeedsClose", BOOL)
      : null;
    if (needsClose) needsClose.mutable = true;
    let yielded: IrExpr;
    if (tupleSource !== null) {
      const tuple = tupleSource;
      const read = (index: number): IrExpr => {
        const field = tuple.fields[index]!;
        return lowerer.coerceInto(
          stmt.expression,
          {
            kind: "recordGet",
            obj: varRef(source.id, sourceT, loc),
            shapeId: tuple.shapeId,
            field: field.name,
            type: field.type,
            loc,
          },
          elementType,
        );
      };
      yielded = read(tuple.fields.length - 1);
      for (let index = tuple.fields.length - 2; index >= 0; index--) {
        yielded = {
          kind: "ternary",
          cond: {
            kind: "bin",
            op: "===",
            left: varRef(cursor.id, F64, loc),
            right: numLit(index, loc),
            type: BOOL,
            loc,
          },
          then: read(index),
          else_: yielded,
          type: elementType,
          loc,
        };
      }
    } else if (arrayUnionSource !== null) {
      yielded = unionArrayValueRead(
        lowerer,
        varRef(source.id, sourceT, loc),
        varRef(cursor.id, F64, loc),
        loc,
        undefined,
        arrayUnionSource.moving,
      )!;
    } else if (presentElements) {
      yielded = {
        kind: "arrayGet",
        arr: varRef(source.id, sourceT, loc),
        index: varRef(cursor.id, F64, loc),
        type: elementType,
        loc,
      };
    } else {
      yielded = arrayValueRead(
        lowerer,
        varRef(source.id, sourceT, loc),
        varRef(cursor.id, F64, loc),
        elementType,
        loc,
      );
    }
    const init: IrExpr =
      awaitPromiseTag === null
        ? yielded
        : {
            kind: "awaitUnionExpr",
            value: yielded,
            promiseTag: awaitPromiseTag,
            type: elemValueT,
            loc,
          };
    const hops = awaitArray ? (awaitPromiseTag === null ? 2 : 1) : 0;
    const hop = (): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
      loc,
    });
    const nextError =
      awaitPromiseTag !== null
        ? lowerer.declareHiddenLocal("%arrayIteratorNextError", CAUGHT)
        : null;
    const awaitedValue = nextError
      ? lowerer.declareHiddenLocal("%arrayIteratorValue", elemValueT)
      : null;
    if (awaitedValue) awaitedValue.mutable = true;
    const readValue: IrStmt = awaitedValue
      ? { kind: "assign", localId: awaitedValue.id, value: init, loc }
      : { kind: "varDecl", localId, init, loc };
    const nextValue: IrStmt = nextError
      ? {
          kind: "tryCatch",
          tryBody: [readValue],
          // Async-from-sync iteration has a continuation reaction between a
          // rejected element promise and the loop's rejected next result.
          catchBody: [hop(), { kind: "rethrow", localId: nextError.id, loc }],
          catchLocalId: nextError.id,
          finallyBody: null,
          loc,
        }
      : readValue;
    const lengthOf = (receiver: IrExpr): IrExpr => ({
      kind: "arrIntrinsic",
      method: "length",
      receiver,
      args: [],
      type: F64,
      loc,
    });
    // The live length of the arm a union of arrays holds: a tag test per
    // arm but the last, which answers untested.
    const unionLength = (union: { unionId: string; arms: readonly IrType[] }): IrExpr => {
      const armLength = (tag: number): IrExpr => {
        const arm = union.arms[tag]!;
        // A tuple arm has as many positions as fields.
        const tuple = arm.kind === "record" ? lowerer.shapes.get(arm.shapeId) : undefined;
        if (tuple?.tuple) return numLit(tuple.fields.length, loc);
        return lengthOf({
          kind: "unionNarrow",
          unionId: union.unionId,
          tag,
          value: varRef(source.id, sourceT, loc),
          type: arm,
          loc,
        });
      };
      let result = armLength(union.arms.length - 1);
      for (let tag = union.arms.length - 2; tag >= 0; tag--) {
        result = {
          kind: "ternary",
          cond: {
            kind: "unionIsTag",
            unionId: union.unionId,
            tag,
            negated: false,
            value: varRef(source.id, sourceT, loc),
            type: BOOL,
            loc,
          },
          then: armLength(tag),
          else_: result,
          type: F64,
          loc,
        };
      }
      return result;
    };
    const length = (): IrExpr =>
      tupleSource !== null
        ? numLit(tupleSource.fields.length, loc)
        : arrayUnionSource !== null
          ? unionLength(arrayUnionSource)
          : lengthOf(varRef(source.id, sourceT, loc));
    const loop: IrStmt = {
      kind: "for",
      init: { kind: "varDecl", localId: cursor.id, init: numLit(0, loc), loc },
      cond: awaitArray
        ? { kind: "boolLit", value: true, type: BOOL, loc }
        : {
            kind: "bin",
            op: "<",
            left: varRef(cursor.id, F64, loc),
            right: length(),
            type: BOOL,
            loc,
          },
      update: {
        kind: "assign",
        localId: cursor.id,
        value: {
          kind: "bin",
          op: "+",
          left: varRef(cursor.id, F64, loc),
          right: numLit(1, loc),
          type: F64,
          loc,
        },
        loc,
      },
      body: [
        ...(needsClose
          ? [
              {
                kind: "assign" as const,
                localId: needsClose.id,
                value: { kind: "boolLit" as const, value: false, type: BOOL, loc },
                loc,
              },
            ]
          : []),
        ...(needsClose
          ? [
              {
                kind: "if" as const,
                cond: {
                  kind: "bin" as const,
                  op: ">=" as const,
                  left: varRef(cursor.id, F64, loc),
                  right: length(),
                  type: BOOL,
                  loc,
                },
                then: [hop(), hop(), { kind: "break" as const, loc }],
                else_: null,
                loc,
              },
            ]
          : []),
        ...(awaitedValue
          ? [{ kind: "varDecl" as const, localId: awaitedValue.id, init: null, loc }]
          : []),
        nextValue,
        ...(awaitedValue
          ? [
              {
                kind: "varDecl" as const,
                localId,
                init: varRef(awaitedValue.id, elemValueT, loc),
                loc,
              },
            ]
          : []),
        ...Array.from({ length: hops }, hop),
        // A rejected next value has no iterator close. Once a value has
        // arrived, an abrupt completion in the body does await close.
        ...(needsClose
          ? [
              {
                kind: "assign" as const,
                localId: needsClose.id,
                value: { kind: "boolLit" as const, value: true, type: BOOL, loc },
                loc,
              },
            ]
          : []),
        ...body,
      ],
      ...(labels && { labels }),
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: source.id, init: iterable, loc },
        ...(needsClose
          ? [
              {
                kind: "varDecl" as const,
                localId: needsClose.id,
                init: { kind: "boolLit" as const, value: false, type: BOOL, loc },
                loc,
              },
            ]
          : []),
        needsClose
          ? {
              kind: "tryCatch",
              tryBody: [loop],
              catchBody: null,
              catchLocalId: null,
              finallyBody: [
                {
                  kind: "if",
                  cond: varRef(needsClose.id, BOOL, loc),
                  then: [hop()],
                  else_: null,
                  loc,
                },
              ],
              loc,
            }
          : loop,
      ],
      loc,
    };
  };
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    // `for (x of xs)` over a PRE-DECLARED writable binding: JS assigns the
    // existing binding once per pass — one shared binding across iterations,
    // exactly the `var` loop-variable story. A destructuring head runs the
    // assignment machinery on the element; a member target (`o.p`, `o[i]`)
    // writes that member once per pass.
    const head = stmt.initializer as ts.Expression;
    const writes = loopTargetWrites(lowerer, head);
    if (writes === null)
      lowerer.unsupported(
        "SC1090",
        head,
        "for-of over this assignment target (declare the loop variable in the loop, or assign a writable variable or member)",
      );
    const elemType = elemValueT;
    const loc = locOf(head);
    const tmp = lowerer.declareHiddenLocal("%vof", elemType);
    const elemRef: IrExpr = { kind: "varRef", localId: tmp.id, type: elemType, loc };
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return forValues(tmp.id, [...writes(elemRef), ...body]);
  }
  const list = stmt.initializer;
  const resourceLoop = (list.flags & ts.NodeFlags.Using) !== 0;
  const isLet =
    (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
  const decl = list.declarations.nodes[0]!; // the grammar allows exactly one
  // `for (const [k, v] of pairs)` — a destructuring loop variable: the
  // element binds to a hidden per-iteration local and the pattern
  // desugars to reads of it at the top of the body, exactly the
  // declaration desugar (`const [k, v] = elem`) run once per iteration.
  // `var` pattern names ride the same desugar: bindPatternTarget assigns
  // their hoisted function-scoped slots instead of declaring locals.
  if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
    lowerer.scopes.push(new Map());
    try {
      const elemType = elemValueT;
      const loc = locOf(decl.name);
      const tmp = lowerer.declareHiddenLocal("%destr", elemType);
      const binds: IrStmt[] = [];
      lowerer.lowerBindingPattern(
        decl.name,
        () => ({ kind: "varRef", localId: tmp.id, type: elemType, loc }),
        elemType,
        isLet,
        binds,
      );
      const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
      return forValues(tmp.id, [...binds, ...body]);
    } finally {
      lowerer.scopes.pop();
    }
  }
  if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);

  lowerer.scopes.push(new Map());
  try {
    // `for (var x of xs)`: the element lands in a hidden per-iteration
    // local and the body opens by ASSIGNING it into the one hoisted
    // binding — closures capture the shared slot, and the value persists
    // after the loop (both Node-exact for var).
    const varTarget = forOfVarTarget(lowerer, decl, elemValueT);
    if (varTarget) {
      const elemType = elemValueT;
      const loc = locOf(decl.name);
      const tmp = lowerer.declareHiddenLocal("%vof", elemType);
      const write: IrStmt = {
        kind: "assign",
        localId: varTarget.id,
        value: lowerer.coerceInto(
          decl.name,
          { kind: "varRef", localId: tmp.id, type: elemType, loc },
          varTarget.type,
        ),
        loc,
      };
      const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
      return forValues(tmp.id, [write, ...body]);
    }
    const local = lowerer.declareLocal(decl.name, decl.name.text, elemValueT, isLet);
    const declaredElement = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
    if (
      !typeEquals(elemValueT, elementType) ||
      (declaredElement !== null &&
        lowerer.runtimeOptionalWidening(elemValueT, declaredElement) !== null)
    ) {
      const root = lowerer.runtimeOptionalRootOf(local);
      lowerer.runtimeOptionalLocals.add(root);
      lowerer.runtimeOptionalStorageLocals.add(root);
    }
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    if (!resourceLoop) return forValues(local.id, body);
    const resource = varRef(local.id, local.type, locOf(decl.name));
    const setup: IrStmt[] = [];
    const cleanup = cleanupForValue(lowerer, decl.name, resource, isAwaitUsing(list), setup);
    return forValues(local.id, [
      ...setup,
      {
        kind: "tryCatch",
        tryBody: body,
        catchBody: null,
        catchLocalId: null,
        finallyBody: cleanup,
        suppressFinallyErrors: true,
        loc: locOf(decl),
      },
    ]);
  } finally {
    lowerer.scopes.pop();
  }
}

/** Direct for-of over a represented typed array. The implicit iterator is
 * unobservable, so instantiate its source/cursor/done state as ordinary
 * hidden locals and share the retained numeric-iterator driver. */
function lowerForOfBytes(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr,
  labels?: string[],
): IrStmt {
  const loc = locOf(stmt);
  const source = lowerer.declareHiddenLocal("%numiterSource", iterable.type);
  const index = lowerer.declareHiddenLocal("%numiterIndex", F64);
  const done = lowerer.declareHiddenLocal("%numiterDone", BOOL);
  index.mutable = true;
  done.mutable = true;
  const loop = lowerForOfStoredNumericIterator(
    lowerer,
    stmt,
    {
      sourceLocalId: source.id,
      sourceType: iterable.type,
      indexLocalId: index.id,
      doneLocalId: done.id,
    },
    labels,
  );
  return {
    kind: "block",
    body: [
      { kind: "varDecl", localId: source.id, init: iterable, loc },
      // A for-of head calls %TypedArray%.prototype.values, which validates
      // the receiver: a detached view throws before the loop starts.
      ...(lowerer.buffersMutable && iterable.type.kind === "bytes"
        ? [
            requireLiveBytes(
              { kind: "varRef", localId: source.id, type: iterable.type, loc },
              "values",
              loc,
            ),
          ]
        : []),
      {
        kind: "varDecl",
        localId: index.id,
        init: { kind: "numLit", value: 0, type: F64, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: done.id,
        init: { kind: "boolLit", value: false, type: BOOL, loc },
        loc,
      },
      loop,
    ],
    loc,
  };
}

/** Drive a stored built-in numeric value iterator through its retained
 * protocol state. Unlike the ordinary array for-of IR, the cursor
 * advances BEFORE the source body: breaking or returning from the body
 * leaves the iterator positioned at the next element. Natural
 * exhaustion sets the sticky done bit; breaking early does not.
 *
 *   while (true) {
 *     if (%done) break;
 *     if (%index >= %source.length) { %done = true; break; }
 *     const value = %source[%index];
 *     %index += 1;
 *     <assign/bind head>; <body>
 *   }
 */
function lowerForOfStoredNumericIterator(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  state: {
    sourceLocalId: string;
    sourceType: IrType;
    indexLocalId: string;
    doneLocalId: string;
  },
  labels?: string[],
): IrStmt {
  let exprWrites: ((value: IrExpr) => IrStmt[]) | null = null;
  let exprTargetNode: ts.Identifier | null = null;
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    const head = stmt.initializer as ts.Expression;
    let target: ts.Node = head;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (ts.isIdentifier(target)) exprTargetNode = target;
    exprWrites = loopTargetWrites(lowerer, head);
    if (exprWrites === null)
      lowerer.unsupported(
        "SC1090",
        head,
        "for-of over this assignment target (declare the loop variable in the loop, or assign a writable variable or member)",
      );
  }
  const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
  if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
  const decl = list ? list.declarations.nodes[0]! : null;
  if (decl && !ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);

  const loc = locOf(stmt);
  const sourceT = state.sourceType;
  // A union of typed arrays and number arrays (indexed-unions.ts) reads
  // through its arms' own length and element reads.
  const unionArms = indexedUnionArms(lowerer, sourceT);
  if (
    !(
      (sourceT.kind === "array" && sourceT.elem.kind === "f64") ||
      sourceT.kind === "bytes" ||
      unionArms
    )
  ) {
    throw new InternalCompilerError("internal: retained numeric iterator has a non-numeric source");
  }

  const indexRef = (): IrExpr => varRef(state.indexLocalId, F64, loc);
  const doneRef = (): IrExpr => varRef(state.doneLocalId, BOOL, loc);
  const sourceRef = (): IrExpr => varRef(state.sourceLocalId, sourceT, loc);
  const sourceLength = (): IrExpr =>
    unionArms
      ? lowerIndexedUnionMember(lowerer, sourceRef(), unionArms, "length", loc)!
      : sourceT.kind === "array"
        ? {
            kind: "arrIntrinsic",
            method: "length",
            receiver: sourceRef(),
            args: [],
            type: F64,
            loc,
          }
        : {
            kind: "bytesIntrinsic",
            method: "length",
            receiver: sourceRef(),
            args: [],
            type: F64,
            loc,
          };
  const valueT =
    sourceT.kind === "array" || (unionArms && !allBytesArms(unionArms))
      ? arrayValueType(lowerer, F64)
      : F64;
  const sourceValue = (): IrExpr =>
    unionArms
      ? allBytesArms(unionArms)
        ? lowerIndexedUnionNumberRead(lowerer, sourceRef(), unionArms, indexRef(), loc)
        : lowerIndexedUnionRead(lowerer, sourceRef(), unionArms, indexRef(), loc)
      : sourceT.kind === "array"
        ? arrayValueRead(lowerer, sourceRef(), indexRef(), F64, loc)
        : {
            kind: "bytesIntrinsic",
            method: "get",
            receiver: sourceRef(),
            args: [indexRef()],
            type: F64,
            loc,
          };
  const one: IrExpr = { kind: "numLit", value: 1, type: F64, loc };

  lowerer.scopes.push(new Map());
  try {
    const varTarget = decl ? forOfVarTarget(lowerer, decl) : null;
    const value =
      varTarget || exprWrites
        ? lowerer.declareHiddenLocal("%numiterValue", valueT)
        : lowerer.declareLocal(
            decl!.name as ts.Identifier,
            (decl!.name as ts.Identifier).text,
            valueT,
            isLet,
          );
    if (!varTarget && valueT.kind === "union") {
      const root = lowerer.runtimeOptionalRootOf(value);
      lowerer.runtimeOptionalLocals.add(root);
      lowerer.runtimeOptionalStorageLocals.add(root);
    }
    const valueRef: IrExpr = varRef(value.id, valueT, loc);
    const blame: ts.Node = decl?.name ?? exprTargetNode ?? stmt.initializer;
    const head: IrStmt[] = [
      {
        kind: "if",
        cond: doneRef(),
        then: [{ kind: "break", loc }],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: {
          kind: "bin",
          op: ">=",
          left: indexRef(),
          right: sourceLength(),
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "assign",
            localId: state.doneLocalId,
            value: { kind: "boolLit", value: true, type: BOOL, loc },
            loc,
          },
          { kind: "break", loc },
        ],
        else_: null,
        loc,
      },
      {
        kind: "varDecl",
        localId: value.id,
        init: sourceValue(),
        loc,
      },
      {
        kind: "assign",
        localId: state.indexLocalId,
        value: { kind: "bin", op: "+", left: indexRef(), right: one, type: F64, loc },
        loc,
      },
      ...(varTarget
        ? [
            {
              kind: "assign",
              localId: varTarget.id,
              value: lowerer.coerceInto(blame, valueRef, varTarget.type),
              loc,
            } satisfies IrStmt,
          ]
        : exprWrites
          ? exprWrites(valueRef)
          : []),
    ];
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      ...(labels && { labels }),
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** A DIRECT `s.matchAll(re)` call: a stdlib matchAll property call on a
 * string-typed receiver with one regex-typed argument (parens stripped).
 * The shape the companion-index machinery serves. */
function directMatchAllCallOf(lowerer: Lowerer, e: ts.Expression): ts.CallExpression | null {
  let src = e;
  while (ts.isParenthesizedExpression(src)) src = src.expression;
  if (
    ts.isCallExpression(src) &&
    !src.questionDotToken &&
    src.arguments.nodes.length === 1 &&
    ts.isPropertyAccessExpression(src.expression) &&
    !src.expression.questionDotToken &&
    src.expression.name.text === "matchAll" &&
    lowerer.isStdlibMember(src.expression) &&
    lowerer.mapTypeOf(lowerer.typeOf(src.expression.expression))?.kind === "string" &&
    lowerer.mapTypeOf(lowerer.typeOf(src.arguments.nodes[0]!))?.kind === "regex"
  ) {
    return src;
  }
  return null;
}

/** `for (const m of s.matchAll(re))` — the companion-index desugar. The
 * eager drain (matchAllInto) fills the rows AND a number[] of each
 * match's UTF-16 start index in the same scan (a STORED drain arrives
 * with both already materialized — lowerVarStatement's interception);
 * the loop walks the rows by a hidden cursor, snapshotting the cursor
 * into a per-iteration local BEFORE it advances, so `continue` never
 * skips the advance. The body's `m.index` reads idxs[cursor-snapshot]
 * (registered by SYMBOL while the body lowers — shadowing declarations
 * have their own symbols and read normally; the companion is touched
 * only at an actual .index read). `.index` on a drain row is always a
 * number: every row matched, so `m.index ?? 0` folds to the number.
 *
 *   { const %midxs: number[] = []; const %mrows = matchAllInto(s, re, %midxs);
 *     let %miter = 0;
 *     while (%miter < %mrows.length) {
 *       const m = %mrows[%miter]; const %mcur = %miter; %miter += 1;
 *       <body — m.index reads %midxs[%mcur]> } }
 */
function lowerForOfMatchAll(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  call: ts.CallExpression | null,
  stored: { rows: IrExpr; idxsLocalId: string } | null,
): IrStmt {
  const list = stmt.initializer as ts.VariableDeclarationList;
  const decl = list.declarations.nodes[0]!;
  const name = decl.name as ts.Identifier;
  const loc = locOf(stmt);
  const rowT = arrayOf(STRING);
  const rowsT = arrayOf(rowT);
  const idxsT = arrayOf(F64);
  // Lower the drain OUTSIDE the loop's scope frame (its receiver/regex
  // belong to the enclosing scope).
  let rowsInit: IrExpr;
  let idxsLocalId: string;
  const prelude: IrStmt[] = [];
  if (call !== null) {
    const access = call.expression as ts.PropertyAccessExpression;
    const receiver = lowerer.lowerExpr(access.expression);
    const re = lowerer.lowerExpr(call.arguments.nodes[0]!);
    const idxs = lowerer.declareHiddenLocal("%midxs", idxsT);
    idxsLocalId = idxs.id;
    prelude.push({
      kind: "varDecl",
      localId: idxs.id,
      init: { kind: "arrayLit", elems: [], type: idxsT, loc },
      loc,
    });
    rowsInit = {
      kind: "regexIntrinsic",
      method: matchAllRowsReadByElements(lowerer, call, true)
        ? "matchAllCapturesInto"
        : "matchAllInto",
      receiver,
      args: [re, { kind: "varRef", localId: idxs.id, type: idxsT, loc }],
      type: rowsT,
      loc,
    };
  } else {
    rowsInit = stored!.rows;
    idxsLocalId = stored!.idxsLocalId;
  }
  lowerer.scopes.push(new Map());
  try {
    const rows = lowerer.declareHiddenLocal("%mrows", rowsT);
    const i = lowerer.declareHiddenLocal("%miter", F64);
    i.mutable = true; // the cursor reassigns (hidden locals default const)
    const m = lowerer.declareLocal(name, name.text, rowT, false);
    const cur = lowerer.declareHiddenLocal("%mcur", F64);
    const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
    const rowsRef = (): IrExpr => ({ kind: "varRef", localId: rows.id, type: rowsT, loc });
    const head: IrStmt[] = [
      {
        kind: "varDecl",
        localId: m.id,
        init: { kind: "arrayGet", arr: rowsRef(), index: iRef(), type: rowT, loc },
        loc,
      },
      { kind: "varDecl", localId: cur.id, init: iRef(), loc },
      {
        kind: "assign",
        localId: i.id,
        value: {
          kind: "bin",
          op: "+",
          left: iRef(),
          right: { kind: "numLit", value: 1, type: F64, loc },
          type: F64,
          loc,
        },
        loc,
      },
    ];
    const sym = lowerer.checker.getSymbolAtLocation(name);
    if (sym)
      lowerer.matchAllIndexBindings.set(sym, { idxsLocalId, curLocalId: cur.id, ctx: lowerer.ctx });
    let body: IrStmt[];
    try {
      body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    } finally {
      if (sym) lowerer.matchAllIndexBindings.delete(sym);
    }
    return {
      kind: "block",
      body: [
        ...prelude,
        { kind: "varDecl", localId: rows.id, init: rowsInit, loc },
        { kind: "varDecl", localId: i.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
        {
          kind: "while",
          cond: {
            kind: "bin",
            op: "<",
            left: iRef(),
            right: {
              kind: "arrIntrinsic",
              method: "length",
              receiver: rowsRef(),
              args: [],
              type: F64,
              loc,
            },
            type: BOOL,
            loc,
          },
          body: [...head, ...body],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** `for (const ch of s)` over a STRING: JS's string iterator, which walks
 * code POINTS — each pass binds the whole character (a two-unit string
 * for astral chars, where charAt/slice would return one surrogate half).
 * Desugars over a byte cursor into the WTF-8 data: a hidden byte offset
 * reads the character that starts there with the cpAtByte intrinsic and
 * advances by ITS byte count before the body runs (so `continue` never
 * skips the advance):
 *
 *   { const %s = <expr>; let %i = 0;
 *     while (%i < byteLength(%s)) { const ch = cpAtByte(%s, %i); %i += byteLength(ch); <body> } }
 *
 * Strings are immutable, so the byte count is stable and there is no
 * iterator state to unwind on throw; a lone surrogate is a one-unit
 * character with its own three-byte encoding, so every step lands on a
 * character start. */
/** for-of over a CLASS ITERABLE (classIteratorOf's shape) — the
 * iterator protocol as ordinary method calls:
 *
 *   { const %cit = <recv>; const %cii = %cit[Symbol.iterator]();
 *     while (true) {
 *       const %cir = %cii.next();
 *       if (%cir.done) break;          // when a done field exists
 *       const x = %cir.value;
 *       <body>
 *     } }
 *
 * A result record with NO done field never terminates — exactly JS
 * (undefined is falsy forever; Node loops forever too). An iterator with
 * return() is closed when the loop leaves after a value arrived (break,
 * return, or a throw from the body), as IteratorClose does: a done flag
 * set around each step guards the call in a finally, and after a throw
 * from the body an error from return() is dropped. A throw from next()
 * does not close. `done: true` results bind nothing (the loop breaks
 * before the value read), matching JS's ignore-the-final-value rule. */
function lowerForOfClassIterator(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr,
  cit: ClassIteratorInfo,
  labels?: string[],
): IrStmt {
  let exprWrites: ((value: IrExpr) => IrStmt[]) | null = null;
  let exprTargetNode: ts.Identifier | null = null;
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    // `for (v of new MyStringIterator)` over a PRE-DECLARED target: a
    // binding assign, a destructuring assignment, or a member write runs
    // once per pass (the string head's rule).
    const head = stmt.initializer as ts.Expression;
    let target: ts.Node = head;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (ts.isIdentifier(target)) exprTargetNode = target;
    exprWrites = loopTargetWrites(lowerer, head);
    if (exprWrites === null)
      lowerer.unsupported(
        "SC1090",
        head,
        "for-of over this assignment target (declare the loop variable in the loop, or assign a writable variable or member)",
      );
  }
  const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
  if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
  const decl = list ? list.declarations.nodes[0]! : null;
  // A DESTRUCTURING loop variable (`for (const [name, value] of pairs)`,
  // `for (const { name, value } of attrs)`) binds from the yielded value
  // exactly as a `const [name, value] = value` declaration does, so the
  // pattern runs over the `%vof` hidden local below.
  const pattern = decl !== null && !ts.isIdentifier(decl.name) ? decl.name : null;
  const loc = locOf(stmt);
  lowerer.scopes.push(new Map());
  try {
    const recv = lowerer.declareHiddenLocal("%cit", iterable.type);
    const it = lowerer.declareHiddenLocal("%cii", cit.iterT);
    const r = lowerer.declareHiddenLocal("%cir", cit.resultT);
    const recvRef: IrExpr = { kind: "varRef", localId: recv.id, type: iterable.type, loc };
    const itRef = (): IrExpr => ({ kind: "varRef", localId: it.id, type: cit.iterT, loc });
    const nextRead = lowerer.classIteratorNextRead(cit, itRef(), loc);
    const next = nextRead ? lowerer.declareHiddenLocal("%cin", nextRead.type) : null;
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: cit.resultT, loc });
    const done = cit.hasReturn ? lowerer.declareHiddenLocal("%cid", BOOL) : null;
    if (done) done.mutable = true;
    const setDone = (value: boolean): IrStmt[] =>
      done
        ? [
            {
              kind: "assign",
              localId: done.id,
              value: { kind: "boolLit", value, type: BOOL, loc },
              loc,
            },
          ]
        : [];
    const varTarget = decl !== null && pattern === null ? forOfVarTarget(lowerer, decl) : null;
    const x =
      varTarget || pattern || exprWrites
        ? lowerer.declareHiddenLocal("%vof", cit.valueT)
        : lowerer.declareLocal(
            decl!.name as ts.Identifier,
            (decl!.name as ts.Identifier).text,
            cit.valueT,
            isLet,
          );
    const xRef: IrExpr = { kind: "varRef", localId: x.id, type: cit.valueT, loc };
    const blame: ts.Node = decl?.name ?? exprTargetNode ?? stmt.initializer;
    const patternBind: IrStmt[] = [];
    if (pattern !== null)
      lowerer.lowerBindingPattern(pattern, () => xRef, cit.valueT, isLet, patternBind);
    const head: IrStmt[] = [
      ...setDone(true),
      {
        kind: "varDecl",
        localId: r.id,
        init: lowerer.classIteratorNextCall(
          cit,
          itRef(),
          next ? varRef(next.id, next.type, loc) : null,
          loc,
        ),
        loc,
      },
      ...(cit.hasDone
        ? [
            {
              kind: "if",
              cond: {
                kind: "recordGet",
                obj: rRef(),
                shapeId: cit.resultT.shapeId,
                field: "done",
                type: BOOL,
                loc,
              },
              then: [{ kind: "break", loc }],
              else_: null,
              loc,
            } satisfies IrStmt,
          ]
        : []),
      {
        kind: "varDecl",
        localId: x.id,
        init: {
          kind: "recordGet",
          obj: rRef(),
          shapeId: cit.resultT.shapeId,
          field: "value",
          type: cit.valueT,
          loc,
        },
        loc,
      },
      // The iterator is open from the moment next() yields a value: Node's
      // IteratorClose runs return() when the loop head's own work throws —
      // a setter the assignment target calls, a computed key, a
      // destructuring target — so the close flag must be clear before the
      // target is written, not after. (A next() that throws keeps it set:
      // there is no open iterator to close then.)
      ...setDone(false),
      ...(varTarget
        ? [
            {
              kind: "assign",
              localId: varTarget.id,
              value: lowerer.coerceInto(blame, xRef, varTarget.type),
              loc,
            } satisfies IrStmt,
          ]
        : exprWrites
          ? exprWrites(xRef)
          : []),
      // A destructuring loop variable binds from the value just read, in
      // the body's own control flow: an abrupt completion there (a trapping
      // position read, a throwing default) closes the iterator like the
      // rest of the body does.
      ...patternBind,
    ];
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      ...(labels && { labels }),
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: recv.id, init: iterable, loc },
        {
          kind: "varDecl",
          localId: it.id,
          init: lowerer.classIteratorOpenCall(cit, recvRef, loc),
          loc,
        },
        ...(next && nextRead
          ? [{ kind: "varDecl", localId: next.id, init: nextRead, loc } satisfies IrStmt]
          : []),
        ...(done
          ? [
              {
                kind: "varDecl",
                localId: done.id,
                init: { kind: "boolLit", value: true, type: BOOL, loc },
                loc,
              } satisfies IrStmt,
              {
                kind: "tryCatch",
                tryBody: [loop],
                catchBody: null,
                catchLocalId: null,
                dropFinallyErrors: true,
                finallyBody: [
                  {
                    kind: "if",
                    cond: {
                      kind: "unary",
                      op: "!",
                      operand: { kind: "varRef", localId: done.id, type: BOOL, loc },
                      type: BOOL,
                      loc,
                    },
                    then: [
                      {
                        kind: "exprStmt",
                        expr: lowerer.classIteratorReturnCall(cit, itRef(), loc),
                        loc,
                      },
                    ],
                    else_: null,
                    loc,
                  },
                ],
                loc,
              } satisfies IrStmt,
            ]
          : [loop]),
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** A checked IteratorRecord stays live throughout the loop. Cache next once,
 * read done before value, and close only after a yielded value has arrived.
 * Abrupt body throws retain precedence over errors raised by return(). */
function lowerForOfDyn(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr,
  labels?: string[],
  asyncLoop = false,
  syncOpen = false,
): IrStmt {
  const loc = locOf(stmt);
  const spell = notIterableSpelling(stmt.expression, asyncLoop ? "async iterable" : "iterable");
  const iterator = lowerer.declareHiddenLocal("%dofIterator", DYN);
  const next = lowerer.declareHiddenLocal("%dofNext", DYN);
  const fast = lowerer.declareHiddenLocal("%dofNative", BOOL);
  const generator = lowerer.declareHiddenLocal("%dofGenerator", F64);
  const done = lowerer.declareHiddenLocal("%dofDone", BOOL);
  done.mutable = true;
  const value = lowerer.declareHiddenLocal("%dofValue", DYN);
  const returned = lowerer.declareHiddenLocal("%dofReturn", DYN);
  const closed = lowerer.declareHiddenLocal("%dofClosed", DYN);
  const needsClose = lowerer.declareHiddenLocal("%dofNeedsClose", BOOL);
  needsClose.mutable = true;
  const error = lowerer.declareHiddenLocal("%dofError", CAUGHT);
  const syncIterator = asyncLoop ? lowerer.declareHiddenLocal("%dofSync", BOOL) : null;
  const array = asyncLoop ? null : arrayLoop(lowerer);
  lowerer.untypedLoops.set(generator, {
    kind: generator.id,
    value: value.id,
    iterator: iterator.id,
    next: next.id,
    done: done.id,
    async: asyncLoop,
    sync: syncIterator?.id ?? null,
  });
  const awaitDyn = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "async.awaitDyn",
    args: [value],
    type: DYN,
    loc,
  });
  const get = (source: IrExpr, key: string): IrExpr => ({
    kind: "dynKeyGet",
    value: source,
    key: { kind: "strLit", value: key, type: STRING, loc },
    type: DYN,
    loc,
  });
  const check = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "dyn.iteratorResult",
    args: [value],
    type: DYN,
    loc,
  });
  const call = (callee: IrExpr, receiver: IrExpr): IrExpr =>
    check({
      kind: "dynCall",
      callee,
      receiver,
      calleeName: "iterator method",
      args: [],
      type: DYN,
      loc,
    });
  const setClose = (value: boolean): IrStmt => ({
    kind: "assign",
    localId: needsClose.id,
    value: { kind: "boolLit", value, type: BOOL, loc },
    loc,
  });
  const closeWith = (target: IrExpr): IrStmt[] => [
    {
      kind: "varDecl",
      localId: returned.id,
      init: get(target, "return"),
      loc,
    },
    {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: {
          kind: "dynTest",
          test: "nullish",
          value: varRef(returned.id, DYN, loc),
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "varDecl",
          localId: closed.id,
          // return()'s (awaited) result must be an object, as for next().
          init: asyncLoop
            ? check(
                awaitDyn({
                  kind: "dynCall",
                  callee: varRef(returned.id, DYN, loc),
                  receiver: target,
                  calleeName: "iterator method",
                  args: [],
                  type: DYN,
                  loc,
                }),
              )
            : call(varRef(returned.id, DYN, loc), target),
          loc,
        },
        // A synchronous iterator's return() result is read as the
        // async-from-sync iterator reads it: done, then the value, which is
        // awaited, so a rejected promise there rejects the loop.
        ...(syncIterator
          ? [
              {
                kind: "if",
                cond: varRef(syncIterator.id, BOOL, loc),
                then: [
                  { kind: "exprStmt", expr: get(varRef(closed.id, DYN, loc), "done"), loc },
                  {
                    kind: "exprStmt",
                    expr: awaitDyn(get(varRef(closed.id, DYN, loc), "value")),
                    loc,
                  },
                ],
                else_: null,
                loc,
              } satisfies IrStmt,
            ]
          : []),
      ],
      else_: null,
      loc,
    },
  ];
  const close = (): IrStmt[] => {
    const original = varRef(iterator.id, DYN, loc);
    if (array === null) return closeWith(original);
    const receiver = lowerer.declareHiddenLocal("%dofCloseIterator", DYN);
    return [
      {
        kind: "varDecl",
        localId: receiver.id,
        init: iteratorForClose(array, original, loc),
        loc,
      },
      ...closeWith(varRef(receiver.id, DYN, loc)),
    ];
  };
  const elemInit = (): IrExpr => varRef(value.id, DYN, loc);
  lowerer.scopes.push(new Map());
  try {
    const binds: IrStmt[] = [];
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      // Pre-declared heads: the dyn element lands in a hidden per-iteration
      // local, then a binding assign, a destructuring assignment, or a member
      // write runs once per pass (JS's shared-target rule).
      const head = stmt.initializer as ts.Expression;
      const writes = loopTargetWrites(lowerer, head);
      if (writes === null)
        lowerer.unsupported(
          "SC1090",
          head,
          "for-of over this assignment target (declare the loop variable in the loop, or assign a writable variable or member)",
        );
      const tmp = lowerer.declareHiddenLocal("%vof", DYN);
      binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
      binds.push(...writes({ kind: "varRef", localId: tmp.id, type: DYN, loc }));
    } else {
      const list = stmt.initializer;
      if ((list.flags & ts.NodeFlags.Using) !== 0) {
        lowerer.unsupported(
          "SC1090",
          list,
          "'using' declarations (dispose-at-scope-exit semantics)",
        );
      }
      const isLet =
        (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
      const decl = list.declarations.nodes[0]!;
      if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
        const tmp = lowerer.declareHiddenLocal("%destr", DYN);
        binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
        lowerer.lowerBindingPattern(
          decl.name,
          () => ({ kind: "varRef", localId: tmp.id, type: DYN, loc }),
          DYN,
          isLet,
          binds,
        );
      } else if (ts.isIdentifier(decl.name)) {
        const varTarget = forOfVarTarget(lowerer, decl, DYN);
        if (varTarget) {
          // `for (var x of d)`: the element mechanics stay on a hidden
          // per-iteration local; the body opens by assigning the ONE
          // hoisted var binding (the array head's rule).
          const tmp = lowerer.declareHiddenLocal("%vof", DYN);
          binds.push({ kind: "varDecl", localId: tmp.id, init: elemInit(), loc });
          binds.push({
            kind: "assign",
            localId: varTarget.id,
            value: lowerer.coerceInto(
              decl.name,
              { kind: "varRef", localId: tmp.id, type: DYN, loc },
              varTarget.type,
            ),
            loc,
          });
        } else {
          const local = lowerer.declareLocal(decl.name, decl.name.text, DYN, isLet);
          binds.push({ kind: "varDecl", localId: local.id, init: elemInit(), loc });
        }
      } else {
        lowerer.unsupported("SC1031", decl.name);
      }
    }
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        setClose(false),
        {
          kind: "varDecl",
          localId: value.id,
          init: syncIterator
            ? asyncIteratorValue(
                lowerer,
                varRef(iterator.id, DYN, loc),
                varRef(next.id, DYN, loc),
                varRef(syncIterator.id, BOOL, loc),
                done,
                loc,
              )
            : iteratorValue(
                lowerer,
                varRef(iterator.id, DYN, loc),
                varRef(next.id, DYN, loc),
                varRef(fast.id, BOOL, loc),
                done,
                loc,
                "iterator method",
                array,
              ),
          loc,
        },
        {
          kind: "if",
          cond: varRef(done.id, BOOL, loc),
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        setClose(true),
        ...binds,
        ...body,
      ],
      ...(labels && { labels }),
      loc,
    };
    return {
      kind: "block",
      body: [
        ...openIterator(
          lowerer,
          array,
          iterator,
          iterable,
          (source) =>
            check({
              kind: "libCall",
              fn: asyncLoop && !syncOpen ? "dyn.asyncIteratorOpen" : "dyn.iterator",
              args: [source, { kind: "strLit", value: spell, type: STRING, loc }],
              type: DYN,
              loc,
            }),
          loc,
        ),
        ...(syncIterator
          ? [
              {
                kind: "varDecl",
                localId: syncIterator.id,
                init: syncOpen
                  ? { kind: "boolLit", value: true, type: BOOL, loc }
                  : {
                      kind: "libCall",
                      fn: "dyn.asyncIteratorWasSync",
                      args: [],
                      type: BOOL,
                      loc,
                    },
                loc,
              } satisfies IrStmt,
            ]
          : []),
        {
          kind: "varDecl",
          localId: next.id,
          init: iteratorNext(array, get(varRef(iterator.id, DYN, loc), "next"), loc),
          loc,
        },
        {
          kind: "varDecl",
          localId: fast.id,
          init: asyncLoop
            ? { kind: "boolLit", value: false, type: BOOL, loc }
            : iteratorCanStep(varRef(iterator.id, DYN, loc), varRef(next.id, DYN, loc), loc),
          loc,
        },
        // Which of the program's generator types the iterator is, once
        // generator-dynamic-dispatch.ts knows them; 0 keeps the protocol.
        {
          kind: "varDecl",
          localId: generator.id,
          init: { kind: "numLit", value: 0, type: F64, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: done.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: needsClose.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: [
            {
              kind: "if",
              cond: varRef(needsClose.id, BOOL, loc),
              then: [
                setClose(false),
                {
                  kind: "tryCatch",
                  tryBody: close(),
                  catchBody: [],
                  catchLocalId: null,
                  finallyBody: null,
                  loc,
                },
              ],
              else_: null,
              loc,
            },
            { kind: "rethrow", localId: error.id, loc },
          ],
          catchLocalId: error.id,
          finallyBody: [
            { kind: "if", cond: varRef(needsClose.id, BOOL, loc), then: close(), else_: null, loc },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** One step of `for await` over a checked-dynamic iterator: await next()'s
 * result, read done before value, and await each value of a synchronous
 * iterator, including its final one, as the async-from-sync iterator does. */
function asyncIteratorValue(
  lowerer: Lowerer,
  iterator: IrExpr,
  next: IrExpr,
  sync: IrExpr,
  done: IrLocal,
  loc: SrcLoc,
): IrExpr {
  const result = lowerer.declareHiddenLocal("%asyncIteratorResult", DYN);
  const get = (key: string): IrExpr => ({
    kind: "dynKeyGet",
    value: varRef(result.id, DYN, loc),
    key: { kind: "strLit", value: key, type: STRING, loc },
    type: DYN,
    loc,
  });
  const awaitDyn = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "async.awaitDyn",
    args: [value],
    type: DYN,
    loc,
  });
  return {
    kind: "seqExpr",
    type: DYN,
    loc,
    stmts: [
      {
        kind: "varDecl",
        localId: result.id,
        init: {
          kind: "libCall",
          fn: "dyn.iteratorResult",
          args: [
            awaitDyn({
              kind: "dynCall",
              callee: next,
              receiver: iterator,
              calleeName: "iterator method",
              args: [],
              type: DYN,
              loc,
            }),
          ],
          type: DYN,
          loc,
        },
        loc,
      },
      {
        kind: "assign",
        localId: done.id,
        value: { kind: "dynTest", test: "truthy", value: get("done"), type: BOOL, loc },
        loc,
      },
    ],
    // A synchronous iterator's final value is still read and awaited, so a
    // throwing getter or a rejected promise there rejects the loop.
    result: {
      kind: "ternary",
      cond: sync,
      then: {
        kind: "ternary",
        cond: varRef(done.id, BOOL, loc),
        then: {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: awaitDyn(get("value")), loc }],
          result: dynUndefinedExpr(loc),
          type: DYN,
          loc,
        },
        else_: awaitDyn(get("value")),
        type: DYN,
        loc,
      },
      else_: {
        kind: "ternary",
        cond: varRef(done.id, BOOL, loc),
        then: dynUndefinedExpr(loc),
        else_: get("value"),
        type: DYN,
        loc,
      },
      type: DYN,
      loc,
    },
  };
}

function lowerForOfString(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr,
  labels?: string[],
  awaitsResults = false,
): IrStmt {
  let exprWrites: ((value: IrExpr) => IrStmt[]) | null = null;
  let exprTargetNode: ts.Identifier | null = null;
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    // `for (v of "hello")` over a PRE-DECLARED target: a binding assign, a
    // destructuring assignment, or a member write runs once per pass (the
    // array head's rule), from the per-iteration code point.
    const head = stmt.initializer as ts.Expression;
    let target: ts.Node = head;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (ts.isIdentifier(target)) exprTargetNode = target;
    exprWrites = loopTargetWrites(lowerer, head);
    if (exprWrites === null)
      lowerer.unsupported(
        "SC1090",
        head,
        "for-of over this assignment target (declare the loop variable in the loop, or assign a writable variable or member)",
      );
  }
  const list = ts.isVariableDeclarationList(stmt.initializer) ? stmt.initializer : null;
  if (list && (list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isLet = list !== null && (list.flags & ts.NodeFlags.Let) !== 0;
  const decl = list ? list.declarations.nodes[0]! : null; // the grammar allows exactly one
  const loc = locOf(stmt);
  lowerer.scopes.push(new Map());
  try {
    const s = lowerer.declareHiddenLocal("%strof", STRING);
    const i = lowerer.declareHiddenLocal("%iterof", F64);
    i.mutable = true; // the byte cursor reassigns (hidden locals default const)
    const sRef = (): IrExpr => ({ kind: "varRef", localId: s.id, type: STRING, loc });
    const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
    // `for (var c of str)`: the character mechanics stay on a hidden
    // per-iteration local; the body opens by assigning it into the ONE
    // hoisted var binding (see forOfVarTarget). Pre-declared expression
    // heads assign their existing binding the same way. PATTERN heads
    // (`for (const [half] of "😀x")`) destructure the per-iteration
    // code point through the string-source pattern lowerings — each
    // element is a genuine one-code-point string.
    const declPattern =
      decl !== null && !ts.isIdentifier(decl.name)
        ? (decl.name as ts.ArrayBindingPattern | ts.ObjectBindingPattern)
        : null;
    const varTarget = decl && !declPattern ? forOfVarTarget(lowerer, decl) : null;
    const ch =
      varTarget || declPattern || exprWrites || awaitsResults
        ? lowerer.declareHiddenLocal("%vof", STRING)
        : lowerer.declareLocal(
            decl!.name as ts.Identifier,
            (decl!.name as ts.Identifier).text,
            STRING,
            isLet,
          );
    const chRef: IrExpr = { kind: "varRef", localId: ch.id, type: STRING, loc };
    const advance: IrStmt = {
      kind: "assign",
      localId: i.id,
      value: {
        kind: "bin",
        op: "+",
        left: iRef(),
        right: {
          kind: "strIntrinsic",
          method: "byteLength",
          receiver: chRef,
          args: [],
          type: F64,
          loc,
        },
        type: F64,
        loc,
      },
      loc,
    };
    const writeTarget = (): IrStmt[] => {
      if (varTarget)
        return [
          {
            kind: "assign",
            localId: varTarget.id,
            value: lowerer.coerceInto(decl?.name ?? exprTargetNode!, chRef, varTarget.type),
            loc,
          },
        ];
      if (exprWrites) return exprWrites(chRef);
      if (awaitsResults && !declPattern) {
        const local = lowerer.declareLocal(
          decl!.name as ts.Identifier,
          (decl!.name as ts.Identifier).text,
          STRING,
          isLet,
        );
        return [{ kind: "varDecl", localId: local.id, init: chRef, loc }];
      }
      return [];
    };
    const readCh: IrStmt = {
      kind: "varDecl",
      localId: ch.id,
      init: {
        kind: "strIntrinsic",
        method: "cpAtByte",
        receiver: sRef(),
        args: [iRef()],
        type: STRING,
        loc,
      },
      loc,
    };
    const hop = (): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
      loc,
    });
    const needsClose = awaitsResults ? lowerer.declareHiddenLocal("%strofNeedsClose", BOOL) : null;
    if (needsClose) needsClose.mutable = true;
    const setClose = (owed: boolean): IrStmt => ({
      kind: "assign",
      localId: needsClose!.id,
      value: { kind: "boolLit", value: owed, type: BOOL, loc },
      loc,
    });
    const head: IrStmt[] = awaitsResults
      ? [readCh, advance, hop(), hop(), setClose(true), ...writeTarget()]
      : [readCh, ...writeTarget(), advance];
    if (declPattern) {
      lowerer.lowerBindingPattern(declPattern, () => chRef, STRING, isLet, head);
    }
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    const end = (): IrStmt => ({
      kind: "if",
      cond: {
        kind: "bin",
        op: ">=",
        left: iRef(),
        right: {
          kind: "strIntrinsic",
          method: "byteLength",
          receiver: sRef(),
          args: [],
          type: F64,
          loc,
        },
        type: BOOL,
        loc,
      },
      then: [setClose(false), hop(), hop(), { kind: "break", loc }],
      else_: null,
      loc,
    });
    const lengthRef = (): IrExpr => ({
      kind: "strIntrinsic",
      method: "byteLength",
      receiver: sRef(),
      args: [],
      type: F64,
      loc,
    });
    const walkCond: IrExpr = awaitsResults
      ? { kind: "boolLit", value: true, type: BOOL, loc }
      : {
          kind: "bin",
          op: "<",
          left: iRef(),
          right: lengthRef(),
          type: BOOL,
          loc,
        };
    const walkBody: IrStmt[] = awaitsResults ? [end(), ...head, ...body] : [...head, ...body];
    const walk = (): IrStmt => ({
      kind: "while",
      cond: walkCond,
      body: walkBody,
      ...(labels && { labels }),
      loc,
    });
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: s.id, init: iterable, loc },
        { kind: "varDecl", localId: i.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
        ...(needsClose
          ? [
              {
                kind: "varDecl" as const,
                localId: needsClose.id,
                init: { kind: "boolLit" as const, value: false, type: BOOL, loc },
                loc,
              },
            ]
          : []),
        needsClose
          ? {
              kind: "tryCatch",
              tryBody: [walk()],
              catchBody: null,
              catchLocalId: null,
              finallyBody: [
                {
                  kind: "if",
                  cond: varRef(needsClose.id, BOOL, loc),
                  then: [hop()],
                  else_: null,
                  loc,
                },
              ],
              loc,
            }
          : walk(),
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** for-in loops. The key set is Node's own-enumerable-keys walk, lowered
 * per receiver kind:
 * - RECORDS (fixed shapes): iteration over exactly the keys Object.keys
 *   answers — the shared interned keys helper (recordKeysArrayCall):
 *   declaration order, fields holding the undefined arm of their union
 *   skipped at runtime (SEMANTICS.md 37's rules verbatim). The key list
 *   snapshots at loop entry, which IS Node's for-in contract for keys
 *   ADDED during the walk (never visited); fixed shapes cannot lose keys
 *   mid-loop (no delete), so the snapshot is exact.
 * - INDEX-SIGNATURE shapes: the same Object.keys hybrid/pure walk
 *   (declared fields first, then the overflow in JS own-key order —
 *   objectIterOverIndexShape's "keys" arm, same intern key). Adds during
 *   the loop are correctly NOT visited (the snapshot); PURE shapes —
 *   the one record kind where `delete obj[k]` is lowered — additionally
 *   guard every visit with a live presence test, Node's HasProperty
 *   re-check, so keys deleted before their turn are skipped exactly
 *   like Node.
 * - ARRAYS: Node's canonical ascending index strings. The key set
 *   snapshots at entry (pushes during the body are NOT visited — V8's
 *   own-keys snapshot, verified against Node) while each visit re-checks
 *   presence (i < live length), so pops during the body skip exactly
 *   like Node. Sparse arrays cannot exist here (hole creation traps).
 * - globalThis: Node 24's enumerable globals in Node's order, then the
 *   program's own global properties, as keys of a fresh object.
 * - JavaScript program classes use their live property-creation table.
 *   TypeScript and runtime-owned layouts keep the class-instance fence.
 * Bindings mirror for-of's: const/let declare the per-iteration string
 * local, `var` assigns the hoisted shared slot, a pre-declared
 * identifier target assigns per pass; destructuring heads are tsc
 * errors. */
function lowerForIn(lowerer: Lowerer, stmt: ts.ForInStatement): IrStmt {
  const labels = lowerer.takeLabels();
  const loc = locOf(stmt);
  // The global object visits Node's enumerable globals, then the
  // program's own global properties (scr_global_for_in_object).
  let receiver: IrExpr =
    stdlibGlobalNameOf(lowerer, stmt.expression) === "globalThis"
      ? { kind: "libCall", fn: "global.forInObject", args: [], type: DYN, loc }
      : lowerer.lowerExpr(stmt.expression);
  // An admitted TS2407 site: the checker typed the right side from the
  // value the program last stored in it, not from what it holds (React's
  // `for (propName in ((childrenLength = type.defaultProps), childrenLength))`
  // is typed `number` and walks an object). Node enumerates whatever value
  // arrives, which the checked-dynamic walk answers exactly.
  if (lowerer.opinionAt(stmt.expression, 2407)) receiver = lowerer.coerceToExpected(receiver, DYN);
  if (receiver.type.kind === "object") {
    const info = lowerer.classes.get(receiver.type.className);
    let root = info;
    while (root?.base) root = root.base;
    if (
      info?.decl &&
      isJsSourceFile(ts.getSourceFileOfNode(info.decl)) &&
      !info.def.runtime &&
      !root?.def.runtime &&
      !info.builtinError &&
      !info.builtinEmitter &&
      !info.builtinStream
    ) {
      receiver = lowerer.coerceToExpected(receiver, DYN);
    }
  }
  return lowerForInReceiver(lowerer, stmt, labels, receiver);
}

/** for-in over the lowered `receiver` of `stmt`. */
function lowerForInReceiver(
  lowerer: Lowerer,
  stmt: ts.ForInStatement,
  labels: string[] | undefined,
  receiver: IrExpr,
): IrStmt {
  const loc = locOf(stmt);
  const recvT = receiver.type;
  // A receiver that may be null or undefined: for-in visits nothing for
  // either, and walks a present value as its own type. The receiver is
  // evaluated once.
  if (recvT.kind === "union") {
    const arms = lowerer.unions.get(recvT.unionId)?.arms ?? [];
    const present = arms.filter((arm) => arm.kind !== "undefinedT" && arm.kind !== "nullT");
    if (present.length === 1 && present.length < arms.length) {
      const arm = present[0]!;
      const tag = lowerer.armTag(recvT.unionId, arm);
      const recv = lowerer.declareHiddenLocal("%innullable", recvT);
      const ref = varRef(recv.id, recvT, loc);
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: recvT.unionId,
        tag,
        value: ref,
        type: arm,
        loc,
      };
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: recv.id, init: receiver, loc },
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: recvT.unionId,
              tag,
              negated: false,
              value: ref,
              type: BOOL,
              loc,
            },
            then: [lowerForInReceiver(lowerer, stmt, labels, narrowed)],
            else_: null,
            loc,
          },
        ],
        loc,
      };
    }
  }
  if (recvT.kind === "dyn") {
    const recv = lowerer.declareHiddenLocal("%indyn", DYN);
    const ref: IrExpr = { kind: "varRef", localId: recv.id, type: DYN, loc };
    const keys: IrExpr = {
      kind: "libCall",
      fn: "dyn.forInKeyStrings",
      args: [ref],
      type: arrayOf(STRING),
      loc,
    };
    // A stable snapshot (a typed record's fields) needs no live presence
    // test per visit.
    const stable = lowerer.declareHiddenLocal("%instable", BOOL);
    const loop = lowerForInOverKeys(lowerer, stmt, keys, labels, (key) => ({
      kind: "ternary",
      cond: { kind: "varRef", localId: stable.id, type: BOOL, loc },
      then: { kind: "boolLit", value: true, type: BOOL, loc },
      else_: classForInHasKey(lowerer, ref, key, loc),
      type: BOOL,
      loc,
    }));
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: recv.id, init: receiver, loc },
        {
          kind: "varDecl",
          localId: stable.id,
          init: { kind: "libCall", fn: "dyn.forInStable", args: [ref], type: BOOL, loc },
          loc,
        },
        loop,
      ],
      loc,
    };
  }
  if (recvT.kind === "array") return lowerForInArray(lowerer, stmt, labels, receiver);
  if (recvT?.kind === "record") {
    const shape = lowerer.shapes.get(recvT.shapeId);
    if (shape && !shape.tuple) {
      if (receiver.type.kind !== "record")
        lowerer.badType(stmt.expression, lowerer.typeOf(stmt.expression));
      const rShape = lowerer.shapes.get(receiver.type.shapeId);
      if (!rShape)
        throw new InternalCompilerError(`lowerer bug: unknown shape ${receiver.type.shapeId}`);
      // Accessor-carrying shapes: Node's for-in visits the accessor
      // NAMES (own enumerable properties) — the static key walk omits
      // them (accessor slots live outside declaredOrder), so the loop
      // fences rather than skip keys.
      fencePerfEntryKeyWalk(lowerer, receiver.type, stmt.expression, "for-in");
      fenceX509KeyWalk(lowerer, receiver.type, stmt.expression, "for-in");
      if (shapeHasAccessorSlots(rShape)) {
        lowerer.unsupported(
          "SC1090",
          stmt.expression,
          "for-in over a shape carrying get/set accessor properties (Node visits the accessor names — the static key walk cannot; read the properties explicitly)",
        );
      }
      const keysT: IrType & { kind: "array" } = { kind: "array", elem: STRING };
      if (rShape.indexValue && rShape.fields.length === 0) {
        // PURE index-signature shape — the one record kind whose keys
        // can DISAPPEAR mid-walk (`delete obj[k]` is lowered for it):
        // bind the receiver once and guard every visit with live
        // presence, Node's HasProperty re-check (a key deleted before
        // its turn is skipped; the snapshot still bounds adds).
        const recv = lowerer.declareHiddenLocal("%inrec", receiver.type);
        const shapeId = receiver.type.shapeId;
        const recvRef = (): IrExpr => ({
          kind: "varRef",
          localId: recv.id,
          type: receiver.type,
          loc,
        });
        const keys = objectIterOverIndexShape(
          lowerer,
          stmt.expression,
          "keys",
          receiver.type,
          rShape,
          recvRef(),
          keysT,
          loc,
        );
        // The overflow map's hashed key set answers presence directly; a
        // fresh key list per visit would make the walk quadratic.
        const guard = (kRef: IrExpr): IrExpr => ({
          kind: "recordOvfHas",
          obj: recvRef(),
          shapeId,
          key: kRef,
          type: BOOL,
          loc,
        });
        const loop = lowerForInOverKeys(lowerer, stmt, keys, labels, guard);
        return {
          kind: "block",
          body: [{ kind: "varDecl", localId: recv.id, init: receiver, loc }, loop],
          loc,
        };
      }
      // Fixed and hybrid shapes cannot lose keys mid-walk (no delete;
      // an undefined-arm write agrees with the snapshot under the
      // SEMANTICS.md 37 stance), so the snapshot alone is exact.
      const keys = rShape.indexValue
        ? objectIterOverIndexShape(
            lowerer,
            stmt.expression,
            "keys",
            receiver.type,
            rShape,
            receiver,
            keysT,
            loc,
          )
        : recordKeysArrayCall(lowerer, receiver, receiver.type, rShape, loc);
      return lowerForInOverKeys(lowerer, stmt, keys, labels);
    }
    lowerer.unsupported(
      "SC1052",
      stmt.expression,
      "for-in over tuples (the positions are fixed — a for loop over indices reads them)",
    );
  }
  if (recvT?.kind === "object") {
    lowerer.unsupported(
      "SC1052",
      stmt.expression,
      "for-in over class instances (which keys exist on an instance depends on runtime property creation the class model does not track — for-in over records and arrays compiles)",
    );
  }
  lowerer.unsupported(
    "SC1052",
    stmt.expression,
    `for-in over '${lowerer.checker.typeToString(lowerer.typeOf(stmt.expression))}' receivers (records, index-signature shapes, arrays, and globalThis enumerate)`,
  );
}

/** The record arms' shared tail: a for-of over the snapshotted keys array
 * with for-in's binding forms. `guard` (pure index shapes) wraps each
 * visit — writes to shared bindings and the body itself — in a live
 * presence test, so a skipped key never assigns the binding either
 * (Node: the loop variable only ever holds VISITED keys). */
function lowerForInOverKeys(
  lowerer: Lowerer,
  stmt: ts.ForInStatement,
  keys: IrExpr,
  labels: string[] | undefined,
  guard?: (kRef: IrExpr) => IrExpr,
): IrStmt {
  const loc = locOf(stmt);
  const visit = (keyLocalId: string, writes: IrStmt[], body: IrStmt[]): IrStmt[] => {
    if (!guard) return [...writes, ...body];
    const kRef: IrExpr = { kind: "varRef", localId: keyLocalId, type: STRING, loc };
    return [{ kind: "if", cond: guard(kRef), then: [...writes, ...body], else_: null, loc }];
  };
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    // `for (k in obj)` over a PRE-DECLARED writable binding: one shared
    // binding assigned once per pass, exactly for-of's rule.
    const head = stmt.initializer as ts.Expression;
    const writes = loopTargetWrites(lowerer, head);
    if (writes === null)
      lowerer.unsupported(
        "SC1090",
        head,
        "for-in over this assignment target (declare the key in the head, or assign a writable variable or member)",
      );
    const tmp = lowerer.declareHiddenLocal("%kin", STRING);
    const keyRef: IrExpr = { kind: "varRef", localId: tmp.id, type: STRING, loc };
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return {
      kind: "forOf",
      localId: tmp.id,
      iterable: keys,
      body: visit(tmp.id, writes(keyRef), body),
      ...(labels && { labels }),
      loc,
    };
  }
  const list = stmt.initializer;
  const decl = list.declarations.nodes[0]!; // the grammar allows exactly one
  if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);
  const isLet =
    (list.flags & ts.NodeFlags.Let) !== 0 || (list.flags & ts.NodeFlags.BlockScoped) === 0;
  lowerer.scopes.push(new Map());
  try {
    // `for (var k in obj)`: the key lands in a hidden per-iteration
    // local and the body opens by assigning the one hoisted binding.
    const varTarget = forOfVarTarget(lowerer, decl);
    if (varTarget) {
      const tmp = lowerer.declareHiddenLocal("%kin", STRING);
      const write: IrStmt = {
        kind: "assign",
        localId: varTarget.id,
        value: lowerer.coerceInto(
          decl.name,
          { kind: "varRef", localId: tmp.id, type: STRING, loc },
          varTarget.type,
        ),
        loc,
      };
      const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
      return {
        kind: "forOf",
        localId: tmp.id,
        iterable: keys,
        body: visit(tmp.id, [write], body),
        ...(labels && { labels }),
        loc,
      };
    }
    const local = lowerer.declareLocal(decl.name, decl.name.text, STRING, isLet);
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return {
      kind: "forOf",
      localId: local.id,
      iterable: keys,
      body: visit(local.id, [], body),
      ...(labels && { labels }),
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** for-in over an ARRAY: Node's canonical ascending index strings.
 *
 *   { const %inarr = <expr>; const %inlen = %inarr.length;
 *     for (let %ini = 0; %ini < %inlen; %ini += 1) {
 *       if (%ini < %inarr.length) { const k = String(%ini); <body> } } }
 *
 * The length SNAPSHOT bounds the walk (keys added during the body are
 * not visited — V8's own-keys snapshot, verified against Node) and the
 * live-length guard is the per-visit presence check (keys removed by
 * pops are skipped, exactly Node's HasProperty re-check; indices are
 * dense, so `i < length` IS presence). */
function lowerForInArray(
  lowerer: Lowerer,
  stmt: ts.ForInStatement,
  labels: string[] | undefined,
  arrExpr: IrExpr,
): IrStmt {
  const loc = locOf(stmt);
  if (arrExpr.type.kind !== "array")
    lowerer.badType(stmt.expression, lowerer.typeOf(stmt.expression));
  lowerer.scopes.push(new Map());
  try {
    const arr = lowerer.declareHiddenLocal("%inarr", arrExpr.type);
    const len = lowerer.declareHiddenLocal("%inlen", F64);
    const keysT: IrType = { kind: "array", elem: STRING };
    const keys = lowerer.declareHiddenLocal("%inkeys", keysT);
    const total = lowerer.declareHiddenLocal("%intotal", F64);
    const i = lowerer.declareHiddenLocal("%ini", F64);
    i.mutable = true;
    const arrRef = (): IrExpr => ({ kind: "varRef", localId: arr.id, type: arrExpr.type, loc });
    const keysRef = (): IrExpr => ({ kind: "varRef", localId: keys.id, type: keysT, loc });
    const lenRef = (): IrExpr => ({ kind: "varRef", localId: len.id, type: F64, loc });
    const iRef = (): IrExpr => ({ kind: "varRef", localId: i.id, type: F64, loc });
    const isIndex = (): IrExpr => ({
      kind: "bin",
      op: "<",
      left: iRef(),
      right: lenRef(),
      type: BOOL,
      loc,
    });
    const liveLen = (): IrExpr => ({
      kind: "arrIntrinsic",
      method: "length",
      receiver: arrRef(),
      args: [],
      type: F64,
      loc,
    });
    // Indices first, then the named keys the array had when the loop began.
    const namedKey = (): IrExpr => ({
      kind: "arrayGet",
      arr: keysRef(),
      index: { kind: "bin", op: "-", left: iRef(), right: lenRef(), type: F64, loc },
      type: STRING,
      loc,
    });
    const keyInit: IrExpr = {
      kind: "ternary",
      cond: isIndex(),
      then: { kind: "toString", operand: iRef(), type: STRING, loc },
      else_: namedKey(),
      type: STRING,
      loc,
    };
    // An index is visited while it is below the live length and not a hole,
    // a named key while the array still has it.
    const visits: IrExpr = {
      kind: "ternary",
      cond: isIndex(),
      then: {
        kind: "logical",
        op: "&&",
        left: { kind: "bin", op: "<", left: iRef(), right: liveLen(), type: BOOL, loc },
        right: {
          kind: "bin",
          op: "!==",
          left: { kind: "arrayState", arr: arrRef(), index: iRef(), type: F64, loc },
          right: { kind: "numLit", value: 0, type: F64, loc },
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      },
      else_: {
        kind: "libCall",
        fn: "array.hasNamedKey",
        args: [arrRef(), namedKey()],
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    };

    // The three binding forms, sharing the per-visit key declaration.
    let keyDecl: IrStmt;
    let writes: IrStmt[] = [];
    if (!ts.isVariableDeclarationList(stmt.initializer)) {
      const head = stmt.initializer as ts.Expression;
      const targetWrites = loopTargetWrites(lowerer, head);
      if (targetWrites === null) {
        lowerer.unsupported(
          "SC1090",
          head,
          "for-in over this assignment target (declare the key in the head, or assign a writable variable or member)",
        );
      }
      const tmp = lowerer.declareHiddenLocal("%kin", STRING);
      keyDecl = { kind: "varDecl", localId: tmp.id, init: keyInit, loc };
      writes = targetWrites({ kind: "varRef", localId: tmp.id, type: STRING, loc });
    } else {
      const decl = stmt.initializer.declarations.nodes[0]!;
      if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);
      const isLet =
        (stmt.initializer.flags & ts.NodeFlags.Let) !== 0 ||
        (stmt.initializer.flags & ts.NodeFlags.BlockScoped) === 0;
      const varTarget = forOfVarTarget(lowerer, decl);
      if (varTarget) {
        const tmp = lowerer.declareHiddenLocal("%kin", STRING);
        keyDecl = { kind: "varDecl", localId: tmp.id, init: keyInit, loc };
        writes = [
          {
            kind: "assign",
            localId: varTarget.id,
            value: lowerer.coerceInto(
              decl.name,
              { kind: "varRef", localId: tmp.id, type: STRING, loc },
              varTarget.type,
            ),
            loc,
          },
        ];
      } else {
        const local = lowerer.declareLocal(decl.name, decl.name.text, STRING, isLet);
        keyDecl = { kind: "varDecl", localId: local.id, init: keyInit, loc };
      }
    }

    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: arr.id, init: arrExpr, loc },
        { kind: "varDecl", localId: len.id, init: liveLen(), loc },
        {
          kind: "varDecl",
          localId: keys.id,
          init: { kind: "libCall", fn: "array.namedKeys", args: [arrRef()], type: keysT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: total.id,
          init: {
            kind: "bin",
            op: "+",
            left: lenRef(),
            right: {
              kind: "arrIntrinsic",
              method: "length",
              receiver: keysRef(),
              args: [],
              type: F64,
              loc,
            },
            type: F64,
            loc,
          },
          loc,
        },
        {
          kind: "for",
          init: {
            kind: "varDecl",
            localId: i.id,
            init: { kind: "numLit", value: 0, type: F64, loc },
            loc,
          },
          cond: {
            kind: "bin",
            op: "<",
            left: iRef(),
            right: { kind: "varRef", localId: total.id, type: F64, loc },
            type: BOOL,
            loc,
          },
          update: {
            kind: "assign",
            localId: i.id,
            value: {
              kind: "bin",
              op: "+",
              left: iRef(),
              right: { kind: "numLit", value: 1, type: F64, loc },
              type: F64,
              loc,
            },
            loc,
          },
          body: [
            {
              kind: "if",
              cond: visits,
              then: [keyDecl, ...writes, ...body],
              else_: null,
              loc,
            },
          ],
          ...(labels && { labels }),
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** `for await (const chunk of process.stdin)` — the ONE lowered async
 * iteration: piped stdin, chunk by chunk. Desugars to a while-true
 * whose every pass awaits the runtime's next-chunk promise (the loop
 * fulfills it when fd 0 delivers) and exits on the EMPTY sentinel — a
 * POSIX read never yields an empty data chunk, so EOF is the only way
 * to see one. Awaiting parks the fiber like any await, so timers and
 * other fibers interleave with the reads exactly as in Node; the loop
 * variable is a fresh const Uint8Array binding per iteration. Async
 * function bodies and async module initializers can host it (the await
 * parks their fiber). */
function lowerForAwaitStdin(lowerer: Lowerer, stmt: ts.ForOfStatement): IrStmt {
  if (!lowerer.ctx.isAsync) {
    lowerer.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    lowerer.unsupported(
      "SC1090",
      stmt.initializer,
      "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const chunk of ...))",
    );
  }
  const list = stmt.initializer;
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  // `for await (var chunk of ...)`: the chunk binding is per-await
  // machinery (a fresh value each pass, fiber-parked in between) —
  // threading it through a shared hoisted slot has no user yet.
  if (!isConst && !isLet)
    lowerer.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
  const decl = list.declarations.nodes[0]!; // the grammar allows exactly one
  if (!ts.isIdentifier(decl.name)) lowerer.unsupported("SC1031", decl.name);
  const loc = locOf(stmt);
  const promiseT: IrType = { kind: "promise", inner: BYTES_U8 };
  lowerer.scopes.push(new Map());
  try {
    const p = lowerer.declareHiddenLocal("%stdinNext", promiseT);
    const chunk = lowerer.declareLocal(decl.name, decl.name.text, BYTES_U8, isLet);
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const chunkRef: IrExpr = { kind: "varRef", localId: chunk.id, type: BYTES_U8, loc };
    const head: IrStmt[] = [
      {
        kind: "varDecl",
        localId: p.id,
        init: { kind: "libCall", fn: "stdin.nextChunk", args: [], type: promiseT, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: chunk.id,
        init: {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: p.id, type: promiseT, loc },
          type: BYTES_U8,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        cond: {
          kind: "bin",
          op: "===",
          left: {
            kind: "bytesIntrinsic",
            method: "length",
            receiver: chunkRef,
            args: [],
            type: F64,
            loc,
          },
          right: { kind: "numLit", value: 0, type: F64, loc },
          type: BOOL,
          loc,
        },
        then: [{ kind: "break", loc }],
        else_: null,
        loc,
      },
    ];
    return {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

export function lowerForStatement(lowerer: Lowerer, stmt: ts.ForStatement): IrStmt {
  const labels = lowerer.takeLabels();
  lowerer.scopes.push(new Map());
  try {
    let init: IrStmt | null = null;
    if (stmt.initializer) {
      if (ts.isVariableDeclarationList(stmt.initializer)) {
        init = lowerer.lowerVarDeclList(stmt.initializer);
      } else if (!ts.isMissingDeclaration(stmt.initializer)) {
        // (MissingDeclaration is 7's error-recovery node — a preflight-
        // clean program never carries one.)
        init = lowerer.lowerExprStatement(stmt.initializer);
      }
    }
    const cond = stmt.condition ? lowerer.lowerCondition(stmt.condition) : null;
    const update = stmt.incrementor ? lowerer.lowerExprStatement(stmt.incrementor) : null;
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return { kind: "for", init, cond, update, body, ...(labels && { labels }), loc: locOf(stmt) };
  } finally {
    lowerer.scopes.pop();
  }
}

/** safe-buffer's `var Buffer = buffer.Buffer` (or `var pna = process`, the
 * process-nextick-args binding once it compiles as process) at file scope:
 * a `var` alias of a surfaced global other than the global object itself
 * is the same alias plumbing as the const spelling when nothing reassigns
 * it and no code that runs before the declaration can read it (the
 * require-binding early-reference analysis), so the hoisted undefined is
 * unobservable. */
export function stdlibBufferVarAlias(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (
    !ts.isIdentifier(decl.name) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0 ||
    decl.initializer === undefined ||
    !(
      bufferNamespaceMember(lowerer, decl.initializer) ||
      (stdlibGlobalAliasNameOf(lowerer, decl.initializer) ?? "globalThis") !== "globalThis"
    )
  )
    return false;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  return (
    symbol !== undefined &&
    bindingNeverReassigned(lowerer.bindingScope(), symbol, decl) &&
    requireEarlyReference(lowerer.program, decl) === null
  );
}

/** A checker type that is a string or string literal (or a union of them). */
function isStringTyped(t: ts.Type): boolean {
  if (t.isUnionType()) return ts.constituentTypes(t).every(isStringTyped);
  return (t.flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral)) !== 0;
}

/** The Error-subclass prototype reset of transpiled code, inside a class
 * constructor:
 *
 *     const proto = new.target.prototype;
 *     if (Object.setPrototypeOf) Object.setPrototypeOf(this, proto);
 *     else this.__proto__ = proto;
 *
 * (also `Object.setPrototypeOf(this, new.target.prototype)` and
 * `Object.setPrototypeOf(this, C.prototype)` in C's own constructor when no
 * class extends C). A compiled instance already has exactly that prototype,
 * so each statement is a no-op. True for those statements. */
function ownPrototypeResetStatement(lowerer: Lowerer, stmt: ts.Statement): boolean {
  if (ts.isVariableStatement(stmt)) {
    const decls = stmt.declarationList.declarations.nodes;
    if (decls.length !== 1 || (stmt.declarationList.flags & ts.NodeFlags.Const) === 0) return false;
    const decl = decls[0]!;
    if (!ts.isIdentifier(decl.name) || !decl.initializer) return false;
    const ctor = enclosingConstructor(decl);
    if (!ctor || !ownPrototypeRef(lowerer, decl.initializer, ctor)) return false;
    const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
    if (!symbol) return false;
    // Every other use of the binding must be one of the reset statements.
    let onlyResets = true;
    ts.walkPreorder(ctor, (n) => {
      if (!onlyResets) return "stop";
      if (!ts.isIdentifier(n) || n === decl.name) return undefined;
      if (lowerer.checker.getSymbolAtLocation(n) !== symbol) return undefined;
      const statement = n.parent?.parent;
      if (
        !statement ||
        !ts.isExpressionStatement(statement) ||
        resetTarget(lowerer, statement.expression) !== n
      )
        onlyResets = false;
      return undefined;
    });
    return onlyResets;
  }
  if (!ts.isExpressionStatement(stmt)) return false;
  const ctor = enclosingConstructor(stmt);
  if (!ctor) return false;
  const target = resetTarget(lowerer, stmt.expression);
  return target !== null && ownPrototypeRef(lowerer, target, ctor);
}

/** The prototype operand of `Object.setPrototypeOf(this, P)` or
 * `this.__proto__ = P`, or null. */
function resetTarget(lowerer: Lowerer, expr: ts.Expression): ts.Expression | null {
  if (
    ts.isCallExpression(expr) &&
    expr.arguments.nodes.length === 2 &&
    expr.arguments.nodes[0]!.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === "setPrototypeOf" &&
    lowerer.isStdlibGlobal(expr.expression.expression, "Object")
  )
    return expr.arguments.nodes[1]!;
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(expr.left) &&
    expr.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
    expr.left.name.text === "__proto__"
  )
    return expr.right;
  return null;
}

/** The class constructor whose body holds `node`, crossing only statements
 * and blocks (any nested function rebinds `this`). */
function enclosingConstructor(node: ts.Node): ts.ConstructorDeclaration | null {
  for (let cur = node.parent; cur !== undefined; cur = cur.parent) {
    if (ts.isConstructorDeclaration(cur)) return cur;
    if (
      ts.isFunctionLike(cur) ||
      ts.isClassDeclaration(cur) ||
      ts.isClassExpression(cur) ||
      ts.isSourceFile(cur)
    )
      return null;
  }
  return null;
}

/** Whether `node` denotes the prototype of the object `ctor` constructs:
 * `new.target.prototype`, a const holding it, or the class's own
 * `C.prototype` when no class extends C. */
function ownPrototypeRef(
  lowerer: Lowerer,
  node: ts.Expression,
  ctor: ts.ConstructorDeclaration,
): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isPropertyAccessExpression(node) && node.name.text === "prototype") {
    const base = node.expression;
    if (
      ts.isMetaProperty(base) &&
      base.keywordToken === ts.SyntaxKind.NewKeyword &&
      base.name.text === "target"
    )
      return true;
    const cls = ctor.parent;
    if (!ts.isIdentifier(base) || !(ts.isClassDeclaration(cls) || ts.isClassExpression(cls)))
      return false;
    const symbol = lowerer.resolveValueSymbol(base);
    const info = symbol ? lowerer.classBySymbol.get(symbol) : undefined;
    if (!info || symbol!.valueDeclaration !== cls) return false;
    for (const other of lowerer.classes.values()) {
      if (other !== info && lowerer.isSubclassOf(other.def.name, info.def.name)) return false;
    }
    return true;
  }
  if (ts.isIdentifier(node)) {
    const symbol = lowerer.resolveValueSymbol(node);
    const decl = symbol?.valueDeclaration;
    return (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      decl.initializer !== undefined &&
      ts.isVariableDeclarationList(decl.parent) &&
      (decl.parent.flags & ts.NodeFlags.Const) !== 0 &&
      enclosingConstructor(decl) === ctor &&
      !ts.isIdentifier(decl.initializer) &&
      ownPrototypeRef(lowerer, decl.initializer, ctor)
    );
  }
  return false;
}

function isAssertionInitializer(node: ts.Expression): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isAsExpression(e) || ts.isTypeAssertion(e);
}

/** Whether the record `settled` declares only fields its source's index
 * signature supplies at the same type: every read of such a field answers
 * the signature's value, so the value itself can stand for `settled`
 * without a field copy. */
function indexSignatureSuppliesFields(lowerer: Lowerer, init: IrType, settled: IrType): boolean {
  if (init.kind !== "record" || settled.kind !== "record") return false;
  const source = lowerer.shapes.get(init.shapeId);
  const target = lowerer.shapes.get(settled.shapeId);
  if (!source || !target || source.tuple || target.tuple) return false;
  const value = source.indexValue;
  if (value === undefined || target.indexValue !== undefined) return false;
  return target.fields.every((field) => typeEquals(field.type, value));
}

/** `const view = route as Route & { order: number }`: the asserted type
 * refines the record arms the value is stored in (hosted-narrowing.ts), and
 * a projection (`{ text: string }` over `TextBlock`) only names members the
 * stored record already holds. Either way Node erases the assertion and
 * keeps the object, so the binding keeps the value's layout and its writes
 * reach that object instead of a copy. */
function assertionKeepsStorageLayout(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  init: IrType,
  settled: IrType,
): boolean {
  if (decl.initializer === undefined || !isAssertionInitializer(decl.initializer)) return false;
  if (settled.kind !== "union" && settled.kind !== "record") return false;
  if (init.kind !== "union" && init.kind !== "record") return false;
  if (hostsAll(lowerer, init, settled)) return true;
  // An index-signature record asserted to a record of its own keys
  // (`const colors: Colors = source as Colors` over a `Record<string, V>`):
  // Node erases the assertion, and the object keeps every key it holds. A
  // copy that keeps the declared fields alone would drop the others from
  // JSON and Object.keys, so the binding keeps the stored value and reads
  // the declared fields through the signature's keyed read.
  if (indexSignatureSuppliesFields(lowerer, init, settled)) return true;
  // An assertion that only ADDS optional members (`item as Base & { icons?:
  // unknown }`) keeps the value too: Node erases it, and the added members
  // have no slot in the stored layout, so reads answer them through the
  // layout's kept source (assertedOnlyFieldRead) instead of a width copy's
  // absent slot.
  if (assertedOptionalExtension(lowerer, init, settled)) return true;
  // A projection (`{ text: string }` over `TextBlock`) keeps the stored
  // record only when the binding's identity is observable through it
  // (a write, an identity comparison). A read-only view is equal either
  // way, keeps the copy narrowing.ts made, and stays reported.
  if (!bindingIdentityUse(decl, lowerer.checker)) return false;
  return (
    init.kind === "record" &&
    settled.kind === "record" &&
    recordViewHosted(lowerer, init.shapeId, settled.shapeId)
  );
}

/** `const v = x as { a: number; extra?: string }; v.extra = "x"`: the
 * assertion's view names a member the value's own layout does not, so the
 * binding receives a COPY of `x` and the write lands on that copy — Node
 * erases the assertion and adds the property to `x` itself, so the write
 * must reach a caller-visible object. Reads of a copy are equal either
 * way, and so is a nested write through a member the copy shares (the same
 * child object in both), so only a write to the copy's own field is
 * refused, by name. Where the layouts agree the binding keeps the value's
 * storage instead (assertionKeepsStorageLayout), narrowing.ts and
 * lowerVarDecl record that in layoutKeptNodes, and nothing here fires: an
 * assertion that only adds optional members keeps the layout its reads
 * answer from, and a write to an added member is refused where it happens
 * (assertedOnlyMemberWrite). Runs for file-scope and local bindings alike,
 * after the declaration has been lowered (so the keep is known). */
function refuseAssertionViewWrite(lowerer: Lowerer, decl: ts.VariableDeclaration): void {
  if (decl.initializer === undefined || !isAssertionInitializer(decl.initializer)) return;
  if (lowerer.layoutKeptNodes.has(decl.initializer)) return;
  const copy = assertionViewCopy(lowerer, decl.initializer);
  if (copy === null) return;
  const write = bindingWrite(lowerer, decl);
  if (write === null) return;
  lowerer.unsupported(
    "SC1090",
    decl,
    `writing '${write.text}' through '${decl.name.getText()}', a copy of the '${copy.source}' value the assertion views as '${copy.target}' (the write would land on the copy; write through the original binding, or declare the member on the value's type)`,
  );
}

/** The value `require(<spec>)` answers for a binding the file reassigns: its
 * module's whole export when that value has a static representation, else the
 * module's namespace object (a compiled or builtin module's exports), boxed
 * for the checked-dynamic global that holds it. Null when neither exists. */
function requireReboundValue(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  name: ts.Identifier,
  spec: string,
): IrExpr | null {
  const sf = ts.getSourceFileOfNode(decl);
  const inline =
    decl.initializer === undefined ? null : inlineProgramRequireOf(lowerer, decl.initializer);
  const dep =
    inline?.dep ??
    lowerer.facts.importedModule(sf, spec, "require") ??
    lowerer.facts.npmStaticModule(sf, spec, "require");
  if (dep !== null) {
    const whole = wholeExportValue(lowerer, dep, decl);
    if (whole !== null) return lowerer.coerceInto(decl, whole, DYN);
  }
  // The raw checker type: typeOf answers `any` for the binding's reads
  // (rebindable-requires.ts), while the box needs the module's identity.
  const nsType = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(name));
  if (nsType?.kind === "moduleNs") {
    const ns = {
      kind: "moduleNsRef" as const,
      moduleId: nsType.moduleId,
      type: nsType,
      loc: locOf(decl),
    };
    const boxed = lowerer.moduleNamespaceDyn(ns);
    if (boxed !== null) return boxed;
  }
  // A table module's real `module.exports` object: the pre-pass gives one to
  // every module a rebound require names (cjs-exports-object-value.ts), so
  // the binding stores the object Node's require answers — the identity
  // every require of the module sees, extensible and in write order. A
  // module whose export a condition chooses between static tables (React's
  // index.js) hands out the chosen table's object the same way.
  if (dep !== null) {
    const object = cjsExportsObjectRef(lowerer, dep, locOf(decl));
    if (object !== null) return object;
  }
  // A module whose exports are one object literal (`module.exports = { … }`)
  // has no first-class exports object in the lowering, so a checked-dynamic
  // object built from its export table answers every member read as the
  // exports object does. A member with no export global (an alias-backed or
  // computed key) has no value form, and the declaration keeps the refusal
  // instead of dropping it.
  if (dep !== null) {
    const literal = exportsObjectLiteralOf(dep);
    if (literal !== null) {
      const loc = locOf(decl);
      const rawTag = lowerer.fileTag.get(dep) ?? "";
      const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
      const prefix = `%g.${tag}%export.`;
      const globals = new Map<string, { id: string; type: IrType }>();
      for (const g of lowerer.globalsList)
        if (g.id.startsWith(prefix)) globals.set(g.id.slice(prefix.length), g);
      const fields: { key: IrExpr; value: IrExpr }[] = [];
      for (const prop of literal.properties.nodes) {
        const name =
          prop.name === undefined
            ? null
            : ts.isIdentifier(prop.name)
              ? prop.name.text
              : ts.isStringLiteralLike(prop.name)
                ? prop.name.text
                : null;
        const global = name === null ? undefined : globals.get(name);
        if (name === null || global === undefined) return null;
        fields.push({
          key: { kind: "strLit", value: name, type: STRING, loc },
          value: lowerer.coerceInto(
            decl,
            { kind: "varRef", localId: global.id, type: global.type, loc },
            DYN,
          ),
        });
      }
      // One object per module is Node's identity and mutations; building
      // it per binding miscompiles, so keep the named refusal until a
      // module-owned exports slot exists.
      if (fields.length > 0) return null;
    }
  }
  // A builtin module whose export IS a runtime class (`events`, `stream`):
  // the binding holds the same untyped constructor a direct read of the
  // module answers, so a reassignment replaces it like any other value.
  // (The binding itself is a rebindable require, which
  // builtinNamespaceModuleOf deliberately answers null for.)
  {
    const module = canonicalBuiltinModule(spec);
    const kind = module === "events" ? 0 : module === "stream" ? 1 : null;
    if (kind !== null) return builtinClassValue(kind, locOf(decl));
  }
  return null;
}

/** The object literal `dep` replaces its exports with
 * (`module.exports = { … }`), or null. */
export function exportsObjectLiteralOf(dep: ts.SourceFile): ts.ObjectLiteralExpression | null {
  for (const stmt of dep.statements.nodes) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const value = stmt.expression;
    if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(value.left) &&
      ts.isIdentifier(value.left.expression) &&
      value.left.expression.text === "module" &&
      value.left.name.text === "exports" &&
      ts.isObjectLiteralExpression(value.right)
    )
      return value.right;
  }
  return null;
}
