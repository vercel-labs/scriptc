import { declIterationSource } from "./decl-iteration.js";
import { lowerHistogramStatsMethodCall } from "./builtins/histogram-stats.js";
import { lowerEventEmitterAsyncResourceMethodCall } from "./builtins/async-context.js";
import { isCheckerPanic } from "../../diagnostics/diagnostic.js";
import { reboundRequireBindingOf } from "./rebindable-requires.js";
import { voidTruthinessNeedsRuntimeValue } from "../tsc-codes.js";
import { awaitDynThenable } from "./thenables.js";
import { checkedIterableSpread } from "./checked-iterable-spread.js";
import { mayReplacePrototype } from "./class-method-mutations.js";
import { lowerIteratorFromDyn } from "./iterator-prototype.js";
import {
  memberCallHolder,
  stableBinding,
  withMemberCallReceiver,
} from "./member-call-receivers.js";
import { programCreatesWrappers } from "./primitive-wrappers.js";
import {
  arrayClassDeclaresMember,
  arrayClassMemberOwner,
  applyDeferredArrayClassCheck,
  arrayClassReceiver,
  type DeferredArrayClassCheck,
  lowerArrayClassStaticCall,
} from "./builtins/array-classes.js";
import { refuseWrittenParamCopy, structuralCallInstance } from "./structural-instances.js";
import { classViewOf } from "./class-views.js";
import { checkedPrivateMethodReceiver, privateNameClass } from "./private-brands.js";
import { lowerStaticPrivateCall } from "./private-statics.js";
import {
  chainTailInner,
  hasOptionalChainGuard,
  runChainTail,
} from "./expressions/optional-chains.js";
import { assertFunctionAliasOf } from "./lower-assert.js";
import { keyedHelperName } from "./stable-names.js";
import { perKeyOrder } from "./key-order-witness.js";
import { lowerDateToPrimitiveCall } from "./builtins/dates.js";
import {
  lowerIntlFormatterCall,
  lowerIntlFormatterMethodCall,
  lowerNumberToLocaleString,
} from "./builtins/intl-formatters.js";
import { isForwardedTupleSpread, lowerForwardingApply } from "./typed-arguments.js";
import { guardNullProto, nullProtoRecordShape } from "./null-prototype.js";
import { lowerDynStreamMemberCall } from "./dyn-streams.js";
import { isPureReference } from "./effect-free.js";
import {
  builtinClassKind,
  builtinClassKindOf,
  builtinClassValue,
  lowerBuiltinClassCall,
} from "./builtins/builtin-class-dyn.js";
import { refuseModuleMemberThis, refuseOwnCallPrototype } from "./module-member-this.js";
import { lowerUnionEquality, tagEqualityMayMissAlias } from "./strict-equality.js";
import { lowerHashStreamCall } from "./builtins/hash-stream.js";
import { lowerUntypedStringLastIndexOfCall } from "./builtins/strings.js";
import { lowerWebAssemblyValueOf } from "./builtins/webassembly.js";
import {
  lowerResponseStaticError,
  lowerResponseStaticJson,
  lowerResponseStaticRedirect,
} from "./lower-stdlib.js";
import { lowerArrayCallbackCall } from "./containers/array-callback-call.js";
import { lowerUnionSearchMethodCall } from "./union-receiver-methods.js";
/** Dispatch source calls, builtin members and receiver-specific operations.
 * Signature collection, argument completion and function bodies have their
 * own owners; this module selects the applicable call path. */
import {
  dynUndefinedExpr,
  nodeThrowExpr,
  countedFor,
  numLit,
  strLit,
  varRef,
} from "../../ir/build.js";
import { noLoweringDiag } from "../../diagnostics/diagnostic.js";
import { lowerBuiltinCall } from "./builtin-calls.js";
import { threadsImportOf } from "../threads-import.js";
import { nodeApiCalleeOf } from "../node-api-import.js";
import { fsDirCalleeOf, type FsDirMember } from "../fs-dir-import.js";
import {
  islandArgument,
  lowerIslandSuperCall,
  lowerIslandSuperMethodCall,
} from "./lower-node-island.js";
import { lowerNodeApiCall } from "./lower-node-island.js";
import {
  adaptZeroArgTimerCallback,
  lowerTimersMemberCall,
  TIMER_MODULE_MEMBERS,
} from "./lower-timers.js";
import { lowerMockTimersElementCall } from "./lower-test.js";
import { lowerTimerElementCall } from "./builtins/timers.js";
import { objectEnumerationReceiver } from "./object-enumeration-receiver.js";
import { lowerOpenEnumeration } from "./open-enumerations.js";
import { InternalCompilerError } from "../../errors.js";
import {
  isFsStreamMember,
  lowerFsStreamCall,
  lowerFsStreamMethodCall,
} from "./builtins/fs-streams.js";
import * as ts from "../ts7/adapter.js";
import { lowerNativeProxyRevocable } from "./expressions/native-proxy.js";
import { withoutParentheses, withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import {
  isZlibStreamMember,
  lowerPromisifiedZlibCall,
  lowerZlibStreamMethodCall,
} from "./builtins/compression.js";
import { callableMemberFieldTarget, lowerCallableAssign } from "./callable-properties.js";
import type { Lowerer } from "./lowerer.js";
import {
  cjsAbsentMemberValue,
  cjsExportValueByName,
  cjsModuleLacksExport,
  inlineNamespaceRequireOf,
  lowerInlineRequireValue,
  lowerUncompiledRequireCall,
  lowerWithInlineRequireInit,
} from "./cjs-inline-require.js";
import { cjsExportCallIgnoresThis, cjsInFileExportGlobalOf } from "./cjs-exports-object.js";
import { lowerCjsExportsReceiver } from "./cjs-exports-receiver.js";
import { lowerGenMethodCall } from "./lower-generators.js";
import { lowerClassSymbolMethodCall } from "./symbol-methods.js";
import { lowerReadlineDisposeCall } from "./builtins/readline.js";
import { errorToStringCall } from "./error-methods.js";
import {
  isPrototypeViewReference,
  lowerClassPrototypeAssign,
  lowerClassPrototypeDescriptors,
} from "./class-prototypes.js";
import {
  BYTES_ELEMENT_NAME,
  BYTES_U8,
  BIGINT_T,
  BOOL,
  CAUGHT,
  DYN,
  DYN_HANDLE_KINDS,
  F64,
  type IrExpr,
  type IrFunction,
  type IrLibFn,
  type IrLocal,
  type IrParam,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  NULL_T,
  STRING,
  SYMBOL_T,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
  canBoxFuncIntoDyn,
  canConvertToDyn,
  canDynCheckTo,
  funcOf,
  isDynTypedRefType,
  isUnitType,
  recordTextCodecClass,
  shapeHasAccessorSlots,
  shapeKeyOrders,
  typeEquals,
  RUNTIME_EMITTER_CLASS,
} from "../../ir/ir.js";
import { lowerProtocolMethodCall } from "./class-protocol-dispatch.js";
import { MUTABLE_BUFFER_MEMBERS, transferArgMayCarryBuffer } from "./buffers.js";
import { isJsSourceFile, isNodeEsmFile, locOf, requireSpecOf } from "../program.js";
import { isPackageShimFile, isShimIntrinsicName } from "../package-shims.js";
import { lowerJsonRequireCall } from "./json-require.js";
import { lowerArgumentsObjectCall } from "./arguments-object.js";
import { lowerAssertInstanceCall } from "./assert-instances.js";
import {
  erasedOverloadMemberType,
  isGenericCallableMemberType,
  isOverloadedCallableMemberType,
  typeKey,
} from "../type-mapper.js";
import { dynFallbackType, jsFuncNameOf, newFnCtx, staticImportNamespaceType } from "./lowerer.js";
import {
  ARRAY_CALLBACK_METHODS,
  NARROW_FIRST,
  STRING_INDEX_METHODS,
  STR_METHODS,
  UTIL_TYPES_KEYS,
  globalObjectMemberName,
  stdlibGlobalNameOf,
} from "./surfaces.js";
import { dynStringReceiver } from "./containers/dynamic-receivers.js";
import { builtinModuleKeys } from "./builtin-module-members.js";
import { reflectOverNamespaceExpr } from "./builtin-namespace-probe.js";
import {
  lowerArrayConstructor,
  lowerArrayFromCall,
  lowerArrayOfCall,
} from "./containers/array-construction.js";
import { lowerArrayFromAsyncCall } from "./containers/array-from-async.js";
import { lowerDynArrayFilterCall, lowerDynArrayFlatMapCall } from "./containers/array-callbacks.js";
import { lowerGroupByStaticCall } from "./containers/collection-grouping.js";
import {
  lowerGeneratorHelperCall,
  lowerHelperReturnCall,
  lowerIteratorFromCall,
  lowerIteratorHelperCall,
  lowerWidenedIteratorHelperCall,
} from "./containers/iterator-helpers.js";
import {
  lowerObjectAssignIndexShape,
  lowerObjectConstructor,
  lowerObjectFromEntriesCall,
  lowerObjectIterOverIndexShape,
  objectIterOverIndexShape,
} from "./containers/indexed-objects.js";
import { lowerTupleReadMethodCall } from "./containers/array-methods.js";
import { tryFuseIndexRead } from "./array-values.js";
import { builtinGlobalValue, isPrimitivePrototypeRead } from "./expressions/property-access.js";
import { globalObjectWrites } from "./global-object-writes.js";
import { staticallySelected } from "./static-typeof.js";
import {
  lowerBufferConstruct,
  lowerBytesPrototypeSetCall,
  lowerBytesStaticCall,
} from "./containers/bytes.js";
import {
  EXTRA_STRING_METHODS,
  lowerRegexMethodCall,
  lowerStringIndexCall,
  lowerStringMethodCall,
  lowerStringPaddingCall,
  lowerStringSplitCall,
  isDynPrimitiveKindMethod,
  lowerDynPrimitiveMethodCall,
  lowerExtraNumberMethodCall,
  lowerExtraStringMethodCall,
} from "./containers/string-and-regexp.js";
import { createRequireSpecOf } from "./builtins/module-bindings.js";
import {
  lowerChildStreamMethodCall,
  lowerChildWriterMethodCall,
} from "./builtins/child-process-methods.js";
import { lowerChildDisposeCall } from "./builtins/child-process.js";
import {
  heldLoaderMemberThrow,
  isDirectOnlyResolveCallee,
  lowerCreateRequireCall,
  lowerImportMetaResolveCall,
  lowerRequireResolveCall,
} from "./builtins/module-resolution.js";
import {
  isWebCryptoReceiver,
  lowerCipherMethodCall,
  lowerCryptoGetRandomValues,
  lowerCryptoHashMethodCall,
  lowerPromisifiedCryptoCall,
} from "./builtins/crypto.js";
import { lowerErrorCaptureStackTraceCall, lowerErrorIsErrorCall } from "./builtins/errors.js";
import { lowerDgramDisposeCall, lowerPromisifiedDnsCall } from "./lower-dgram.js";
import { lowerDisposableStackUseCall } from "./builtins/disposable-stack.js";
import {
  lowerDirDisposeCall,
  lowerFileHandleDisposeCall,
  lowerDirentMethodCall,
  lowerFileHandleMethodCall,
  lowerMkdtempResultDisposeCall,
  lowerMkdtempResultMethodCall,
  lowerDirMethodCall,
  lowerWatcherMethodCall,
} from "./builtins/filesystem.js";
import {
  fencePerfEntryKeyWalk,
  isPerfEntryType,
  lowerHistogramMethodCall,
  lowerRecordableHistogramMethodCall,
  lowerPerfHooksCall,
  perfEntryTag,
} from "./builtins/performance.js";
import { lowerSlidingWindowMethodCall } from "./builtins/sliding-histogram.js";
import {
  fenceX509KeyWalk,
  isX509Type,
  lowerX509OwnKeyWalk,
  x509OwnKeyWalkAnswer,
} from "./builtins/x509.js";
import {
  lowerProcStreamMethodCall,
  lowerProcessBuiltinModuleNamespace,
} from "./builtins/process.js";
import { recordMayKeepSource, recordSourceTest, throughRecordSource } from "./record-sources.js";
import {
  answerLinkedCopies,
  linkedCopyBranches,
  recordStringCall,
  registerLinkedHelper,
} from "./record-links.js";
import { lowerPrototypeReflectionCall, lowerReflectCall } from "./builtins/reflection.js";
import { builtinNamespaceValue } from "./builtin-namespaces.js";
import {
  lowerAbsenceProbe,
  nullishBranches,
  v8CalleeText,
  lowerPromiseAllTupleCall,
  lowerPromiseRejectCall,
  lowerToNumberArgument,
  stringWrapperToString,
  symbolFieldInfo,
  templateRawTextOf,
  primitiveConversionCallback,
} from "./lower-exprs.js";
import type { FieldTarget } from "./lower-exprs.js";
import { isSafeToDiscard } from "./expressions/evaluation-safety.js";
import {
  nullishLiteral,
  nullishReadTypeError,
  throwAfterEach,
  throwTypeError,
} from "./primitive-throws.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import {
  boxedHandleReceiver,
  lowerChildMethodValue,
  lowerChildPropertyCall,
  lowerHandleMemberCall,
  refuseShadowedImplicitReader,
} from "./handle-properties.js";
import { classObjectTag, classToNumberConversion } from "./class-to-primitive.js";
import { hasRuntimeStatics } from "./class-runtime-statics.js";
import { narrowClassUnion, structuralReadType } from "./class-unions.js";
import {
  httpClientFnBindingOf,
  httpClientFnRefOf,
  lowerCompatStreamOptionalCall,
  lowerHttpClientFnCall,
  lowerHttpClientFnRefCall,
  lowerNetConnectCall,
  lowerNetServerAsyncDisposeCall,
} from "./lower-server.js";
import {
  EMITTER_API_MEMBERS,
  builtinSuppliesMethod,
  exactClassOfReceiver,
  exactInstanceClassOf,
  findGenericMethodOn,
  findImplementationOn,
  lowerClassGenericMethodCall,
  lowerRegExpConstruction,
  lowerStaticMethodCall,
  lowerStaticSuperCall,
  lowerStaticFieldRead,
  returnsOnlyThis,
  storedClassValueType,
  type ClassInfo,
} from "./lower-classes.js";
import { checkRefusedMemberUse } from "./class-member-refusals.js";
import { classCallbackCall, isClassCallback } from "./class-callbacks.js";
import { lowerObservedInstalledMemberCall } from "./prototype-augmentation.js";
import { checkedClassAssertion } from "./class-assertions.js";
import { lowerInstanceConstructorStaticCall } from "./class-instance-constructor.js";
import {
  emitOverrideAtOrAbove,
  emitterRooted,
  lowerEmitterMethodCall,
  onOverrideComparable,
} from "./lower-event-emitter.js";
import { eventTargetApiMethod, lowerEventTargetMethodCall } from "./lower-event-target.js";
import {
  dateRootOf,
  isDatePrototypeMethod,
  lowerInheritedDateMethodCall,
} from "./builtins/date-classes.js";
import {
  lowerConsoleInstanceCall,
  lowerConsoleMethodCall,
  lowerConsoleOutput,
} from "./lower-console.js";
import {
  STREAM_API_MEMBERS,
  STREAM_OPERATORS,
  lowerStreamAsyncDisposeCall,
  lowerStreamMethodCall,
  lowerStreamStaticCall,
  streamSidesOf,
} from "./lower-stream.js";
import {
  ambientNsRootOf,
  ambientUndefReadType,
  declarationOnlyGlobalNsRootOf,
  ambientUndefVarRootOf,
  ambientUndefinedFnSymbolOf,
  contextualUndefReadType,
  cjsNamespaceMemberSnapshotOf,
  fenceEarlyAliasUse,
  fenceEarlyNsMemberRef,
  nsMemberIdentOf,
  nsReceiverEvaluates,
  nsUndefRead,
} from "./lower-namespaces.js";
import { funduleMemberOf } from "./lower-fundule.js";
import {
  hostGlobalNameOfRead,
  hostGlobalPrototypeMemberOf,
  isGlobalObjectRead,
} from "./host-globals.js";
import { fenceExpandoRead } from "./lower-expando.js";
import {
  fenceNodeModuleMutationCall,
  isCjsRequireGlobal,
  lowerModuleClassStaticCall,
  lowerRequireCacheKeys,
} from "./lower-node-module.js";
import { builtinConstantsObject, pathModuleValue } from "./lower-builtin-values.js";
import {
  defaultAfterUndefined,
  lowerOptionalArgument,
  lowerStaticallyUndefinedArgument,
} from "./optional-arguments.js";
import { fenceSymbolFieldCopy } from "./symbol-fields.js";
import {
  lowerClassDataDescriptor,
  lowerClassDescriptorMap,
  lowerClassDescriptorRead,
} from "./class-descriptors.js";
import { lowerClassFieldDefine, lowerClassIntegrity } from "./class-attributes.js";
import { freezableRecordType, lowerNativeFreeze, noteUntypedIntegrity } from "./frozen-records.js";
import { classStaticDataFor } from "./class-static-data.js";
import { lowerUrlFactory } from "./lower-url.js";
import { isWriteTarget, nullishValueUnitOf } from "./binding-analysis.js";
import {
  spreadNeedsRuntimeArity,
  completeFuncValueArgs,
  checkedRestCallArgs,
  lowerSpreadArgsCall,
  completeArgs,
  completeCallArgs,
  withTrailingEffects,
  spreadCompletedArgTypes,
  omittedArgFor,
} from "./call-arguments.js";
import { isThisParameter, type ParamShape } from "./call-signatures.js";
import { dynamicOverloadChoice } from "./overload-choice.js";
import { lowerStringIteratorValue } from "./iterator-adapters.js";
import { iterableGenerator, iterableUnionOf } from "./iterable-values.js";
import { checkedArmExtraction } from "./coercions/unions.js";
import { lowerScalarUnionNumber } from "./coercions/union-number.js";
import {
  maybePromiseReturnStmt,
  promiseArmedUnionOf,
  promiseOrUnitUnionOf,
} from "./maybe-promise.js";
import {
  requireObjLitGenericReceiver,
  objLitGenericFnNodeOf,
  objLitGenericFnInfoOf,
  genericCallInstance,
} from "./generic-functions.js";

import {
  codeGenerationCalleeOf,
  lowerCodeGenerationCall,
  lowerReturnThisProbeCall,
} from "./code-generation.js";
import { lowerRecordInheritedCall } from "./record-inherited.js";
import { builtinConstructorNames, builtinConstructorText } from "./held-constructors.js";
import { fenceDatePrototypeWriteCall } from "./expressions/property-access.js";
import { lowerFetchDispatcherHook } from "./fetch-dispatcher.js";
import { withClassInitFlag } from "./cycle-initialization.js";
import { missingNamespaceMemberValue } from "./missing-namespace-member.js";

const ZLIB_STREAM_METHODS: ReadonlySet<string> = new Set(["flush", "params", "close", "reset"]);

/** The node:util member a `(0, member)` callee names, or null. */
function indirectUtilCalleeOf(
  lowerer: Lowerer,
  callee: ts.Expression,
): { module: string; member: string } | null {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    !ts.isBinaryExpression(e) ||
    e.operatorToken.kind !== ts.SyntaxKind.CommaToken ||
    !ts.isNumericLiteral(e.left)
  )
    return null;
  const target = e.right;
  const bi = ts.isIdentifier(target)
    ? lowerer.builtinImportOf(target)
    : ts.isPropertyAccessExpression(target) && !target.questionDotToken
      ? lowerer.builtinMemberOf(target)
      : null;
  return bi?.module === "util" ? bi : null;
}

/** `Object.defineProperty(target, ...)`, `Object.defineProperties`,
 * `Reflect.defineProperty`, and `target.__defineGetter__/__defineSetter__`
 * over a target that may hold an Error can install an accessor over an
 * error's `name` or `message` (error-methods.ts). */
function noteErrorAccessorReflection(lowerer: Lowerer, expr: ts.CallExpression): void {
  const callee = expr.expression;
  if (!ts.isPropertyAccessExpression(callee)) return;
  const member = callee.name.text;
  const target =
    member === "defineProperty" || member === "defineProperties"
      ? expr.arguments.nodes[0]
      : member === "__defineGetter__" || member === "__defineSetter__"
        ? callee.expression
        : undefined;
  if (!target) return;
  const error = lowerer.checker.resolveName("Error", ts.SymbolFlags.Type, target, false);
  const errorType = error ? lowerer.checker.getDeclaredTypeOfSymbol(error) : null;
  if (mayHoldError(lowerer, lowerer.checker.getTypeAtLocation(target), errorType))
    lowerer.errorAccessorReflection = locOf(expr);
}

/** An untyped or generic type, a type Error is assignable to (`object`,
 * `{}`, `Object`, `{ message?: string }`), or
 * an Error-shaped type with both `name` and `message`, alone or in a
 * union or intersection. */
function mayHoldError(lowerer: Lowerer, type: ts.Type, errorType: ts.Type | null): boolean {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable))
    return true;
  if (type.flags & (ts.TypeFlags.Union | ts.TypeFlags.Intersection))
    return ts.constituentTypes(type).some((part) => mayHoldError(lowerer, part, errorType));
  return (
    (lowerer.checker.getPropertyOfType(type, "message") !== undefined &&
      lowerer.checker.getPropertyOfType(type, "name") !== undefined) ||
    (errorType !== null && lowerer.checker.isTypeAssignableTo(errorType, type))
  );
}

/** The `f` of a `(0, f)` callee (a numeric left operand, so dropping it
 * changes only the call's receiver), or null. */
function receiverlessCalleeOf(callee: ts.Expression): ts.Expression | null {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    !ts.isBinaryExpression(e) ||
    e.operatorToken.kind !== ts.SyntaxKind.CommaToken ||
    !ts.isNumericLiteral(e.left)
  )
    return null;
  let right = e.right;
  while (ts.isParenthesizedExpression(right)) right = right.expression;
  return right;
}

/** The `c.m` of a call whose callee is `c.m` under parentheses, non-null
 * assertions or type assertions, or null. JavaScript keeps the reference
 * through parentheses, and the assertions are erased, so such a call passes
 * `c` as the receiver. `m` is a method the program declares, or a member of
 * an `any` receiver: a function-typed field of a class or a record and a
 * member an index signature answers keep their call through the value, and
 * the standard library's methods keep their own refusals as values. */
function assertedMethodCallee(
  lowerer: Lowerer,
  call: ts.CallExpression,
): ts.PropertyAccessExpression | null {
  if (call.questionDotToken) return null;
  let callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return null;
  while (
    ts.isParenthesizedExpression(callee) ||
    ts.isNonNullExpression(callee) ||
    ts.isAsExpression(callee) ||
    ts.isSatisfiesExpression(callee) ||
    ts.isTypeAssertion(callee)
  )
    callee = callee.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(callee.name);
  // No member symbol: an untyped receiver, whose member call passes it. A
  // member an index signature answers is a value of the signature's type.
  if (symbol === undefined)
    return (lowerer.typeOf(callee.expression).flags & ts.TypeFlags.Any) !== 0 ? callee : null;
  // A member of a union of classes is a property symbol over each arm's
  // method, so the declarations decide, not the symbol's flags.
  return symbol.declarations.length > 0 &&
    symbol.declarations.every(
      (d) => ts.isMethodDeclaration(d) || ts.isMethodSignatureDeclaration(d),
    ) &&
    !lowerer.isStdlibSymbol(symbol)
    ? callee
    : null;
}

/** `fn.member(args)` where `member` is a key of the callable's own-property
 * table: the member read through the table (checked back into the declared
 * member type, like every other table read) yields the function value, and
 * the call goes through that value. A function's own data property shadows
 * an inherited `Function.prototype` member (`fn.toString` above all), so
 * this is the call form of that shadowing. */
function lowerCallableMemberCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access)) return null;
  if (access.questionDotToken || call.questionDotToken) return null;
  const receiverIr = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (receiverIr?.kind !== "func") return null;
  const target = callableMemberFieldTarget(lowerer, access, receiverIr);
  if (!target || target.fieldType.kind !== "func") return null;
  const callee = lowerer.fieldGetExpr(target, locOf(access), access);
  if (callee.type.kind !== "func") return null;
  return lowerCallThroughValue(lowerer, call, callee, locOf(call));
}

/** A call on a chain's BOUND receiver whose checker type has no IR mapping:
 * `connection?.close(code)` where the interface the checker names maps to
 * nothing, while the value the chain bound is a record whose shape declares
 * the member as a function. The chain read the receiver once and narrowed it
 * non-nullish; the call is that record's field read, called through its
 * value — no second receiver evaluation, no copy, no dynamic dispatch. */
function lowerChainedRecordFieldCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access)) return null;
  if (lowerer.chainBlocked(call)) return null;
  const bound = lowerer.chainRecvByNode.get(access.expression);
  if (bound === undefined || bound.type.kind !== "record") return null;
  const shape = lowerer.shapes.get(bound.type.shapeId);
  const field = shape?.fields.find((f) => f.name === access.name.text);
  if (field === undefined || field.type.kind !== "func") return null;
  const loc = locOf(call);
  const target: FieldTarget = {
    container: "record",
    obj: bound,
    shapeId: bound.type.shapeId,
    field: access.name.text,
    fieldType: field.type,
  };
  const callee = lowerer.fieldGetExpr(target, locOf(access), access);
  if (callee.type.kind !== "func") return null;
  // `o.f()` binds o: the field call keeps the record as its receiver, so a
  // member that reads `this` sees it, as under Node. A call value carries
  // its receiver as a checked-dynamic value; a record that cannot box one
  // keeps the fence instead of losing `this`.
  if (!lowerer.dynConvertible(bound.type)) return null;
  const receiver = lowerer.coerceToExpected(bound, DYN);
  // A checked-dynamic rest signature packs the arguments the call supplies
  // into its hidden rest array: one array argument is ONE element, and a
  // spread expands. Building the call directly would drop that rule (an
  // array argument would become the argument list), so the rest lane rides
  // the shared dispatch the other call sites use, with the bound receiver.
  const restLane =
    callee.type.rest === true &&
    callee.type.restAbi === undefined &&
    canBoxFuncIntoDyn(
      callee.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    );
  if (restLane && !call.arguments.nodes.some(ts.isSpreadElement)) {
    const nativeArgs = checkedRestCallArgs(lowerer, call, callee.type, loc);
    if (nativeArgs !== null)
      return { kind: "callValue", callee, receiver, args: nativeArgs, type: callee.type.ret, loc };
  }
  if (restLane) {
    const boxed: IrExpr = { kind: "dynFrom", value: callee, type: DYN, loc };
    return {
      kind: "dynCall",
      callee: boxed,
      receiver,
      calleeName: v8CalleeText(call.expression),
      args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    };
  }
  const args = completeFuncValueArgs(lowerer, call, callee.type, loc);
  return {
    kind: "callValue",
    callee,
    receiver,
    args,
    type: callee.type.ret,
    loc,
  };
}

/** The identifier that names the built-in global a call calls: the bare
 * identifier (`fetch(…)`), or the member name of a direct read of the
 * global object (`globalThis.fetch(…)`, `global.fetch(…)`:
 * globalObjectMemberName), which calls the same function. */
export function builtinCalleeName(
  lowerer: Lowerer,
  call: ts.CallExpression | ts.NewExpression,
): ts.Identifier | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee;
  if (ts.isCallExpression(call) && call.questionDotToken) return null;
  return globalObjectMemberName(lowerer, callee);
}

/** A call or construction that compiles because its callee is a built-in
 * named through the global object (`named` is that member's name, not the
 * callee itself). A program that writes that member (`globalThis.fetch =
 * mine`, `global.fetch = mine`, `Object.defineProperty(globalThis,
 * "fetch", …)`) means its own function there, and a compiled program has
 * only the built-in to call, so the call is refused by name. The writes
 * are the census of global-object-writes.ts: every spelling, in every
 * source. The spellings main compiled before this rule (the timers, and
 * the constructors and conversions that go by the receiver) do not ask:
 * they are as they were. */
export function refuseWrittenBuiltin(
  lowerer: Lowerer,
  call: ts.CallExpression | ts.NewExpression,
  named: ts.Identifier,
): void {
  const callee = call.expression;
  if (named === callee || !ts.isPropertyAccessExpression(callee)) return;
  const written = globalObjectWrites(
    lowerer,
    lowerer.typeOf(staticallySelected(lowerer, callee.expression)),
  );
  if (!written.names.has(named.text) && !written.computed) return;
  lowerer.unsupported(
    "SC1090",
    call,
    `${ts.isCallExpression(call) ? "calling" : "constructing"} the built-in '${named.text}' through the global object in a program that writes ${
      written.names.has(named.text)
        ? `'${named.text}' on the global object`
        : "a member of the global object by a name it computes"
    } (it would reach the built-in, not the written value)`,
  );
}

export function lowerCall(lowerer: Lowerer, expr: ts.CallExpression): IrExpr {
  // The declaration projection's iteration marker wraps a package-produced
  // iterable so the checker types the loop binding from the declaration
  // world; the call's value is the wrapped expression.
  const iterSource = declIterationSource(lowerer, expr);
  if (iterSource !== null) return lowerer.lowerExpr(iterSource);
  // `Module.isBuiltin(...)`: the class's statics are the module surface.
  const moduleStatic = lowerModuleClassStaticCall(lowerer, expr);
  if (moduleStatic) return moduleStatic;
  // `fs.readFileSync(…)` where `fs` is a require binding the file
  // reassigns: the binding's storage holds whatever the program stored, so
  // the method is read and called through that checked-dynamic value.
  const reboundCall = lowerReboundRequireCall(lowerer, expr);
  if (reboundCall !== null) return reboundCall;
  // A void-typed call whose result a truthiness test reads (tsc-codes.ts
  // TS1345): Node's test reads what the call answered, and the callee may
  // answer any value, so the call runs through the checked-dynamic
  // invocation and the test reads that value. The operand may be the call
  // itself or a variable that held its result (the analysis marks those
  // calls, lowerer.ts analyzeJsWidenedBindings).
  const voidValue =
    lowerVoidTruthinessCall(lowerer, expr) ??
    (lowerer.voidTruthinessValueCalls.has(expr)
      ? lowerVoidTruthinessCall(lowerer, expr, true)
      : null);
  if (voidValue !== null) return voidValue;
  // A call that asks an arguments object what it is (arguments-object.ts).
  return (
    lowerArgumentsObjectCall(lowerer, expr, locOf(expr), () => lowerOrdinaryCall(lowerer, expr)) ??
    lowerOrdinaryCall(lowerer, expr)
  );
}

/** Whether a `RegExp` pattern argument is statically a string, which no
 * RegExp value can be at run time. An absent or undefined pattern is the
 * empty one. */
function staticallyStringPattern(lowerer: Lowerer, pattern: ts.Expression | undefined): boolean {
  if (pattern === undefined) return true;
  const type = lowerer.mapTypeOf(lowerer.typeOf(pattern));
  return (
    type !== null && (type.kind === "string" || type.kind === "undefinedT" || type.kind === "void")
  );
}

/** `await call` whose awaited result a truthiness test reads and whose
 * call the checker types void (tsc-codes.ts voidTruthinessAwaitedCall):
 * Node awaits the value the call answered. The call runs through the
 * checked-dynamic invocation and the await adopts that value, so the test
 * reads the value Node reads. Null for every other await. */
export function lowerAwaitedVoidTruthinessCall(
  lowerer: Lowerer,
  expr: ts.AwaitExpression,
  loc: SrcLoc,
): IrExpr | null {
  // The diagnostic can sit on an enclosing parenthesized expression
  // (`(await obj.f()) || fallback`), so the site may be the await itself or
  // one of the parentheses around it.
  let admitted = lowerer.opinionAt(expr, 1345);
  if (!admitted) {
    let parent: ts.Node | undefined = expr.parent;
    while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
      if (lowerer.opinionAtNode(parent, 1345)) {
        admitted = true;
        break;
      }
      parent = parent.parent;
    }
  }
  if (!admitted) return null;
  let inner: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (!ts.isCallExpression(inner)) return null;
  const call = lowerVoidTruthinessCall(lowerer, inner, true);
  if (call === null) return null;
  // Node's await is PromiseResolve over the value the call answered, so a
  // lazy thenable the callee returns has its then called: adopt it here,
  // as the typed and checked-dynamic awaits do.
  return awaitDynThenable(lowerer, call, loc);
}

/** A void-typed call whose result a truthiness test reads (preflight
 * admitted the test, tsc-codes.ts TS1345, because the callee is one the
 * analysis cannot prove answers undefined). Node's ToBoolean reads the value
 * the call answered, so the call goes through the checked-dynamic
 * invocation: the receiver and the callee are read once, in source order,
 * the arguments follow, and the runtime applies the callee's own `this` and
 * returns its value — which the test then reads. Null for every other call,
 * so a program that admitted no such site keeps its IR. */
function lowerVoidTruthinessCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  /** The call is a variable's initializer whose truthiness the program
   * tests: preflight admitted the test at the binding's read (tsc-codes.ts
   * voidTruthinessHeldCall), so the call's own node carries no opinion. */
  held = false,
): IrExpr | null {
  if (expr.questionDotToken !== undefined) return null;
  if (!held && !lowerer.opinionAt(expr, 1345)) return null;
  const result = lowerer.mapTypeOf(lowerer.typeOf(expr));
  if (result?.kind !== "void") return null;
  if (!voidTruthinessNeedsRuntimeValue(expr, lowerer.program)) return null;
  const calleeNode = expr.expression;
  if (calleeNode.questionDotToken !== undefined) return null;
  const loc = locOf(expr);
  const stmts: IrStmt[] = [];
  const save = (value: IrExpr, name: string): IrExpr => {
    const local = lowerer.declareHiddenLocal(name, DYN);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, DYN, loc);
  };
  let callee: IrExpr;
  let receiver: IrExpr | undefined;
  if (ts.isPropertyAccessExpression(calleeNode) || ts.isElementAccessExpression(calleeNode)) {
    // `o.f(...)`: Node reads the receiver once, then the member (which may
    // run a getter), then evaluates the arguments with `this` = the
    // receiver.
    receiver = save(lowerer.lowerExprExpecting(calleeNode.expression, DYN), "%voidCalleeReceiver");
    const key = ts.isPropertyAccessExpression(calleeNode)
      ? lowerer.coerceInto(
          calleeNode,
          { kind: "strLit", value: calleeNode.name.text, type: STRING, loc },
          DYN,
        )
      : lowerer.lowerExprExpecting(calleeNode.argumentExpression, DYN);
    callee = save({ kind: "dynKeyGet", value: receiver, key, type: DYN, loc }, "%voidCallee");
  } else if (ts.isIdentifier(calleeNode)) {
    callee = save(
      lowerer.coerceInto(calleeNode, lowerer.lowerExpr(calleeNode), DYN),
      "%voidCallee",
    );
  } else {
    return null;
  }
  const args: IrExpr[] = [];
  for (const argument of expr.arguments.nodes) {
    if (ts.isSpreadElement(argument)) return null;
    args.push(lowerer.lowerExprExpecting(argument, DYN));
  }
  const call: IrExpr = {
    kind: "dynCall",
    callee,
    ...(receiver !== undefined ? { receiver } : {}),
    calleeName:
      ts.isPropertyAccessExpression(calleeNode) || ts.isElementAccessExpression(calleeNode)
        ? ts.getTextOfNode(calleeNode)
        : calleeNode.text,
    args,
    type: DYN,
    loc,
  };
  return stmts.length === 0 ? call : { kind: "seqExpr", stmts, result: call, type: DYN, loc };
}

/** The ES2015 `Reflect` statics. Any other member a package adds to the
 * global object (reflect-metadata's metadata API) reaches the program at run
 * time through the namespace value's checked-dynamic property. */
const REFLECT_BUILTIN_MEMBERS: ReadonlySet<string> = new Set([
  "apply",
  "construct",
  "defineProperty",
  "deleteProperty",
  "get",
  "getOwnPropertyDescriptor",
  "getPrototypeOf",
  "has",
  "isExtensible",
  "ownKeys",
  "preventExtensions",
  "set",
  "setPrototypeOf",
]);

/** `obj[key](args)` where `obj` is an instance of a compiler-owned class
 * with a `%call` field (the chalk shim's style chains): Node reads the
 * member, then calls it with `obj` as the receiver. The member read runs
 * through the class's checked-dynamic key table, so a STYLE property
 * answers another instance of the class — callable through its `%call`
 * field. Any other member value (a method value, for example) falls back
 * to the checked-dynamic call, which is what it lowered to before. The
 * arguments evaluate once, after the read and before the callable test,
 * matching Node's CallExpression order. */
function lowerComputedCallableClassMemberCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  access: ts.ElementAccessExpression,
  receiver: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  if (receiver.type.kind !== "object") return null;
  // The fast path carries plain arguments only. Decide that BEFORE lowering
  // anything: the caller falls back to the checked-dynamic call on a null
  // answer, and that fallback lowers the receiver's key and arguments
  // again. Lowering first and returning null here charged every nested
  // subtree twice per level. A spread has no fast-path lowering, so it is
  // syntactically knowable up front.
  for (const argument of expr.arguments.nodes) {
    if (ts.isSpreadElement(argument)) return null;
  }
  const objectType = receiver.type;
  const stmts: IrStmt[] = [];
  const savedReceiver = lowerer.declareHiddenLocal("%callableReceiver", DYN);
  stmts.push({
    kind: "varDecl",
    localId: savedReceiver.id,
    init: lowerer.coerceToExpected(receiver, DYN),
    loc,
  });
  const key = lowerer.lowerExprExpecting(access.argumentExpression, DYN);
  const savedMember = lowerer.declareHiddenLocal("%callableMember", DYN);
  stmts.push({
    kind: "varDecl",
    localId: savedMember.id,
    init: {
      kind: "dynKeyGet",
      value: varRef(savedReceiver.id, DYN, loc),
      key,
      type: DYN,
      loc,
    },
    loc,
  });
  const argumentLocals: IrExpr[] = [];
  for (const argument of expr.arguments.nodes) {
    const value = lowerer.lowerExpr(argument);
    const saved = lowerer.declareHiddenLocal("%callableArg", value.type);
    stmts.push({ kind: "varDecl", localId: saved.id, init: value, loc });
    argumentLocals.push(varRef(saved.id, value.type, loc));
  }
  const member = varRef(savedMember.id, DYN, loc);
  const boxedArguments = (): IrExpr[] =>
    argumentLocals.map((argument) => lowerer.coerceToExpected(argument, DYN));
  const dynamicCall: IrExpr = {
    kind: "dynCall",
    callee: member,
    // A method value answers through its receiver (`this`), as the source
    // call spells it: `chalk[name](...)` runs the member with chalk as
    // `this`.
    receiver: varRef(savedReceiver.id, DYN, loc),
    calleeName: v8CalleeText(access),
    args: boxedArguments(),
    type: DYN,
    loc,
  };
  // The receiver's class and its bases with a `%call` field: a style
  // getter answers the class its signature names (the shim's
  // ChalkInstance) even when the instance is a subclass (`new Chalk()`),
  // so the capsule test walks the hierarchy.
  const callableClasses: string[] = [];
  for (
    let info: ClassInfo | null | undefined = lowerer.classes.get(objectType.className);
    info;
    info = info.base
  ) {
    if (info.fields.get("%call")?.kind === "func") callableClasses.push(info.def.name);
  }
  let result: IrExpr = dynamicCall;
  for (const className of callableClasses) {
    const classType: IrType = { kind: "object", className };
    const checked = lowerer.coerceToExpected(member, classType);
    const callField = lowerer.hybridCallUnwrap(checked);
    const callType = callField.type.kind === "func" ? callField.type.ret : DYN;
    const memberCall: IrExpr = {
      kind: "callValue",
      callee: callField,
      args: [{ kind: "dynArrLit", elems: boxedArguments(), type: DYN, loc }],
      type: callType,
      loc,
    };
    result = {
      kind: "ternary",
      cond: {
        kind: "libCall",
        fn: "dyn.typedRefIs",
        args: [member, strLit(typeKey(classType), loc)],
        type: BOOL,
        loc,
      },
      then: lowerer.coerceToExpected(memberCall, DYN),
      else_: result,
      type: DYN,
      loc,
    };
  }
  return { kind: "seqExpr", stmts, result, type: DYN, loc };
}

/** The `%call` closure of a function-with-properties hybrid value: an
 * object with a `%call` field (a callable class instance) or the RECORD
 * `mapCallableIntersection` interns for `F & { prop }`. Null for every
 * other value. */
function callableHybridClosure(lowerer: Lowerer, value: IrExpr): IrExpr | null {
  if (value.type.kind === "object") {
    const closure = lowerer.hybridCallUnwrap(value);
    return closure === value ? null : closure;
  }
  if (value.type.kind === "record") {
    const shape = lowerer.shapes.get(value.type.shapeId);
    const call = shape?.fields.find(
      (field) => field.name === "%call" && field.type.kind === "func",
    );
    if (call) {
      return {
        kind: "recordGet",
        obj: value,
        shapeId: value.type.shapeId,
        field: "%call",
        type: call.type,
        loc: value.loc,
      };
    }
  }
  return null;
}

function lowerOrdinaryCall(lowerer: Lowerer, expr: ts.CallExpression): IrExpr {
  refuseOwnCallPrototype(lowerer, expr);
  // `Function("return this")()`: the receiver-free immediate call of the
  // global-object probe answers the global object (code-generation.ts). A
  // probe whose result escapes keeps Node's EvalError below.
  {
    const probe = lowerReturnThisProbeCall(lowerer, expr);
    if (probe !== null) return probe;
  }
  // node:cluster's own event registration (`cluster.on('exit', ...)`) is a
  // method of the exports object, not one of the module's named exports, so
  // it is claimed before the checked-dynamic member path can read the
  // namespace object's inherited EventEmitter method and fence it.
  if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken) {
    const clusterEvent = lowerer.lowerClusterMethodCall(expr, expr.expression);
    if (clusterEvent) return clusterEvent;
  }
  noteComputedOrBoundPostMessage(lowerer, expr);
  // `c.toString()` of a builtin constructor value is the constructor's text,
  // whatever tier holds the value (held-constructors.ts).
  if (
    expr.arguments.nodes.length === 0 &&
    expr.questionDotToken === undefined &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.questionDotToken === undefined &&
    expr.expression.name.text === "toString" &&
    builtinConstructorNames(lowerer, expr.expression.expression) !== null
  ) {
    const receiver = expr.expression.expression;
    const text = builtinConstructorText(lowerer, receiver, lowerer.lowerExpr(receiver));
    if (text) return text;
  }
  const loc = locOf(expr);
  // A member an installed package adds to the global Reflect (reflect-metadata
  // adds the metadata API): the ES2015 members keep their lowerings, and every
  // other member is a runtime property of the global object the compiled
  // module graph mutates. Calling it through the shared Reflect namespace
  // value keeps the package's own implementation in play.
  if (
    process.env["SCRIPTC_DEBUG_REFLECT"] === "1" &&
    ts.getTextOfNode(expr.expression).startsWith("Reflect.")
  )
    console.error(
      "REFLECT-DBG",
      ts.getTextOfNode(expr.expression),
      stdlibGlobalNameOf(lowerer, (expr.expression as ts.PropertyAccessExpression).expression),
      lowerer.stdlibGlobalMember(expr.expression as ts.PropertyAccessExpression, "Reflect"),
    );
  if (
    expr.questionDotToken === undefined &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.questionDotToken === undefined &&
    !expr.arguments.nodes.some(ts.isSpreadElement) &&
    stdlibGlobalNameOf(lowerer, expr.expression.expression) === "Reflect" &&
    !REFLECT_BUILTIN_MEMBERS.has(expr.expression.name.text)
  ) {
    const namespace = builtinNamespaceValue(lowerer, "Reflect", loc);
    if (namespace !== null) {
      const callee: IrExpr = {
        kind: "dynKeyGet",
        value: namespace,
        key: { kind: "strLit", value: expr.expression.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
      return {
        kind: "dynCall",
        callee,
        calleeName: `Reflect.${expr.expression.name.text}`,
        args: expr.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
        type: DYN,
        loc,
      };
    }
  }
  // A JavaScript source calling a member that resizes, grows or detaches a
  // buffer is the mutableBuffers fact (buffers.ts, t262-dc §2.4). The
  // receiver may be a checked-dynamic value, so the callee's name decides;
  // the member read never reaches lowerPropertyAccessExpr when the call
  // lowers straight through its receiver.
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const callee = expr.expression;
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isElementAccessExpression(callee)
        ? lowerer.foldedStringKeyOf(callee.argumentExpression)
        : null;
    if (name !== null && MUTABLE_BUFFER_MEMBERS.has(name)) lowerer.buffersMutable = true;
  }
  // `(null).foo()` / `(undefined)["foo"]()`: the MEMBER READ throws Node's
  // TypeError before the arguments evaluate, exactly as a plain read does.
  // Only a nullish LITERAL qualifies — every other receiver, a binding or a
  // property included, has a value the runtime reads and refuses itself,
  // with the same message and the same order.
  {
    const callee = expr.expression;
    const member =
      ts.isPropertyAccessExpression(callee) && !callee.questionDotToken
        ? { base: callee.expression, name: callee.name.text }
        : ts.isElementAccessExpression(callee) && !callee.questionDotToken
          ? { base: callee.expression, name: lowerer.foldedStringKeyOf(callee.argumentExpression) }
          : null;
    const unit =
      !expr.questionDotToken && member !== null ? nullishLiteral(lowerer, member.base) : null;
    if (member !== null && member.name !== null && unit !== null) {
      const recv = lowerer.lowerExpr(member.base);
      const t = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? F64;
      return throwAfterEach([recv], nullishReadTypeError(unit, member.name, t, loc), loc);
    }
  }
  if (lowerer.errorAccessorReflection === null) noteErrorAccessorReflection(lowerer, expr);
  // `(x.constructor as typeof K).m(args)` on an instance of a program
  // class: the static the instance's own class resolves
  // (class-instance-constructor.ts).
  {
    const viaInstance = lowerInstanceConstructorStaticCall(lowerer, expr);
    if (viaInstance !== null) return viaInstance;
  }
  // Calling a Node 24 global the native runtime does not provide (FormData,
  // Navigator, …): the value a read answers refuses the call
  // (host-global-values.ts), so the call is that refusal — SC2020, which a
  // JavaScript source defers to the throw at this statement.
  {
    const hostGlobal = hostGlobalNameOfRead(lowerer, expr.expression);
    if (hostGlobal !== null) lowerer.hostGlobalFence(hostGlobal, expr.expression);
  }
  // A method on the value's prototype (`FormData.prototype.append(...)`):
  // the prototype carries the constructor link only, so the method is
  // surface native code does not have (SC2020, host-global). A call reads
  // its callee without going through the member-read hook.
  {
    const prototypeOf = hostGlobalPrototypeMemberOf(lowerer, expr.expression);
    if (prototypeOf !== null) lowerer.hostGlobalFence(prototypeOf, expr.expression);
  }
  // Object's checker return type is `any`. Claim known object inputs
  // before generic checked-dynamic dispatch tries to load the constructor.
  if (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "Object" &&
    lowerer.isStdlibGlobal(expr.expression, "Object")
  ) {
    const object = lowerObjectConstructor(lowerer, expr.arguments.nodes, loc);
    if (object) return object;
  }

  // Proxy.revocable(target, handler): the same argument lowering as
  // `new Proxy`, answered as a checked-dynamic { proxy, revoke } object.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === "revocable" &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === "Proxy" &&
    lowerer.isStdlibGlobal(expr.expression.expression, "Proxy")
  ) {
    return lowerNativeProxyRevocable(lowerer, expr);
  }

  // `EventEmitter.call(this)` in a constructor function: the untyped
  // EventEmitter constructor initializes the receiver.
  const builtinClassCall = lowerBuiltinClassCall(lowerer, expr);
  if (builtinClassCall) return builtinClassCall;

  // `R.<method>.call(thisArg, ...)` over EventEmitter.prototype's methods.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    expr.expression.name.text === "call"
  ) {
    const emitterMethod = lowerEmitterMethodValueCall(lowerer, expr, expr.expression);
    if (emitterMethod) return emitterMethod;
  }

  // require() of a JSON document: the shared parsed object.
  const json = lowerJsonRequireCall(lowerer, expr);
  if (json) return json;

  // `(0, ns.member)(...)` over a builtin module (tsc's and esbuild's call
  // without a receiver): Node's module functions do not read `this`, so it
  // is the member call.
  {
    const member = receiverlessCalleeOf(expr.expression);
    if (member !== null && ts.isPropertyAccessExpression(member)) {
      const builtin = lowerer.lowerNamespaceBuiltinCall(expr, member);
      if (builtin) return builtin;
    }
  }

  // eval(...) and Function(...): Node's EvalError under
  // --disallow-code-generation-from-strings (code-generation.ts).
  {
    const codeGeneration = codeGenerationCalleeOf(lowerer, expr.expression);
    if (codeGeneration !== null) return lowerCodeGenerationCall(lowerer, expr, codeGeneration);
  }
  // @scriptc/fs-dir: descriptor-relative filesystem calls the compiler owns
  // (fs-dir-import.ts). The module is internal; its Node.js body never runs.
  {
    const dir = fsDirCalleeOf(lowerer.program, expr.expression);
    if (dir !== null) return lowerFsDirCall(lowerer, expr, dir, loc);
  }
  // @scriptc/node call/callSync: a call into the Node island helper
  // (lower-node-island.ts).
  {
    const nodeApi = nodeApiCalleeOf(lowerer.program, expr.expression);
    if (nodeApi !== null) return lowerNodeApiCall(lowerer, expr, nodeApi);
  }
  // `(0, util_1.inspect)(value)`: TypeScript's CommonJS output calls a
  // named import through a comma expression, which leaves the call's
  // receiver undefined. node:util's functions do not read their receiver,
  // so the call lowers as the direct one.
  {
    const util = indirectUtilCalleeOf(lowerer, expr.expression);
    if (util) return lowerBuiltinCall(lowerer, expr, util, loc);
  }
  // The deprecated Buffer(...) call (containers/bytes.ts). The checker
  // types it `any`, so the bytes cross as a checked-dynamic value, which
  // keeps the Buffer brand for inspection.
  {
    const buffer = lowerBufferConstruct(lowerer, expr);
    if (buffer) return { kind: "dynFrom", value: buffer, type: DYN, loc };
  }
  {
    const stream = lowerFsStreamCall(lowerer, expr);
    if (stream) return stream;
  }
  // A package shim's runtime intrinsic (a bodiless `declare function`
  // named scriptcUnixDgram* in a shipped shim): a direct runtime call.
  if (ts.isIdentifier(expr.expression) && isShimIntrinsicName(expr.expression.text)) {
    const intrinsic = lowerShimIntrinsicCall(lowerer, expr, expr.expression, loc);
    if (intrinsic) return intrinsic;
  }
  // Inline require() of a program module (cjs-inline-require.ts): a
  // member call over its export table resolves like a binding's member
  // call after the module's %init at this position; the require itself
  // as a value answers the module's whole-export value.
  if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken) {
    const req = inlineNamespaceRequireOf(lowerer, expr.expression.expression);
    if (req !== null && !lowerer.inlineRequireInitDone.has(req.call)) {
      // Node calls the member with `this` bound to the module's exports. A
      // member the module does not carry is undefined, so no `this` is
      // ever bound: the call is Node's "is not a function" TypeError.
      if (
        ts.isIdentifier(expr.expression.name) &&
        !cjsModuleLacksExport(lowerer, req.dep, expr.expression.name.text, expr.expression.name) &&
        !cjsExportCallIgnoresThis(lowerer, req.dep, expr.expression.name.text)
      ) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `calling '${expr.expression.name.text}' through require(${JSON.stringify(req.spec)}) when the function may read 'this' (Node binds it to the module's exports object, which compiles to a static table — bind the module and call a local function instead)`,
        );
      }
      return lowerWithInlineRequireInit(lowerer, req, () => lowerCall(lowerer, expr));
    }
  }
  {
    const inlineValue = lowerInlineRequireValue(lowerer, expr);
    if (inlineValue) return inlineValue;
  }
  // `require("path/posix")` of a builtin as a value: the module's
  // namespace, as a `const posix = require("path/posix")` binding is. An ES
  // module has no `require`, so there the call reads the binding and throws
  // Node's ReferenceError (lowerIdentifierExpr).
  if (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "require" &&
    isCjsRequireGlobal(lowerer, expr.expression) &&
    !isNodeEsmFile(ts.getSourceFileOfNode(expr), lowerer.program)
  ) {
    const module = lowerer.builtinNamespaceModuleOf(expr);
    // The platform namespaces are the path module objects.
    if (module === "path/posix" || module === "path/win32")
      return pathModuleValue(lowerer, module, loc);
    // node:constants is one checked-dynamic object (its members are the
    // platform's C tables, merged by the runtime), so an inline require of
    // it answers that object, the same value a namespace binding reads.
    if (module === "constants") return builtinConstantsObject(lowerer, loc);
    if (module !== null) {
      const moduleId = `builtin:${module}`;
      return { kind: "moduleNsRef", moduleId, type: { kind: "moduleNs", moduleId }, loc };
    }
  }

  // A call whose chain ROOTS at an ambient-undefined name (`declare
  // const value: Y | undefined; value?.foo("a")`, `declare function
  // chain...; chain(o).mapValues(f).value()`, a trap binding's read):
  // Node evaluates the root FIRST and throws the catchable
  // ReferenceError before any member, type argument, or argument runs —
  // the whole call IS that throw, typed by the use site (arguments
  // never lower; Node never evaluates them). Claimed before every
  // intrinsic and dispatch path: no lowering can answer differently
  // when the root read itself is the crash.
  {
    const root = ambientUndefVarRootOf(lowerer, expr);
    if (root !== null) {
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
      const t =
        mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped)
          ? mapped
          : (contextualUndefReadType(lowerer, expr) ?? F64);
      return nsUndefRead(lowerer, root.text, expr, t);
    }
  }
  // A method call through a NULLISH binding (`const i: I<A & B> = null
  // as any; i.fn(...)` — the receiver provably holds null/undefined
  // forever): the member READ throws Node's exact TypeError before any
  // argument evaluates — the whole call lowers to that throw. Claimed
  // when the receiver's type has no mapping (no other story exists) or
  // the member is a generic signature (the alternative is the
  // interface-dispatch fence — the runtime truth is this throw).
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.questionDotToken === undefined
  ) {
    const recvSym = lowerer.resolveValueSymbol(expr.expression.expression);
    const unit = nullishValueUnitOf(lowerer, recvSym);
    if (unit !== null) {
      const recvUnmappable =
        recvSym !== null && lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(recvSym)) === null;
      const propSym = lowerer.checker.getPropertyOfType(
        lowerer.typeOf(expr.expression.expression),
        expr.expression.name.text,
      );
      const genericMember =
        propSym !== undefined &&
        propSym !== null &&
        isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(propSym), lowerer.checker);
      if (recvUnmappable || genericMember) {
        const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
        const t =
          mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped)
            ? mapped
            : F64;
        return nodeThrowExpr(
          1,
          "",
          `Cannot read properties of ${unit} (reading '${expr.expression.name.text}')`,
          t,
          loc,
        );
      }
    }
  }

  // `require("spec")` through a createRequire binding (and the inline
  // `createRequire(import.meta.url)("spec")` spelling — a CallExpression
  // callee no other dispatch path serves): the static erasure —
  // builtins/json/npm per lowerCreateRequireCall's arms.
  {
    const crServed = lowerCreateRequireCall(lowerer, expr, loc);
    if (crServed) return crServed;
  }
  // `held.load.resolve(request)`: a member of a held loader, called.
  if (ts.isPropertyAccessExpression(expr.expression)) {
    const held = heldLoaderMemberThrow(lowerer, expr.expression, expr);
    if (held !== null) return held;
  }

  {
    const resolved =
      lowerImportMetaResolveCall(lowerer, expr) ?? lowerRequireResolveCall(lowerer, expr);
    if (resolved) return resolved;
  }
  {
    const chosen = lowerDirectOnlyChoiceCall(lowerer, expr, loc);
    if (chosen) return chosen;
  }
  // Any other require() call of the CommonJS global: MODULE_NOT_FOUND for
  // packages nothing installed resolves, a named refusal otherwise.
  {
    const uncompiled = lowerUncompiledRequireCall(lowerer, expr);
    if (uncompiled) return uncompiled;
  }

  // `process.getuid?.()` — intercepted BEFORE the optional-chain
  // machinery (the member always exists on a POSIX target, so the
  // optional call IS the call; `process.getuid` itself has no value
  // lowering for the chain to guard).
  // `h.return!()` / `h.return?.()` on a helper object: the method exists.
  const helperReturn = lowerHelperReturnCall(lowerer, expr);
  if (helperReturn) return helperReturn;
  const processOptional = lowerer.lowerProcessOptionalMethodCall(expr);
  if (processOptional) return processOptional;
  const compatStreamOptional = lowerCompatStreamOptionalCall(lowerer, expr);
  if (compatStreamOptional) return compatStreamOptional;
  // `t.unref?.()` on a Timeout handle — same story: the method always
  // exists, so the optional call is the call.
  if (expr.questionDotToken && ts.isPropertyAccessExpression(expr.expression)) {
    const timeoutOptional = lowerer.lowerTimeoutMethodCall(expr, expr.expression);
    if (timeoutOptional) return timeoutOptional;
  }
  // `Error.captureStackTrace?.(this, this.constructor)`: Node always has it.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    (expr.questionDotToken || expr.expression.questionDotToken)
  ) {
    const captured = lowerErrorCaptureStackTraceCall(lowerer, expr, expr.expression);
    if (captured) return captured;
  }
  // `req.session?.m(...)` remains absent on compatibility requests. Live
  // `req.stream` calls now pass through the normal optional-chain and h2
  // stream lowering using lowerServerProperty's checked getter.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    !expr.expression.expression.questionDotToken &&
    expr.expression.expression.name.text === "session" &&
    ts.isIdentifier(expr.expression.expression.expression) &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression.expression.expression))?.kind === "httpReq" &&
    lowerer.isStdlibMember(expr.expression.expression)
  ) {
    const member = expr.expression.expression.name.text;
    if (!ts.isExpressionStatement(expr.parent) && !ts.isArrowFunction(expr.parent)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `using the result of the '${member}${expr.expression.questionDotToken ? "?." : "."}${expr.expression.name.text}(...)' call (${member} is always undefined on this HTTP/1.1 lowering — call it as its own statement)`,
      );
    }
    if (!expr.expression.questionDotToken) {
      // The UNGUARDED form: on this lowering (and in Node, on every
      // HTTP/1.1 connection of an allowHTTP1 server) req.stream is
      // undefined — the member read on undefined THROWS Node's exact
      // TypeError, catchably (JS evaluates the receiver, throws reading
      // the method, and never evaluates the arguments — the identifier
      // receiver and unevaluated arguments make that order exact here).
      return {
        kind: "libCall",
        fn: "http2.streamUndefCall",
        args: [{ kind: "strLit", value: expr.expression.name.text, type: STRING, loc }],
        type: VOID,
        loc,
      };
    }
    return { kind: "libCall", fn: "http2.streamNoop", args: [], type: VOID, loc };
  }

  // `process.getBuiltinModule("node:os")` typed as the module namespace,
  // including pi's cast-and-probe spelling
  // `(process as P).getBuiltinModule?.("node:os")` (the member always
  // exists on Node 24's process object).
  {
    const namespace = lowerProcessBuiltinModuleNamespace(lowerer, expr);
    if (namespace) return namespace;
  }

  // Optional-chain call forms: `f?.()` (the token on the call) and
  // `a?.m()` (the token on the member access). The handled markers keep
  // the chain lowering's re-entrant dispatch from looping.
  if (
    (expr.questionDotToken && !lowerer.chainHandled.has(expr)) ||
    ((ts.isPropertyAccessExpression(expr.expression) ||
      ts.isElementAccessExpression(expr.expression)) &&
      expr.expression.questionDotToken &&
      !lowerer.chainHandled.has(expr.expression))
  ) {
    return lowerer.lowerOptionalChain(expr);
  }

  // super(...) is handled by the derived-constructor lowering as a
  // top-level statement (its field-initializer ordering lives there);
  // any other position would misorder initialization — rejected.
  if (expr.expression.kind === ts.SyntaxKind.SuperKeyword) {
    const superCall = lowerer.ctx.superCall;
    if (superCall) return superCall(expr) as IrExpr;
    const island = lowerIslandSuperCall(lowerer, expr);
    if (island) return island;
    lowerer.unsupported(
      "SC1090",
      expr,
      "super() calls anywhere but as a top-level constructor statement",
    );
  }
  // super.method(...): a DIRECT (never virtual) call of the base chain's
  // implementation over the same `this` — JS's super dispatch exactly.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.expression.kind === ts.SyntaxKind.SuperKeyword
  ) {
    // In a static member: the base class's static method, called with
    // the current receiver class as `this`.
    const viaStatic = lowerStaticSuperCall(lowerer, expr, expr.expression);
    if (viaStatic) return viaStatic;
    const island = lowerIslandSuperMethodCall(lowerer, expr, expr.expression);
    if (island) return island;
    return lowerer.lowerSuperMethodCall(expr, expr.expression);
  }
  // super[key](...): the base prototype's member named by a computed key,
  // called over this method's own `this`. A literal key on a typed receiver
  // is the `super.name(...)` construct; a run-time key dispatches by name.
  if (
    ts.isElementAccessExpression(expr.expression) &&
    expr.expression.expression.kind === ts.SyntaxKind.SuperKeyword &&
    !expr.expression.questionDotToken
  ) {
    return lowerer.lowerSuperComputedMethodCall(expr, expr.expression);
  }
  // `value.#m(...)` on a checked-dynamic value (`this` in a JavaScript
  // class's receiver-independent method): the private method of the
  // brand-checked receiver, or the value its private field holds.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isPrivateIdentifier(expr.expression.name) &&
    !expr.expression.questionDotToken
  ) {
    const staticPrivate = lowerStaticPrivateCall(lowerer, expr, expr.expression);
    if (staticPrivate) return staticPrivate;
    const privateCall =
      lowerCheckedPrivateMethodCall(lowerer, expr, expr.expression) ??
      lowerCheckedPrivateFieldCall(lowerer, expr, expr.expression);
    if (privateCall) return privateCall;
  }

  const consoleMember = lowerer.consoleCallMember(expr);
  const consoleMethod = consoleMember === null ? lowerer.consoleMethodMember(expr) : null;
  if (consoleMember !== null || consoleMethod !== null) {
    // A namespace returned by user code must evaluate before the log
    // arguments. Only the global and literal builtin require plumbing
    // have no receiver evaluation to preserve.
    const access = ts.isPropertyAccessExpression(expr.expression) ? expr.expression : null;
    const created =
      access && ts.isCallExpression(access.expression)
        ? createRequireSpecOf(lowerer, access.expression)
        : null;
    const receiver =
      access &&
      !lowerer.isStdlibGlobal(access.expression, "console") &&
      requireSpecOf(access.expression) === null &&
      created?.spec !== "node:console" &&
      created?.spec !== "console"
        ? lowerer.lowerExpr(access.expression)
        : null;
    const result =
      consoleMember !== null
        ? lowerConsoleOutput(
            lowerer,
            expr,
            consoleMember === "log" || consoleMember === "info" || consoleMember === "debug",
            `console.${consoleMember}`,
            loc,
            undefined,
            lowerer.usesDiagnosticsChannel() ? consoleMember : undefined,
          )
        : lowerConsoleMethodCall(lowerer, expr, consoleMethod!, loc);
    return receiver === null
      ? result
      : {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc }],
          result,
          type: result.type,
          loc,
        };
  }

  const consoleInstanceCall = lowerConsoleInstanceCall(lowerer, expr, loc);
  if (consoleInstanceCall) return consoleInstanceCall;

  // The built-in global this call names, bare or through the global
  // object (`globalThis.setTimeout(…)`): one identifier for every
  // recognizer below that goes by name and provenance.
  const named = builtinCalleeName(lowerer, expr);

  // The timer globals — setTimeout/clearTimeout, setInterval/
  // clearInterval, setImmediate/clearImmediate. Provenance-checked (a
  // user function shadowing the name has a different, non-ambient
  // symbol); the shared member dispatch also serves the node:timers
  // module forms (Node's timers module re-exports the globals).
  if (
    named !== null &&
    TIMER_MODULE_MEMBERS.has(named.text) &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined) &&
    // A named/destructured node:timers/promises import shares the
    // spelling but is the PROMISIFIED surface (`await setTimeout(1)`)
    // — its own builtin-module lowering owns it below.
    lowerer.builtinImportOf(named)?.module !== "timers/promises"
  ) {
    const served = lowerTimersMemberCall(lowerer, expr, named.text, loc);
    if (served) return served;
  }

  // queueMicrotask: the callback enters the SAME FIFO promise
  // continuations ride (one microtask order), and a throw surfaces as
  // an UNCAUGHT exception, like Node. A checked-dynamic argument (the
  // mustCall wrapper, the suite's invalid-input probes) routes to the
  // runtime form that throws Node's ERR_INVALID_ARG_TYPE synchronously
  // on non-functions; extra arguments are Node-ignored (evaluated
  // nowhere — a documented residue: Node evaluates them). Provenance-
  // checked like setTimeout.
  if (
    named !== null &&
    named.text === "queueMicrotask" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
  ) {
    refuseWrittenBuiltin(lowerer, expr, named);
    if (expr.arguments.nodes.length === 0) {
      // Node: queueMicrotask() throws ERR_INVALID_ARG_TYPE at runtime
      // (the undefined callback) — the Dyn form delivers exactly that.
      return {
        kind: "libCall",
        fn: "timers.queueMicrotaskDyn",
        args: [dynUndefinedExpr(loc)],
        type: VOID,
        loc,
      };
    }
    const raw = expr.arguments.nodes[0]!;
    const cb = lowerer.lowerExpr(raw);
    if (cb.type.kind === "dyn") {
      return { kind: "libCall", fn: "timers.queueMicrotaskDyn", args: [cb], type: VOID, loc };
    }
    if (cb.type.kind !== "func" && (cb.kind === "unitLit" || lowerer.dynConvertible(cb.type))) {
      // A statically-typed non-function (the invalid-input probes'
      // scalars and unions): Node's synchronous ERR_INVALID_ARG_TYPE,
      // through the Dyn form.
      return {
        kind: "libCall",
        fn: "timers.queueMicrotaskDyn",
        args: [{ kind: "dynFrom", value: cb, type: DYN, loc }],
        type: VOID,
        loc,
      };
    }
    const adapted = adaptZeroArgTimerCallback(lowerer, cb, raw, loc);
    if (adapted.type.kind !== "func") {
      lowerer.noLowering(
        `queueMicrotask with a '${lowerer.fmt(cb.type)}' argument`,
        raw,
        "a zero-parameter function is the lowered form",
      );
    }
    return { kind: "libCall", fn: "timers.queueMicrotask", args: [adapted], type: VOID, loc };
  }

  // structuredClone: the JSON-safe + bytes subset over the checked-dynamic tree, deep;
  // %DOMException clones through WebIDL serialization (name/message,
  // the code re-derives). Functions/handles throw the spec's catchable
  // DataCloneError; cycles fence (the checked-dynamic tree cannot represent them — Node
  // clones cycles, a documented divergence). Option validation throws
  // Node's exact errors; the zero-argument call Node's
  // ERR_MISSING_ARGS. Provenance-checked like setTimeout.
  if (
    named !== null &&
    named.text === "structuredClone" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
  ) {
    refuseWrittenBuiltin(lowerer, expr, named);
    if (expr.arguments.nodes.length === 0) {
      return { kind: "libCall", fn: "dyn.cloneMissing", args: [], type: DYN, loc };
    }
    if (expr.arguments.nodes.length > 2) {
      lowerer.noLowering(`structuredClone with ${expr.arguments.nodes.length} arguments`, expr);
    }
    const toDynArg = (a: ts.Expression | undefined): IrExpr => {
      if (!a) return dynUndefinedExpr(loc);
      const v = lowerer.lowerExpr(a);
      const conv = lowerer.coerceToExpected(v, DYN);
      if (conv.type.kind !== "dyn") {
        lowerer.noLowering(
          `structuredClone with a '${lowerer.fmt(v.type)}' argument`,
          a,
          "JSON-safe data, bytes, and DOMException values are the cloneable subset",
        );
      }
      return conv;
    };
    const valueNode = expr.arguments.nodes[0]!;
    // A NON-EMPTY transfer array of static values: nothing static is
    // transferable, so the call is Node's DataCloneError — decided here
    // (the list's values need no dyn representation to fail). An EMPTY
    // literal transfer list is a no-op member and drops.
    {
      let optNode = expr.arguments.nodes[1];
      while (optNode && ts.isParenthesizedExpression(optNode)) optNode = optNode.expression;
      if (optNode && ts.isObjectLiteralExpression(optNode)) {
        const tr = optNode.properties.nodes.find(
          (p): p is ts.PropertyAssignment =>
            ts.isPropertyAssignment(p) &&
            p.name !== undefined &&
            (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
            p.name.text === "transfer",
        );
        if (
          tr &&
          ts.isArrayLiteralExpression(tr.initializer) &&
          tr.initializer.elements.nodes.length > 0
        ) {
          // An ArrayBuffer first member may be a Buffer pool slab, which
          // Node reports as untransferable.
          const first = tr.initializer.elements.nodes[0]!;
          const firstType = ts.isSpreadElement(first) ? undefined : lowerer.typeOf(first);
          const parts = !firstType
            ? []
            : firstType.isUnionType()
              ? ts.constituentTypes(firstType)
              : [firstType];
          const isStorage =
            parts.length > 0 &&
            parts.every((part) => {
              const name = ts.symbolNameOf(part.getSymbol());
              return name === "ArrayBuffer" || name === "SharedArrayBuffer";
            });
          if (isStorage) {
            return {
              kind: "libCall",
              fn: "dyn.cloneTransferFailWith",
              args: [toDynArg(first)],
              type: DYN,
              loc,
            };
          }
          return { kind: "libCall", fn: "dyn.cloneTransferFail", args: [], type: DYN, loc };
        }
      }
    }
    const optsArg = toDynArg(expr.arguments.nodes[1]);
    // A DOMException value clones through its own runtime arm — the
    // typed result keeps the class (instanceof, .code, throwability).
    const valueT = lowerer.mapTypeOf(lowerer.typeOf(valueNode));
    if (valueT?.kind === "object" && valueT.className === "%DOMException") {
      const recv = lowerer.lowerExpr(valueNode);
      return {
        kind: "libCall",
        fn: "error.domClone",
        args: [recv, optsArg],
        type: { kind: "object", className: "%DOMException" },
        loc,
      };
    }
    const value = toDynArg(valueNode);
    const cloned: IrExpr = {
      kind: "libCall",
      fn: "dyn.structuredClone",
      args: [value, optsArg],
      type: DYN,
      loc,
    };
    // The declared result is the value's own type (the generic's T):
    // validate the dyn copy back into it when the type can be checked;
    // dyn-typed and unmappable results stay dyn values (JS files). An
    // empty record (`{}` inferred from a JavaScript `payload = {}`
    // default) is the checker's supertype of whatever arrives, not a
    // layout: checking into it would drop every member of the copy.
    const resultT = lowerer.mapTypeOf(lowerer.typeOf(expr));
    const resultShape =
      resultT?.kind === "record" ? lowerer.shapes.get(resultT.shapeId) : undefined;
    const emptyRecord =
      resultShape !== undefined &&
      !resultShape.tuple &&
      resultShape.indexValue === undefined &&
      resultShape.fields.length === 0;
    if (
      resultT !== null &&
      resultT.kind !== "dyn" &&
      resultT.kind !== "void" &&
      !emptyRecord &&
      canDynCheckTo(
        resultT,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      return { kind: "dynCheck", value: cloned, type: resultT, loc };
    }
    return cloned;
  }

  // comptime: compile-time evaluation. Provenance-checked like setTimeout —
  // a user function named `comptime` has a different, non-ambient symbol
  // and takes the ordinary call paths.
  if (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "comptime" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(expr.expression) ?? undefined)
  ) {
    return lowerer.lowerComptime(expr);
  }

  // The lib constructors-as-functions with STATIC conversion semantics:
  // String(x) is exactly the template-literal ToString, Boolean(x) is
  // exactly the condition ToBoolean (union arms included), Number(x) is
  // ToNumber where it lowers exactly: numbers pass through, booleans
  // become 1/0, null becomes 0, and undefined becomes NaN. Strings use
  // the runtime's StringToNumber parser (num.fromString — the full
  // StringNumericLiteral grammar in scr_string.c).
  // Provenance-checked like setTimeout; zero-arg forms are the JS
  // constants ("", false, 0). Wrapper objects stay fenced except where
  // the receiver is immediately converted by a direct String method call.
  if (lowerer.isStdlibGlobal(expr.expression, "BigInt")) {
    if (expr.arguments.nodes.length !== 1) {
      lowerer.noLowering(`BigInt with ${expr.arguments.nodes.length} arguments`, expr);
    }
    const argNode = expr.arguments.nodes[0]!;
    // Captured optional storage can change after TypeScript's guard.
    // BigInt consumes the stored value, including its nullish tag.
    const arg = optionalCallValue(lowerer, argNode) ?? lowerer.lowerExpr(argNode);
    const converted = lowerBigIntConstructorValue(lowerer, arg, loc);
    if (converted) return converted;
    // Report the type the program wrote, which is the type the checker has
    // narrowed to here. The stored union only shows up when it is what
    // actually blocks the conversion.
    const narrowed = lowerer.mapTypeOf(lowerer.typeOf(argNode));
    const shown = narrowed && !typeEquals(narrowed, arg.type) ? narrowed : arg.type;
    lowerer.noLowering(
      `BigInt of ${lowerer.fmt(shown)} values`,
      argNode,
      bigintRefusalHint(lowerer, arg, narrowed),
    );
  }

  if (
    lowerer.isStdlibGlobal(expr.expression, "String") ||
    lowerer.isStdlibGlobal(expr.expression, "Boolean") ||
    lowerer.isStdlibGlobal(expr.expression, "Number")
  ) {
    const name = lowerer.isStdlibGlobal(expr.expression, "String")
      ? "String"
      : lowerer.isStdlibGlobal(expr.expression, "Boolean")
        ? "Boolean"
        : "Number";
    if (expr.arguments.nodes.length > 1) {
      lowerer.noLowering(`${name} with ${expr.arguments.nodes.length} arguments`, expr);
    }
    const argNode = expr.arguments.nodes[0];
    if (!argNode) {
      if (name === "String") return { kind: "strLit", value: "", type: STRING, loc };
      if (name === "Boolean") return { kind: "boolLit", value: false, type: BOOL, loc };
      return { kind: "numLit", value: 0, type: F64, loc };
    }
    // String(e) on a catch binding: the snapshot's own ToString —
    // intercepted before lowerExpr (caughtRead would fence the raw read).
    if (name === "String") {
      const caught = lowerer.caughtToString(argNode);
      if (caught) return caught;
    }
    // Boolean(x) IS condition position: route through lowerCondition so
    // `&&`/`||` operands descend as ToBoolean'd conditions (JS-exact —
    // `Boolean(a && b)` ≡ `Boolean(a) && Boolean(b)`, short-circuit
    // preserved). This also admits mixed-kind operands with no VALUE
    // representation (`Boolean(rec && list.some(f))` — a record and a
    // bool) that a value lowering of the `&&` would fence on.
    if (name === "Boolean") return lowerer.lowerCondition(argNode);
    if (name === "Number") return lowerNumberConstructorValue(lowerer, argNode, loc);
    const arg = lowerer.lowerExpr(argNode);
    const constructorText =
      name === "String" ? builtinConstructorText(lowerer, argNode, arg) : null;
    if (constructorText) return constructorText;
    if (name === "String" && arg.type.kind === "dyn" && stringCallProvablyNotError(lowerer, expr)) {
      return {
        kind: "libCall",
        fn: "string.constructor",
        args: [arg],
        type: STRING,
        loc,
      };
    }
    if (
      name === "String" &&
      (arg.type.kind === "dyn" ||
        arg.type.kind === "symbol" ||
        (arg.type.kind === "union" &&
          lowerer.unions.get(arg.type.unionId)?.arms.some((arm) => arm.kind === "symbol") &&
          lowerer.dynConvertible(arg.type)))
    ) {
      return {
        kind: "libCall",
        fn: "dyn.stringConstructor",
        args: [lowerer.coerceToExpected(arg, DYN)],
        type: STRING,
        loc,
      };
    }
    if (name === "String") return lowerer.ensureString(arg, argNode);
  }

  // `RegExp(pattern, flags?)` without `new`: Node's RegExp function IS the
  // constructor (ECMA-262 22.2.3.1), except that a RegExp pattern whose
  // flags argument is undefined is answered as it stands — identity and
  // lastIndex included. A pattern the compiler can see is a string never
  // is one, so the plain construction is exact there; every other pattern
  // (a RegExp value, a RegExp-typed slot, a checked-dynamic value) takes
  // the runtime's call form, which decides at run time and so keeps the
  // rule for a flags value that is only undefined when it runs.
  if (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "RegExp" &&
    expr.questionDotToken === undefined &&
    lowerer.isStdlibGlobal(expr.expression, "RegExp")
  ) {
    const args = expr.arguments.nodes;
    if (
      args.length <= 2 &&
      !args.some(ts.isSpreadElement) &&
      !staticallyStringPattern(lowerer, args[0])
    ) {
      const checked = [0, 1].map((index): IrExpr => {
        const arg = args[index];
        if (arg === undefined) return dynUndefinedExpr(loc);
        return lowerer.coerceInto(arg, lowerer.lowerExpr(arg), DYN);
      });
      return {
        kind: "libCall",
        fn: "regex.callChecked",
        args: checked,
        type: { kind: "regex" },
        loc,
      };
    }
    return lowerRegExpConstruction(lowerer, expr, args, loc, "RegExp");
  }

  // Computed calls preserve their evaluated receiver just like dotted
  // calls, including when the property is keyed by a native symbol.
  if (
    ts.isElementAccessExpression(expr.expression) &&
    !lowerer.chainBlocked(expr, expr.expression)
  ) {
    const access = expr.expression;
    lowerer.fenceStaticResponseMember(access, "call");
    lowerer.fenceStaticHeadersMember(access, "call");
    lowerer.fenceStaticReadableStreamMember(access, "call");
    const source = tryLowerExpression(lowerer, access.expression);
    const keyNode = access.argumentExpression;
    if (
      source?.type.kind === "object" &&
      lowerer.mapTypeOf(lowerer.typeOf(keyNode))?.kind !== "symbol"
    ) {
      const info = lowerer.classes.get(source.type.className);
      if (info?.fields.get("%call")?.kind === "func") {
        const callable = lowerComputedCallableClassMemberCall(lowerer, expr, access, source, loc);
        if (callable !== null) return callable;
      }
    }
    if (
      source &&
      (source.type.kind === "dyn" ||
        source.type.kind === "func" ||
        (source.type.kind === "union" &&
          isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
          lowerer.dynConvertible(source.type)) ||
        ((source.type.kind === "map" || source.type.kind === "set") &&
          lowerer.dynConvertible(source.type)) ||
        (isDynTypedRefType(source.type) &&
          lowerer.foldedStringKeyOf(access.argumentExpression) === null &&
          lowerer.mapTypeOf(lowerer.typeOf(access.argumentExpression))?.kind !== "symbol"))
    ) {
      const local = lowerer.declareHiddenLocal("%computedReceiver", DYN);
      const receiver = varRef(local.id, DYN, loc);
      const key = lowerer.lowerExprExpecting(access.argumentExpression, DYN);
      const callee: IrExpr = { kind: "dynKeyGet", value: receiver, key, type: DYN, loc };
      const args = expr.arguments.nodes.map((arg) =>
        lowerer.lowerExprExpecting(ts.isSpreadElement(arg) ? arg.expression : arg, DYN),
      );
      const spreads = expr.arguments.nodes.flatMap((arg, index) =>
        ts.isSpreadElement(arg) ? [{ arg: index, what: ts.getTextOfNode(arg.expression) }] : [],
      );
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: lowerer.coerceToExpected(source, DYN), loc },
        ],
        result: {
          kind: "dynCall",
          callee,
          receiver,
          calleeName: v8CalleeText(access),
          args,
          ...(spreads.length > 0 ? { spreads } : {}),
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
  }

  // Builtin-module functions (fs, path, os, ...): named imports whose
  // binding resolves to a supported builtin specifier lower to `libCall`.
  // A user local shadowing an import has a different symbol and never
  // lands here. The fallback declarations make unsupported call forms
  // type errors; under @types/node the real (much wider) signatures
  // typecheck — options objects, omitted encodings, Buffer data — so the
  // supported form is fenced here per site. Members with no lowering at
  // all (fs.watch, os.cpus, ...) fence with the module-qualified name.
  if (named !== null) {
    refuseWrittenBuiltin(lowerer, expr, named);
    if (named.text === "Array" && lowerer.isStdlibGlobal(named, "Array")) {
      return lowerArrayConstructor(lowerer, expr, expr.arguments.nodes);
    }
    // A call through a compile-time util.promisify projection. execFile
    // keeps its custom result helper; ordinary builtins route through
    // their existing promise-module lowering.
    {
      const sym = lowerer.resolveValueSymbol(named);
      const projection = sym ? lowerer.staticCallables.get(sym) : undefined;
      if (projection?.kind === "promisified-exec-file") {
        return lowerer.lowerExecFileAsyncCall(expr, loc);
      }
      if (projection?.kind === "promisified-exec") {
        return lowerer.lowerExecFileAsyncCall(expr, loc, true);
      }
      if (projection?.kind === "promisified-zlib") {
        return lowerPromisifiedZlibCall(lowerer, expr, projection.member, loc);
      }
      if (projection?.kind === "promisified-crypto") {
        return lowerPromisifiedCryptoCall(lowerer, expr, projection.member, loc);
      }
      if (projection?.kind === "promisified-dns") {
        return lowerPromisifiedDnsCall(lowerer, expr, projection.member, loc);
      }
      if (projection?.kind === "promisified-builtin") {
        return lowerBuiltinCall(
          lowerer,
          expr,
          { module: projection.module, member: projection.member },
          loc,
        );
      }
      if (projection?.kind === "builtin-function") {
        return lowerBuiltinCall(
          lowerer,
          expr,
          { module: projection.module, member: projection.member },
          loc,
        );
      }
      // A call through an immutable alias of an http/https client
      // function (`const httpsRequest = https.request`).
      if (projection?.kind === "client-function") {
        return lowerHttpClientFnRefCall(
          lowerer,
          expr,
          { module: projection.module, member: projection.member },
          loc,
        );
      }
      // A call through a `const requestFn = tls ? https.request :
      // http.request` binding (the client-function ternary): the http
      // client lowering with the RUNTIME-secure dial.
      const rf = sym ? httpClientFnBindingOf(lowerer, sym) : undefined;
      if (rf) return lowerHttpClientFnCall(lowerer, expr, rf, loc);
    }
    if (threadsImportOf(lowerer.program, named) === "publish") {
      // @scriptc/threads publish(value): the same value, its graph made
      // immortal and immutable (backend/llvm/publish.ts).
      if (expr.arguments.nodes.length !== 1 || ts.isSpreadElement(expr.arguments.nodes[0]!))
        lowerer.noLowering(`publish with ${expr.arguments.nodes.length} arguments`, expr);
      const value = lowerer.lowerExpr(expr.arguments.nodes[0]!);
      return { kind: "intrinsic", name: "threads.publish", args: [value], type: value.type, loc };
    }
    const bi = lowerer.builtinImportOf(named);
    if (bi) return lowerBuiltinCall(lowerer, expr, bi, loc);
    // A call through an alias of an http/https client function whose
    // declaration is another module's (`import { request } from "./net"`).
    {
      const ref = httpClientFnRefOf(lowerer, named);
      if (ref) return lowerHttpClientFnRefCall(lowerer, expr, ref, loc);
    }
    // A constant bound to an assert method (`const ok = assert.ok`) called
    // directly is that assertion, with the message Node quotes the call for.
    {
      const alias = assertFunctionAliasOf(lowerer, named);
      const served = alias ? lowerer.lowerAssertModuleCall(expr, alias, loc) : null;
      if (served) return served;
    }
    // The assert module binding called DIRECTLY (`assert(x)` — a default
    // import or the CJS `const assert = require("assert")`): Node's
    // module object IS assert.ok; namespace-import bindings fence inside
    // (ES namespace objects are not callable in Node).
    {
      const direct = lowerer.lowerAssertDirectCall(expr, loc);
      if (direct) return direct;
    }
    // The node:test module binding called DIRECTLY (`test(...)` — a
    // default import or the CJS `const test = require('node:test')`):
    // Node's module object IS the test function.
    {
      const direct = lowerer.lowerTestDirectCall(expr, loc);
      if (direct) return direct;
    }
    // `Symbol(desc?)` — the global Symbol factory (provenance like
    // parseInt: a user function shadowing the name has a different,
    // non-stdlib symbol). A fresh runtime-unique identity per call;
    // the optional description must be a string (Node ToStrings other
    // values — no static lowering, fenced with the honest hint).
    // `new Symbol()` throws in Node and is a checker error — the
    // generic new fence keeps it.
    if (
      named.text === "Symbol" &&
      lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
    ) {
      if (expr.arguments.nodes.length > 1) {
        lowerer.noLowering(`Symbol with ${expr.arguments.nodes.length} arguments`, expr);
      }
      const argNode = expr.arguments.nodes[0];
      // A literal `undefined` argument IS the no-description form
      // (Symbol(undefined).description is undefined, like Symbol()).
      if (!argNode || (ts.isIdentifier(argNode) && argNode.text === "undefined")) {
        return { kind: "libCall", fn: "sym.newAnon", args: [], type: SYMBOL_T, loc };
      }
      let desc = lowerer.lowerExpr(argNode);
      // A number or boolean description is its ToString.
      if (desc.type.kind === "f64" || desc.type.kind === "bool")
        desc = lowerer.ensureString(desc, argNode);
      if (desc.type.kind !== "string") {
        lowerer.noLowering(
          `Symbol with a '${lowerer.fmt(desc.type)}' description`,
          argNode,
          "only string descriptions lower (Node would ToString the value — convert it explicitly)",
        );
      }
      return { kind: "libCall", fn: "sym.new", args: [desc], type: SYMBOL_T, loc };
    }
    // STATIC parseInt/parseFloat/isNaN/isFinite (num.parseInt /
    // num.parseFloat / num.isNaN / number.isFinite — scr_string.c,
    // scr_lib.c; ECMA-exact, Node is the oracle). Declaration provenance
    // excludes shadowed names. parseInt's omitted radix completes
    // to 0 — the spec's "undefined" (base 10 with the 0x hex escape);
    // parseFloat lowers the STRING form only (Node would ToString other
    // values — no static story); isNaN/isFinite apply the global's
    // ToNumber to any argument, then test like Number.isNaN /
    // Number.isFinite.
    if (
      (named.text === "parseInt" ||
        named.text === "isNaN" ||
        named.text === "parseFloat" ||
        named.text === "isFinite") &&
      lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
    ) {
      const parsed = lowerStaticNumberGlobal(lowerer, named.text, expr, expr.arguments.nodes, loc);
      if (parsed !== null) return parsed;
    }
    // STATIC encodeURIComponent/encodeURI/decodeURIComponent
    // (str.encodeUriComponent / str.encodeUri / str.decodeUriComponent —
    // scr_string.c; ECMA-exact over the runtime's UTF-8 strings, Node
    // is the oracle). Provenance like parseInt: a user function
    // shadowing the name has a different, non-stdlib symbol. The
    // ENCODERS accept string | number | boolean — the spec ToStrings
    // first, which ensureString reproduces exactly for these types;
    // they THROW the spec's URIError on an unpaired surrogate. decode
    // THROWS the spec's URIError ("URI malformed") catchably and keeps
    // the string-only argument rule.
    if (
      (named.text === "encodeURIComponent" ||
        named.text === "encodeURI" ||
        named.text === "decodeURI" ||
        named.text === "decodeURIComponent") &&
      lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
    ) {
      const name = named.text;
      if (expr.arguments.nodes.length !== 1) {
        lowerer.noLowering(
          `${name} with ${expr.arguments.nodes.length} argument${expr.arguments.nodes.length === 1 ? "" : "s"}`,
          expr,
        );
      }
      const loc = locOf(expr);
      const argNode = expr.arguments.nodes[0]!;
      if (name === "decodeURIComponent" || name === "decodeURI") {
        const d = optionalCallValue(lowerer, argNode) ?? lowerer.lowerExpr(argNode);
        const s = lowerer.ensureString(d, argNode);
        return {
          kind: "libCall",
          fn: name === "decodeURI" ? "str.decodeUri" : "str.decodeUriComponent",
          args: [s],
          type: STRING,
          loc,
        };
      }
      const value = optionalCallValue(lowerer, argNode) ?? lowerer.lowerExpr(argNode);
      const s = lowerer.ensureString(value, argNode);
      return {
        kind: "libCall",
        fn: name === "encodeURIComponent" ? "str.encodeUriComponent" : "str.encodeUri",
        args: [s],
        type: STRING,
        loc,
      };
    }
    // STATIC atob/btoa (str.atob / str.btoa — scr_string.c; WHATWG
    // forgiving-base64, Node is the oracle). The argument crosses as a
    // dyn value: WebIDL ToString runs in the runtime over the dyn kind
    // (Node's atob(null) decodes "null"), a malformed input throws the
    // catchable DOMException InvalidCharacterError, and the
    // zero-argument call throws Node's TypeError [ERR_MISSING_ARGS].
    // Provenance like parseInt: a shadowing user function has a
    // different, non-stdlib symbol.
    if (
      (named.text === "atob" || named.text === "btoa") &&
      lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(named) ?? undefined)
    ) {
      return lowerBase64Call(lowerer, expr, named.text, loc);
    }

    // global function executes — callFn(globalGet(name)) — and the
    // result exits to the declared static type. A user function
    // shadowing the name has a different, non-stdlib symbol.
    const islFn = lowerer.stdlibGlobalFnOf(named);
    if (islFn && expr.arguments.nodes.length !== islFn.args.length) {
      const name = named.text;
      lowerer.noLowering(
        `${name} with ${expr.arguments.nodes.length} argument${expr.arguments.nodes.length === 1 ? "" : "s"}`,
        expr,
      );
    }
    if (islFn && expr.arguments.nodes.length === islFn.args.length) {
      // The static forms above already took the exactly-typed argument
      // (a string for parseFloat): name the argument type that refused
      // the call, so the message states the condition rather than
      // reading as if the global itself were unsupported.
      const argText = loweredArgumentText(lowerer, expr.arguments.nodes[0]!);
      lowerer.refuseUnsupportedApi(
        `'${named.text}' with a '${argText}' argument`,
        expr,
        "only a string argument compiles statically: convert the argument explicitly first (for example String(x), or narrow the union)",
      );
    }
  }

  // A TYPE-GUARD call on a catch binding (`isErrnoException(err)` —
  // `(x: unknown) => x is T` with a single-return body): the caught
  // snapshot cannot cross a call boundary (KEEP NARROW), so the
  // predicate's return expression inlines HERE with the parameter bound
  // to the caught local — every caught lowering (instanceof, `in`,
  // typeof tests) applies inside it, tsc's call-site narrowing types
  // the guarded branch, and a body construct with no caught lowering
  // fences per site at its own location.
  if (ts.isIdentifier(expr.expression) && expr.arguments.nodes.length === 1) {
    const caughtArg = lowerer.caughtLocalOf(expr.arguments.nodes[0]!);
    if (caughtArg) {
      const inlined = lowerCaughtPredicateCall(lowerer, expr, caughtArg);
      if (inlined) return inlined;
    }
  }

  // A MIXIN call in value position (`const Thing1 = Tagged(Derived)`,
  // an argument, a log): the value is the per-call-site instantiation's
  // immortal class object — everything downstream (construction,
  // statics, extends, instanceof, identity) rides the classval
  // machinery unchanged (lower-mixins.ts). Non-mixin callees fall
  // through untouched; a recognized mixin with an unsupported argument
  // or position fences by name inside.
  if (ts.isIdentifier(expr.expression)) {
    const mixinInfo = lowerer.mixinCallClassInfoOf(expr);
    if (mixinInfo) {
      const value = lowerer.classValueRef(mixinInfo, expr);
      // A statics-bearing instantiation in a conditional's arm defines its
      // statics where the arm evaluates: only on the path that selects it.
      if (!mixinInfo.mixinInstance?.staticsInArm) return value;
      return {
        kind: "seqExpr",
        stmts: withClassInitFlag(lowerer, mixinInfo, lowerer.lowerStaticFieldInits(mixinInfo)),
        result: value,
        type: value.type,
        loc,
      };
    }
  }

  // Direct call of a top-level declared function: the fast path (no
  // closure object, plain C call). Generic functions route through
  // monomorphization (the call targets a per-instantiation instance).
  if (ts.isIdentifier(expr.expression) && !lowerer.isSelfReference(expr.expression)) {
    // A JS spread argument the compile-time completion cannot take (a
    // fixed position, a dynamic rest slot) sends the call down the
    // VALUE path — the runtime-arity lane (lowerSpreadArgsCall) boxes
    // the declaration's value and applies through a runtime-built
    // argument list. Typed .ts spreads keep completeArgs' rest packing.
    const jsSpreadArgs =
      expr.arguments.nodes.some((a) => ts.isSpreadElement(a)) &&
      isJsSourceFile(ts.getSourceFileOfNode(expr));
    if (lowerer.isTopLevelFnSymbol(expr.expression) && !lowerer.peekLocal(expr.expression)) {
      // `import g = N.f; g()` — the alias's own source-order guards
      // (a no-op for every non-import= binding).
      fenceEarlyAliasUse(lowerer, expr.expression, expr);
      const generic = lowerer.genericFnOf(expr.expression);
      // An implicit-any JS function spread-forwarded into: per-site
      // monomorphization has no slot for a runtime-length argument
      // list — the value path's boxed thunk delivers JS arity instead.
      if (generic && !(jsSpreadArgs && generic.implicitParams))
        return lowerer.lowerGenericCall(expr, generic);
      const sig = generic ? null : lowerer.fnSigOf(expr.expression);
      if (
        sig &&
        !(jsSpreadArgs && spreadNeedsRuntimeArity(lowerer, sig.params, expr.arguments.nodes))
      ) {
        const layout = structuralCallInstance(lowerer, expr, sig);
        if (layout) {
          return reconcileOverloadReturn(lowerer, expr, {
            kind: "call",
            callee: layout.name,
            args: lowerer.completeArgs(expr.arguments.nodes, layout.params, loc, expr),
            type: layout.returnType,
            loc,
          });
        }
        lowerer.noteEdge(sig.name);
        const calleeSymbol = lowerer.resolveValueSymbol(expr.expression);
        const calleeDecl = calleeSymbol?.valueDeclaration;
        if (calleeDecl && ts.isFunctionDeclaration(calleeDecl))
          refuseWrittenParamCopy(lowerer, expr, calleeDecl, sig);
        const declaration = calleeDecl;
        // A bare call supplies undefined as this, even inside a callback
        // currently carrying a receiver. The value-call ABI saves and
        // restores that ambient receiver around the function invocation.
        if (
          declaration &&
          ts.isFunctionDeclaration(declaration) &&
          declaration.parameters.nodes.some(isThisParameter)
        ) {
          const args = lowerer.completeArgs(expr.arguments.nodes, sig.params, loc, expr);
          const callee = lowerer.lowerExpr(expr.expression);
          return reconcileOverloadReturn(lowerer, expr, {
            kind: "callValue",
            callee,
            args,
            type: sig.returnType,
            loc,
          });
        }
        // The direct call names its callee statically, so surplus effects a
        // parameterless callee has no argument slot for run between the
        // (empty) argument list and the invocation.
        const { args, trailing } = completeCallArgs(
          lowerer,
          expr.arguments.nodes,
          sig.params,
          loc,
          expr,
        );
        return withTrailingEffects(
          reconcileOverloadReturn(lowerer, expr, {
            kind: "call",
            callee: sig.name,
            args,
            type: sig.returnType,
            loc,
          }),
          trailing,
        );
      }
      // An ambient `declare function` nothing defines: Node evaluates
      // the callee first and throws ReferenceError before any argument
      // runs — undefRead reproduces it exactly (the ambient-namespace
      // callee stance; arguments never lower, Node never evaluates
      // them). The result type is what the use site sees; a VOID,
      // unmappable, or unregistered-class result takes the F64 dummy
      // (the read always throws first, so the dummy is never observed).
      if (ambientUndefinedFnSymbolOf(lowerer, expr.expression)) {
        const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
        const t =
          mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped)
            ? mapped
            : F64;
        return nsUndefRead(lowerer, expr.expression.text, expr, t);
      }
    }
    // Calls through a generic function value BINDING (`const f = <T>(x:
    // T) => x; f(1)`): the binding provably holds its initializer
    // forever (never-reassigned — bindingGenericFnInfoOf's fences), so
    // the call monomorphizes against it exactly like a generic function
    // declaration and the binding is never read. Symbol identity does
    // the discrimination — a shadowing local has its own symbol, and
    // registered bindings never declare locals or globals. Implicit-any
    // JS bindings spread-forwarded into skip to the value path (the
    // runtime-arity lane), like the declaration form above.
    {
      const generic = lowerer.genericFnOf(expr.expression);
      if (generic && !(jsSpreadArgs && generic.implicitParams))
        return lowerer.lowerGenericCall(expr, generic);
    }
  }
  // Expando member calls (`example.isFoo('test')` after `example.isFoo
  // = fn`): the member read goes through the closure's own-property table
  // like any other member (lowering/callable-properties.ts); only the
  // source-order fence lives here (lower-expando.ts).
  if (
    (ts.isPropertyAccessExpression(expr.expression) ||
      ts.isElementAccessExpression(expr.expression)) &&
    !expr.expression.questionDotToken
  ) {
    fenceExpandoRead(lowerer, expr.expression);
  }
  // Namespace-qualified calls (`N.f(1)`, `A.B.g()`, calls through
  // import= alias chains): the member resolves like a bare identifier —
  // the direct path when a signature exists (generic instantiation
  // included), the ordinary call-through-value otherwise. Guarded by the
  // namespace source-order fences (lower-namespaces.ts).
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    ts.isIdentifier(expr.expression.name)
  ) {
    // A receiver that evaluates (`(await import("./m")).f(1)`) runs first,
    // for what it does (the import evaluates the module, once). The call
    // itself is the namespace member's call, with the same fences (an
    // export that reads `this` stays refused: the call has no module
    // object to pass) and the same direct paths.
    const receiverEvaluates = nsReceiverEvaluates(expr.expression.expression);
    const nsMember = nsMemberIdentOf(lowerer, expr.expression, receiverEvaluates);
    if (nsMember) {
      if (!receiverEvaluates)
        return lowerNsMemberCall(lowerer, expr, expr.expression, nsMember, loc, false);
      const receiver = lowerer.lowerExpr(expr.expression.expression);
      const call = lowerNsMemberCall(lowerer, expr, expr.expression, nsMember, loc, true);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
        result: call,
        type: call.type,
        loc,
      };
    }
    // An AMBIENT namespace callee (`M.f()` where only `declare
    // namespace M` exists): Node evaluates the callee first and throws
    // ReferenceError before any argument runs — undefRead reproduces it
    // exactly (arguments never lower; Node never evaluates them).
    const ambientRoot = ambientNsRootOf(lowerer, expr.expression.expression);
    if (ambientRoot !== null) {
      // The result type is what the use site sees; a VOID, unmappable,
      // or unregistered-class result takes the F64 dummy (the read
      // always throws first, so the dummy is never observed — tsc keeps
      // void results out of value positions).
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
      const t =
        mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped)
          ? mapped
          : F64;
      return nsUndefRead(lowerer, ambientRoot.text, expr, t);
    }
  }
  // CommonJS namespace member calls (`lib.double(5)` where lib is
  // `const lib = require("./lib.js")`): the export table is alias
  // plumbing, so the member call IS a call of the exporter's declaration
  // — the direct path when a signature exists (generic instantiation
  // included), the ordinary call-through-value otherwise (func-typed
  // export globals).
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    (lowerer.cjsLocalModuleBindingOf(expr.expression.expression) ||
      (ts.isIdentifier(expr.expression.name) &&
        lowerer.cjsWholeExportMemberOf(expr.expression.expression, expr.expression.name.text)))
  ) {
    // A binding whose dep is a class-expression WHOLE export
    // (`module.exports = class {…}`): `C.describe()` is a STATIC call
    // on that class — the static machinery answers before the member
    // delegation below resolves `describe` as a bare name (which no
    // binding form supports).
    const viaStatic = lowerStaticMethodCall(lowerer, expr, expr.expression);
    if (viaStatic) return viaStatic;
    const nameId = expr.expression.name;
    if (!ts.isIdentifier(nameId)) {
      lowerer.unsupported("SC1090", nameId, "private-named module members");
    }
    // A member the module's exports object does not carry is undefined;
    // Node evaluates the arguments and then throws its "is not a function"
    // TypeError (the checked-dynamic call's answer for a non-callable).
    {
      const recv = expr.expression.expression;
      const dep = ts.isIdentifier(recv)
        ? lowerer.cjsModuleBindingDepOf(recv)
        : lowerer.cjsModuleRefDepOf(recv);
      if (dep !== null && cjsModuleLacksExport(lowerer, dep, nameId.text, nameId)) {
        const callee: IrExpr = {
          kind: "dynFrom",
          value: cjsAbsentMemberValue(lowerer, expr.expression, nameId),
          type: DYN,
          loc,
        };
        const missing = lowerCheckedCallableValue(lowerer, expr, callee, loc);
        if (missing) return missing;
      }
    }
    // A conditional whole export answers below through a slot; the receiver
    // check comes first so that path cannot invoke a receiver-dependent
    // export with no `this`.
    refuseModuleMemberThis(lowerer, expr, nameId);
    // A module whose whole export is chosen at run time among static export
    // tables (react/index.js): the callee is that module's own slot, which
    // its executed branch filled (conditionalExportMemberCall).
    const conditional = conditionalExportMemberCall(
      lowerer,
      expr,
      expr.expression.expression,
      nameId.text,
      loc,
    );
    if (conditional) return conditional;
    const generic = lowerer.genericFnOf(nameId);
    if (generic) return lowerer.lowerGenericCall(expr, generic);
    const sig = lowerer.fnSigOf(nameId);
    if (sig) {
      lowerer.noteEdge(sig.name);
      const args = lowerer.completeArgs(expr.arguments.nodes, sig.params, loc, expr);
      return reconcileOverloadReturn(lowerer, expr, {
        kind: "call",
        callee: sig.name,
        args,
        type: sig.returnType,
        loc,
      });
    }
    const callee = lowerer.lowerExpr(nameId);
    const checked = lowerCheckedCallableValue(lowerer, expr, callee, loc);
    if (checked) return checked;
    if (callee.type.kind !== "func")
      lowerer.badType(expr.expression, lowerer.typeOf(expr.expression));
    const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
    return { kind: "callValue", callee, args, type: callee.type.ret, loc };
  }
  // `exports.f(x)` / `module.exports.f(x)` inside the module: a call of
  // the member's export global (cjs-exports-object.ts), the value every
  // `exports.f =` statement assigns.
  if (ts.isPropertyAccessExpression(expr.expression) && !expr.questionDotToken) {
    const g = cjsInFileExportGlobalOf(lowerer, expr.expression);
    // A member some path leaves unassigned has an undefined-armed slot (the
    // absent-member widening): the call still evaluates its arguments and
    // then throws Node's "is not a function" TypeError when the arm is
    // undefined, so it rides the checked-dynamic call.
    const absentCapable =
      g !== null &&
      g.type.kind === "union" &&
      lowerer.stripUndefinedArm(g.type).kind === "func" &&
      lowerer.dynConvertible(g.type);
    if (g && (g.type.kind === "func" || g.type.kind === "dyn" || absentCapable)) {
      const sf = ts.getSourceFileOfNode(expr);
      const member = expr.expression.name.text;
      // A function that reads `this` only for its sibling exports gets them
      // as its receiver (cjs-exports-receiver.ts).
      const receiver = cjsExportCallIgnoresThis(lowerer, sf, member)
        ? undefined
        : (lowerCjsExportsReceiver(lowerer, expr, sf, member) ?? null);
      const refusal = `calling '${ts.getTextOfNode(expr.expression)}' through the module's exports object when the function may read 'this' (Node binds it to the exports object, which compiles to a static table — call a local function instead)`;
      if (receiver === null) lowerer.unsupported("SC1090", expr, refusal);
      const slot: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc };
      const callee: IrExpr =
        g.type.kind === "func" || g.type.kind === "dyn"
          ? slot
          : { kind: "dynFrom", value: slot, type: DYN, loc };
      const checked = lowerCheckedCallableValue(lowerer, expr, callee, loc);
      if (checked) {
        if (receiver === undefined) return checked;
        // Spread arguments take a call form that carries no receiver.
        if (checked.kind !== "dynCall") lowerer.unsupported("SC1090", expr, refusal);
        return { ...checked, receiver };
      }
      if (callee.type.kind === "func") {
        const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
        return {
          kind: "callValue",
          callee,
          ...(receiver ? { receiver } : {}),
          args,
          type: callee.type.ret,
          loc,
        };
      }
    }
  }
  {
    const wrapped = withoutParenthesesTypeWrappers(expr.expression);
    if (
      wrapped !== expr.expression &&
      ts.isPropertyAccessExpression(wrapped) &&
      !wrapped.questionDotToken &&
      lowerer.stdlibGlobalMember(wrapped, "process") === "execve"
    ) {
      const viaProcess = lowerer.lowerProcessMethodCall(expr, wrapped);
      if (viaProcess) return viaProcess;
    }
  }
  if (ts.isPropertyAccessExpression(expr.expression)) {
    // A method call on the TAIL of an optional chain whose guard sits
    // behind an optional call (`getDate?.().getTime()`): JavaScript
    // short-circuits the WHOLE tail, so the chain lowering owns the call
    // before any receiver-typed dispatch below reads a member off the
    // short-circuit answer.
    {
      const chainTail = lowerChainTailMethodCall(lowerer, expr, expr.expression);
      if (chainTail) return chainTail;
    }
    const intrinsic =
      // Checked-dynamic stream slots dispatch per value (dyn-streams.ts).
      lowerDynStreamMemberCall(lowerer, expr, expr.expression) ??
      // A class member the program's JavaScript shadows on a typed handle
      // (`d.getTime = () => 42; d.getTime()`): the own property's call on
      // the handle's checked-dynamic box, before the typed method lowerings
      // below claim the name (handle-properties.ts).
      lowerHandleMemberCall(lowerer, expr, expr.expression) ??
      fenceNodeModuleMutationCall(lowerer, expr, expr.expression) ??
      // `f.apply(thisArg, args)` forwarding a fixed argument tuple (typed
      // `arguments`, a tuple rest parameter): a direct call.
      lowerForwardingApply(lowerer, expr, expr.expression) ??
      // Builtin namespace imports first (`fs.readFileSync(...)` where fs
      // is `import * as fs from "node:fs"`): the same tables and fences
      // as named builtin imports — before anything below tries to lower
      // the namespace object itself as a receiver.
      lowerer.lowerNamespaceBuiltinCall(expr, expr.expression) ??
      // Method calls on a static node:assert Assert instance.
      lowerAssertInstanceCall(lowerer, expr, expr.expression, locOf(expr)) ??
      // The node:perf_hooks spoke: performance.now() and its
      // .bind(performance) function value over the runtime's
      // process-start-anchored monotonic clock.
      lowerPerfHooksCall(lowerer, expr, expr.expression) ??
      lowerHistogramStatsMethodCall(lowerer, expr, expr.expression) ??
      lowerHistogramMethodCall(lowerer, expr, expr.expression) ??
      lowerRecordableHistogramMethodCall(lowerer, expr, expr.expression) ??
      lowerSlidingWindowMethodCall(lowerer, expr, expr.expression) ??
      // The composed crypto pattern (randomBytes(n).toString(enc))
      // — its receiver is a Buffer-typed CALL no other lowering claims.
      lowerer.lowerCryptoComposedCall(expr, expr.expression) ??
      lowerer.lowerProcessMethodCall(expr, expr.expression) ??
      lowerer.lowerJsonMethodCall(expr, expr.expression) ??
      // Reflect.apply of a builtin rest-parameter fn (fixtures.js's
      // fixturesPath idiom) — before the stdlib member fence claims it.
      lowerReflectCall(lowerer, expr, expr.expression) ??
      lowerBigIntStaticCall(lowerer, expr, expr.expression) ??
      lowerer.lowerNumberStaticCall(expr, expr.expression) ??
      lowerer.lowerDateCall(expr, expr.expression) ??
      // Intl.NumberFormat and Intl.DateTimeFormat: the call without `new`,
      // and `format` on a formatter (a checked-dynamic handle, so before
      // the dynamic receiver path).
      lowerIntlFormatterCall(lowerer, expr) ??
      lowerIntlFormatterMethodCall(lowerer, expr, expr.expression) ??
      lowerer.lowerTextCodecCall(expr, expr.expression) ??
      lowerer.lowerStringStaticCall(expr, expr.expression) ??
      lowerer.lowerStringLastIndexOfCall(expr, expr.expression) ??
      lowerer.lowerPromiseMethodCall(expr, expr.expression) ??
      // Homogeneous promise-tuple literals claim BEFORE the static path
      // (whose array bound would fence them); Promise.reject follows it
      // (the static path leaves resolve/reject for the member fence).
      lowerPromiseAllTupleCall(lowerer, expr, expr.expression) ??
      lowerer.lowerPromiseStaticCall(expr, expr.expression) ??
      lowerPromiseRejectCall(lowerer, expr, expr.expression) ??
      lowerRegexMethodCallWithOptionalArg(lowerer, expr, expr.expression) ??
      lowerUrlStaticCall(lowerer, expr, expr.expression) ??
      lowerer.lowerUrlMethodCall(expr, expr.expression) ??
      lowerer.lowerSearchParamsMethodCall(expr, expr.expression) ??
      lowerer.lowerStatsMethodCall(expr, expr.expression) ??
      lowerHashStreamCall(lowerer, expr, expr.expression) ??
      lowerCryptoHashMethodCall(lowerer, expr, expr.expression) ??
      lowerCipherMethodCall(lowerer, expr, expr.expression) ??
      lowerFileHandleMethodCall(lowerer, expr, expr.expression) ??
      lowerDirMethodCall(lowerer, expr, expr.expression) ??
      lowerMkdtempResultMethodCall(lowerer, expr, expr.expression) ??
      lowerChildPropertyCall(lowerer, expr, expr.expression) ??
      lowerer.lowerChildMethodCall(expr, expr.expression) ??
      // Piped child-output stream receivers — on/once("data" | "end").
      lowerChildStreamMethodCall(lowerer, expr, expr.expression) ??
      lowerChildWriterMethodCall(lowerer, expr, expr.expression) ??
      // First-class process-stream receivers — write(data).
      lowerProcStreamMethodCall(lowerer, expr, expr.expression) ??
      // FSWatcher receivers — close() (fs.watch's handle).
      lowerWatcherMethodCall(lowerer, expr, expr.expression) ??
      // Atomics.wait — the synchronous-sleep idiom (no threads exist,
      // so the compare-then-sleep lowering IS the spec's behavior).
      lowerer.lowerAtomicsCall(expr, expr.expression) ??
      // StringDecoder receivers — BEFORE the record method paths (the
      // decoder maps to its one-field pending record).
      lowerer.lowerStringDecoderMethodCall(expr, expr.expression) ??
      // Dirent receivers — same story: the type probes read the record's
      // hidden %dtype field.
      lowerDirentMethodCall(lowerer, expr, expr.expression) ??
      // readline Interface receivers — BEFORE the Timeout path (both
      // map to f64 handles; the checker symbol discriminates).
      lowerer.lowerReadlineMethodCall(expr, expr.expression) ??
      // diagnostics_channel Channel receivers — the same f64-handle
      // story (publish/subscribe/unsubscribe).
      lowerer.lowerDiagnosticsChannelMethodCall(expr, expr.expression) ??
      // AsyncLocalStorage receivers — run/getStore/exit/enterWith over
      // the f64 store handle.
      lowerer.lowerAsyncLocalStorageMethodCall(expr, expr.expression) ??
      // AsyncHook receivers — enable/disable over the checked-dynamic hook
      // value.
      lowerer.lowerAsyncHooksMethodCall(expr, expr.expression) ??
      // AsyncResource receivers — runInAsyncScope/bind/emitDestroy over
      // the f64 resource handle.
      lowerer.lowerAsyncResourceMethodCall(expr, expr.expression) ??
      // TracingChannel receivers — subscribe/unsubscribe/traceSync/
      // traceCallback over the f64 tracing handle.
      lowerer.lowerTracingChannelMethodCall(expr, expr.expression) ??
      lowerer.lowerServerMethodCall(expr, expr.expression) ??
      lowerer.lowerClusterMethodCall(expr, expr.expression) ??
      lowerer.lowerDgramMethodCall(expr, expr.expression) ??
      // node:test — skip/todo/only twins on named import bindings, the
      // TestContext surface (t.test/t.skip/t.diagnostic), t.assert.*.
      lowerer.lowerTestMethodCall(expr, expr.expression) ??
      lowerer.lowerTimeoutMethodCall(expr, expr.expression) ??
      lowerArrayPrototypeBorrowCall(lowerer, expr, expr.expression) ??
      lowerBytesPrototypeSetCall(lowerer, expr, expr.expression) ??
      lowerObjectOwnPrototypeCall(lowerer, expr, expr.expression) ??
      lowerObjectPrototypeCall(lowerer, expr, expr.expression) ??
      lowerStringPrototypeCall(lowerer, expr, expr.expression) ??
      lowerStringMethodCallWithOptionalArgs(lowerer, expr, expr.expression) ??
      // Typed-array/Buffer receivers and the Buffer statics — before the

      lowerer.lowerBytesMethodCall(expr, expr.expression) ??
      lowerBytesStaticCall(lowerer, expr, expr.expression) ??
      lowerBufferStaticCallWithNarrowedArg(lowerer, expr, expr.expression) ??
      // Readable.from — the stream classes' one static (before the
      // stdlib chokepoint claims the member).
      lowerStreamStaticCall(lowerer, expr, expr.expression) ??
      // Primitive toString calls, including numeric radices, use the

      lowerNumberToStringCall(lowerer, expr, expr.expression) ??
      // Union receivers whose every arm has a text — the ngrok
      // `(chunk: Buffer | string) => chunk.toString()` idiom.
      lowerUnionToStringCall(lowerer, expr, expr.expression) ??
      // Object.prototype's methods called by name on records: an own
      // callable entry, else the built-in with the record as receiver.
      lowerRecordInheritedCall(lowerer, expr, expr.expression) ??
      // Object.prototype.toString's default answer on records and
      // override-free program classes — "[object Object]", folded.
      lowerDefaultToStringCall(lowerer, expr, expr.expression) ??
      // The remaining primitive prototype statics — toExponential(),
      // both toFixed() forms, hasOwnProperty over literal keys.
      lowerPrimitiveProtoCall(
        lowerer,
        expr,
        expr.expression.expression,
        expr.expression.name.text,
        lowerer.checker.getSymbolAtLocation(expr.expression.name),
      ) ??
      // hasOwnProperty on a program class CONSTRUCTOR — own statics are
      // compile-time-known, so a literal key folds to a constant.
      lowerClassHasOwnPropertyCall(lowerer, expr, expr.expression) ??
      lowerObjectOwnMethodCall(lowerer, expr, expr.expression) ??
      // Object.prototype.isPrototypeOf on a statically typed receiver: one
      // identity walk of the argument's prototype chain in the runtime.
      lowerStaticIsPrototypeOfCall(lowerer, expr, expr.expression) ??
      // Static Response.json(data, init?) builds a native Response.
      lowerResponseStaticJson(lowerer, expr) ??
      lowerResponseStaticError(lowerer, expr) ??
      lowerResponseStaticRedirect(lowerer, expr) ??
      // Refuse Response constructor operations before generic-call
      // fallbacks can report an unrelated SC1090 diagnostic.
      lowerer.fenceUnsupportedFetchConstructorMember(expr.expression) ??
      // Static fetch responses are checked-dynamic handles, but the
      // adopted undici declaration exposes a wider API than that handle.
      // Refuse unsupported members before generic checked-value dispatch.
      lowerer.fenceStaticResponseMember(expr.expression, "call") ??
      lowerer.fenceStaticHeadersMember(expr.expression, "call") ??
      lowerer.fenceStaticReadableStreamMember(expr.expression, "call") ??
      lowerDisposableStackUseCall(lowerer, expr, expr.expression) ??
      lowerer.lowerStdlibMethodCall(expr, expr.expression) ??
      // crypto.getRandomValues / randomUUID on the WebCrypto global
      // (untyped in fallback builds, so before the dyn receiver path) or
      // webcrypto.
      lowerWebCryptoMethodCall(lowerer, expr, expr.expression) ??
      // A helper call on a JavaScript binding reassigned with a helper
      // stage (`let it = g(); it = it.filter(...)`): the binding holds the
      // checked value, and the dyn receiver path would read `filter` as
      // Array.prototype's. Before it, so the runtime's helper answers.
      lowerWidenedIteratorHelperCall(lowerer, expr) ??
      // Dyn receivers (JSON.parse-derived `unknown`/`any` values) —

      lowerDynReceiverMethodCall(lowerer, expr, expr.expression) ??
      // Narrowing filters (inferred predicates, filter(Boolean)) claim
      // their calls before the generic array HOF path types the result
      // by the receiver's own element.
      lowerer.lowerFilterNarrowCall(expr, expr.expression) ??
      lowerArrayIsArrayCall(lowerer, expr, expr.expression) ??
      lowerErrorIsErrorCall(lowerer, expr, expr.expression) ??
      lowerErrorCaptureStackTraceCall(lowerer, expr, expr.expression) ??
      lowerBigIntMethodCall(lowerer, expr, expr.expression) ??
      lowerSymbolStaticCall(lowerer, expr, expr.expression) ??
      lowerSymbolMethodCall(lowerer, expr, expr.expression) ??
      lowerRegExpStaticCall(lowerer, expr, expr.expression) ??
      lowerGroupByStaticCall(lowerer, expr, expr.expression) ??
      // Iterator-helper chains rooted at arr.values() — before the
      // array method paths (the terminal names collide with array
      // methods, but only iterator-typed receivers reach this).
      lowerIteratorHelperCall(lowerer, expr, expr.expression) ??
      // Helper calls on generators and other iterator objects.
      lowerGeneratorHelperCall(lowerer, expr, expr.expression) ??
      lowerIteratorStaticFence(lowerer, expr, expr.expression) ??
      lowerObjectStaticCall(lowerer, expr, expr.expression) ??
      lowerObjectFromEntriesCall(lowerer, expr, expr.expression) ??
      lowerArrayClassStaticCall(lowerer, expr, expr.expression) ??
      lowerArrayFromCall(lowerer, expr, expr.expression) ??
      lowerArrayFromAsyncCall(lowerer, expr, expr.expression) ??
      lowerArrayOfCall(lowerer, expr, expr.expression) ??
      lowerer.lowerArrayMethodCall(expr, expr.expression) ??
      // Tuple reads preserve the receiver through argument evaluation;
      // callbacks read each position when visited.
      lowerTupleReadMethodCall(lowerer, expr, expr.expression) ??
      lowerGenMethodCall(lowerer, expr, expr.expression) ??
      lowerer.lowerMapMethodCall(expr, expr.expression) ??
      lowerer.lowerSetMethodCall(expr, expr.expression) ??
      // Static method calls — on the class name directly (`C.make()`)
      // or through a class VALUE (devirtualized; shadowing fences).
      lowerStaticMethodCall(lowerer, expr, expr.expression) ??
      lowerer.lowerObjectMethodCall(expr, expr.expression) ??
      lowerer.lowerRecordFieldCall(expr, expr.expression) ??
      // Object-literal GENERIC methods (excluded from record shapes) —
      // monomorphized against the defining literal's declaration.
      lowerObjLitGenericMethodCall(lowerer, expr, expr.expression);
    if (intrinsic) return intrinsic;
    {
      const boxed = lowerDynReceiverMethodCall(lowerer, expr, expr.expression, true);
      if (boxed) return boxed;
    }
    if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const staticField = lowerStaticFieldRead(lowerer, expr.expression);
      if (staticField?.type.kind === "dyn" && !expr.arguments.nodes.some(ts.isSpreadElement)) {
        return {
          kind: "dynCall",
          callee: staticField,
          receiver: lowerer.lowerExprExpecting(expr.expression.expression, DYN),
          calleeName: v8CalleeText(expr.expression),
          args: expr.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
          type: DYN,
          loc: locOf(expr),
        };
      }
    }
    const accessorTarget = lowerer.fieldTarget(expr.expression);
    if (accessorTarget?.container === "accessor") {
      let callee = lowerer.fieldGetExpr(accessorTarget, locOf(expr.expression), expr.expression);
      // A getter returning a callable class instance (chalk's
      // `chalk.red("x")`): call through its `%call` field.
      if (callee.type.kind === "object") {
        const direct = callableInstanceStringCall(lowerer, expr, callee, locOf(expr));
        if (direct) return direct;
        callee = lowerer.hybridCallUnwrap(callee);
        if (callee.type.kind === "func")
          return lowerCallThroughValue(lowerer, expr, callee, locOf(expr));
      }
      if (callee.type.kind === "func") {
        const args = completeFuncValueArgs(lowerer, expr, callee.type, locOf(expr));
        return { kind: "callValue", callee, args, type: callee.type.ret, loc: locOf(expr) };
      }
      if (
        callee.type.kind === "dyn" &&
        !expr.arguments.nodes.some((arg) => ts.isSpreadElement(arg))
      ) {
        const args = expr.arguments.nodes.map((arg) => islandArgument(lowerer, arg));
        return {
          kind: "dynCall",
          callee,
          calleeName: v8CalleeText(expr.expression),
          args,
          type: DYN,
          loc: locOf(expr),
        };
      }
    }
    // A class field holding a function-with-properties hybrid
    // (`this.throttledLog = throttle(...)`): the stored record is callable
    // through its `%call` slot.
    {
      const field = lowerer.fieldTarget(expr.expression);
      if (field !== null && field.container !== "accessor") {
        const value = lowerer.fieldGetExpr(field, locOf(expr.expression), expr.expression);
        const closure = callableHybridClosure(lowerer, value);
        if (closure !== null) return lowerCallThroughValue(lowerer, expr, closure, locOf(expr));
        if (
          value.type.kind === "func" ||
          value.type.kind === "dyn" ||
          (value.type.kind === "union" &&
            (lowerer.unions.get(value.type.unionId)?.arms ?? []).some((arm) => arm.kind === "func"))
        ) {
          return lowerCallThroughValue(lowerer, expr, value, locOf(expr));
        }
      }
    }
    // A method call rooted at an initializer-less ambient `declare
    // const/var` whose declared type has no mapping: Node throws the
    // catchable ReferenceError at the ROOT read before the member, the
    // arguments, or the call — the whole call lowers to that throw,
    // typed by the use site (or its context; never observed).
    {
      const ambientRoot = ambientUndefVarRootOf(lowerer, expr.expression);
      if (ambientRoot !== null) {
        const t = ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr);
        if (t) return nsUndefRead(lowerer, ambientRoot.text, expr, t);
      }
    }
    {
      const childCall = lowerChildPropertyCall(lowerer, expr, expr.expression, true);
      if (childCall) return childCall;
    }
    {
      const tableCall = lowerCallableMemberCall(lowerer, expr);
      if (tableCall) return tableCall;
    }
    // `Error.prepareStackTrace(...)`: the member is program state (a
    // checked-dynamic value, see fieldTarget), and a call is the call of
    // whatever the program stored there — the default value's call throws
    // its named refusal.
    {
      const target =
        ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken
          ? lowerer.fieldTarget(expr.expression)
          : null;
      if (
        target !== null &&
        target.container === "errorPrepareStackTrace" &&
        !expr.arguments.nodes.some((arg) => ts.isSpreadElement(arg))
      ) {
        const callee = lowerer.fieldGetExpr(target, locOf(expr.expression), expr.expression);
        const args = expr.arguments.nodes.map((arg) => islandArgument(lowerer, arg));
        return {
          kind: "dynCall",
          callee,
          calleeName: v8CalleeText(expr.expression),
          args,
          type: DYN,
          loc: locOf(expr),
        };
      }
    }
    // A search call on a union the value holds as a string or an array
    // (`string | string[]` headers): each arm runs its own method, chosen
    // by the arm tag (union-receiver-methods.ts). Before the lib fence,
    // which has no union form of the member.
    {
      const unionSearch = lowerUnionSearchMethodCall(lowerer, expr, expr.expression);
      if (unionSearch) return unionSearch;
    }
    // A mutating array method on a union of an array and a unit before the
    // lib fence, which has no union form of the member.
    {
      const unionMutation = lowerUnionArrayMutationCall(lowerer, expr, expr.expression);
      if (unionMutation) return unionMutation;
    }
    // A method call on a union of object/record arms before the lib fence,
    // which has no union form of the member: JavaScript reads the member off
    // the value, so the call dispatches on the arm the value holds.
    {
      const unionCall = lowerUnionReceiverMethodCall(lowerer, expr, expr.expression);
      if (unionCall) return unionCall;
    }
    // The lib fence's METHOD-CALL chokepoint: a stdlib-declared member
    // that every lowering above declined — an unlowered member
    // (m.keys(), p.then(f), Object.keys(o)) or an unlowered call FORM of
    // a lowered one (Math.min with three arguments, s.padStart(8),
    // x.toFixed()).
    lowerer.stdlibMemberFence(expr.expression);
    // The npm METHOD-CALL chokepoint: a call on a package-typed receiver
    // in a static build — attributed to the package. A name the JavaScript
    // module does not export, called through its namespace object, is not a
    // package value: the callee is undefined and Node's TypeError names it
    // (the dyn call below).
    if (
      !(
        ts.isPropertyAccessExpression(expr.expression) &&
        missingNamespaceMemberValue(lowerer, expr.expression) !== null
      )
    )
      lowerer.npmMemberFence(expr.expression);
    // The chalk shape: a FUNCTION carrying properties
    // (`Object.assign(identity, { bold })`, typed `F & { bold: F }`) —
    // a callable-record hybrid this representation doesn't model yet.
    // Name the shape and the working split instead of the generic
    // method fence.
    {
      const recvT = lowerer.typeOf(expr.expression.expression);
      if (recvT.isIntersectionType() && lowerer.checker.getCallSignatures(recvT).length > 0) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `calls through function-with-properties values ('${ts.getTextOfNode(expr.expression.expression)}' is callable AND carries members — the chalk shape; no hybrid representation exists yet: export the base and the property as separate functions)`,
        );
      }
    }
    // A GENERIC method no lowering above claimed — an ambient `declare
    // class`, an interface-typed receiver, a class whose collection
    // fenced: monomorphization needs a declaration WITH A BODY resolved
    // statically, and this receiver offers none. Name the shape instead
    // of the generic method fence.
    {
      const propSym = lowerer.checker.getPropertyOfType(
        lowerer.typeOf(expr.expression.expression),
        expr.expression.name.text,
      );
      if (
        propSym &&
        isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(propSym), lowerer.checker)
      ) {
        {
          const dynamic = lowerDynamicGenericMemberCall(
            lowerer,
            expr,
            expr.expression,
            expr.expression.name.text,
          );
          if (dynamic !== null) return dynamic;
        }
        lowerer.unsupported(
          "SC1090",
          expr,
          `calls of the generic method '${expr.expression.name.text}' through this receiver (no compiled declaration with a body resolves statically here — ambient 'declare class' and interface-only methods are signature-only, and only class, static, and object-literal generic methods with bodies monomorphize)`,
        );
      }
    }
    {
      const optionalCall = lowerOptionalMemberCall(lowerer, expr, expr.expression);
      if (optionalCall) return optionalCall;
    }
    {
      const presentCall = lowerPresentArmReceiverMethodCall(lowerer, expr, expr.expression);
      if (presentCall) return presentCall;
    }
    {
      const chainedField = lowerChainedRecordFieldCall(lowerer, expr);
      if (chainedField !== null) return chainedField;
    }
    lowerer.unsupported("SC1090", expr, `method calls like '${ts.getTextOfNode(expr.expression)}'`);
  }

  // `s[Symbol.iterator]()` on a string: the string iterator as a value.
  if (
    ts.isElementAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    !expr.questionDotToken &&
    expr.arguments.nodes.length === 0
  ) {
    const iterator = lowerStringIteratorCall(lowerer, expr, expr.expression);
    if (iterator) return iterator;
    const spIterator = lowerSearchParamsIteratorElementCall(lowerer, expr, expr.expression);
    if (spIterator) return spIterator;
  }

  // The element spelling of an unsupported native Web method must fence
  // before lowering the callee into a checked-dynamic keyed read.
  if (ts.isElementAccessExpression(expr.expression)) {
    const timerHandle = lowerTimerElementCall(lowerer, expr, expr.expression);
    if (timerHandle) return timerHandle;
    const datePrimitive = lowerDateToPrimitiveCall(lowerer, expr, expr.expression);
    if (datePrimitive) return datePrimitive;
    const timersDispose = lowerMockTimersElementCall(lowerer, expr, expr.expression);
    if (timersDispose) return timersDispose;
    const symbolMethod = lowerClassSymbolMethodCall(lowerer, expr);
    if (symbolMethod) return symbolMethod;
    const childDispose = lowerChildDisposeCall(lowerer, expr);
    if (childDispose) return childDispose;
    const readlineDispose = lowerReadlineDisposeCall(lowerer, expr);
    if (readlineDispose) return readlineDispose;
    const dirDispose = lowerDirDisposeCall(lowerer, expr);
    if (dirDispose) return dirDispose;
    const fileHandleDispose = lowerFileHandleDisposeCall(lowerer, expr);
    if (fileHandleDispose) return fileHandleDispose;
    const mkdtempDispose = lowerMkdtempResultDisposeCall(lowerer, expr);
    if (mkdtempDispose) return mkdtempDispose;
    const streamDispose = lowerStreamAsyncDisposeCall(lowerer, expr);
    if (streamDispose) return streamDispose;
    const netServerDispose = lowerNetServerAsyncDisposeCall(lowerer, expr);
    if (netServerDispose) return netServerDispose;
    const dgramDispose = lowerDgramDisposeCall(lowerer, expr);
    if (dgramDispose) return dgramDispose;
    lowerer.fenceUnsupportedFetchConstructorMember(expr.expression);
    lowerer.fenceStaticResponseMember(expr.expression, "call");
    lowerer.fenceStaticHeadersMember(expr.expression, "call");
    lowerer.fenceStaticReadableStreamMember(expr.expression, "call");
  }

  // Computed native members retain their original receiver and resolve
  // the function before argument effects, just like dotted calls.
  if (
    ts.isElementAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    !expr.questionDotToken &&
    !symbolFieldInfo(lowerer, expr.expression)
  ) {
    const access = expr.expression;
    const value = tryLowerExpression(lowerer, access.expression);
    if (value?.type.kind === "array" && !isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const callback = lowerArrayCallbackCall(lowerer, expr, access, value);
      if (callback) return callback;
    }

    if (
      value?.type.kind === "dyn" ||
      value?.type.kind === "generator" ||
      (value &&
        ["array", "bytes", "map", "set"].includes(value.type.kind) &&
        lowerer.dynConvertible(value.type)) ||
      (value?.type.kind === "string" &&
        !ts.isStringLiteralLike(access.argumentExpression) &&
        lowerer.dynConvertible(value.type)) ||
      (value?.type.kind === "object" && !lowerer.classes.get(value.type.className)?.def.runtime)
    ) {
      const local = lowerer.declareHiddenLocal("%computedReceiver", value.type);
      const reference: IrExpr = { kind: "varRef", localId: local.id, type: value.type, loc };
      const receiver = lowerer.coerceToExpected(reference, DYN);
      const raw = lowerer.lowerExpr(access.argumentExpression);
      const key =
        raw.type.kind === "string" ? raw : lowerer.coerceInto(access.argumentExpression, raw, DYN);
      const callee: IrExpr = { kind: "dynKeyGet", value: receiver, key, type: DYN, loc };
      const spread = expr.arguments.nodes.some(ts.isSpreadElement)
        ? lowerSpreadArgsCall(lowerer, expr, callee, loc)
        : null;
      if (spread && spread.kind !== "dynCall")
        lowerer.unsupported("SC1090", expr, "computed native method spread arguments");
      const result: IrExpr =
        spread !== null
          ? { ...spread, receiver }
          : {
              kind: "dynCall",
              callee,
              receiver,
              calleeName: v8CalleeText(access),
              args: expr.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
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
  }

  // The ELEMENT spelling of a primitive method call — `x['toString']()`,
  // `s['charAt'](0)`: JS resolves it exactly like the dot form, so the
  // literal-keyed shapes with a static lowering route there before the
  // callee-as-value path could fence on the member read.
  if (
    ts.isElementAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken &&
    !expr.questionDotToken &&
    (ts.isStringLiteralLike(expr.expression.argumentExpression) ||
      ts.isNumericLiteral(expr.expression.argumentExpression))
  ) {
    const memberName = ts.isNumericLiteral(expr.expression.argumentExpression)
      ? String(Number(expr.expression.argumentExpression.text))
      : expr.expression.argumentExpression.text;
    // `d["getTime"]()` over a typed handle whose member the program shadows:
    // the own property's call on the checked-dynamic box, before the typed
    // member lowering below claims the name (handle-properties.ts).
    const shadowed = lowerHandleMemberCall(lowerer, expr, expr.expression, memberName);
    if (shadowed) return shadowed;
    const receiverType = lowerer.mapTypeOf(lowerer.typeOf(expr.expression.expression));
    if (receiverType?.kind === "object") {
      const info = lowerer.classes.get(receiverType.className);
      const nearest = info ? lowerer.findMethodOn(info, memberName) : null;
      const virtual = info && nearest ? lowerer.overrideBelow(info, memberName) : false;
      // An abstract declaration has no prototype function, so a direct call
      // with nothing below the static class to implement it reaches the
      // nearest implementation above the abstract re-declaration, or reads
      // `undefined` and throws Node's TypeError (abstractMethodCall) when no
      // class in the chain implements it.
      const found =
        nearest?.sig.abstract === true && !virtual
          ? findImplementationOn(lowerer, nearest.declarer.base, memberName)
          : nearest;
      if (info && nearest && !found) {
        if (builtinSuppliesMethod(lowerer, nearest.declarer, memberName))
          refuseBuiltinBehindAbstract(lowerer, expr, memberName);
        return abstractMethodCall(
          lowerer,
          expr,
          expr.expression,
          nearest.sig.ret,
          lowerer.lowerExpr(expr.expression.expression),
          locOf(expr),
        );
      }
      if (info && found) {
        if (found.declarer.builtinError)
          return errorToStringCall(lowerer, lowerer.lowerExpr(expr.expression.expression));
        if (virtual) lowerer.noteVirtualEdge(info, memberName);
        else lowerer.noteEdge(`%${found.declarer.def.name}.${memberName}`);
        const receiver = lowerer.lowerExpr(expr.expression.expression);
        const args = lowerer.completeArgs(
          expr.arguments.nodes,
          found.sig.params,
          locOf(expr),
          expr,
        );
        const callArgs = [
          lowerer.upcastTo(receiver, virtual ? info.def.name : found.declarer.def.name),
          ...args,
        ];
        const loc = locOf(expr);
        if (virtual) {
          return reconcileOverloadReturn(lowerer, expr, {
            kind: "virtualCall",
            className: info.def.name,
            method: memberName,
            args: callArgs,
            type: found.sig.ret,
            loc,
          });
        }
        return reconcileOverloadReturn(lowerer, expr, {
          kind: "call",
          callee: `%${found.declarer.def.name}.${memberName}`,
          args: callArgs,
          type: found.sig.ret,
          loc,
        });
      }
    }
    // ts7's getSymbolAtLocation does not resolve element accesses; the
    // member symbol comes from the receiver's (apparent) type instead —
    // same provenance answer as the dot spelling's name symbol.
    const recvType = lowerer.typeOf(expr.expression.expression);
    const memberSym = lowerer.checker.getPropertyOfType(recvType, memberName);
    const prim = lowerPrimitiveProtoCall(
      lowerer,
      expr,
      expr.expression.expression,
      memberName,
      memberSym,
    );
    if (prim) return prim;
  }
  // `(c.m)()`, `c.m!()` and `(c.m as F)()`: parentheses, a non-null
  // assertion and a type assertion around a member callee leave the
  // reference to the member intact, so the method is called on `c`. Read as
  // a value it would run without its receiver.
  {
    const member = assertedMethodCallee(lowerer, expr);
    const methodCall =
      member === null
        ? null
        : (lowerDynReceiverMethodCall(lowerer, expr, member) ??
          lowerer.lowerObjectMethodCall(expr, member) ??
          lowerDynReceiverMethodCall(lowerer, expr, member, true) ??
          lowerUnionReceiverMethodCall(lowerer, expr, member));
    if (methodCall) return methodCall;
  }
  // A member of a record, a tuple or an array called through its value
  // (`x["f"]()`, `x[i]()`, `x.f!()`, `(x.f)()`): JavaScript passes `x` as
  // the receiver, and so does this call when the member can hold a function
  // that reads it (member-call-receivers.ts).
  {
    const holder = memberCallHolder(lowerer, expr);
    if (holder !== null)
      return withMemberCallReceiver(lowerer, expr, holder, (receiver) => {
        const result = lowerCalleeValueCall(lowerer, expr, loc);
        return receiver !== undefined &&
          (result.kind === "callValue" || result.kind === "dynCall") &&
          result.receiver === undefined
          ? { ...result, receiver }
          : result;
      });
  }
  return lowerCalleeValueCall(lowerer, expr, loc);
}

/** A call whose callee chooses between a function value and a library
 * function only its direct call lowers: `(options.resolve ??
 * loader.resolve)("pkg")`, or the same choice spelled `||`. JavaScript
 * evaluates the choice, then the arguments, and calls the chosen function
 * with an undefined `this`. The call is therefore the choice between two
 * calls: through the value when the left operand holds one, and the library
 * function's own direct call when it does not. The direct call passes a
 * receiver where the chosen value has none, so the library function must not
 * read `this` (isDirectOnlyResolveCallee names the ones that qualify).
 *
 * Null when the callee is not such a choice. A choice between two function
 * values keeps its one union value and the call through it, and the library
 * function read into a binding first keeps its refusal: only here is the
 * call's own argument list at hand for the direct call to lower. */
function lowerDirectOnlyChoiceCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (call.questionDotToken) return null;
  let choice: ts.Expression = call.expression;
  while (ts.isParenthesizedExpression(choice)) choice = choice.expression;
  if (!ts.isBinaryExpression(choice)) return null;
  const op = choice.operatorToken.kind;
  if (op !== ts.SyntaxKind.QuestionQuestionToken && op !== ts.SyntaxKind.BarBarToken) return null;
  let library: ts.Expression = choice.right;
  while (ts.isParenthesizedExpression(library)) library = library.expression;
  if (!isDirectOnlyResolveCallee(lowerer, library)) return null;
  // The left operand: one function value, or nothing. A function is truthy,
  // so `||` and `??` choose alike over these arms.
  const chosen = lowerer.lowerExpr(choice.left);
  if (chosen.type.kind !== "union") return null;
  const chosenT = chosen.type;
  const arms = lowerer.unions.get(chosenT.unionId)?.arms ?? [];
  const present = arms.filter((arm) => !isUnitType(arm));
  const fn = present[0];
  if (present.length !== 1 || fn === undefined || fn.kind !== "func" || arms.length === 1)
    return null;
  const type = lowerer.irTypeOf(call);
  return nullishBranches(
    lowerer,
    chosen,
    chosenT,
    arms,
    type,
    loc,
    () => lowerer.coerceInto(call, lowerRequireResolveCall(lowerer, call, library)!, type),
    (held) =>
      lowerer.coerceInto(
        call,
        lowerCallThroughValue(
          lowerer,
          call,
          {
            kind: "unionNarrow",
            unionId: chosenT.unionId,
            tag: arms.indexOf(fn),
            value: held,
            type: fn,
            loc,
          },
          loc,
        ),
        type,
      ),
  );
}

/** A callable class instance called with one string: its `%call1` method
 * when the class has one (the chalk shim's typed fast path), skipping the
 * variadic closure's checked-dynamic arguments. */
function callableInstanceStringCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  if (callee.type.kind !== "object" || expr.arguments.nodes.length !== 1) return null;
  const arg = expr.arguments.nodes[0]!;
  if (ts.isSpreadElement(arg)) return null;
  const info = lowerer.classes.get(callee.type.className);
  if (info === undefined || !info.fields.has("%call") || !lowerer.findMethodOn(info, "%call1"))
    return null;
  const value = lowerer.lowerExpr(arg);
  if (value.type.kind === "string")
    return lowerer.accessorCall(callee.type.className, "%call1", callee, [value], STRING, loc);
  // Any other argument (a number behind a cast): the variadic closure,
  // through the checked-dynamic call as lowerCallThroughValue would.
  const closure = lowerer.hybridCallUnwrap(callee);
  if (closure.type.kind !== "func") return null;
  return {
    kind: "dynCall",
    callee: { kind: "dynFrom", value: closure, type: DYN, loc },
    calleeName: ts.isIdentifier(expr.expression) ? expr.expression.text : "value",
    args: [lowerer.coerceToExpected(value, DYN)],
    type: DYN,
    loc,
  };
}

/** Refuses a copying conversion at a call through a value whose checker
 * signature keeps its own type parameters — the erased instance
 * lowerGenericFnValue / erasedGenericInstance produce. The call itself
 * needs no new rule: such a value's IR type is already the erased func
 * type, so the ordinary func-value lane completes its arguments into the
 * erased signature's `unknown` slots (records, arrays and collections box
 * as live capsules, primitives as themselves) and leaves the result dyn
 * for each use to convert, where a lie throws (dynCheck) instead of
 * answering a value the program never had. Keeping the lane unchanged is
 * what keeps every program that compiles today byte-identical. */
function refuseCopyingErasureInstanceCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  callee: IrExpr,
): void {
  if (callee.type.kind !== "func") return;
  const sigs = lowerer.checker.getCallSignatures(lowerer.typeOf(call.expression));
  if (!sigs.some((sig) => sig.getTypeParameters().length > 0)) return;
  refuseCopyingErasureBoundary(lowerer, call, callee.type);
}

/** Refuse an erased instantiation whose boundary conversion would COPY the
 * value instead of carrying it by reference.
 *
 * Almost every conversion across the erased boundary is exact: records,
 * arrays and structured unions box into `unknown` as live capsules of
 * themselves, a boxed closure's RESULT does too (dynFuncThunkHelper boxes it
 * through `liveToDyn`, so `f()` through an untyped slot answers the object
 * the producer holds), a settled promise payload boxes the same way, and
 * the checked unbox back answers the same object (object-model S1). The one
 * conversion that is not exact is a record (or array) converting to a
 * DIFFERENT record (or array) type: a width conversion copies. The erased
 * form refuses that, so the program gets a diagnostic instead of a silent
 * divergence from Node. */
function refuseCopyingErasureBoundary(
  lowerer: Lowerer,
  call: ts.CallExpression,
  funcType: IrType & { kind: "func" },
): void {
  const argNodes = call.arguments.nodes;
  for (let i = 0; i < argNodes.length && i < funcType.params.length; i++) {
    const arg = argNodes[i]!;
    if (ts.isSpreadElement(arg)) continue;
    const reason = erasureCopyReason(lowerer, lowerer.irTypeOf(arg), funcType.params[i]!);
    if (reason !== null) {
      lowerer.unsupported(
        "SC1090",
        arg,
        `passing this argument across the erased generic boundary (${reason}; JavaScript hands the same object over)`,
      );
    }
  }
  const reason = erasureCopyReason(lowerer, funcType.ret, lowerer.irTypeOf(call));
  if (reason !== null) {
    lowerer.unsupported(
      "SC1090",
      call,
      `returning this call's result across the erased generic boundary (${reason}; JavaScript hands the same object back)`,
    );
  }
}

/** Why converting a value of type `src` at the erased boundary (`dst`)
 * copies it, or null when the conversion is exact. */
function erasureCopyReason(lowerer: Lowerer, src: IrType, dst: IrType): string | null {
  if (typeEquals(src, dst)) return null;
  // An unboxed capsule answers the same object, and a promise payload
  // boxes by reference as well (object-model S1), so no dynamic-side
  // crossing copies.
  if (src.kind === "dyn") return null;
  if (dst.kind === "dyn") return dynCrossingCopyReason(lowerer, src);
  if (src.kind === "record" && dst.kind === "record")
    return `a '${lowerer.fmt(src)}' becomes the narrower '${lowerer.fmt(dst)}' by copying it`;
  if (src.kind === "array" && dst.kind === "array")
    return `a '${lowerer.fmt(src)}' becomes '${lowerer.fmt(dst)}' by copying it`;
  if (src.kind === "promise" && dst.kind === "promise")
    return erasureCopyReason(lowerer, src.inner, dst.inner);
  if (src.kind === "func" && dst.kind === "func")
    return erasureCopyReason(lowerer, src.ret, dst.ret);
  return null;
}

/** Why a value of type `t` crossing INTO `unknown` copies, or null. A
 * record, array or promise boxes as a live capsule of itself (a promise's
 * payload boxes by reference too, object-model S1); a function boxes as a
 * callable whose RESULT converts through the dynamic call, so a record or
 * array result comes back as a fresh value. */
function dynCrossingCopyReason(lowerer: Lowerer, t: IrType): string | null {
  if (t.kind === "func") {
    const inner = dynCrossingCopyReason(lowerer, t.ret);
    if (inner !== null) return inner;
    // A record, array or structured-union RESULT is not a copy: the boxed
    // callable boxes it as a live capsule of the closure's own object
    // (dynFuncThunkHelper's `liveToDyn`, corpus 8784), so `f()` through an
    // untyped slot answers the object the producer holds, as Node does.
    return null;
  }
  if (t.kind === "union") {
    const def = lowerer.unions.get(t.unionId);
    for (const arm of def?.arms ?? []) {
      const reason = dynCrossingCopyReason(lowerer, arm);
      if (reason !== null) return reason;
    }
    return null;
  }
  return null;
}

/** Everything else: evaluate the callee as a value and call through it
 * (func-typed locals/params/captures, self-recursion, IIFEs, results of
 * calls). tsc guarantees the callee is callable; anything that lowers to
 * a non-func IR type was already rejected while lowering the callee.
 * HYBRID (function-with-properties) values call through their %call slot. */
/** The call of a member of a module whose whole export is chosen at run time
 * among static export tables (`react/index.js`'s `module.exports = require(…)`
 * in an if/else): the callee is the slot the executed branch filled, which the
 * member read takes too (lowerPropertyAccessExpr). The checker's synthesized
 * member symbols are shared between modules that re-export the same tables, so
 * the module decides. Null for every other member call. */
function conditionalExportMemberCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  recv: ts.Expression,
  member: string,
  loc: SrcLoc,
): IrExpr | null {
  const dep = ts.isIdentifier(recv)
    ? lowerer.cjsModuleBindingDepOf(recv)
    : lowerer.cjsModuleRefDepOf(recv);
  const slot = dep === null ? null : lowerer.cjsConditionalWholeExportSlotOf(dep, member);
  if (slot === null) return null;
  let callee: IrExpr = { kind: "varRef", localId: slot.id, type: slot.type, loc };
  if (callee.type.kind === "object") callee = lowerer.hybridCallUnwrap(callee);
  return lowerCallThroughValue(lowerer, expr, callee, loc);
}

/** A call of a namespace member (`N.f(1)`, `ns.f(1)`): the member resolves
 * like a bare identifier. `receiverEvaluated` says the caller evaluates the
 * receiver itself before the call (`(await import("./m")).f(1)`): the
 * module's body ran there, so the source-order fence of a namespace
 * binding has nothing to guard. Every other fence and path is the same. */
function lowerNsMemberCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  nsMember: ts.Identifier,
  loc: SrcLoc,
  receiverEvaluated: boolean,
): IrExpr {
  // A builtin RE-EXPORT FACADE member (`import * as assert from
  // "./facade.js"` over `export { ok } from "node:assert"` —
  // a universal re-export facade): builtinMemberOf's alias chase
  // resolves the builtin module/member, and the spokes own the call
  // exactly as a direct builtin import. Ordinary user-module
  // members answer null there and resolve below.
  const facadeServed = lowerer.lowerNamespaceBuiltinCall(expr, access);
  if (facadeServed) return facadeServed;
  // A member of a module whose whole export is chosen at run time among
  // static export tables (react/index.js): the callee is that module's own
  // slot, which its executed branch filled (conditionalExportMemberCall).
  const conditional = conditionalExportMemberCall(
    lowerer,
    expr,
    access.expression,
    nsMember.text,
    loc,
  );
  if (conditional) return conditional;
  const memberSym = lowerer.checker.getSymbolAtLocation(nsMember);
  if (memberSym && !receiverEvaluated) fenceEarlyNsMemberRef(lowerer, access, memberSym);
  refuseModuleMemberThis(lowerer, expr, nsMember);
  // A CommonJS namespace member its module's functions reassign: the call
  // runs the value Node's namespace snapshot holds (the module's
  // end-of-evaluation value), through the ordinary function-value path.
  const snapshot = cjsNamespaceMemberSnapshotOf(lowerer, access);
  if (snapshot) {
    const callee: IrExpr = { kind: "varRef", localId: snapshot.id, type: snapshot.type, loc };
    const checked = lowerCheckedCallableValue(lowerer, expr, callee, loc);
    if (checked) return checked;
    // The slot holds the namespace's value, which may be an optional union
    // (a module that may finish without assigning the member): the ordinary
    // call-through-value path answers Node's TypeError for undefined.
    return lowerCallThroughValue(lowerer, expr, callee, loc);
  }
  // A member of a function+namespace merge is an own property of the
  // function object (lower-fundule.ts), and the qualified call reads
  // that property as Node does: after `Object.assign(fmt, { helper })`
  // or a write through an untyped alias, `fmt.helper()` runs the
  // function the property holds now. The direct paths below name the
  // declaration, so a merge member takes the call through its value.
  const merged = funduleMemberOf(lowerer, lowerer.resolveValueSymbol(nsMember)) !== null;
  const generic = merged ? null : lowerer.genericFnOf(nsMember);
  if (generic) return lowerer.lowerGenericCall(expr, generic);
  const sig = merged ? null : lowerer.fnSigOf(nsMember);
  if (sig) {
    lowerer.noteEdge(sig.name);
    const args = lowerer.completeArgs(expr.arguments.nodes, sig.params, loc, expr);
    return reconcileOverloadReturn(lowerer, expr, {
      kind: "call",
      callee: sig.name,
      args,
      type: sig.returnType,
      loc,
    });
  }
  const callee = lowerer.lowerExpr(nsMember);
  const checked = lowerCheckedCallableValue(lowerer, expr, callee, loc);
  if (checked) return checked;
  if (callee.type.kind !== "func") lowerer.badType(access, lowerer.typeOf(access));
  const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
  return { kind: "callValue", callee, args, type: callee.type.ret, loc };
}

function lowerCalleeValueCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  let callee = lowerer.lowerExpr(expr.expression);
  {
    const direct = callableInstanceStringCall(lowerer, expr, callee, loc);
    if (direct) return direct;
  }
  if (callee.type.kind === "object") callee = lowerer.hybridCallUnwrap(callee);
  return lowerCallThroughValue(lowerer, expr, callee, loc);
}

/** A call through an evaluated callee value: checked-dynamic callees,
 * function unions, typed-rest and runtime-arity closures. */
export function lowerCallThroughValue(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr {
  return overloadValueResult(
    lowerer,
    expr,
    callee,
    lowerCallThroughValueRaw(lowerer, expr, callee, loc),
  );
}

/** A call through a VALUE of an OVERLOADED type: the value holds the set's
 * erased function (mapType's overload-value rule), so its result converts to
 * the resolved overload's type, as a call through an overloaded record
 * member does. Only a callee whose IR type IS that erased function converts,
 * so a class method or a declared function called through its own
 * implementation is unchanged. Shared with the optional chain's own call
 * step (`f?.(x)`, `a.m?.(x)`), which builds its callValue directly. */
export function overloadValueResult(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: IrExpr,
  result: IrExpr,
): IrExpr {
  if (result.kind !== "callValue" || callee.type.kind !== "func") return result;
  const calleeTs = lowerer.checker.getNonNullableType(lowerer.typeOf(expr.expression));
  if (!isOverloadedCallableMemberType(calleeTs, lowerer.checker)) return result;
  const erased = erasedOverloadMemberType(calleeTs, lowerer.typeCtx);
  if (erased === undefined || !typeEquals(erased, callee.type)) return result;
  return lowerer.coerceInto(expr, result, resolvedOverloadResultType(lowerer, expr));
}

/** Whether the checker gives the callee no call signature: `any`, or the
 * `Function` an `unknown` narrows to. */
function writtenWithoutSignature(lowerer: Lowerer, callee: ts.Expression): boolean {
  const type = lowerer.typeOf(callee);
  if ((type.flags & ts.TypeFlags.Any) !== 0) return true;
  return lowerer.checker.getCallSignatures(lowerer.checker.getNonNullableType(type)).length === 0;
}

function lowerCallThroughValueRaw(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr {
  // A callee value that keeps its call signature's OWN type parameters
  // (`f(3)` where `f: <T>(x: T) => T`, a generic method's record slot, a
  // generic result read back) is the ERASED instance — one function whose
  // parameters and result are `unknown`, exactly the function JavaScript
  // runs for every type argument. Its IR type is that erased func type, so
  // the ordinary lanes below serve the call; only a boundary conversion
  // that would COPY is refused instead of compiled.
  refuseCopyingErasureInstanceCall(lowerer, expr, callee);
  // A CHECKED-DYNAMIC callee — `fn(a, b)` where fn is an implicit-any
  // JS binding (the mustCall body's `fn(...args)`), a dyn capture, or a
  // keyed read off a dyn value: the dynCall boundary. Arguments convert
  // INTO dyn (typed values through dynFrom — closures box); the boxed
  // thunk validates them against the callee's declared signature and a
  // non-function callee throws Node's catchable "<name> is not a
  // function" TypeError. The result is dyn (checked per use like every
  // any-origin value). Spread arguments keep their fence.
  if (callee.type.kind === "dyn") {
    if (expr.arguments.nodes.some((a) => ts.isSpreadElement(a))) {
      // The runtime-arity lane: a dyn callee is already boxed — the
      // spread-marked dynCall applies through a fresh dyn argument
      // array (lowerSpreadArgsCall). Sources outside it keep the fence.
      const spreadServed = lowerSpreadArgsCall(lowerer, expr, callee, loc);
      if (spreadServed) return spreadServed;
      lowerer.unsupported("SC1090", expr, "spread arguments in calls through 'unknown' values");
    }
    const args = expr.arguments.nodes.map((a) => lowerer.lowerExprExpecting(a, DYN));
    // V8 names the callee it could not call with the source spelling minus
    // the type-only syntax the running JavaScript never had.
    const calleeName = v8CalleeText(expr.expression);
    return { kind: "dynCall", callee, calleeName, args, type: DYN, loc };
  }
  if (
    callee.type.kind === "union" &&
    lowerer.dynConvertible(callee.type) &&
    lowerer.unions.get(callee.type.unionId)?.arms.some((arm) => arm.kind === "func")
  ) {
    return {
      kind: "dynCall",
      callee: lowerer.coerceToExpected(callee, DYN),
      calleeName: v8CalleeText(expr.expression),
      args: expr.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    };
  }
  if (callee.type.kind !== "func") {
    lowerer.badType(expr.expression, lowerer.typeOf(expr.expression));
  }
  // Typed-rest closures already have a fixed native ABI: complete the
  // source-level variadic call into their trailing typed-array slot.
  // Claim before the runtime-arity spread lane; completeArgs handles
  // typed spreads without boxing the function.
  if (callee.type.rest === true && callee.type.restAbi === "typed") {
    const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
    return { kind: "callValue", callee, args, type: callee.type.ret, loc };
  }
  // A SPREAD argument on a func-typed callee — the rest-forwarding
  // idiom (`(...args) => from(...args)`): the runtime-arity lane boxes
  // or marshals the callee and applies through a runtime-built argument
  // list (lowerSpreadArgsCall). Shapes outside its lanes fall through
  // to the historical fences.
  // Forwarded fixed tuples (`fn(...args)` over a tuple rest parameter or a
  // typed `arguments`) have a compile-time arity: complete them into the
  // callee's positional slots directly, without the runtime-arity lane.
  if (
    callee.type.rest !== true &&
    expr.arguments.nodes.some(ts.isSpreadElement) &&
    expr.arguments.nodes.every(
      (a) => !ts.isSpreadElement(a) || isForwardedTupleSpread(lowerer, a.expression),
    )
  ) {
    const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
    return { kind: "callValue", callee, args, type: callee.type.ret, loc };
  }
  if (expr.arguments.nodes.some((a) => ts.isSpreadElement(a))) {
    const spreadServed = lowerSpreadArgsCall(lowerer, expr, callee, loc);
    if (spreadServed) return spreadServed;
  }

  // A JS call with MORE arguments than the callee's lowered signature
  // (`cb(1, 'x')` where the mustCall wrapper's inferred type declared
  // fewer params — tsc's JS world doesn't police arity): ride the
  // checked-dynamic boundary — box the callee, dynCall — which delivers
  // JS arity exactly (the thunk ignores extras). Result dyn, checked
  // per use like every any-origin value.
  if (
    (expr.arguments.nodes.length > callee.type.params.length || callee.type.rest === true) &&
    (isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
      (callee.type.rest === true && callee.type.restAbi === undefined)) &&
    !expr.arguments.nodes.some((a) => ts.isSpreadElement(a)) &&
    canBoxFuncIntoDyn(
      callee.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    const args = expr.arguments.nodes.map((a) => lowerer.lowerExprExpecting(a, DYN));
    const calleeName = v8CalleeText(expr.expression);
    const boxed: IrExpr = { kind: "dynFrom", value: callee, type: DYN, loc };
    return { kind: "dynCall", callee: boxed, calleeName, args, type: DYN, loc };
  }
  const args = completeFuncValueArgs(lowerer, expr, callee.type, loc);
  // A callee the program holds at `any`, or at `unknown` behind a `typeof`
  // test, whose function type the lowering knows: an untyped argument
  // checked against that type's parameter is a check the source did not
  // ask for (function-views.ts, untypedCalls).
  const untyped =
    args.some((arg) => arg.kind === "dynCheck" && arg.value.type.kind === "dyn") &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    writtenWithoutSignature(lowerer, expr.expression);
  return {
    kind: "callValue",
    callee,
    args,
    ...(untyped ? { untyped: true as const } : {}),
    type: callee.type.ret,
    loc,
  };
}

/** Exported checked and variadic callables use the same runtime-arity ABI
 * whether the caller spells a bare import or a namespace member. */
function lowerCheckedCallableValue(
  lowerer: Lowerer,
  call: ts.CallExpression,
  value: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  let callee = value;
  if (callee.type.kind !== "dyn") {
    if (
      callee.type.kind !== "func" ||
      !(
        (callee.type.rest === true && callee.type.restAbi === undefined) ||
        (isJsSourceFile(ts.getSourceFileOfNode(call)) &&
          call.arguments.nodes.length > callee.type.params.length)
      ) ||
      !lowerer.dynConvertible(callee.type)
    )
      return null;
    callee = { kind: "dynFrom", value: callee, type: DYN, loc };
  }
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    const spread = lowerSpreadArgsCall(lowerer, call, callee, loc);
    if (spread) return spread;
    lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  return {
    kind: "dynCall",
    callee,
    calleeName: v8CalleeText(call.expression),
    args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
    type: DYN,
    loc,
  };
}

function lowerRegexMethodCallWithOptionalArg(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const lowered = lowerer.lowerRegexMethodCall(call, access);
  if (
    lowered?.kind !== "regexIntrinsic" ||
    lowered.method !== "test" ||
    call.arguments.nodes.length !== 1
  )
    return lowered;
  const subject = lowered.args[0];
  if (subject?.type.kind !== "union" || lowerer.armTag(subject.type.unionId, UNDEFINED_T) < 0)
    return lowered;
  if (lowerer.mapTypeOf(lowerer.typeOf(call.arguments.nodes[0]!))?.kind !== "string")
    return lowered;
  const present = lowerer.stripUndefinedArm(subject.type);
  if (present.kind !== "string") return lowered;
  return {
    ...lowered,
    args: [lowerer.ensureString(subject, call.arguments.nodes[0]!)],
  };
}

function optionalCallValue(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  return lowerer.runtimeOptionalIdentifierValue(node)?.value ?? lowerAbsenceProbe(lowerer, node);
}

function lowerBufferStaticCallWithNarrowedArg(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const result = lowerer.lowerBufferStaticCall(call, access);
  // The Buffer brand wraps the constructor result. Normalize its source
  // before restoring that wrapper so narrowed unions never reach bytesNew.
  const branded = result?.kind === "libCall" && result.fn === "buffer.brand" ? result : null;
  const lowered = branded ? branded.args[0]! : result;
  if (lowered?.kind !== "bytesNew" || !lowered.source || lowered.source.type.kind !== "union")
    return result;
  // A callback can store a wider union than the checker sees at this use
  // (including an added undefined arm). Extract the exact arm proven by
  // control-flow narrowing, not merely the union with undefined removed.
  const narrowed = lowerer.mapTypeOf(lowerer.typeOf(call.arguments.nodes[0]!));
  if (
    !narrowed ||
    !(
      narrowed.kind === "f64" ||
      (narrowed.kind === "array" && narrowed.elem.kind === "f64") ||
      (narrowed.kind === "bytes" && narrowed.elem === "u8")
    ) ||
    lowerer.armTag(lowered.source.type.unionId, narrowed) < 0
  ) {
    lowerer.unsupported(
      "SC1090",
      call.arguments.nodes[0]!,
      "a Buffer constructor argument whose narrowed type is not a stored source arm",
    );
  }
  const helper = lowerer.narrowedArmHelper(
    lowered.source.type.unionId,
    narrowed,
    lowered.source.loc,
  );
  if (!helper) {
    lowerer.unsupported(
      "SC1090",
      call.arguments.nodes[0]!,
      "a Buffer constructor argument whose narrowed type is not a stored source arm",
    );
  }
  const narrowedValue: IrExpr = {
    ...lowered,
    source: lowerer.checkedNarrowCall(helper, lowered.source, narrowed, lowered.source.loc),
  };
  return branded ? { ...branded, args: [narrowedValue] } : narrowedValue;
}

function lowerOptionalNumberDefault(
  lowerer: Lowerer,
  value: IrExpr,
  dflt: number,
  loc: SrcLoc,
): IrExpr | null {
  const widened = lowerer.runtimeOptionalWidening(value.type, F64);
  if (!widened || widened.kind !== "union") return null;
  const numberTag = lowerer.armTag(widened.unionId, F64);
  const undefinedTag = lowerer.armTag(widened.unionId, UNDEFINED_T);
  if (numberTag < 0 || undefinedTag < 0) return null;
  const key = `number.optionalDefault:${widened.unionId}:${dflt}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%number.optionalDefault", key);
    lowerer.valueHelpers.set(key, helper);
    const input = varRef("value.0", widened, loc);
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "value.0", name: "value", type: widened }],
      returnType: F64,
      locals: [{ id: "value.0", name: "value", type: widened, mutable: false }],
      body: [
        {
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: widened.unionId,
            tag: undefinedTag,
            negated: false,
            value: input,
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: { kind: "numLit", value: dflt, type: F64, loc }, loc }],
          else_: null,
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "unionNarrow",
            unionId: widened.unionId,
            tag: numberTag,
            value: input,
            type: F64,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [value], type: F64, loc };
}

function lowerStringMethodCallWithOptionalArgs(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver?: () => IrExpr,
  argumentNodes: readonly ts.Expression[] = call.arguments.nodes,
): IrExpr | null {
  const lowered = lowerStringMethodCall(lowerer, call, access, receiver, argumentNodes);
  if (lowered?.kind !== "strIntrinsic") return lowered;
  const args = [...lowered.args];
  let changed = false;
  const zeroDefaultArgs =
    lowered.method === "charCodeAt" || lowered.method === "charAt" || lowered.method === "repeat"
      ? [0]
      : lowered.method === "slice" || lowered.method === "substring"
        ? [0]
        : lowered.method === "indexOf" || lowered.method === "includes"
          ? [1]
          : [];
  for (const index of zeroDefaultArgs) {
    if (index === undefined) continue;
    const value = args[index];
    if (!value) continue;
    const coerced = lowerOptionalNumberDefault(lowerer, value, 0, value.loc);
    if (coerced) {
      args[index] = coerced;
      changed = true;
    }
  }
  if (
    (lowered.method === "indexOf" ||
      lowered.method === "includes" ||
      lowered.method === "startsWith" ||
      lowered.method === "endsWith") &&
    args[0]?.type.kind === "union" &&
    lowerer.runtimeOptionalWidening(args[0].type, STRING) !== null
  ) {
    args[0] = lowerer.ensureString(args[0], argumentNodes[0]!);
    changed = true;
  }
  return changed ? { ...lowered, args } : lowered;
}

/** `.then(String)` / `.then(Number)` / `.then(Boolean)` over a promise of
 * a number, string or boolean: the ambient constructor converts its first
 * argument (the settled value), so the handler is an interned closure over
 * the settled type applying that conversion. The constructors' own value
 * form takes a string, which a number or boolean settled value is not.
 * Null for every other handler. */
function primitiveConversionHandler(
  lowerer: Lowerer,
  node: ts.Expression,
  inner: IrType,
): IrExpr | null {
  if (!ts.isIdentifier(node)) return null;
  const name = node.text;
  if (name !== "String" && name !== "Number" && name !== "Boolean") return null;
  // A string settled value already fits the constructors' value form.
  if (inner.kind !== "f64" && inner.kind !== "bool") return null;
  if (!lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(node) ?? undefined)) return null;
  const loc = locOf(node);
  const ret: IrType = name === "String" ? STRING : name === "Number" ? F64 : BOOL;
  const fnT = funcOf([inner], ret);
  const key = `then.${name}:${typeKey(inner)}`;
  let fnName = lowerer.arrHofHelpers.get(key);
  if (fnName === undefined) {
    fnName = keyedHelperName(lowerer, `%then.${name}`, key);
    lowerer.arrHofHelpers.set(key, fnName);
    const value = varRef("v.0", inner, loc);
    let body: IrExpr;
    if (name === "Boolean") body = { kind: "toBool", operand: value, type: BOOL, loc };
    else if (name === "String") body = { kind: "toString", operand: value, type: STRING, loc };
    else if (inner.kind === "f64") body = value;
    else
      body = {
        kind: "ternary",
        cond: value,
        then: { kind: "numLit", value: 1, type: F64, loc },
        else_: { kind: "numLit", value: 0, type: F64, loc },
        type: F64,
        loc,
      };
    lowerer.liftedFns.push({
      name: fnName,
      params: [{ localId: "v.0", name: "v", type: inner }],
      returnType: ret,
      locals: [{ id: "v.0", name: "v", type: inner, mutable: false }],
      body: [{ kind: "return", value: body, loc }],
      loc,
    });
  }
  return { kind: "closure", fnName, captures: [], type: fnT, loc };
}

/** The operand and polarity of an `x instanceof Error` test, after
 * stripping parentheses and one `!`. */
function errorTestOf(
  lowerer: Lowerer,
  condition: ts.Expression,
): { target: ts.Expression; negated: boolean } | null {
  let cond: ts.Expression = withoutParentheses(condition);
  let negated = false;
  if (ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken) {
    negated = true;
    cond = withoutParentheses(cond.operand);
  }
  if (!ts.isBinaryExpression(cond) || cond.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword)
    return null;
  if (!ts.isIdentifier(cond.right) || !lowerer.isStdlibGlobal(cond.right, "Error")) return null;
  return { target: cond.left, negated };
}

function sameExpressionReference(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
): boolean {
  const a = withoutParenthesesTypeWrappers(left);
  const b = withoutParenthesesTypeWrappers(right);
  // Only a binding is provably the same value at both sites; a property read
  // can run a getter twice and answer something else.
  return (
    ts.isIdentifier(a) &&
    ts.isIdentifier(b) &&
    lowerer.checker.getSymbolAtLocation(a) === lowerer.checker.getSymbolAtLocation(b)
  );
}

/** Whether a statement always leaves its enclosing flow (an if whose every
 * branch does counts). Used for the guard-then-fallthrough crash handler. */
function statementExits(stmt: ts.Statement | undefined): boolean {
  if (stmt === undefined) return false;
  if (
    ts.isReturnStatement(stmt) ||
    ts.isThrowStatement(stmt) ||
    ts.isBreakStatement(stmt) ||
    ts.isContinueStatement(stmt)
  )
    return true;
  if (ts.isBlock(stmt))
    return statementExits(stmt.statements.nodes[stmt.statements.nodes.length - 1]);
  if (ts.isIfStatement(stmt))
    return (
      stmt.elseStatement !== undefined &&
      statementExits(stmt.thenStatement) &&
      statementExits(stmt.elseStatement)
    );
  return false;
}

/** Whether `call` runs where an enclosing `x instanceof Error` test has
 * already proven x is not an Error: the else arm of the test, the then arm
 * of its negation, or a statement after an exiting `if (x instanceof
 * Error) return …` guard. */
function callOutsideErrorTest(
  lowerer: Lowerer,
  call: ts.CallExpression,
  argument: ts.Expression,
): boolean {
  let child: ts.Node = call;
  for (let node: ts.Node | undefined = call.parent; node; node = node.parent) {
    if (ts.isIfStatement(node) && ts.isStatement(child)) {
      const test = errorTestOf(lowerer, node.expression);
      if (test !== null && sameExpressionReference(lowerer, test.target, argument)) {
        if (test.negated && child === node.thenStatement) return true;
        if (!test.negated && child === node.elseStatement) return true;
      }
    }
    if (
      ts.isStatement(child) &&
      (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node))
    ) {
      const statements = node.statements.nodes;
      const index = statements.indexOf(child);
      for (let i = 0; i < index; i++) {
        const previous = statements[i]!;
        if (!ts.isIfStatement(previous)) continue;
        const test = errorTestOf(lowerer, previous.expression);
        if (test === null || !sameExpressionReference(lowerer, test.target, argument)) continue;
        if (!test.negated && statementExits(previous.thenStatement)) return true;
        if (test.negated && statementExits(previous.elseStatement)) return true;
      }
    }
    child = node;
  }
  return false;
}

/** Whether a `String(x)` call runs where an `x instanceof Error` test has
 * already proven x is not an Error: the else arm of the test in a ternary,
 * the then arm of its negation, or a statement after an exiting
 * `if (x instanceof Error) return …` guard. The runtime's error-aware
 * string constructor exists for values that may BE an Error; here the value
 * cannot be one, so the plain ToString boundary is exact. */
function stringCallProvablyNotError(lowerer: Lowerer, call: ts.CallExpression): boolean {
  const arg = call.arguments.nodes[0];
  if (arg === undefined) return false;
  // The ternary spelling: `x instanceof Error ? a : String(x)` (or the then
  // arm of the negated test).
  let node: ts.Node = call;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (parent !== undefined && ts.isConditionalExpression(parent)) {
    const arm = parent.whenTrue === node ? "then" : parent.whenFalse === node ? "else" : null;
    const test = errorTestOf(lowerer, parent.condition);
    if (
      arm !== null &&
      test !== null &&
      sameExpressionReference(lowerer, test.target, arg) &&
      (arm === "else") !== test.negated
    )
      return true;
  }
  return callOutsideErrorTest(lowerer, call, arg);
}

function lowerNumberConstructorValue(
  lowerer: Lowerer,
  argNode: ts.Expression,
  loc: SrcLoc,
): IrExpr {
  const undefinedArg = lowerStaticallyUndefinedArgument(lowerer, argNode);
  if (undefinedArg) {
    return defaultAfterUndefined(undefinedArg, {
      kind: "bin",
      op: "/",
      left: { kind: "numLit", value: 0, type: F64, loc },
      right: { kind: "numLit", value: 0, type: F64, loc },
      type: F64,
      loc,
    });
  }
  const arg = lowerer.lowerExpr(argNode);
  if (arg.type.kind === "nullT")
    return defaultAfterUndefined(arg, { kind: "numLit", value: 0, type: F64, loc });
  if (arg.type.kind === "bigint")
    return { kind: "libCall", fn: "bigint.toF64", args: [arg], type: F64, loc };
  if (arg.type.kind === "f64") return arg;
  if (arg.type.kind === "bool") {
    return {
      kind: "ternary",
      cond: arg,
      then: { kind: "numLit", value: 1, type: F64, loc },
      else_: { kind: "numLit", value: 0, type: F64, loc },
      type: F64,
      loc,
    };
  }
  if (arg.type.kind === "string")
    return { kind: "libCall", fn: "num.fromString", args: [arg], type: F64, loc };
  if (arg.type.kind === "dyn")
    return { kind: "libCall", fn: "dyn.numberConstructor", args: [arg], type: F64, loc };
  // Number(strings[i]) without boxing `string | undefined`: a missing slot
  // converts like undefined, to NaN.
  const indexedString =
    arg.type.kind === "union" &&
    arg.kind === "call" &&
    arg.args[0]?.type.kind === "array" &&
    arg.args[0].type.elem.kind === "string"
      ? tryFuseIndexRead(
          lowerer,
          arg,
          F64,
          (read) => ({ kind: "libCall", fn: "num.fromString", args: [read], type: F64, loc }),
          {
            kind: "bin",
            op: "/",
            left: { kind: "numLit", value: 0, type: F64, loc },
            right: { kind: "numLit", value: 0, type: F64, loc },
            type: F64,
            loc,
          },
        )
      : null;
  if (indexedString) return indexedString;
  if (arg.type.kind === "union") {
    // A union of primitives converts statically: a missing slot is
    // ToNumber(undefined) = NaN, a string arm runs StringToNumber, and the
    // number/boolean/unit arms fold. Only a union with arms that need
    // JavaScript's object conversion takes the checked-dynamic constructor.
    const optionalNumber = lowerOptionalStringNumber(lowerer, arg, loc);
    if (optionalNumber) return optionalNumber;
    const scalarUnionNumber = lowerScalarUnionNumber(lowerer, arg, argNode, loc);
    if (scalarUnionNumber) return scalarUnionNumber;
    if (lowerer.dynConvertible(arg.type))
      return {
        kind: "libCall",
        fn: "dyn.numberConstructor",
        args: [lowerer.coerceToExpected(arg, DYN)],
        type: F64,
        loc,
      };
  }
  // A Date's number hint answers its time value. The number hint reads
  // valueOf, which the program may have replaced with an own property this
  // typed path cannot see.
  if (arg.type.kind === "date") {
    refuseShadowedImplicitReader(lowerer, argNode, arg.type, "valueOf", "number conversion");
    return { kind: "libCall", fn: "date.valueOf", args: [arg], type: F64, loc };
  }
  // A program class instance converts through its own methods.
  const classNumber = classToNumberConversion(lowerer, arg, argNode);
  if (classNumber) return classNumber;
  const scalarUnionNumber = lowerScalarUnionNumber(lowerer, arg, argNode, loc);
  if (scalarUnionNumber) return scalarUnionNumber;
  return lowerer.noLowering(
    `Number of ${lowerer.fmt(arg.type)} values`,
    argNode,
    arg.type.kind === "union"
      ? "unions of numbers, booleans, strings, null, and undefined lower — narrow other arms first"
      : undefined,
  );
}

/** Whether a stored union arm converts on its own. A whole dynamic
 * argument takes dyn.bigintConstructor instead, so dyn is never a
 * dispatched arm. */
function bigintArmLowers(arm: IrType): boolean {
  return (
    arm.kind === "bigint" ||
    arm.kind === "string" ||
    arm.kind === "f64" ||
    arm.kind === "bool" ||
    arm.kind === "bytes" ||
    arm.kind === "array" ||
    isUnitType(arm)
  );
}

/** The hint for a BigInt argument no conversion covers. Lowering dispatches
 * on the STORED union, which a call-site guard need not narrow; when the
 * checker sees a different type, name both and point at the arms that stand
 * in the way, rather than pasting the whole tagged storage at the reader. */
function bigintRefusalHint(lowerer: Lowerer, arg: IrExpr, narrowed: IrType | null): string {
  const supported =
    "string, number, boolean, bigint, byte views, and array arguments are supported";
  if (!narrowed || arg.type.kind !== "union" || typeEquals(narrowed, arg.type)) return supported;
  const arms = lowerer.unions.get(arg.type.unionId)?.arms ?? [];
  const blocking = arms.filter((arm) => !bigintArmLowers(arm)).map((arm) => lowerer.fmt(arm));
  if (blocking.length === 0) return supported;
  return `the checker narrows the argument to ${lowerer.fmt(narrowed)}, but the value's storage keeps every arm its reads and call sites can produce, so ${blocking.join(" | ")} can still arrive at run time; bind the guarded value to a local declared as the narrowed type and convert that (${supported})`;
}

/** A runtime-optional local retains its full tagged storage even after a
 * checker guard. Dispatch BigInt by the actual value, including nullish
 * TypeErrors, rather than interpreting that storage as the narrowed arm. */
function lowerBigIntConstructorValue(lowerer: Lowerer, arg: IrExpr, loc: SrcLoc): IrExpr | null {
  if (arg.type.kind === "dyn")
    return { kind: "libCall", fn: "dyn.bigintConstructor", args: [arg], type: BIGINT_T, loc };
  if (arg.type.kind === "bigint") return arg;
  if (arg.type.kind === "string")
    return { kind: "libCall", fn: "bigint.parse", args: [arg], type: BIGINT_T, loc };
  if (arg.type.kind === "f64")
    return { kind: "libCall", fn: "bigint.fromF64", args: [arg], type: BIGINT_T, loc };
  // Byte storage converts through ToPrimitive, which BigInt then parses: a
  // typed array's text is its elements joined with "," (one element reads
  // as that element, none as 0n, several throw the SyntaxError for the
  // joined text), a Buffer's is its UTF-8 decoding and a DataView's is
  // "[object DataView]". The runtime value tells them apart, as for String.
  // An array reaches the same ToPrimitive: its text is the elements joined
  // with "," (`[5]` reads "5", `[]` reads ""), whichever element types it
  // holds, and BigInt parses that.
  if (arg.type.kind === "bytes" || arg.type.kind === "array") {
    const text: IrExpr = {
      kind: "toString",
      operand: { kind: "dynFrom", value: arg, type: DYN, loc },
      type: STRING,
      loc,
    };
    return { kind: "libCall", fn: "bigint.parse", args: [text], type: BIGINT_T, loc };
  }
  if (arg.type.kind === "bool") {
    return {
      kind: "ternary",
      cond: arg,
      then: {
        kind: "libCall",
        fn: "bigint.parse",
        args: [{ kind: "strLit", value: "1", type: STRING, loc }],
        type: BIGINT_T,
        loc,
      },
      else_: {
        kind: "libCall",
        fn: "bigint.parse",
        args: [{ kind: "strLit", value: "0", type: STRING, loc }],
        type: BIGINT_T,
        loc,
      },
      type: BIGINT_T,
      loc,
    };
  }
  if (isUnitType(arg.type)) {
    const name = arg.type.kind === "nullT" ? "null" : "undefined";
    return defaultAfterUndefined(
      arg,
      nodeThrowExpr(1, "", `Cannot convert ${name} to a BigInt`, BIGINT_T, loc),
    );
  }
  if (arg.type.kind !== "union") return null;
  const unionId = arg.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms;
  if (!arms || !arms.every(bigintArmLowers)) return null;
  const key = `bigint.scalar:${unionId}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%bigint.scalar", key);
    lowerer.valueHelpers.set(key, helper);
    const value = varRef("value.0", arg.type, loc);
    const body: IrStmt[] = [];
    arms.forEach((arm, tag) => {
      const narrowed: IrExpr = isUnitType(arm)
        ? { kind: "unitLit", unit: arm.kind === "nullT" ? "null" : "undefined", type: arm, loc }
        : { kind: "unionNarrow", unionId, tag, value, type: arm, loc };
      const converted = lowerBigIntConstructorValue(lowerer, narrowed, loc);
      if (!converted) throw new InternalCompilerError("BigInt scalar union has an unsupported arm");
      const ret: IrStmt = { kind: "return", value: converted, loc };
      body.push(
        tag === arms.length - 1
          ? ret
          : {
              kind: "if",
              cond: { kind: "unionIsTag", unionId, tag, negated: false, value, type: BOOL, loc },
              then: [ret],
              else_: null,
              loc,
            },
      );
    });
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "value.0", name: "value", type: arg.type }],
      returnType: BIGINT_T,
      locals: [{ id: "value.0", name: "value", type: arg.type, mutable: false }],
      body,
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [arg], type: BIGINT_T, loc };
}

function immediatePrimitiveWrapperToString(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  const stringValue = stringWrapperToString(lowerer, node);
  if (stringValue) return stringValue;
  let wrapped = node;
  while (ts.isParenthesizedExpression(wrapped)) wrapped = wrapped.expression;
  if (!ts.isNewExpression(wrapped) || !ts.isIdentifier(wrapped.expression)) return null;
  const name = wrapped.expression.text;
  if (
    (name !== "Boolean" && name !== "Number") ||
    !lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(wrapped.expression) ?? undefined)
  )
    return null;
  const args = wrapped.arguments?.nodes ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
  const loc = locOf(wrapped);
  const primitive: IrExpr =
    name === "Boolean"
      ? args.length
        ? lowerer.lowerCondition(args[0]!)
        : { kind: "boolLit", value: false, type: BOOL, loc }
      : args.length
        ? lowerNumberConstructorValue(lowerer, args[0]!, loc)
        : { kind: "numLit", value: 0, type: F64, loc };
  return lowerer.ensureString(primitive, wrapped);
}

function objectToStringTag(lowerer: Lowerer, type: IrType): string | null {
  switch (type.kind) {
    case "undefinedT":
    case "void":
      return "Undefined";
    case "nullT":
      return "Null";
    case "bool":
      return "Boolean";
    case "f64":
      return "Number";
    case "string":
      return "String";
    case "bigint":
      return "BigInt";
    case "symbol":
      return "Symbol";
    case "array":
      return "Array";
    case "record": {
      // TextEncoder and TextDecoder define Symbol.toStringTag on their
      // prototypes.
      const shape = lowerer.shapes.get(type.shapeId);
      return (shape && recordTextCodecClass(shape)) ?? "Object";
    }
    case "func":
    case "classval":
      return "Function";
    case "date":
      return "Date";
    case "regex":
      return "RegExp";
    case "map":
      return "Map";
    case "set":
      return "Set";
    case "promise":
      return "Promise";
    case "bytes":
      return BYTES_ELEMENT_NAME[type.elem];
    case "object":
      return type.className === "%Error" || lowerer.isSubclassOf(type.className, "%Error")
        ? "Error"
        : null;
    default:
      return null;
  }
}

function immediateObjectTagReceiver(
  lowerer: Lowerer,
  node: ts.Expression,
): { tag: string; effect: IrExpr } | null {
  let value = node;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  const loc = locOf(value);
  if (ts.isArrayLiteralExpression(value)) return { tag: "Array", effect: lowerer.lowerExpr(value) };
  if (
    (ts.isCallExpression(value) || ts.isNewExpression(value)) &&
    ts.isIdentifier(value.expression) &&
    (value.expression.text === "Array" || value.expression.text === "Error") &&
    (value.arguments?.nodes.length ?? 0) === 0 &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(value.expression) ?? undefined)
  ) {
    return { tag: value.expression.text, effect: { kind: "numLit", value: 0, type: F64, loc } };
  }
  if (
    ts.isNewExpression(value) &&
    ts.isIdentifier(value.expression) &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(value.expression) ?? undefined)
  ) {
    const name = value.expression.text;
    const args = value.arguments?.nodes ?? [];
    // JavaScript dates use checked native handles, so their IR type alone
    // cannot recover the tag through an immediate Object(...) wrapper.
    if (name === "Date") return { tag: "Date", effect: lowerer.lowerExpr(value) };
    if (args.length <= 1 && !args.some(ts.isSpreadElement)) {
      if (name === "String") {
        const effect = stringWrapperToString(lowerer, value);
        if (effect) return { tag: "String", effect };
      }
      if (name === "Number")
        return {
          tag: "Number",
          effect: args.length
            ? lowerNumberConstructorValue(lowerer, args[0]!, loc)
            : { kind: "numLit", value: 0, type: F64, loc },
        };
      if (name === "Boolean")
        return {
          tag: "Boolean",
          effect: args.length
            ? lowerer.lowerCondition(args[0]!)
            : { kind: "boolLit", value: false, type: BOOL, loc },
        };
    }
  }
  if (
    (ts.isCallExpression(value) || ts.isNewExpression(value)) &&
    ts.isIdentifier(value.expression) &&
    value.expression.text === "Object" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(value.expression) ?? undefined)
  ) {
    const args = value.arguments?.nodes ?? [];
    if (args.some(ts.isSpreadElement)) return null;
    const first = args[0];
    const inner =
      first &&
      (immediateObjectTagReceiver(lowerer, first) ??
        (() => {
          const effect = lowerer.lowerExpr(first);
          const tag =
            isUnitType(effect.type) || effect.type.kind === "void"
              ? "Object"
              : objectToStringTag(lowerer, effect.type);
          return tag === null ? null : { tag, effect };
        })());
    if (first && !inner) return null;
    const stmts: IrStmt[] = [];
    if (inner && !isSafeToDiscard(inner.effect))
      stmts.push({ kind: "exprStmt", expr: inner.effect, loc: inner.effect.loc });
    for (const extra of args.slice(1)) {
      const effect = lowerer.lowerExpr(extra);
      if (!isSafeToDiscard(effect))
        stmts.push({ kind: "exprStmt", expr: effect, loc: locOf(extra) });
    }
    return {
      tag: inner?.tag ?? "Object",
      effect: {
        kind: "seqExpr",
        stmts,
        result: { kind: "numLit", value: 0, type: F64, loc },
        type: F64,
        loc,
      },
    };
  }
  return null;
}

/** Array.prototype methods whose `.<name>.call(receiver, ...)` form the
 * array-like unit runs generically when `receiver` is not a native array:
 * the rest of the prototype's methods besides the invoke unit's own set
 * (at, slice, indexOf, lastIndexOf, includes and the higher-order
 * callbacks). */
const ARRAY_LIKE_BORROW_METHODS = new Set([
  "concat",
  "copyWithin",
  "fill",
  "flat",
  "flatMap",
  "join",
  "pop",
  "push",
  "reverse",
  "shift",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "unshift",
  "with",
]);

const ARRAY_BORROW_METHODS = new Set([
  "at",
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "forEach",
  "includes",
  "indexOf",
  "lastIndexOf",
  "map",
  "reduce",
  "reduceRight",
  "slice",
  "some",
]);

function lowerArrayPrototypeBorrowCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(call)) ||
    call.questionDotToken ||
    access.questionDotToken ||
    access.name.text !== "call" ||
    !ts.isPropertyAccessExpression(access.expression) ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  const method = access.expression;
  if (
    method.questionDotToken ||
    !(
      ARRAY_BORROW_METHODS.has(method.name.text) || ARRAY_LIKE_BORROW_METHODS.has(method.name.text)
    ) ||
    !ts.isPropertyAccessExpression(method.expression) ||
    method.expression.questionDotToken ||
    method.expression.name.text !== "prototype" ||
    !lowerer.isStdlibGlobal(method.expression.expression, "Array") ||
    !lowerer.isStdlibMember(method)
  )
    return null;
  const loc = locOf(call);
  const receiver = call.arguments.nodes[0]
    ? lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN)
    : (dynUndefinedExpr(loc) as IrExpr);
  const args = call.arguments.nodes.slice(1).map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  return {
    kind: "libCall",
    // The array-like unit runs an extended method's algorithm over a
    // receiver that is not a native array and delegates the rest to the
    // invoke unit's dispatch.
    fn: ARRAY_LIKE_BORROW_METHODS.has(method.name.text)
      ? "dyn.arrayLikeProtoCall"
      : "dyn.arrayProtoCall",
    args: [
      receiver,
      { kind: "strLit", value: method.name.text, type: STRING, loc },
      { kind: "dynArrLit", elems: args, type: DYN, loc },
    ],
    type: DYN,
    loc,
  };
}

function lowerObjectOwnPrototypeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.name.text !== "call" || !ts.isPropertyAccessExpression(access.expression)) return null;
  const method = access.expression;
  const enumerable = method.name.text === "propertyIsEnumerable";
  if (method.name.text !== "hasOwnProperty" && !enumerable) return null;
  const prototype = method.expression;
  if (
    !ts.isPropertyAccessExpression(prototype) ||
    prototype.name.text !== "prototype" ||
    !lowerer.isStdlibGlobal(prototype.expression, "Object") ||
    !lowerer.isStdlibMember(method) ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  return lowerObjectOwnCall(
    lowerer,
    call,
    call.arguments.nodes[0],
    call.arguments.nodes[1],
    call.arguments.nodes.slice(2),
    method.name.text,
  );
}

function lowerObjectOwnMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const method = access.name.text;
  if (
    call.questionDotToken ||
    access.questionDotToken ||
    (method !== "hasOwnProperty" && method !== "propertyIsEnumerable") ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  if (!lowerer.isStdlibMember(access)) {
    const receiver = tryLowerExpression(lowerer, access.expression);
    // A typed handle in a program that adds properties to handles answers
    // from its own property table (scr_dyn_handle_props.c).
    if (receiver?.type.kind !== "dyn" && !boxedHandleReceiver(lowerer, receiver)) return null;
  }
  return lowerObjectOwnCall(
    lowerer,
    call,
    access.expression,
    call.arguments.nodes[0],
    call.arguments.nodes.slice(1),
    method,
    access,
  );
}

/** ToPropertyKey for the scalar keys represented by native own-key
 * probes. A lowered array-loop key may carry an undefined arm even when
 * its checker type is string; that arm spells "undefined" at runtime. */
function ownPropertyKey(lowerer: Lowerer, key: IrExpr): IrExpr | null {
  if (key.type.kind === "string") return key;
  if (key.type.kind === "bigint") {
    return {
      kind: "libCall",
      fn: "bigint.toString",
      args: [key, numLit(10, key.loc)],
      type: STRING,
      loc: key.loc,
    };
  }
  const scalar = (type: IrType): boolean =>
    type.kind === "string" || type.kind === "f64" || type.kind === "bool" || isUnitType(type);
  if (
    key.type.kind === "f64" ||
    key.type.kind === "bool" ||
    key.type.kind === "dyn" ||
    (key.type.kind === "union" && lowerer.unions.get(key.type.unionId)?.arms.every(scalar))
  ) {
    return { kind: "toString", operand: key, type: STRING, loc: key.loc };
  }
  return null;
}

function lowerObjectOwnCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiverNode: ts.Expression | undefined,
  keyNode: ts.Expression | undefined,
  extraNodes: readonly ts.Expression[],
  method: string,
  // The `receiver.method` access of a method call (null for the
  // Object.prototype.method.call form).
  methodAccess: ts.PropertyAccessExpression | null = null,
): IrExpr {
  const enumerable = method === "propertyIsEnumerable";
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  const receiver = receiverNode
    ? methodAccess === null
      ? // The `Object.prototype.method.call(x, k)` spelling converts its
        // first argument with ToObject in the method's body, which answers
        // its own TypeError for a missing value; only the member-call
        // spelling reads the receiver's member first.
        lowerer.lowerExpr(receiverNode)
      : checkerTypedReceiver(lowerer, receiverNode, lowerer.lowerExpr(receiverNode), method)
    : ({ kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc } as IrExpr);
  let receiverRef: IrExpr = receiver;
  if (isUnitType(receiver.type) || receiver.type.kind === "void") {
    if (!isSafeToDiscard(receiver)) stmts.push({ kind: "exprStmt", expr: receiver, loc });
  } else {
    const local = lowerer.declareHiddenLocal("%ownReceiver", receiver.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: receiver, loc });
    receiverRef = varRef(local.id, receiver.type, loc);
  }
  /* The member must exist to be called: a null-prototype dictionary has no
   * Object.prototype method, and an own non-callable member is no function
   * (Node's TypeError names the access, before the key is read). */
  if (methodAccess !== null && receiverRef.type.kind === "dyn") {
    stmts.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.requireOwnMethod",
        args: [
          receiverRef,
          { kind: "strLit", value: method, type: STRING, loc },
          {
            kind: "strLit",
            value: ts.getTextOfNode(methodAccess).replace(/\s+/g, ""),
            type: STRING,
            loc,
          },
        ],
        type: VOID,
        loc,
      },
      loc,
    });
  }
  // A typed handle in a program that adds properties to handles answers
  // from its own property table (scr_dyn_handle_props.c).
  const handleBox = boxedHandleReceiver(lowerer, receiverRef);
  const rawKey = keyNode ? lowerer.lowerExpr(keyNode) : null;
  let keyRef: IrExpr | null = rawKey;
  if (rawKey && (isUnitType(rawKey.type) || rawKey.type.kind === "void")) {
    if (!isSafeToDiscard(rawKey)) stmts.push({ kind: "exprStmt", expr: rawKey, loc: rawKey.loc });
  } else if (rawKey) {
    const local = lowerer.declareHiddenLocal("%ownKey", rawKey.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: rawKey, loc: rawKey.loc });
    keyRef = varRef(local.id, rawKey.type, loc);
  }
  for (const extra of extraNodes) {
    const effect = lowerer.lowerExpr(extra);
    if (!isSafeToDiscard(effect)) stmts.push({ kind: "exprStmt", expr: effect, loc: locOf(extra) });
  }
  let key: IrExpr | null = keyRef;
  /* A stream subclass instance's own hook is the stream state's property,
   * not a class-view copy: answer the own-property and enumerability probes
   * from there (the latter from the descriptor's enumerable flag). */
  if (
    receiverRef.type.kind === "object" &&
    keyRef?.kind === "strLit" &&
    (keyRef.value === "_flush" ||
      keyRef.value === "_final" ||
      keyRef.value === "_transform" ||
      keyRef.value === "_write" ||
      keyRef.value === "_writev")
  ) {
    const info = lowerer.classes.get(receiverRef.type.className);
    if (
      info !== undefined &&
      info.def.runtime !== true &&
      !info.fields.has(keyRef.value) &&
      lowerer.findMethodOn(info, `get:${keyRef.value}`) === null &&
      streamSidesOf(lowerer, info) !== null
    ) {
      return {
        kind: "seqExpr",
        stmts,
        result: {
          kind: "libCall",
          fn: enumerable ? "stream.hookEnumerable" : "stream.hookHas",
          args: [receiverRef, keyRef],
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      };
    }
  }
  if (
    lowerer.dynConvertible(receiverRef.type) &&
    keyRef &&
    (receiverRef.type.kind === "object" ||
      keyRef.type.kind === "symbol" ||
      keyRef.type.kind === "dyn" ||
      (keyRef.type.kind === "union" && lowerer.dynConvertible(keyRef.type)))
  ) {
    const result: IrExpr = {
      kind: "libCall",
      fn: enumerable ? "dyn.propertyIsEnumerableComputed" : "dyn.hasOwnComputed",
      args: [lowerer.coerceToExpected(receiverRef, DYN), lowerer.coerceToExpected(keyRef, DYN)],
      type: BOOL,
      loc,
    };
    return { kind: "seqExpr", stmts, result, type: BOOL, loc };
  }
  if (!keyNode || rawKey?.type.kind === "undefinedT" || rawKey?.type.kind === "void") {
    key = { kind: "strLit", value: "undefined", type: STRING, loc };
  } else if (rawKey?.type.kind === "nullT") {
    key = { kind: "strLit", value: "null", type: STRING, loc };
  } else if (key) {
    key = ownPropertyKey(lowerer, key);
  }
  if (!key || key.type.kind !== "string") {
    lowerer.noLowering("Object.prototype." + method + " with this property key", keyNode ?? call);
  }
  let result: IrExpr;
  const type = receiver.type;
  if (isUnitType(type) || type.kind === "void") {
    result = nodeThrowExpr(1, "", "Cannot convert undefined or null to object", BOOL, loc);
  } else if (type.kind === "record") {
    const shape = lowerer.shapes.get(type.shapeId);
    fencePerfEntryKeyWalk(lowerer, type, receiverNode ?? call, `Object.prototype.${method}`);
    if (isX509Type(lowerer, type)) {
      /* The receiver and the arguments were lowered above; only the answer
       * is left, so nothing here evaluates them a second time. */
      const answer = x509OwnKeyWalkAnswer(lowerer, method, call, loc);
      if (answer) return { kind: "seqExpr", stmts, result: answer, type: answer.type, loc };
      if (receiverNode !== undefined)
        fenceX509KeyWalk(lowerer, type, receiverNode, `Object.prototype.${method}`);
    }
    if (!shape || shape.tuple || shapeHasAccessorSlots(shape)) {
      lowerer.noLowering(
        "Object.prototype." + method + " over this record shape",
        receiverNode ?? call,
      );
    }
    // A null-prototype record (Object.groupBy) has no such method: Node
    // throws after evaluating the arguments.
    result = {
      kind: "call",
      callee: recordHasOwnHelper(lowerer, type.shapeId, loc),
      args: [receiverRef, key],
      type: BOOL,
      loc,
    };
    if (methodAccess && nullProtoRecordShape(lowerer, type)) {
      result = guardNullProto(
        receiverRef,
        type.shapeId,
        `${ts.getTextOfNode(methodAccess)} is not a function`,
        result,
        loc,
      );
    }
  } else if (type.kind === "dyn") {
    result = {
      kind: "libCall",
      fn: enumerable ? "dyn.propertyIsEnumerable" : "dyn.hasOwn",
      args: [receiverRef, key],
      type: BOOL,
      loc,
    };
  } else if (
    type.kind === "func" &&
    !enumerable &&
    isJsSourceFile(ts.getSourceFileOfNode(receiverNode ?? call)) &&
    canBoxFuncIntoDyn(
      type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    // A FUNCTION-typed JavaScript value answers hasOwnProperty from its
    // dynamic view: the closure's own-property table first, then `name` and
    // `length`, and nothing else. Compiled functions are strict-mode
    // function objects, whose `caller` and `arguments` own properties the
    // spec forbids, so those two answer false rather than the sloppy-mode
    // reflection V8 extends to non-strict functions. The function value is
    // boxed exactly like the `f.name`/`f.length` read in property-access.
    // propertyIsEnumerable keeps its refusal: the dynamic read does not
    // carry a function's own-property enumerable bits yet.
    const fnName = jsFuncNameOf(receiverNode ?? call, lowerer);
    const fnLength = lowerer.builtinFunctionIdentity(receiver).fnLength;
    const boxed: IrExpr = {
      kind: "dynFrom",
      value: receiverRef,
      type: DYN,
      ...(fnName !== null ? { fnName } : {}),
      ...(fnLength !== undefined ? { fnLength } : {}),
      loc,
    };
    // `prototype` is an own property of a function declaration, a function
    // expression, a generator and a class, and of no arrow, method or async
    // function. The dynamic probe answers it from the closure's property
    // table, which exists only once something created it and never holds a
    // generator's, so it would report the key absent where Node reports it
    // present. That one key keeps the refusal, at the probe that asks for
    // it; every other key has the answer described above.
    const surface = `Object.prototype.${method}("prototype") over a ${lowerer.fmt(type)} receiver`;
    const hint = "this probe does not answer a function value's own `prototype` yet";
    // A key known only at run time defers the refusal to the probe that
    // turns out to ask for `prototype`.
    const refusal = (): IrExpr => {
      const diag = noLoweringDiag(surface, locOf(receiverNode ?? call), hint);
      lowerer.runtimeFences.push(diag);
      const sf = ts.getSourceFileOfNode(call);
      const line = ts.getLineAndCharacterOfPosition(sf, diag.loc.start).line + 1;
      const slot = lowerer.declareHiddenLocal("%never", BOOL);
      slot.mutable = true;
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: slot.id, init: null, loc },
          {
            kind: "runtimeFence",
            code: diag.code,
            message: `${diag.message} [${diag.code} at ${diag.loc.file}:${line}]`,
            loc,
          },
        ],
        result: varRef(slot.id, BOOL, loc),
        diverges: true,
        type: BOOL,
        loc,
      };
    };
    const probe = (name: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "dyn.hasOwn",
      args: [boxed, name],
      type: BOOL,
      loc,
    });
    if (key.kind === "strLit") {
      if (key.value === "prototype") lowerer.noLowering(surface, receiverNode ?? call, hint);
      result = probe(key);
    } else {
      // The key is read twice (the test and the probe): hold its text.
      const text = lowerer.declareHiddenLocal("%ownKeyText", STRING);
      stmts.push({ kind: "varDecl", localId: text.id, init: key, loc });
      const held = varRef(text.id, STRING, loc);
      result = {
        kind: "ternary",
        cond: {
          kind: "strEq",
          negated: false,
          left: held,
          right: { kind: "strLit", value: "prototype", type: STRING, loc },
          type: BOOL,
          loc,
        },
        then: refusal(),
        else_: probe(held),
        type: BOOL,
        loc,
      };
    }
  } else if (type.kind === "string" || type.kind === "array") {
    const needleLocal = lowerer.declareHiddenLocal("%ownIndex", F64);
    stmts.push({
      kind: "varDecl",
      localId: needleLocal.id,
      init: { kind: "libCall", fn: "num.fromString", args: [key], type: F64, loc },
      loc,
    });
    const needle = varRef(needleLocal.id, F64, loc);
    const length: IrExpr =
      type.kind === "string"
        ? {
            kind: "strIntrinsic",
            method: "length",
            receiver: receiverRef,
            args: [],
            type: F64,
            loc,
          }
        : {
            kind: "arrIntrinsic",
            method: "length",
            receiver: receiverRef,
            args: [],
            type: F64,
            loc,
          };
    const inRange: IrExpr = { kind: "bin", op: "<", left: needle, right: length, type: BOOL, loc };
    const nonNegative: IrExpr = {
      kind: "bin",
      op: ">=",
      left: needle,
      right: { kind: "numLit", value: 0, type: F64, loc },
      type: BOOL,
      loc,
    };
    const integer: IrExpr = {
      kind: "bin",
      op: "===",
      left: needle,
      right: { kind: "libCall", fn: "math.floor", args: [needle], type: F64, loc },
      type: BOOL,
      loc,
    };
    const canonical: IrExpr = {
      kind: "strEq",
      negated: false,
      left: key,
      right: { kind: "toString", operand: needle, type: STRING, loc },
      type: BOOL,
      loc,
    };
    const present: IrExpr =
      type.kind === "string"
        ? { kind: "boolLit", value: true, type: BOOL, loc }
        : {
            kind: "bin",
            op: "===",
            left: {
              kind: "arrIntrinsic",
              method: "nextPresent",
              receiver: receiverRef,
              args: [needle],
              type: F64,
              loc,
            },
            right: needle,
            type: BOOL,
            loc,
          };
    const no: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
    const indexOwn = [inRange, integer, canonical, present].reduce<IrExpr>(
      (left, right) => ({ kind: "logical", op: "&&", left, right, type: BOOL, loc }),
      nonNegative,
    );
    const lengthOwn: IrExpr = !enumerable
      ? {
          kind: "strEq",
          negated: false,
          left: key,
          right: { kind: "strLit", value: "length", type: STRING, loc },
          type: BOOL,
          loc,
        }
      : no;
    result = { kind: "logical", op: "||", left: lengthOwn, right: indexOwn, type: BOOL, loc };
  } else if (handleBox) {
    if (enumerable)
      result = {
        kind: "libCall",
        fn: "dyn.propertyIsEnumerable",
        args: [handleBox, key],
        type: BOOL,
        loc,
      };
    else result = { kind: "libCall", fn: "dyn.hasOwn", args: [handleBox, key], type: BOOL, loc };
  } else if (
    type.kind === "f64" ||
    type.kind === "bool" ||
    type.kind === "bigint" ||
    type.kind === "symbol"
  ) {
    result = { kind: "boolLit", value: false, type: BOOL, loc };
  } else {
    lowerer.noLowering(
      "Object.prototype." + method + " over a " + lowerer.fmt(type) + " receiver",
      receiverNode ?? call,
    );
  }
  return { kind: "seqExpr", stmts, result, type: BOOL, loc };
}

/** Object.prototype.isPrototypeOf on a statically typed receiver: the
 * receiver and the argument become checked-dynamic values, the runtime
 * walks the argument's prototype chain comparing each link with the receiver
 * by identity, and a nullish receiver throws Node's ToObject TypeError. A
 * dyn receiver keeps the shared dispatch (whose prepared callee read sees a
 * shadowing own member), and a receiver type that declares its own member
 * never reaches this lowering (isStdlibMember is false). */
function lowerStaticIsPrototypeOfCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    access.name.text !== "isPrototypeOf" ||
    call.questionDotToken ||
    access.questionDotToken ||
    call.arguments.nodes.length > 1 ||
    call.arguments.nodes.some(ts.isSpreadElement) ||
    !lowerer.isStdlibMember(access)
  )
    return null;
  const receiver = tryLowerExpression(lowerer, access.expression);
  if (
    !receiver ||
    receiver.type.kind === "dyn" ||
    receiver.type.kind === "void" ||
    !lowerer.dynConvertible(receiver.type)
  )
    return null;
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  const local = lowerer.declareHiddenLocal("%protoReceiver", receiver.type);
  stmts.push({ kind: "varDecl", localId: local.id, init: receiver, loc });
  const argument = call.arguments.nodes[0];
  const result: IrExpr = {
    kind: "libCall",
    fn: "dyn.isPrototypeOf",
    args: [
      lowerer.coerceToExpected(varRef(local.id, receiver.type, loc), DYN),
      argument ? lowerer.lowerExprExpecting(argument, DYN) : dynUndefinedExpr(loc),
    ],
    type: BOOL,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: BOOL, loc };
}

function lowerObjectPrototypeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.name.text !== "call" || !ts.isPropertyAccessExpression(access.expression)) return null;
  const method = access.expression;
  const prototype = method.expression;
  if (
    method.name.text !== "toString" ||
    !ts.isPropertyAccessExpression(prototype) ||
    prototype.name.text !== "prototype" ||
    !lowerer.isStdlibGlobal(prototype.expression, "Object") ||
    !lowerer.isStdlibMember(method) ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  const loc = locOf(call);
  if (call.arguments.nodes.length === 0)
    return { kind: "strLit", value: "[object Undefined]", type: STRING, loc };
  const receiverNode = call.arguments.nodes[0]!;
  const immediate = immediateObjectTagReceiver(lowerer, receiverNode);
  const receiver = immediate?.effect ?? lowerer.lowerExpr(receiverNode);
  // A function that returns a promise or a generator can be an async or a
  // generator function, whose tag names its kind (AsyncFunction,
  // GeneratorFunction, AsyncGeneratorFunction), or an ordinary function that
  // returns one: the function value tells them apart at run time. Every
  // other function is "Function", folded.
  const kindTagged =
    immediate === null &&
    receiver.type.kind === "func" &&
    (receiver.type.ret.kind === "promise" || receiver.type.ret.kind === "generator");
  // A perf entry's tag comes from the entryType it holds (below), not from
  // its record shape, which the plain-record rule would answer as Object.
  const perfEntry = receiver.type.kind === "record" && isPerfEntryType(lowerer, receiver.type);
  const tag =
    immediate?.tag ?? (kindTagged || perfEntry ? null : objectToStringTag(lowerer, receiver.type));
  if (tag === null && immediate === null && !kindTagged && call.arguments.nodes.length === 1) {
    const classTag = classObjectTag(lowerer, receiver, receiverNode);
    if (classTag) return classTag;
  }
  // A generator object answers its tag through its checked capsule.
  if (
    tag === null &&
    !kindTagged &&
    !perfEntry &&
    receiver.type.kind !== "dyn" &&
    receiver.type.kind !== "generator"
  ) {
    lowerer.noLowering(
      "Object.prototype.toString.call over a " + lowerer.fmt(receiver.type) + " receiver",
      receiverNode,
    );
  }
  const stmts: IrStmt[] = [];
  let ref: IrExpr = receiver;
  if (isUnitType(receiver.type) || receiver.type.kind === "void") {
    if (!isSafeToDiscard(receiver)) stmts.push({ kind: "exprStmt", expr: receiver, loc });
  } else {
    const local = lowerer.declareHiddenLocal("%objectTagReceiver", receiver.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: receiver, loc });
    ref = varRef(local.id, receiver.type, loc);
  }
  for (const extra of call.arguments.nodes.slice(1)) {
    stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(extra), loc: locOf(extra) });
  }
  const result: IrExpr =
    tag !== null
      ? { kind: "strLit", value: "[object " + tag + "]", type: STRING, loc }
      : perfEntry && receiver.type.kind === "record"
        ? perfEntryTag(lowerer, ref, receiver.type, loc)
        : {
            kind: "libCall",
            fn: "dyn.objectTag",
            args: [
              ref.type.kind === "generator" || kindTagged
                ? lowerer.coerceToExpected(ref, DYN)
                : ref,
            ],
            type: STRING,
            loc,
          };
  return { kind: "seqExpr", stmts, result, type: STRING, loc };
}

/** Function.call evaluates all arguments before RequireObjectCoercible and
 * ToString. Stabilize them before reusing the ordinary string method lowering,
 * so a boxed nullish receiver or a coercion hook cannot reorder effects. */
function lowerDynamicStringPrototypeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  methodAccess: ts.PropertyAccessExpression,
  receiver: IrExpr,
  method: string,
): IrExpr | null {
  const loc = locOf(call);
  const receiverLocal = lowerer.declareHiddenLocal("%stringCallReceiver", receiver.type);
  const stmts: IrStmt[] = [{ kind: "varDecl", localId: receiverLocal.id, init: receiver, loc }];
  const receiverRef = varRef(receiverLocal.id, receiver.type, loc);
  const converted: IrExpr = {
    kind: "ternary",
    cond: { kind: "dynTest", test: "nullish", value: receiverRef, type: BOOL, loc },
    then: nodeThrowExpr(
      1,
      "",
      `String.prototype.${method} called on null or undefined`,
      STRING,
      loc,
    ),
    else_: { kind: "libCall", fn: "dyn.toStringCoerce", args: [receiverRef], type: STRING, loc },
    type: STRING,
    loc,
  };
  const overrides: { node: ts.Expression; previous: IrExpr | undefined }[] = [];
  try {
    for (const node of call.arguments.nodes.slice(1)) {
      const undefinedValue = lowerStaticallyUndefinedArgument(lowerer, node);
      const value = undefinedValue ?? lowerer.lowerExpr(node);
      let ref: IrExpr;
      if (undefinedValue || isUnitType(value.type) || value.type.kind === "void") {
        stmts.push({ kind: "exprStmt", expr: value, loc: value.loc });
        const nullUnit = !undefinedValue && value.type.kind === "nullT";
        ref = {
          kind: "unitLit",
          unit: nullUnit ? "null" : "undefined",
          type: nullUnit ? value.type : UNDEFINED_T,
          loc: value.loc,
        };
      } else {
        const local = lowerer.declareHiddenLocal("%stringCallArg", value.type);
        stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
        ref = varRef(local.id, value.type, value.loc);
      }
      overrides.push({ node, previous: lowerer.chainRecvByNode.get(node) });
      lowerer.chainRecvByNode.set(node, ref);
    }
    const result = lowerStringMethodCallWithOptionalArgs(
      lowerer,
      call,
      methodAccess,
      () => converted,
      call.arguments.nodes.slice(1),
    );
    return result ? { kind: "seqExpr", stmts, result, type: result.type, loc } : null;
  } finally {
    for (const override of overrides) {
      if (override.previous) lowerer.chainRecvByNode.set(override.node, override.previous);
      else lowerer.chainRecvByNode.delete(override.node);
    }
  }
}

function lowerStringPrototypeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.name.text !== "call" || !ts.isPropertyAccessExpression(access.expression)) return null;
  const methodAccess = access.expression;
  const prototypeAccess = methodAccess.expression;
  // The Annex B CreateHTML methods, substr, concat and the locale-cased pair
  // lower only as EXTRA_STRING_METHODS; a `.call` reaches the same lowering
  // with the receiver as its first argument.
  const extraMethod = EXTRA_STRING_METHODS.has(methodAccess.name.text);
  if (
    !ts.isPropertyAccessExpression(prototypeAccess) ||
    prototypeAccess.name.text !== "prototype" ||
    !ts.isIdentifier(prototypeAccess.expression) ||
    prototypeAccess.expression.text !== "String" ||
    (!extraMethod &&
      !Object.hasOwn(STR_METHODS, methodAccess.name.text) &&
      !STRING_INDEX_METHODS.has(methodAccess.name.text)) ||
    !lowerer.isStdlibMember(methodAccess)
  )
    return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const entry = STR_METHODS[methodAccess.name.text];
  const indexMethod = STRING_INDEX_METHODS.has(methodAccess.name.text)
    ? (methodAccess.name.text as "at" | "codePointAt")
    : null;
  const resultType = extraMethod
    ? STRING
    : indexMethod
      ? lowerer.withUndefinedArmOf(indexMethod === "at" ? STRING : F64)
      : entry?.result;
  if (!resultType) return null;
  const method =
    methodAccess.name.text === "trimStart"
      ? "trimLeft"
      : methodAccess.name.text === "trimEnd"
        ? "trimRight"
        : methodAccess.name.text;
  const loc = locOf(call);
  const nullishError = nodeThrowExpr(
    1,
    "",
    `String.prototype.${method} called on null or undefined`,
    resultType,
    loc,
  );
  const receiverNode = call.arguments.nodes[0];
  if (!receiverNode) return nullishError;
  // Receiver coercion runs after .call has evaluated its arguments; keep
  // contextual wrapper lowering on forms without later method arguments.
  const immediateWrapper =
    entry?.maxArgs === 0 && call.arguments.nodes.length === 1
      ? immediatePrimitiveWrapperToString(lowerer, receiverNode)
      : null;
  const receiverValue = immediateWrapper ?? lowerer.lowerExpr(receiverNode);
  const receiverType = receiverValue.type;
  const nullish =
    isUnitType(receiverType) ||
    receiverType.kind === "void" ||
    (receiverType.kind === "union" &&
      (lowerer.unions
        .get(receiverType.unionId)
        ?.arms.every((arm) => isUnitType(arm) || arm.kind === "void") ??
        false));
  if (nullish) {
    const values = [
      receiverValue,
      ...call.arguments.nodes.slice(1).map((arg) => lowerer.lowerExpr(arg)),
    ];
    return {
      kind: "seqExpr",
      stmts: values
        .filter((value) => !isSafeToDiscard(value))
        .map((value) => ({ kind: "exprStmt", expr: value, loc: value.loc })),
      result: nullishError,
      type: resultType,
      loc,
    };
  }
  if (receiverType.kind === "dyn") {
    return lowerDynamicStringPrototypeCall(lowerer, call, methodAccess, receiverValue, method);
  }
  // A symbol receiver is no String wrapper, and every method admitted above
  // begins with ToString(this): Node throws
  // "TypeError: Cannot convert a Symbol value to a string" after evaluating
  // the arguments. The dynamic string-method lowering performs exactly that
  // conversion, in that order.
  if (receiverType.kind === "symbol") {
    return lowerDynamicStringPrototypeCall(
      lowerer,
      call,
      methodAccess,
      lowerer.coerceToExpected(receiverValue, DYN),
      method,
    );
  }
  const padding = entry?.method === "padStart" || entry?.method === "padEnd";
  const scalar =
    receiverType.kind === "string" ||
    receiverType.kind === "f64" ||
    receiverType.kind === "bool" ||
    receiverType.kind === "bigint" ||
    (receiverType.kind === "union" &&
      (lowerer.unions
        .get(receiverType.unionId)
        ?.arms.every(
          (arm) =>
            arm.kind === "string" ||
            arm.kind === "f64" ||
            arm.kind === "bool" ||
            arm.kind === "bigint",
        ) ??
        false));
  // Other methods convert object receivers before lowering their arguments;
  // padding uses a helper that delays conversion until every argument is ready.
  if (extraMethod) {
    // Only the receivers the typed extra-method lowering already accepts: a
    // scalar converts without running code, and the checked-dynamic receiver
    // took the branch above. An object receiver's ToString can run user code,
    // which `Function.call` orders after every argument, so it keeps its fence.
    if (!scalar) {
      lowerer.noLowering(
        `String.prototype.${methodAccess.name.text}.call with ${lowerer.fmt(receiverType)} receivers`,
        call,
      );
    }
    const receiver = lowerer.ensureString(receiverValue, receiverNode);
    return lowerExtraStringMethodCall(
      lowerer,
      call,
      methodAccess.name.text,
      receiver,
      receiverNode,
      call.arguments.nodes.slice(1),
    );
  }
  const objectWithoutMethodArgs =
    entry?.maxArgs === 0 &&
    call.arguments.nodes.length === 1 &&
    (receiverType.kind === "record" ||
      receiverType.kind === "array" ||
      receiverType.kind === "object");
  if (padding && !scalar && lowerer.dynConvertible(receiverType)) {
    return lowerStringPaddingCall(
      lowerer,
      call,
      entry.method as "padStart" | "padEnd",
      lowerer.coerceToExpected(receiverValue, DYN),
      receiverNode,
      call.arguments.nodes.slice(1),
    );
  }
  if (!scalar && !objectWithoutMethodArgs) {
    lowerer.noLowering(
      `String.prototype.${methodAccess.name.text}.call with ${lowerer.fmt(receiverType)} receivers`,
      call,
    );
  }
  if (indexMethod)
    return lowerStringIndexCall(
      lowerer,
      call,
      indexMethod,
      receiverValue,
      receiverNode,
      call.arguments.nodes.slice(1),
    );
  if (!entry) return null;
  if (padding) {
    return lowerStringPaddingCall(
      lowerer,
      call,
      entry.method as "padStart" | "padEnd",
      receiverValue,
      receiverNode,
      call.arguments.nodes.slice(1),
    );
  }
  if (entry.method === "split") {
    return lowerStringSplitCall(
      lowerer,
      call,
      receiverValue,
      receiverNode,
      call.arguments.nodes.slice(1),
    );
  }
  const receiver = lowerer.ensureString(receiverValue, receiverNode);
  return lowerStringMethodCallWithOptionalArgs(
    lowerer,
    call,
    methodAccess,
    () => receiver,
    call.arguments.nodes.slice(1),
  );
}

/** ToNumber of a union of strings, numbers, booleans, null and undefined, as
 * `Number(value)` converts it; null for other types. Unary `+` takes it too:
 * the two conversions differ only for BigInt, which such unions don't hold. */
export function lowerPrimitiveUnionNumber(
  lowerer: Lowerer,
  arg: IrExpr,
  node: ts.Expression,
  loc: SrcLoc,
): IrExpr | null {
  return (
    lowerOptionalStringNumber(lowerer, arg, loc) ?? lowerScalarUnionNumber(lowerer, arg, node, loc)
  );
}

function lowerOptionalStringNumber(
  lowerer: Lowerer,
  arg: IrExpr,
  loc: SrcLoc,
  fn: "num.fromString" | "num.parseFloat" = "num.fromString",
  label = "number",
): IrExpr | null {
  if (arg.type.kind !== "union") return null;
  const def = lowerer.unions.get(arg.type.unionId);
  if (!def || def.arms.length !== 2) return null;
  const stringTag = lowerer.armTag(arg.type.unionId, STRING);
  const undefinedTag = lowerer.armTag(arg.type.unionId, UNDEFINED_T);
  if (stringTag < 0 || undefinedTag < 0) return null;
  const key = `${label}.optionalString:${arg.type.unionId}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%${label}.optionalString`, key);
    lowerer.valueHelpers.set(key, helper);
    const value = varRef("value.0", arg.type, loc);
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "value.0", name: "value", type: arg.type }],
      returnType: F64,
      locals: [{ id: "value.0", name: "value", type: arg.type, mutable: false }],
      body: [
        {
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: arg.type.unionId,
            tag: undefinedTag,
            negated: false,
            value,
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "return",
              value: {
                kind: "bin",
                op: "/",
                left: { kind: "numLit", value: 0, type: F64, loc },
                right: { kind: "numLit", value: 0, type: F64, loc },
                type: F64,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn,
            args: [
              {
                kind: "unionNarrow",
                unionId: arg.type.unionId,
                tag: stringTag,
                value,
                type: STRING,
                loc,
              },
            ],
            type: F64,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [arg], type: F64, loc };
}

/** `s[Symbol.iterator]()` on a string-typed receiver: the generator over
 * its code points. On an `Iterable<T>` value (`Iterable<SegmentData>` in a
 * union with another iterable, an option's segment function): GetIterator
 * over the current arm, the same interned helper for-of and spread open —
 * the answer is the canonical iterator, so `.next()` reads like any other.
 * Null for other element calls. */
function lowerStringIteratorCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.ElementAccessExpression,
): IrExpr | null {
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    lowerer.stdlibGlobalMember(key, "Symbol") !== "iterator"
  )
    return null;
  const receiverT = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  const iterable = receiverT ? iterableUnionOf(lowerer, receiverT) : null;
  if (iterable) return iterableGenerator(lowerer, lowerer.lowerExpr(access.expression), iterable);
  if (receiverT?.kind !== "string") return null;
  const type = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (type?.kind !== "generator") return null;
  const receiver = lowerer.lowerExpr(access.expression);
  const value = lowerStringIteratorValue(lowerer, receiver, type, locOf(call));
  if (!value) lowerer.unsupported("SC1090", call, "this string iterator type");
  return value;
}

/** `sp[Symbol.iterator]()` on a URLSearchParams receiver: Node makes
 * URLSearchParams.prototype[Symbol.iterator] the same function as
 * entries(), so the call answers the live pair iterator the checked-
 * dynamic view's entries() does (appends made after it was created are
 * visited). Null for other element calls. */
function lowerSearchParamsIteratorElementCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.ElementAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    lowerer.stdlibGlobalMember(key, "Symbol") !== "iterator"
  )
    return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "searchParams") return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const loc = locOf(call);
  return {
    kind: "dynInvoke",
    recv: lowerer.coerceInto(access.expression, lowerer.lowerExpr(access.expression), DYN),
    method: "entries",
    calleeName: v8CalleeText(access),
    args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
    type: DYN,
    loc,
  };
}

/** Iterator types with checked runtime receivers, whose helper calls lower
 * in lowerGeneratorHelperCall. */
const CHECKED_ITERATOR_TYPES = new Set(["MapIterator", "SetIterator"]);
const ITERATOR_HELPER_METHODS = new Set([
  "map",
  "filter",
  "take",
  "drop",
  "flatMap",
  "toArray",
  "forEach",
  "reduce",
  "some",
  "every",
  "find",
]);

/** A call expression, through parentheses: its value has no other holder. */
function isFreshCallResult(node: ts.Expression): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isCallExpression(e);
}

/** A METHOD call on a union receiver, JavaScript-exact. Two shapes:
 *
 * - Every arm declares the member (`OAuthAuth | ApiKeyAuth` both `login`):
 *   no single static signature picks an arm, and JavaScript does not pick one
 *   either — it reads the property off the value and calls it. Box the
 *   receiver into the checked-dynamic value and lower the read and the call
 *   dynamically, so the member lookup and the call stay checked (a missing
 *   member throws V8's own TypeError) and the result crosses back through the
 *   expected type's checked conversion.
 *
 * - A PRIMITIVE arm declares the member (a string's `split` in `string |
 *   number`, the checker's type of a destructured JS array literal like
 *   `for (const [day, regions] of [[0, "AG AS"], [5, "MV"]])`): the dynamic
 *   tier cannot run a primitive's own prototype methods, so the call is
 *   dispatched on that arm's runtime tag to the same static lowering a bare
 *   primitive receiver gets (the string and regex method tables, the number
 *   and boolean methods). Every other arm falls through to the dynamic call:
 *   an object/record arm keeps its checked member read, and an arm that does
 *   not declare the member answers the dynamic missing-member TypeError —
 *   exactly Node's `regions.split is not a function` — before arguments
 *   evaluate, as JavaScript reads the member first.
 *
 * Null for anything else, leaving the method-call fence in place. */

/** A mutating array method on a union of an array (or checked-dynamic
 * array) and a unit: `xs.at(-1).push(v)` is `T[] | undefined` in
 * JavaScript. Node reads the member before the argument list evaluates: the
 * unit arm throws its member-read TypeError and the call's arguments never
 * run, while the array arm mutates. Each arm keeps its own lowering (the array
 * arm re-lowers under the tag that proved it, a checked-dynamic arm rides
 * the dynamic call). */
function lowerUnionArrayMutationCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  if (!UNION_MUTATING_METHODS.has(access.name.text)) return null;
  const value = tryLowerExpression(lowerer, access.expression);
  if (value?.type.kind !== "union") return null;
  const union = lowerer.unions.get(value.type.unionId);
  if (!union || !lowerer.dynConvertible(value.type)) return null;
  const loc = locOf(call);
  const dynCall = (receiver: IrExpr): IrExpr => {
    const member: IrExpr = {
      kind: "dynKeyGet",
      value: receiver,
      key: { kind: "strLit", value: access.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
    return {
      kind: "dynCall",
      callee: member,
      receiver,
      calleeName: v8CalleeText(access),
      args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    };
  };
  const unitArms = union.arms.filter(isUnitType);
  if (unitArms.length > 0) {
    const presentArms = union.arms.filter((arm) => !isUnitType(arm));
    if (
      presentArms.length > 0 &&
      presentArms.every(
        (arm) =>
          arm.kind === "array" ||
          arm.kind === "dyn" ||
          arm.kind === "object" ||
          arm.kind === "record",
      ) &&
      UNION_MUTATING_METHODS.has(access.name.text)
    ) {
      const resultType = lowerer.irTypeOf(call);
      const unionType = value.type;
      const source = lowerer.declareHiddenLocal("%unionReceiver", unionType);
      const sourceRef = (): IrExpr => ({
        kind: "varRef",
        localId: source.id,
        type: unionType,
        loc,
      });
      // The checker's arm each IR arm came from, for the static lowering
      // the array arm re-enters under its tag.
      const receiverTs = lowerer.typeOf(access.expression);
      const parts = receiverTs.isUnionType() ? ts.constituentTypes(receiverTs) : [receiverTs];
      const declaredArm = (arm: IrType): ts.Type | null => {
        const key = typeKey(arm);
        for (const part of parts) {
          const mapped = lowerer.mapTypeOf(part);
          if (mapped !== null && typeKey(mapped) === key) return part;
        }
        return null;
      };
      const armValue = (arm: IrType, tag: number): IrExpr => {
        const narrowed: IrExpr = {
          kind: "unionNarrow",
          unionId: unionType.unionId,
          tag,
          value: sourceRef(),
          type: arm,
          loc,
        };
        if (arm.kind === "array") {
          const declared = declaredArm(arm);
          const previous =
            declared === null ? undefined : lowerer.chainNarrowedType.get(access.expression);
          if (declared !== null) lowerer.chainNarrowedType.set(access.expression, declared);
          try {
            const lowered = lowerer.withExpressionOverride(access.expression, narrowed, () =>
              lowerer.lowerExpr(call),
            );
            // The branch answers the call's own result type: an `any` result
            // (a checked-dynamic arm's member makes the checker type any)
            // still takes the array's unboxed value, so it is boxed here.
            return lowerer.coerceToExpected(lowered, resultType);
          } finally {
            if (declared !== null) {
              if (previous === undefined) lowerer.chainNarrowedType.delete(access.expression);
              else lowerer.chainNarrowedType.set(access.expression, previous);
            }
          }
        }
        // A checked-dynamic, object or record arm: the dynamic call keeps
        // the member lookup and the call checked, and answers its result
        // through the checked conversion.
        const called = dynCall(lowerer.coerceToExpected(narrowed, DYN));
        return resultType.kind === "dyn" ? called : lowerer.coerceToExpected(called, resultType);
      };
      let result: IrExpr | null = null;
      for (let tag = union.arms.length - 1; tag >= 0; tag--) {
        const arm = union.arms[tag]!;
        // GetValue of the member reference runs before the argument list,
        // so a unit arm throws the member-read TypeError and the call's
        // arguments never evaluate, exactly Node's order.
        const branch: IrExpr = isUnitType(arm)
          ? nullishReadTypeError(
              arm.kind === "nullT" ? "null" : "undefined",
              access.name.text,
              resultType,
              loc,
            )
          : armValue(arm, tag);
        result =
          result === null
            ? branch
            : {
                kind: "ternary",
                cond: {
                  kind: "unionIsTag",
                  unionId: unionType.unionId,
                  tag,
                  negated: false,
                  value: sourceRef(),
                  type: BOOL,
                  loc,
                },
                then: branch,
                else_: result,
                type: resultType,
                loc,
              };
      }
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: source.id, init: value, loc }],
        result: result!,
        type: resultType,
        loc,
      };
    }
  }
  return null;
}

/** `x.m(...)` where `m` is an OPTIONAL function member (`F | undefined`) on a
 * statically-typed receiver, or a name the receiver's type does not declare at
 * all in a JavaScript file. Node reads the member and calls it with the
 * receiver as `this`; a missing member is the runtime's
 * "<callee> is not a function" TypeError. Lowering it as a checked-dynamic
 * call answers exactly that — and it is what a part-API object with its own
 * `bind`/`call`/`apply` method needs (the Tooltip `content.bind(el, part)`
 * shape), instead of a name-based refusal. */
function lowerOptionalMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const name = access.name.text;
  const propSym = lowerer.checker.getPropertyOfType(lowerer.typeOf(access.expression), name);
  if (propSym !== undefined) {
    const member = lowerer.checker.getTypeOfSymbol(propSym);
    if (member === undefined) return null;
    const nonNullable = lowerer.checker.getNonNullableType(member);
    if (nonNullable === undefined) return null;
    if (lowerer.checker.getCallSignatures(nonNullable).length === 0) return null;
    if (nonNullable.id === member.id) return null; /* not optional */
  } else if (!isJsSourceFile(ts.getSourceFileOfNode(call))) {
    return null;
  } else if (lowerer.mapTypeOf(lowerer.typeOf(access.expression)) == null) {
    // A receiver the type mapper cannot place — an untyped read in package
    // JavaScript, say — keeps the method-call fence. The package body lowers
    // a second time with its reads typed by the record at the call, which is
    // where a member's kind (a number's toFixed, a Date's toISOString)
    // becomes a static call. Admitting the checked-dynamic read here would
    // lose that kind and call a non-function on the boxed value.
    return null;
  }
  // A UNION receiver keeps the existing dispatch fence: a primitive method
  // that only one arm carries must stay the named unsupported-operation
  // diagnostic (a checked-dynamic call cannot run a string's own methods, so
  // it would throw where Node answers). The union path decides.
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind === "union") return null;
  const value = tryLowerExpression(lowerer, access.expression);
  if (!value || value.type.kind === "union" || !lowerer.dynConvertible(value.type)) return null;
  const loc = locOf(call);
  const boxed = lowerer.coerceToExpected(value, DYN);
  const local = lowerer.declareHiddenLocal("%optionalReceiver", DYN);
  const receiver: IrExpr = { kind: "varRef", localId: local.id, type: DYN, loc };
  const member: IrExpr = {
    kind: "dynKeyGet",
    value: receiver,
    key: { kind: "strLit", value: name, type: STRING, loc },
    type: DYN,
    loc,
  };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: boxed, loc }],
    result: {
      kind: "dynCall",
      callee: member,
      receiver,
      calleeName: v8CalleeText(access),
      args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** The member names whose stored function values can read their call
 * receiver, found in one pass over the program: an object-literal method, a
 * non-arrow function spelling `this`, a function reference, and the same
 * values assigned to `value.name = ...` (or `value["name"] = ...`) after the
 * object is built. Such a value called as `value.name()` sees `value` as
 * `this` in JavaScript, which the static field call (no receiver) cannot
 * pass, so a call through a field of that name keeps the checked union
 * dispatch. One pass, cached per lowering pass: the answer is a function of
 * the whole program, not of one union or call site. */
function membersWithReceiverReadingValues(lowerer: Lowerer): ReadonlySet<string> {
  const cached = lowerer.memberReceiverReads;
  if (cached !== null) return cached;
  const members = new Set<string>();
  let open = false;
  const nameOf = (node: ts.Node | undefined): string | null => {
    if (node === undefined) return null;
    // A computed property name counts when it spells a literal: `{ ["run"]:
    // function () { … } }` declares the member `run`, exactly as an
    // uncomputed name does. Any other expression names no member here.
    if (ts.isComputedPropertyName(node))
      return ts.isStringLiteralLike(node.expression) || ts.isNumericLiteral(node.expression)
        ? node.expression.text
        : null;
    return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : null;
  };
  const spellsThis = (expression: ts.Expression): boolean => {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      // A nested plain function has its own receiver; an arrow keeps the
      // enclosing one, so only the plain functions stop the walk.
      if (
        ts.isFunctionExpression(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node)
      )
        return;
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        found = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(expression, visit);
    return found;
  };
  const readsReceiver = (value: ts.Expression): boolean => {
    if (ts.isArrowFunction(value)) return false;
    if (ts.isFunctionExpression(value)) return spellsThis(value);
    // A reference to a function, or any value the scan cannot name.
    return true;
  };
  /** The member names an element-access key can spell, or null when the
   * checker cannot name it. A literal spells itself; a constant binding
   * (`const key = "run"`, also through an alias) carries the literal in its
   * TYPE, not its syntax; a union of literals names each one. */
  const constantKeyNames = (expression: ts.Expression): readonly string[] | null => {
    let node = expression;
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertion(node) ||
      ts.isNonNullExpression(node)
    )
      node = node.expression;
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [node.text];
    const type = lowerer.checker.getTypeAtLocation(node);
    if (type === undefined) return null;
    const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
    const names: string[] = [];
    for (const part of parts) {
      if (part.isStringLiteralType()) names.push(part.value);
      else if (part.isNumberLiteralType()) names.push(String(part.value));
      else return null;
    }
    return names.length > 0 ? names : null;
  };
  /** The names a computed member key declares, by the property node the
   * checker's object type lists. A constant key spelled by an identifier
   * (`const key = "run"; { [key]: … }`) has no literal in its expression,
   * but its property's symbol still carries the name. */
  const declaredComputedNames = (
    literal: ts.ObjectLiteralExpression,
  ): ReadonlyMap<ts.Node, string> => {
    const names = new Map<ts.Node, string>();
    const type = lowerer.checker.getTypeAtLocation(literal);
    if (type === undefined) return names;
    for (const symbol of lowerer.checker.getPropertiesOfType(type)) {
      const name = ts.symbolName(symbol);
      for (const declaration of symbol.declarations ?? []) names.set(declaration, name);
    }
    return names;
  };
  for (const sf of lowerer.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      if (ts.isObjectLiteralExpression(node)) {
        // Only an object with a computed key the syntax cannot read needs
        // the checker's property names.
        const unresolved = node.properties.nodes.some(
          (property) =>
            ts.isComputedPropertyName((property as { name?: ts.Node }).name) &&
            nameOf((property as { name?: ts.Node }).name) === null,
        );
        const declared = unresolved ? declaredComputedNames(node) : null;
        for (const property of node.properties.nodes) {
          const name =
            nameOf((property as { name?: ts.Node }).name) ?? declared?.get(property) ?? null;
          if (name === null) {
            // A computed member the checker cannot name could be any
            // member of the object at run time.
            if (ts.isComputedPropertyName((property as { name?: ts.Node }).name)) open = true;
            continue;
          }
          if (ts.isPropertyAssignment(property)) {
            if (readsReceiver(property.initializer)) members.add(name);
          } else if (ts.isSpreadAssignment(property)) {
            // A spread can carry the member from anywhere.
            continue;
          } else {
            // A method, an accessor, a shorthand or an unknown member form.
            members.add(name);
          }
        }
        return undefined;
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        const left = node.left;
        if (ts.isPropertyAccessExpression(left)) {
          if (readsReceiver(node.right)) members.add(left.name.text);
        } else if (ts.isElementAccessExpression(left)) {
          const names = constantKeyNames(left.argumentExpression);
          if (names === null) open = true;
          else if (readsReceiver(node.right)) for (const name of names) members.add(name);
        }
      }
      return undefined;
    });
  }
  lowerer.memberReceiverReads = members;
  lowerer.memberReceiverReadsOpen = open;
  return members;
}

/** A call through a FUNCTION-VALUED FIELD that every arm of a union of
 * records declares (`options.generation ? options.generation() : -1`, where
 * both option shapes carry `generation?: () => number`). The member is no
 * arm's method: JavaScript reads the property and calls the value, which is
 * the static call a record receiver gets. Lowered as one shared-typed
 * member read (unionDisc) narrowed to the call's function type, instead of
 * boxing the receiver into the checked-dynamic tier the union METHOD
 * dispatch uses. Null where the member could be a method (a class arm), the
 * arms disagree on its field type, or the call site's narrowed type is not
 * a single function. */
function lowerUnionRecordFieldCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  value: IrExpr & { type: IrType & { kind: "union" } },
): IrExpr | null {
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const def = lowerer.unions.get(value.type.unionId);
  const name = access.name.text;
  if (!def || def.arms.length < 2) return null;
  let fieldType: IrType | null = null;
  for (const arm of def.arms) {
    if (arm.kind !== "record") return null;
    const shape = lowerer.shapes.get(arm.shapeId);
    // An accessor slot is no property of the value's layout: keep the
    // checked dispatch for it.
    if (shape === undefined || shapeHasAccessorSlots(shape)) return null;
    const field = shape.fields.find((f) => f.name === name);
    if (field === undefined) return null;
    if (fieldType === null) fieldType = field.type;
    else if (!typeEquals(fieldType, field.type)) return null;
  }
  // Every arm must DECLARE the member as a property: a method (a class
  // member, an interface method) keeps the checked union dispatch.
  const declared = lowerer.typeOf(access.expression);
  const parts = declared.isUnionType() ? ts.constituentTypes(declared) : [declared];
  for (const arm of def.arms) {
    const key = typeKey(arm);
    const part = parts.find((p) => {
      const mapped = lowerer.mapTypeOf(p);
      return mapped !== null && typeKey(mapped) === key;
    });
    if (part === undefined) return null;
    const prop = lowerer.checker.getPropertyOfType(part, name);
    const decl = prop?.valueDeclaration ?? prop?.declarations?.[0];
    if (prop === undefined || decl === undefined) return null;
    if (
      decl.kind === ts.SyntaxKind.MethodDeclaration ||
      decl.kind === ts.SyntaxKind.MethodSignature
    )
      return null;
    const signatures = lowerer.checker.getCallSignatures(
      lowerer.checker.getNonNullableType(lowerer.checker.getTypeOfSymbol(prop)),
    );
    if (signatures.length === 0) return null;
    // A call signature that declares a `this` parameter receives its
    // receiver from the call expression. JavaScript binds the record:
    // `value.run()` calls `run` with `this === value`. The static call
    // below reads the function value and calls it with no receiver, so a
    // function that reads `this` would see undefined — the checked union
    // dispatch boxes the record and passes it. Keep that dispatch.
    if (signatures.some((signature) => signature.getThisParameter() !== undefined)) return null;
  }
  if (fieldType === null) return null;
  // The signature says nothing about a `this` parameter, but a value the
  // program stores in a member of this name may still read its receiver — a
  // method, a non-arrow function spelling `this`, a reference, including one
  // assigned after the object was built. Then `value.name()` runs with
  // `value` as `this`, which the static call cannot pass.
  const receiverReading = membersWithReceiverReadingValues(lowerer);
  // A computed member the checker could not name can carry any member at
  // run time, so no field call may take the static path.
  if (lowerer.memberReceiverReadsOpen || receiverReading.has(name)) return null;
  // The checker's type of the read at this site (a truthiness guard
  // narrows `F | undefined` to `F`); anything but one function keeps the
  // existing union dispatch.
  const callable = lowerer.mapTypeOf(lowerer.typeOf(access));
  if (callable === null || callable.kind !== "func") return null;
  const loc = locOf(call);
  const source = lowerer.declareHiddenLocal("%unionReceiver", value.type);
  const receiver: IrExpr = { kind: "varRef", localId: source.id, type: value.type, loc };
  const disc: IrExpr = {
    kind: "unionDisc",
    unionId: value.type.unionId,
    field: name,
    value: receiver,
    type: fieldType,
    loc,
  };
  let callee: IrExpr = disc;
  if (!typeEquals(fieldType, callable)) {
    if (fieldType.kind !== "union") return null;
    const tag = lowerer.armTag(fieldType.unionId, callable);
    if (tag < 0) return null;
    callee = {
      kind: "unionNarrow",
      unionId: fieldType.unionId,
      tag,
      value: disc,
      type: callable,
      loc,
    };
  }
  const called = lowerCallThroughValue(lowerer, call, callee, loc);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: source.id, init: value, loc }],
    result: called,
    type: called.type,
    loc,
  };
}

function lowerUnionReceiverMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const value = tryLowerExpression(lowerer, access.expression);
  if (value?.type.kind !== "union") return null;
  const union = lowerer.unions.get(value.type.unionId);
  if (!union || !lowerer.dynConvertible(value.type)) return null;
  // A function-valued FIELD every arm declares is no method: read it and
  // call the value statically, as a record receiver does.
  {
    const fieldCall = lowerUnionRecordFieldCall(
      lowerer,
      call,
      access,
      value as IrExpr & { type: IrType & { kind: "union" } },
    );
    if (fieldCall !== null) return fieldCall;
  }
  // The primitive arms whose own prototype declares this member. Those need
  // the static lowering under a runtime tag test; everything else can ride
  // the dynamic call.
  const primitiveOf = (arm: IrType): ts.Type | null =>
    arm.kind === "string"
      ? lowerer.checker.getStringType()
      : arm.kind === "f64"
        ? lowerer.checker.getNumberType()
        : arm.kind === "bool"
          ? lowerer.checker.getBooleanType()
          : null;
  const primitiveArms = union.arms.filter((arm) => {
    const primitive = primitiveOf(arm);
    return (
      primitive !== null &&
      lowerer.checker.getPropertyOfType(primitive, access.name.text) !== undefined
    );
  });
  const loc = locOf(call);
  const dynCall = (receiver: IrExpr): IrExpr => {
    const member: IrExpr = {
      kind: "dynKeyGet",
      value: receiver,
      key: { kind: "strLit", value: access.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
    return {
      kind: "dynCall",
      callee: member,
      receiver,
      calleeName: v8CalleeText(access),
      args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    };
  };
  if (primitiveArms.length === 0) {
    if (unionArmsDispatchMember(lowerer, union.arms, access)) {
      const local = lowerer.declareHiddenLocal("%unionReceiver", DYN);
      const receiver: IrExpr = { kind: "varRef", localId: local.id, type: DYN, loc };
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: lowerer.coerceToExpected(value, DYN), loc },
        ],
        result: dynCall(receiver),
        type: DYN,
        loc,
      };
    }
    // Some arm has no dynamic form for the member (a Map or Set method value
    // is not callable through the checked-dynamic value). Every arm that can
    // lower the member statically does so under its own tag. The receiver and
    // every argument evaluate ONCE, in JavaScript's order; only the per-arm
    // member dispatch repeats, so nested union calls do not multiply.
    const staticKinds = new Set(["object", "record", "map", "set", "array", "dyn"]);
    if (!union.arms.every((arm) => isUnitType(arm) || staticKinds.has(arm.kind))) return null;
    const resultType = lowerer.irTypeOf(call);
    const unionType = value.type;
    const receiverTs = lowerer.typeOf(access.expression);
    const parts = receiverTs.isUnionType() ? ts.constituentTypes(receiverTs) : [receiverTs];
    const declaredArm = (arm: IrType): ts.Type | null => {
      const key = typeKey(arm);
      for (const part of parts) {
        const mapped = lowerer.mapTypeOf(part);
        if (mapped !== null && typeKey(mapped) === key) return part;
      }
      return null;
    };
    // Validate every present arm declares the member before anything
    // evaluates: JavaScript reads the member before the argument list.
    const armDeclared = new Map<number, ts.Type>();
    const armReturn = new Map<number, ts.Type>();
    for (let tag = 0; tag < union.arms.length; tag++) {
      if (isUnitType(union.arms[tag]!)) continue;
      const declared = declaredArm(union.arms[tag]!);
      if (declared === null) return null;
      const property = lowerer.checker.getPropertyOfType(declared, access.name.text);
      if (property === undefined) return null;
      // A getter runs when JavaScript reads the member, before the argument
      // list. The hoisted arguments cannot preserve that order, so an
      // accessor-declared member keeps the call for the fence.
      if (
        property.declarations?.some(
          (declaration) =>
            ts.isGetAccessorDeclaration(declaration) || ts.isSetAccessorDeclaration(declaration),
        )
      )
        return null;
      const signature = lowerer.checker.getSignaturesOfType(
        lowerer.checker.getTypeOfSymbolAtLocation(property, access.name),
        ts.SignatureKind.Call,
      )[0];
      if (signature !== undefined)
        armReturn.set(tag, lowerer.checker.getReturnTypeOfSignature(signature));
      armDeclared.set(tag, declared);
    }
    const source = lowerer.declareHiddenLocal("%unionReceiver", unionType);
    const sourceRef = (): IrExpr => ({ kind: "varRef", localId: source.id, type: unionType, loc });
    const stmts: IrStmt[] = [{ kind: "varDecl", localId: source.id, init: value, loc }];
    // A unit arm throws the member-read TypeError before the argument list
    // evaluates, exactly as JavaScript reads the member first.
    for (let tag = union.arms.length - 1; tag >= 0; tag--) {
      const arm = union.arms[tag]!;
      if (!isUnitType(arm)) continue;
      stmts.push({
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: unionType.unionId,
          tag,
          negated: false,
          value: sourceRef(),
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "exprStmt",
            expr: nullishReadTypeError(
              arm.kind === "nullT" ? "null" : "undefined",
              access.name.text,
              resultType,
              loc,
            ),
            loc,
          },
        ],
        else_: null,
        loc,
      });
    }
    // Argument expressions evaluate once, in order; every arm reads the
    // same values. lowerExprExpecting unwraps parentheses and satisfies
    // wrappers before it lowers, so every node on that chain answers the
    // hoisted value.
    const overrideChain = (
      node: ts.Expression,
      value: IrExpr,
    ): { node: ts.Expression; value: IrExpr }[] => {
      const chain: { node: ts.Expression; value: IrExpr }[] = [];
      let current = node;
      for (;;) {
        chain.push({ node: current, value });
        if (ts.isParenthesizedExpression(current) || ts.isSatisfiesExpression(current))
          current = current.expression;
        else return chain;
      }
    };
    const argumentOverrides: { node: ts.Expression; value: IrExpr }[] = [];
    for (const argument of call.arguments.nodes) {
      const lowered = lowerer.lowerExpr(argument);
      const slot = lowerer.declareHiddenLocal("%unionArg", lowered.type);
      stmts.push({ kind: "varDecl", localId: slot.id, init: lowered, loc });
      argumentOverrides.push(
        ...overrideChain(argument, { kind: "varRef", localId: slot.id, type: lowered.type, loc }),
      );
    }
    const branches: IrExpr[] = new Array(union.arms.length);
    for (let tag = union.arms.length - 1; tag >= 0; tag--) {
      const arm = union.arms[tag]!;
      let branch: IrExpr;
      if (isUnitType(arm)) {
        branch = nullishReadTypeError(
          arm.kind === "nullT" ? "null" : "undefined",
          access.name.text,
          resultType,
          loc,
        );
      } else {
        const declared = armDeclared.get(tag)!;
        const narrowed: IrExpr = {
          kind: "unionNarrow",
          unionId: unionType.unionId,
          tag,
          value: sourceRef(),
          type: arm,
          loc,
        };
        const previousReceiver = lowerer.chainNarrowedType.get(access.expression);
        const previousCall = lowerer.chainNarrowedType.get(call);
        lowerer.chainNarrowedType.set(access.expression, declared);
        const returnType = armReturn.get(tag);
        if (returnType !== undefined) lowerer.chainNarrowedType.set(call, returnType);
        try {
          branch = lowerer.coerceToExpected(
            lowerer.withExpressionOverrides(
              [...overrideChain(access.expression, narrowed), ...argumentOverrides],
              () => lowerer.lowerExpr(call),
            ),
            resultType,
          );
        } finally {
          if (previousReceiver === undefined) lowerer.chainNarrowedType.delete(access.expression);
          else lowerer.chainNarrowedType.set(access.expression, previousReceiver);
          if (previousCall === undefined) lowerer.chainNarrowedType.delete(call);
          else lowerer.chainNarrowedType.set(call, previousCall);
        }
      }
      branches[tag] = branch;
    }
    // A void call has no value to join: run the arm the value holds and
    // answer the call's unused void value.
    if (resultType.kind === "void") {
      let chain: IrStmt[] = [{ kind: "exprStmt", expr: branches[union.arms.length - 1]!, loc }];
      for (let tag = union.arms.length - 2; tag >= 0; tag--) {
        chain = [
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: unionType.unionId,
              tag,
              negated: false,
              value: sourceRef(),
              type: BOOL,
              loc,
            },
            then: [{ kind: "exprStmt", expr: branches[tag]!, loc }],
            else_: chain,
            loc,
          },
        ];
      }
      stmts.push(...chain);
      return {
        kind: "seqExpr",
        stmts,
        result: { kind: "libCall", fn: "console.noop", args: [], type: VOID, loc },
        type: VOID,
        loc,
      };
    }
    let result: IrExpr = branches[union.arms.length - 1]!;
    for (let tag = union.arms.length - 2; tag >= 0; tag--) {
      result = {
        kind: "ternary",
        cond: {
          kind: "unionIsTag",
          unionId: unionType.unionId,
          tag,
          negated: false,
          value: sourceRef(),
          type: BOOL,
          loc,
        },
        then: branches[tag]!,
        else_: result,
        type: resultType,
        loc,
      };
    }
    return {
      kind: "seqExpr",
      stmts,
      result,
      type: resultType,
      loc,
    };
  }
  if (
    !union.arms.every(
      (arm) =>
        arm.kind === "object" ||
        arm.kind === "record" ||
        UNION_RECEIVER_PRIMITIVE_ARMS.has(arm.kind),
    )
  )
    return null;
  const unionId = value.type.unionId;
  const source = lowerer.declareHiddenLocal("%unionReceiver", value.type);
  const sourceRef = (): IrExpr => ({ kind: "varRef", localId: source.id, type: value.type, loc });
  const boxed = lowerer.declareHiddenLocal("%unionReceiverDyn", DYN);
  const boxedRef: IrExpr = { kind: "varRef", localId: boxed.id, type: DYN, loc };
  let result: IrExpr = {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: boxed.id, init: lowerer.coerceToExpected(sourceRef(), DYN), loc },
    ],
    result: dynCall(boxedRef),
    type: DYN,
    loc,
  };
  for (let tag = union.arms.length - 1; tag >= 0; tag--) {
    const arm = union.arms[tag]!;
    if (!primitiveArms.includes(arm)) continue;
    const narrowed: IrExpr = {
      kind: "unionNarrow",
      unionId,
      tag,
      value: sourceRef(),
      type: arm,
      loc,
    };
    // The static lowering reads the receiver's TYPE from the checker, which
    // still says `string | number`; tell it the arm the tag proved, the way
    // the present-arm dispatch below does, so the string/number method table
    // applies.
    const armType = primitiveOf(arm);
    const declared = lowerer.typeOf(access.expression);
    const typed = (declared.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0;
    const previous = typed ? lowerer.chainNarrowedType.get(access.expression) : undefined;
    if (typed && armType !== null) lowerer.chainNarrowedType.set(access.expression, armType);
    let branch: IrExpr | null = null;
    try {
      // The string intrinsics' entry gate reads the CHECKER's symbol for the
      // member, which a `string | number` access does not resolve to a stdlib
      // member, so hand it the tagged receiver the way a validated dyn
      // receiver is handed over: under this tag the value IS a primitive
      // string, so the string method table applies exactly.
      if (arm.kind === "string") {
        const intrinsic = lowerStringMethodCall(lowerer, call, access, () => narrowed);
        if (intrinsic !== null) branch = lowerer.coerceToExpected(intrinsic, DYN);
      }
      if (branch === null)
        branch = lowerer.coerceToExpected(
          lowerer.withExpressionOverride(access.expression, narrowed, () =>
            lowerer.lowerExpr(call),
          ),
          DYN,
        );
    } finally {
      if (typed && armType !== null) {
        if (previous === undefined) lowerer.chainNarrowedType.delete(access.expression);
        else lowerer.chainNarrowedType.set(access.expression, previous);
      }
    }
    result = {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId,
        tag,
        negated: false,
        value: sourceRef(),
        type: BOOL,
        loc,
      },
      then: branch,
      else_: result,
      type: DYN,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: source.id, init: value, loc }],
    result,
    type: DYN,
    loc,
  };
}

/** A METHOD call in a JavaScript file on a receiver the checker leaves
 * untyped whose VALUE is `T | undefined` (or `| null`): a parameter
 * instantiated with the caller's record reads an optional member, and the
 * code guards the call with a test the checker cannot use on an untyped
 * value (`e.tags === undefined ? "" : e.tags.join("+")`, an early return, a
 * `const tags = e.tags` tested the same way). No typed lowering claims the
 * union, and the dynamic dispatch above has no arm for an array, a Set, a
 * Map or a function.
 *
 * JavaScript reads the member off the value it has: a nullish receiver
 * throws V8's TypeError before any argument is evaluated, anything else is
 * the present value. So the receiver is evaluated once, each nullish arm
 * throws that error, and the call dispatches again with the receiver bound
 * to the present value, as the body of an optional chain does (the guard in
 * the source makes the throw unreachable; without one it is Node's own
 * error). The present value keeps its identity: a method that writes its
 * receiver writes the member's array.
 *
 * Null when the receiver is typed by the checker, is already bound (the
 * dispatch this function started, or an optional chain), or has no nullish
 * arm beside a present one. */
/** A METHOD call on the TAIL of an optional chain the chain lowering cannot
 * enter — the guard sits behind a `f?.()` step (`x?.m?.().getTime()`):
 * JavaScript short-circuits the whole tail with that guard, so a nullish
 * chain answer yields `undefined` without evaluating the call or its
 * arguments, and a present answer runs the method on it. The receiver
 * lowers once; the call lowers inside the guard on the chain's present arm,
 * which `chainRecv` binds. The result keeps the checker's undefined-armed
 * type. */
function lowerChainTailMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (lowerer.chainRecvByNode.has(access.expression)) return null;
  if (!hasOptionalChainGuard(access.expression, lowerer)) return null;
  // A tail whose guard sits behind an optional CALL (`x?.m?.(...).p()`,
  // `getDate?.().getTime()`, `f?.().p().getTime()`): the chain lowering
  // binds holder and callee exactly once, guards on the CALLEE, and runs
  // this WHOLE call inside that guard on the saved call's result. Every
  // later link — including computed keys and further calls — then
  // short-circuits with an absent callee, and a present callee's nullish
  // result reaches the required member and throws Node's TypeError. A guard
  // on the chain's own call (a member token in its callee spine) keeps the
  // result-guard fallback below.
  {
    const inner = chainTailInner(call);
    if (inner !== null && inner !== call) {
      const lowered = runChainTail(lowerer, inner, call);
      if (lowered !== null) return lowered;
      // The guard folded away: the callee is never nullish, so the chain
      // cannot short-circuit and the tail is the plain call on its result.
      return null;
    }
  }
  const value = tryLowerExpression(lowerer, access.expression);
  if (value?.type.kind !== "union") return null;
  const unionId = value.type.unionId;
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  const rest = def.arms.filter((arm) => !isUnitType(arm));
  if (rest.length === 0 || rest.length === def.arms.length) return null;
  // The tail's checker type already carries the undefined arm; a type
  // without one is not a chain result and keeps the fence.
  const resultType = lowerer.irTypeOf(call);
  if (resultType.kind !== "union" || lowerer.armTag(resultType.unionId, UNDEFINED_T) < 0)
    return null;
  const loc = locOf(call);
  const id = lowerer.closureName(loc, "", "chain");
  const present: IrType =
    rest.length === 1 ? rest[0]! : { kind: "union", unionId: lowerer.unions.transform(def, rest) };
  const recvRef: IrExpr = { kind: "chainRecv", id, type: present, loc };
  const receiver =
    rest.length === 1 ? recvRef : lowerer.coerceInto(access.expression, recvRef, present);
  // Inside the guard the receiver is typed by its non-nullish arm, so the
  // member dispatch downstream sees the real receiver kind.
  const narrowedTs = lowerer.checker.getNonNullableType(
    lowerer.checker.getTypeAtLocation(access.expression),
  );
  lowerer.chainNarrowedType.set(access.expression, narrowedTs);
  let body: IrExpr;
  try {
    body = lowerer.withExpressionOverride(access.expression, receiver, () =>
      lowerer.lowerExpr(call),
    );
  } finally {
    lowerer.chainNarrowedType.delete(access.expression);
  }
  return lowerer.finishOptionalChain(call, id, value, body, loc);
}

function lowerPresentArmReceiverMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(call))) return null;
  if (lowerer.chainRecvByNode.has(access.expression)) return null;
  const untyped = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  if ((lowerer.checker.getTypeAtLocation(access.expression).flags & untyped) === 0) return null;
  const value = tryLowerExpression(lowerer, access.expression);
  if (value?.type.kind !== "union") return null;
  const unionId = value.type.unionId;
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  const rest = def.arms.filter((arm) => !isUnitType(arm));
  if (rest.length === 0 || rest.length === def.arms.length) return null;
  const present: IrType =
    rest.length === 1 ? rest[0]! : { kind: "union", unionId: lowerer.unions.transform(def, rest) };
  const loc = locOf(access.expression);
  const source = lowerer.declareHiddenLocal("%nullishReceiver", value.type);
  const sourceRef = (): IrExpr => varRef(source.id, value.type, loc);
  let narrowed: IrExpr =
    rest.length === 1
      ? {
          kind: "unionNarrow",
          unionId,
          tag: lowerer.armTag(unionId, present),
          value: sourceRef(),
          type: present,
          loc,
        }
      : lowerer.coerceInto(access.expression, sourceRef(), present);
  for (let tag = def.arms.length - 1; tag >= 0; tag--) {
    const arm = def.arms[tag]!;
    if (!isUnitType(arm)) continue;
    narrowed = {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId,
        tag,
        negated: false,
        value: sourceRef(),
        type: BOOL,
        loc,
      },
      then: nodeThrowExpr(
        1,
        "",
        `Cannot read properties of ${arm.kind === "nullT" ? "null" : "undefined"} (reading '${access.name.text}')`,
        present,
        loc,
      ),
      else_: narrowed,
      type: present,
      loc,
    };
  }
  const receiver = lowerer.declareHiddenLocal("%presentReceiver", present);
  // Where the bindings give the receiver a type (bindingTypedRetry), the
  // bound value has that type without its nullish members.
  const declared = lowerer.typeOf(access.expression);
  const typed =
    (declared.flags & untyped) === 0 && !lowerer.chainNarrowedType.has(access.expression);
  if (typed)
    lowerer.chainNarrowedType.set(access.expression, lowerer.checker.getNonNullableType(declared));
  let body: IrExpr;
  try {
    body = lowerer.withExpressionOverride(
      access.expression,
      varRef(receiver.id, present, loc),
      () => lowerer.lowerExpr(call),
    );
  } finally {
    if (typed) lowerer.chainNarrowedType.delete(access.expression);
  }
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: source.id, init: value, loc },
      { kind: "varDecl", localId: receiver.id, init: narrowed, loc },
    ],
    result: body,
    type: body.type,
    loc: locOf(call),
  };
}

/** Array methods that change their receiver. A union of an array and a
 * unit (`T[] | undefined`) may call them under JavaScript's own rule: the
 * unit arm throws the member-read TypeError, the array arm mutates. */
const UNION_MUTATING_METHODS = new Set([
  "push",
  "unshift",
  "pop",
  "shift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

/** Primitive arms a union receiver may carry next to its object/record
 * arms (commander's `string | Command`): the dynamic value holds each one
 * as its own kind, so a member the arm does not have reads as undefined. */
const UNION_RECEIVER_PRIMITIVE_ARMS = new Set([
  "string",
  "f64",
  "bool",
  "bigint",
  "undefinedT",
  "nullT",
]);

/** True when every arm of the receiver union can ride the dynamic call:
 * object and record arms always (the lookup and the call stay checked), and
 * a primitive arm only when its static type does not declare the member at
 * all — the call there is V8's "is not a function" TypeError, which the
 * dynamic call reproduces. An arm with the member (a string's toUpperCase)
 * keeps the fence: the dynamic tier cannot run a primitive's own methods. */
function unionArmsDispatchMember(
  lowerer: Lowerer,
  arms: readonly IrType[],
  access: ts.PropertyAccessExpression,
): boolean {
  if (arms.every((arm) => arm.kind === "object" || arm.kind === "record")) return true;
  if (
    !arms.every(
      (arm) =>
        arm.kind === "object" ||
        arm.kind === "record" ||
        UNION_RECEIVER_PRIMITIVE_ARMS.has(arm.kind),
    )
  )
    return false;
  const receiver = lowerer.typeOf(access.expression);
  // A receiver the checker leaves untyped says nothing about its arms: the
  // value's own primitive arms answer instead (a number has `toFixed`
  // whatever the checker calls the expression that holds it).
  if ((receiver.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) {
    for (const arm of arms) {
      const primitive =
        arm.kind === "string"
          ? lowerer.checker.getStringType()
          : arm.kind === "f64"
            ? lowerer.checker.getNumberType()
            : arm.kind === "bool"
              ? lowerer.checker.getBooleanType()
              : null;
      if (arm.kind === "bigint") return false;
      if (
        primitive !== null &&
        lowerer.checker.getPropertyOfType(primitive, access.name.text) !== undefined
      )
        return false;
    }
    return true;
  }
  const parts = receiver.isUnionType() ? ts.constituentTypes(receiver) : [receiver];
  for (const part of parts) {
    if ((part.flags & ts.TypeFlags.Object) !== 0) continue;
    if (lowerer.checker.getPropertyOfType(part, access.name.text) !== undefined) return false;
  }
  return true;
}

/** METHOD calls on dyn receivers (`pkg.name.replace(...)`, `rawName.split`,
 * `ws.packages.filter(...)` — JSON.parse-derived values): validate the
 * receiver's dyn kind, extract, and ride the STATIC method machinery — the
 * dyn boundary's trust-but-verify stance extended to receivers. The
 * receiver-kind mismatch throws V8's own catchable TypeErrors (nullish:
 * "Cannot read properties of undefined (reading 'replace')"; other kinds:
 * "pkg.name.replace is not a function") — though BEFORE the arguments
 * evaluate, where JS evaluates them first for the non-nullish case
 * (SEMANTICS.md). String methods ride the string/regex intrinsic tables
 * through a validated-string receiver; `.filter` runs the predicate over
 * the dyn array and validated-extracts the survivors into the element type
 * the checker committed the result to. Null when the receiver isn't a dyn
 * value or the method isn't claimable (the method-call fence stays). */
/** A receiver whose checker type is the `Agent` class declared by node:http
 * (the fallback ambient or the real @types/node both name the file
 * http.d.ts). An `https.Agent` is deliberately NOT matched: its default
 * dialer is tls.connect, and the rewritten net dial builds a plaintext
 * socket, so a secure agent keeps the dyn dispatch, whose dialer refuses.
 * `any` receivers keep the dyn dispatch too. */
function isHttpAgentReceiver(lowerer: Lowerer, expr: ts.Expression): boolean {
  const t = lowerer.typeOf(expr);
  if ((t.flags & ts.TypeFlags.Any) !== 0) return false;
  const sym = t.getSymbol();
  if (!sym || ts.symbolName(sym) !== "Agent") return false;
  return (
    sym.declarations?.some((d) => {
      const file = ts.getSourceFileOfNode(d).fileName.replace(/\\/g, "/");
      return file.endsWith("/http.d.ts");
    }) ?? false
  );
}

function lowerDynReceiverMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  boxTypedTemporary = false,
): IrExpr | null {
  if (lowerer.chainBlocked(call, access)) return null;
  // agent.createConnection(...) is Node's default dialer, which IS
  // net.createConnection — and a compiled program cannot install an Agent
  // override (subclassing is refused; an instance assignment hits the
  // Agent setter's fence), so the two calls lower identically. The receiver
  // is evaluated first, as Node evaluates it before the arguments.
  // lowerNetConnectCall carries the note about switching to the
  // instance-dispatching form if hook overrides ever become reachable.
  if (access.name.text === "createConnection" && isHttpAgentReceiver(lowerer, access.expression)) {
    const callsLoc = locOf(call);
    const recvLoc = locOf(access.expression);
    const receiver = lowerer.lowerExpr(access.expression);
    const recvDyn: IrExpr =
      receiver.type.kind === "dyn"
        ? receiver
        : { kind: "dynFrom", value: receiver, type: DYN, loc: recvLoc };
    const local = lowerer.declareHiddenLocal("%connAgent", DYN);
    const agentRef: IrExpr = { kind: "varRef", localId: local.id, type: DYN, loc: recvLoc };
    const net = lowerNetConnectCall(lowerer, call, "createConnection", callsLoc);
    // An https.Agent can flow here typed as http.Agent: its default dialer
    // needs TLS, which the net lowering does not build, so the runtime
    // refuses the plaintext dial for a secure agent instead.
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: local.id, init: recvDyn, loc: recvLoc },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "http.agentCreateConnectionCheck",
            args: [agentRef],
            type: VOID,
            loc: recvLoc,
          },
          loc: recvLoc,
        },
      ],
      result: net,
      type: net.type,
      loc: callsLoc,
    };
  }
  if (stdlibGlobalNameOf(lowerer, access.expression) !== null) {
    // A named builtin import can resolve to its ambient declaration, too.
    // parentPort is an instance value whose methods use the native handle;
    // it must work without a non-null assertion or a namespace spelling.
    const binding = ts.isIdentifier(access.expression)
      ? lowerer.builtinImportOf(access.expression)
      : null;
    const parentPort = binding?.module === "worker_threads" && binding.member === "parentPort";
    // node:path's platform namespaces resolve to ambient declarations the
    // same way, but their VALUE is the checked-dynamic module object (the
    // whole namespace), so `win32.join(...)` takes this receiver path
    // exactly like `path.win32.join(...)`.
    const pathNamespace =
      (binding?.module === "path" ||
        binding?.module === "path/posix" ||
        binding?.module === "path/win32") &&
      (binding.member === "posix" || binding.member === "win32");
    if (!parentPort && !pathNamespace) return null;
  }
  // Only checker-untyped receivers: `any`/`unknown`, or the `any[]` an
  // Array.isArray guard narrows them to (the value is STILL the checked-dynamic tree
  // array — scalar narrowings bridge through maybeNarrow's dynCheck and
  // take the ordinary typed paths, but there is no static home for an
  // any-elemented array). Typed receivers keep their own lowerings.
  // An optional step the chain already guarded (`s?.m(x)`) has a receiver
  // proven non-nullish.
  const rawRecvTs = lowerer.typeOf(access.expression);
  const recvTs =
    access.questionDotToken !== undefined && lowerer.chainHandled.has(access)
      ? lowerer.checker.getNonNullableType(rawRecvTs)
      : rawRecvTs;
  if (lowerer.classImplementedProtocol(recvTs)) {
    const viewed = pickViewGenericMethodCall(lowerer, call, access, recvTs);
    if (viewed) return viewed;
    const property = lowerer.checker.getPropertyOfType(recvTs, access.name.text);
    if (
      property &&
      isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(property), lowerer.checker)
    )
      return lowerObjLitGenericMethodCall(lowerer, call, access);
  }
  const recvSymbol = recvTs.getSymbol();
  if (
    recvSymbol &&
    CHECKED_ITERATOR_TYPES.has(ts.symbolName(recvSymbol)) &&
    lowerer.isStdlibSymbol(recvSymbol) &&
    ITERATOR_HELPER_METHODS.has(access.name.text) &&
    lowerer.isStdlibMember(access)
  ) {
    const helper = lowerGeneratorHelperCall(lowerer, call, access);
    if (helper) return helper;
    lowerer.noLowering(
      `collection iterator .${access.name.text}()`,
      call,
      "iterator helpers on Map/Set iterators are called directly on the iterator, without optional chaining",
    );
  }
  const arrayReceiver = lowerer.checker.isArrayType(recvTs);
  const anyArray =
    arrayReceiver &&
    ((lowerer.checker.getTypeArguments(recvTs as ts.TypeReference)[0]?.flags ?? 0) &
      (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !==
      0;
  const checkerUntyped =
    (recvTs.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 || anyArray;
  let recv: IrExpr;
  if (checkerUntyped) {
    recv = lowerer.lowerExpr(access.expression);
    // A checker-untyped receiver that still lowered to a compiled FUNCTION
    // (a JavaScript parameter instantiated with a callable at the call
    // site, so the binding carries the call-site type while the checker
    // says `any`/`unknown`): box it and dispatch the member on the
    // runtime kind, so `f.apply(...)`/`f.call(...)`/`f.bind(...)` reach
    // Function.prototype exactly as they do for a stored dynamic callback.
    if (
      recv.type.kind === "func" &&
      !call.arguments.nodes.some(ts.isSpreadElement) &&
      canBoxFuncIntoDyn(
        recv.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      recv = { kind: "dynFrom", value: recv, type: DYN, loc: locOf(call) };
    }
  } else {
    // A checker-TYPED spelling whose VALUE is still checked-dynamic (an
    // evolving `let h = {}` object flowing back out of a JS helper —
    // tsc types the return by the evolved shape, the binding lowered
    // dyn): probe the lowering and claim exactly the dyn results.
    const probed = tryLowerExpression(lowerer, access.expression);
    if (
      probed?.type.kind === "func" &&
      stdlibGlobalNameOf(lowerer, access.expression) === null &&
      !["call", "apply", "bind", "toString", "valueOf", "constructor"].includes(access.name.text) &&
      canBoxFuncIntoDyn(
        probed.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      const loc = locOf(call);
      const fnName = jsFuncNameOf(access.expression, lowerer);
      const boxed: IrExpr = {
        kind: "dynFrom",
        value: probed,
        type: DYN,
        loc,
        ...(fnName !== null ? { fnName } : {}),
      };
      const local = lowerer.declareHiddenLocal("%callableReceiver", DYN);
      const receiver: IrExpr = { kind: "varRef", localId: local.id, type: DYN, loc };
      const member: IrExpr = {
        kind: "dynKeyGet",
        value: receiver,
        key: { kind: "strLit", value: access.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
      if (call.arguments.nodes.some(ts.isSpreadElement)) {
        lowerer.unsupported("SC1090", call, "spread arguments in callable property calls");
      }
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: local.id, init: boxed, loc }],
        result: {
          kind: "dynCall",
          callee: member,
          receiver,
          calleeName: v8CalleeText(access),
          args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
    if (probed?.type.kind === "classval") {
      const info = lowerer.classes.get(probed.type.className);
      if (info) return lowerStaticMethodCall(lowerer, call, access);
    }
    // A possibly missing element of a class-typed array (`items[i]`) is
    // the receiver's class or undefined. The class method call checks for
    // undefined itself, as it does in TypeScript.
    const presentArm =
      probed?.type.kind === "union" ? lowerer.stripUndefinedArm(probed.type) : null;
    if (presentArm?.kind === "object" && typeEquals(presentArm, lowerer.mapTypeOf(recvTs) ?? DYN))
      return null;
    if (
      probed?.type.kind === "union" &&
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      lowerer.unions
        .get(probed.type.unionId)
        ?.arms.every(
          (arm) =>
            isUnitType(arm) ||
            arm.kind === "object" ||
            arm.kind === "record" ||
            arm.kind === "func",
        ) &&
      lowerer.dynConvertible(probed.type)
    ) {
      recv = lowerer.coerceToExpected(probed, DYN);
    } else {
      if (probed?.type.kind !== "dyn") return null;
      recv = probed;
    }
  }
  // A factory may return a constructor more precise than its inferred
  // checker result. Runtime static members live on that constructor.
  if (recv.type.kind === "classval") {
    const info = lowerer.classes.get(recv.type.className);
    if (info) return lowerStaticMethodCall(lowerer, call, access);
  }
  // A checker-`any` receiver that already lowered to a real STRING (the
  // chained form — `cfg.host.trim().toLowerCase()`, where the first step
  // extracted): no validation needed, ride the string tables directly.
  if (recv.type.kind === "union" && lowerer.stripUndefinedArm(recv.type).kind === "string") {
    const present = lowerer.runtimeOptionalPropertyReceiver(
      access.expression,
      recv,
      STRING,
      access.name.text,
    );
    if (present) recv = present;
  }
  if (recv.type.kind === "string") {
    return (
      lowerRegexMethodCall(lowerer, call, access, () => recv) ??
      lowerStringMethodCall(lowerer, call, access, () => recv) ??
      lowerUntypedStringLastIndexOfCall(lowerer, call, access, recv)
    );
  }
  // A checker-untyped JS binding holding `string | undefined` (string-
  // width's `const visibleSegment = baseVisible(segment)` after an
  // `=== undefined` guard the checker cannot see through): no typed
  // lowering claims the union, so a String method boxes it and takes the
  // dyn receiver path, whose undefined/null arms throw Node's read errors.
  if (
    checkerUntyped &&
    recv.type.kind === "union" &&
    isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    isStringMethodName(access.name.text) &&
    lowerer.unions
      .get(recv.type.unionId)
      ?.arms.every((arm) => arm.kind === "string" || isUnitType(arm)) === true &&
    lowerer.dynConvertible(recv.type)
  ) {
    recv = lowerer.coerceToExpected(recv, DYN);
  }
  // A native handle read through `as any` (`(hash as any).update(x)`)
  // dispatches through the handle, as the same value held in an
  // 'unknown' slot does.
  if (checkerUntyped && DYN_HANDLE_KINDS.has(recv.type.kind))
    recv = lowerer.coerceToExpected(recv, DYN);
  // A typed array whose checker type collapsed to `any` (a JS binding
  // referenced in its own initializer's inference — hono's etag digest
  // `const nextChunk = new Uint8Array(new ArrayBuffer(f(chunk)))` beside
  // `chunk = nextChunk`) still lowered to its native bytes. The typed
  // lowerings key on the checker type and decline it, so it boxes by
  // reference (the box shares the native storage, so writes through the
  // call stay visible) and the call dispatches on the runtime kind.
  if (checkerUntyped && recv.type.kind === "bytes") recv = lowerer.coerceToExpected(recv, DYN);
  // The last-resort retry (boxTypedTemporary — every other lowering
  // already declined): a checker-`any` receiver whose value is a FRESH
  // typed result of an earlier step in the chain (`out.split("\n")`
  // extracted the string and answered a native string[]) has no typed
  // home under its `any` spelling, so it boxes into the checked-dynamic
  // tree and the call dispatches on the runtime kind — `.map`, `.pop`,
  // `.filter` on that array run JS-exact. Only call results qualify:
  // the box copies, and a temporary has no other holder to observe it.
  if (
    boxTypedTemporary &&
    checkerUntyped &&
    recv.type.kind !== "dyn" &&
    isFreshCallResult(access.expression) &&
    lowerer.dynConvertible(recv.type)
  )
    recv = lowerer.coerceToExpected(recv, DYN);
  // An untyped receiver that lowered to a native array can be an instance
  // of a class declared `extends Array` over its elements: a member such a
  // class declares answers through the dynamic dispatch, which tests the
  // array's class (a live reference keeps the instance).
  {
    // An element read holds the array with the hole's unit arm.
    const present = recv.type.kind === "union" ? lowerer.stripUndefinedArm(recv.type) : recv.type;
    if (
      checkerUntyped &&
      present.kind === "array" &&
      arrayClassDeclaresMember(lowerer, present, access.name.text) &&
      lowerer.dynConvertible(recv.type)
    )
      recv = lowerer.coerceToExpected(recv, DYN);
  }
  if (recv.type.kind !== "dyn") return null;
  // `Number.prototype.m(...)` reads the prototype OBJECT, whose `m` is its
  // own member, so every primitive specialization below — which assumes a
  // primitive receiver and coerces the value it is given — would be wrong.
  // The shared dispatch reads the member and calls it with the prototype as
  // `this`, which is Node's answer for the wrapper around +0 / false.
  const prototypeReceiver = isPrimitivePrototypeRead(lowerer, access.expression);
  if (
    access.name.text === "normalize" &&
    call.arguments.nodes.length <= 1 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    const hasArgument = call.arguments.nodes.length === 1;
    const name = `%dyn.string.normalize:${hasArgument ? 1 : 0}`;
    if (lowerer.liftedFnNamed(name) === undefined) {
      const value = varRef("receiver", DYN, loc);
      const argument = varRef("form", DYN, loc);
      const form: IrExpr = {
        kind: "ternary",
        cond: { kind: "dynTest", value: argument, test: "undefined", type: BOOL, loc },
        then: { kind: "strLit", value: "NFC", type: STRING, loc },
        else_: { kind: "libCall", fn: "dyn.toStringCoerce", args: [argument], type: STRING, loc },
        type: STRING,
        loc,
      };
      const result: IrExpr = {
        kind: "strIntrinsic",
        method: "normalize",
        receiver: { kind: "dynCheck", value, type: STRING, loc },
        args: [form],
        type: STRING,
        loc,
      };
      lowerer.liftedFns.push({
        name,
        params: [
          { localId: "receiver", name: "receiver", type: DYN },
          { localId: "form", name: "form", type: DYN },
        ],
        locals: [
          { id: "receiver", name: "receiver", type: DYN, mutable: false },
          { id: "form", name: "form", type: DYN, mutable: false },
        ],
        returnType: DYN,
        loc,
        body: [
          {
            kind: "if",
            cond: { kind: "dynTest", value, test: "string", type: BOOL, loc },
            then: [
              { kind: "return", value: { kind: "dynFrom", value: result, type: DYN, loc }, loc },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "dynInvoke",
              recv: value,
              method: "normalize",
              calleeName: v8CalleeText(access),
              args: hasArgument ? [argument] : [],
              type: DYN,
              loc,
            },
            loc,
          },
        ],
      });
    }
    return {
      kind: "call",
      callee: name,
      args: [
        recv,
        call.arguments.nodes[0]
          ? lowerer.lowerExprExpecting(call.arguments.nodes[0], DYN)
          : dynUndefinedExpr(loc),
      ],
      type: DYN,
      loc,
    };
  }
  if (lowerer.mapTypeOf(recvTs)?.kind === "classval") {
    return lowerStaticMethodCall(lowerer, call, access);
  }
  const ownCallable =
    !checkerUntyped &&
    (() => {
      const prop = lowerer.checker.getPropertyOfType(recvTs, access.name.text);
      if (prop === undefined) return false;
      // getPropertyOfType includes inherited Object.prototype members.
      // Those are not stored members of a checked-dynamic object, so
      // dynKeyGet cannot stand in for JavaScript's prototype lookup. Only
      // an authored declaration can justify the own-member path.
      const authored = prop.declarations.some(
        (decl) => !lowerer.isStdlibFile(ts.getSourceFileOfNode(decl)),
      );
      return (
        authored &&
        lowerer.checker.getCallSignatures(lowerer.checker.getTypeOfSymbol(prop)).length > 0
      );
    })();
  // Typed-destination filter first (validated extraction into a real
  // T[]); an untyped destination falls through to the runtime dispatch
  // below (the survivors stay dyn values).
  if (access.name.text === "filter") {
    const extracted = lowerDynArrayFilterCall(lowerer, call, access, recv);
    if (extracted) return extracted;
  }
  if (access.name.text === "flatMap") return lowerDynArrayFlatMapCall(lowerer, call, access, recv);
  // String methods claim only names NO other dyn-representable kind's
  // prototype declares (Array carries includes/indexOf/slice too), so no
  // other kind inherits them. Shared names would need a receiver-kind
  // dispatch — they keep the fence.
  if (DYN_STRING_ONLY_METHODS.has(access.name.text) && !ownCallable && !prototypeReceiver) {
    // A checked-dynamic object can still carry its OWN member of that
    // name: zod's schemas assign `trim`, `toLowerCase` and `startsWith`
    // in their constructors (`z.string().trim().min(1)`), an object's
    // prototype can define `trim`, and a JavaScript module object can
    // assign `repeat` in a function body (`common.repeat(" ", n)`, an
    // object-typed receiver the member is missing from). An untyped
    // receiver, or a member the checker cannot type, dispatches on the
    // receiver's runtime kind: a string runs the string lowering, anything
    // else calls its member as Node does.
    if (
      (checkerUntyped ||
        (lowerer.typeOf(access).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
        // A receiver of the boxed String type may be a wrapper object.
        (lowerer.createsWrappers ??= programCreatesWrappers(lowerer))) &&
      !lowerer.chainBlocked(call, access) &&
      !call.arguments.nodes.some(ts.isSpreadElement)
    )
      return lowerStringOrMemberCall(lowerer, call, access, recv);
    const checked = (): IrExpr => dynStringReceiver(lowerer, recv, access);
    return (
      lowerRegexMethodCall(lowerer, call, access, checked) ??
      lowerStringMethodCall(lowerer, call, access, checked)
    );
  }
  // String/Number methods the runtime dispatch has no answer for
  // (codePointAt, substr, toLocaleLowerCase, toPrecision, ...): a string
  // or number receiver runs the typed lowering, every other kind keeps the
  // runtime dispatch.
  if (
    !ownCallable &&
    !prototypeReceiver &&
    isDynPrimitiveKindMethod(access.name.text) &&
    !lowerer.chainBlocked(access, call)
  ) {
    const primitive = lowerDynPrimitiveMethodCall(
      lowerer,
      call,
      access.name.text,
      ts.getTextOfNode(access),
      recv,
    );
    if (primitive) return primitive;
  }
  // The argument is a radix for bigint and an encoding for Buffer.
  // Preserve its runtime value so receiver dispatch can choose correctly.
  // An authored own `toString` member (zod's `errorUtil.toString`, which
  // answers string | undefined) is an ordinary method call instead.
  if (
    access.name.text === "toString" &&
    call.arguments.nodes.length <= 1 &&
    !ownCallable &&
    !prototypeReceiver &&
    !(checkerUntyped && jsAssignsOwnToString(lowerer, access.expression))
  ) {
    const argument = call.arguments.nodes[0];
    return {
      kind: "libCall",
      fn: "dyn.toString",
      args: [
        recv,
        argument ? lowerer.lowerExprExpecting(argument, DYN) : dynUndefinedExpr(locOf(call)),
        { kind: "strLit", value: ts.getTextOfNode(access), type: STRING, loc: locOf(call) },
      ],
      type: STRING,
      loc: locOf(call),
    };
  }
  // Every dyn kind's prototype chain declares valueOf, and the runtime
  // answers each kind's own: primitives and plain objects themselves, a
  // Date its time value, an own or inherited valueOf member its result.
  if (access.name.text === "valueOf" && call.arguments.nodes.length === 0 && !prototypeReceiver) {
    const webAssembly = lowerWebAssemblyValueOf(lowerer, access.expression, recv, locOf(call));
    if (webAssembly !== null) return webAssembly;
    return {
      kind: "libCall",
      fn: "dyn.valueOf",
      args: [
        recv,
        { kind: "strLit", value: ts.getTextOfNode(access), type: STRING, loc: locOf(call) },
      ],
      type: DYN,
      loc: locOf(call),
    };
  }
  // SHARED prototype names with a runtime dispatch (scr_dyn_invoke):
  // push/slice/join/forEach/map/apply/... dispatch on the receiver's
  // RUNTIME kind — the honest answer for names more than one dyn-
  // representable prototype declares (test/common's mustCall internals:
  // mustCallChecks.push(context), failed.forEach(fn), fn.apply(this,
  // args)). Implemented (kind, name) pairs run JS-exact; real-but-
  // unimplemented methods throw the 'not supported yet' Error; names the
  // kind's prototype lacks throw Node's "x.y is not a function"; OBJ
  // receivers call the own member.
  // A stored callback must be read before argument effects, and called
  // with the original receiver rather than a materialized property view.
  const callbackProperty = (() => {
    const prop = lowerer.checker.getPropertyOfType(recvTs, access.name.text);
    const mapped = lowerer.mapTypeOf(recvTs);
    if (
      mapped?.kind === "union" &&
      lowerer.unions
        .get(mapped.unionId)
        ?.arms.every(
          (arm) =>
            arm.kind === "object" &&
            lowerer.classes.get(arm.className)?.fields.has(access.name.text),
        )
    )
      return true;
    // A standard-library member spelled as a function-typed property
    // (undici-types declares Headers.append/forEach/... and the body mixin
    // as `readonly append: (...) => void`; scriptc's own declarations use
    // methods) is still the handle's native method: it takes the shared
    // receiver dispatch below either way (which also calls a plain object's
    // own member), so the lowering does not depend on which declaration
    // file supplies the type.
    const libMethod =
      prop !== undefined &&
      prop.declarations.length > 0 &&
      prop.declarations.every((decl) => lowerer.isStdlibFile(decl.getSourceFile()));
    return (
      prop !== undefined &&
      !libMethod &&
      prop.declarations.some(
        (decl) => ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl),
      )
    );
  })();
  // Protocol methods keep their static signature: instances of the
  // implementing classes call the native method.
  const protocolCall =
    !callbackProperty && lowerer.classImplementedProtocol(recvTs)
      ? lowerProtocolMethodCall(lowerer, call, access, recv)
      : null;
  if (protocolCall) return protocolCall;
  const dispatched = callbackProperty
    ? null
    : lowerDynDispatchMethodCall(lowerer, call, access, recv, arrayReceiver);
  if (dispatched) return dispatched;
  // Names NO dyn-representable prototype declares: the member can only
  // be an OWN property, so "read the member, call it" IS Node's
  // semantics for every possible dyn value — `handlers.onDone(x)` on a
  // checked-dynamic object calls the stored function (dynKeyGet answers
  // the member or undefined; dynCall throws Node's exact catchable
  // "handlers.onDone is not a function" on a non-function). Prototype
  // names (map/join/hasOwnProperty/call/...) keep the fence: on a real
  // dyn array/string/object Node would run the METHOD, which no stored
  // member models. Order note: JS reads the callee before evaluating
  // arguments — dynKeyGet's undefined-receiver TypeError fires first,
  // exactly Node.
  // A checker-typed object whose represented value remains dyn still
  // has an authored own-member contract. Let that member win even when
  // its name overlaps a primitive prototype (`colors.bold(...)`): the
  // source value was compiled from that object shape, while genuinely
  // untyped/any receivers retain the runtime-kind ambiguity and fence.
  // A name only String.prototype declares (`bold`, `italics`, `link`,
  // ...) on a checker-untyped receiver: every other dyn kind answers its
  // own or inherited member exactly like a non-prototype name (chalk's
  // `chalk.red.bold(...)` reads a prototype getter of a function), so
  // only a string receiver keeps the refusal, deferred to run time.
  // The same holds when only the MEMBER is checker-untyped: TypeScript
  // importing chalk's JavaScript source types the default export as a
  // plain function, so `chalk.bold` reads as `any` on a typed receiver.
  const ownToString =
    access.name.text === "toString" &&
    checkerUntyped &&
    jsAssignsOwnToString(lowerer, access.expression);
  const stringOnlyName =
    (checkerUntyped ||
      (lowerer.typeOf(access).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) &&
    !ownCallable &&
    DYN_STRING_PROTO_ONLY_NAMES.has(access.name.text);
  if (
    DYN_PROTO_METHOD_NAMES.has(access.name.text) &&
    !ownCallable &&
    !ownToString &&
    !stringOnlyName
  )
    return null;
  // An UNHANDLED `?.` step (`obj.cb?.()`, `obj?.cb()`) belongs to the chain
  // machinery's short-circuit semantics. Inside the guarded body of a chain
  // the active lowering has ALREADY proven the receiver present, so the
  // step is a plain read-and-call there — the same "read the member, call
  // it" shape below, with `dynCall` throwing Node's catchable
  // "obj.cb is not a function" for a present but non-callable member.
  if (lowerer.chainBlocked(call, access)) return null;
  const loc = locOf(call);
  const receiverLocal = lowerer.declareHiddenLocal("%dynCallReceiver", DYN);
  const receiver: IrExpr = { kind: "varRef", localId: receiverLocal.id, type: DYN, loc };
  // The string refusal throws in place of the member read (a seqExpr
  // statement cannot leave the expression).
  const stringRefusal = (read: IrExpr): IrExpr => {
    if (!stringOnlyName) return read;
    const sf = ts.getSourceFileOfNode(call);
    const line = ts.getLineAndCharacterOfPosition(sf, ts.tokenStartOfNode(call)).line + 1;
    return {
      kind: "ternary",
      cond: { kind: "dynTest", test: "string", value: receiver, type: BOOL, loc },
      then: nodeThrowExpr(
        0,
        "SC1090",
        `method calls like '${ts.getTextOfNode(access)}' on a string are not supported yet [SC1090 at ${sf.fileName}:${line}]`,
        DYN,
        loc,
      ),
      else_: read,
      type: DYN,
      loc,
    };
  };
  const member: IrExpr = {
    kind: "dynKeyGet",
    key: { kind: "strLit", value: access.name.text, type: STRING, loc: locOf(access) },
    value: receiver,
    type: DYN,
    loc: locOf(access),
  };
  const calleeLocal = lowerer.declareHiddenLocal("%dynCallCallee", DYN);
  const callee = varRef(calleeLocal.id, DYN, loc);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: receiverLocal.id, init: recv, loc },
    { kind: "varDecl", localId: calleeLocal.id, init: stringRefusal(member), loc },
  ];
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    const spread = lowerSpreadArgsCall(lowerer, call, callee, loc);
    if (spread?.kind === "dynCall")
      return { kind: "seqExpr", stmts, result: { ...spread, receiver }, type: DYN, loc };
    lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  const args = call.arguments.nodes.map((a) => islandArgument(lowerer, a));
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "dynCall",
      callee,
      receiver,
      calleeName: v8CalleeText(access),
      args,
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** A literal argument (a string, number, bigint, regular expression,
 * boolean or null literal, or a template without substitutions): its
 * evaluation runs no program code and cannot throw. */
function isLiteralArgument(node: ts.Expression): boolean {
  return (
    ts.isLiteralExpression(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

/** `value.name(...args)` on a dyn receiver that may be a string or an
 * object: a string runs the String.prototype lowering, any other value
 * calls its member. The member is read before the arguments are
 * evaluated (only by that branch when the arguments are all literals),
 * and the arguments are evaluated once for either branch. */
function lowerStringOrMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recv: IrExpr,
): IrExpr {
  const loc = locOf(call);
  const receiverLocal = lowerer.declareHiddenLocal("%dynCallReceiver", DYN);
  const receiver = varRef(receiverLocal.id, DYN, loc);
  const nameLit: IrExpr = { kind: "strLit", value: access.name.text, type: STRING, loc };
  const receiverIsString: IrExpr = {
    kind: "dynTest",
    test: "string",
    value: receiver,
    type: BOOL,
    loc,
  };
  // In a program that creates wrapper objects, a receiver whose member is
  // the builtin String.prototype method runs the string lowering on
  // ToString of the receiver, after the arguments, as the builtin does.
  // The member is read once: the check inspects the value the call read.
  const wrappers = (lowerer.createsWrappers ??= programCreatesWrappers(lowerer));
  const builtinLocal = wrappers ? lowerer.declareHiddenLocal("%dynCallStringMethod", BOOL) : null;
  const isString: IrExpr = builtinLocal
    ? { kind: "varRef", localId: builtinLocal.id, type: BOOL, loc }
    : receiverIsString;
  const stringLocal = wrappers ? lowerer.declareHiddenLocal("%dynCallString", DYN) : null;
  const memberRead: IrExpr = {
    kind: "dynKeyGet",
    key: { kind: "strLit", value: access.name.text, type: STRING, loc: locOf(access) },
    value: receiver,
    type: DYN,
    loc: locOf(access),
  };
  // When every argument is a literal, nothing can observe whether the
  // member is read before or after them: only the other branch reads it,
  // and the string branch holds no callee at all.
  const lateMember = !wrappers && call.arguments.nodes.every(isLiteralArgument);
  const calleeLocal = lateMember ? null : lowerer.declareHiddenLocal("%dynCallCallee", DYN);
  const callee = calleeLocal ? varRef(calleeLocal.id, DYN, loc) : memberRead;
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: receiverLocal.id, init: recv, loc },
    ...(calleeLocal
      ? [
          {
            kind: "varDecl" as const,
            localId: calleeLocal.id,
            init: {
              kind: "ternary" as const,
              cond: receiverIsString,
              then: dynUndefinedExpr(loc),
              else_: memberRead,
              type: DYN,
              loc,
            },
            loc,
          },
        ]
      : []),
    ...(builtinLocal
      ? [
          {
            kind: "varDecl" as const,
            localId: builtinLocal.id,
            init: {
              kind: "logical" as const,
              op: "||" as const,
              left: receiverIsString,
              right: {
                kind: "libCall" as const,
                fn: "wrapper.isStringMethod" as const,
                args: [callee, nameLit],
                type: BOOL,
                loc,
              },
              type: BOOL,
              loc,
            },
            loc,
          },
        ]
      : []),
  ];
  const args = call.arguments.nodes.map((node) => {
    const lowered = lowerer.lowerExpr(node);
    // A unit-typed argument (`f()` of a void function, a literal undefined
    // or null) has no local storage of its own: hold it as the dynamic
    // value both branches receive.
    const value =
      lowered.type.kind === "void" ||
      lowered.type.kind === "undefinedT" ||
      lowered.type.kind === "nullT"
        ? lowerer.coerceToExpected(lowered, DYN)
        : lowered;
    const local = lowerer.declareHiddenLocal("%dynCallArg", value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    return { node, value: varRef(local.id, value.type, value.loc) };
  });
  // String.prototype methods ignore arguments past the ones they read.
  const arity = DYN_STRING_ONLY_ARITY[access.name.text] ?? call.arguments.nodes.length;
  // Without wrapper objects the string branch runs only when the dynTest
  // above found a string in the receiver local, which nothing rebinds:
  // the conversion reads the string without checking it again.
  const stringReceiver = (): IrExpr =>
    stringLocal
      ? { kind: "dynCheck", value: varRef(stringLocal.id, DYN, loc), type: STRING, loc }
      : { kind: "dynCheck", value: receiver, kindProven: true, type: STRING, loc };
  const lowerString = (): IrExpr | null =>
    (call.arguments.nodes.length <= arity
      ? lowerRegexMethodCall(lowerer, call, access, stringReceiver)
      : null) ??
    lowerStringMethodCall(
      lowerer,
      call,
      access,
      stringReceiver,
      call.arguments.nodes.slice(0, arity),
    );
  const stringCall = lowerer.withExpressionOverrides(args, lowerString);
  const memberCall: IrExpr = {
    kind: "dynCall",
    callee,
    receiver,
    calleeName: v8CalleeText(access),
    args: args.map((arg) => lowerer.coerceToExpected(arg.value, DYN)),
    type: DYN,
    loc,
  };
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "ternary",
      cond: isString,
      then: stringCall
        ? stringLocal
          ? {
              kind: "seqExpr",
              stmts: [
                {
                  kind: "varDecl",
                  localId: stringLocal.id,
                  init: {
                    kind: "ternary",
                    cond: receiverIsString,
                    then: receiver,
                    else_: {
                      kind: "libCall",
                      fn: "wrapper.thisString",
                      args: [receiver, nameLit],
                      type: DYN,
                      loc,
                    },
                    type: DYN,
                    loc,
                  },
                  loc,
                },
              ],
              result: lowerer.coerceToExpected(stringCall, DYN),
              type: DYN,
              loc,
            }
          : lowerer.coerceToExpected(stringCall, DYN)
        : nodeThrowExpr(
            0,
            "SC1090",
            `method calls like '${ts.getTextOfNode(access)}' on a string are not supported yet [SC1090 at ${ts.getSourceFileOfNode(call).fileName}:${ts.getLineAndCharacterOfPosition(ts.getSourceFileOfNode(call), ts.tokenStartOfNode(call)).line + 1}]`,
            DYN,
            loc,
          ),
      else_: memberCall,
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** Prototype method names of the checked-dynamic tree-representable kinds (String, Array,
 * Object, Function, Number prototypes): a dyn receiver call on one of
 * these could be a REAL method on a real value, which a stored-member
 * read would answer incorrectly — they keep the fence. Everything else
 * is own-property-or-throw for every dyn value (the honest dynCall). */
const DYN_PROTO_METHOD_NAMES = new Set([
  // Object.prototype
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
  // Function.prototype
  "apply",
  "bind",
  "call",
  // Array.prototype (less the dyn-claimed filter/flatMap — still listed:
  // the claim above runs first)
  "at",
  "concat",
  "copyWithin",
  "entries",
  "every",
  "fill",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "unshift",
  "values",
  "with",
  // String.prototype (the shared-name remainder — the string-only set
  // was claimed above)
  "anchor",
  "big",
  "blink",
  "bold",
  "codePointAt",
  "fixed",
  "fontcolor",
  "fontsize",
  "isWellFormed",
  "italics",
  "link",
  "localeCompare",
  "normalize",
  "small",
  "strike",
  "sub",
  "sup",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toWellFormed",
  // Number.prototype
  "toExponential",
  "toFixed",
  "toPrecision",
]);

/** The DYN_PROTO_METHOD_NAMES that only String.prototype declares among
 * the dyn-representable kinds' prototypes. */
const DYN_STRING_PROTO_ONLY_NAMES = new Set([
  "anchor",
  "big",
  "blink",
  "bold",
  "codePointAt",
  "fixed",
  "fontcolor",
  "fontsize",
  "isWellFormed",
  "italics",
  "link",
  "localeCompare",
  "normalize",
  "small",
  "strike",
  "sub",
  "sup",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toWellFormed",
]);

/** The SHARED prototype names scr_dyn_invoke dispatches at runtime (the
 * subset of DYN_PROTO_METHOD_NAMES with a receiver-kind dispatch): the
 * runtime runs the real method for the receiver's kind, throws Node's
 * is-not-a-function where the kind's prototype lacks the name, and
 * throws the 'not supported yet' Error on real-but-unimplemented pairs. */
const DYN_DISPATCH_METHODS = new Set([
  // KeyObject.prototype's conversion dispatches on the handle, which has no
  // stored member value to read (scr_lib.c/scr_pki.c reach it).
  "toCryptoKey",
  "toFixed",
  "toExponential",
  "segment",
  "containing",
  "resolvedOptions",
  // Object.prototype.isPrototypeOf on a typed receiver whose value is
  // checked-dynamic (`Object.prototype` itself, an `Object.create` result):
  // the shared dispatch answers the inherited method on every dyn kind that
  // has Object.prototype on its chain.
  "isPrototypeOf",
  "test",
  "exec",
  "apply",
  "bind",
  "call",
  "push",
  "pop",
  "shift",
  "unshift",
  "slice",
  "splice",
  "at",
  "indexOf",
  "lastIndexOf",
  "includes",
  "join",
  "concat",
  "reverse",
  "sort",
  "forEach",
  "map",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "reduce",
  "reduceRight",
  // The native-handle receiver surface (SCR_DYN_HANDLE — req/res/socket
  // boxed through the checked-dynamic boundary): these names dispatch on
  // the runtime kind so a boxed IncomingMessage/ServerResponse/Socket
  // routes onto the same entry points the static lowerings use (modeled
  // members) or the 'not supported yet' error path (real-but-unmodeled ones).
  // On every other dyn kind they answer exactly what the stored-member
  // path answered (OBJ own members call; the rest throw Node's
  // is-not-a-function).
  "on",
  "once",
  "addListener",
  "removeListener",
  "off",
  "removeAllListeners",
  "emit",
  "prependListener",
  "prependOnceListener",
  "listeners",
  "listenerCount",
  // The rest of EventEmitter.prototype, which compiled emitters answer
  // through the class dispatch (class-dynamic-dispatch.ts).
  "rawListeners",
  "eventNames",
  "setMaxListeners",
  "getMaxListeners",
  "write",
  "end",
  "destroy",
  "pipe",
  "unpipe",
  "resume",
  "pause",
  "setEncoding",
  "setDefaultEncoding",
  "setTimeout",
  "read",
  "isPaused",
  "writeHead",
  "setHeader",
  "getHeader",
  "hasHeader",
  "removeHeader",
  "getHeaders",
  "getHeaderNames",
  "appendHeader",
  "flushHeaders",
  "add",
  "append",
  "delete",
  "get",
  "getSetCookie",
  "has",
  "set",
  "clear",
  "keys",
  "values",
  "entries",
  "next",
  "return",
  "writeContinue",
  "writeEarlyHints",
  "writeInformation",
  "cork",
  "uncork",
  "addTrailers",
  "ref",
  "unref",
  "address",
  "setNoDelay",
  "setKeepAlive",
  "connect",
  "resetAndDestroy",
  "destroySoon",
  // The Agent handle's own member (no other dyn prototype declares it,
  // so the remainder keeps the stored-member answers).
  "getName",
  // The netServer half of the handle surface (`let server; server =
  // createServer(...)` — the handle lives in a dyn binding whose
  // closures the checker cannot narrow): listen/close dispatch onto the
  // server ops; no other dyn prototype declares either name, so the
  // remainder keeps the stored-member answers.
  "listen",
  "close",
  // The native WHATWG readable-stream and AbortSignal handles used by
  // static fetch. These route through SCR_DYN_HANDLE dispatch just like
  // the http/net names above.
  "getReader",
  "cancel",
  "releaseLock",
  "enqueue",
  "error",
  "throwIfAborted",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "preventDefault",
  "stopPropagation",
  "stopImmediatePropagation",
  "composedPath",
  "json",
  "text",
  "bytes",
  "arrayBuffer",
  // Promise.prototype (SCR_DYN_PROMISE receivers): the reaction trio
  // registers native reactions (scr_dyn_promise_then); on every other dyn
  // kind then/catch/finally answer the stored-member path (OBJ own
  // members call, the rest throw Node's is-not-a-function).
  "then",
  "catch",
  "finally",
  // The h2 session/stream half (SCR_DYNH_H2_SESSION/STREAM — boxed
  // through a mustCall-wrapped listener's parameter): request/respond
  // and the stream/session methods dispatch onto the http2 ops. Names
  // shared with the http/net surface (write/end/close/on/...) are
  // already above; these are the h2-only additions.
  "respond",
  "respondWithFile",
  "respondWithFD",
  "pushStream",
  "request",
  "sendTrailers",
  "priority",
  "settings",
  "goaway",
  "ping",
  "additionalHeaders",
  "altsvc",
  "origin",
  // FinalizationRegistry's methods (scr_finalization_registry_new) and
  // WeakRef's (scr_weak_ref_new).
  "register",
  "unregister",
  "deref",
  // Worker and MessagePort methods use the owning context's handle adapter.
  "postMessage",
  "terminate",
  "start",
  "hasRef",
]);

/** Whether `receiver` is a BroadcastChannel, whose second postMessage
 * argument Node ignores. */
function isBroadcastChannelReceiver(lowerer: Lowerer, receiver: ts.Expression): boolean {
  const symbol = lowerer.typeOf(receiver)?.getSymbol?.();
  return symbol !== undefined && ts.symbolName(symbol) === "BroadcastChannel";
}

/** Whether a worker/port postMessage's transfer list may hold a value that is
 * not a MessagePort — an ArrayBuffer — so the program links the buffer unit
 * and can detach the sender's buffer as Node's transfer does. A list of only
 * statically known MessagePorts, an empty list, no list, or a
 * BroadcastChannel receiver leaves the unit out. */
function transferListMayCarryBuffer(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: ts.Expression,
): boolean {
  if (call.arguments.nodes.length < 2) return false;
  if (isBroadcastChannelReceiver(lowerer, receiver)) return false;
  /* Lowering also dispatches synthesized postMessage calls whose argument
   * list may be shorter than the node's; only a real second argument can
   * name a transfer list. */
  return transferArgMayCarryBuffer(lowerer, call.arguments.nodes[1]);
}

/** A postMessage reached through a computed key (`port["postMessage"](...)`)
 * or a bound method value (`port.postMessage.bind(port)`): the dotted call
 * check in lowerDynDispatchMethodCall never sees those spellings, so a
 * transfer through one of them still links the buffer unit. A bound function
 * carries its transfer list to the later call, so any bound postMessage links
 * it. */
function noteComputedOrBoundPostMessage(lowerer: Lowerer, call: ts.CallExpression): void {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "bind") {
    const target = callee.expression;
    const receiver =
      ts.isPropertyAccessExpression(target) && !target.questionDotToken
        ? target.name.text === "postMessage"
          ? target.expression
          : null
        : ts.isElementAccessExpression(target) &&
            !target.questionDotToken &&
            lowerer.foldedStringKeyOf(target.argumentExpression) === "postMessage"
          ? target.expression
          : null;
    if (receiver !== null && !isBroadcastChannelReceiver(lowerer, receiver))
      lowerer.buffersMutable = true;
    return;
  }
  if (
    ts.isElementAccessExpression(callee) &&
    !callee.questionDotToken &&
    lowerer.foldedStringKeyOf(callee.argumentExpression) === "postMessage" &&
    transferListMayCarryBuffer(lowerer, call, callee.expression)
  )
    lowerer.buffersMutable = true;
}

export function lowerDynDispatchMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recv: IrExpr,
  arrayReceiver: boolean,
): IrExpr | null {
  const method = access.name.text;
  if (
    (!DYN_DISPATCH_METHODS.has(method) && !isJsSourceFile(ts.getSourceFileOfNode(call))) ||
    lowerer.chainBlocked(call, access)
  )
    return null;
  if (method === "postMessage" && transferListMayCarryBuffer(lowerer, call, access.expression))
    lowerer.buffersMutable = true;
  // readable.compose lowers its stages from their syntax, so it needs the
  // stream's class: a stream a JavaScript function returns untyped has none.
  if (method === "compose") {
    const recvT = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
    if (
      recvT?.kind === "object" &&
      streamSidesOf(lowerer, lowerer.classes.get(recvT.className)) !== null
    ) {
      lowerer.noLowering(
        "readable.compose on a stream held as a checked-dynamic value",
        call,
        "type the stream where it comes from, such as a JSDoc @returns {Readable} on the function that returns it",
      );
    }
  }
  if (call.arguments.nodes.some((arg) => ts.isSpreadElement(arg))) {
    const loc = locOf(call);
    const local = lowerer.declareHiddenLocal("%spreadReceiver", DYN);
    const receiver = varRef(local.id, DYN, loc);
    const callee: IrExpr = {
      kind: "dynKeyGet",
      value: receiver,
      key: { kind: "strLit", value: method, type: STRING, loc },
      type: DYN,
      loc,
    };
    const spread = lowerSpreadArgsCall(lowerer, call, callee, loc);
    if (spread?.kind === "dynCall")
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: recv, loc },
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "dyn.arrayPrototype", args: [], type: DYN, loc },
            loc,
          },
        ],
        result: { ...spread, receiver },
        type: DYN,
        loc,
      };
    lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  const predicate =
    method === "filter" && call.arguments.nodes[0]
      ? lowerer.lowerExpr(call.arguments.nodes[0])
      : null;
  if (arrayReceiver && predicate?.type.kind === "func" && predicate.type.ret.kind === "void") {
    lowerer.unsupported(
      "SC1090",
      call.arguments.nodes[0]!,
      "'.filter()' with a void-returning predicate (the callback return value is erased before its truthiness can be tested)",
    );
  }
  // A dynamic argument array consumed immediately by the fixed-arity arrow
  // apply lowering below never exposes its surplus tail. Keep a pushed
  // static-only value's evaluation and the array length mutation, but store
  // undefined in that unobserved slot so no impossible dyn conversion is
  // invented. If the slot falls inside the typed prefix, its dynCheck fails
  // at the callback boundary; valid callers preserve the original prefix.
  if (
    method === "push" &&
    call.arguments.nodes.length === 1 &&
    ts.isIdentifier(access.expression) &&
    ts.isExpressionStatement(call.parent) &&
    ts.isBlock(call.parent.parent)
  ) {
    const receiverSymbol = lowerer.checker.getSymbolAtLocation(access.expression);
    const block = call.parent.parent;
    const statementIndex = block.statements.nodes.indexOf(call.parent);
    const next = statementIndex >= 0 ? block.statements.nodes[statementIndex + 1] : undefined;
    let returned = next && ts.isReturnStatement(next) ? next.expression : undefined;
    while (returned && ts.isParenthesizedExpression(returned)) returned = returned.expression;
    const apply =
      returned &&
      ts.isCallExpression(returned) &&
      ts.isPropertyAccessExpression(returned.expression) &&
      returned.expression.name.text === "apply"
        ? returned
        : null;
    const argsNode = apply?.arguments?.nodes[1];
    const sameArgs =
      receiverSymbol !== undefined &&
      argsNode !== undefined &&
      ts.isIdentifier(argsNode) &&
      lowerer.checker.getSymbolAtLocation(argsNode) === receiverSymbol;
    const applyAccess =
      apply && ts.isPropertyAccessExpression(apply.expression) ? apply.expression : null;
    const applyTarget = applyAccess?.expression;
    const arrow = applyTarget ? arrowSignatureOf(lowerer, applyTarget) : null;
    const target =
      applyTarget && ts.isIdentifier(applyTarget) ? lowerer.peekLocal(applyTarget) : null;
    const targetParams =
      target?.type.kind === "func" && target.type.rest !== true ? target.type.params : null;
    if (
      sameArgs &&
      arrow !== null &&
      targetParams !== null &&
      targetParams.every((param) =>
        canDynCheckTo(
          param,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        ),
      )
    ) {
      const value = lowerer.lowerExpr(call.arguments.nodes[0]!);
      if (value.type.kind !== "dyn" && !lowerer.dynConvertible(value.type)) {
        const saved = lowerer.declareHiddenLocal("%applyTail", DYN);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: saved.id, init: recv, loc: locOf(access.expression) },
            { kind: "exprStmt", expr: value, loc: value.loc },
          ],
          result: {
            kind: "dynInvoke",
            recv: { kind: "varRef", localId: saved.id, type: DYN, loc: locOf(access.expression) },
            method,
            calleeName: v8CalleeText(access),
            args: [dynUndefinedExpr(locOf(call.arguments.nodes[0]!))],
            type: DYN,
            loc: locOf(call),
          },
          type: DYN,
          loc: locOf(call),
        };
      }
    }
  }
  // `String`, `Number` or `Boolean` as the callback of an array method
  // (`values.map(String)` over an unknown array): the method calls it with
  // each element, whatever its type, and cannot observe which function
  // value it received, so it gets the conversion of any argument.
  const arrayCallbackReceiver =
    ARRAY_CALLBACK_METHODS.has(method) &&
    lowerer.checker.isArrayType(lowerer.typeOf(access.expression));
  const args = call.arguments.nodes.map((arg, i) => {
    const primitive =
      i === 0 && arrayCallbackReceiver && ts.isIdentifier(arg)
        ? stdlibGlobalNameOf(lowerer, arg)
        : null;
    if (primitive === "String" || primitive === "Number" || primitive === "Boolean")
      return lowerer.coerceInto(
        arg,
        primitiveConversionCallback(lowerer, primitive, locOf(arg), true),
        DYN,
      );
    if (i === 0 && predicate) return lowerer.coerceInto(arg, predicate, DYN);
    // The receiver of call, apply or bind (lowerFunctionMethodArgs).
    if (i === 0 && (method === "bind" || method === "call" || method === "apply")) {
      const stream = processStreamReceiver(lowerer, arg);
      if (stream) return stream;
    }
    const undefinedArg = lowerStaticallyUndefinedArgument(lowerer, arg);
    return undefinedArg
      ? defaultAfterUndefined(undefinedArg, dynUndefinedExpr(locOf(arg)))
      : lowerer.lowerExprExpecting(arg, DYN);
  });
  return {
    kind: "dynInvoke",
    recv,
    method,
    calleeName: v8CalleeText(access),
    args,
    type: DYN,
    loc: locOf(call),
  };
}

/** Every String.prototype method name a typed or dyn string lowering
 * answers. */
function isStringMethodName(name: string): boolean {
  return (
    Object.hasOwn(STR_METHODS, name) ||
    STRING_INDEX_METHODS.has(name) ||
    DYN_STRING_ONLY_METHODS.has(name) ||
    isDynPrimitiveKindMethod(name) ||
    name === "normalize" ||
    name === "lastIndexOf"
  );
}

/** How many arguments each DYN_STRING_ONLY_METHODS method reads. */
const DYN_STRING_ONLY_ARITY: Readonly<Record<string, number>> = {
  charCodeAt: 1,
  charAt: 1,
  startsWith: 2,
  endsWith: 2,
  substring: 2,
  repeat: 1,
  trim: 0,
  trimStart: 0,
  trimEnd: 0,
  split: 2,
  padStart: 2,
  padEnd: 2,
  toLowerCase: 0,
  toUpperCase: 0,
  replace: 2,
  replaceAll: 2,
  match: 1,
  matchAll: 1,
  search: 1,
};

/** STR_METHODS ∪ the regex-form names, MINUS everything Array (or any
 * other dyn kind's prototype) also declares. */
const DYN_STRING_ONLY_METHODS = new Set([
  "charCodeAt",
  "charAt",
  "startsWith",
  "endsWith",
  "substring",
  "repeat",
  "trim",
  "trimStart",
  "trimEnd",
  "split",
  "padStart",
  "padEnd",
  "toLowerCase",
  "toUpperCase",
  "replace",
  "replaceAll",
  "match",
  "matchAll",
  "search",
]);

/** `Array.isArray(v)` — a real runtime test on `unknown` values (the checked-dynamic tree's
 * array kind: dyn arrays answer true, bytes/objects/scalars false — exactly
 * JS, Uint8Array included), a compile-time constant on statically-typed
 * ones (an `T[]` value IS an array, every other static kind is not; a
 * computed argument is evaluated and its value discarded, the
 * `in`-operator discipline; unions fence with the narrow-first hint). Null
 * when the callee isn't THE
 * stdlib Array.isArray, so the chain keeps trying. */
function lowerArrayIsArrayCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (lowerer.stdlibGlobalMember(access, "Array") !== "isArray") return null;
  if (call.arguments.nodes.length !== 1) return null; // the stdlib chokepoint fences
  const argNode = call.arguments.nodes[0]!;
  let arg = lowerer.lowerExpr(argNode);
  const loc = locOf(call);
  // A checker-narrowed dyn read arrives as a validated extraction (the
  // dynCheck bridge). The runtime value may be wider than the flow type
  // claims (an overload narrower than what arrives), so test the dyn value
  // itself instead of folding on the extracted type (typeof's rule).
  if (arg.kind === "dynCheck" && arg.value.type.kind === "dyn") arg = arg.value;
  if (arg.type.kind === "dyn") {
    // With Node islands the value may be an island array (scope-B NI-4).
    if (lowerer.nodeIslands !== null)
      return { kind: "libCall", fn: "nodeIsland.isArray", args: [arg], type: BOOL, loc };
    return { kind: "dynTest", test: "array", value: arg, type: BOOL, loc };
  }
  if (arg.type.kind === "union") {
    // A union answers by its RUNTIME TAG: true iff the active arm is an
    // array value (homogeneous array or fixed tuple; bytes arms answer
    // false — Array.isArray(new Uint8Array) is false in JS too). One
    // array arm compiles to the plain tag test
    // (`Array.isArray(tlds)` on `string | readonly string[]` — the
    // narrowing test tsc's control flow then builds on); several array
    // arms OR their tag tests, and zero arms fold to false — both only
    // over side-effect-free reads. Opaque arms have no static tag answer
    // and keep the narrow-first fence.
    const unionId = arg.type.unionId;
    const def = lowerer.unions.get(unionId);
    const opaque = !def || def.arms.some((a) => a.kind === "dyn" || a.kind === "caught");
    const arrayTags = lowerer.arrayValueTags(arg.type.unionId);
    const freeRead = arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet";
    if (!opaque && arrayTags.length === 1) {
      return {
        kind: "unionIsTag",
        unionId: arg.type.unionId,
        tag: arrayTags[0]!,
        negated: false,
        value: arg,
        type: BOOL,
        loc,
      };
    }
    if (!opaque && arrayTags.length === 0) {
      // No arm is an array: the read runs for its effects and the answer
      // is false whichever arm is active.
      const answer: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
      if (freeRead) return answer;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: arg, loc }],
        result: answer,
        type: BOOL,
        loc,
      };
    }
    if (!opaque && freeRead && arrayTags.length > 1) {
      return arrayTags
        .map((tag): IrExpr => ({
          kind: "unionIsTag",
          unionId: unionId,
          tag,
          negated: false,
          value: arg,
          type: BOOL,
          loc,
        }))
        .reduce((left, right) => ({ kind: "logical", op: "||", left, right, type: BOOL, loc }));
    }
    lowerer.unsupported(
      "SC1090",
      argNode,
      `Array.isArray on '${lowerer.fmt(arg.type)}' values (narrow first: check a discriminant field, or compare with '!== undefined'/'!== null' for unit arms)`,
    );
  }
  if (arg.type.kind === "caught") return null;
  const folded: IrExpr = {
    kind: "boolLit",
    value: lowerer.isArrayValueType(arg.type),
    type: BOOL,
    loc,
  };
  if (arg.kind === "varRef" || arg.kind === "recordGet" || arg.kind === "fieldGet") return folded;
  // A computed argument (`Array.isArray(make())`, `Array.isArray([1, 2])`)
  // still answers from its static type, so evaluate the argument for its
  // effects and discard the value. `undefined`/`null` lower to a bare unitLit,
  // which carries no effect and is not a valid IR expression statement.
  if (arg.kind === "unitLit") return folded;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: arg, loc }],
    result: folded,
    type: BOOL,
    loc,
  };
}

/** Predicate declarations currently being inlined — re-entrancy guard
 * (a self-recursive guard body would otherwise inline forever). */
const inliningPredicates = new Set<ts.Symbol>();

/** `p(err)` where err is a CATCH BINDING and p a top-level type-guard
 * `(x: unknown) => x is T` whose body is a single `return <expr>;`: lowers
 * <expr> in the caller with the parameter aliased to the caught local.
 * Null when the callee isn't that shape (ordinary paths — and their
 * caught-argument fences — apply). */
function lowerCaughtPredicateCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  caughtLocal: IrLocal,
): IrExpr | null {
  if (call.questionDotToken) return null;
  const callee = call.expression;
  if (!ts.isIdentifier(callee)) return null;
  const symbol = lowerer.resolveValueSymbol(callee);
  const decl = symbol ? symbol.declarations.find(ts.isFunctionDeclaration) : undefined;
  if (!symbol || !decl || !decl.body) return null;
  if (!decl.type || !ts.isTypePredicateNode(decl.type)) return null;
  if (decl.parameters.nodes.length !== 1) return null;
  const param = decl.parameters.nodes[0]!;
  if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return null;
  const paramSymbol = lowerer.checker.getSymbolAtLocation(param.name);
  if (!paramSymbol) return null;
  const ret = decl.body.statements.nodes.length === 1 ? decl.body.statements.nodes[0] : undefined;
  // A longer guard whose parameter is `unknown` (or `any`) takes the caught
  // value as an ordinary checked-dynamic argument: the call path converts
  // the binding, and the narrowed binding reads through the same value.
  if (
    (!ret || !ts.isReturnStatement(ret) || !ret.expression) &&
    lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(paramSymbol))?.kind === "dyn"
  )
    return null;
  if (!ret || !ts.isReturnStatement(ret) || !ret.expression) {
    lowerer.unsupported(
      "SC1090",
      call,
      `the type-guard '${callee.text}' on a catch binding (only single-'return' guard bodies inline over the caught value)`,
    );
  }
  if (inliningPredicates.has(symbol)) {
    lowerer.unsupported(
      "SC1090",
      call,
      `the self-recursive type-guard '${callee.text}' on a catch binding`,
    );
  }
  inliningPredicates.add(symbol);
  lowerer.scopes.push(new Map([[paramSymbol, caughtLocal]]));
  try {
    const result = lowerer.lowerExpr(ret.expression);
    return lowerer.ensureBool(result, ret.expression);
  } finally {
    lowerer.scopes.pop();
    inliningPredicates.delete(symbol);
  }
}

/** Radix-free `.toString()` on a PRIMITIVE receiver: numbers take the
 * STATIC JS-exact number formatter — the same `toString` node templates
 * and String(n) lower to (Number::toString with radix 10 IS that
 * conversion, per spec) — booleans the "true"/"false" texts, and strings
 * the identity read (String.prototype.toString returns `this`). The
 * explicit-radix number form uses the native radix formatter;
 * null for other receivers, argument shapes, or non-lib members (a
 * user's own `.toString` takes the ordinary paths). */
function lowerNumberToStringCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(call, access)) return null;
  if (
    access.name.text !== "toString" ||
    call.arguments.nodes.length > 1 ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  const recvKind = lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind;
  if (recvKind !== "f64" && recvKind !== "bool" && recvKind !== "string") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const operand = checkerTypedReceiver(
    lowerer,
    access.expression,
    lowerer.lowerExpr(access.expression),
    "toString",
  );
  // JavaScript array and typed-array reads can still be undefined even
  // when the checker declares a number. Preserve that runtime value and
  // let native method dispatch format numbers or throw for missing data.
  if (operand.type.kind === "dyn") {
    return {
      kind: "libCall",
      fn: "dyn.toString",
      args: [
        operand,
        call.arguments.nodes[0]
          ? lowerer.lowerExprExpecting(call.arguments.nodes[0], DYN)
          : dynUndefinedExpr(locOf(call)),
        { kind: "strLit", value: ts.getTextOfNode(access), type: STRING, loc: locOf(call) },
      ],
      type: STRING,
      loc: locOf(call),
    };
  }
  if (call.arguments.nodes.length === 1) {
    if (operand.type.kind !== "f64") return null;
    const arg = call.arguments.nodes[0]!;
    // A number radix needs no box: ToIntegerOrInfinity of a number is a
    // truncation, which the typed entry point applies itself.
    if (!ts.isSpreadElement(arg) && lowerer.mapTypeOf(lowerer.typeOf(arg))?.kind === "f64") {
      const radix = lowerer.lowerExpr(arg);
      if (radix.type.kind === "f64") {
        return {
          kind: "libCall",
          fn: "num.toStringRadixF64",
          args: [operand, radix],
          type: STRING,
          loc: locOf(call),
        };
      }
      return {
        kind: "libCall",
        fn: "num.toStringRadix",
        args: [operand, lowerer.coerceToExpected(radix, DYN)],
        type: STRING,
        loc: locOf(call),
      };
    }
    return {
      kind: "libCall",
      fn: "num.toStringRadix",
      args: [operand, lowerer.lowerExprExpecting(arg, DYN)],
      type: STRING,
      loc: locOf(call),
    };
  }
  if (operand.type.kind === "string") return operand; // identity, receiver evaluated
  if (operand.type.kind !== "f64" && operand.type.kind !== "bool") return null;
  return { kind: "toString", operand, type: STRING, loc: locOf(call) };
}

/** Radix-free `.toString()` on a UNION receiver whose every arm has one
 * (string identity, JS-exact number/bool texts, and the Buffer arm's
 * utf8 decode — Node's default encoding): the per-union ToString
 * helper dispatches on the tag, so `chunk.toString()` over the ngrok
 * `Buffer | string` listener param needs no narrowing. Unit-armed
 * unions stay out — `(undefined).toString()` THROWS in JS, and
 * claiming it here would print "undefined" instead. Null for
 * other receivers/arms (the narrow-first fences stay). */
function lowerUnionToStringCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  // An optional step the chain already guarded (`s?.toString()`,
  // `chunk?.toString()` on a `Buffer | string | undefined` slot) arrives
  // with its receiver proven non-nullish.
  if (
    (call.questionDotToken && !lowerer.chainHandled.has(call)) ||
    (access.questionDotToken && !lowerer.chainHandled.has(access))
  )
    return null;
  if (access.name.text !== "toString") return null;
  // `.toString("utf8")` on `string | Buffer` (a Buffer's default decode;
  // String.prototype.toString ignores its arguments): the same helper.
  const args = call.arguments.nodes;
  const utf8Arg =
    args.length === 1 && ts.isStringLiteralLike(args[0]!) && /^utf-?8$/i.test(args[0].text);
  if (args.length !== 0 && !utf8Arg) return null;
  const rawRecvTs = lowerer.typeOf(access.expression);
  const recvTs =
    (access.questionDotToken !== undefined && lowerer.chainHandled.has(access)) ||
    (call.questionDotToken !== undefined && lowerer.chainHandled.has(call))
      ? lowerer.checker.getNonNullableType(rawRecvTs)
      : rawRecvTs;
  const recvT = lowerer.mapTypeOf(recvTs);
  if (recvT?.kind !== "union") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const def = lowerer.unions.get(recvT.unionId);
  if (
    utf8Arg &&
    !def?.arms.every((a) => a.kind === "string" || (a.kind === "bytes" && a.elem === "u8"))
  )
    return null;
  const stringable = def?.arms.every(
    (a) =>
      a.kind === "string" ||
      a.kind === "f64" ||
      a.kind === "bool" ||
      (a.kind === "bytes" && a.elem === "u8"),
  );
  if (!stringable) return null;
  let operand = lowerer.lowerExpr(access.expression);
  if (operand.type.kind !== "union") return null;
  // A flow-narrowed read keeps its wider storage union (`string | number`
  // after `!Array.isArray(h.host)` over a `string | number | string[]`
  // slot): retag it to the proven union before the per-union helper.
  if (operand.type.unionId !== recvT.unionId) {
    operand = lowerer.coerceInto(access.expression, operand, recvT);
    if (operand.type.kind !== "union" || operand.type.unionId !== recvT.unionId) return null;
  }
  return { kind: "toString", operand, type: STRING, loc: locOf(call) };
}

/** `x.toString()` resolving to Object.prototype.toString (stdlib
 * provenance, zero arguments) on a RECORD or program-class receiver:
 * the spec's default answer is the constant "[object Object]". Records
 * carry no method storage at all, and a class receiver folds only when
 * neither its chain nor ANY subclass declares toString (dynamic
 * dispatch could reach an override otherwise — and a resolved override
 * is the USER's symbol, which never lands here). Pure receivers elide
 * evaluation; effectful ones evaluate through an interned identity
 * helper so the receiver's effects keep their place. */
function lowerDefaultToStringCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "toString" || call.arguments.nodes.length !== 0) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const recvT = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (!recvT) return null;
  if (recvT.kind === "object") {
    const info = lowerer.classes.get(recvT.className);
    // Runtime-provided classes (Error, EventEmitter, streams) have real
    // toString stories of their own — only source-declared classes fold.
    if (!info || !info.decl) return null;
    if (lowerer.findMethodOn(info, "toString") !== null) return null;
    if (lowerer.overrideBelow(info, "toString")) return null;
    if (findGenericMethodOn(lowerer, info, "toString") !== null) return null;
  } else if (recvT.kind !== "record") {
    return null;
  }
  const loc = locOf(call);
  if (recvT.kind === "record" && isPerfEntryType(lowerer, recvT)) {
    return perfEntryTag(lowerer, lowerer.lowerExpr(access.expression), recvT, loc);
  }
  const constant: IrExpr = { kind: "strLit", value: "[object Object]", type: STRING, loc };
  // `(<A>{}).toString()` — assertion-wrapped literals and plain reads
  // have nothing to evaluate; pureObjectToStringReceiver widens
  // pureReceiverNode with the empty object literal.
  // A null-prototype record (Object.groupBy) has no toString: Node
  // throws "<callee> is not a function".
  const nullProtoT = nullProtoRecordShape(lowerer, recvT);
  const missing = nullProtoT ? `${ts.getTextOfNode(access)} is not a function` : null;
  // A linked copy or a record with a kept source answers as its source
  // does (record-links.ts).
  const linked = !missing && recvT.kind === "record" && recordMayKeepSource(lowerer, recvT);
  if (!missing && pureObjectToStringReceiver(access.expression))
    return linked
      ? recordStringCall(lowerer, lowerer.lowerExpr(access.expression), "string", loc, "constant")
      : constant;
  const recv = lowerer.lowerExpr(access.expression);
  const key = `objToStr:${typeKey(recv.type)}${missing ? `:${missing}` : ""}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%obj.tostr", key);
    lowerer.valueHelpers.set(key, helper);
    const o = varRef("o.0", recv.type, loc);
    const fn: IrFunction = {
      name: helper,
      params: [{ localId: "o.0", name: "o", type: recv.type }],
      returnType: STRING,
      locals: [{ id: "o.0", name: "o", type: recv.type, mutable: false }],
      body: [
        {
          kind: "return",
          value:
            nullProtoT && missing
              ? guardNullProto(o, nullProtoT.shapeId, missing, { ...constant }, loc)
              : { ...constant },
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    if (linked)
      registerLinkedHelper(lowerer, fn, (recvT as IrType & { kind: "record" }).shapeId, "string");
  }
  return { kind: "call", callee: helper, args: [recv], type: STRING, loc };
}

/** pureReceiverNode plus the empty object literal — the default-toString
 * fold's receiver test (an empty literal allocates and nothing more,
 * which the discard cannot observe). */
function pureObjectToStringReceiver(node: ts.Expression): boolean {
  let e = node;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertion(e)
  ) {
    e = e.expression;
  }
  if (ts.isObjectLiteralExpression(e) && e.properties.nodes.length === 0) return true;
  return pureReceiverNode(e);
}

/** `A.hasOwnProperty(lit)` on a PROGRAM CLASS constructor: the own
 * properties of a class object are compile-time-known — its OWN static
 * member names (fields, methods, accessors; inherited statics live on
 * the base, not here) plus the function-object trio prototype/name/
 * length — so a literal key folds to a constant. Builtin classes and
 * non-literal keys keep the fence. */
function lowerClassHasOwnPropertyCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "hasOwnProperty" || call.arguments.nodes.length !== 1) return null;
  if (!ts.isIdentifier(access.expression)) return null;
  const argNode = call.arguments.nodes[0]!;
  if (!ts.isStringLiteralLike(argNode)) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const sym = lowerer.resolveValueSymbol(access.expression);
  const info = sym ? lowerer.classBySymbol.get(sym) : undefined;
  if (!info || !info.decl) return null; // builtin/runtime classes keep the fence
  const key = argNode.text;
  // A reflective class's own properties are its live table, not the
  // declared member list: a key reflection added or replaced is own.
  if (info.reflectiveStatics) {
    const loc = locOf(call);
    return {
      kind: "libCall",
      fn: "dyn.hasOwn",
      args: [
        lowerer.lowerExprExpecting(access.expression, DYN),
        { kind: "strLit", value: key, type: STRING, loc },
      ],
      type: BOOL,
      loc,
    };
  }
  const own = new Set(["prototype", "name", "length"]);
  for (const m of info.decl.members.nodes) {
    const isStatic =
      ts.canHaveModifiers(m) &&
      (ts.getModifiers(m) ?? []).some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword);
    if (!isStatic) continue;
    if (
      !ts.isPropertyDeclaration(m) &&
      !ts.isMethodDeclaration(m) &&
      !ts.isGetAccessorDeclaration(m) &&
      !ts.isSetAccessorDeclaration(m)
    ) {
      continue; // static blocks and constructors carry no own name
    }
    if (ts.isIdentifier(m.name) || ts.isStringLiteralLike(m.name)) own.add(m.name.text);
    else return null; // computed static names — the answer isn't static
  }
  if (!own.has(key)) {
    const loc = locOf(call);
    const data = classStaticDataFor(lowerer, info, key, loc);
    if (data)
      return {
        kind: "libCall",
        fn: "dyn.hasOwn",
        args: [data, { kind: "strLit", value: key, type: STRING, loc }],
        type: BOOL,
        loc,
      };
  }
  return { kind: "boolLit", value: own.has(key), type: BOOL, loc: locOf(call) };
}

/** Side-effect-free receiver test for the CONSTANT primitive-prototype
 * answers (hasOwnProperty below): the constant elides the receiver's
 * evaluation, which is only honest when evaluating it could do nothing —
 * identifiers, literals, and parens over those. */
function pureReceiverNode(node: ts.Expression): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) {
    e = e.expression;
  }
  return (
    ts.isIdentifier(e) ||
    ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.ThisKeyword
  );
}

/** A member call's receiver as the CHECKER types it. An array, tuple or
 * index-signature read keeps an undefined arm in its lowered value even when
 * the checker reads the element as present (noUncheckedIndexedAccess off),
 * because JavaScript reads the member off the value actually stored: the
 * undefined arm throws Node's member-read TypeError before the arguments
 * evaluate, and the present arm takes the static form the checker's type
 * selects. Every other value — a receiver the checker itself types as a
 * union, a dynamic value, a read with no undefined arm — is returned
 * unchanged, so the paths that handled it keep their answer. */
function checkerTypedReceiver(
  lowerer: Lowerer,
  node: ts.Expression,
  value: IrExpr,
  member: string,
): IrExpr {
  if (value.type.kind !== "union") return value;
  const expected = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (expected === null || expected.kind === "union" || isUnitType(expected)) return value;
  return lowerer.runtimeOptionalPropertyReceiver(node, value, expected, member) ?? value;
}

/** The remaining PRIMITIVE prototype surface with a static story, in both
 * member spellings (`x.hasOwnProperty(...)` and `x['hasOwnProperty'](...)`
 * — JS resolves the two identically, so the element spelling routes here
 * from lowerCall's element-access hook):
 *   - `n.toExponential()` and both `n.toFixed()` forms — the static
 *     runtime formatters (num.toExponential's shortest-mantissa form,
 *     num.toFixed0's ties-up integer fast path, and num.toFixed's exact
 *     binary-value rounding for an explicit fractionDigits).
 *   - `hasOwnProperty(lit)` on number/boolean receivers — the boxes own
 *     NOTHING, so any key answers false (a compile-time constant; the
 *     receiver must be effect-free since the constant elides it).
 *   - `hasOwnProperty(lit)` on string receivers — "length" is true,
 *     a canonical array index answers `index < s.length` (indices ARE
 *     own properties of the box, per spec), every other literal false.
 *   - the element-access spellings of `toString()` (the primitive
 *     lowering above) and `charAt(i)` — the two the element hook needs
 *     beyond this file's own claims.
 * Null elsewhere: non-literal keys, other members, other receivers. */
function lowerPrimitiveProtoCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  recv: ts.Expression,
  name: string,
  memberSym: ts.Symbol | undefined,
): IrExpr | null {
  if (call.questionDotToken) return null;
  if (!lowerer.isStdlibSymbol(memberSym)) return null;
  const recvKind = lowerer.mapTypeOf(lowerer.typeOf(recv))?.kind;
  /** The receiver as the checker types it: a runtime-optional read's
   * undefined arm throws Node's member-read TypeError before the arguments
   * evaluate, and the present arm lowers as the primitive the checker
   * names. */
  const lowerReceiver = (): IrExpr =>
    checkerTypedReceiver(lowerer, recv, lowerer.lowerExpr(recv), name);
  if (
    (name === "toFixed" || name === "toExponential") &&
    call.arguments.nodes.length <= 1 &&
    !call.arguments.nodes.some(ts.isSpreadElement) &&
    // toFixed's digits conversion is the same for a typed file: a
    // fractionDigits the checker cannot type (an `any` value) is what Node's
    // ToIntegerOrInfinity answers, and the other casts below stay for the
    // untyped-JavaScript forms.
    (name === "toFixed" || isJsSourceFile(ts.getSourceFileOfNode(call)))
  ) {
    const operand = lowerReceiver();
    if (
      name === "toExponential" &&
      call.arguments.nodes.length === 1 &&
      (operand.type.kind === "dyn" ||
        (operand.type.kind === "union" && lowerer.dynConvertible(operand.type)))
    ) {
      const dispatched = lowerDynPrimitiveMethodCall(
        lowerer,
        call,
        name,
        `${ts.getTextOfNode(recv)}.${name}`,
        lowerer.coerceToExpected(operand, DYN),
      );
      if (dispatched) return dispatched;
    }
    // A statically typed number with a fractionDigits value the checker
    // leaves untyped (`n.toFixed(digits)` where a function assigns `digits`):
    // the number branch of the primitive dispatch converts the argument with
    // Node's ToIntegerOrInfinity and picks the absent form when it is
    // undefined. Without it the call keeps the standard-library fence and
    // throws where Node formats.
    if (name === "toFixed" && operand.type.kind === "f64" && call.arguments.nodes.length === 1) {
      const digits = lowerer.lowerExpr(call.arguments.nodes[0]!);
      const loc = locOf(call);
      if (digits.type.kind === "f64")
        return { kind: "libCall", fn: "num.toFixed", args: [operand, digits], type: STRING, loc };
      if (digits.type.kind === "undefinedT" || digits.type.kind === "void") {
        // The argument is written, so the call is toFixed(0): the exact
        // decimal integer, not the omitted-digits fast path (which answers
        // the shortest round-trip text for a large integer).
        const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
        const exact: IrExpr = {
          kind: "libCall",
          fn: "num.toFixed",
          args: [operand, zero],
          type: STRING,
          loc,
        };
        if (isSafeToDiscard(digits)) return exact;
        // JavaScript evaluates the receiver before its arguments: the
        // discarded digits expression runs after the receiver is read.
        const receiver = lowerer.declareHiddenLocal("%toFixedReceiver", F64);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: receiver.id, init: operand, loc },
            { kind: "exprStmt", expr: digits, loc },
          ],
          result: {
            kind: "libCall",
            fn: "num.toFixed",
            args: [varRef(receiver.id, F64, loc), zero],
            type: STRING,
            loc,
          },
          type: STRING,
          loc,
        };
      }
      const dispatched = lowerDynPrimitiveMethodCall(
        lowerer,
        call,
        name,
        `${ts.getTextOfNode(recv)}.${name}`,
        lowerer.coerceToExpected(operand, DYN),
        [digits],
      );
      if (dispatched) return dispatched;
    }
    if (
      operand.type.kind === "dyn" ||
      (operand.type.kind === "union" && lowerer.dynConvertible(operand.type))
    )
      return {
        kind: "dynInvoke",
        recv: lowerer.coerceToExpected(operand, DYN),
        method: name,
        calleeName: `${v8CalleeText(recv)}.${name}`,
        args: call.arguments.nodes.map((argument) => lowerer.lowerExprExpecting(argument, DYN)),
        type: DYN,
        loc: locOf(call),
      };
  }
  if (
    name === "toPrecision" &&
    call.arguments.nodes.length <= 1 &&
    !call.arguments.nodes.some(ts.isSpreadElement) &&
    isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    recvKind === "union"
  ) {
    const operand = lowerer.lowerExpr(recv);
    if (operand.type.kind === "union" && lowerer.dynConvertible(operand.type)) {
      const dispatched = lowerDynPrimitiveMethodCall(
        lowerer,
        call,
        name,
        `${ts.getTextOfNode(recv)}.${name}`,
        lowerer.coerceToExpected(operand, DYN),
      );
      if (dispatched) return dispatched;
    }
  }
  if (
    recvKind === "f64" &&
    (name === "toPrecision" || (name === "toExponential" && call.arguments.nodes.length === 1))
  ) {
    const typed = lowerExtraNumberMethodCall(lowerer, call, name, lowerReceiver());
    if (typed) return typed;
  }
  if (recvKind !== "f64" && recvKind !== "bool" && recvKind !== "string") return null;
  const loc = locOf(call);
  if (name === "toString" && call.arguments.nodes.length === 0) {
    const operand = lowerReceiver();
    if (operand.type.kind === "string") return operand; // identity
    if (operand.type.kind !== "f64" && operand.type.kind !== "bool") return null;
    return { kind: "toString", operand, type: STRING, loc };
  }
  if (
    (name === "toExponential" || name === "toFixed") &&
    recvKind === "f64" &&
    call.arguments.nodes.length === 0
  ) {
    const operand = lowerReceiver();
    if (operand.type.kind !== "f64") return null;
    const fn = name === "toExponential" ? "num.toExponential" : "num.toFixed0";
    return { kind: "libCall", fn, args: [operand], type: STRING, loc };
  }
  if (name === "toFixed" && recvKind === "f64" && call.arguments.nodes.length === 1) {
    const operand = lowerer.lowerExpr(recv);
    let digits = lowerer.lowerExpr(call.arguments.nodes[0]!);
    // The optional parameter also admits undefined. Exact unit values
    // become the default 0 after preserving any evaluation effects; an
    // optional number selects 0 at runtime through the same narrowed
    // nullish IR used by `digits ?? 0`.
    const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc: digits.loc };
    const defaultUnitDigits = (value: IrExpr): IrExpr =>
      isSafeToDiscard(value)
        ? zero
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: value, loc: value.loc }],
            result: zero,
            type: F64,
            loc: value.loc,
          };
    if (digits.type.kind === "undefinedT" || digits.type.kind === "void") {
      digits = defaultUnitDigits(digits);
    } else if (digits.type.kind === "union") {
      const def = lowerer.unions.get(digits.type.unionId);
      if (def?.arms.every(isUnitType)) {
        digits = defaultUnitDigits(digits);
      } else if (
        def?.arms.length === 2 &&
        def.arms.some((arm) => arm.kind === "f64") &&
        def.arms.some((arm) => arm.kind === "undefinedT")
      ) {
        digits = { kind: "nullish", left: digits, right: zero, type: F64, loc: digits.loc };
      }
    }
    if (operand.type.kind !== "f64" || digits.type.kind !== "f64") return null;
    return { kind: "libCall", fn: "num.toFixed", args: [operand, digits], type: STRING, loc };
  }
  // Number.prototype.toLocaleString("en-US") — the spec makes it
  // NumberFormat(locale).format(this), so the en-US embedded formatter
  // answers exactly. Without a locale (or with `undefined`) the DEFAULT
  // locale answers, over the ICU data scr_intl.c loads; with options, the
  // formatter those options build (lowerNumberToLocaleString).
  if (name === "toLocaleString" && recvKind === "f64") {
    // Exactly undefined (or void): what the absent form means. A union that
    // merely includes undefined may hold a locale at run time and falls
    // through to the refusal below.
    const isUndefined = (node: ts.Expression): boolean => {
      const flags = lowerer.typeOf(node).flags;
      return flags === ts.TypeFlags.Undefined || flags === ts.TypeFlags.Void;
    };
    const defaultLocale =
      call.arguments.nodes.length === 0 ||
      (call.arguments.nodes.length === 1 &&
        !ts.isSpreadElement(call.arguments.nodes[0]!) &&
        isUndefined(call.arguments.nodes[0]!));
    if (defaultLocale) {
      const operand = lowerReceiver();
      if (operand.type.kind !== "f64") return null;
      const stmts: IrStmt[] = [];
      let formatted: IrExpr = operand;
      if (call.arguments.nodes.length === 1) {
        // An explicit undefined may be any expression that evaluates to it
        // (a call, a variable), so it still runs, after the receiver and
        // before the formatting: the receiver's value is read first, so an
        // argument that writes it does not change the number formatted. Its
        // unit value has no standalone representation, so it is coerced
        // into the dynamic slot every argument occupies.
        const receiver = lowerer.declareHiddenLocal("%localeReceiver", F64);
        stmts.push({ kind: "varDecl", localId: receiver.id, init: operand, loc });
        formatted = varRef(receiver.id, F64, loc);
        const arg = call.arguments.nodes[0]!;
        const value = lowerer.lowerExpr(arg);
        stmts.push({
          kind: "exprStmt",
          expr: value.type.kind === "void" ? value : lowerer.coerceInto(arg, value, DYN),
          loc,
        });
      }
      const call_: IrExpr = {
        kind: "libCall",
        fn: "icu.numFormatDefault",
        args: [formatted],
        type: STRING,
        loc,
      };
      return stmts.length ? { kind: "seqExpr", stmts, result: call_, type: STRING, loc } : call_;
    }
    const operand = lowerReceiver();
    if (operand.type.kind !== "f64") return null;
    // The en-US locale with no options: the formatter the runtime embeds.
    const locNode = call.arguments.nodes[0]!;
    if (
      call.arguments.nodes.length === 1 &&
      !ts.isSpreadElement(locNode) &&
      ts.isStringLiteralLike(locNode) &&
      locNode.text === "en-US"
    )
      return { kind: "libCall", fn: "intl.numFormatEnUs", args: [operand], type: STRING, loc };
    // Any other form constructs the Intl.NumberFormat the specification
    // names, over ICU, for this one call.
    return lowerNumberToLocaleString(lowerer, call, operand);
  }
  if (
    name === "charAt" &&
    recvKind === "string" &&
    call.arguments.nodes.length === 1 &&
    !ts.isSpreadElement(call.arguments.nodes[0]!)
  ) {
    const receiver = lowerReceiver();
    if (receiver.type.kind !== "string") return null;
    const idx = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, F64);
    return { kind: "strIntrinsic", method: "charAt", receiver, args: [idx], type: STRING, loc };
  }
  if (name !== "hasOwnProperty" || call.arguments.nodes.length !== 1) return null;
  const argNode = call.arguments.nodes[0]!;
  if (!ts.isStringLiteralLike(argNode)) return null;
  const key = argNode.text;
  if (recvKind === "string") {
    if (/^(0|[1-9][0-9]*)$/.test(key) && Number(key) <= 2 ** 32 - 2) {
      // A canonical array index: an own property exactly when it is in
      // range — `index < s.length` (UTF-16 units, the box's indices).
      const receiver = lowerReceiver();
      if (receiver.type.kind !== "string") return null;
      const len: IrExpr = {
        kind: "strIntrinsic",
        method: "length",
        receiver,
        args: [],
        type: F64,
        loc,
      };
      return {
        kind: "bin",
        op: "<",
        left: { kind: "numLit", value: Number(key), type: F64, loc },
        right: len,
        type: BOOL,
        loc,
      };
    }
    if (!pureReceiverNode(recv)) {
      // A runtime-optional read still evaluates, and its missing arm throws
      // Node's member-read TypeError; the box's constant answer stands.
      const raw = lowerer.lowerExpr(recv);
      const present = checkerTypedReceiver(lowerer, recv, raw, name);
      if (present === raw || present.type.kind !== "string") return null;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: present, loc }],
        result: { kind: "boolLit", value: key === "length", type: BOOL, loc },
        type: BOOL,
        loc,
      };
    }
    return { kind: "boolLit", value: key === "length", type: BOOL, loc };
  }
  // Number/Boolean boxes own nothing: false for every key.
  if (!pureReceiverNode(recv)) {
    const raw = lowerer.lowerExpr(recv);
    const present = checkerTypedReceiver(lowerer, recv, raw, name);
    if (
      present === raw ||
      (present.type.kind !== "f64" &&
        present.type.kind !== "bool" &&
        present.type.kind !== "bigint" &&
        present.type.kind !== "symbol")
    )
      return null;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: present, loc }],
      result: { kind: "boolLit", value: false, type: BOOL, loc },
      type: BOOL,
      loc,
    };
  }
  return { kind: "boolLit", value: false, type: BOOL, loc };
}

/** The uniquely arity-selected overload on an implicit-any receiver whose
 * active monomorphization supplies a concrete type. The checker resolved
 * the original call through `any`, so getResolvedSignature cannot name
 * the declaration-authored overload; typeOf carries the instance's real
 * receiver type. Restricting the fallback to exactly one bodyless
 * signature at this arity avoids recreating TypeScript's overload
 * resolution for same-arity type distinctions. */
function implicitReceiverOverloadReturn(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.TaggedTemplateExpression,
): IrType | null {
  if (
    !ts.isCallExpression(expr) ||
    !ts.isPropertyAccessExpression(expr.expression) ||
    expr.arguments.nodes.some(ts.isSpreadElement)
  ) {
    return null;
  }
  const access = expr.expression;
  const original = lowerer.checker.getTypeAtLocation(access.expression);
  if ((original.flags & ts.TypeFlags.Any) === 0) return null;
  const effective = lowerer.typeOf(access.expression);
  if ((effective.flags & ts.TypeFlags.Any) !== 0) return null;
  const member = lowerer.checker.getPropertyOfType(effective, access.name.text);
  if (!member) return null;
  // The checker's own resolution answers when it names a signature with a
  // mappable result, whatever the receiver's declared `any`: prefer it
  // over the arity fallback below. A resolution through `any` answers a
  // checked-dynamic result, which says nothing about the instance's real
  // member and leaves the fallback to decide.
  const resolved = lowerer.checker.getResolvedSignature(expr);
  // A checked-dynamic argument leaves that resolution a guess (it picks the
  // first overload the argument satisfies), so only a resolution over
  // statically typed arguments names the instance's real result.
  const untypedArgument = expr.arguments.nodes.some((arg) => {
    const type = lowerer.checker.getTypeAtLocation(arg);
    return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  });
  if (resolved && !untypedArgument) {
    const mapped = lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(resolved));
    if (mapped && mapped.kind !== "void" && mapped.kind !== "dyn") return mapped;
  }
  const signatures = lowerer.checker.getCallSignatures(lowerer.checker.getTypeOfSymbol(member));
  const matches = signatures.filter((signature) => {
    const decl = signature.declaration;
    if (!decl || !(ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) || decl.body) {
      return false;
    }
    const params = decl.parameters.nodes.filter((param) => !isThisParameter(param));
    const required = params.filter(
      (param) => !param.questionToken && !param.initializer && !param.dotDotDotToken,
    ).length;
    const maximum = params.some((param) => param.dotDotDotToken) ? Infinity : params.length;
    return expr.arguments.nodes.length >= required && expr.arguments.nodes.length <= maximum;
  });
  if (matches.length !== 1) return null;
  return lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(matches[0]!));
}

/** Reconciles a direct call's recorded type with the checker's answer at
 * the site when the callee is OVERLOADED: tsc resolved the call against
 * one overload SIGNATURE, so every downstream lowering sees that
 * overload's return type — but the value arrives through the
 * implementation's ABI (the only compiled body). Same mapped type: the
 * call stands (overloads differing only in parameters). A union
 * implementation return whose resolved type is one ARM: the CHECKED
 * extraction (narrowedArmHelper — the `x!` machinery), because nothing
 * ever CHECKED the implementation's body against the resolved signature
 * (tsc only checks it against the implementation signature), so a lying
 * implementation throws the catchable TypeError instead of a misread
 * payload. Everything else rides the ordinary coercion path — sub-union
 * re-tags bridge (stranded arms trap, the lying-cast stance), and pairs
 * with no honest bridge keep coerceInto's exactness fences. Calls that
 * resolved to the implementation itself (non-overloaded callees) pass
 * through untouched. */
/** A body-less abstract method that is its name's only declaration is the
 * virtual slot itself, not an overload signature: its lowered return is the
 * family ABI every override shares, so the call keeps that result instead
 * of narrowing it to the declared type. */
function isSoleAbstractMethod(decl: ts.FunctionDeclaration | ts.MethodDeclaration): boolean {
  if (!ts.isMethodDeclaration(decl)) return false;
  if (!ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) return false;
  const owner = decl.parent;
  if (!ts.isClassDeclaration(owner) && !ts.isClassExpression(owner)) return false;
  const name = ts.getTextOfNode(decl.name);
  return !owner.members.nodes.some(
    (member) =>
      member !== decl && ts.isMethodDeclaration(member) && ts.getTextOfNode(member.name) === name,
  );
}

function reconcileOverloadReturn(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.TaggedTemplateExpression,
  call: IrExpr,
): IrExpr {
  // The checker's overload is a guess for a checked-dynamic argument
  // another overload accepts: the implementation's value stands.
  if (ts.isCallExpression(expr) && dynamicOverloadChoice(lowerer, expr)) return call;
  const rsig = lowerer.checker.getResolvedSignature(expr);
  const rdecl = rsig ? rsig.declaration : undefined;
  // Nominal covariant overrides share the base's return ABI, but retain
  // their declared subclass result at the call site. Unannotated fluent
  // JS overrides use the same bridge for their proven receiver result.
  if (
    call.type.kind === "object" &&
    rdecl &&
    ts.isMethodDeclaration(rdecl) &&
    (!isJsSourceFile(ts.getSourceFileOfNode(rdecl)) || returnsOnlyThis(rdecl))
  ) {
    call = lowerer.maybeNarrow(call, expr);
  }
  // An override narrowed to part of its base's union return shares the
  // union ABI; a call resolved to that override narrows the result back.
  if (
    call.type.kind === "union" &&
    rsig &&
    rdecl &&
    ts.isMethodDeclaration(rdecl) &&
    lowerer.unionReturnOverrides.has(rdecl)
  ) {
    const declared = lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(rsig));
    if (declared && !typeEquals(declared, call.type)) {
      if (declared.kind !== "union") {
        const helper = lowerer.narrowedArmHelper(call.type.unionId, declared, call.loc);
        if (helper) return lowerer.checkedNarrowCall(helper, call, declared, call.loc);
      }
      return lowerer.coerceInto(expr, call, declared);
    }
  }
  const resolvedOverload =
    rsig &&
    rdecl &&
    (ts.isFunctionDeclaration(rdecl) || ts.isMethodDeclaration(rdecl)) &&
    !rdecl.body &&
    !isSoleAbstractMethod(rdecl)
      ? lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(rsig))
      : null;
  const rt = resolvedOverload ?? implicitReceiverOverloadReturn(lowerer, expr);
  // Unmappable, void, or unit resolved returns keep the implementation's
  // type: a discarded result never looks, a USED one meets its use
  // site's own mapping (and that site's honest fences). Unit narrowing
  // follows maybeNarrow's stance — a unit arm has no payload to extract.
  if (!rt || rt.kind === "void" || isUnitType(rt) || typeEquals(rt, call.type)) return call;

  // resolved overload's return type is a claim tsc never checked against
  // the body — extracting it HERE would throw the boundary TypeError
  // where Node just lets the value flow (functionOverloads35: the
  // implementation returns its object argument under a number-returning
  // overload signature; Node exits clean). The checker-trust trap keeps
  // governing edges the checker actually vouches for; this edge it never
  // did. The checked value stays in bindings and is validated per use.
  if (call.type.kind === "dyn") return call;
  if (call.type.kind === "union" && rt.kind !== "union") {
    const helper = lowerer.narrowedArmHelper(call.type.unionId, rt, call.loc);
    if (helper) return lowerer.checkedNarrowCall(helper, call, rt, call.loc);
  }
  // An overload that names a subclass of the class the implementation
  // returns (`createElement(tag: "canvas"): HTMLCanvasElement` over an
  // `HTMLElement` implementation): the value is the subclass when the
  // implementation made one, which the call checks, as an assertion to the
  // subclass does. Any other instance has no subclass layout to read, so the
  // call throws the assertion's TypeError.
  if (
    call.type.kind === "object" &&
    rt.kind === "object" &&
    lowerer.isSubclassOf(rt.className, call.type.className)
  ) {
    const checked = checkedClassAssertion(lowerer, call, rt, call.loc);
    if (checked) return checked;
  }
  // An overload whose return is a UNION of classes over an implementation
  // that answers their base (`create<K extends keyof M>(tag: K):
  // M[K]` called with a union of literals over a `Base` implementation):
  // the value is one of the arm classes when the implementation made one,
  // which the call checks by membership and wraps as the union. A value
  // of no arm has no layout to read, so the call throws the assertion's
  // TypeError. The plain conversion has no layout mapping for base→union.
  if (call.type.kind === "object" && rt.kind === "union") {
    const checked = narrowClassUnion(lowerer, call, rt);
    if (checked) return checked;
  }
  return lowerer.coerceInto(expr, call, rt);
}

/** Escape validity of a TAGGED template span's raw text: an invalid
 * escape is legal syntax in a tagged template (ES2018) but cooks to
 * UNDEFINED — a hole no string[] strings object can carry, so those
 * sites keep a named fence. Valid: \x?? (two hex), \u???? (four hex),
 * \u{...} (≤ 0x10FFFF), \0 not followed by a digit, and every
 * non-digit character escape (identity escapes included). Invalid:
 * malformed hex/unicode forms and the legacy octal / \8 \9 family. */
function templateEscapesValid(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "\\") continue;
    const c = raw[i + 1];
    if (c === undefined) return true; // trailing backslash: unreachable (the parser owns delimiters)
    if (c === "x") {
      if (!/^[0-9a-fA-F]{2}/.test(raw.slice(i + 2))) return false;
      i += 3;
      continue;
    }
    if (c === "u") {
      if (raw[i + 2] === "{") {
        const m = /^\{([0-9a-fA-F]+)\}/.exec(raw.slice(i + 2));
        if (!m || parseInt(m[1]!, 16) > 0x10ffff) return false;
        i += 1 + m[0].length;
        continue;
      }
      if (!/^[0-9a-fA-F]{4}/.test(raw.slice(i + 2))) return false;
      i += 5;
      continue;
    }
    if (c === "0") {
      if (/[0-9]/.test(raw[i + 2] ?? "")) return false;
      i += 1;
      continue;
    }
    if (/[1-9]/.test(c)) return false;
    i += 1; // any other escaped character (identity escapes, \n, line continuations)
  }
  return true;
}

export function lowerTaggedTemplate(lowerer: Lowerer, expr: ts.TaggedTemplateExpression): IrExpr {
  const loc = locOf(expr);
  const pieces = ts.isNoSubstitutionTemplateLiteral(expr.template)
    ? [expr.template]
    : [expr.template.head, ...expr.template.templateSpans.nodes.map((s) => s.literal)];
  for (const p of pieces) {
    if (!templateEscapesValid(templateRawTextOf(p))) {
      lowerer.unsupported(
        "SC1090",
        p,
        "tagged templates with invalid escape sequences (the span cooks to undefined, which the strings array cannot carry)",
      );
    }
  }
  const strings = (): IrExpr =>
    loweredTemplateStrings(
      lowerer,
      expr,
      pieces.map((piece) => piece.text),
      loc,
    );
  const values: readonly ts.Expression[] = ts.isNoSubstitutionTemplateLiteral(expr.template)
    ? []
    : expr.template.templateSpans.nodes.map((s) => s.expression);
  // Direct call of a top-level declared function — the plain-call fast
  // path with the strings array as the leading completed argument.
  if (ts.isIdentifier(expr.tag) && !lowerer.isSelfReference(expr.tag)) {
    if (lowerer.isTopLevelFnSymbol(expr.tag) && !lowerer.peekLocal(expr.tag)) {
      fenceEarlyAliasUse(lowerer, expr.tag, expr);
      const genericTag = lowerer.genericFnOf(expr.tag);
      if (genericTag && !genericTag.implicitParams) {
        lowerer.unsupported("SC1090", expr, "tagged templates with generic tag functions");
      }
      const sig = genericTag ? null : lowerer.fnSigOf(expr.tag);
      if (sig) {
        lowerer.noteEdge(sig.name);
        const args = completeArgs(lowerer, values, sig.params, loc, expr, [strings()]);
        return reconcileOverloadReturn(lowerer, expr, {
          kind: "call",
          callee: sig.name,
          args,
          type: sig.returnType,
          loc,
        });
      }
      // An ambient `declare function` nothing defines: Node throws
      // ReferenceError reading the tag before the template object is
      // built — the plain-call stance (nsUndefRead) reproduces it. An
      // `any`-typed result takes the DYN dummy rather than F64 so
      // downstream any-shaped consumers (`tag\`...\` as string`) keep
      // compiling — the read always throws first, the dummy is never
      // observed either way.
      if (ambientUndefinedFnSymbolOf(lowerer, expr.tag)) {
        const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
        const t =
          mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped)
            ? mapped
            : (lowerer.typeOf(expr).flags & ts.TypeFlags.Any) !== 0
              ? DYN
              : F64;
        return nsUndefRead(lowerer, expr.tag.text, expr, t);
      }
    }
  }

  // Checked-dynamic tags (`var f: any; f\`abc\``, dyn property chains):
  // the dynCall boundary — arguments convert into dyn, a non-function
  // tag throws Node's catchable "<name> is not a function" TypeError.
  let callee = lowerer.lowerExpr(expr.tag);
  if (
    callee.type.kind === "func" &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.dynConvertible(callee.type)
  ) {
    callee = { kind: "dynFrom", value: callee, type: DYN, loc };
  }
  if (callee.type.kind === "dyn") {
    const args = [
      loweredTemplateStrings(
        lowerer,
        expr,
        pieces.map((piece) => piece.text),
        loc,
        pieces.map(templateRawTextOf),
      ),
      ...values.map((a) => lowerer.lowerExprExpecting(a, DYN)),
    ];
    const calleeName = v8CalleeText(expr.tag);
    // `recv.tag\`...\`` runs with `recv` as `this`, like `recv.tag(...)`:
    // the receiver evaluates first and the member is read off it. A tag
    // that is not a property read is a value call with no receiver.
    if (ts.isElementAccessExpression(expr.tag) && !expr.tag.questionDotToken) {
      const receiverLocal = lowerer.declareHiddenLocal("%dynTagReceiver", DYN);
      const receiver: IrExpr = { kind: "varRef", localId: receiverLocal.id, type: DYN, loc };
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "varDecl",
            localId: receiverLocal.id,
            init: lowerer.lowerExprExpecting(expr.tag.expression, DYN),
            loc,
          },
        ],
        result: {
          kind: "dynCall",
          callee: {
            kind: "dynKeyGet",
            value: receiver,
            key: lowerer.lowerExprExpecting(expr.tag.argumentExpression, DYN),
            type: DYN,
            loc,
          },
          receiver,
          calleeName,
          args,
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
    if (ts.isPropertyAccessExpression(expr.tag) && !expr.tag.questionDotToken) {
      const receiverLocal = lowerer.declareHiddenLocal("%dynTagReceiver", DYN);
      const receiver: IrExpr = { kind: "varRef", localId: receiverLocal.id, type: DYN, loc };
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "varDecl",
            localId: receiverLocal.id,
            init: lowerer.lowerExprExpecting(expr.tag.expression, DYN),
            loc,
          },
        ],
        result: {
          kind: "dynCall",
          callee: {
            kind: "dynKeyGet",
            value: receiver,
            key: { kind: "strLit", value: expr.tag.name.text, type: STRING, loc },
            type: DYN,
            loc,
          },
          receiver,
          calleeName,
          args,
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
    return { kind: "dynCall", callee, calleeName, args, type: DYN, loc };
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    "tagged templates with this tag form (top-level functions and dynamic values tag; call the function directly otherwise)",
  );
}

function loweredTemplateStrings(
  lowerer: Lowerer,
  expr: ts.TaggedTemplateExpression,
  cooked: string[],
  loc: SrcLoc,
  raw?: string[],
): IrExpr {
  // Normal runtime construction keeps this array aligned with the current
  // ScrArr layout in the backend. The old static-header IR node encoded the
  // pre-sparse layout in LLVM and crashed as soon as a tag read its strings.
  const type = raw ? DYN : arrayOf(STRING);
  const array = (values: string[]): IrExpr => ({
    kind: "dynArrLit",
    elems: values.map((value): IrExpr => ({
      kind: "dynFrom",
      value: { kind: "strLit", value, type: STRING, loc },
      type: DYN,
      loc,
    })),
    type: DYN,
    loc,
  });
  const freeze = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "dyn.freeze",
    args: [value],
    type: DYN,
    loc,
  });
  const checked: IrExpr | null = raw
    ? freeze({
        kind: "libCall",
        fn: "dyn.defineProperty",
        args: [
          array(cooked),
          {
            kind: "dynFrom",
            value: { kind: "strLit", value: "raw", type: STRING, loc },
            type: DYN,
            loc,
          },
          {
            kind: "dynObjLit",
            fields: [
              {
                key: { kind: "strLit", value: "value", type: STRING, loc },
                value: freeze(array(raw)),
              },
            ],
            type: DYN,
            loc,
          },
        ],
        type: DYN,
        loc,
      })
    : null;
  const key = `templateStringsGlobal:${loc.file}:${ts.tokenStartOfNode(expr.template)}:${raw ? "checked" : "typed"}`;
  let getter = lowerer.valueHelpers.get(key);
  if (!getter) {
    const site = lowerer.globalsList.length;
    const globalId = `%g.templateStrings.${site}`;
    const readyId = `%g.templateStringsReady.${site}`;
    getter = keyedHelperName(lowerer, "%templateStrings.get", key);
    lowerer.valueHelpers.set(key, getter);
    lowerer.globalsList.push(
      { id: globalId, name: "%templateStrings", type, mutable: true },
      { id: readyId, name: "%templateStringsReady", type: BOOL, mutable: true },
    );
    lowerer.liftedFns.push({
      name: getter,
      params: [],
      returnType: type,
      locals: [],
      body: [
        {
          kind: "if",
          cond: { kind: "unary", op: "!", operand: varRef(readyId, BOOL, loc), type: BOOL, loc },
          then: [
            {
              kind: "assign",
              localId: globalId,
              value: checked ?? {
                kind: "arrayLit",
                elems: cooked.map((value): IrExpr => ({
                  kind: "strLit",
                  value,
                  type: STRING,
                  loc,
                })),
                type,
                loc,
              },
              loc,
            },
            {
              kind: "assign",
              localId: readyId,
              value: { kind: "boolLit", value: true, type: BOOL, loc },
              loc,
            },
          ],
          else_: null,
          loc,
        },
        { kind: "return", value: varRef(globalId, type, loc), loc },
      ],
      loc,
    });
  }
  return { kind: "call", callee: getter, args: [], type, loc };
}

/** `p.then(f)` / `p.catch(handler)` / `p.finally(cb)` — fiber-level
 * DESUGARS. Each synthesizes a small async wrapper (lifted like a
 * lambda) and calls it with the receiver, so promise machinery,
 * microtask ordering, and rejection bookkeeping all ride the existing
 * await path:
 *
 *   p.then(f)    ≡ (async (pp, f) => { return f(await pp); })(p, f)
 *   p.then(f, h) ≡ (async (pp, f, h) => { let v; try { v = await pp; } catch (e) { return h(e); } return f(v); })(p, f, h)
 *   p.catch(h)   ≡ (async (pp) => { try { return await pp; } catch (e) { <h's body> } })(p)   — inline h
 *                ≡ p.then(undefined, h)                                                       — any other h
 *   p.finally(f) ≡ (async (pp, f) => { try { const v = await pp; f(); return v; } catch (e) { f(); throw e; } })(p, f)
 *
 * Node-exact by construction: the wrapper's await parks on pending
 * receivers and takes the settled-await microtask hop otherwise; an
 * inline catch handler's parameter binds the rejection reason as a
 * CAUGHT local — the typed-catch machinery (instanceof/typeof narrowing,
 * rethrow) IS the handler's surface; a handler throw rejects the
 * result; a handler falling off its end resolves with undefined
 * (checker-typed — the result union carries the arm); an unawaited
 * rejected result enters the unhandled-rejection ledger. A rejection
 * handler VALUE (`main().catch(die)`, `p.then(ok, bad)`) has no
 * caught-typed parameter to bind, so it receives the reason as a
 * checked-dynamic value through its boxed call, and one that is not
 * callable at run time is ignored as JavaScript ignores it. finally
 * takes any () => void closure (its callback sees no arguments). A
 * promise-returning handler flattens through the async return path, a
 * receiver rejection passes through untouched (the wrapper's await
 * re-throws it), and a handler throw rejects the result — the spec's
 * onFulfilled rules by construction. Null for non-promise receivers and
 * other members. */

function modulePromiseStorageTypeOf(lowerer: Lowerer, e: ts.Expression): IrType | null {
  const direct = staticImportNamespaceType(lowerer, e);
  if (direct?.kind === "promise") return direct;
  if (!ts.isIdentifier(e)) return null;
  const local = lowerer.resolveLocal(e);
  if (local?.type.kind === "promise" && local.type.inner.kind === "moduleNs") return local.type;
  if (local) return null;
  let sym = lowerer.checker.getSymbolAtLocation(e);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = lowerer.checker.getAliasedSymbol(sym);
  const g = sym ? lowerer.globalsBySymbol.get(sym) : undefined;
  if (g?.type.kind === "promise" && g.type.inner.kind === "moduleNs") return g.type;
  return null;
}

/** A handler parameter the checker typed as a module namespace, on a promise
 * settling `settled`. One namespace arm settles the namespace itself (its
 * type has no mapping, so the handle is the parameter's only story); the
 * merge of several arms settles that namespace OBJECT as one
 * checked-dynamic value (`c ? import("./a.ts") : import("./b.ts")` — the two
 * namespaces have no joint union tag), and the handler reads the same
 * object's exports through the dynamic value. */
function markNamespaceHandlerParams(
  lowerer: Lowerer,
  handler: ts.Expression,
  settled: IrType,
): void {
  let e = handler;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isArrowFunction(e) && !ts.isFunctionExpression(e)) return;
  for (const p of e.parameters.nodes) {
    if (!ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer) continue;
    if (settled.kind === "moduleNs") {
      lowerer.namespaceHandlerParamOverrides.set(p, settled);
    } else if (settled.kind === "dyn" && lowerer.irTypeOf(p.name)?.kind === "moduleNs") {
      lowerer.namespaceHandlerParamOverrides.set(p, DYN);
    }
  }
}

export function lowerPromiseMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const member = access.name.text;
  if (member !== "then" && member !== "catch" && member !== "finally") return null;
  // A call that ENDS an optional chain (`refreshing?.catch(h)`,
  // `client?.close().catch(h)`) checker-types as the chain's
  // undefined-armed union while the body this lowering builds is the
  // promise arm — `finishOptionalChain` wraps it back into the union.
  // Take the arm so the handler typing sees the promise it handles.
  const callResultType = (): IrType | undefined => {
    const t = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (!t || t.kind === "promise") return t ?? undefined;
    return promiseOrUnitUnionOf(lowerer, t)?.promise ?? t;
  };
  let recvT =
    lowerer.mapTypeOf(lowerer.typeOf(access.expression)) ??
    dynFallbackType(lowerer, access.expression, lowerer.typeOf(access.expression));
  // A dynamic-import promise under an unmappable checker type
  // (`Promise<typeof import("./m")>`) uses the module promise's native
  // storage type. Direct `import("./m").then(...)` needs no binding.
  if (!recvT) recvT = modulePromiseStorageTypeOf(lowerer, access.expression);
  if (recvT?.kind !== "promise") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const loc = locOf(call);
  // Handler-less spellings — `p.then()`, `p.catch()`, `p.finally()`,
  // and the explicit `undefined`/`null` handler: the spec substitutes
  // identity/thrower/no-op, so each is the PASSTHROUGH promise — a
  // fresh promise settling exactly as the receiver does (never the
  // receiver itself: `p.catch() !== p` in JS). Detected here; built
  // after the receiver lowers below.
  const isAbsentHandler = (a: ts.Expression | undefined): boolean => {
    if (a === undefined) return true;
    let e = a;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return (
      e.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(e) &&
        e.text === "undefined" &&
        (lowerer.typeOf(e).flags & ts.TypeFlags.Undefined) !== 0)
    );
  };
  const passthrough =
    call.arguments.nodes.length === 0 ||
    (call.arguments.nodes.length === 1 && isAbsentHandler(call.arguments.nodes[0]));
  if (
    call.arguments.nodes.length !== 1 &&
    !passthrough &&
    !(member === "then" && call.arguments.nodes.length === 2)
  ) {
    lowerer.noLowering(
      `${member} with ${call.arguments.nodes.length} arguments`,
      call,
      member === "then"
        ? "the supported form takes a fulfillment handler and an optional rejection handler"
        : `the supported form takes exactly one ${member === "catch" ? "handler" : "callback"}`,
    );
  }
  // The receiver evaluates FIRST, in the enclosing function, like JS.
  let receiver = lowerer.lowerExpr(access.expression);

  if (receiver.type.kind === "dyn" && lowerer.dynConvertible(recvT))
    receiver = lowerer.coerceInto(access.expression, receiver, recvT);
  if (receiver.type.kind !== "promise") {
    // mapTypeOf said promise but the value lowered as something else —
    // a lowering gap, named rather than ICEd on.
    lowerer.unsupported("SC1090", call, `'.${member}' on this receiver`);
  }
  // Wrapper types follow the receiver's promise type; typed uses of the
  // settled value convert through coerceInto below.
  const promT = receiver.type;
  const inner = promT.inner;

  if (passthrough) {
    // The absent-handler forms: a lifted `async (p) => await p` — the
    // fresh promise adopts p's settlement exactly (fulfillment value
    // through the await, rejection through the await's rethrow), which
    // IS the spec's identity/thrower/no-op substitution for all three
    // members. An argument expression, when present, is undefined/null
    // by construction — nothing to evaluate.
    const fnName = lowerer.closureName(loc, `_${member}pass`);
    const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT], ret: promT };
    const fnCtx = newFnCtx(true, null, funcType, inner);
    fnCtx.isAsync = true;
    lowerer.fnStack.push(fnCtx);
    try {
      const pLocal = lowerer.declareHiddenLocal("p", promT);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      const body: IrStmt[] =
        inner.kind === "void"
          ? [
              { kind: "exprStmt", expr: awaitE, loc },
              { kind: "return", value: null, loc },
            ]
          : [{ kind: "return", value: awaitE, loc }];
      const ctx = lowerer.ctx;
      const lifted: IrFunction = {
        name: fnName,
        params: [{ localId: pLocal.id, name: pLocal.name, type: promT }],
        returnType: inner,
        locals: ctx.locals,
        captures: ctx.captures!,
        body,
        loc,
        async: true,
      };
      lowerer.liftedFns.push(lifted);
      const closure: IrExpr = {
        kind: "closure",
        fnName,
        captures: ctx.captureSources,
        type: funcType,
        loc,
      };
      return { kind: "callValue", callee: closure, args: [receiver], type: promT, loc };
    } finally {
      lowerer.fnStack.pop();
    }
  }

  // Handler VALUES: `p.then(onFulfilled, onRejected)`, and `p.catch(h)`,
  // which the language defines as `p.then(undefined, h)`. A null node is
  // the absent handler (the spec's identity / thrower). The lifted async
  // wrapper awaits the receiver inside a try: a rejection reaches
  // onRejected as caughtToDyn's identity-preserving snapshot through the
  // checked-dynamic call (the handler's own thunk converts it into the
  // declared parameter type — a claim the reason does not meet raises the
  // catchable TypeError there), a fulfillment reaches onFulfilled after
  // the catch, so a throw from it rejects the result instead of reaching
  // onRejected. `loweredFulfilled` is the fulfillment handler when the
  // caller has already evaluated it.
  const lowerHandlerPair = (
    fulfilledNode: ts.Expression | null,
    rejectedNode: ts.Expression | null,
    loweredFulfilled: IrExpr | null = null,
  ): IrExpr => {
    const resultT = callResultType();
    // An untyped call in JavaScript whose receiver arrived as a typed
    // promise (a function instantiated with one): Promise.prototype.then
    // (or catch) over the promise as a checked-dynamic value, which shares
    // its identity.
    if (
      resultT?.kind !== "promise" &&
      loweredFulfilled === null &&
      isJsSourceFile(ts.getSourceFileOfNode(call))
    ) {
      return {
        kind: "dynInvoke",
        recv: lowerer.coerceToExpected(receiver, DYN),
        method: member,
        calleeName: v8CalleeText(access),
        args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
        type: DYN,
        loc,
      };
    }
    if (resultT?.kind !== "promise") {
      if (member === "catch") {
        lowerer.noLowering(
          "catch with this handler's result type",
          call,
          "the combined result must be representable — a handler with no return value over a " +
            "non-void promise makes the result 'T | void': return a fallback of the promise's " +
            "own type, or declare the handler's return type as `undefined` for the " +
            "T | undefined result",
        );
      }
      lowerer.noLowering(
        "then with these handlers",
        call,
        "the result must be a representable promise",
      );
    }
    const R = resultT.inner;
    if (
      fulfilledNode !== null &&
      loweredFulfilled === null &&
      (inner.kind === "moduleNs" || inner.kind === "dyn")
    )
      markNamespaceHandlerParams(lowerer, fulfilledNode, inner);
    // `callable` is false for a handler whose value is only known at run
    // time to be a function: JavaScript ignores a non-callable handler, so
    // the wrapper tests it and otherwise settles as the absent handler does.
    // `promise` says whether a boxed handler's result is a promise the
    // result adopts: statically for a declared return type, at run time
    // ("maybe") for a result typed `unknown` or `T | Promise<T>`.
    type Adoption = "always" | "never" | "maybe";
    const adoptionOf = (ret: IrType): Adoption =>
      ret.kind === "promise"
        ? "always"
        : ret.kind === "dyn" ||
            (ret.kind === "union" &&
              (lowerer.unions.get(ret.unionId)?.arms ?? []).some((arm) => arm.kind === "promise"))
          ? "maybe"
          : "never";
    const boxHandler = (
      node: ts.Expression,
      lowered: IrExpr | null,
      allowDirect: boolean,
    ): { value: IrExpr; direct: boolean; promise: Adoption; callable: boolean } => {
      const value =
        lowered ??
        (allowDirect ? primitiveConversionHandler(lowerer, node, inner) : null) ??
        lowerer.lowerExpr(node);
      if (
        allowDirect &&
        value.type.kind === "func" &&
        value.type.params.length <= 1 &&
        (value.type.params.length === 0 ||
          (inner.kind !== "void" && typeEquals(value.type.params[0]!, inner)))
      ) {
        return { value, direct: true, promise: adoptionOf(value.type.ret), callable: true };
      }
      if (value.type.kind === "dyn")
        return { value, direct: false, promise: "maybe", callable: false };
      // The boxed function's call thunk supplies `undefined` for the
      // parameters past the settled value (`(e, context?) => ...`).
      if (
        value.type.kind === "func" &&
        canBoxFuncIntoDyn(
          value.type,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        )
      ) {
        return {
          value: { kind: "dynFrom", value, type: DYN, loc },
          direct: false,
          promise: adoptionOf(value.type.ret),
          callable: true,
        };
      }
      // A handler that may be absent (`options.onError`, typed
      // `((e: unknown) => void) | undefined`), or any other value that is
      // not statically a function.
      if (lowerer.dynConvertible(value.type)) {
        const arms =
          value.type.kind === "union" ? (lowerer.unions.get(value.type.unionId)?.arms ?? []) : [];
        const results = arms.flatMap((arm) => (arm.kind === "func" ? [adoptionOf(arm.ret)] : []));
        return {
          value: lowerer.coerceToExpected(value, DYN),
          direct: false,
          promise: results.every((r) => r === "never")
            ? "never"
            : results.every((r) => r === "always")
              ? "always"
              : "maybe",
          callable: false,
        };
      }
      lowerer.unsupported(
        "SC1090",
        node,
        `a ${member} handler of type '${lowerer.fmt(value.type)}'`,
        `pass a function that calls it: ${
          member === "then" ? "`(value) => handler(value)`" : "`(error) => handler(error)`"
        }`,
      );
    };
    // Evaluate both callback expressions before the wrapper runs, in source order.
    const fulfilled =
      fulfilledNode === null ? null : boxHandler(fulfilledNode, loweredFulfilled, true);
    const rejected = rejectedNode === null ? null : boxHandler(rejectedNode, null, false);
    const fnName = lowerer.closureName(loc, member === "catch" ? "_catch" : "_then2");
    const paramTypes: IrType[] = [
      promT,
      ...(fulfilled ? [fulfilled.value.type] : []),
      ...(rejected ? [DYN] : []),
    ];
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: paramTypes,
      ret: resultT,
    };
    const fnCtx = newFnCtx(true, null, funcType, R);
    fnCtx.isAsync = true;
    lowerer.fnStack.push(fnCtx);
    try {
      const pLocal = lowerer.declareHiddenLocal("p", promT);
      const fLocal = fulfilled ? lowerer.declareHiddenLocal("f", fulfilled.value.type) : null;
      const rLocal = rejected ? lowerer.declareHiddenLocal("r", DYN) : null;
      const eLocal = lowerer.declareHiddenLocal("e", CAUGHT);
      const vLocal = inner.kind === "void" ? null : lowerer.declareHiddenLocal("v", inner);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      // The settled value is read after the guarded await, so the function's
      // statement list owns it: the try body's scope ends with the try.
      if (vLocal) vLocal.mutable = true;
      const tryBody: IrStmt[] = vLocal
        ? [{ kind: "assign", localId: vLocal.id, value: awaitE, loc }]
        : [{ kind: "exprStmt", expr: awaitE, loc }];
      const resultOf = (value: IrExpr, promise: Adoption = "never"): IrStmt[] => {
        if (value.type.kind === "promise")
          return [lowerer.adoptingReturn(value, R, (e) => lowerer.coerceInto(call, e, R))];
        const flattened = maybePromiseHandlerResult(lowerer, call, value, R);
        if (flattened) return [flattened];
        const plain = (result: IrExpr): IrStmt[] =>
          R.kind === "void"
            ? [
                { kind: "exprStmt", expr: result, loc },
                { kind: "return", value: null, loc },
              ]
            : [{ kind: "return", value: lowerer.coerceInto(call, result, R), loc }];
        // A checked-dynamic result returned as is adopts a promise it
        // holds, so only a typed result needs the test.
        if (promise === "never" || (promise === "maybe" && R.kind === "dyn")) return plain(value);
        // A boxed handler's promise result adopts too: the then job's
        // turn after the call, then the await of the returned value.
        const hLocal = lowerer.declareHiddenLocal("h", DYN);
        const settledDyn: IrExpr = {
          kind: "libCall",
          fn: "async.awaitDyn",
          args: [{ kind: "varRef", localId: hLocal.id, type: DYN, loc }],
          type: DYN,
          loc,
        };
        const adopted: IrStmt[] = [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
            loc,
          },
          ...(R.kind === "void"
            ? [
                { kind: "exprStmt" as const, expr: settledDyn, loc },
                { kind: "return" as const, value: null, loc },
              ]
            : [
                {
                  kind: "return" as const,
                  value: lowerer.coerceInto(call, settledDyn, R),
                  loc,
                },
              ]),
        ];
        const declared: IrStmt = { kind: "varDecl", localId: hLocal.id, init: value, loc };
        if (promise === "always") return [declared, ...adopted];
        return [
          declared,
          {
            kind: "if",
            cond: {
              kind: "dynTest",
              test: "promise",
              value: varRef(hLocal.id, DYN, loc),
              type: BOOL,
              loc,
            },
            then: adopted,
            else_: plain(varRef(hLocal.id, DYN, loc)),
            loc,
          },
        ];
      };
      // `typeof h === "function"` for a handler known only at run time.
      const isCallable = (handler: IrLocal): IrExpr => ({
        kind: "dynTest",
        test: "function",
        value: varRef(handler.id, DYN, loc),
        type: BOOL,
        loc,
      });
      const rejectedCall: IrExpr | null = rLocal
        ? {
            kind: "dynCall",
            callee: { kind: "varRef", localId: rLocal.id, type: DYN, loc },
            calleeName: jsFuncNameOf(rejectedNode!, undefined, { spelling: true }) ?? "onRejected",
            args: [
              {
                kind: "caughtToDyn",
                value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc },
                type: DYN,
                loc,
              },
            ],
            type: DYN,
            loc,
          }
        : null;
      const rethrow: IrStmt = { kind: "rethrow", localId: eLocal.id, loc };
      const catchBody: IrStmt[] =
        rejectedCall === null
          ? [rethrow]
          : rejected!.callable
            ? resultOf(rejectedCall, rejected!.promise)
            : [
                {
                  kind: "if",
                  cond: isCallable(rLocal!),
                  then: resultOf(rejectedCall, rejected!.promise),
                  else_: [rethrow],
                  loc,
                },
              ];
      const body: IrStmt[] = [];
      if (vLocal) body.push({ kind: "varDecl", localId: vLocal.id, init: null, loc });
      body.push({
        kind: "tryCatch",
        tryBody,
        catchBody,
        catchLocalId: eLocal.id,
        finallyBody: null,
        loc,
      });
      // The fulfillment callback sits after the catch so a throw from it
      // rejects the result instead of reaching onRejected.
      if (fLocal) {
        const settled: IrExpr = vLocal
          ? { kind: "varRef", localId: vLocal.id, type: inner, loc }
          : dynUndefinedExpr(loc);
        if (fulfilled!.direct && fLocal.type.kind === "func") {
          body.push(
            ...resultOf({
              kind: "callValue",
              callee: { kind: "varRef", localId: fLocal.id, type: fLocal.type, loc },
              args: fLocal.type.params.length === 0 ? [] : [settled],
              type: fLocal.type.ret,
              loc,
            }),
          );
        } else {
          if (
            settled.type.kind !== "dyn" &&
            !canConvertToDyn(
              settled.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )
          ) {
            lowerer.unsupported(
              "SC1090",
              fulfilledNode!,
              "then fulfillment values that cannot cross the checked-dynamic boundary",
            );
          }
          const arg: IrExpr =
            settled.type.kind === "dyn"
              ? settled
              : { kind: "dynFrom", value: settled, type: DYN, loc };
          const called = resultOf(
            {
              kind: "dynCall",
              callee: { kind: "varRef", localId: fLocal.id, type: DYN, loc },
              calleeName:
                jsFuncNameOf(fulfilledNode!, undefined, { spelling: true }) ?? "onFulfilled",
              args: [arg],
              type: DYN,
              loc,
            },
            fulfilled!.promise,
          );
          if (fulfilled!.callable) {
            body.push(...called);
          } else {
            // A non-callable handler passes the settled value on. The
            // checker typed the result from the handler's return, so the
            // value takes the checked conversion into it.
            body.push({
              kind: "if",
              cond: isCallable(fLocal),
              then: called,
              else_: resultOf(arg),
              loc,
            });
          }
        }
      } else if (vLocal) {
        body.push(...resultOf({ kind: "varRef", localId: vLocal.id, type: inner, loc }));
      } else if (R.kind === "void") {
        body.push({ kind: "return", value: null, loc });
      } else {
        body.push({
          kind: "return",
          value: lowerer.coerceInto(call, dynUndefinedExpr(loc), R),
          loc,
        });
      }
      const ctx = lowerer.ctx;
      const lifted: IrFunction = {
        name: fnName,
        params: [
          { localId: pLocal.id, name: pLocal.name, type: promT },
          ...(fLocal ? [{ localId: fLocal.id, name: fLocal.name, type: fLocal.type }] : []),
          ...(rLocal ? [{ localId: rLocal.id, name: rLocal.name, type: DYN }] : []),
        ],
        returnType: R,
        locals: ctx.locals,
        captures: ctx.captures!,
        body,
        loc,
        async: true,
      };
      lowerer.liftedFns.push(lifted);
      const closure: IrExpr = {
        kind: "closure",
        fnName,
        captures: ctx.captureSources,
        type: funcType,
        loc,
      };
      return {
        kind: "callValue",
        callee: closure,
        args: [
          receiver,
          ...(fulfilled ? [fulfilled.value] : []),
          ...(rejected ? [rejected.value] : []),
        ],
        type: resultT,
        loc,
      };
    } finally {
      lowerer.fnStack.pop();
    }
  };

  if (member === "then") {
    if (call.arguments.nodes.length === 2) {
      const [onFulfilled, onRejected] = call.arguments.nodes;
      return lowerHandlerPair(
        isAbsentHandler(onFulfilled) ? null : onFulfilled!,
        isAbsentHandler(onRejected) ? null : onRejected!,
      );
    }

    // contextual type spelled (a module-namespace type has no mapping —
    // the handle is the value's only story, isIslandExpr's local rule).

    if (inner.kind === "moduleNs" || inner.kind === "dyn")
      markNamespaceHandlerParams(lowerer, call.arguments.nodes[0]!, inner);
    let cb =
      primitiveConversionHandler(lowerer, call.arguments.nodes[0]!, inner) ??
      lowerer.lowerExpr(call.arguments.nodes[0]!);
    // A TYPED handler on a DYN-settling promise (the tracePromise
    // result's `.then((value) => ...)` — the checker's generic
    // instantiation typed the parameter, but the settled value is a
    // dyn value): box the handler and ride the dyn-handler desugar
    // below — its call thunk validates the settled value into the
    // declared parameter type (the per-arg dynCheck), Node's own
    // runtime contract for a value that came off the wire untyped.
    if (
      inner.kind === "dyn" &&
      cb.type.kind === "func" &&
      cb.type.params.some((p) => p.kind !== "dyn") &&
      canBoxFuncIntoDyn(
        cb.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      cb = { kind: "dynFrom", value: cb, type: DYN, loc };
    }
    // A CHECKED-DYNAMIC handler VALUE (`p.then(common.mustCall())` — the
    // Node-suite wrapper is an untyped rest-args function): the same
    // async desugar with the handler called through the checked-dynamic tree — the
    // settled value boxes (dyn passes through; void arrives as JS's
    // explicit undefined argument), the result promise settles with the
    // handler's dyn result. A receiver rejection passes through the
    // await like the typed path; the dyn call's own argument checking
    // throws Node's TypeError for non-callables.
    if (cb.type.kind === "dyn") {
      const settledToDyn = (v: IrExpr): IrExpr => {
        if (v.type.kind === "dyn") return v;
        if (
          canConvertToDyn(
            v.type,
            (id) => lowerer.shapes.get(id),
            (id) => lowerer.unions.get(id),
          )
        ) {
          return { kind: "dynFrom", value: v, type: DYN, loc };
        }
        lowerer.unsupported(
          "SC1090",
          call.arguments.nodes[0]!,
          `then handlers receiving '${lowerer.fmt(v.type)}' values through an untyped handler (the settled value cannot cross the checked-dynamic tree boundary)`,
        );
      };
      const resultT: IrType & { kind: "promise" } = { kind: "promise", inner: DYN };
      const fnName = lowerer.closureName(loc, "_then");
      const funcType: IrType & { kind: "func" } = {
        kind: "func",
        params: [promT, DYN],
        ret: resultT,
      };
      const fnCtx = newFnCtx(true, null, funcType, DYN);
      fnCtx.isAsync = true;
      lowerer.fnStack.push(fnCtx);
      try {
        const pLocal = lowerer.declareHiddenLocal("p", promT);
        const cbLocal = lowerer.declareHiddenLocal("cb", DYN);
        const awaitE: IrExpr = {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
          type: inner,
          loc,
        };
        const body: IrStmt[] = [];
        let handlerArgs: IrExpr[];
        if (inner.kind === "void") {
          body.push({ kind: "exprStmt", expr: awaitE, loc });
          handlerArgs = [dynUndefinedExpr(loc)];
        } else {
          const vLocal = lowerer.declareHiddenLocal("v", inner);
          body.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
          handlerArgs = [settledToDyn({ kind: "varRef", localId: vLocal.id, type: inner, loc })];
        }
        body.push({
          kind: "return",
          value: {
            kind: "dynCall",
            callee: { kind: "varRef", localId: cbLocal.id, type: DYN, loc },
            calleeName:
              jsFuncNameOf(call.arguments.nodes[0]!, lowerer, { spelling: true }) ?? "onFulfilled",
            args: handlerArgs,
            type: DYN,
            loc,
          },
          loc,
        });
        const ctx = lowerer.ctx;
        const lifted: IrFunction = {
          name: fnName,
          params: [
            { localId: pLocal.id, name: pLocal.name, type: promT },
            { localId: cbLocal.id, name: cbLocal.name, type: DYN },
          ],
          returnType: DYN,
          locals: ctx.locals,
          captures: ctx.captures!,
          body,
          loc,
          async: true,
        };
        lowerer.liftedFns.push(lifted);
        const closure: IrExpr = {
          kind: "closure",
          fnName,
          captures: ctx.captureSources,
          type: funcType,
          loc,
        };
        return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
      } finally {
        lowerer.fnStack.pop();
      }
    }
    // A handler value this typed call cannot make directly — one that may
    // be absent (`options.onDone`), takes further optional parameters, or
    // declares a wider parameter than the settled value — is called as a
    // handler value with no rejection handler.
    const param = cb.type.kind === "func" ? cb.type.params[0] : undefined;
    if (
      cb.type.kind !== "func" ||
      cb.type.params.length > 1 ||
      (param !== undefined &&
        !typeEquals(param, inner) &&
        !(param.kind === "dyn" && (inner.kind === "void" || lowerer.dynConvertible(inner))))
    ) {
      return lowerHandlerPair(call.arguments.nodes[0]!, null, cb);
    }
    let resultT = callResultType();
    // JavaScript whose declared result type has no mapping (zod's
    // `Promise.all(items).then((r) => ParseStatus.mergeArray(status, r))`,
    // typed by a .d.ts union): the handler's value settles the promise as
    // a checked-dynamic value, checked where it is used.
    if (
      resultT?.kind !== "promise" &&
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      cb.type.kind === "func" &&
      cb.type.ret.kind !== "promise" &&
      cb.type.ret.kind !== "void" &&
      (cb.type.ret.kind === "dyn" || lowerer.dynConvertible(cb.type.ret))
    ) {
      resultT = { kind: "promise", inner: DYN };
    }
    if (resultT?.kind !== "promise") {
      lowerer.noLowering(
        "then with this handler's result type",
        call,
        "the combined result must be a representable promise",
      );
    }
    const R = resultT.inner;
    const fnName = lowerer.closureName(loc, "_then");
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: [promT, cb.type],
      ret: resultT,
    };
    const fnCtx = newFnCtx(true, null, funcType, R);
    fnCtx.isAsync = true;
    lowerer.fnStack.push(fnCtx);
    try {
      const pLocal = lowerer.declareHiddenLocal("p", promT);
      const cbLocal = lowerer.declareHiddenLocal("cb", cb.type);
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      const body: IrStmt[] = [];
      // The settled value: awaited into a local when the handler wants
      // it (a zero-param handler still awaits — the receiver must settle
      // before the handler runs, and a rejection must pass through).
      let handlerArgs: IrExpr[] = [];
      if (param !== undefined && inner.kind !== "void") {
        const vLocal = lowerer.declareHiddenLocal("v", inner);
        body.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
        handlerArgs = [
          lowerer.coerceToExpected({ kind: "varRef", localId: vLocal.id, type: inner, loc }, param),
        ];
      } else {
        body.push({ kind: "exprStmt", expr: awaitE, loc });
        if (param !== undefined) handlerArgs = [dynUndefinedExpr(loc)];
      }
      const handlerCall: IrExpr = {
        kind: "callValue",
        callee: { kind: "varRef", localId: cbLocal.id, type: cb.type, loc },
        args: handlerArgs,
        type: cb.type.ret,
        loc,
      };
      // The handler's result: promise returns flatten exactly like
      // `return p` in any async body (the spec's thenable adoption);
      // everything else coerces into R.
      const flattened = maybePromiseHandlerResult(lowerer, call, handlerCall, R);
      if (flattened) {
        body.push(flattened);
      } else if (handlerCall.type.kind === "promise" && R.kind !== "promise") {
        body.push(lowerer.adoptingReturn(handlerCall, R, (e) => lowerer.coerceInto(call, e, R)));
      } else if (R.kind === "void") {
        body.push({ kind: "exprStmt", expr: handlerCall, loc });
        body.push({ kind: "return", value: null, loc });
      } else {
        body.push({ kind: "return", value: lowerer.coerceInto(call, handlerCall, R), loc });
      }
      const ctx = lowerer.ctx;
      const lifted: IrFunction = {
        name: fnName,
        params: [
          { localId: pLocal.id, name: pLocal.name, type: promT },
          { localId: cbLocal.id, name: cbLocal.name, type: cb.type },
        ],
        returnType: R,
        locals: ctx.locals,
        captures: ctx.captures!,
        body,
        loc,
        async: true,
      };
      lowerer.liftedFns.push(lifted);
      const closure: IrExpr = {
        kind: "closure",
        fnName,
        captures: ctx.captureSources,
        type: funcType,
        loc,
      };
      return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
    } finally {
      lowerer.fnStack.pop();
    }
  }

  if (member === "finally") {
    const cb = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (lowerer.dynConvertible(promT) && lowerer.dynConvertible(cb.type)) {
      const result: IrExpr = {
        kind: "dynInvoke",
        recv: lowerer.coerceToExpected(receiver, DYN),
        method: "finally",
        calleeName: v8CalleeText(access),
        args: [lowerer.coerceToExpected(cb, DYN)],
        type: DYN,
        loc,
      };
      return lowerer.coerceToExpected(result, promT);
    }
    if (cb.type.kind !== "func" || cb.type.params.length !== 0 || cb.type.ret.kind !== "void") {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[0]!,
        "finally callbacks with parameters or a return value (use () => { ... })",
      );
    }
    const fnName = lowerer.closureName(loc, "_finally");
    const funcType: IrType & { kind: "func" } = {
      kind: "func",
      params: [promT, cb.type],
      ret: promT,
    };
    const fnCtx = newFnCtx(true, null, funcType, inner);
    fnCtx.isAsync = true;
    lowerer.fnStack.push(fnCtx);
    try {
      const pLocal = lowerer.declareHiddenLocal("p", promT);
      const cbLocal = lowerer.declareHiddenLocal("cb", cb.type);
      const cbCall = (): IrStmt => ({
        kind: "exprStmt",
        expr: {
          kind: "callValue",
          callee: { kind: "varRef", localId: cbLocal.id, type: cb.type, loc },
          args: [],
          type: VOID,
          loc,
        },
        loc,
      });
      const awaitE: IrExpr = {
        kind: "awaitExpr",
        value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
        type: inner,
        loc,
      };
      const tryBody: IrStmt[] = [];
      if (inner.kind === "void") {
        tryBody.push({ kind: "exprStmt", expr: awaitE, loc });
        tryBody.push(cbCall());
        tryBody.push({ kind: "return", value: null, loc });
      } else {
        const vLocal = lowerer.declareHiddenLocal("v", inner);
        tryBody.push({ kind: "varDecl", localId: vLocal.id, init: awaitE, loc });
        tryBody.push(cbCall());
        tryBody.push({
          kind: "return",
          value: { kind: "varRef", localId: vLocal.id, type: inner, loc },
          loc,
        });
      }
      // catch (e) { cb(); throw e; } — a throwing callback replaces the
      // in-flight rejection, exactly the spec's onFinally rule.
      const eLocal = lowerer.declareHiddenLocal("e", CAUGHT);
      const catchBody: IrStmt[] = [cbCall(), { kind: "rethrow", localId: eLocal.id, loc }];
      const ctx = lowerer.ctx;
      const lifted: IrFunction = {
        name: fnName,
        params: [
          { localId: pLocal.id, name: pLocal.name, type: promT },
          { localId: cbLocal.id, name: cbLocal.name, type: cb.type },
        ],
        returnType: inner,
        locals: ctx.locals,
        captures: ctx.captures!,
        body: [
          { kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc },
        ],
        loc,
        async: true,
      };
      lowerer.liftedFns.push(lifted);
      const closure: IrExpr = {
        kind: "closure",
        fnName,
        captures: ctx.captureSources,
        type: funcType,
        loc,
      };
      return { kind: "callValue", callee: closure, args: [receiver, cb], type: promT, loc };
    } finally {
      lowerer.fnStack.pop();
    }
  }

  // .catch on a DYN-SETTLING promise (the tracePromise result's
  // `.catch((e) => ...)`): the rejection reason is a dyn value, so the
  // handler runs through the checked-dynamic tree — a lifted async helper awaits the
  // receiver, passes fulfillments through as dyn, and on rejection
  // calls the boxed handler with caughtToDyn's identity-preserving
  // snapshot (the dyn-then desugar's catch twin).
  if (
    member === "catch" &&
    (inner.kind === "dyn" ||
      (isJsSourceFile(ts.getSourceFileOfNode(call)) &&
        (inner.kind === "void" || lowerer.dynConvertible(inner))))
  ) {
    let cb = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (
      cb.type.kind === "func" &&
      canBoxFuncIntoDyn(
        cb.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      cb = { kind: "dynFrom", value: cb, type: DYN, loc };
    }
    if (cb.type.kind === "dyn") {
      const resultT: IrType & { kind: "promise" } = { kind: "promise", inner: DYN };
      const fnName = lowerer.closureName(loc, "_catchdyn");
      const funcType: IrType & { kind: "func" } = {
        kind: "func",
        params: [promT, DYN],
        ret: resultT,
      };
      const fnCtx = newFnCtx(true, null, funcType, DYN);
      fnCtx.isAsync = true;
      lowerer.fnStack.push(fnCtx);
      try {
        const pLocal = lowerer.declareHiddenLocal("p", promT);
        const cbLocal = lowerer.declareHiddenLocal("cb", DYN);
        const eLocal = lowerer.declareHiddenLocal("e", CAUGHT);
        const vLocal = inner.kind === "void" ? null : lowerer.declareHiddenLocal("v", inner);
        const awaited: IrExpr = {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
          type: inner,
          loc,
        };
        const tryBody: IrStmt[] = [
          vLocal
            ? { kind: "varDecl", localId: vLocal.id, init: awaited, loc }
            : { kind: "exprStmt", expr: awaited, loc },
          {
            kind: "return",
            value: vLocal
              ? lowerer.coerceToExpected(varRef(vLocal.id, inner, loc), DYN)
              : dynUndefinedExpr(loc),
            loc,
          },
        ];
        const catchBody: IrStmt[] = [
          {
            kind: "return",
            value: {
              kind: "dynCall",
              callee: { kind: "varRef", localId: cbLocal.id, type: DYN, loc },
              calleeName:
                jsFuncNameOf(call.arguments.nodes[0]!, lowerer, { spelling: true }) ?? "onRejected",
              args: [
                {
                  kind: "caughtToDyn",
                  value: { kind: "varRef", localId: eLocal.id, type: CAUGHT, loc },
                  type: DYN,
                  loc,
                },
              ],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
        const body: IrStmt[] = [
          { kind: "tryCatch", tryBody, catchBody, catchLocalId: eLocal.id, finallyBody: null, loc },
        ];
        const ctx = lowerer.ctx;
        const lifted: IrFunction = {
          name: fnName,
          params: [
            { localId: pLocal.id, name: pLocal.name, type: promT },
            { localId: cbLocal.id, name: cbLocal.name, type: DYN },
          ],
          returnType: DYN,
          locals: ctx.locals,
          captures: ctx.captures!,
          body,
          loc,
          async: true,
        };
        lowerer.liftedFns.push(lifted);
        const closure: IrExpr = {
          kind: "closure",
          fnName,
          captures: ctx.captureSources,
          type: funcType,
          loc,
        };
        return { kind: "callValue", callee: closure, args: [receiver, cb], type: resultT, loc };
      } finally {
        lowerer.fnStack.pop();
      }
    }
  }

  // .catch with an INLINE handler whose parameter can be a catch binding:
  // the handler's body lowers as the catch clause itself. Every other
  // handler — a function value (`main().catch(die)`), or an inline one the
  // binding cannot express (async, further parameters, a destructuring or
  // defaulted parameter) — is `p.then(undefined, handler)`.
  let handlerNode: ts.Expression = call.arguments.nodes[0]!;
  while (ts.isParenthesizedExpression(handlerNode)) handlerNode = handlerNode.expression;
  if (!ts.isArrowFunction(handlerNode) && !ts.isFunctionExpression(handlerNode))
    return lowerHandlerPair(null, call.arguments.nodes[0]!);
  const param = handlerNode.parameters.nodes[0];
  if (
    handlerNode.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    handlerNode.asteriskToken !== undefined ||
    handlerNode.parameters.nodes.length > 1 ||
    (param && (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer))
  ) {
    return lowerHandlerPair(null, call.arguments.nodes[0]!);
  }
  const resultT = callResultType();
  if (resultT?.kind !== "promise") {
    lowerer.noLowering(
      "catch with this handler's result type",
      call,
      "the combined result must be representable — a handler with no return value over a " +
        "non-void promise makes the result 'T | void': return a fallback of the promise's " +
        "own type, or annotate the handler `(): undefined =>` for the T | undefined result",
    );
  }
  // An ANNOTATED parameter (`.catch((error: Error) => ...)`) is a claim the
  // checker cannot verify — the reject payload is whatever was thrown — so
  // it is never trusted. A class claim is verified by the catch binding
  // below; any other claim by the handler value's call, whose thunk
  // converts the reason into the declared parameter type.
  const claimNode =
    param?.type !== undefined &&
    param.type.kind !== ts.SyntaxKind.AnyKeyword &&
    param.type.kind !== ts.SyntaxKind.UnknownKeyword
      ? param.type
      : null;
  let claim: { target: IrType & { kind: "object" }; info: ClassInfo } | null = null;
  if (claimNode !== null) {
    const target = lowerer.mapTypeOf(lowerer.checker.getTypeFromTypeNode(claimNode));
    const info = target?.kind === "object" ? lowerer.classes.get(target.className) : undefined;
    if (target?.kind !== "object" || info === undefined)
      return lowerHandlerPair(null, call.arguments.nodes[0]!);
    claim = { target, info };
  }
  const R = resultT.inner;
  const fnName = lowerer.closureName(loc, "_catch");
  const funcType: IrType & { kind: "func" } = { kind: "func", params: [promT], ret: resultT };
  const fnCtx = newFnCtx(true, null, funcType, R);
  fnCtx.isAsync = true;
  lowerer.fnStack.push(fnCtx);
  try {
    const pLocal = lowerer.declareHiddenLocal("p", promT);
    const awaitE: IrExpr = {
      kind: "awaitExpr",
      value: { kind: "varRef", localId: pLocal.id, type: promT, loc },
      type: inner,
      loc,
    };
    const tryBody: IrStmt[] =
      R.kind === "void"
        ? [
            { kind: "exprStmt", expr: awaitE, loc },
            { kind: "return", value: null, loc },
          ]
        : [{ kind: "return", value: lowerer.coerceInto(call, awaitE, R), loc }];
    // The handler body lowers as the catch clause, its parameter bound
    // as the CAUGHT local — exactly `catch (e) { ... }`. Under a class
    // claim the snapshot binds as a hidden CAUGHT local and the parameter
    // as an ordinary local of the claimed class, converted by the checked
    // extraction (`caughtCheck`: an instanceof match extracts the payload,
    // anything else raises the catchable TypeError at handler entry).
    // Reads inside the handler are then plain typed reads of a verified
    // value.
    let catchLocalId: string | null = null;
    let claimInit: IrStmt | null = null;
    let catchBody: IrStmt[];
    lowerer.scopes.push(new Map());
    try {
      if (param && ts.isIdentifier(param.name)) {
        if (claim !== null) {
          const { target, info } = claim;
          const snapshot = lowerer.declareHiddenLocal("%catch", CAUGHT);
          catchLocalId = snapshot.id;
          const local = lowerer.declareLocal(param.name, param.name.text, target, false);
          const caught: IrExpr = { kind: "varRef", localId: snapshot.id, type: CAUGHT, loc };
          // caughtCheck tests the class's preorder interval, which only
          // classes in an inheritance relation have; a standalone class
          // converts the payload as an untyped value, whose checked
          // conversion recovers a thrown instance and raises a catchable
          // TypeError for anything else.
          claimInit = {
            kind: "varDecl",
            localId: local.id,
            init: lowerer.inHierarchy(info)
              ? {
                  kind: "caughtCheck",
                  value: caught,
                  className: target.className,
                  type: target,
                  loc,
                }
              : lowerer.coerceToExpected(
                  { kind: "caughtToDyn", value: caught, type: DYN, loc },
                  target,
                ),
            loc,
          };
        } else {
          catchLocalId = lowerer.declareLocal(param.name, param.name.text, CAUGHT, false).id;
        }
      }
      const hb = handlerNode.body;
      if (ts.isBlock(hb)) {
        catchBody = lowerer.lowerStmts(hb.statements.nodes);
      } else if (R.kind === "void") {
        // The handler's value is discarded, so the body lowers as a
        // statement: `() => undefined` is a pure no-op (a bare unit
        // literal has no IR value), not an expression to evaluate.
        catchBody = [lowerer.lowerExprStatement(hb)];
      } else {
        // Bare-expression handler: `(e) => v` (promise results flatten
        // through the async-return path, like any `return v`).
        catchBody = [{ kind: "return", value: lowerer.lowerReturnValue(hb), loc: locOf(hb) }];
      }
    } finally {
      lowerer.scopes.pop();
    }
    if (claimInit !== null) catchBody.unshift(claimInit);
    // A handler falling off its end resolves with undefined — the
    // checker already typed R with the undefined arm; the appended wrap
    // also satisfies the validator's always-returns analysis.
    if (R.kind === "union") {
      const def = lowerer.unions.get(R.unionId);
      const undefTag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
      if (undefTag >= 0) {
        catchBody.push({
          kind: "return",
          value: {
            kind: "unionWrap",
            unionId: R.unionId,
            tag: undefTag,
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: R,
            loc,
          },
          loc,
        });
      }
    } else if (R.kind === "void") {
      catchBody.push({ kind: "return", value: null, loc });
    } else if (R.kind === "dyn") {
      // A checked-dynamic result (the dyn-handler .then's promise-of-dyn
      // chained into .catch): falling off the handler's end resolves
      // with the dyn undefined.
      catchBody.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
    }
    const ctx = lowerer.ctx;
    const lifted: IrFunction = {
      name: fnName,
      params: [{ localId: pLocal.id, name: pLocal.name, type: promT }],
      returnType: R,
      locals: ctx.locals,
      captures: ctx.captures!,
      body: [{ kind: "tryCatch", tryBody, catchBody, catchLocalId, finallyBody: null, loc }],
      loc,
      async: true,
    };
    lowerer.liftedFns.push(lifted);
    const closure: IrExpr = {
      kind: "closure",
      fnName,
      captures: ctx.captureSources,
      type: funcType,
      loc,
    };
    return { kind: "callValue", callee: closure, args: [receiver], type: resultT, loc };
  } finally {
    lowerer.fnStack.pop();
  }
}

/** NARROWING `a.filter(...)` — the two callback forms whose result the
 * checker types as a NARROWER array than the receiver:
 *
 *   xs.filter((x) => x !== undefined)   // TS-inferred type predicate
 *   xs.filter(Boolean)                  // BooleanConstructor overload
 *
 * Trust discipline: only tests the RUNTIME actually performs may re-tag.
 * An INFERRED predicate (inline arrow/function expression with no return
 * annotation — TS 5.5 only infers `x is T` when the body proves it) and
 * `Boolean` (retained elements are truthy, hence never the undefined/
 * null arm) both qualify; a HAND-WRITTEN `x is T` annotation is an
 * unchecked assertion (a lying one would corrupt the extraction) and
 * stays fenced. The narrowed element must be a SINGLE arm of the
 * receiver's union — retained elements re-tag through unionNarrow in the
 * synthesized loop; a multi-arm target would need the union-to-union
 * re-tag that doesn't exist (fenced with the annotate-the-callback
 * escape). Null hands non-narrowing filters to the generic HOF path. */
export function lowerFilterNarrowCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "filter") return null;
  if (lowerer.chainBlocked(access, call)) return null;
  const receiverIr = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (receiverIr?.kind !== "array") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  if (call.arguments.nodes.length !== 1) return null; // the generic path's arity fence
  const elem = receiverIr.elem;
  const argNode = call.arguments.nodes[0]!;
  const loc = locOf(call);

  const isBooleanArg =
    ts.isIdentifier(argNode) &&
    argNode.text === "Boolean" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(argNode) ?? undefined);

  // The checker's verdict on the call: filter(Boolean) and predicate
  // callbacks type the result element NARROWER than the receiver's.
  const callT = lowerer.typeOf(call);
  const resultIr = lowerer.mapTypeOf(callT);
  let outElem = resultIr?.kind === "array" ? resultIr.elem : null;
  if (outElem !== null && !typeEquals(outElem, elem)) {
    // An annotation pinning the receiver's own element type opts OUT of
    // the narrowing (`const kept: (Hit | undefined)[] = xs.filter(...)`):
    // tsc allows the covariant assignment, and the wide result is what
    // the desugared loop produces — the pre-predicate behavior, kept.
    const ctxIr = lowerer.mapTypeOf(lowerer.checker.getContextualType(call) ?? callT);
    if (ctxIr?.kind === "array" && typeEquals(ctxIr.elem, elem)) outElem = elem;
  }
  const narrowed = outElem !== null && !typeEquals(outElem, elem);
  if (!narrowed && !isBooleanArg) return null;
  // A written predicate (`(p): p is Cat => ...`, a guard function value)
  // proves nothing at run time: the generic array HOF path filters the
  // receiver's elements and converts the kept ones checked
  // (filterResultElem).
  if (
    !isBooleanArg &&
    ((!ts.isArrowFunction(argNode) && !ts.isFunctionExpression(argNode)) || argNode.type)
  )
    return null;

  const annotateEscape =
    "keep the receiver's element type instead — annotate the callback's return ': boolean' " +
    "(the checker then skips the predicate) or annotate the result with the receiver's own " +
    "element type — and narrow the elements after";
  let tag: number | null = null;
  if (narrowed) {
    if (outElem === null || elem.kind !== "union") {
      lowerer.badType(call, callT); // defensive: a narrowed non-union receiver
    }
    tag = lowerer.armTag(elem.unionId, outElem);
    // Several kept arms: the generic path converts the kept elements to
    // the narrower union (filterResultElem).
    if (tag < 0 && !isBooleanArg) return null;
    if (tag < 0) {
      lowerer.unsupported(
        "SC1090",
        call,
        `'.filter' narrowing '${lowerer.fmt(elem)}' elements to the multi-arm '${lowerer.fmt(outElem)}' ` +
          `(only a SINGLE arm re-tags — ${annotateEscape})`,
      );
    }
  }

  if (isBooleanArg) {
    // ToBoolean must be answerable per element (dyn/caught arms are not).
    if (elem.kind === "union") lowerer.requireTruthyUnion(elem.unionId, argNode);
    if (elem.kind === "dyn" || elem.kind === "void" || isUnitType(elem)) {
      lowerer.badType(argNode, lowerer.typeOf(argNode));
    }
    const receiver = lowerer.lowerExpr(access.expression);
    const helper = filterNarrowHelper(lowerer, "truthy", elem, outElem ?? elem, tag, loc);
    return { kind: "call", callee: helper, args: [receiver], type: arrayOf(outElem ?? elem), loc };
  }

  // An inferred type predicate: an inline function literal with no return
  // annotation, over parameter 0 (written predicates returned above).
  // The receiver evaluates FIRST, in the enclosing function, like JS.
  const receiver = lowerer.lowerExpr(access.expression);
  const fnArg = lowerer.lowerExpr(argNode);
  if (
    fnArg.type.kind !== "func" ||
    fnArg.type.params.length !== 1 ||
    !typeEquals(fnArg.type.params[0]!, elem) ||
    fnArg.type.ret.kind !== "bool"
  ) {
    lowerer.badType(argNode, lowerer.typeOf(argNode));
  }
  const helper = filterNarrowHelper(lowerer, "callback", elem, outElem!, tag, loc);
  return { kind: "call", callee: helper, args: [receiver, fnArg], type: arrayOf(outElem!), loc };
}

/** Interned synthetic loop for one narrowing/truthy filter combo — the
 * filter twin of arrayHofHelper, with the retained element re-tagged
 * (unionNarrow) when the output arm is narrower than the element union:
 *
 *   out = []; n = a.length;
 *   for (i = 0; i < n; i++) { v = a[i]; if (<test>) out.push(narrow(v)); }
 *   return out;
 *
 * <test> is f(v) for the predicate form and ToBoolean(v) for Boolean.
 * The re-tag is sound exactly because the test just PASSED for v: an
 * inferred predicate proved the arm dynamically, and a truthy value is
 * never the undefined/null arm. */
function filterNarrowHelper(
  lowerer: Lowerer,
  test: "callback" | "truthy",
  elem: IrType,
  outElem: IrType,
  tag: number | null,
  loc: SrcLoc,
): string {
  const key = `filterNarrow:${test}:${typeKey(elem)}:${typeKey(outElem)}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%arr.filterNarrow", key);
  lowerer.arrHofHelpers.set(key, name);

  const arrT = arrayOf(elem);
  const outT = arrayOf(outElem);
  const fnT = funcOf([elem], BOOL);
  const locals: IrLocal[] = [
    { id: "a.0", name: "a", type: arrT, mutable: true },
    ...(test === "callback" ? [{ id: "f.0", name: "f", type: fnT, mutable: true } as IrLocal] : []),
    { id: "n.0", name: "n", type: F64, mutable: false },
    { id: "i.0", name: "i", type: F64, mutable: true },
    { id: "out.0", name: "out", type: outT, mutable: false },
    { id: "v.0", name: "v", type: elem, mutable: false },
  ];
  const params: IrParam[] = [
    { localId: "a.0", name: "a", type: arrT },
    ...(test === "callback" ? [{ localId: "f.0", name: "f", type: fnT }] : []),
  ];
  const v = varRef("v.0", elem, loc);
  const cond: IrExpr =
    test === "callback"
      ? { kind: "callValue", callee: varRef("f.0", fnT, loc), args: [v], type: BOOL, loc }
      : { kind: "toBool", operand: v, type: BOOL, loc };
  const kept: IrExpr =
    tag !== null && elem.kind === "union"
      ? { kind: "unionNarrow", unionId: elem.unionId, tag, value: v, type: outElem, loc }
      : v;
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "out.0",
      init: { kind: "arrayLit", elems: [], type: outT, loc },
      loc,
    },
    {
      kind: "varDecl",
      localId: "n.0",
      init: {
        kind: "arrIntrinsic",
        method: "length",
        receiver: varRef("a.0", arrT, loc),
        args: [],
        type: F64,
        loc,
      },
      loc,
    },
    countedFor(loc, varRef("n.0", F64, loc), () => [
      {
        kind: "varDecl",
        localId: "v.0",
        init: {
          kind: "arrayGet",
          arr: varRef("a.0", arrT, loc),
          index: varRef("i.0", F64, loc),
          type: elem,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        cond,
        then: [
          {
            kind: "exprStmt",
            expr: {
              kind: "arrIntrinsic",
              method: "push",
              receiver: varRef("out.0", outT, loc),
              args: [kept],
              type: F64,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      },
    ]),
    { kind: "return", value: varRef("out.0", outT, loc), loc },
  ];
  lowerer.liftedFns.push({ name, params, returnType: outT, locals, body, loc });
  return name;
}

/** `Object.keys(r)` / `Object.values(r)` / `Object.entries(r)` over FIXED
 * record shapes: the field list is compile-time-known, so each lowers to
 * an interned helper whose body is a sequence of pushes — no reflection,
 * no runtime walk. ORDER is the shape's first-seen DECLARATION order
 * (threaded through the shape registry), which matches Node whenever
 * objects are constructed in declaration order — the divergence for
 * reordered construction is SEMANTICS.md 36. Optional fields that are
 * absent (omitted or deleted) are SKIPPED at runtime, Node's missing key,
 * while an explicit `{ a: undefined }` is listed with its undefined
 * value. Values wrap
 * into the checker's result-element type per field; a multi-arm field
 * union that differs from the result union would need a re-tag — fenced.
 * Null when this isn't an Object static over a fixed record (index
 * signatures keep the SC2020 fence: the overflow needs a runtime walk). */
/** Statics on the global Symbol object: `Symbol.for(key)` (the global
 * registry — one interned symbol per key, identical on every call, like
 * Node across realms) and `Symbol.keyFor(sym)` (the registry key as the
 * checker's `string | undefined` — undefined for unregistered symbols).
 * Every OTHER member of SymbolConstructor is a well-known symbol
 * (Symbol.iterator, Symbol.asyncIterator, Symbol.toStringTag, ...) —
 * language-level protocol uses (for-of, template literals) already
 * compile through their constructs without reifying the symbol, so the
 * VALUE forms fence with a named message rather than a blanket
 * SymbolConstructor type fence. */
function lowerSymbolStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibGlobal(access.expression, "Symbol")) return null;
  const member = access.name.text;
  const loc = locOf(call);
  if (member === "for") {
    if (call.arguments.nodes.length !== 1) {
      lowerer.noLowering(`Symbol.for with ${call.arguments.nodes.length} arguments`, call);
    }
    const key = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, STRING);
    return { kind: "libCall", fn: "sym.for", args: [key], type: SYMBOL_T, loc };
  }
  if (member === "keyFor") {
    if (call.arguments.nodes.length !== 1) {
      lowerer.noLowering(`Symbol.keyFor with ${call.arguments.nodes.length} arguments`, call);
    }
    const sym = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (sym.type.kind !== "symbol") {
      lowerer.noLowering(
        `Symbol.keyFor of a '${lowerer.fmt(sym.type)}' value`,
        call.arguments.nodes[0]!,
        "the argument must be symbol-typed",
      );
    }
    // The checker types the call `string | undefined`, which interns
    // the result union (the map.get pattern); the backend builds the
    // arms from the runtime's +1-or-NULL answer.
    const type = lowerer.irTypeOf(call);
    if (type.kind !== "union") lowerer.badType(call, lowerer.typeOf(call));
    const read: IrExpr = { kind: "libCall", fn: "sym.keyFor", args: [sym], type, loc };
    return lowerer.maybeNarrow(read, call);
  }
  lowerer.unsupported(
    "SC1090",
    call,
    `well-known symbols as values (Symbol.${member} — for-of, iteration protocols, and template literals compile through their language constructs; the reified symbol has no static lowering)`,
  );
}

function lowerBigIntStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibGlobal(access.expression, "BigInt")) return null;
  const name = access.name.text;
  if (name !== "asUintN" && name !== "asIntN") return null;
  if (call.arguments.nodes.length !== 2) {
    lowerer.noLowering(`BigInt.${name} with ${call.arguments.nodes.length} arguments`, call);
  }
  const loc = locOf(call);
  const bits = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, F64);
  const value = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, BIGINT_T);
  return {
    kind: "libCall",
    fn: name === "asUintN" ? "bigint.asUintN" : "bigint.asIntN",
    args: [bits, value],
    type: BIGINT_T,
    loc,
  };
}

function lowerBigIntMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "bigint") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const receiver = lowerer.lowerExpr(access.expression);
  if (receiver.type.kind !== "bigint") return null;
  if (name === "valueOf" && call.arguments.nodes.length === 0) return receiver;
  if (name === "toString" && call.arguments.nodes.length <= 1) {
    const defaultRadix: IrExpr = { kind: "numLit", value: 10, type: F64, loc };
    const radix: IrExpr = call.arguments.nodes[0]
      ? lowerOptionalArgument(lowerer, call.arguments.nodes[0], F64, defaultRadix)
      : defaultRadix;
    return { kind: "libCall", fn: "bigint.toString", args: [receiver, radix], type: STRING, loc };
  }
  return null;
}

/** Method calls on symbol-typed receivers: `.toString()` is the
 * "Symbol(desc)" text (Node's Symbol.prototype.toString — note that
 * template literals and concatenation THROW in JS and stay fenced;
 * toString is the one sanctioned spelling). `.valueOf()` is the
 * identity read. */
function lowerSymbolMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "symbol") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if (name === "toString" && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind !== "symbol") return null;
    return { kind: "libCall", fn: "sym.toString", args: [receiver], type: STRING, loc };
  }
  if (name === "valueOf" && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind !== "symbol") return null;
    return receiver;
  }
  return null; // description-as-a-call, ... → the stdlib member fence
}

/** The interned keys-array helper over a FIXED record shape: a call of a
 * lifted helper whose body pushes each declared field name in first-seen
 * DECLARATION order, skipping optional fields that are currently absent
 * (omitted or deleted — Node's missing key; a field explicitly holding
 * undefined is present and listed). ONE
 * construction, interned per shape, shared by Object.keys and for-in —
 * for-in iterates exactly the keys Object.keys answers. */
export function recordKeysArrayCall(
  lowerer: Lowerer,
  receiver: IrExpr,
  argIr: IrType & { kind: "record" },
  shape: import("../../ir/ir.js").IrRecordShape,
  loc: SrcLoc,
): IrExpr {
  const resultT = arrayOf(STRING);
  lowerer.keyOrder.observe(argIr);
  const key = `obj.keys:${argIr.shapeId}:${typeKey(resultT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%obj.keys", key);
    const ref: IrExpr = { kind: "varRef", localId: "r.0", type: argIr, loc };
    const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: resultT, loc };
    lowerer.arrHofHelpers.set(key, helper);
    const fn: IrFunction = {
      name: helper,
      params: [{ localId: "r.0", name: "r", type: argIr }],
      returnType: resultT,
      locals: [
        { id: "r.0", name: "r", type: argIr, mutable: true },
        { id: "out.0", name: "out", type: resultT, mutable: false },
      ],
      body: [],
      loc,
    };
    const finalize = (): void => {
      const latest = lowerer.shapes.get(argIr.shapeId);
      const current: import("../../ir/ir.js").IrRecordShape = latest !== undefined ? latest : shape;
      const body: IrStmt[] = [
        {
          kind: "varDecl",
          localId: "out.0",
          init: { kind: "arrayLit", elems: [], type: resultT, loc },
          loc,
        },
      ];
      // One walk per key order (see perKeyOrder).
      const orders = shapeKeyOrders(current);
      const walks = orders.map((): IrStmt[] => []);
      for (const [k, name] of orders.flatMap((order, k) =>
        order.map((name) => [k, name] as const),
      )) {
        const f = current.fields.find((x) => x.name === name)!;
        const pushStmt: IrStmt = {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: outRef,
            args: [{ kind: "strLit", value: f.name, type: STRING, loc }],
            type: F64,
            loc,
          },
          loc,
        };
        // Fields that can be absent push behind their presence test (the
        // key exists exactly when Object.keys would list it).
        const present = lowerer.recordFieldPresent(ref, argIr.shapeId, f.name, loc);
        walks[k]!.push(
          present.kind === "recordHas"
            ? { kind: "if", cond: present, then: [pushStmt], else_: null, loc }
            : pushStmt,
        );
      }
      body.push(...perKeyOrder(current, ref, walks, loc));
      body.push({ kind: "return", value: outRef, loc });
      // A record that kept the order of the sources a declared spread merge
      // copied, or undeclared keys a width spread copied, answers for-in
      // through its live kept view, exactly as Object.keys does at its call
      // site. Gated on the shape being one a kept merge or kept width spread
      // builds (every other shape stays byte-identical to main) and on the
      // shape holding a source at all.
      if (
        lowerer.keyOrder.keptSourceShapes.has(argIr.shapeId) &&
        recordMayKeepSource(lowerer, argIr)
      ) {
        body.unshift({
          kind: "if",
          cond: recordSourceTest(ref, loc),
          then: [
            {
              kind: "return",
              value: {
                kind: "libCall",
                fn: "dyn.objKeyStrings",
                args: [{ kind: "dynFrom", value: ref, liveRef: true, type: DYN, loc }],
                type: resultT,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        });
      }
      fn.body = body;
    };
    finalize();
    lowerer.shapeOrderHelperFinalizers.push(finalize);
    lowerer.liftedFns.push(fn);
    registerLinkedHelper(lowerer, fn, argIr.shapeId, "keys");
  }
  return { kind: "call", callee: helper, args: [receiver], type: resultT, loc };
}

/** Interned `%obj.hasOwn.<n>(r, k)` — Object.hasOwn's membership walk
 * over a record shape: the key compares against each
 * declared field name, optional fields answering by their presence
 * (a key is own exactly when Object.keys would list it — the two share
 * the test), everything else true. Unmatched keys probe the overflow
 * map when present, so explicit undefined values remain own keys. */
export function recordHasOwnHelper(lowerer: Lowerer, shapeId: string, loc: SrcLoc): string {
  const key = `obj.hasOwn:${shapeId}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const helper = keyedHelperName(lowerer, "%obj.hasOwn", key);
  lowerer.arrHofHelpers.set(key, helper);
  const shape = lowerer.shapes.get(shapeId)!;
  const recT: IrType = { kind: "record", shapeId };
  const rRef: IrExpr = { kind: "varRef", localId: "r.0", type: recT, loc };
  const kRef: IrExpr = { kind: "varRef", localId: "k.0", type: STRING, loc };
  const body: IrStmt[] = [];
  for (const f of shape.fields) {
    const answer = lowerer.recordFieldPresent(rRef, shapeId, f.name, loc);
    body.push({
      kind: "if",
      cond: {
        kind: "strEq",
        negated: false,
        left: kRef,
        right: { kind: "strLit", value: f.name, type: STRING, loc },
        type: BOOL,
        loc,
      },
      then: [{ kind: "return", value: answer, loc }],
      else_: null,
      loc,
    });
  }
  const fallback: IrExpr = shape.indexValue
    ? { kind: "recordOvfHas", obj: rRef, shapeId, key: kRef, type: BOOL, loc }
    : { kind: "boolLit", value: false, type: BOOL, loc };
  body.push({ kind: "return", value: fallback, loc });
  const fn: IrFunction = {
    name: helper,
    params: [
      { localId: "r.0", name: "r", type: recT },
      { localId: "k.0", name: "k", type: STRING },
    ],
    returnType: BOOL,
    locals: [
      { id: "r.0", name: "r", type: recT, mutable: true },
      { id: "k.0", name: "k", type: STRING, mutable: false },
    ],
    body,
    loc,
  };
  lowerer.liftedFns.push(fn);
  registerLinkedHelper(lowerer, fn, shapeId, "hasOwn");
  // A record that kept undeclared keys answers an undeclared key through
  // its kept view: the declared branches above stay exact (the table's
  // placeholders only fill declared names the record owns), and the
  // closed-shape `false` fallback becomes the view's own-key test when a
  // kept width spread builds this shape.
  if (!shape.indexValue && recordMayKeepSource(lowerer, recT)) {
    lowerer.shapeOrderHelperFinalizers.push(() => {
      if (!lowerer.keyOrder.keptSourceShapes.has(shapeId)) return;
      const last = fn.body[fn.body.length - 1]!;
      if (last.kind !== "return") return;
      last.value = {
        kind: "logical",
        op: "&&",
        left: recordSourceTest(rRef, loc),
        right: {
          kind: "libCall",
          fn: "dyn.hasOwn",
          args: [{ kind: "dynFrom", value: rRef, liveRef: true, type: DYN, loc }, kRef],
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      };
    });
  }
  return helper;
}

/** Whether `Object.assign(instance, record)` can copy every field of the
 * record shape into a field the class declares with the same type: a plain
 * record (no tuple, index signature or accessor slots) and a compiled
 * class whose chain has no builtin or runtime-provided storage and no
 * accessor for the written names. */
function classAssignPlan(lowerer: Lowerer, className: string, srcShapeId: string): boolean {
  const info = lowerer.classes.get(className);
  const shape = lowerer.shapes.get(srcShapeId);
  if (!info || !shape || shape.tuple || shape.indexValue || shapeHasAccessorSlots(shape))
    return false;
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinError || c.builtinEmitter || c.builtinStream !== undefined || c.def.runtime)
      return false;
  }
  return shape.fields.every((f) => {
    const declared = info.fields.get(f.name);
    return (
      declared !== undefined &&
      (typeEquals(declared, f.type) || lowerer.widthLiftPlan(f.type, declared) !== null) &&
      !lowerer.findMethodOn(info, f.name) &&
      !lowerer.findMethodOn(info, `get:${f.name}`) &&
      !lowerer.findMethodOn(info, `set:${f.name}`)
    );
  });
}

/** Interned `%obj.assignClass.<n>(o, s)` — Object.assign's per-field
 * write of a record into a class instance (classAssignPlan's gate):
 * optional source fields write only when present, and the instance
 * returns. */
function classAssignHelper(
  lowerer: Lowerer,
  className: string,
  srcShapeId: string,
  loc: SrcLoc,
): string | null {
  if (!classAssignPlan(lowerer, className, srcShapeId)) return null;
  const key = `obj.assignClass:${className}:${srcShapeId}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const helper = keyedHelperName(lowerer, "%obj.assignClass", key);
  lowerer.arrHofHelpers.set(key, helper);
  const sShape = lowerer.shapes.get(srcShapeId)!;
  const oT: IrType = { kind: "object", className };
  const sT: IrType = { kind: "record", shapeId: srcShapeId };
  const oRef: IrExpr = { kind: "varRef", localId: "o.0", type: oT, loc };
  const sRef: IrExpr = { kind: "varRef", localId: "s.0", type: sT, loc };
  const body: IrStmt[] = [];
  const info = lowerer.classes.get(className)!;
  for (const f of sShape.fields) {
    const declared = info.fields.get(f.name)!;
    const read: IrExpr = {
      kind: "recordGet",
      obj: sRef,
      shapeId: srcShapeId,
      field: f.name,
      type: f.type,
      loc,
    };
    const lift = typeEquals(declared, f.type) ? null : lowerer.widthLiftPlan(f.type, declared);
    const set: IrStmt = {
      kind: "fieldSet",
      obj: oRef,
      className,
      field: f.name,
      value: lift === null ? read : lowerer.applyWidthLift(lift, read, declared, loc),
      loc,
    };
    const present = lowerer.recordFieldPresent(sRef, srcShapeId, f.name, loc);
    body.push(
      present.kind === "recordHas"
        ? { kind: "if", cond: present, then: [set], else_: null, loc }
        : set,
    );
  }
  body.push({ kind: "return", value: oRef, loc });
  lowerer.liftedFns.push({
    name: helper,
    params: [
      { localId: "o.0", name: "o", type: oT },
      { localId: "s.0", name: "s", type: sT },
    ],
    returnType: oT,
    locals: [
      { id: "o.0", name: "o", type: oT, mutable: true },
      { id: "s.0", name: "s", type: sT, mutable: true },
    ],
    body,
    loc,
  });
  return helper;
}

/** Interned `%obj.assign.<n>(t, s)` — Object.assign's per-field copy
 * over signature-free records (every source field lands on a same-named,
 * same-typed target field — the caller's gate): optional source fields
 * copy only when present (an explicit undefined copies), everything else
 * straight,
 * and the TARGET returns (JS's aliasing). */
function recordAssignHelper(
  lowerer: Lowerer,
  targetShapeId: string,
  srcShapeId: string,
  loc: SrcLoc,
): string {
  const key = `obj.assign:${targetShapeId}:${srcShapeId}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const helper = keyedHelperName(lowerer, "%obj.assign", key);
  lowerer.arrHofHelpers.set(key, helper);
  const sShape = lowerer.shapes.get(srcShapeId)!;
  const tShape = lowerer.shapes.get(targetShapeId)!;
  const tT: IrType = { kind: "record", shapeId: targetShapeId };
  const sT: IrType = { kind: "record", shapeId: srcShapeId };
  const tRef: IrExpr = { kind: "varRef", localId: "t.0", type: tT, loc };
  const sRef: IrExpr = { kind: "varRef", localId: "s.0", type: sT, loc };
  const body: IrStmt[] = [];
  for (const f of sShape.fields) {
    const get: IrExpr = {
      kind: "recordGet",
      obj: sRef,
      shapeId: srcShapeId,
      field: f.name,
      type: f.type,
      loc,
    };
    const targetType = tShape.fields.find((x) => x.name === f.name)!.type;
    const set: IrStmt = {
      kind: "recordSet",
      obj: tRef,
      shapeId: targetShapeId,
      field: f.name,
      value: typeEquals(targetType, f.type) ? get : lowerer.coerceToExpected(get, targetType),
      loc,
    };
    const present = lowerer.recordFieldPresent(sRef, srcShapeId, f.name, loc);
    body.push(
      present.kind === "recordHas"
        ? { kind: "if", cond: present, then: [set], else_: null, loc }
        : set,
    );
  }
  body.push({ kind: "return", value: tRef, loc });
  lowerer.liftedFns.push({
    name: helper,
    params: [
      { localId: "t.0", name: "t", type: tT },
      { localId: "s.0", name: "s", type: sT },
    ],
    returnType: tT,
    locals: [
      { id: "t.0", name: "t", type: tT, mutable: true },
      { id: "s.0", name: "s", type: sT, mutable: true },
    ],
    body,
    loc,
  });
  return helper;
}

/** `Object.create(...)` written where a record type is expected (a declared
 * binding, parameter or return type, or an `as` assertion). The created
 * object inherits its prototype's members and can hold non-enumerable and
 * accessor properties; a record holds its declared members as its own
 * enumerable fields, so the conversion would answer own-key tests,
 * `Object.keys`, JSON, `Object.getPrototypeOf` and later writes to the
 * prototype differently from Node. The created object stays exact as an
 * untyped value. `Object.create(null)` with no descriptors is an empty
 * object, which an index-signature record holds as it is. */
function refuseObjectCreateAsRecord(
  lowerer: Lowerer,
  call: ts.CallExpression,
  nullProto: boolean,
): void {
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  const asserted =
    (ts.isAsExpression(parent) || ts.isTypeAssertion(parent)) && parent.expression === node
      ? lowerer.checker.getTypeFromTypeNode(parent.type)
      : undefined;
  const destination = asserted ?? lowerer.checker.getContextualType(call);
  if (destination === undefined || (destination.flags & ts.TypeFlags.Any) !== 0) return;
  let mapped: IrType | null;
  try {
    mapped = lowerer.mapTypeOf(destination);
  } catch {
    return;
  }
  const records = (
    mapped?.kind === "union" ? (lowerer.unions.get(mapped.unionId)?.arms ?? []) : [mapped]
  ).filter((arm): arm is IrType & { kind: "record" } => arm?.kind === "record");
  if (records.length === 0) return;
  const empty = nullProto && call.arguments.nodes.length === 1;
  if (empty && records.every((arm) => lowerer.shapes.get(arm.shapeId)?.indexValue !== undefined))
    return;
  lowerer.unsupported(
    "SC1090",
    call,
    `an Object.create result as a '${lowerer.fmt(mapped!)}' value (a typed object holds its declared members as its own properties: it has no prototype to inherit from and no property attributes)`,
    "keep the result untyped ('unknown', or 'Record<string, unknown>' for keyed access), or build the object with a literal or a spread",
  );
}

/** The `Iterator` global's statics (ES2025): `Iterator.from` over a typed
 * built-in iterable lowers (lowerIteratorFromCall); every other member,
 * and other arguments, fence with the working spelling named instead of
 * the generic-method fence's monomorphization wording. */
function lowerIteratorStaticFence(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (!lowerer.isStdlibGlobal(access.expression, "Iterator")) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const from = lowerIteratorFromCall(lowerer, call, access);
  if (from) return from;
  // Any other argument in JavaScript: the runtime's Iterator.from.
  if (access.name.text === "from" && !call.questionDotToken && !access.questionDotToken) {
    const dynamic = lowerIteratorFromDyn(lowerer, call);
    if (dynamic) return dynamic;
  }
  lowerer.noLowering(
    `Iterator.${access.name.text}`,
    call,
    access.name.text === "from"
      ? "Iterator.from accepts arrays, strings, typed arrays, Sets, Maps and iterator objects such as generators"
      : "iterator helpers apply directly to generators and to array, Map and Set iterators: " +
          "arr.values().map(f).take(n).toArray()",
  );
}

/** `RegExp.escape(s)` (ES2025) — the one RegExp static with a lowering:
 * a total string→string libCall (scr_regexp_escape). The lib pins the
 * argument to string, so the only unlowered shape is a non-string-typed
 * lowering (dyn/union), which fences. Null for other RegExp members
 * (the stdlib member fence names them). */
function lowerRegExpStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibGlobal(access.expression, "RegExp")) return null;
  if (access.name.text !== "escape") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  if (call.arguments.nodes.length !== 1 || ts.isSpreadElement(call.arguments.nodes[0]!)) {
    lowerer.noLowering(`RegExp.escape with ${call.arguments.nodes.length} arguments`, call);
  }
  const arg = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, STRING);
  if (arg.type.kind !== "string")
    lowerer.badType(call.arguments.nodes[0]!, lowerer.typeOf(call.arguments.nodes[0]!));
  return { kind: "libCall", fn: "regexp.escape", args: [arg], type: STRING, loc: locOf(call) };
}

/** Object.is over statically disjoint kinds: the constant false, with
 * both operands still evaluated for their effects (droppable statics
 * fold away — JS evaluates arguments, but nothing observes a pure one). */
function objectIsDisjointFalse(left: IrExpr, right: IrExpr, loc: SrcLoc): IrExpr {
  const stmts: IrStmt[] = [];
  for (const e of [left, right]) {
    if (!isSafeToDiscard(e)) stmts.push({ kind: "exprStmt", expr: e, loc });
  }
  const answer: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
  if (stmts.length === 0) return answer;
  return { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
}

/** A native [string, any][]: the result Object.entries builds directly
 * from a checked-dynamic value's pairs (dyn.objEntryPairs). */
function isDynEntryPairsType(lowerer: Lowerer, t: IrType): boolean {
  if (t.kind !== "array" || t.elem.kind !== "record") return false;
  const shape = lowerer.shapes.get(t.elem.shapeId);
  if (!shape?.tuple || shape.indexValue || shape.fields.length !== 2) return false;
  const field = (name: string): IrType | undefined =>
    shape.fields.find((f) => f.name === name)?.type;
  return field("0")?.kind === "string" && field("1")?.kind === "dyn";
}

/** Object.seal, Object.freeze, Object.preventExtensions and their queries
 * over a byte view (a typed array or a DataView) in JavaScript code. A view
 * boxes BY REFERENCE and carries its integrity state on itself
 * (ScrBytes.properties), so the checked-dynamic operations model it exactly:
 * seal and freeze of a view with elements throw after making it
 * non-extensible, as in V8. seal, freeze and preventExtensions answer the
 * view itself, so the result converts back to the same view (a checked cast,
 * which preserves its identity) wherever the element type admits the
 * conversion — bytes<u8>, the DataView and Uint8Array case. A view of wider
 * elements stays checked-dynamic, which the discarded statement form and a
 * later comparison against the view both handle exactly. The queries answer
 * a boolean. */
export function lowerBytesIntegrity(
  lowerer: Lowerer,
  fn:
    | "dyn.preventExtensions"
    | "dyn.seal"
    | "dyn.freeze"
    | "dyn.isExtensible"
    | "dyn.isSealed"
    | "dyn.isFrozen",
  view: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const query = fn.startsWith("dyn.is");
  const result: IrExpr = {
    kind: "libCall",
    fn,
    args: [lowerer.coerceToExpected(view, DYN)],
    type: query ? BOOL : DYN,
    loc,
  };
  return query ? result : lowerer.coerceToExpected(result, view.type);
}

/** True when the expression is statically a PLAIN OBJECT at runtime: a dyn
 *  object literal, or a record (a literal, a clone, or any expression of a
 *  record type). The first is an ordinary object; the second is held by
 *  reference and read through its view, which is one. Either way its fields
 *  are own properties, which the plain-object descriptor reader answers
 *  exactly (scr_dyn_define_property and scr_dyn_define_props_pending read a
 *  record held by reference through that view). Every other expression (a variable of
 *  any other type, a call, an array, a function) may be an object of any
 *  kind with inherited fields, so it takes the entry points whose
 *  ToPropertyDescriptor reads every object kind (dyn.definePropertyShapes
 *  and its siblings). */
export function isPlainObjectLiteral(expr: IrExpr): boolean {
  if (expr.kind === "dynObjLit") return true;
  if (expr.kind !== "dynFrom") return false;
  const value = expr.value;
  return value.kind === "dynObjLit" || value.type.kind === "record";
}

/** True when the expression is a plain property-descriptor map for
 *  Object.defineProperties or Object.create: a plain object
 *  (isPlainObjectLiteral) whose every field is a plain object too. A dyn
 *  literal's field values are checked with isPlainObjectLiteral and a
 *  record's fields by their types, since a record-typed field reads as a
 *  record held by reference. A map with any other field (`{ a: view }`, where
 *  `view` is a DataView or an array) takes the any-object entry points. */
export function isPlainDescriptorMap(
  expr: IrExpr,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
): boolean {
  if (!isPlainObjectLiteral(expr)) return false;
  const literal = expr.kind === "dynFrom" ? expr.value : expr;
  if (literal.kind === "dynObjLit")
    return (literal.fields ?? []).every((field) => isPlainObjectLiteral(field.value));
  if (literal.type.kind !== "record") return false;
  const shape = getRecord(literal.type.shapeId);
  return (
    shape !== undefined &&
    !shape.tuple &&
    shape.indexValue === undefined &&
    shape.fields.every((field) => field.type.kind === "record")
  );
}

/** The five instance hooks Node's stream machinery reads as ordinary own
 * properties when it calls them. */
const STREAM_HOOK_KEYS: ReadonlySet<string> = new Set([
  "_flush",
  "_final",
  "_transform",
  "_write",
  "_writev",
]);

/** The receiver of Object.defineProperty, Object.defineProperties and
 * Object.getOwnPropertyDescriptor, lowered. An untyped value whose declared
 * type is a class instance is that instance, so the class lowerings see it. */
function lowerDefineReceiver(lowerer: Lowerer, targetNode: ts.Expression): IrExpr | null {
  const target = tryLowerExpression(lowerer, targetNode);
  // The checker gives C.prototype the instance type, but its lowered
  // value is the shared prototype table, not an instance to unbox.
  const prototypeTarget =
    (ts.isPropertyAccessExpression(targetNode) &&
      targetNode.name.text === "prototype" &&
      (exactClassOfReceiver(lowerer, targetNode.expression) !== null ||
        storedClassValueType(lowerer, targetNode.expression)?.kind === "classval")) ||
    isPrototypeViewReference(lowerer, targetNode);
  const declaredTarget =
    target?.type.kind === "dyn" &&
    !prototypeTarget &&
    !isJsSourceFile(ts.getSourceFileOfNode(targetNode))
      ? lowerer.mapTypeOf(lowerer.typeOf(targetNode))
      : null;
  return target && declaredTarget && isDynTypedRefType(declaredTarget)
    ? lowerer.coerceToExpected(target, declaredTarget)
    : target;
}

/** A property key as a define call names it: a name known here (a string
 * literal key, a member name of a literal descriptor map), or the expression
 * that computes it. */
type DefinedKey = { name: string } | { expression: ts.Expression };

/** The keys a literal descriptor map names. Null when the map is not a
 * literal of named members, so its keys are not known here. */
function descriptorMapKeys(map: ts.Expression): DefinedKey[] | null {
  while (ts.isParenthesizedExpression(map)) map = map.expression;
  if (!ts.isObjectLiteralExpression(map)) return null;
  const keys: DefinedKey[] = [];
  for (const property of map.properties.nodes) {
    if (ts.isSpreadAssignment(property) || !property.name) return null;
    const name = property.name;
    if (ts.isComputedPropertyName(name)) keys.push({ expression: name.expression });
    else if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
      keys.push({ name: name.text });
    else return null;
  }
  return keys;
}

/** The receiver of Object.defineProperty, Object.defineProperties or
 * Object.getOwnPropertyDescriptor as the checked-dynamic value whose
 * property table the runtime reads and writes, or null when it has none (a
 * typed record, a native array, a Map): the call is then refused by name.
 * One rule for the three calls, so a receiver one of them serves is served
 * by the others, with two exceptions the callers name. `keys` are the keys
 * the call names, or null when it does not name them here (a descriptor map
 * built elsewhere). `primitives` admits a boolean, number or string, whose
 * own properties a descriptor read answers. `tablelessClasses` admits a
 * class value whose constructor has no property table: the runtime refuses
 * a definition on one when the call runs (scr_dyn_class_reflection_fence),
 * which Object.defineProperty has always compiled; Object.defineProperties
 * refuses that call here instead. */
function defineReceiverAsDyn(
  lowerer: Lowerer,
  targetNode: ts.Expression,
  receiver: IrExpr,
  keys: readonly DefinedKey[] | null,
  primitives: boolean,
  tablelessClasses: boolean,
): IrExpr | null {
  let target = receiver;
  // Error instances share a live property table with their checked view.
  const errorViewKey = (key: DefinedKey): boolean =>
    "name" in key
      ? key.name === "cause" || key.name === "message"
      : lowerer.mapTypeOf(lowerer.typeOf(key.expression))?.kind === "symbol";
  if (
    target.type.kind === "object" &&
    target.type.className !== "%DOMException" &&
    lowerer.errorHierarchyClassOf(target.type.className) &&
    keys !== null &&
    keys.length > 0 &&
    keys.every(errorViewKey)
  ) {
    target = lowerer.coerceToExpected(target, DYN);
  }
  if (target.type.kind === "func" && lowerer.dynConvertible(target.type)) {
    const fnName = jsFuncNameOf(targetNode, lowerer);
    target = {
      kind: "dynFrom",
      value: target,
      type: DYN,
      loc: locOf(targetNode),
      ...(fnName !== null ? { fnName } : {}),
    };
  }
  // A class value (`Object.defineProperty(Definition, "name", { value })`)
  // boxes to its constructor function, whose own-property table holds the
  // definition for every alias of the class.
  const classInfo =
    target.type.kind === "classval" ? lowerer.classes.get(target.type.className) : undefined;
  if (
    target.type.kind === "classval" &&
    (tablelessClasses || (classInfo !== undefined && hasRuntimeStatics(classInfo))) &&
    lowerer.dynConvertible(target.type)
  ) {
    target = { kind: "dynFrom", value: target, type: DYN, loc: locOf(targetNode) };
  }
  const primitive =
    primitives &&
    (target.type.kind === "bool" || target.type.kind === "f64" || target.type.kind === "string");
  // A typed handle target in a program that adds properties to handles:
  // its property table answers (scr_dyn_handle_props.c).
  if (target.type.kind !== "dyn") {
    const boxed = boxedHandleReceiver(lowerer, target);
    if (boxed) target = boxed;
  }
  if (target.type.kind !== "dyn" && !isUnitType(target.type) && !primitive) return null;
  if (target.type.kind !== "dyn")
    target = { kind: "dynFrom", value: target, type: DYN, loc: locOf(targetNode) };
  return target;
}

/** Whether a key expression's ToPropertyKey runs no program code: a
 * primitive (or a union of primitives) converts without calling user
 * methods, so a static own-key answer may skip the conversion. */
function primitiveKey(lowerer: Lowerer, node: ts.Node): boolean {
  const allowed = (t: IrType | null | undefined): boolean => {
    if (!t) return false;
    if (t.kind === "union") {
      const def = lowerer.unions.get(t.unionId);
      return !!def && def.arms.every(allowed);
    }
    return (
      t.kind === "string" ||
      t.kind === "f64" ||
      t.kind === "bool" ||
      t.kind === "symbol" ||
      isUnitType(t)
    );
  };
  return allowed(lowerer.mapTypeOf(lowerer.typeOf(node)));
}

function lowerObjectStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibGlobal(access.expression, "Object")) return null;
  const member = access.name.text;
  // `Object.getOwnPropertyDescriptor(Error, "stackTraceLimit")` (Effect's
  // isStackTraceLimitWritable): Error's own writable, enumerable,
  // configurable data property holding the current limit. The interned
  // Error value models no other statics (builtinGlobalValueAt).
  const [first, second] = call.arguments.nodes;
  if (
    member === "getOwnPropertyDescriptor" &&
    call.arguments.nodes.length === 2 &&
    lowerer.isStdlibGlobal(first!, "Error") &&
    ts.isStringLiteralLike(second!) &&
    second.text === "stackTraceLimit"
  ) {
    const loc = locOf(call);
    const dyn = (value: IrExpr): IrExpr => ({ kind: "dynFrom", value, type: DYN, loc });
    const yes = dyn({ kind: "boolLit", value: true, type: BOOL, loc });
    const limit: IrExpr = { kind: "libCall", fn: "error.stackLimitGet", args: [], type: F64, loc };
    return {
      kind: "dynObjLit",
      fields: [
        { key: { kind: "strLit", value: "value", type: STRING, loc }, value: dyn(limit) },
        ...["writable", "enumerable", "configurable"].map((key) => ({
          key: { kind: "strLit" as const, value: key, type: STRING, loc },
          value: yes,
        })),
      ],
      type: DYN,
      loc,
    };
  }
  if (
    (member === "getOwnPropertyNames" ||
      member === "getOwnPropertySymbols" ||
      member === "getOwnPropertyDescriptors") &&
    call.arguments.nodes.length === 1 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    let object = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (
      object.type.kind === "string" ||
      object.type.kind === "f64" ||
      object.type.kind === "bool" ||
      isUnitType(object.type)
    )
      object = { kind: "dynFrom", value: object, type: DYN, loc: locOf(call) };
    // An array or class instance reflects through its own checked-dynamic
    // view (own fields and elements, in property order). A record keeps its
    // static key walk below when it has one — `getOwnPropertyNames` over a
    // fixed record is exactly Object.keys' construction, and boxing a typed
    // record would link the dynamic tier into a program that needs none of
    // it. The descriptor and symbol forms have no static walk, so a record
    // takes the view there. A tuple is an array to Node (its own names are
    // its indices and "length"), which the static walk cannot list, so it
    // takes the view as an array does.
    const staticWalk =
      member === "getOwnPropertyNames" &&
      object.type.kind === "record" &&
      lowerer.shapes.get(object.type.shapeId)?.tuple !== true;
    // A class value reaches the reflection through the runtime's interned constructor (a
    // runtime-provided class such as `Symbol` has no other untyped form).
    if (
      !staticWalk &&
      object.type.kind !== "dyn" &&
      (lowerer.dynConvertible(object.type) || object.type.kind === "classval")
    )
      object = lowerer.coerceToExpected(object, DYN);
    if (object.type.kind === "dyn")
      return {
        kind: "libCall",
        fn:
          member === "getOwnPropertyNames"
            ? "dyn.getOwnPropertyNames"
            : member === "getOwnPropertySymbols"
              ? "dyn.getOwnPropertySymbols"
              : "dyn.getOwnPropertyDescriptors",
        args: [object],
        type: DYN,
        loc: locOf(call),
      };
  }
  if (
    (member === "getPrototypeOf" || member === "setPrototypeOf") &&
    call.arguments.nodes.length === (member === "getPrototypeOf" ? 1 : 2) &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    // The shared prototype edge (also Reflect.getPrototypeOf's answer).
    const answer = lowerPrototypeReflectionCall(lowerer, call, member, locOf(call));
    if (answer !== null) return answer;
  }
  if (member === "getOwnPropertyDescriptor" && call.arguments.nodes.length === 2) {
    const [receiver, key] = call.arguments.nodes;
    if (
      receiver &&
      key &&
      ts.isPropertyAccessExpression(receiver) &&
      receiver.name.text === "prototype" &&
      lowerer.isStdlibGlobal(receiver.expression, "ArrayBuffer") &&
      ts.isStringLiteral(key) &&
      key.text === "byteLength"
    ) {
      const loc = locOf(call);
      const getter = lowerer.lowerNativeCallableValue(
        { fn: "arrayBuffer.byteLengthGetter", params: [], result: F64, valueParams: [] },
        "get ArrayBuffer.prototype.byteLength",
        loc,
      )!;
      return {
        kind: "libCall",
        fn: "arrayBuffer.byteLengthDescriptor",
        args: [lowerer.coerceToExpected(getter, DYN)],
        type: DYN,
        loc,
      };
    }
  }

  const cacheKeys = lowerRequireCacheKeys(lowerer, call, member);
  if (cacheKeys) return cacheKeys;
  // Object.is — the spec's SameValue over the static kinds. Number
  // pairs take the runtime SameValue (NaN equals NaN, +0 differs from
  // -0 — the two divergences from ===); every other supported pair
  // rides exactly the strict-equality machinery, whose answers
  // SameValue shares: strings by bytes, bools by value, unit literals
  // by tag, unions per arm (a number arm's payload compare upgrades to
  // SameValue via unionEq's flag), and the reference kinds by pointer
  // identity. Statically DISJOINT kind pairs answer the constant false
  // with the operands still evaluated (tsc admits any pair — Object.is
  // is (any, any) — and JS evaluates the arguments either way).

  if (member === "is") {
    if (
      call.arguments.nodes.length !== 2 ||
      call.arguments.nodes.some((a) => ts.isSpreadElement(a))
    ) {
      lowerer.noLowering(
        `Object.is with ${call.arguments.nodes.length} arguments`,
        call,
        "exactly two arguments are the lowered form (JS treats a missing one as undefined — pass it explicitly)",
      );
    }
    const loc = locOf(call);
    const leftNode = call.arguments.nodes[0]!;
    const rightNode = call.arguments.nodes[1]!;
    const left = lowerer.lowerExpr(leftNode);
    const right = lowerer.lowerExpr(rightNode);
    const lk = left.type.kind;
    const rk = right.type.kind;
    if (lk === "f64" && rk === "f64") {
      return { kind: "libCall", fn: "num.sameValue", args: [left, right], type: BOOL, loc };
    }
    if (left.type.kind === "string" && right.type.kind === "string") {
      return { kind: "strEq", negated: false, left, right, type: BOOL, loc };
    }
    if (lk === "bool" && rk === "bool") {
      return { kind: "bin", op: "===", left, right, type: BOOL, loc };
    }
    const unitTest = lowerer.lowerUnitComparison(left, right, false, loc);
    if (unitTest) return unitTest;
    if (lk === "dyn" || rk === "dyn") {
      return {
        kind: "libCall",
        fn: "dyn.sameValue",
        args: [lowerer.coerceInto(leftNode, left, DYN), lowerer.coerceInto(rightNode, right, DYN)],
        type: BOOL,
        loc,
      };
    }
    if (left.type.kind === "union" || right.type.kind === "union") {
      const compared = lowerUnionEquality(lowerer, left, right, false, true, loc);
      if (compared) return compared;

      const ut =
        left.type.kind === "union" ? left.type : (right.type as IrType & { kind: "union" });
      const bothUnion = left.type.kind === "union" && right.type.kind === "union";
      const sameUnion = bothUnion && typeEquals(left.type, right.type);
      if ((sameUnion || !bothUnion) && lowerer.eqComparableUnion(ut.unionId)) {
        const plain = left.type.kind === "union" ? right : left;
        const arms = lowerer.unions.get(ut.unionId)?.arms ?? [];
        // The plain side wraps into the union exactly like === when the
        // union holds its type, or when a plain class instance upcasts
        // into exactly one class arm (the same pointer under a base tag);
        // a plain PRIMITIVE the union has no arm for is the disjoint
        // constant false (coercing it would strand).
        const plainType = plain.type;
        const upcastArm =
          plainType.kind === "object" &&
          arms.filter(
            (a) => a.kind === "object" && lowerer.isSubclassOf(plainType.className, a.className),
          ).length === 1;
        if (bothUnion || upcastArm || arms.some((a) => typeEquals(a, plain.type))) {
          if (tagEqualityMayMissAlias(lowerer, ut))
            lowerer.noLowering(
              "Object.is over related class values beside structural union members",
              call,
              NARROW_FIRST,
            );
          const sameValue = arms.some((a) => a.kind === "f64");
          return {
            kind: "unionEq",
            unionId: ut.unionId,
            negated: false,
            sameValue,
            left: lowerer.coerceInto(leftNode, left, ut),
            right: lowerer.coerceInto(rightNode, right, ut),
            type: BOOL,
            loc,
          };
        }
        if (
          plain.type.kind === "f64" ||
          plain.type.kind === "string" ||
          plain.type.kind === "bool" ||
          isUnitType(plain.type)
        ) {
          return objectIsDisjointFalse(left, right, loc);
        }
      }
      lowerer.noLowering(
        "Object.is over these union operands",
        call,
        `union-typed comparisons need one comparable shape (${NARROW_FIRST})`,
      );
    }
    // Reference kinds: pointer identity — exactly strict equality
    // (hierarchy-related classes widen the derived side first).
    let idLeft = left;
    let idRight = right;
    if (left.type.kind === "object" && right.type.kind === "object") {
      if (lowerer.isSubclassOf(left.type.className, right.type.className)) {
        idLeft = lowerer.upcastTo(left, right.type.className);
      } else if (lowerer.isSubclassOf(right.type.className, left.type.className)) {
        idRight = lowerer.upcastTo(right, left.type.className);
      }
    }
    if (
      (idLeft.type.kind === "func" && idRight.type.kind === "func") ||
      (idLeft.type.kind === "classval" && idRight.type.kind === "classval")
    ) {
      return { kind: "bin", op: "===", left: idLeft, right: idRight, type: BOOL, loc };
    }
    if (
      (idLeft.type.kind === "array" ||
        idLeft.type.kind === "map" ||
        idLeft.type.kind === "set" ||
        idLeft.type.kind === "object" ||
        idLeft.type.kind === "record" ||
        idLeft.type.kind === "symbol" ||
        idLeft.type.kind === "bytes" ||
        idLeft.type.kind === "promise") &&
      typeEquals(idLeft.type, idRight.type)
    ) {
      return { kind: "bin", op: "===", left: idLeft, right: idRight, type: BOOL, loc };
    }
    // Statically disjoint pairs with a primitive/unit side: SameValue
    // never crosses kinds, so the answer is the constant false.
    const disjoint = new Set(["f64", "string", "bool", "undefinedT", "nullT"]);
    if (lk !== rk && (disjoint.has(lk) || disjoint.has(rk))) {
      return objectIsDisjointFalse(left, right, loc);
    }
    lowerer.noLowering(
      `Object.is over '${lowerer.fmt(left.type)}' and '${lowerer.fmt(right.type)}' operands`,
      call,
      "the operands must share one comparable kind (numbers, strings, booleans, units, one union shape, or one reference type)",
    );
  }
  // Native checked objects retain a live prototype and can install an
  // own-property descriptor table during creation.
  if (member === "create") {
    if (call.arguments.nodes.some((a) => ts.isSpreadElement(a))) {
      lowerer.noLowering("Object.create with spread arguments", call);
    }
    if (call.arguments.nodes.length < 1 || call.arguments.nodes.length > 2) {
      lowerer.noLowering(`Object.create with ${call.arguments.nodes.length} arguments`, call);
    }
    const loc = locOf(call);
    let protoNode: ts.Expression = call.arguments.nodes[0]!;
    while (ts.isParenthesizedExpression(protoNode)) protoNode = protoNode.expression;
    const nullProto = protoNode.kind === ts.SyntaxKind.NullKeyword;
    refuseObjectCreateAsRecord(lowerer, call, nullProto);

    if (nullProto && call.arguments.nodes.length === 1) {
      return { kind: "libCall", fn: "dyn.objCreateNullProto", args: [], type: DYN, loc };
    }
    let proto = nullProto
      ? ({
          kind: "dynFrom",
          value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
          type: DYN,
          loc,
        } as IrExpr)
      : ts.isObjectLiteralExpression(protoNode)
        ? lowerer.lowerExprExpecting(protoNode, DYN)
        : lowerer.lowerExpr(protoNode);
    if (
      isUnitType(proto.type) ||
      proto.type.kind === "f64" ||
      proto.type.kind === "bool" ||
      proto.type.kind === "string"
    )
      proto = { kind: "dynFrom", value: proto, type: DYN, loc };
    // Typed records, arrays and class instances stay live prototypes.
    if (
      (proto.type.kind === "record" ||
        proto.type.kind === "array" ||
        proto.type.kind === "object") &&
      canConvertToDyn(
        proto.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    )
      proto = lowerer.coerceInto(protoNode, proto, DYN);
    if (proto.type.kind === "dyn") {
      if (call.arguments.nodes.length === 1)
        return { kind: "libCall", fn: "dyn.objCreate", args: [proto], type: DYN, loc };
      const descriptors = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
      if (descriptors.type.kind === "dyn")
        return {
          kind: "libCall",
          // A descriptor map built by an expression, or a literal map with a
          // descriptor built by one, may hold an array, a function or an
          // object with inherited fields.
          fn: isPlainDescriptorMap(descriptors, (id) => lowerer.shapes.get(id))
            ? "dyn.objCreateWithProperties"
            : "dyn.objCreateWithPropertiesShapes",
          args: [proto, descriptors],
          type: DYN,
          loc,
        };
    }
    lowerer.noLowering(`Object.create over '${lowerer.fmt(proto.type)}' prototypes`, call);
  }
  // `Object.assign(fn, { props })` whose RESULT type maps to the hybrid
  // (function-with-properties) record: the chalk-shape CONSTRUCTOR.
  if (member === "assign") {
    const prototype = lowerClassPrototypeAssign(lowerer, call);
    if (prototype) return prototype;
    // A standard-library prototype value as the target is a write through it.
    if (call.arguments.nodes.length > 0)
      fenceDatePrototypeWriteCall(lowerer, call.arguments.nodes[0]!);
    if (
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      call.arguments.nodes.length > 0 &&
      !call.arguments.nodes.some(ts.isSpreadElement)
    ) {
      const target = tryLowerExpression(lowerer, call.arguments.nodes[0]!);
      // A class value's own statics are a dynamic property table: assigning
      // onto the constructor defines the source's keys on it, exactly as
      // Node does (`Object.assign(C, { [key]: value })`).
      if (
        target &&
        ((target.type.kind === "classval" &&
          lowerer.classes.get(target.type.className) !== undefined &&
          lowerer.classes.get(target.type.className)!.def.runtime !== true) ||
          (target.type.kind === "func" && lowerer.dynConvertible(target.type)) ||
          (target.type.kind === "object" && lowerer.dynConvertible(target.type)))
      ) {
        const loc = locOf(call);
        return {
          kind: "libCall",
          fn: "dyn.assignAll",
          args: [
            lowerer.coerceToExpected(target, DYN),
            {
              kind: "dynArrLit",
              elems: call.arguments.nodes
                .slice(1)
                .map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
              type: DYN,
              loc,
            },
          ],
          type: DYN,
          loc,
        };
      }
    }
    const onError = lowerObjectAssignOntoError(lowerer, call);
    if (onError) return onError;
    // `Object.assign(fn, ...)` on a TYPED callable: the source keys land on
    // the closure's own-property table and the expression is that function
    // (one representation — no record stands for it).
    const callableAssign = lowerCallableAssign(lowerer, call);
    if (callableAssign) return callableAssign;
    // `Object.assign({}, lit)` — an EMPTY fresh-literal target and one
    // object-literal source: the result is a fresh object carrying
    // exactly the source literal's properties, which IS the source
    // literal evaluated (both fresh, no alias can tell them apart).
    // Everything else keeps the spread hint (stdlibMemberFence).
    if (
      call.arguments.nodes.length === 2 &&
      !call.arguments.nodes.some((a) => ts.isSpreadElement(a))
    ) {
      let target: ts.Expression = call.arguments.nodes[0]!;
      while (ts.isParenthesizedExpression(target)) target = target.expression;
      let source: ts.Expression = call.arguments.nodes[1]!;
      while (ts.isParenthesizedExpression(source)) source = source.expression;
      if (
        ts.isObjectLiteralExpression(target) &&
        target.properties.nodes.length === 0 &&
        ts.isObjectLiteralExpression(source)
      ) {
        return lowerer.lowerExpr(source);
      }
    }
    // `Object.assign(target, ...sources)` into an INDEX-SIGNATURE record
    // (the init-config merge pattern): the keyed-write walk over each
    // source, returning the target — indexed-objects owns the matrix.
    const merged = lowerObjectAssignIndexShape(lowerer, call);
    if (merged) return merged;
    // `Object.assign(target, source)` over signature-free RECORDS whose
    // source fields all land on same-named, same-typed target fields
    // (the mockable-clock restore: `Object.assign(mocked,
    // implementations)` over one shape): the per-field copy helper,
    // returning the TARGET — JS's aliasing, the target mutates in
    // place. Optional source fields copy only when present (an omitted
    // optional field must not erase the target's value — Node copies own
    // keys only — while an explicit `k: undefined` does). Everything
    // else keeps the spread hint.
    if (
      call.arguments.nodes.length === 2 &&
      !call.arguments.nodes.some((a) => ts.isSpreadElement(a))
    ) {
      const tProbe = tryLowerExpression(lowerer, call.arguments.nodes[0]!);
      const sProbe = tryLowerExpression(lowerer, call.arguments.nodes[1]!);
      // CHECKED-DYNAMIC target and source (the JS file-scope
      // object-literal identity story): the runtime dyn copy — own
      // members of the source land on the target, which returns. A
      // CLASS-INSTANCE target joins them when the call's own RESULT type
      // is checked-dynamic: that is the `C & { extra }` intersection
      // (mapClassExpandoIntersection), whose value IS the instance, so
      // the same dyn copy writes the expando members onto its view and
      // answers the instance — identity and prototype intact. A RECORD
      // target joins on the same rule: `T & any` is the checker's
      // checked-dynamic result (`Object.assign(opt, options)` with an
      // untyped `options`), and the record's dyn conversion is a live
      // capsule whose field writes reach the record — a key the shape
      // does not name stays on the view, as the copy keeps it in Node.
      if (
        tProbe?.type.kind === "dyn" ||
        ((tProbe?.type.kind === "object" || tProbe?.type.kind === "record") &&
          lowerer.mapTypeOf(lowerer.typeOf(call))?.kind === "dyn") ||
        (tProbe?.type.kind === "record" && sProbe?.type.kind === "dyn")
      ) {
        const loc = locOf(call);
        const target = lowerer.lowerExpr(call.arguments.nodes[0]!);
        const rawSource = lowerer.lowerExpr(call.arguments.nodes[1]!);
        fenceSymbolFieldCopy(lowerer, call.arguments.nodes[1]!, rawSource.type);
        let targetNode: ts.Expression = call.arguments.nodes[0]!;
        while (ts.isParenthesizedExpression(targetNode)) targetNode = targetNode.expression;
        if (ts.isObjectLiteralExpression(targetNode))
          fenceClassCopyIntoFreshObject(lowerer, call, call.arguments.nodes[1]!, rawSource);
        const source = lowerer.coerceToExpected(rawSource, DYN);
        const dynTarget =
          target.type.kind === "dyn" ? target : lowerer.coerceToExpected(target, DYN);
        if (dynTarget.type.kind === "dyn" && source.type.kind === "dyn") {
          return { kind: "libCall", fn: "dyn.assign", args: [dynTarget, source], type: DYN, loc };
        }
      }
      // A CLASS-INSTANCE target and a plain record source whose fields are
      // all fields the class declares with the same types
      // (`Object.assign(this, { retries: 3 })`): the per-field write into
      // the instance, returning it — the instance mutates in place.
      if (tProbe?.type.kind === "object" && sProbe?.type.kind === "record") {
        const helper = classAssignPlan(lowerer, tProbe.type.className, sProbe.type.shapeId);
        if (helper) {
          const loc = locOf(call);
          const target = lowerer.lowerExpr(call.arguments.nodes[0]!);
          const source = lowerer.lowerExpr(call.arguments.nodes[1]!);
          if (target.type.kind === "object" && source.type.kind === "record") {
            const name = classAssignHelper(
              lowerer,
              target.type.className,
              source.type.shapeId,
              loc,
            );
            if (name)
              return { kind: "call", callee: name, args: [target, source], type: target.type, loc };
          }
        }
      }
      // An operand the CHECKER narrowed to one record ARM of its declared
      // union (`content?.type === "toolCall"` narrows the array element to
      // ToolCall, whose lowered value still carries the element's
      // `ToolCall | ToolResult`): the plan runs over the arm, and the
      // operand lowers through the CHECKED extraction — the same
      // `%union.narrow` every other arm-typed site uses, so a value that
      // is not that arm throws the catchable TypeError instead of being
      // copied through the wrong layout. The extraction yields the arm's
      // own record, so the write still mutates the value the program holds.
      const assignOperand = (node: ts.Expression, probe: IrExpr | null): IrType | null => {
        if (probe?.type.kind === "record") return probe.type;
        if (probe?.type.kind !== "union") return null;
        const site = lowerer.mapTypeOf(lowerer.typeOf(node));
        return site?.kind === "record" && lowerer.armTag(probe.type.unionId, site) >= 0
          ? site
          : null;
      };
      const tOperand = assignOperand(call.arguments.nodes[0]!, tProbe);
      const sOperand = assignOperand(call.arguments.nodes[1]!, sProbe);
      if (tOperand?.kind === "record" && sOperand?.kind === "record") {
        const tShape = lowerer.shapes.get(tOperand.shapeId);
        const sShape = lowerer.shapes.get(sOperand.shapeId);
        const ok =
          tShape &&
          sShape &&
          !tShape.tuple &&
          !sShape.tuple &&
          !tShape.indexValue &&
          !sShape.indexValue &&
          !shapeHasAccessorSlots(tShape) &&
          !shapeHasAccessorSlots(sShape) &&
          sShape.fields.every((sf) => {
            const tf = tShape.fields.find((x) => x.name === sf.name);
            // A source value converts into a wider target field (`{ bail:
            // true }` into `bail?: boolean`).
            return (
              tf !== undefined &&
              (typeEquals(tf.type, sf.type) || lowerer.coercibleValue(sf.type, tf.type))
            );
          });
        if (ok) {
          const loc = locOf(call);
          const operand = (node: ts.Expression, arm: IrType): IrExpr => {
            const value = lowerer.lowerExpr(node);
            return value.type.kind === "record" ? value : lowerer.coerceToExpected(value, arm);
          };
          const target = operand(call.arguments.nodes[0]!, tOperand);
          const source = operand(call.arguments.nodes[1]!, sOperand);
          if (target.type.kind === "record" && source.type.kind === "record") {
            const helper = recordAssignHelper(
              lowerer,
              target.type.shapeId,
              source.type.shapeId,
              loc,
            );
            return { kind: "call", callee: helper, args: [target, source], type: target.type, loc };
          }
        }
      }
    }
    // `throw Object.assign(record, { extra })`: an error-shaped record given
    // a member its type lacks, thrown at once. A fixed record cannot grow
    // the member, so the throw carries a checked-dynamic copy of the target
    // with the source's members added. The copy is unobservable: control
    // leaves with the throw, so nothing on that path reads the target again.
    {
      let parent: ts.Node | undefined = call.parent;
      while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
      const argNodes = call.arguments.nodes;
      if (
        parent &&
        ts.isThrowStatement(parent) &&
        argNodes.length === 2 &&
        !argNodes.some((a) => ts.isSpreadElement(a))
      ) {
        const tProbe = tryLowerExpression(lowerer, argNodes[0]!);
        const sProbe = tryLowerExpression(lowerer, argNodes[1]!);
        if (
          tProbe?.type.kind === "record" &&
          lowerer.dynConvertible(tProbe.type) &&
          sProbe &&
          (sProbe.type.kind === "dyn" || lowerer.dynConvertible(sProbe.type))
        ) {
          const loc = locOf(call);
          const target = lowerer.coerceToExpected(lowerer.lowerExpr(argNodes[0]!), DYN);
          const source = lowerer.coerceToExpected(lowerer.lowerExpr(argNodes[1]!), DYN);
          if (target.type.kind === "dyn" && source.type.kind === "dyn")
            return { kind: "libCall", fn: "dyn.assign", args: [target, source], type: DYN, loc };
        }
      }
    }
    // `Object.assign(target, ...sources)` over a CHECKED-DYNAMIC target
    // — the n-ary/spread form (`Object.assign({}, ...plugins.map(p =>
    // p.options), coreOptions)`, support.js's option-table merge). The
    // sources pack into one fresh dyn array FIRST — plain sources
    // retain in, spread sources flatten through the spread-call walk
    // (V8's exact TypeError texts, the source spelling carried for the
    // nullish form) — so every source evaluates and flattens before any
    // copying (JS's ArgumentListEvaluation: a throwing spread leaves
    // the target untouched), then one runtime walk copies each source's
    // own enumerable keys left to right and answers the TARGET
    // (identity, like JS). Each source must enter the dyn world (dyn
    // already, or dynFrom's JSON-safe conversion — a STATIC array
    // spread copies in at the boundary, the documented aliasing
    // stance); anything else keeps the fence. Targets: dyn values, a
    // FRESH object-literal target (`Object.assign({}, ...)` — no alias
    // exists, so building it as a dyn object instead of a record is
    // unobservable), or a nullish unit (Node's ToObject TypeError
    // throws at the call, catchably); aliased record targets keep the
    // fence — their identity could not survive the conversion.
    if (call.arguments.nodes.length >= 1 && !ts.isSpreadElement(call.arguments.nodes[0]!)) {
      let targetNode: ts.Expression = call.arguments.nodes[0]!;
      while (ts.isParenthesizedExpression(targetNode)) targetNode = targetNode.expression;
      const freshLiteralTarget = ts.isObjectLiteralExpression(targetNode);
      const tProbe = freshLiteralTarget
        ? null
        : tryLowerExpression(lowerer, call.arguments.nodes[0]!);
      const tKind = tProbe?.type.kind;
      if (freshLiteralTarget || tKind === "dyn" || tKind === "nullT" || tKind === "undefinedT") {
        const loc = locOf(call);
        const target = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN);
        if (target.type.kind === "dyn") {
          const t = lowerer.declareHiddenLocal("%oat", DYN);
          const p = lowerer.declareHiddenLocal("%oap", DYN);
          const tRef = (): IrExpr => ({ kind: "varRef", localId: t.id, type: DYN, loc });
          const pRef = (): IrExpr => ({ kind: "varRef", localId: p.id, type: DYN, loc });
          const stmts: IrStmt[] = [
            { kind: "varDecl", localId: t.id, init: target, loc },
            {
              kind: "varDecl",
              localId: p.id,
              init: { kind: "dynArrLit", elems: [], type: DYN, loc },
              loc,
            },
          ];
          // V8 spells the optimized apply-path texts (the expression
          // named for a nullish source) only when the spread is the
          // SINGLE LAST argument; every other spread position drives
          // the real iterator protocol, whose failure describes the
          // value — the two runtime variants, picked here by position.
          const sources = call.arguments.nodes.slice(1);
          const spreadCount = sources.filter((a) => ts.isSpreadElement(a)).length;
          let ok = true;
          for (let i = 0; i < sources.length; i++) {
            const argNode = sources[i]!;
            const spread = ts.isSpreadElement(argNode);
            const srcNode = spread ? argNode.expression : argNode;
            const rawSource = lowerer.lowerExpr(srcNode);
            fenceSymbolFieldCopy(lowerer, srcNode, rawSource.type, spread);
            if (freshLiteralTarget)
              fenceClassCopyIntoFreshObject(lowerer, call, srcNode, rawSource);
            const src = lowerer.coerceToExpected(rawSource, DYN);
            if (src.type.kind !== "dyn") {
              ok = false;
              break;
            }
            const argLoc = locOf(argNode);
            const optimized = spreadCount === 1 && i === sources.length - 1;
            stmts.push({
              kind: "exprStmt",
              expr: spread
                ? optimized
                  ? {
                      kind: "libCall",
                      fn: "dyn.packPushSpread",
                      args: [
                        pRef(),
                        src,
                        {
                          kind: "strLit",
                          value: ts.getTextOfNode(srcNode),
                          type: STRING,
                          loc: argLoc,
                        },
                      ],
                      type: VOID,
                      loc: argLoc,
                    }
                  : {
                      kind: "libCall",
                      fn: "dyn.packPushSpreadIter",
                      args: [pRef(), src],
                      type: VOID,
                      loc: argLoc,
                    }
                : {
                    kind: "libCall",
                    fn: "dyn.packPush",
                    args: [pRef(), src],
                    type: VOID,
                    loc: argLoc,
                  },
              loc: argLoc,
            });
          }
          if (ok) {
            return {
              kind: "seqExpr",
              stmts,
              result: {
                kind: "libCall",
                fn: "dyn.assignAll",
                args: [tRef(), pRef()],
                type: DYN,
                loc,
              },
              type: DYN,
              loc,
            };
          }
        }
      }
    }
    return null;
  }
  if (
    (member === "defineProperty" && call.arguments.nodes.length === 3) ||
    (member === "getOwnPropertyDescriptor" && call.arguments.nodes.length === 2)
  ) {
    if (call.arguments.nodes.some((a) => ts.isSpreadElement(a))) return null;
    const targetNode = call.arguments.nodes[0]!;
    // Object.defineProperty/defineProperties over a standard-library prototype
    // value: a typed Date never observes a dynamic definition there, so the
    // write keeps the fence it reached before the value existed. The
    // descriptor READ below is not a write and stays open.
    if (member === "defineProperty") fenceDatePrototypeWriteCall(lowerer, targetNode);
    let target = lowerDefineReceiver(lowerer, targetNode);
    if (target && member === "defineProperty") {
      // A defined stream hook is the stream machinery's own property, read
      // at call time whether the receiver is a plain constructor stream or
      // a compiler-emitted subclass. Define it on the stream hook state
      // (the descriptor's value or accessor), not on a class field.
      const hookKeyNode = call.arguments.nodes[1]!;
      const hookName = ts.isStringLiteral(hookKeyNode) ? hookKeyNode.text : null;
      const hookInfo =
        hookName !== null && target.type.kind === "object"
          ? lowerer.classes.get(target.type.className)
          : undefined;
      if (
        hookName !== null &&
        STREAM_HOOK_KEYS.has(hookName) &&
        hookInfo !== undefined &&
        streamSidesOf(lowerer, hookInfo) !== null &&
        !hookInfo.fields.has(hookName) &&
        lowerer.findMethodOn(hookInfo, `get:${hookName}`) === null
      ) {
        const key = lowerer.lowerExprExpecting(hookKeyNode, DYN);
        const descriptor = lowerer.lowerExprExpecting(call.arguments.nodes[2]!, DYN);
        if (key.type.kind === "dyn" && descriptor.type.kind === "dyn") {
          return {
            kind: "libCall",
            fn: isPlainObjectLiteral(descriptor)
              ? "dyn.defineProperty"
              : "dyn.definePropertyShapes",
            args: [lowerer.coerceToExpected(target, DYN), key, descriptor],
            type: DYN,
            loc: locOf(call),
          };
        }
      }
      const field = lowerClassFieldDefine(lowerer, call, target);
      if (field) return field;
      const native = lowerClassDataDescriptor(lowerer, call, member, target);
      if (native) return native;
    }
    if (target && member === "getOwnPropertyDescriptor" && isDynTypedRefType(target.type)) {
      const descriptor = lowerClassDescriptorRead(lowerer, call, target);
      if (descriptor) return descriptor;
      target = lowerer.coerceToExpected(target, DYN);
    }
    if (!target) return null;
    const keyNode = call.arguments.nodes[1]!;
    const boxedTarget = defineReceiverAsDyn(
      lowerer,
      targetNode,
      target,
      [ts.isStringLiteral(keyNode) ? { name: keyNode.text } : { expression: keyNode }],
      member === "getOwnPropertyDescriptor",
      true,
    );
    if (!boxedTarget) return null;
    target = boxedTarget;
    const key = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
    if (key.type.kind !== "dyn") return null;
    if (member === "getOwnPropertyDescriptor") {
      return {
        kind: "libCall",
        fn: "dyn.getOwnPropertyDescriptor",
        args: [target, key],
        type: DYN,
        loc: locOf(call),
      };
    }
    const descriptor = lowerer.lowerExprExpecting(call.arguments.nodes[2]!, DYN);
    if (descriptor.type.kind !== "dyn") return null;
    return {
      kind: "libCall",
      // A descriptor built by an expression may be an array, a function or an
      // object with inherited fields, which only the any-object entry point
      // reads; a plain object literal keeps the plain-object reader.
      fn: isPlainObjectLiteral(descriptor) ? "dyn.defineProperty" : "dyn.definePropertyShapes",
      args: [target, key, descriptor],
      type: DYN,
      loc: locOf(call),
    };
  }
  // Object.defineProperties: the runtime reads and converts every descriptor
  // of the map, then defines each key on the target through the function
  // Object.defineProperty uses (scr_dyn_define_props). The result is the
  // target, like JS. Typed targets keep the fence: static shapes have no
  // property table to extend.
  if (
    member === "defineProperties" &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some((a) => ts.isSpreadElement(a))
  ) {
    // A standard-library prototype value as the target is a write through it,
    // exactly like the defineProperty form above: a typed Date never observes
    // a definition made on the dynamic prototype object.
    fenceDatePrototypeWriteCall(lowerer, call.arguments.nodes[0]!);
    const prototype = lowerClassPrototypeDescriptors(lowerer, call, member);
    if (prototype) return prototype;
    // The receiver is Object.defineProperty's: the same values take a
    // definition, and the runtime defines each key through the function
    // Object.defineProperty uses.
    let target = lowerDefineReceiver(lowerer, call.arguments.nodes[0]!);
    if (target) {
      const native =
        lowerClassDataDescriptor(lowerer, call, member, target) ??
        lowerClassDescriptorMap(lowerer, call, target);
      if (native) return native;
      target = defineReceiverAsDyn(
        lowerer,
        call.arguments.nodes[0]!,
        target,
        descriptorMapKeys(call.arguments.nodes[1]!),
        false,
        false,
      );
    }
    if (target?.type.kind === "dyn") {
      const descs = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
      if (descs.type.kind === "dyn") {
        return {
          kind: "libCall",
          // As for Object.create above: a descriptor map built by an
          // expression, or a literal map with a descriptor built by one, takes
          // the any-object entry point.
          fn: isPlainDescriptorMap(descs, (id) => lowerer.shapes.get(id))
            ? "dyn.defineProps"
            : "dyn.definePropsShapes",
          args: [target, descs],
          type: DYN,
          loc: locOf(call),
        };
      }
    }
    return null;
  }
  if (
    ["preventExtensions", "isExtensible", "seal", "isSealed"].includes(member) &&
    call.arguments.nodes.length === 1 &&
    !ts.isSpreadElement(call.arguments.nodes[0]!)
  ) {
    const value = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (
      value.type.kind === "string" ||
      value.type.kind === "f64" ||
      value.type.kind === "bool" ||
      value.type.kind === "symbol" ||
      isUnitType(value.type)
    ) {
      if (member === "preventExtensions" || member === "seal") return value;
      const loc = locOf(call);
      const answer: IrExpr = { kind: "boolLit", value: member !== "isExtensible", type: BOOL, loc };
      return isSafeToDiscard(value)
        ? answer
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: value, loc: value.loc }],
            result: answer,
            type: BOOL,
            loc,
          };
    }
    const fnIntegrity = functionIntegrity(
      lowerer,
      member,
      value,
      call.arguments.nodes[0]!,
      locOf(call),
    );
    if (fnIntegrity) return fnIntegrity;
    // A typed handle in a program that adds properties to handles: the
    // table holds the integrity state, so the checked-dynamic entries
    // answer (scr_dyn_handle_props.c). The queries are the hook-carrying
    // entries; with the table installed they answer from it.
    {
      const boxed = boxedHandleReceiver(lowerer, value);
      if (boxed) {
        const operation = {
          preventExtensions: "dyn.preventExtensions",
          isExtensible: "dyn.isExtensibleQuery",
          seal: "dyn.seal",
          isSealed: "dyn.isSealedQuery",
        } as const;
        const query = member.startsWith("is");
        return {
          kind: "libCall",
          fn: operation[member as keyof typeof operation],
          args: [boxed],
          type: query ? BOOL : DYN,
          loc: locOf(call),
        };
      }
    }
    // A Map or Set has no own properties: freeze, seal and preventExtensions
    // all only make it not extensible.
    if (value.type.kind === "map" || value.type.kind === "set") {
      if (member === "preventExtensions" || member === "seal")
        return lowerNativeFreeze(lowerer, "collection.preventExtensions", value, locOf(call));
      const extensible: IrExpr = {
        kind: "libCall",
        fn: "collection.isExtensible",
        args: [value],
        type: BOOL,
        loc: locOf(call),
      };
      return member === "isExtensible"
        ? extensible
        : { kind: "unary", op: "!", operand: extensible, type: BOOL, loc: locOf(call) };
    }
    // A byte view carries its integrity state on itself and boxes by
    // reference, so the checked-dynamic operations model these exactly.
    if (value.type.kind === "bytes" && isJsSourceFile(ts.getSourceFileOfNode(call))) {
      const operation = {
        preventExtensions: "dyn.preventExtensions",
        isExtensible: "dyn.isExtensible",
        seal: "dyn.seal",
        isSealed: "dyn.isSealed",
      } as const;
      return lowerBytesIntegrity(
        lowerer,
        operation[member as keyof typeof operation],
        value,
        locOf(call),
      );
    }
    if (value.type.kind === "record" && member.startsWith("is")) {
      // A record's integrity state is its frozen bit: a frozen record is
      // neither extensible nor sealable further.
      const loc = locOf(call);
      const frozen: IrExpr = {
        kind: "libCall",
        fn: "record.isFrozen",
        args: [value],
        type: BOOL,
        loc,
      };
      return member === "isExtensible"
        ? { kind: "unary", op: "!", operand: frozen, type: BOOL, loc }
        : frozen;
    }
    if (member === "preventExtensions" || member === "seal") {
      const integrity = lowerClassIntegrity(lowerer, call, member, value);
      if (integrity) return integrity;
    } else if (isDynTypedRefType(value.type)) {
      // The instance's checked view carries its integrity state.
      return {
        kind: "libCall",
        fn: member === "isSealed" ? "dyn.isSealed" : "dyn.isExtensible",
        args: [lowerer.coerceToExpected(value, DYN)],
        type: BOOL,
        loc: locOf(call),
      };
    }
    if (
      value.type.kind === "dyn" ||
      (value.type.kind === "union" && lowerer.dynConvertible(value.type))
    ) {
      // The kind is only known at runtime: the queries refuse a native
      // handle or a promise, whose integrity state scriptc does not track
      // (Object.preventExtensions and Object.seal do not change it, so any
      // answer would be invented). The static arms above keep the plain
      // queries for the kinds whose state is modeled.
      const boxed = value.type.kind === "dyn" ? value : lowerer.coerceToExpected(value, DYN);
      const operation = {
        preventExtensions: "dyn.preventExtensions",
        isExtensible: "dyn.isExtensibleQuery",
        seal: "dyn.seal",
        isSealed: "dyn.isSealedQuery",
      } as const;
      const fn = operation[member as keyof typeof operation];
      if (!member.startsWith("is")) noteUntypedIntegrity(lowerer, call.arguments.nodes[0]!);
      return {
        kind: "libCall",
        fn,
        args: [boxed],
        type: member.startsWith("is") ? BOOL : DYN,
        loc: locOf(call),
      };
    }
  }
  // Object.freeze: on a FRESH literal (object or array) the result IS
  // the argument — no alias exists, so the frozen bit is unobservable
  // (writes through the Readonly<T> result are compile errors, and no
  // other reference can write). Primitives pass through per ES2015.
  // Aliased records get the frozen bit of their rc word (frozen-records.ts);
  // other aliased objects keep a fence: a later write through the original
  // reference would need a runtime frozen bit (strict mode throws).
  if (member === "isFrozen" && call.arguments.nodes.length === 1) {
    const argNode = call.arguments.nodes[0]!;
    const probed = tryLowerExpression(lowerer, argNode);
    // A typed handle in a program that adds properties to handles: the
    // table holds the integrity state (scr_dyn_handle_props.c).
    {
      const boxed = boxedHandleReceiver(lowerer, probed);
      if (boxed)
        return { kind: "libCall", fn: "dyn.isFrozen", args: [boxed], type: BOOL, loc: locOf(call) };
    }
    const probedKind = probed?.type.kind;
    if (
      probedKind === "record" ||
      probedKind === "array" ||
      probedKind === "map" ||
      probedKind === "set"
    ) {
      const native = lowerer.lowerExpr(argNode);
      const loc = locOf(call);
      if (native.type.kind === "record" || native.type.kind === "array")
        return {
          kind: "libCall",
          fn: native.type.kind === "record" ? "record.isFrozen" : "array.isFrozen",
          args: [native],
          type: BOOL,
          loc,
        };
      if (native.type.kind === "map" || native.type.kind === "set")
        return {
          kind: "unary",
          op: "!",
          operand: {
            kind: "libCall",
            fn: "collection.isExtensible",
            args: [native],
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        };
    }
    if (probedKind === "bytes" && isJsSourceFile(ts.getSourceFileOfNode(call)))
      return lowerBytesIntegrity(lowerer, "dyn.isFrozen", lowerer.lowerExpr(argNode), locOf(call));
    const value = lowerer.lowerExprExpecting(argNode, DYN);
    return { kind: "libCall", fn: "dyn.isFrozen", args: [value], type: BOOL, loc: locOf(call) };
  }
  if (member === "freeze") {
    if (call.arguments.nodes.length !== 1 || ts.isSpreadElement(call.arguments.nodes[0]!)) {
      lowerer.noLowering(`Object.freeze with ${call.arguments.nodes.length} arguments`, call);
    }
    const argNode = call.arguments.nodes[0]!;
    let inner: ts.Expression = argNode;
    while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner))
      inner = inner.expression;
    const value =
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      (ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner))
        ? lowerer.lowerExprExpecting(argNode, DYN)
        : lowerer.lowerExpr(argNode);
    if (value.type.kind === "dyn") {
      noteUntypedIntegrity(lowerer, argNode);
      return { kind: "libCall", fn: "dyn.freeze", args: [value], type: DYN, loc: locOf(call) };
    }
    // A typed handle in a program that adds properties to handles freezes
    // its own property table (scr_dyn_handle_props.c).
    {
      const boxed = boxedHandleReceiver(lowerer, value);
      if (boxed)
        return { kind: "libCall", fn: "dyn.freeze", args: [boxed], type: DYN, loc: locOf(call) };
    }
    if (ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner)) {
      // A fresh literal can still reach untyped code, which observes and
      // must honor its frozen state: records and arrays keep the bit.
      if (freezableRecordType(lowerer, value.type))
        return lowerNativeFreeze(lowerer, "record.freeze", value, locOf(call));
      if (value.type.kind === "array")
        return lowerNativeFreeze(lowerer, "array.freeze", value, locOf(call));
      return value;
    }
    if (
      value.type.kind === "string" ||
      value.type.kind === "f64" ||
      value.type.kind === "bool" ||
      value.type.kind === "symbol" ||
      value.type.kind === "bigint" ||
      isUnitType(value.type)
    ) {
      return value; // ES2015: freeze of a primitive is the primitive
    }
    if (
      value.type.kind === "union" &&
      lowerer.unions
        .get(value.type.unionId)
        ?.arms.every(
          (arm) =>
            isUnitType(arm) ||
            arm.kind === "f64" ||
            arm.kind === "bigint" ||
            arm.kind === "bool" ||
            arm.kind === "string" ||
            arm.kind === "symbol",
        )
    )
      return value;
    const fnIntegrity = functionIntegrity(lowerer, "freeze", value, argNode, locOf(call));
    if (fnIntegrity) return fnIntegrity;
    const integrity = lowerClassIntegrity(lowerer, call, "freeze", value);
    if (integrity) return integrity;
    if (freezableRecordType(lowerer, value.type))
      return lowerNativeFreeze(lowerer, "record.freeze", value, locOf(call));
    if (value.type.kind === "array")
      return lowerNativeFreeze(lowerer, "array.freeze", value, locOf(call));
    if (value.type.kind === "map" || value.type.kind === "set")
      return lowerNativeFreeze(lowerer, "collection.preventExtensions", value, locOf(call));
    if (value.type.kind === "bytes" && isJsSourceFile(ts.getSourceFileOfNode(call)))
      return lowerBytesIntegrity(lowerer, "dyn.freeze", value, locOf(call));
    lowerer.noLowering(
      "Object.freeze of a possibly-aliased value",
      call,
      "freeze of a FRESH object/array literal (and of primitives) compiles — frozen-ness is unobservable there; an aliased target's later writes would need the runtime frozen bit",
    );
  }
  // `Object.hasOwn(r, k)` over a RECORD receiver: a record's own-key set
  // is its declared field list, so membership is a compare chain against
  // the field names (interned per shape). Optional fields answer by
  // their runtime presence: an omitted or deleted optional field is NOT
  // own, while an explicit `k: undefined` is, exactly Node's keys. Tuple
  // and accessor-carrying shapes keep the SC2020 fence. Index-signature
  // records additionally probe the overflow map; non-record receivers
  // do too.
  if (
    member === "hasOwn" &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some((a) => ts.isSpreadElement(a))
  ) {
    const recvNode = call.arguments.nodes[0]!;
    const keyNode = call.arguments.nodes[1]!;
    const probed = tryLowerExpression(lowerer, recvNode);
    // A certificate has no own properties at all: Node keeps every field,
    // getter and method on the prototype, so Object.hasOwn answers false
    // for every key (symbols included). Both arguments still evaluate; a
    // key whose ToPropertyKey could run the program's own code (an object
    // key) keeps the general path below.
    if (probed && isX509Type(lowerer, probed.type) && primitiveKey(lowerer, keyNode)) {
      const loc = locOf(call);
      const stmts: IrStmt[] = [];
      const receiver = lowerer.lowerExpr(recvNode);
      if (!isSafeToDiscard(receiver)) stmts.push({ kind: "exprStmt", expr: receiver, loc });
      const keyExpr = lowerer.lowerExpr(keyNode);
      if (!isSafeToDiscard(keyExpr)) stmts.push({ kind: "exprStmt", expr: keyExpr, loc });
      const answer: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
      return stmts.length === 0
        ? answer
        : { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
    }
    const arrayKey = probed?.type.kind === "array" ? lowerer.lowerExpr(keyNode) : null;
    if (probed?.type.kind === "array" && arrayKey?.type.kind === "f64") {
      // Numeric own keys use the array's slot/property presence directly.
      // Unlike `in`, this never includes inherited properties. arrayHas
      // evaluates and keeps the receiver alive before evaluating the key.
      return {
        kind: "arrayHas",
        arr: probed,
        index: arrayKey,
        type: BOOL,
        loc: locOf(call),
      };
    }
    const constructor =
      probed?.type.kind === "classval" ? lowerer.classes.get(probed.type.className) : undefined;
    // A CHECKED-DYNAMIC receiver (the JS file-scope object-literal
    // identity story): the runtime dyn probe — OBJ member presence, ARR
    // index bounds, Node's ToObject TypeError on nullish.
    if (
      probed?.type.kind === "dyn" ||
      (probed && isDynTypedRefType(probed.type)) ||
      (probed?.type.kind === "object" && lowerer.errorHierarchyClassOf(probed.type.className)) ||
      (probed && constructor && (constructor.callableBase || hasRuntimeStatics(constructor))) ||
      (probed?.type.kind === "func" && lowerer.dynConvertible(probed.type)) ||
      // null, undefined and unions of untyped JavaScript values: the same
      // probe, whose ToObject throws Node's TypeError on nullish.
      (probed &&
        (isUnitType(probed.type) || probed.type.kind === "union") &&
        lowerer.dynConvertible(probed.type))
    ) {
      const loc = locOf(call);
      const receiver = lowerer.coerceToExpected(probed, DYN);
      const rawKey = arrayKey ?? lowerer.lowerExpr(keyNode);
      if (
        rawKey.type.kind === "dyn" ||
        rawKey.type.kind === "symbol" ||
        (rawKey.type.kind === "union" && lowerer.dynConvertible(rawKey.type))
      )
        return {
          kind: "libCall",
          fn: "dyn.hasOwnComputed",
          args: [receiver, lowerer.coerceToExpected(rawKey, DYN)],
          type: BOOL,
          loc,
        };
      const key = ownPropertyKey(lowerer, rawKey);
      if (!key) return null;
      return { kind: "libCall", fn: "dyn.hasOwn", args: [receiver, key], type: BOOL, loc };
    }
    if (probed?.type.kind !== "record") return null;
    const shape = lowerer.shapes.get(probed.type.shapeId);
    if (!shape || shape.tuple || shapeHasAccessorSlots(shape)) return null;
    const loc = locOf(call);
    const receiver = lowerer.lowerExpr(recvNode);
    if (receiver.type.kind !== "record") return null; // probe/lower drift: keep the fence
    const key = ownPropertyKey(lowerer, lowerer.lowerExpr(keyNode));
    if (!key) return null;
    const helper = recordHasOwnHelper(lowerer, receiver.type.shapeId, loc);
    return { kind: "call", callee: helper, args: [receiver, key], type: BOOL, loc };
  }
  // Object.getOwnPropertyNames over a fixed record: every own property a
  // scriptc record carries is an enumerable declared field (or an index
  // signature's overflow), so the answer is exactly Object.keys' walk —
  // same construction, same interned helper. Tuples keep the fence (an
  // array's own names include "length" and its indices), and so do
  // accessor-carrying shapes (the walk cannot list accessor names).
  if (member === "getOwnPropertyNames") {
    if (call.arguments.nodes.length !== 1 || ts.isSpreadElement(call.arguments.nodes[0]!))
      return null;
    const node = call.arguments.nodes[0]!;
    let recordT = lowerer.mapTypeOf(lowerer.typeOf(node));
    const represented = tryLowerExpression(lowerer, node);
    if (represented?.type.kind === "record") recordT = represented.type;
    if (recordT?.kind !== "record") return null; // arrays, Maps, classes → the fence
    const shape = lowerer.shapes.get(recordT.shapeId);
    if (!shape || shape.tuple) return null; // tuple → the fence
    fencePerfEntryKeyWalk(lowerer, recordT, call, "Object.getOwnPropertyNames");
    if (isX509Type(lowerer, recordT)) {
      const x509 = lowerX509OwnKeyWalk(
        lowerer,
        lowerer.lowerExpr(node),
        "getOwnPropertyNames",
        call.arguments.nodes.slice(1),
        call,
        locOf(call),
      );
      if (x509) return x509;
      fenceX509KeyWalk(lowerer, recordT, call, "Object.getOwnPropertyNames");
    }
    if (shapeHasAccessorSlots(shape)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "Object.getOwnPropertyNames over a shape carrying get/set accessor properties (Node lists the accessor names — the static key walk cannot; read the properties explicitly)",
      );
    }
    if (shape.indexValue) {
      return lowerObjectIterOverIndexShape(lowerer, call, "keys", recordT, shape);
    }
    const loc = locOf(call);
    const enumerated = objectEnumerationReceiver(lowerer, lowerer.lowerExpr(node), recordT, loc);
    const answer = (receiver: IrExpr): IrExpr =>
      recordKeysArrayCall(lowerer, receiver, recordT, shape, loc);
    // A record that kept undeclared properties of its checked source
    // answers from its live checked view (the array checks back into
    // string[]).
    return recordMayKeepSource(lowerer, recordT)
      ? throughRecordSource(lowerer, enumerated, loc, answer, (view, type) => ({
          kind: "dynCheck",
          value: {
            kind: "libCall",
            fn: "dyn.getOwnPropertyNames",
            args: [view],
            type: DYN,
            loc,
          },
          type,
          loc,
        }))
      : answer(enumerated);
  }
  if (member !== "keys" && member !== "values" && member !== "entries") return null;
  if (call.arguments.nodes.length !== 1 || ts.isSpreadElement(call.arguments.nodes[0]!))
    return null;
  const argNode = call.arguments.nodes[0]!;
  // util.types and node:util/types list Node's pinned key census
  // (UTIL_TYPES_KEYS): the object's own keys in Node's order, or the module
  // namespace's export names sorted with "default". values/entries would
  // include members that do not compile yet.
  const probedModule = tryLowerExpression(lowerer, argNode);
  const namespaceShape = lowerer.builtinNamespaceShapeOf(argNode);
  if (
    namespaceShape?.module === "util/types" ||
    (probedModule?.type.kind === "moduleNs" && probedModule.type.moduleId === "builtin:util/types")
  ) {
    if (member !== "keys") {
      lowerer.noLowering(
        `Object.${member} over util.types`,
        call,
        "call the util.types predicates by name",
      );
    }
    // The two shapes list the same names in the same order except for the
    // "default" entry an ES module namespace adds; a value whose shape the
    // type system does not fix cannot be answered either way.
    const flavor = namespaceShape?.flavor ?? "unknown";
    if (flavor === "unknown") {
      lowerer.noLowering(
        "Object.keys over a util.types namespace whose runtime shape is not known statically",
        call,
        "reflect on the namespace where it is bound (a namespace import, a require call or process.getBuiltinModule)",
      );
    }
    const names = flavor === "esm" ? [...UTIL_TYPES_KEYS, "default"].sort() : UTIL_TYPES_KEYS;
    const loc = locOf(call);
    return reflectOverNamespaceExpr(
      lowerer,
      argNode,
      {
        kind: "arrayLit",
        elems: names.map((name) => ({ kind: "strLit", value: name, type: STRING, loc })),
        type: arrayOf(STRING),
        loc,
      },
      loc,
    );
  }
  // A builtin module namespace (`Object.keys(zlib)` — also a callable
  // module such as node:events, whose type maps to its exported function
  // rather than to a module namespace): Node's member census answers, in
  // the flavor's order — the CommonJS exports object's insertion order, or
  // an ESM namespace's export names sorted with "default". A namespace
  // whose shape the type system does not fix (a parameter, an untraced
  // call result) has no answer here.
  if (namespaceShape !== null) {
    if (namespaceShape.flavor === "unknown") {
      lowerer.noLowering(
        "Object.keys over a builtin module namespace whose runtime shape is not known statically",
        call,
        "reflect on the namespace where it is bound (a namespace import, a require call or process.getBuiltinModule)",
      );
    }
    const names = builtinModuleKeys(namespaceShape.module, namespaceShape.flavor);
    // A namespace the census does not answer for (its members come from the
    // platform) has no static key list, so the arms below answer from the
    // namespace value's own keyed surface.
    if (names !== null) {
      if (member !== "keys") {
        lowerer.noLowering(
          `Object.${member} over a builtin module namespace`,
          call,
          "access the builtin's named exports directly",
        );
      }
      const loc = locOf(call);
      return reflectOverNamespaceExpr(
        lowerer,
        argNode,
        {
          kind: "arrayLit",
          elems: names.map((name) => ({ kind: "strLit", value: name, type: STRING, loc })),
          type: arrayOf(STRING),
          loc,
        },
        loc,
      );
    }
  }
  // A compiled PROGRAM module namespace is a nominal token whose members
  // remain live bindings, but its enumerable key set is static and Node
  // sorts it in code-unit order. Materialize exactly those value-export
  // names for Object.keys; values/entries would need a heterogeneous live
  // view and stay explicitly fenced.
  {
    const probed = tryLowerExpression(lowerer, argNode);
    if (probed?.type.kind === "moduleNs") {
      if (member !== "keys") {
        lowerer.noLowering(
          `Object.${member} over a module namespace`,
          call,
          "read the named exports directly (module namespace values are live and may have heterogeneous representations)",
        );
      }
      const source = lowerer.sourceFileOfModuleNamespace(probed.type);
      if (source === null) {
        lowerer.noLowering(
          "Object.keys over a builtin module namespace",
          call,
          "access the builtin's named exports directly",
        );
      }
      const moduleSymbol = source ? lowerer.checker.getSymbolAtLocation(source) : undefined;
      const runtimeNames = source === null ? new Set<string>() : lowerer.runtimeExportNames(source);
      const names: string[] = [];
      // The resolved export set, so an `export * from` re-export lists the
      // names it forwards — the same set the namespace object carries. A
      // name a type-only export declaration forwards has no runtime
      // binding, so the runtime export names decide that part of the set.
      for (const symbol of moduleSymbol ? lowerer.checker.getExportsOfModule(moduleSymbol) : []) {
        // Internal names (`__export`) start with `__`; an exported name that
        // does is keyed with an extra `_` (escapedSymbolName), so the escaped
        // name is what tells the two apart. The name pushed is the export's
        // own spelling, without that extra `_`.
        const key = String(symbol.escapedName);
        if ((key.startsWith("__") && !key.startsWith("___")) || key === "export=") continue;
        const name = ts.symbolName(symbol);
        if (!runtimeNames.has(name)) continue;
        const target =
          symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
        if (target.flags & ts.SymbolFlags.Value) names.push(name);
      }
      names.sort();
      const loc = locOf(call);
      const result: IrExpr = {
        kind: "arrayLit",
        elems: names.map((name) => ({ kind: "strLit", value: name, type: STRING, loc })),
        type: arrayOf(STRING),
        loc,
      };
      const receiver = lowerer.lowerExpr(argNode);
      return isSafeToDiscard(receiver)
        ? result
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: receiver, loc }],
            result,
            type: result.type,
            loc,
          };
    }
  }
  // An open spread value whose pairs or values go straight to bindings
  // that take them as they are (open-enumerations.ts).
  if (member !== "keys") {
    const open = lowerOpenEnumeration(lowerer, call);
    if (open !== null) return open;
  }
  // A CHECKED-DYNAMIC argument — the checker may still spell a record
  // type (the JS file-scope object-literal identity story stores the
  // dyn object), so the LOWERED value's kind is the dispatch: the
  // runtime walks the dyn node's own keys (integer-like keys first,
  // JS's own-key order) and answers a dyn array.
  {
    const probed = tryLowerExpression(lowerer, argNode);
    const isDyn = probed?.type.kind === "dyn";
    // Unit-typed arguments (Object.keys(null)) ride the same runtime
    // walk: it throws Node's catchable TypeError.
    const isFunction = probed?.type.kind === "func" && lowerer.dynConvertible(probed.type);
    const isPrimitive =
      probed !== null &&
      probed !== undefined &&
      (isUnitType(probed.type) ||
        probed.type.kind === "string" ||
        probed.type.kind === "f64" ||
        probed.type.kind === "bool");
    const isJsUnion =
      probed?.type.kind === "union" &&
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      lowerer.dynConvertible(probed.type);
    // An array walks its live view: the present indices, then its numeric
    // and named properties.
    const isArray = probed?.type.kind === "array" && lowerer.dynConvertible(probed.type);
    // A typed handle in a program that adds properties to handles reads its
    // own property table through the checked-dynamic walk.
    const isHandle = probed ? boxedHandleReceiver(lowerer, probed) : null;
    if (
      isDyn ||
      isPrimitive ||
      isFunction ||
      isJsUnion ||
      isArray ||
      isHandle !== null ||
      (probed && isDynTypedRefType(probed.type))
    ) {
      const fn =
        member === "keys"
          ? "dyn.objKeys"
          : member === "values"
            ? "dyn.objValues"
            : "dyn.objEntries";
      // The global object's enumerable own properties are the keys a for-in
      // over it visits (it inherits none that enumerate): Node's enumerable
      // globals in Node's order, then the properties the program wrote. Its
      // own key walk would answer only what the handle models.
      const globalKeys = member === "keys" && isGlobalObjectRead(lowerer, argNode);
      let v: IrExpr =
        isHandle ??
        (globalKeys
          ? { kind: "libCall", fn: "global.forInObject", args: [], type: DYN, loc: locOf(call) }
          : lowerer.lowerExpr(argNode));
      if (v.type.kind !== "dyn")
        v = {
          kind: "dynFrom",
          value: v,
          ...(isArray ? { liveRef: true as const } : {}),
          type: DYN,
          loc: locOf(call),
        };
      // In TypeScript the keys come back as a native string[] and the
      // entries as a native [string, any][]: the checker keeps every later
      // write to the arrays well typed. JavaScript may store anything into
      // them, so it keeps the checked-dynamic arrays.
      const resultT =
        member !== "values" && !isJsSourceFile(ts.getSourceFileOfNode(call))
          ? lowerer.mapTypeOf(lowerer.typeOf(call))
          : null;
      if (member === "keys" && resultT?.kind === "array" && resultT.elem.kind === "string")
        return {
          kind: "libCall",
          fn: "dyn.objKeyStrings",
          args: [v],
          type: resultT,
          loc: locOf(call),
        };
      if (member === "entries" && resultT && isDynEntryPairsType(lowerer, resultT))
        return {
          kind: "libCall",
          fn: "dyn.objEntryPairs",
          args: [v],
          type: resultT,
          loc: locOf(call),
        };
      // Values are `any[]`, which is the checked-dynamic array. When the
      // program only iterates or indexes the result, or passes it to a
      // read-only array method, a native vector of the checked values skips
      // building that array and, for for-of, the iterator protocol.
      if (
        member === "values" &&
        !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
        consumesValueList(call)
      )
        return {
          kind: "libCall",
          fn: "dyn.objValueList",
          args: [v],
          type: arrayOf(DYN),
          loc: locOf(call),
        };
      return { kind: "libCall", fn, args: [v], type: DYN, loc: locOf(call) };
    }
  }
  let argIr = lowerer.mapTypeOf(lowerer.typeOf(argNode));
  // Inferred records can carry runtime-optional index values that the
  // checker omits (named regex captures). Enumerate the represented shape.
  const represented = tryLowerExpression(lowerer, argNode);
  if (represented?.type.kind === "record") argIr = represented.type;
  // A UNION of records (the `cond ? recA : recB` shape): every arm is
  // enumerated by its own fixed shape, dispatched on the value's runtime
  // tag — Node reads whichever record the value is. The checker's call
  // type is ONE entries/values array type, so the arms' answers unify.
  if (argIr?.kind === "union") {
    return lowerObjectEnumerationOverRecordUnion(lowerer, call, member, locOf(call));
  }
  // An enum that has no object (enum-object-layout.ts): its own fence names
  // the reason, where the builtin's would name `Object.${member}`.
  if (argIr === null) {
    const argType = lowerer.typeOf(argNode);
    const argSymbol = argType.getSymbol();
    if (argSymbol !== undefined && (argSymbol.flags & ts.SymbolFlags.Enum) !== 0)
      lowerer.badType(argNode, argType);
  }
  if (argIr?.kind !== "record") return null; // Maps, classes, arrays → the SC2020 fence
  // A cast can hide the value's real representation
  // (`meta.files as unknown as Record<string, string>` when files is a
  // Map). Node enumerates the value the cast did not change, and a Map or
  // Set has no own enumerable properties, so the walk answers an empty
  // array of the checker's result type. Any other mis-cast value keeps the
  // caller's fence rather than reaching the record helper, whose argument
  // would violate the helper's record slot.
  if (represented !== null && represented.type.kind !== "record") {
    const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (
      (represented.type.kind === "map" || represented.type.kind === "set") &&
      resultT?.kind === "array"
    ) {
      const receiver = lowerer.lowerExpr(argNode);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(call) }],
        result: { kind: "arrayLit", elems: [], type: resultT, loc: locOf(call) },
        type: resultT,
        loc: locOf(call),
      };
    }
    // A union of this record and a unit is the indexed read's lowering under
    // noUncheckedIndexedAccess (the checker's own type drops the undefined
    // the storage holds). objectEnumerationReceiver throws for the unit arm
    // and enumerates the record arm, so keep the lowering this call had.
    const arms =
      represented.type.kind === "union"
        ? lowerer.unions.get(represented.type.unionId)?.arms
        : undefined;
    if (arms === undefined || !arms.every((arm) => isUnitType(arm) || typeEquals(arm, argIr)))
      return null;
  }
  const shape = lowerer.shapes.get(argIr.shapeId);
  if (!shape || shape.tuple) return null; // tuple → the fence
  // Accessor-carrying shapes: Node's answer includes the accessor NAMES
  // (own enumerable properties) and — for values/entries — the getter
  // RESULTS, invoked in key order. The static field walk models neither
  // (accessor slots live outside declaredOrder), so the surface fences.
  fencePerfEntryKeyWalk(lowerer, argIr, call, `Object.${member}`);
  if (isX509Type(lowerer, argIr)) {
    const x509 = lowerX509OwnKeyWalk(
      lowerer,
      lowerer.lowerExpr(argNode),
      member,
      call.arguments.nodes.slice(1),
      call,
      locOf(call),
    );
    if (x509) return x509;
    fenceX509KeyWalk(lowerer, argIr, call, `Object.${member}`);
  }
  if (shapeHasAccessorSlots(shape)) {
    lowerer.unsupported(
      "SC1090",
      call,
      `Object.${member} over a shape carrying get/set accessor properties (Node lists the accessor names${member === "keys" ? "" : " and invokes the getters"} — the static key walk cannot; read the properties explicitly)`,
    );
  }
  // unknown[] uses the checked-dynamic array representation. Enumerate
  // a live view of the record so values retain their identities and the

  const enumerationType = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (
    (member === "values" || member === "entries") &&
    (enumerationType?.kind === "dyn" ||
      (enumerationType === null && isJsSourceFile(ts.getSourceFileOfNode(call))))
  ) {
    let receiver = lowerer.coerceToExpected(lowerer.lowerExpr(argNode), DYN);
    if (receiver.type.kind !== "dyn") lowerer.badType(argNode, lowerer.typeOf(argNode));
    if (receiver.kind === "dynFrom" && receiver.value.type.kind === "record")
      receiver = { ...receiver, liveRef: true };
    // The same native list as over a checked-dynamic operand above.
    if (
      member === "values" &&
      !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      consumesValueList(call)
    )
      return {
        kind: "libCall",
        fn: "dyn.objValueList",
        args: [receiver],
        type: arrayOf(DYN),
        loc: locOf(call),
      };
    return {
      kind: "libCall",
      fn: member === "values" ? "dyn.objValues" : "dyn.objEntries",
      args: [receiver],
      type: DYN,
      loc: locOf(call),
    };
  }
  if (shape.indexValue) {
    // Index-signature (overflow-carrying) shapes: the runtime walk —
    // declared fields first, then the overflow in JS own-key order
    // (lowerObjectIterOverIndexShape in indexed-objects).
    return lowerObjectIterOverIndexShape(lowerer, call, member, argIr, shape);
  }
  const loc = locOf(call);
  const checkedT = lowerer.irTypeOf(call);
  if (checkedT.kind !== "array") lowerer.badType(call, lowerer.typeOf(call)); // defensive
  const resultT =
    member === "entries" && consumesEntryPairs(call)
      ? runtimeOptionalEntriesType(lowerer, argIr, checkedT)
      : checkedT;
  const enumerated = objectEnumerationReceiver(lowerer, lowerer.lowerExpr(argNode), argIr, loc);
  return lowerObjectEnumerationOverRecord(
    lowerer,
    call,
    member,
    argIr,
    shape,
    enumerated,
    resultT,
    loc,
  );
}

/** Object.keys/values/entries over a UNION of records: per-arm dispatch.
 * The value is bound to one hidden local, then each arm's own static walk
 * reads it under the arm's runtime tag (`unionNarrow`); the arms' answers
 * are ternaries over the tag (the first arm is the fallthrough). The result
 * type is the checker's call type, shared by every arm. Null when an arm
 * is not a fixed record shape or a unit (the caller's fence then applies).
 *
 * The checker's type for an indexed read under noUncheckedIndexedAccess
 * drops the undefined the storage can hold, so the local takes the lowered
 * value's union, not the checker's call-site union. Its unit arms are
 * exactly the receivers Node refuses ("Cannot convert undefined or null to
 * object") and throw before the per-arm dispatch. */
function lowerObjectEnumerationOverRecordUnion(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: "keys" | "values" | "entries",
  loc: SrcLoc,
): IrExpr | null {
  const receiver = lowerer.lowerExpr(call.arguments.nodes[0]!);
  if (receiver.type.kind !== "union") return null;
  const source = receiver.type;
  const arms = lowerer.unions.get(source.unionId)?.arms ?? [];
  if (arms.length === 0) return null;
  const records: { tag: number; arm: IrType & { kind: "record" }; shape: IrRecordShape }[] = [];
  const units: number[] = [];
  for (let tag = 0; tag < arms.length; tag++) {
    const arm = arms[tag]!;
    if (isUnitType(arm)) {
      units.push(tag);
      continue;
    }
    if (arm.kind !== "record") return null;
    const shape = lowerer.shapes.get(arm.shapeId);
    if (!shape || shape.tuple) return null;
    records.push({ tag, arm, shape });
  }
  if (records.length === 0) return null;
  const checkedT = lowerer.irTypeOf(call);
  if (checkedT.kind !== "array") lowerer.badType(call, lowerer.typeOf(call)); // defensive
  const resultT = checkedT;
  const local = lowerer.declareHiddenLocal("%objUnion", source);
  const ref = (): IrExpr => ({ kind: "varRef", localId: local.id, type: source, loc });
  const isTag = (tag: number): IrExpr => ({
    kind: "unionIsTag",
    unionId: source.unionId,
    tag,
    negated: false,
    value: ref(),
    type: BOOL,
    loc,
  });
  let answer: IrExpr | null = null;
  for (const { tag, arm, shape } of records) {
    // The per-arm fences the record path applies to a single receiver.
    fencePerfEntryKeyWalk(lowerer, arm, call, `Object.${member}`);
    fenceX509KeyWalk(lowerer, arm, call, `Object.${member}`);
    if (shapeHasAccessorSlots(shape)) {
      lowerer.unsupported(
        "SC1090",
        call,
        `Object.${member} over '${lowerer.fmt(arm)}' (a shape carrying get/set accessor properties — the static key walk cannot list them${member === "keys" ? "" : " or invoke the getters"}; read the properties explicitly)`,
      );
    }
    const armValue: IrExpr = {
      kind: "unionNarrow",
      unionId: source.unionId,
      tag,
      value: ref(),
      type: arm,
      loc,
    };
    const armAnswer = shape.indexValue
      ? objectIterOverIndexShape(lowerer, call, member, arm, shape, armValue, resultT, loc)
      : lowerObjectEnumerationOverRecord(lowerer, call, member, arm, shape, armValue, resultT, loc);
    answer =
      answer === null
        ? armAnswer
        : { kind: "ternary", cond: isTag(tag), then: armAnswer, else_: answer, type: resultT, loc };
  }
  for (const tag of units) {
    answer = {
      kind: "ternary",
      cond: isTag(tag),
      then: nodeThrowExpr(1, "", "Cannot convert undefined or null to object", resultT, loc),
      else_: answer!,
      type: resultT,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
    result: answer!,
    type: resultT,
    loc,
  };
}

/** The static enumeration of one FIXED record shape: the field walk helper
 * keyed by the shape and the checker's result type. `enumerated` is the
 * receiver to read (the argument itself, or a union arm's narrowed value),
 * already passed through objectEnumerationReceiver. */
function lowerObjectEnumerationOverRecord(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: "keys" | "values" | "entries",
  argIr: IrType & { kind: "record" },
  shape: IrRecordShape,
  enumerated: IrExpr,
  resultT: IrType & { kind: "array" },
  loc: SrcLoc,
): IrExpr {
  const recordT = argIr;
  const sourced = (staticAnswer: (record: IrExpr) => IrExpr): IrExpr =>
    recordMayKeepSource(lowerer, recordT)
      ? throughRecordSource(lowerer, enumerated, loc, staticAnswer, (view, type) =>
          member === "keys"
            ? { kind: "libCall", fn: "dyn.objKeyStrings", args: [view], type, loc }
            : {
                kind: "dynCheck",
                value: {
                  kind: "libCall",
                  fn: member === "values" ? "dyn.objValues" : "dyn.objEntries",
                  args: [view],
                  type: DYN,
                  loc,
                },
                type,
                loc,
              },
        )
      : staticAnswer(enumerated);
  if (member === "keys") {
    // The keys walk is shared with for-in (which iterates exactly the
    // keys Object.keys answers — one construction, one intern key).
    return sourced((receiver) => recordKeysArrayCall(lowerer, receiver, argIr, shape, loc));
  }

  // The result-element type each field's value flows into: string for
  // keys, the checker's value union for values, the [string, V] tuple's
  // "1" field for entries.
  let valueT: IrType | null = null;
  let tupleT: (IrType & { kind: "record" }) | null = null;
  if (member === "values") valueT = resultT.elem;
  if (member === "entries") {
    if (resultT.elem.kind !== "record") lowerer.badType(call, lowerer.typeOf(call));
    tupleT = resultT.elem;
    const tupleShape = lowerer.shapes.get(resultT.elem.shapeId);
    if (!tupleShape?.tuple || tupleShape.fields.length !== 2)
      lowerer.badType(call, lowerer.typeOf(call));
    valueT = tupleShape.fields.find((f) => f.name === "1")!.type;
  }

  lowerer.keyOrder.observe(argIr);
  const key = `obj.${member}:${argIr.shapeId}:${typeKey(resultT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%obj.${member}`, key);
    const recT = argIr;
    const ref: IrExpr = { kind: "varRef", localId: "r.0", type: recT, loc };
    const fn: IrFunction = {
      name: helper,
      params: [{ localId: "r.0", name: "r", type: recT }],
      returnType: resultT,
      locals: [
        { id: "r.0", name: "r", type: recT, mutable: true },
        { id: "out.0", name: "out", type: resultT, mutable: false },
      ],
      body: [],
      loc,
    };
    // The statement that pushes field `f` of the record `obj` (of shape
    // `shapeId`), or the reason its value cannot flow into the result.
    const fieldPush = (
      obj: IrExpr,
      shapeId: string,
      f: import("../../ir/ir.js").IrRecordShape["fields"][number],
      out: IrExpr,
    ): IrStmt | string => {
      const raw: IrExpr = {
        kind: "recordGet",
        obj,
        shapeId,
        field: f.name,
        type: f.type,
        loc,
      };
      // The pushed element per member; null when the field's value
      // cannot flow into the result element type.
      const elemOf = (value: IrExpr, vt: IrType): IrExpr | null => {
        if (!valueT) return null;
        if (typeEquals(vt, valueT)) return value;
        if (valueT.kind === "dyn" && lowerer.dynConvertible(vt))
          return lowerer.coerceToExpected(value, DYN);
        if (valueT.kind === "union" && vt.kind === "union") {
          // A field union that is a PROPER SUBSET of the element union
          // (`{ accent: number | string; scrollbarThumb: number | string
          // | undefined }` enumerates as `[string, number | string |
          // undefined][]`): every arm the field can hold is an arm of the
          // element union, so the box re-tags onto it — the same runtime
          // value under the element union's tag numbering.
          return lowerer.unionRetagMappable(vt.unionId, valueT.unionId)
            ? lowerer.coerceToExpected(value, valueT)
            : null;
        }
        if (valueT.kind === "union" && vt.kind !== "union") {
          const lift = lowerer.widthLiftPlan(vt, valueT);
          if (lift) return lowerer.applyWidthLift(lift, value, valueT, loc);
          const tag = lowerer.armTag(valueT.unionId, vt);
          if (tag >= 0) {
            return { kind: "unionWrap", unionId: valueT.unionId, tag, value, type: valueT, loc };
          }
        }
        return null;
      };
      // A field whose own type is a union (`ColorValue` = `string | number`)
      // flows into a result element union that may be wider: `Object.entries`
      // over a record with optional fields yields `string | number |
      // undefined` for every key. That is the same conversion an assignment
      // of the value to such a slot performs, so it re-tags at runtime
      // through the interned helper; an arm the destination cannot take
      // still refuses with the flat story.
      const retagInto = (from: IrType & { kind: "union" }): IrExpr | null => {
        if (!valueT || valueT.kind !== "union") return null;
        const helper = lowerer.unionRetagHelper(from.unionId, valueT.unionId, loc);
        return helper ? { kind: "call", callee: helper, args: [raw], type: valueT, loc } : null;
      };
      // Undefined-armed fields: the push is guarded by the field's
      // presence; a narrowed push re-tags the non-undefined arm.
      let guardUndefTag: number | null = null;
      let value: IrExpr = raw;
      let vt: IrType = f.type;
      if (f.type.kind === "union") {
        const undefTag = lowerer.armTag(f.type.unionId, UNDEFINED_T);
        if (undefTag >= 0) {
          guardUndefTag = undefTag;
          const arms = lowerer.unions.get(f.type.unionId)?.arms ?? [];
          const others = arms.filter((a): boolean => a.kind !== "undefinedT");
          if (valueT?.kind === "dyn" || typeEquals(f.type, valueT ?? f.type)) {
            // The field union IS the result union (single-field shapes):
            // push the raw box — but then the undefined skip must NOT
            // narrow. Handled below via vt === valueT.
            value = raw;
            vt = f.type;
          } else if (others.length === 1) {
            vt = others[0]!;
            // A UNIT other arm (`null | undefined` fields — the mixed-
            // defaults spread idiom; undefined was filtered above, so
            // the unit is null): units carry no payload, so the guarded
            // push writes the unit LITERAL — unionNarrow to a unit arm
            // (and unionWrap of a narrowed unit) is malformed IR; the
            // literal is the one legal unit spelling.
            value = isUnitType(vt)
              ? { kind: "unitLit", unit: "null", type: vt, loc }
              : {
                  kind: "unionNarrow",
                  unionId: f.type.unionId,
                  tag: lowerer.armTag(f.type.unionId, vt),
                  value: raw,
                  type: vt,
                  loc,
                };
          } else {
            const retagged = retagInto(f.type);
            if (!retagged)
              return `field '${f.name}' is a multi-arm union that cannot re-tag into the result element type`;
            value = retagged;
            vt = valueT!;
          }
        } else if (valueT?.kind !== "dyn" && !typeEquals(f.type, valueT ?? f.type)) {
          const retagged = retagInto(f.type);
          if (retagged) {
            value = retagged;
            vt = valueT!;
          } else if (
            !(
              valueT?.kind === "union" && lowerer.unionRetagMappable(f.type.unionId, valueT.unionId)
            )
          ) {
            return `field '${f.name}' is a union that cannot re-tag into the result element type`;
          }
        }
      }
      const coerced = elemOf(value, vt);
      if (!coerced) {
        return (
          `field '${f.name}' of type '${lowerer.fmt(f.type)}' ` +
          `cannot flow into the '${lowerer.fmt(valueT!)}' result element`
        );
      }
      const pushOf = (element: IrExpr): IrStmt => ({
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "push",
          receiver: out,
          args: [
            member === "values"
              ? element
              : {
                  kind: "recordLit",
                  fields: [
                    { name: "0", value: { kind: "strLit", value: f.name, type: STRING, loc } },
                    { name: "1", value: element },
                  ],
                  type: tupleT!,
                  loc,
                },
          ],
          type: F64,
          loc,
        },
        loc,
      });
      let stmt = pushOf(coerced);
      if (guardUndefTag !== null && f.type.kind === "union") {
        if (value !== raw) {
          // A narrowed push: a present field holding undefined pushes
          // the result element's own undefined when it has one; a values
          // array without one stores a present undefined element (a
          // runtime-optional field the checker typed as required). An
          // entries tuple slot has no spelling for it.
          const undefinedElement = valueT ? lowerer.wrappedUndefined(valueT, loc) : null;
          const undefinedPush: IrStmt | null = undefinedElement
            ? pushOf(undefinedElement)
            : member === "values"
              ? {
                  kind: "arraySetUndefined",
                  arr: out,
                  index: {
                    kind: "arrIntrinsic",
                    method: "length",
                    receiver: out,
                    args: [],
                    type: F64,
                    loc,
                  },
                  loc,
                }
              : null;
          stmt = {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: f.type.unionId,
              tag: guardUndefTag,
              negated: true,
              value: raw,
              type: BOOL,
              loc,
            },
            then: [stmt],
            else_: undefinedPush ? [undefinedPush] : null,
            loc,
          };
        }
        // Absent fields contribute nothing; present ones push their
        // value, undefined included.
        stmt = {
          kind: "if",
          cond: lowerer.recordFieldPresent(obj, shapeId, f.name, loc),
          then: [stmt],
          else_: null,
          loc,
        };
      } else if (f.optional === true && f.type.kind === "dyn") {
        // An optional checked-dynamic field with the ABSENT marker
        // contributes no key either.
        stmt = {
          kind: "if",
          cond: lowerer.recordFieldPresent(obj, shapeId, f.name, loc),
          then: [stmt],
          else_: null,
          loc,
        };
      }
      return stmt;
    };
    // The walk that pushes the fields of `obj` (of `current`) into out.0,
    // one walk per key order (see perKeyOrder). `refused` answers a field
    // whose value cannot flow into the result.
    // The walk that pushes the fields of `obj` (of `current`) into the
    // local `outId` and returns it, one walk per key order (see
    // perKeyOrder). `refused` answers a field whose value cannot flow into
    // the result.
    const fieldWalk = (
      obj: IrExpr,
      current: import("../../ir/ir.js").IrRecordShape,
      outId: string,
      refused: (reason: string) => IrStmt,
    ): IrStmt[] => {
      const out: IrExpr = { kind: "varRef", localId: outId, type: resultT, loc };
      const orders = shapeKeyOrders(current);
      const walks = orders.map((): IrStmt[] => []);
      for (const [k, name] of orders.flatMap((order, k) =>
        order.map((name) => [k, name] as const),
      )) {
        const f = current.fields.find((x) => x.name === name)!;
        const stmt = fieldPush(obj, current.id, f, out);
        walks[k]!.push(typeof stmt === "string" ? refused(stmt) : stmt);
      }
      return [
        {
          kind: "varDecl",
          localId: outId,
          init: { kind: "arrayLit", elems: [], type: resultT, loc },
          loc,
        },
        ...perKeyOrder(current, obj, walks, loc),
        { kind: "return", value: out, loc },
      ];
    };
    const finalize = (): void => {
      const latest = lowerer.shapes.get(argIr.shapeId);
      const current: import("../../ir/ir.js").IrRecordShape = latest !== undefined ? latest : shape;
      fn.body = fieldWalk(ref, current, "out.0", (reason) =>
        lowerer.unsupported(
          "SC1090",
          call,
          `Object.${member} over '${lowerer.fmt(argIr)}' (${reason} — read the fields directly)`,
        ),
      );
    };
    finalize();
    lowerer.arrHofHelpers.set(key, helper);
    lowerer.shapeOrderHelperFinalizers.push(finalize);
    lowerer.liftedFns.push(fn);
    // A linked copy lists its source's fields. When one of them cannot
    // flow into the result, the copy answers as a kept source does: its
    // checked view's values, checked into the result (which throws).
    registerLinkedHelper(lowerer, fn, argIr.shapeId, "custom");
    lowerer.linkedHelperFinalizers.push(() => {
      // The answer for the composed record of a link, which can itself be
      // a linked copy or keep a checked source: their properties come first.
      // `path` holds the record types the links followed so far. Two types
      // can link both ways (each lacks an optional field of the other): a
      // composed record of this helper's own type calls the helper, and one
      // of another type on the path answers from its checked view.
      const answerAt =
        (path: ReadonlySet<string>) =>
        (composed: IrExpr & { kind: "varRef" }): IrStmt[] => {
          const composedT = composed.type as IrType & { kind: "record" };
          const sourceShape = lowerer.shapes.get(composedT.shapeId)!;
          const view: IrExpr = { kind: "dynFrom", value: composed, liveRef: true, type: DYN, loc };
          const viewAnswer: IrStmt = {
            kind: "return",
            value: {
              kind: "dynCheck",
              value: {
                kind: "libCall",
                fn: member === "values" ? "dyn.objValues" : "dyn.objEntries",
                args: [view],
                type: DYN,
                loc,
              },
              type: resultT,
              loc,
            },
            loc,
          };
          if (composedT.shapeId === argIr.shapeId)
            return [
              {
                kind: "return",
                value: { kind: "call", callee: fn.name, args: [composed], type: resultT, loc },
                loc,
              },
            ];
          if (path.has(composedT.shapeId)) return [viewAnswer];
          let fits = true;
          const walk = fieldWalk(composed, sourceShape, linkedOut(fn, resultT), () => {
            fits = false;
            return {
              kind: "exprStmt",
              expr: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
              loc,
            };
          });
          const further = linkedCopyBranches(
            lowerer,
            fn,
            composed,
            composedT.shapeId,
            answerAt(new Set([...path, composedT.shapeId])),
          );
          if (!fits) return [...further, viewAnswer];
          if (!recordMayKeepSource(lowerer, composedT)) return [...further, ...walk];
          return [
            ...further,
            {
              kind: "if",
              cond: recordSourceTest(composed, loc),
              then: [viewAnswer],
              else_: null,
              loc,
            },
            ...walk,
          ];
        };
      answerLinkedCopies(lowerer, fn, argIr.shapeId, answerAt(new Set([argIr.shapeId])));
    });
  }
  const callee = helper;
  return sourced((receiver) => ({ kind: "call", callee, args: [receiver], type: resultT, loc }));
}

/** A fresh hidden local of `fn` for a linked copy's values or entries. */
function linkedOut(fn: IrFunction, type: IrType): string {
  const id = `linkedOut.${fn.locals.length}`;
  fn.locals.push({ id, name: "linkedOut", type, mutable: false });
  return id;
}

/** An entries array consumed pair by pair right where it is built: a
 * for-of loop or an array callback method. These consumers bind each pair
 * from the array's own layout, so the pair's value slot can keep a
 * runtime-optional field's undefined arm. */
function consumesEntryPairs(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (ts.isForOfStatement(parent)) return parent.expression === node;
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    ENTRY_PAIR_CALLBACK_METHODS.has(parent.name.text) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  );
}

/** Whether an Object.values result is only iterated, indexed, passed to an
 * array method that reads it, or handed to the flatten of a `.flatMap`
 * over such a list, so no code observes or changes its array
 * representation. A bare `.length` read keeps the checked-dynamic array,
 * which measures as fast. */
function consumesValueList(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (ts.isForOfStatement(parent)) return parent.expression === node && !parent.awaitModifier;
  if (ts.isElementAccessExpression(parent))
    return parent.expression === node && !isWriteTarget(parent);
  if (ts.isArrowFunction(parent)) return parent.body === node && flattensIntoValueList(parent);
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node) return false;
  return (
    VALUE_LIST_METHODS.has(parent.name.text) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  );
}

/** Whether `callback` is the inline callback of a `.flatMap` over a value
 * list: the flatten reads the elements of the array it returns and keeps
 * nothing else of it. */
function flattensIntoValueList(callback: ts.ArrowFunction): boolean {
  let node: ts.Node = callback;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const call = node.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments.nodes[0] === node &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "flatMap" &&
    isValueListChain(call.expression.expression)
  );
}

/** Whether an expression is spelled as a value list: an `Object.values`
 * call that hands its result to a consumer above, or a list one of the
 * array methods below builds from one. Only a prediction of how the
 * expression lowers (a link can still fall back to the checked-dynamic
 * array); its callers stay correct either way. */
export function isValueListChain(expr: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return false;
  const access = expr.expression;
  if (access.name.text === "values")
    return (
      ts.isIdentifier(access.expression) &&
      access.expression.text === "Object" &&
      consumesValueList(expr)
    );
  return VALUE_LIST_RESULT_METHODS.has(access.name.text) && isValueListChain(access.expression);
}

/** The return type of a `.flatMap` callback that returns a value list: the
 * native list, where the checker's `object[]` maps to the checked-dynamic
 * array. Undefined for every other callback, which keeps its own type. */
export function valueListCallbackReturn(
  lowerer: Lowerer,
  callback: ts.Expression,
): IrType | undefined {
  while (ts.isParenthesizedExpression(callback)) callback = callback.expression;
  if (!ts.isArrowFunction(callback) || isJsSourceFile(ts.getSourceFileOfNode(callback)))
    return undefined;
  let body: ts.Node = callback.body;
  while (ts.isParenthesizedExpression(body)) body = body.expression;
  if (
    !ts.isCallExpression(body) ||
    body.questionDotToken ||
    !ts.isPropertyAccessExpression(body.expression) ||
    body.expression.questionDotToken ||
    body.expression.name.text !== "values" ||
    !lowerer.isStdlibGlobal(body.expression.expression, "Object") ||
    body.arguments.nodes.length !== 1 ||
    ts.isSpreadElement(body.arguments.nodes[0]!) ||
    !consumesValueList(body)
  )
    return undefined;
  const type = lowerer.typeOf(body);
  return lowerer.checker.isArrayType(type) && lowerer.mapTypeOf(type)?.kind === "dyn"
    ? arrayOf(DYN)
    : undefined;
}

/** The array methods with native lowerings over a list of checked-dynamic
 * values (array-methods.ts DYN_ELEMENT_METHODS) that only read it. */
const VALUE_LIST_METHODS = new Set([
  "every",
  "filter",
  "findIndex",
  "findLastIndex",
  "flatMap",
  "forEach",
  "join",
  "map",
  "reduce",
  "reduceRight",
  "some",
]);

/** Those that answer a new list. */
const VALUE_LIST_RESULT_METHODS = new Set(["filter", "flatMap", "map"]);

const ENTRY_PAIR_CALLBACK_METHODS = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "flatMap",
  "forEach",
  "map",
  "some",
]);

/** The entries array of a record whose runtime-optional fields (unchecked
 * indexed reads the checker calls present) can hold undefined: the pair's
 * value slot gains the undefined arm, so such an entry is listed with its
 * undefined value as Node lists it. Reads of the slot follow the
 * runtime-optional field rules. */
function runtimeOptionalEntriesType(
  lowerer: Lowerer,
  record: IrType & { kind: "record" },
  resultT: IrType & { kind: "array" },
): IrType & { kind: "array" } {
  const shape = lowerer.shapes.get(record.shapeId);
  if (resultT.elem.kind !== "record" || !shape) return resultT;
  const pair = lowerer.shapes.get(resultT.elem.shapeId);
  const slot = pair?.tuple ? pair.fields.find((f) => f.name === "1") : undefined;
  if (!slot) return resultT;
  const optional = shape.fields.find(
    (f) =>
      lowerer.isRuntimeOptionalField(record.shapeId, f.name) &&
      lowerer.runtimeOptionalWidening(f.type, slot.type) !== null,
  );
  if (!optional) return resultT;
  const widened = lowerer.runtimeOptionalWidening(optional.type, slot.type)!;
  return { kind: "array", elem: lowerer.runtimeOptionalRecordField(resultT.elem, "1", widened) };
}

/** `r.f(args)` where `r` is a record and `f` a func-typed field: an
 * ordinary indirect call through the field's closure value. Deliberately
 * record-only — calling a func-typed CLASS field stays rejected (the
 * generic method-call rejection in lowerCall). */
/** The accessed member is an overload set (isOverloadedCallableMemberType),
 * also under an optional chain whose access still spells `| undefined`. */
function isOverloadedMemberAccess(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  return isOverloadedCallableMemberType(
    lowerer.checker.getNonNullableType(lowerer.typeOf(access)),
    lowerer.checker,
  );
}

/** The result type of the overload a call through an overloaded member
 * resolved to: the erased slot's result converts to it. A non-generic
 * overload answers through its declaration, because the resolved signature
 * of an optional-chain call (`api?.m(x)`) also carries the chain's
 * undefined; a generic one answers through its instantiation. */
function resolvedOverloadResultType(lowerer: Lowerer, call: ts.CallExpression): IrType {
  const { checker } = lowerer;
  const signature = checker.getResolvedSignature(call);
  const decl = signature ? signature.declaration : undefined;
  const declared = decl ? checker.getSignatureFromDeclaration(decl) : undefined;
  const source = declared && declared.getTypeParameters().length === 0 ? declared : signature;
  const result = source ? lowerer.mapTypeOf(checker.getReturnTypeOfSignature(source)) : null;
  return result ?? lowerer.irTypeOf(call);
}

export function lowerRecordFieldCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(call)) return null;
  const stored = ts.isIdentifier(access.expression)
    ? (lowerer.peekLocal(access.expression)?.type ?? lowerer.globalOf(access.expression)?.type)
    : undefined;
  const receiverType =
    stored?.kind === "record" ? stored : lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (receiverType?.kind !== "record" && receiverType?.kind !== "union") return null;
  // A union of records can share a closure-valued field. Its normal
  // property read performs the tag dispatch before arguments evaluate.
  // Class methods retain their vtable path and must not lose `this`.
  if (receiverType.kind === "union") {
    const arms = lowerer.unions.get(receiverType.unionId)?.arms;
    if (!arms?.every((arm) => arm.kind === "record")) return null;
    if (
      !arms.every(
        (arm) =>
          arm.kind === "record" &&
          lowerer.shapes
            .get(arm.shapeId)
            ?.fields.some((field) => field.name === access.name.text && field.type.kind === "func"),
      )
    )
      return null;
    const unionCall = (receiver: IrExpr | undefined): IrExpr | null => {
      const callee = lowerer.lowerUnionProperty(access);
      if (callee?.type.kind !== "func") return null;
      const args = completeFuncValueArgs(lowerer, call, callee.type, locOf(call));
      const value: IrExpr = {
        kind: "callValue",
        callee,
        ...(receiver ? { receiver } : {}),
        args,
        type: callee.type.ret,
        loc: locOf(call),
      };
      // An overloaded member's erased result converts to the resolved
      // overload's type, as on a single record receiver below.
      return isOverloadedMemberAccess(lowerer, access)
        ? lowerer.coerceInto(call, value, resolvedOverloadResultType(lowerer, call))
        : value;
    };
    // A TypeScript call whose member can hold a function that reads its
    // receiver passes the holder, whichever arm it is.
    if (
      isJsSourceFile(ts.getSourceFileOfNode(call)) ||
      !lowerer.memberCallCarriesReceiver(access.name.text)
    )
      return unionCall(undefined);
    if (lowerer.mapTypeOf(lowerer.typeOf(access))?.kind !== "func") return unionCall(undefined);
    return withMemberCallReceiver(lowerer, call, access.expression, (receiver) => {
      const carried = unionCall(receiver);
      if (carried === null)
        lowerer.unsupported("SC1090", call, "calls of this member through a union of records");
      return carried;
    });
  }
  const target = lowerer.fieldTarget(access);
  const loc = locOf(call);
  // JavaScript passes the record as `this`. A JavaScript source always
  // does; a TypeScript source does where the member can hold a function
  // that reads the receiver of its call (member-call-receivers.ts), and
  // reads a holder nothing can reassign in place.
  const jsCall = isJsSourceFile(ts.getSourceFileOfNode(call));
  const passesReceiver =
    target !== null && (jsCall || lowerer.memberCallCarriesReceiver(access.name.text));
  const receiverLocal =
    target && passesReceiver && (jsCall || !stableBinding(lowerer, target.obj, access.expression))
      ? lowerer.declareHiddenLocal("%callReceiver", target.obj.type)
      : null;
  const init: IrStmt | null =
    target && receiverLocal
      ? { kind: "varDecl", localId: receiverLocal.id, init: target.obj, loc }
      : null;
  if (target && receiverLocal) target.obj = varRef(receiverLocal.id, receiverLocal.type, loc);
  let callee = target ? lowerer.fieldGetExpr(target, locOf(access), access) : null;
  if (!callee) return null;
  // A HYBRID (function-with-properties) field is callable through its
  // reserved %call slot — `colors.blue("x")` where blue also carries
  // `.bold` (the chalk shape).
  if (callee.type.kind === "object" && !init) {
    const direct = callableInstanceStringCall(lowerer, call, callee, loc);
    if (direct) return direct;
    // Other argument counts call the %call closure through its value, as
    // a call on the builder itself does (`theme.error("a", "b")`).
    const closure = lowerer.hybridCallUnwrap(callee);
    if (closure !== callee) return lowerCallThroughValue(lowerer, call, closure, loc);
  }
  if (callee.type.kind === "object") callee = lowerer.hybridCallUnwrap(callee);
  // Inferred JavaScript option records can retain checked callables in
  // fields even when the checker only describes those members as any.
  // TypeScript reaches here for callable library types that are checked
  // values (util.DebugLogger).
  if (
    callee.type.kind === "dyn" &&
    (isJsSourceFile(ts.getSourceFileOfNode(call)) ||
      lowerer.checker.getCallSignatures(lowerer.typeOf(access)).length > 0)
  ) {
    const receiver =
      target && passesReceiver && (jsCall || lowerer.dynConvertible(target.obj.type))
        ? lowerer.coerceToExpected(target.obj, DYN)
        : undefined;
    const spread = call.arguments.nodes.some(ts.isSpreadElement)
      ? lowerSpreadArgsCall(lowerer, call, callee, loc)
      : null;
    if (spread && spread.kind !== "dynCall")
      lowerer.unsupported("SC1090", call, "checked record property call spread arguments");
    const result: IrExpr = spread
      ? receiver
        ? { ...spread, receiver }
        : spread
      : {
          kind: "dynCall",
          callee,
          ...(receiver ? { receiver } : {}),
          calleeName: v8CalleeText(access),
          args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
          type: DYN,
          loc,
        };
    return init ? { kind: "seqExpr", stmts: [init], result, type: result.type, loc } : result;
  }
  // An optional callback field the checker narrowed at this call
  // (`o.cb ? o.cb(x) : …`, `if (o.cb) o.cb(x)`): extract the func arm.
  if (callee.type.kind === "union") callee = lowerer.maybeNarrow(callee, access);
  // A GENERIC instantiation narrows the member to the CONSTRAINT's declared
  // signature (`TOptions["transformHeaders"]` describes `(h) => H | Promise<H>`
  // on `ModelsRequestTransforms`, while the instance stores `(h) => H`), so
  // the narrowed type names a DIFFERENT func than the stored arm and no arm
  // tag matches — maybeNarrow keeps the union. The checker proved the value
  // is not the empty arm, and the slot holds exactly one callable arm beside
  // it, so the call goes through that arm: the signature the instantiated
  // field was stored with (the constraint's is a static upper bound, not the
  // value's own contract).
  if (callee.type.kind === "union" && lowerer.mapTypeOf(lowerer.typeOf(access))?.kind === "func") {
    const arms = lowerer.unions.get(callee.type.unionId)?.arms ?? [];
    const callables = arms.filter((arm) => arm.kind === "func").length;
    const index = arms.findIndex((arm) => arm.kind === "func");
    if (
      callables === 1 &&
      arms.every((arm, i) => i === index || arm.kind === "undefinedT" || arm.kind === "nullT")
    )
      callee = {
        kind: "unionNarrow",
        unionId: callee.type.unionId,
        tag: index,
        value: callee,
        type: arms[index]!,
        loc: locOf(access),
      };
  }
  if (callee.type.kind !== "func") lowerer.badType(access, lowerer.typeOf(access));
  // JavaScript passes the record as `this`. A record with no dynamic form
  // cannot be that receiver; the library's own function fields (the
  // resolve/reject of Promise.withResolvers) never read it.
  let receiver: IrExpr | undefined;
  if (target && passesReceiver) {
    if (lowerer.dynConvertible(target.obj.type)) {
      receiver = lowerer.coerceToExpected(target.obj, DYN);
    } else if (!lowerer.isStdlibMember(access) && isJsSourceFile(ts.getSourceFileOfNode(call))) {
      lowerer.unsupported(
        "SC1090",
        call,
        `calling a function field of a '${lowerer.fmt(target.obj.type)}' record (the record has no dynamic form to pass as 'this')`,
      );
    }
  }
  // A generic member's field holds its erased instance, and the call
  // through the field crosses the same boundary as one through the
  // instance value itself: the conversions that would copy are refused
  // here too.
  refuseCopyingErasureInstanceCall(lowerer, call, callee);
  // A rest-marked field value hides one synthetic trailing dyn array in
  // its lifted signature — the checked variadic ABI a JS rest closure
  // has, and the one a generic member's erased instance keeps when its
  // erased signature cannot pin the tail (`...args: EventArguments<…>`, a
  // conditional tuple over the member's own type parameters). The call
  // passes that slot natively, so a record or array the callee returns
  // comes back as the object it returned, exactly as JavaScript hands it
  // back; the boxed thunk would copy it and break identity and mutation
  // sharing. A call that leaves an omitted parameter without an absent
  // spelling still rides the thunk (JavaScript's own arity).
  // A TypeScript call that carries its holder takes the same lane, with
  // the receiver attached; a JavaScript call with one keeps the thunk below.
  const restReceiver = jsCall ? undefined : receiver;
  const restInit = jsCall ? null : init;
  const withRestInit = (result: IrExpr): IrExpr =>
    restInit ? { kind: "seqExpr", stmts: [restInit], result, type: result.type, loc } : result;
  if (
    (jsCall ? init === null && receiver === undefined : true) &&
    callee.type.rest === true &&
    callee.type.restAbi === undefined &&
    !call.arguments.nodes.some(ts.isSpreadElement) &&
    canBoxFuncIntoDyn(
      callee.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    const nativeArgs = checkedRestCallArgs(lowerer, call, callee.type, loc);
    if (nativeArgs) {
      // The resolved result converts exactly like the fixed-arity lane
      // below; a void result needs no conversion (the call's own value is
      // discarded, as an `unknown` has no void spelling).
      let nativeResult: IrExpr = {
        kind: "callValue",
        callee,
        ...(restReceiver ? { receiver: restReceiver } : {}),
        args: nativeArgs,
        type: callee.type.ret,
        loc,
      };
      const resolved = lowerer.irTypeOf(call);
      if (
        resolved.kind !== "void" &&
        isGenericCallableMemberType(lowerer.typeOf(access), lowerer.checker)
      )
        nativeResult = lowerer.coerceInto(call, nativeResult, resolved);
      return withRestInit(nativeResult);
    }
    const boxed: IrExpr = { kind: "dynFrom", value: callee, type: DYN, loc };
    let boxedResult: IrExpr = {
      kind: "dynCall",
      callee: boxed,
      ...(restReceiver ? { receiver: restReceiver } : {}),
      calleeName: v8CalleeText(call.expression),
      args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
      type: DYN,
      loc,
    };
    const resolved = lowerer.irTypeOf(call);
    if (
      resolved.kind !== "void" &&
      isGenericCallableMemberType(lowerer.typeOf(access), lowerer.checker)
    )
      boxedResult = lowerer.coerceInto(call, boxedResult, resolved);
    return withRestInit(boxedResult);
  }
  const args = completeFuncValueArgs(lowerer, call, callee.type, locOf(call));
  let result: IrExpr = {
    kind: "callValue",
    callee,
    ...(receiver ? { receiver } : {}),
    args,
    type: callee.type.ret,
    loc,
  };
  // A generic member's field holds its erased instance, and an overloaded
  // member's field its erased function (the overloads joined): the result
  // converts to this call's instantiated or resolved return type.
  const memberType = lowerer.typeOf(access);
  if (isGenericCallableMemberType(memberType, lowerer.checker))
    result = lowerer.coerceInto(call, result, lowerer.irTypeOf(call));
  else if (isOverloadedMemberAccess(lowerer, access))
    result = lowerer.coerceInto(call, result, resolvedOverloadResultType(lowerer, call));
  return init ? { kind: "seqExpr", stmts: [init], result, type: result.type, loc } : result;
}

/** `o.m(args)` where `m` is an object-literal GENERIC method (own type
 * parameters — the member is excluded from the record shape, see
 * isGenericCallableMemberType): monomorphized per call site against the
 * DEFINING literal's declaration, exactly like top-level generic
 * functions. Resolution is static, so the receiver must provably BE the
 * defining literal: a const binding whose initializer is that literal,
 * read directly. The receiver read is pure and the compiled instance is
 * a plain module function (no `this`, fenced), so the call lowers to a
 * direct `call` of the instance with the receiver unevaluated. Claims
 * every call whose member is generic-callable — lowering it or fencing
 * with a named message. */
/** The URL factories use the constructor's conversion order and parser.
 * URL.createObjectURL(blob) hands the argument to the runtime registry,
 * which validates it (a non-Blob throws Node's ERR_INVALID_ARG_TYPE) and
 * registers it under a fresh "blob:nodedata:<uuid>" id; surplus arguments
 * are evaluated and dropped, like every Node call. URL.revokeObjectURL()
 * with NO argument: Node's ERR_MISSING_ARGS throws before the registry
 * lookup. The one-argument form coerces the id to a string (a Symbol
 * throws); the runtime parses the string as a URL and drops the
 * registration whose id sits between the first and second colon of its
 * pathname, so a query or fragment still revokes the registration the
 * bare id names, and ids that were never registered miss. */
function lowerUrlStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  callee: ts.Expression,
): IrExpr | null {
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined) return null;
  if (!ts.isIdentifier(callee.expression)) return null;
  const sym = lowerer.resolveValueSymbol(callee.expression);
  if (!sym || !lowerer.isStdlibSymbol(sym) || ts.symbolName(sym) !== "URL") return null;
  if (callee.name.text === "canParse" || callee.name.text === "parse") {
    return lowerUrlFactory(lowerer, call, callee.name.text);
  }
  if (callee.name.text === "createObjectURL") {
    if (call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering("URL.createObjectURL with spread arguments", call);
    const args = call.arguments.nodes;
    const input: IrExpr = args[0]
      ? lowerer.lowerExprExpecting(args[0], DYN)
      : dynUndefinedExpr(locOf(call));
    const result: IrExpr = {
      kind: "libCall",
      fn: "url.createObjectURL",
      args: [input],
      type: STRING,
      loc: locOf(call),
    };
    if (args.length <= 1) return result;
    // Node ignores surplus arguments; they are still evaluated.
    const saved = lowerer.declareHiddenLocal("%objectUrlInput", DYN);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: saved.id, init: input, loc: locOf(call) },
        ...args.slice(1).map((arg): IrStmt => ({
          kind: "exprStmt",
          expr: lowerer.lowerExpr(arg),
          loc: locOf(arg),
        })),
      ],
      result: {
        kind: "libCall",
        fn: "url.createObjectURL",
        args: [varRef(saved.id, DYN, locOf(call))],
        type: STRING,
        loc: locOf(call),
      },
      type: STRING,
      loc: locOf(call),
    };
  }
  if (callee.name.text !== "revokeObjectURL") return null;
  const args = call.arguments.nodes;
  if (args.length === 0) {
    return nodeThrowExpr(
      1,
      "ERR_MISSING_ARGS",
      'The "url" argument must be specified',
      VOID,
      locOf(call),
    );
  }
  if (args.length !== 1) return null;
  const arg = args[0]!;
  const id = lowerer.lowerExpr(arg);
  const text: IrExpr =
    id.type.kind === "url"
      ? { kind: "libCall", fn: "url.href", args: [id], type: STRING, loc: locOf(arg) }
      : lowerer.ensureString(id, arg);
  return { kind: "libCall", fn: "url.revokeObjectURL", args: [text], type: VOID, loc: locOf(call) };
}

const SP_BRAND_METHODS = new Set([
  "append",
  "delete",
  "get",
  "getAll",
  "has",
  "set",
  "sort",
  "forEach",
  "keys",
  "values",
  "entries",
  "toString",
]);

function arrowSignatureOf(lowerer: Lowerer, node: ts.Expression): ts.Signature | null {
  const signatures = lowerer.checker.getCallSignatures(lowerer.typeOf(node));
  if (signatures.length !== 1) return null;
  const declaration = signatures[0]!.declaration;
  return declaration !== undefined && ts.isArrowFunction(declaration) ? signatures[0]! : null;
}

/** The arguments of Function.prototype.call, apply or bind on a
 * checked-dynamic function. The first one is the receiver. A process stream
 * there is the stream object itself, whose methods the function may be
 * (`process.stdout.write.bind(process.stdout)`): under checked-dynamic stream
 * slots a process stream that flows into a dynamic slot otherwise becomes
 * the Writable such a slot holds (general-streams.ts), which the stream's
 * own methods do not take as their receiver. */
function lowerFunctionMethodArgs(lowerer: Lowerer, call: ts.CallExpression): IrExpr[] {
  return call.arguments.nodes.map(
    (arg, index) =>
      (index === 0 ? processStreamReceiver(lowerer, arg) : null) ??
      lowerer.lowerExprExpecting(arg, DYN),
  );
}

/** A process stream given as the receiver of call, apply or bind, boxed as
 * the stream object; null for any other argument, and in programs without
 * checked-dynamic stream slots, where the ordinary conversion already
 * answers the stream object. */
function processStreamReceiver(lowerer: Lowerer, arg: ts.Expression): IrExpr | null {
  if (!lowerer.dynNodeStreams || !isProcessStreamValue(lowerer, arg)) return null;
  const stream = lowerer.lowerExpr(arg);
  return stream.type.kind === "procStream"
    ? { kind: "dynFrom", value: stream, type: DYN, loc: stream.loc }
    : lowerer.coerceToExpected(stream, DYN);
}

function isProcessStreamValue(lowerer: Lowerer, node: ts.Expression): boolean {
  // The streams by name: under checked-dynamic stream slots their declared
  // type maps to the slot's representation, not to the process stream.
  if (ts.isPropertyAccessExpression(node)) {
    const member = lowerer.stdlibGlobalMember(node, "process");
    if (member === "stdout" || member === "stderr" || member === "stdin") return true;
  }
  // A query, never a commit: a type with no readable form is not a stream.
  try {
    return lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "procStream";
  } catch (e) {
    if (!isCheckerPanic(e)) throw e;
    return false;
  }
}

/** An inline arrow has lexical `this` and no observable own properties
 * before binding. With no preset arguments, a fresh forwarding closure
 * preserves its completed ABI, defaults and captured environment. Keep
 * other receivers and rest/preset-argument forms on the named fence. */
function lowerInlineArrowBind(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    access.name.text !== "bind" ||
    call.arguments.nodes.length > 1 ||
    call.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  let arrow = access.expression;
  while (ts.isParenthesizedExpression(arrow)) arrow = arrow.expression;
  if (!ts.isArrowFunction(arrow)) return null;
  const callee = lowerer.lowerExpr(access.expression);
  if (
    callee.type.kind !== "func" ||
    callee.type.rest ||
    !canBoxFuncIntoDyn(
      callee.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return null;
  const type = callee.type;
  const loc = locOf(call);
  const firstDefault = arrow.parameters.nodes.findIndex((p) => p.initializer !== undefined);
  const length = firstDefault < 0 ? arrow.parameters.nodes.length : firstDefault;
  const key = `arrow.bind:${typeKey(type)}:${length}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, "%arrow.bind", key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    lowerer.freshClosureAdapters.add(name);
    const impl = `${name}.impl`;
    const captured: IrLocal = { id: "f.0", name: "f", type, mutable: false, boxed: true };
    const params: IrParam[] = type.params.map((type, i) => ({
      localId: `p.${i}`,
      name: `p${i}`,
      type,
    }));
    const invoked: IrExpr = {
      kind: "callValue",
      callee: { kind: "varRef", localId: captured.id, type, loc },
      args: params.map((p) => ({ kind: "varRef", localId: p.localId, type: p.type, loc })),
      type: type.ret,
      loc,
    };
    lowerer.liftedFns.push({
      name: impl,
      params,
      returnType: type.ret,
      captures: [{ localId: captured.id, name: captured.name, type }],
      locals: [
        captured,
        ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      ],
      body: [
        type.ret.kind === "void"
          ? { kind: "exprStmt", expr: invoked, loc }
          : { kind: "return", value: invoked, loc },
      ],
      loc,
    });
    const bound: IrExpr = { kind: "varRef", localId: "bound.0", type, loc };
    const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
    const descriptor = (value: IrExpr): IrExpr => ({
      kind: "dynObjLit",
      fields: [{ key: str("value"), value: { kind: "dynFrom", value, type: DYN, loc } }],
      type: DYN,
      loc,
    });
    // One definition per property: a bound arrow does not link the reader of
    // Object.defineProperties' descriptor map.
    const defineBound = (property: string, value: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.defineProperty",
        args: [
          { kind: "dynFrom", value: bound, type: DYN, loc },
          { kind: "dynFrom", value: str(property), type: DYN, loc },
          descriptor(value),
        ],
        type: DYN,
        loc,
      },
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: captured.id, name: captured.name, type }],
      returnType: type,
      locals: [captured, { id: "bound.0", name: "bound", type, mutable: false }],
      body: [
        {
          kind: "varDecl",
          localId: "bound.0",
          init: { kind: "closure", fnName: impl, captures: [captured.id], type, loc },
          loc,
        },
        // Store metadata on the closure so aliases and repeated dyn boxes
        // observe the bound name and source arity, including defaults.
        defineBound("name", str("bound ")),
        defineBound("length", { kind: "numLit", value: length, type: F64, loc }),
        { kind: "return", value: bound, loc },
      ],
      loc,
    });
  }
  const saved = lowerer.declareHiddenLocal("%bindFn", type);
  const stmts: IrStmt[] = [{ kind: "varDecl", localId: saved.id, init: callee, loc }];
  // The receiver is ignored by the arrow, but its effects and throws
  // happen after creating the arrow and before returning the bound value.
  if (call.arguments.nodes[0]) stmts.push(lowerer.lowerExprStatement(call.arguments.nodes[0]));
  const result: IrExpr = {
    kind: "call",
    callee: name,
    args: [{ kind: "varRef", localId: saved.id, type, loc }],
    type,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type, loc };
}

/** `arrow.apply(thisArg, dynArgs)` for a fixed-arity compiled arrow. Arrows
 * ignore `thisArg` and surplus arguments by language definition; declared
 * parameters validate from the dynamic array in order. */
function lowerArrowFunctionApply(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    access.name.text !== "apply" ||
    call.arguments.nodes.length !== 2 ||
    call.arguments.nodes.some(ts.isSpreadElement) ||
    arrowSignatureOf(lowerer, access.expression) === null
  ) {
    return null;
  }
  const callee = lowerer.lowerExpr(access.expression);
  if (callee.type.kind !== "func" || callee.type.rest === true) return null;
  if (
    !callee.type.params.every((param) =>
      canDynCheckTo(
        param,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      ),
    )
  ) {
    return null;
  }
  const argsList = lowerer.lowerExpr(call.arguments.nodes[1]!);
  if (argsList.type.kind !== "dyn") return null;
  const loc = locOf(call);
  const savedCallee = lowerer.declareHiddenLocal("%applyFn", callee.type);
  const savedArgs = lowerer.declareHiddenLocal("%applyArgs", DYN);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: savedCallee.id, init: callee, loc },
    { kind: "exprStmt", expr: lowerer.lowerExpr(call.arguments.nodes[0]!), loc },
    { kind: "varDecl", localId: savedArgs.id, init: argsList, loc },
  ];
  const args = callee.type.params.map((param, index): IrExpr => {
    const read: IrExpr = {
      kind: "dynKeyGet",
      key: { kind: "strLit", value: String(index), type: STRING, loc },
      value: { kind: "varRef", localId: savedArgs.id, type: DYN, loc },
      type: DYN,
      loc,
    };
    return lowerer.coerceInto(call.arguments.nodes[1]!, read, param);
  });
  const invoked: IrExpr = {
    kind: "callValue",
    callee: { kind: "varRef", localId: savedCallee.id, type: callee.type, loc },
    args,
    type: callee.type.ret,
    loc,
  };
  let result: IrExpr;
  if (invoked.type.kind === "void") {
    stmts.push({ kind: "exprStmt", expr: invoked, loc });
    result = dynUndefinedExpr(loc);
  } else {
    result = lowerer.coerceInto(call, invoked, DYN);
    if (result.type.kind !== "dyn") return null;
  }
  return { kind: "seqExpr", stmts, result, type: DYN, loc };
}

/** The Promise statics whose generic algorithms depend only on the `this`
 * constructor: NewPromiseCapability(C), GetPromiseResolve(C) and the
 * iterator protocol. scr_js_promise_generic.c runs them for a `this` that
 * is not %Promise%. `withResolvers` and `try` take no iterable and stay
 * refused (their capability shapes have no dynamic representation yet). */
const PROMISE_GENERIC_STATICS: ReadonlySet<string> = new Set([
  "all",
  "allSettled",
  "any",
  "race",
  "resolve",
  "reject",
]);

/** The root identifier of a member chain (`React.createContext` reads
 * `React`), through parentheses. */
function memberChainRoot(e: ts.Expression): ts.Identifier | null {
  let root: ts.Expression = e;
  while (ts.isPropertyAccessExpression(root) && root.questionDotToken === undefined) {
    root = root.expression;
  }
  while (ts.isParenthesizedExpression(root)) root = root.expression;
  return ts.isIdentifier(root) ? root : null;
}

/** The property names a member chain reads off its root identifier, in
 * source order (`lib.nested.make` reads `nested`), or null when the chain
 * uses a computed or optional access. */
function memberChainSegments(e: ts.Expression): string[] | null {
  const segments: string[] = [];
  let node: ts.Expression = e;
  for (;;) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isPropertyAccessExpression(node)) {
      if (node.questionDotToken) return null;
      segments.unshift(node.name.text);
      node = node.expression;
      continue;
    }
    return ts.isIdentifier(node) ? segments : null;
  }
}

/** Calls the member `segments` reaches from `first` (a module binding's first
 * export) dynamically: each member read once, in source order, the final one
 * applied with the member's own receiver, then the arguments. */
function lowerDynMemberChainCall(
  lowerer: Lowerer,
  first: IrExpr,
  segments: readonly string[],
  access: ts.PropertyAccessExpression,
  loc: SrcLoc,
  args: () => IrExpr[],
): IrExpr | null {
  if (segments.length === 0) return null;
  if (first.type.kind !== "dyn" && !lowerer.dynConvertible(first.type)) return null;
  const boxed = first.type.kind === "dyn" ? first : lowerer.coerceToExpected(first, DYN);
  if (boxed.type.kind !== "dyn") return null;
  const stmts: IrStmt[] = [];
  const hold = (value: IrExpr): IrExpr => {
    const local = lowerer.declareHiddenLocal("%genericMember", DYN);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, DYN, loc);
  };
  const read = (value: IrExpr, key: string): IrExpr => ({
    kind: "dynKeyGet",
    value,
    key: { kind: "strLit", value: key, type: STRING, loc },
    type: DYN,
    loc,
  });
  let parent = hold(boxed);
  for (let i = 0; i < segments.length - 1; i++) parent = hold(read(parent, segments[i]!));
  const callee = hold(read(parent, segments[segments.length - 1]!));
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "dynCall",
      callee,
      receiver: parent,
      calleeName: v8CalleeText(access),
      args: args(),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** A call of a SIGNATURE-ONLY generic member: a generic declaration with no
 * body to monomorphize. JavaScript erases the type arguments and calls the
 * function object the member holds, so the call crosses the checked-dynamic
 * boundary when the receiver has a runtime representation:
 *
 *   - an ambient namespace declared only in declaration files is erased by
 *     Node; the receiver read throws the catchable ReferenceError before
 *     the member or any argument runs;
 *   - a module binding whose member the compiled JavaScript implements
 *     (`React.createContext` over the react package) calls the export value
 *     the module stores, checked-dynamically (a function that reads `this`
 *     keeps the refusal: Node would pass the module's exports object);
 *   - any other receiver that lowers to a value is read and called
 *     dynamically, the receiver evaluated once and the member read once,
 *     before the arguments.
 *
 * Null keeps the caller's refusal. */
/** A generic member whose declaration has no compiled body in the program
 * (an interface-only member of a class-backed value, a native runtime
 * class's member): the receiver's value still carries the member at run
 * time, so read it and call it dynamically — the dispatch an untyped
 * receiver takes — and convert the checked-dynamic result to this call's
 * instantiated type. Null when the receiver cannot cross the checked-value
 * boundary or the call spreads its arguments. */
function lowerDynamicGenericMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  name: string,
): IrExpr | null {
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const recvValue = tryLowerExpression(lowerer, access.expression);
  if (recvValue === null || recvValue.type.kind === "void") return null;
  let receiver: IrExpr;
  if (recvValue.type.kind === "dyn") receiver = recvValue;
  else if (lowerer.dynConvertible(recvValue.type))
    receiver = lowerer.coerceToExpected(recvValue, DYN);
  else return null;
  const loc = locOf(call);
  const invoked: IrExpr = {
    kind: "dynInvoke",
    recv: receiver,
    method: name,
    calleeName: v8CalleeText(access),
    args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    type: DYN,
    loc,
  };
  const resultType = lowerer.irTypeOf(call);
  // A void method's result stays the runtime's untyped value (a class may
  // implement it with a method that returns one, which JavaScript passes on).
  if (resultType.kind === "void") return invoked;
  return lowerer.coerceInto(call, invoked, resultType);
}

function lowerSignatureOnlyGenericMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  name: string,
): IrExpr | null {
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const loc = locOf(call);
  const ambient = declarationOnlyGlobalNsRootOf(lowerer, access.expression);
  if (ambient !== null) {
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(call));
    const result = mapped && mapped.kind !== "void" ? mapped : DYN;
    return nsUndefRead(lowerer, ambient.text, call, result);
  }
  const args = (): IrExpr[] => call.arguments.nodes.map((arg) => islandArgument(lowerer, arg));
  const root = memberChainRoot(access.expression);
  const chain = memberChainSegments(access.expression);
  const dep = root === null || chain === null ? null : lowerer.cjsModuleBindingDepOf(root);
  if (dep !== null && chain !== null) {
    if (chain.length === 0) {
      if (!cjsExportCallIgnoresThis(lowerer, dep, name)) return null;
      const member = cjsExportValueByName(lowerer, dep, name, access);
      const callee = member === null ? null : lowerer.coerceToExpected(member, DYN);
      if (callee !== null && callee.type.kind === "dyn")
        return {
          kind: "dynCall",
          callee,
          calleeName: v8CalleeText(access),
          args: args(),
          type: DYN,
          loc,
        };
    } else {
      // A nested member (`lib.nested.make`): the root export is `lib.nested`,
      // and `make` is that object's member — never the root module's `make`.
      const first = cjsExportValueByName(lowerer, dep, chain[0]!, access);
      if (first !== null) {
        const chained = lowerDynMemberChainCall(
          lowerer,
          first,
          [...chain.slice(1), name],
          access,
          loc,
          args,
        );
        if (chained !== null) return chained;
      }
    }
  }
  const receiver = tryLowerExpression(lowerer, access.expression);
  if (receiver === null) return null;
  if (receiver.type.kind !== "dyn" && !lowerer.dynConvertible(receiver.type)) return null;
  const recvDyn = receiver.type.kind === "dyn" ? receiver : lowerer.coerceToExpected(receiver, DYN);
  if (recvDyn.type.kind !== "dyn") return null;
  const receiverLocal = lowerer.declareHiddenLocal("%genericReceiver", DYN);
  const calleeLocal = lowerer.declareHiddenLocal("%genericCallee", DYN);
  const receiverRef = varRef(receiverLocal.id, DYN, loc);
  const calleeRef = varRef(calleeLocal.id, DYN, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: receiverLocal.id, init: recvDyn, loc },
      {
        kind: "varDecl",
        localId: calleeLocal.id,
        init: {
          kind: "dynKeyGet",
          value: receiverRef,
          key: { kind: "strLit", value: name, type: STRING, loc },
          type: DYN,
          loc,
        },
        loc,
      },
    ],
    result: {
      kind: "dynCall",
      callee: calleeRef,
      receiver: receiverRef,
      calleeName: v8CalleeText(access),
      args: args(),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

function lowerObjLitGenericMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const name = access.name.text;
  // The Promise statics through Function.prototype.call with ANY `this`
  // (`Promise.all.call(NotPromise, iterable)`): the specification's
  // algorithms over NewPromiseCapability(C), where %Promise% answers the
  // ordinary implementation. A `.js` source only — the arm replaces the
  // checked-value fence below, so no typed program changes shape. The
  // runtime unit scr_js_promise_generic.c runs the generic steps; the
  // builtin function's own thunk (dyn_builtin_fn_call) does not grow.
  if (name === "call" && !call.questionDotToken && isJsSourceFile(ts.getSourceFileOfNode(call))) {
    const stat = ts.isPropertyAccessExpression(access.expression)
      ? lowerer.stdlibGlobalMember(access.expression, "Promise")
      : null;
    if (
      stat !== null &&
      PROMISE_GENERIC_STATICS.has(stat) &&
      !call.arguments.nodes.some(ts.isSpreadElement)
    ) {
      const loc = locOf(call);
      const thisArg = call.arguments.nodes[0];
      const value = call.arguments.nodes[1];
      // `Promise.all.call(Promise, …)` is the ordinary call: the runtime
      // recognizes %Promise% by identity and forwards to the native
      // implementation. The global read yields the interned constructor
      // value (`dyn.globalConstructor`) — exactly the identity compared —
      // rather than the reflected-value fence a stdlib global read as a
      // `.call` receiver otherwise reports.
      let thisIr = !thisArg
        ? dynUndefinedExpr(loc)
        : stdlibGlobalNameOf(lowerer, thisArg) === "Promise"
          ? (builtinGlobalValue("Promise", loc, true) ?? lowerer.lowerExprExpecting(thisArg, DYN))
          : lowerer.lowerExprExpecting(thisArg, DYN);
      let valueIr = value ? lowerer.lowerExprExpecting(value, DYN) : dynUndefinedExpr(loc);
      const callOf = (receiver: IrExpr, iterable: IrExpr): IrExpr => ({
        kind: "libCall",
        fn: "promise.genericStatic",
        args: [{ kind: "strLit", value: stat, type: STRING, loc }, receiver, iterable],
        type: DYN,
        loc,
      });
      // The algorithm reads only the first two arguments, but Node evaluates
      // every argument of the call before it runs: the receiver and the
      // iterable first, then each surplus argument, in source order. Hold the
      // two the unit reads in hidden locals so the surplus arguments'
      // effects and exceptions happen after them, and drop their values.
      const surplus = call.arguments.nodes.slice(2);
      if (surplus.length === 0) return callOf(thisIr, valueIr);
      const holds: IrStmt[] = [];
      // Both are lowered into the checked-dynamic slot, so each is a dyn value
      // a hidden local can hold.
      const hold = (expr: IrExpr, name: string): IrExpr => {
        const local = lowerer.declareHiddenLocal(name, expr.type);
        holds.push({ kind: "varDecl", localId: local.id, init: expr, loc });
        return varRef(local.id, expr.type, loc);
      };
      thisIr = hold(thisIr, "%promiseStaticThis");
      valueIr = hold(valueIr, "%promiseStaticIterable");
      for (const arg of surplus) {
        const argIr = lowerer.lowerExprExpecting(arg, DYN);
        holds.push({ kind: "exprStmt", expr: argIr, loc: locOf(arg) });
      }
      return { kind: "seqExpr", stmts: holds, result: callOf(thisIr, valueIr), type: DYN, loc };
    }
  }
  // URLSearchParams method values through Function.prototype.call/apply
  // with a receiver that is provably NOT a URLSearchParams (the suite's
  // `params.append.call(undefined)` probes): the WHATWG brand check
  // throws ERR_INVALID_THIS before any argument conversion — the whole
  // call IS that throw. A receiver that IS searchParams-typed, or one
  // whose runtime kind is unknowable (dyn/'any'), keeps the fence.
  if (
    (name === "call" || name === "apply") &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.mapTypeOf(lowerer.typeOf(access.expression.expression))?.kind === "searchParams" &&
    SP_BRAND_METHODS.has(access.expression.name.text) &&
    lowerer.isStdlibMember(access.expression)
  ) {
    const thisArg = call.arguments.nodes[0];
    const thisT = thisArg
      ? lowerer.mapTypeOf(lowerer.typeOf(thisArg))
      : { kind: "undefinedT" as const };
    const provablyNot =
      thisT !== null &&
      thisT.kind !== "searchParams" &&
      thisT.kind !== "dyn" &&
      (!thisArg ||
        ts.isIdentifier(thisArg) ||
        ts.isLiteralExpression(thisArg) ||
        thisArg.kind === ts.SyntaxKind.NullKeyword ||
        isUnitType(thisT));
    if (provablyNot) {
      return nodeThrowExpr(
        1,
        "ERR_INVALID_THIS",
        'Value of "this" must be of type URLSearchParams',
        lowerer.mapTypeOf(lowerer.typeOf(call)) ?? VOID,
        locOf(call),
      );
    }
  }
  const recvT = lowerer.typeOf(access.expression);
  const propSym = lowerer.checker.getPropertyOfType(recvT, name);
  if (!propSym) return null;
  const propertyDecl = propSym.valueDeclaration;
  if (
    propertyDecl &&
    ts.isShorthandPropertyAssignment(propertyDecl) &&
    ts.isIdentifier(propertyDecl.name) &&
    ts.isObjectLiteralExpression(propertyDecl.parent)
  ) {
    requireObjLitGenericReceiver(lowerer, call, access.expression, propertyDecl.parent, name);
    const targetSymbol = lowerer.checker.getShorthandAssignmentValueSymbol(propertyDecl);
    const target = targetSymbol
      ? lowerer.genericFnsBySymbol.get(
          targetSymbol.flags & ts.SymbolFlags.Alias
            ? lowerer.checker.getAliasedSymbol(targetSymbol)
            : targetSymbol,
        )
      : undefined;
    if (target) return lowerer.lowerGenericCall(call, target);
  }
  if (!isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(propSym), lowerer.checker))
    return null;
  // CLASS members belong to the class path (lowerClassGenericMethodCall
  // claimed compilable ones; a class that failed collection keeps its
  // own diagnostics and the generic method-call fence downstream).
  if (
    propSym.declarations.some(
      (d) =>
        d.parent !== undefined &&
        (ts.isClassDeclaration(d.parent) || ts.isClassExpression(d.parent)),
    )
  ) {
    return null;
  }
  // An INTERFACE-typed receiver over a class instance (`const r: Repo =
  // new MemRepo(); r.get(...)` — the declaration is signature-only, but
  // the receiver's exact class is statically proven and the binding
  // kept the class representation, genericIfaceBindingKeepsClass): the
  // call is a class generic-method call on that exact class. The
  // receiver must LOWER as the class — a record-held value (a `let`, a
  // produced value, a parameter) has already dropped it, and keeps the
  // named fence below.
  {
    const exact = exactInstanceClassOf(lowerer, access.expression);
    const gfound = exact ? findGenericMethodOn(lowerer, exact, name) : null;
    if (gfound && ts.isIdentifier(access.expression)) {
      const recv = lowerer.lowerExpr(access.expression); // identifier reads are pure — no double evaluation
      if (recv.type.kind === "object") {
        return lowerClassGenericMethodCall(lowerer, call, access, exact!, gfound, recv);
      }
    }
  }
  const found = objLitGenericFnNodeOf(lowerer, propSym);
  if (!found) {
    const arrowBind = lowerInlineArrowBind(lowerer, call, access);
    if (arrowBind !== null) return arrowBind;
    const arrowApply = lowerArrowFunctionApply(lowerer, call, access);
    if (arrowApply !== null) return arrowApply;
    // Convertible native callables use the checked invocation boundary
    // for Function.prototype methods, including their call-time receiver.
    if (
      (name === "apply" || name === "call" || name === "bind") &&
      lowerer.checker.getCallSignatures(recvT).length > 0
    ) {
      const value = tryLowerExpression(lowerer, access.expression);
      // Builtin function values held as checked-dynamic functions
      // (String.fromCharCode, JSON.stringify) bind the same way, and so
      // does a member that lowers to a checked-dynamic value (a native
      // handle's method read in JavaScript).
      if (
        value &&
        (value.type.kind === "dyn" ||
          (value.type.kind === "func" && lowerer.dynConvertible(value.type))) &&
        !call.arguments.nodes.some(ts.isSpreadElement)
      ) {
        const loc = locOf(call);
        return {
          kind: "dynInvoke",
          recv: value.type.kind === "dyn" ? value : { kind: "dynFrom", value, type: DYN, loc },
          method: name,
          calleeName: v8CalleeText(access),
          args: lowerFunctionMethodArgs(lowerer, call),
          type: DYN,
          loc,
        };
      }
      const childMethod = lowerChildMethodValue(lowerer, access.expression);
      if (childMethod && !call.arguments.nodes.some(ts.isSpreadElement)) {
        const loc = locOf(call);
        return {
          kind: "dynInvoke",
          recv: childMethod,
          method: name,
          calleeName: v8CalleeText(access),
          args: lowerFunctionMethodArgs(lowerer, call),
          type: DYN,
          loc,
        };
      }
      lowerer.unsupported(
        "SC1090",
        call,
        `Function.prototype.${name} on a function whose signature cannot cross the checked-value boundary (call '${ts.getTextOfNode(access.expression)}(...)' directly)`,
      );
    }
    // STANDARD-LIBRARY generic members (Promise.then, Object.
    // defineProperty, Array-augmentation methods) are the lib fence's
    // story (SC2020, naming the member) — decline so the stdlib
    // chokepoint downstream reports, instead of an interface-dispatch
    // recitation about a receiver no user constructed.
    if (lowerer.isStdlibMember(access)) return null;
    // Interface-declared generic methods dispatch statically, so the
    // receiver's runtime class must be provable — name that discipline
    // instead of the object-literal wording when the method lives on an
    // interface.
    const onInterface = propSym.declarations.some(
      (d) => d.parent !== undefined && ts.isInterfaceDeclaration(d.parent),
    );
    // A receiver held as a checked-dynamic value (a class-backed interface)
    // dispatches by name to the runtime object's member, which a generic
    // method answers with its erased instance; the result converts to this
    // call's instantiated return type.
    if (onInterface && !call.arguments.nodes.some(ts.isSpreadElement)) {
      const receiver = lowerer.lowerExpr(access.expression);
      if (receiver.type.kind === "dyn") {
        const loc = locOf(call);
        const invoked: IrExpr = {
          kind: "dynInvoke",
          recv: receiver,
          method: name,
          calleeName: v8CalleeText(access),
          args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
          type: DYN,
          loc,
        };
        const resultType = lowerer.irTypeOf(call);
        // A void method's result stays the runtime's untyped value, as a
        // call through a non-generic void member's dispatch keeps it: a class
        // may implement the member with a method that returns a value, which
        // JavaScript passes on (`console.log(c.publish(m))`).
        if (resultType.kind === "void") return invoked;
        return lowerer.coerceInto(call, invoked, resultType);
      }
    }
    if (onInterface) {
      const dynamic = lowerDynamicGenericMemberCall(lowerer, call, access, name);
      if (dynamic !== null) return dynamic;
      lowerer.unsupported(
        "SC1090",
        call,
        `calls of the generic method '${name}' through this receiver (the interface declaration is signature-only and generic methods dispatch statically, so the receiver's runtime class must be provable — bind the receiver to a const initialized with its 'new' expression, e.g. 'const r: ${lowerer.checker.typeToString(recvT)} = new C(...)')`,
      );
    }
    const dynamicGeneric = lowerSignatureOnlyGenericMemberCall(lowerer, call, access, name);
    if (dynamicGeneric !== null) return dynamicGeneric;
    lowerer.unsupported(
      "SC1090",
      call,
      `calls of the generic method '${name}' with no defining object literal (the declaration is signature-only — only methods declared with a body in an object literal monomorphize)`,
    );
  }
  requireObjLitGenericReceiver(lowerer, call, access.expression, found.literal, name);
  const info = objLitGenericFnInfoOf(lowerer, call, name, found);
  const instance = genericCallInstance(lowerer, call, info);
  const loc = locOf(call);
  const args = lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call);
  return { kind: "call", callee: instance.name, args, type: instance.returnType, loc };
}

/** A FUNC-, nullable-FUNC-, or DYN-typed class FIELD in call position:
 * `this.cb()` — the ctor-assigned callback field (countdown.js's shape).
 * The call is an ordinary call through the field's VALUE — read and, when
 * necessary, check-narrow the callable arm, then callValue; checked-dynamic
 * fields use the dynCall boundary. The receiver is the one the field's
 * target names (fieldTarget): the object itself, or the brand-checked
 * receiver of a private field on a checked-dynamic value. Null for every
 * other field type: the caller's fences take it. */
function lowerFieldValueCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  fieldType: IrType,
): IrExpr | null {
  const callableType =
    fieldType.kind === "func"
      ? fieldType
      : fieldType.kind === "union"
        ? (() => {
            const arms = lowerer.unions.get(fieldType.unionId)?.arms ?? [];
            const funcs = arms.filter((arm): boolean => arm.kind === "func");
            const func = funcs[0];
            return funcs.length === 1 &&
              func?.kind === "func" &&
              arms.every((arm) => arm.kind === "func" || isUnitType(arm))
              ? func
              : null;
          })()
        : null;
  if (callableType === null && fieldType.kind !== "dyn") return null;
  const target = lowerer.fieldTarget(access);
  if (!target) return null;
  const loc = locOf(call);
  const receiverLocal = lowerer.declareHiddenLocal("%callReceiver", target.obj.type);
  const init: IrStmt = { kind: "varDecl", localId: receiverLocal.id, init: target.obj, loc };
  target.obj = { kind: "varRef", localId: receiverLocal.id, type: receiverLocal.type, loc };
  const receiver: { receiver?: IrExpr } = {};
  if (!lowerer.receiverFreeCallbackFields.has(access.name.text))
    receiver.receiver = lowerer.coerceToExpected(target.obj, DYN);
  const finish = (result: IrExpr): IrExpr => ({
    kind: "seqExpr",
    stmts: [init],
    result,
    type: result.type,
    loc,
  });
  let callee = target ? lowerer.fieldGetExpr(target, locOf(access), access) : null;
  if (callee?.type.kind === "union" && callableType !== null) {
    // Calling a cleared callback field throws Node's call TypeError.
    const inPlace = checkedArmExtraction(
      lowerer,
      callee,
      lowerer.armTag(callee.type.unionId, callableType),
      callableType,
      () => `${ts.getTextOfNode(access)} is not a function`,
    );
    const helper = inPlace
      ? null
      : lowerer.narrowedArmHelper(callee.type.unionId, callableType, locOf(access));
    if (inPlace) callee = inPlace;
    else if (helper !== null) {
      callee = lowerer.checkedNarrowCall(helper, callee, callableType, locOf(access));
    }
  }
  if (callee?.type.kind === "func") {
    // A field holding a function that reads `arguments` or takes a rest
    // parameter of untyped values: its compiled body takes one hidden
    // argument array, which a typed caller passes natively after the
    // declared parameters — the same ABI a variadic record field's call
    // uses. A JavaScript caller keeps the boxed thunk below, so its arity
    // stays Node's.
    if (
      callee.type.rest === true &&
      callee.type.restAbi === undefined &&
      !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      !call.arguments.nodes.some(ts.isSpreadElement)
    ) {
      const nativeArgs = checkedRestCallArgs(lowerer, call, callee.type, loc);
      if (nativeArgs)
        return finish({
          kind: "callValue",
          callee,
          ...receiver,
          args: nativeArgs,
          type: callee.type.ret,
          loc,
        });
    }
    if (
      ((callee.type.rest === true && callee.type.restAbi === undefined) ||
        call.arguments.nodes.length > callee.type.params.length) &&
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      lowerer.dynConvertible(callee.type)
    ) {
      const boxed: IrExpr = { kind: "dynFrom", value: callee, type: DYN, loc };
      const spread = lowerSpreadArgsCall(lowerer, call, boxed, loc);
      if (spread?.kind === "dynCall") return finish({ ...spread, ...receiver });
      const args = call.arguments.nodes.map((arg) => islandArgument(lowerer, arg));
      return finish({
        kind: "dynCall",
        callee: boxed,
        ...receiver,
        calleeName: v8CalleeText(access),
        args,
        type: DYN,
        loc,
      });
    }
    const args = completeFuncValueArgs(lowerer, call, callee.type, locOf(call));
    return finish({ kind: "callValue", callee, ...receiver, args, type: callee.type.ret, loc });
  }
  if (callee?.type.kind === "dyn") {
    if (call.arguments.nodes.some((a) => ts.isSpreadElement(a))) {
      lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
    }
    const args = call.arguments.nodes.map((a) => lowerer.lowerExprExpecting(a, DYN));
    return finish({
      kind: "dynCall",
      callee,
      ...receiver,
      calleeName: v8CalleeText(access),
      args,
      type: DYN,
      loc,
    });
  }
  return null;
}

/** `obj.method(args)` — whole-program devirtualization decides the form:
 * a method some strict subclass of the receiver's STATIC class overrides
 * must dispatch on the dynamic class (`virtualCall`, through the vtable);
 * everything else — standalone classes, non-overridden methods, leaf
 * receivers — stays a direct `call` of the nearest declaration, exactly
 * as before inheritance existed. */
export function lowerObjectMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  /** The receiver, already evaluated into a local (the declared arm of a
   * call on an instance whose prototype may have been replaced). */
  staged?: IrExpr,
): IrExpr | null {
  // A member of an Array subclass called on an array value tests the
  // array's class after the call's arguments, as Node finds a missing
  // method only when it calls it.
  const deferred: DeferredArrayClassCheck[] = [];
  const result = lowerObjectMethodCallOn(lowerer, call, access, deferred, staged);
  const check = deferred[0];
  return result === null || check === undefined
    ? result
    : applyDeferredArrayClassCheck(lowerer, result, check);
}

function lowerObjectMethodCallOn(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  deferred: DeferredArrayClassCheck[],
  staged: IrExpr | undefined,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  let mappedReceiver =
    lowerer.receiverTypeOverrides.get(access.expression) ??
    structuralReadType(lowerer, access.expression) ??
    lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  // EventEmitter's static side (the class, a value of it, or the events
  // module, which is the class) keeps its static surface on the emitter
  // dispatch (`EventEmitter.setMaxListeners(n)`), which tells the statics
  // apart by the receiver's construct signatures. The stream classes
  // inherit the same statics.
  if (mappedReceiver?.kind === "classval" && mappedReceiver.className === RUNTIME_EMITTER_CLASS) {
    mappedReceiver = { kind: "object", className: RUNTIME_EMITTER_CLASS };
  }
  // A specialized JS parameter can expose a native field whose checker
  // type still belongs to the unspecialized body (plane.normal.dot()).
  // Use the lowered receiver's representation and retain its evaluation.
  const probe =
    mappedReceiver?.kind !== "object" &&
    (lowerer.implicitParamTypes !== null ||
      lowerer.classImplementedProtocol(lowerer.typeOf(access.expression)) ||
      ts.isNewExpression(access.expression) ||
      isJsSourceFile(ts.getSourceFileOfNode(call)))
      ? ts.isNewExpression(access.expression)
        ? lowerer.lowerExpr(access.expression)
        : tryLowerExpression(lowerer, access.expression)
      : null;
  const specializedReceiver =
    probe?.type.kind === "object" ||
    (probe?.type.kind === "union" &&
      lowerer.unions.get(probe.type.unionId)?.arms.some((arm) => arm.kind === "object"))
      ? probe
      : null;
  if (specializedReceiver) mappedReceiver = specializedReceiver.type;
  // A member declared by a class that extends Array, called on an instance
  // (whose type maps to its array): the class's own method.
  const arrayClassOwner =
    mappedReceiver?.kind === "array" ? arrayClassMemberOwner(lowerer, access) : null;
  if (arrayClassOwner !== null)
    mappedReceiver = { kind: "object", className: arrayClassOwner.def.name };
  if (mappedReceiver?.kind === "union") {
    const dispatched =
      lowerUnionObjectMethodCall(lowerer, call, access, mappedReceiver) ??
      lowerUnionObjectDynFieldCall(lowerer, call, access, mappedReceiver);
    if (dispatched) return dispatched;
    const arms = lowerer.unions.get(mappedReceiver.unionId)?.arms;
    if (
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      arms?.every(
        (arm) => arm.kind === "object" && !lowerer.classes.get(arm.className)?.def.runtime,
      ) &&
      lowerer.dynConvertible(mappedReceiver)
    ) {
      return lowerDynReceiverMethodCall(lowerer, call, access);
    }
  }
  const receiverIr =
    mappedReceiver?.kind === "object"
      ? mappedReceiver
      : mappedReceiver?.kind === "union"
        ? (() => {
            const arms = lowerer.unions.get(mappedReceiver.unionId)?.arms ?? [];
            const objects = arms.filter((arm): boolean => arm.kind === "object");
            const object = objects[0];
            return objects.length === 1 &&
              object?.kind === "object" &&
              arms.every((arm) => arm.kind === "object" || isUnitType(arm))
              ? object
              : null;
          })()
        : null;
  if (receiverIr === null) return null;
  const lowerReceiver = (): IrExpr => {
    if (staged !== undefined) return staged;
    if (arrayClassOwner !== null)
      return arrayClassReceiver(
        lowerer,
        arrayClassOwner,
        lowerer.lowerExpr(access.expression),
        access.expression,
        access.name.text,
        "read",
        deferred,
      );
    const receiver = specializedReceiver ?? lowerer.lowerExpr(access.expression);
    const optional = lowerer.runtimeOptionalPropertyReceiver(
      access.expression,
      receiver,
      receiverIr,
      access.name.text,
    );
    if (optional !== null) return optional;
    if (receiver.type.kind === "union") {
      const helper = lowerer.narrowedArmHelper(
        receiver.type.unionId,
        receiverIr,
        locOf(access.expression),
      );
      if (helper !== null)
        return lowerer.checkedNarrowCall(helper, receiver, receiverIr, locOf(access.expression));
    }
    return receiver.type.kind === "dyn"
      ? lowerer.coerceInto(access.expression, receiver, receiverIr)
      : receiver;
  };
  const info =
    lowerer.classes.get(receiverIr.className) ?? lowerer.flushDeferredClass(receiverIr.className);
  const found = info ? lowerer.findMethodOn(info, access.name.text) : null;
  // A prototype member a linked module installed and the program writes
  // again: read it from the receiver at the call, as JavaScript does
  // (prototype-augmentation.ts).
  if (
    info !== undefined &&
    info.installedMethods?.has(access.name.text) &&
    lowerer.observedInstalledMembers.has(`${info.def.name}\0${access.name.text}`)
  ) {
    const installed = lowerObservedInstalledMemberCall(lowerer, call, access);
    if (installed !== null) return installed;
  }
  // A member the class refused (class-member-refusals.ts): this call is a
  // statically visible use of it.
  if (found) checkRefusedMemberUse(lowerer, found.declarer, access.name.text, access.name);
  // An instance of a class a setPrototypeOf call may reprototype: once one
  // has another prototype, the call on it looks the method up through that
  // prototype, as JavaScript does. Every other instance makes the declared
  // call, and nothing is boxed until some instance's prototype changes.
  if (info && found && staged === undefined && mayReplacePrototype(lowerer, info)) {
    const loc = locOf(call);
    const receiver = lowerReceiver();
    const local = lowerer.declareHiddenLocal("%reprototypedReceiver", receiver.type);
    const value = varRef(local.id, receiver.type, loc);
    const declared = lowerObjectMethodCall(lowerer, call, access, value);
    if (declared === null) return null;
    const boxed = (): IrExpr => lowerer.coerceToExpected(value, DYN);
    // The method the instance's prototype answers, called with the
    // instance as its receiver; a spread argument drains its iterable as
    // the call does.
    const spreads: { arg: number; what: string }[] = [];
    const dynamic: IrExpr = {
      kind: "dynCall",
      callee: {
        kind: "dynKeyGet",
        value: boxed(),
        key: { kind: "strLit", value: access.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      receiver: boxed(),
      calleeName: ts.getTextOfNode(access),
      args: call.arguments.nodes.map((argument, index) => {
        if (!ts.isSpreadElement(argument)) return lowerer.lowerExprExpecting(argument, DYN);
        const spelling = ts.getTextOfNode(argument.expression);
        spreads.push({ arg: index, what: spelling });
        return checkedIterableSpread(
          lowerer,
          lowerer.lowerExpr(argument.expression),
          spelling,
          loc,
        );
      }),
      ...(spreads.length > 0 ? { spreads } : {}),
      type: DYN,
      loc,
    };
    const replaced: IrExpr = {
      kind: "logical",
      op: "&&",
      left: { kind: "libCall", fn: "dyn.prototypesReplaced", args: [], type: BOOL, loc },
      right: { kind: "libCall", fn: "dyn.prototypeReplaced", args: [boxed()], type: BOOL, loc },
      type: BOOL,
      loc,
    };
    const result: IrExpr =
      declared.type.kind === "void"
        ? {
            kind: "ternary",
            cond: replaced,
            then: dynamic,
            else_: {
              kind: "seqExpr",
              stmts: [{ kind: "exprStmt", expr: declared, loc }],
              result: dynUndefinedExpr(loc),
              type: DYN,
              loc,
            },
            type: DYN,
            loc,
          }
        : {
            kind: "ternary",
            cond: replaced,
            then: lowerer.coerceToExpected(dynamic, declared.type),
            else_: declared,
            type: declared.type,
            loc,
          };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
      result,
      type: result.type,
      loc,
    };
  }
  // The zlib stream members (flush/params/close/reset) are declared on
  // the zlib classes; their receivers are runtime Transform streams.
  if (
    info &&
    !found &&
    ZLIB_STREAM_METHODS.has(access.name.text) &&
    isZlibStreamMember(lowerer, access)
  ) {
    return lowerZlibStreamMethodCall(lowerer, call, access);
  }
  // fs.ReadStream / fs.WriteStream's close(cb?): declared on the fs
  // classes; their receivers are runtime Readable / Writable streams.
  if (info && !found && isFsStreamMember(lowerer, access)) {
    const member = lowerFsStreamMethodCall(lowerer, call, access);
    if (member) return member;
  }
  // The stream surface: API-named calls on stream-rooted receivers
  // lower through the stream spoke (checked before the emitter surface
  // — the two member sets are disjoint, but streams root at the emitter
  // so both guards would pass an emitter-named call).
  if (
    info &&
    !found &&
    (STREAM_API_MEMBERS.has(access.name.text) ||
      STREAM_OPERATORS.has(access.name.text) ||
      access.name.text === "compose") &&
    streamSidesOf(lowerer, info) !== null
  ) {
    const stream = lowerStreamMethodCall(lowerer, call, access, info);
    if (stream) return stream;
  }
  if (!found) {
    const asyncDestroy = lowerEventEmitterAsyncResourceMethodCall(lowerer, call, access);
    if (asyncDestroy !== null) return asyncDestroy;
  }
  // The EventEmitter surface: API-named calls on emitter-rooted
  // receivers lower through the emitter spoke (subclass members with
  // these names are fenced at collection, so `found` never shadows).
  if (
    info &&
    !found &&
    (EMITTER_API_MEMBERS.has(access.name.text) ||
      // A static with no instance twin (events.getEventListeners).
      (access.name.text === "getEventListeners" &&
        lowerer.checker.getConstructSignatures(lowerer.typeOf(access.expression)).length > 0)) &&
    emitterRooted(lowerer, info)
  ) {
    return lowerEmitterMethodCall(lowerer, call, access, info);
  }
  // The inherited EventTarget/Event methods of a class rooted at those
  // runtime bases (subclass members with these names are fenced).
  if (info && !found && eventTargetApiMethod(info, access.name.text)) {
    return lowerEventTargetMethodCall(lowerer, call, access, info, lowerReceiver());
  }
  // The Date methods a class declared `extends Date` does not declare.
  if (info && !found && dateRootOf(info) && isDatePrototypeMethod(access.name.text)) {
    return lowerInheritedDateMethodCall(lowerer, call, access.name.text, info, lowerReceiver());
  }
  // GENERIC methods (own type parameters) never enter the methods table:
  // they monomorphize per call site and dispatch statically
  // (lowerClassGenericMethodCall has the exactness rules).
  if (info && !found) {
    const gfound = findGenericMethodOn(lowerer, info, access.name.text);
    if (gfound)
      return lowerClassGenericMethodCall(lowerer, call, access, info, gfound, lowerReceiver());
  }
  // A field in call position (`this.cb()`): the call of the field's value.
  if (info && !found) {
    const fieldType = info.fields.get(access.name.text);
    if (fieldType) return lowerFieldValueCall(lowerer, call, access, fieldType);
    if (
      isJsSourceFile(ts.getSourceFileOfNode(call)) &&
      !info.def.runtime &&
      !info.builtinError &&
      !info.builtinEmitter &&
      !info.builtinStream
    ) {
      const loc = locOf(call);
      const value = lowerReceiver();
      const local = lowerer.declareHiddenLocal("%callReceiver", value.type);
      const reference: IrExpr = { kind: "varRef", localId: local.id, type: value.type, loc };
      const receiver = lowerer.coerceToExpected(reference, DYN);
      const callee: IrExpr = {
        kind: "dynKeyGet",
        value: receiver,
        key: { kind: "strLit", value: access.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
      const spread = call.arguments.nodes.some(ts.isSpreadElement)
        ? lowerSpreadArgsCall(lowerer, call, callee, loc)
        : null;
      if (spread && spread.kind !== "dynCall")
        lowerer.unsupported("SC1090", call, "native property call spread arguments");
      const result: IrExpr =
        spread !== null
          ? { ...spread, receiver }
          : {
              kind: "dynCall",
              callee,
              receiver,
              calleeName: v8CalleeText(access),
              args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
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
    return null;
  }
  if (!info || !found) return null;
  const method = access.name.text;
  if (isClassCallback(lowerer, info, method)) {
    const loc = locOf(call);
    const receiver = lowerReceiver();
    const local = lowerer.declareHiddenLocal("%callbackReceiver", receiver.type);
    const value: IrExpr = { kind: "varRef", localId: local.id, type: receiver.type, loc };
    const virtual = lowerer.overrideBelow(info, method);
    // The nearest declaration is a TypeScript override declaring parameters
    // past the inherited slot arity, with nothing below it: the unchanged
    // method is that override, so its native call enters the override's own
    // body under its declared parameter list, as the ordinary call below
    // does. A replaced slot still takes the dynamic call with every argument.
    const widened = found.declarer.returnAdapters?.get(method);
    const own =
      widened !== undefined &&
      !virtual &&
      widened.params.length !== found.sig.params.length &&
      !(found.declarer.decl && isJsSourceFile(ts.getSourceFileOfNode(found.declarer.decl)))
        ? widened
        : null;
    const args = lowerer.completeArgs(
      call.arguments.nodes,
      own?.params ?? found.sig.params,
      loc,
      call,
    );
    if (virtual) lowerer.noteVirtualEdge(info, method);
    else lowerer.noteEdge(`%${found.declarer.def.name}.${method}`);
    const fallback: IrExpr = virtual
      ? {
          kind: "virtualCall",
          className: info.def.name,
          method,
          args: [lowerer.upcastTo(value, info.def.name), ...args],
          type: found.sig.ret,
          loc,
        }
      : {
          kind: "call",
          callee: `%${found.declarer.def.name}.${method}${own ? "$own" : ""}`,
          args: [lowerer.upcastTo(value, found.declarer.def.name), ...args],
          type: own?.ret ?? found.sig.ret,
          loc,
        };
    // The declaring class's original value, built with the observed slot.
    // An override below (a virtual call) keeps the dynamic call: a slot
    // reassigned to an ancestor's method must not reach the override. So do
    // methods declared in unchecked JavaScript, whose results are inferred,
    // and calls with a spread argument: the dynamic call drains the spread
    // through the iterator's current `next`, which may be a replacement.
    const declarerFile = found.declarer.decl ? ts.getSourceFileOfNode(found.declarer.decl) : null;
    const original =
      virtual ||
      call.arguments.nodes.some(ts.isSpreadElement) ||
      !declarerFile ||
      (isJsSourceFile(declarerFile) && !lowerer.checkedJsFile(declarerFile))
        ? undefined
        : {
            originalId: (): string | undefined => found.declarer.prototypeOriginals?.get(method),
            directCall: (): IrExpr => fallback,
          };
    const result = classCallbackCall(
      lowerer,
      value,
      method,
      call.arguments.nodes,
      fallback,
      loc,
      ts.getTextOfNode(access),
      original,
      // The declared dispatch answers while nothing is replaced, for the
      // calls whose dynamic form is not chosen for another reason (a spread
      // argument, an inferred JavaScript result).
      call.arguments.nodes.some(ts.isSpreadElement) ||
        !declarerFile ||
        (isJsSourceFile(declarerFile) && !lowerer.checkedJsFile(declarerFile))
        ? undefined
        : info,
    );
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
      result,
      type: result.type,
      loc,
    };
  }
  // An ABSTRACT nearest declaration with no concrete override below the
  // static class. In a program that constructs an instance (tsc makes
  // instantiable subclasses implement, and their declarations flip
  // overrideBelow) the call is a virtual dispatch. Here the abstract
  // declaration emits no prototype member, so the callee is the nearest
  // implementation above it, or `undefined` when no class in the chain
  // implements the method.
  const target =
    found.sig.abstract === true && !lowerer.overrideBelow(info, method)
      ? findImplementationOn(lowerer, found.declarer.base, method)
      : found;
  if (!target) {
    if (builtinSuppliesMethod(lowerer, found.declarer, method))
      refuseBuiltinBehindAbstract(lowerer, call, method);
    return abstractMethodCall(lowerer, call, access, found.sig.ret, lowerReceiver(), locOf(call));
  }
  if (target !== found && isClassCallback(lowerer, target.declarer, method)) {
    // The inherited implementation's slot is read or replaced as a value
    // somewhere in the program, so its callers keep the dynamic call,
    // which this receiver's abstract re-declaration has no slot to make.
    lowerer.unsupported(
      "SC1090",
      call,
      `calls of '${method}' through an abstract re-declaration whose inherited implementation is also used as a prototype value`,
    );
  }
  if (target.declarer.builtinError) {
    return errorToStringCall(lowerer, lowerReceiver());
  }
  // The static receiver's nearest declaration is an override adapted to
  // the inherited ABI, and nothing below overrides it: call its body
  // directly under its declared signature (exact parameters and result).
  // The slot function stays reachable; it lifts the body.
  const adapted = target.declarer.returnAdapters?.get(method);
  // A TypeScript override's own entry answers its declared result. A
  // JavaScript body's result is inferred, so its callers keep the slot,
  // EXCEPT when the override declares parameters past the inherited
  // arity: the slot cannot carry them, and a call on the declaring class
  // reaches that body in Node. Such a call converts the inferred result
  // into the inherited type at the call site, which is the conversion the
  // slot would have performed.
  const declarerDecl = target.declarer.decl;
  const jsDeclarer = declarerDecl !== null && isJsSourceFile(ts.getSourceFileOfNode(declarerDecl));
  const pastArity = adapted !== undefined && adapted.params.length > target.sig.params.length;
  if (adapted && (!jsDeclarer || pastArity) && !lowerer.overrideBelow(info, method)) {
    lowerer.noteEdge(`%${target.declarer.def.name}.${method}`);
    const receiver = lowerReceiver();
    const args = lowerer.completeArgs(call.arguments.nodes, adapted.params, locOf(call), call);
    const own: IrExpr = {
      kind: "call",
      callee: `%${target.declarer.def.name}.${method}$own`,
      args: [lowerer.upcastTo(receiver, target.declarer.def.name), ...args],
      type: adapted.ret,
      loc: locOf(call),
    };
    return jsDeclarer ? lowerer.coerceInto(call, own, target.sig.ret) : own;
  }
  if (lowerer.overrideBelow(info, method)) lowerer.noteVirtualEdge(info, method);
  else lowerer.noteEdge(`%${target.declarer.def.name}.${method}`);
  const receiver = lowerReceiver();
  // The nearest declaration is an override with FEWER parameters than the
  // slot, and a subclass overrides it again: the call was checked against
  // the shorter list, and the virtual slot still takes every inherited
  // argument. Each dropped one travels as the omitted value (what a deeper
  // override that declares it again receives in Node); a slot parameter
  // that cannot hold it has nothing to pass.
  const slotParams =
    adapted &&
    adapted.params.length < target.sig.params.length &&
    !(declarerDecl && isJsSourceFile(ts.getSourceFileOfNode(declarerDecl)))
      ? target.sig.params.map((p, i): ParamShape => {
          if (i < adapted.params.length) return p;
          if (p.mode === "omittable") return p;
          if (omittedArgFor(lowerer, p.type, locOf(call)) === null)
            lowerer.unsupported(
              "SC1090",
              call,
              `calling '${method}' through a class whose override declares fewer parameters than the inherited method while a subclass overrides it again (the inherited parameter ${i + 1} has no omitted value to pass through the slot)`,
            );
          return { type: p.type, mode: "omittable" };
        })
      : target.sig.params;
  // A call checked against a closed interface whose one implementing class
  // declares fewer parameters: the class is the interface's storage, but the
  // call site was checked against the interface's parameter list. Evaluate
  // the extra arguments (JavaScript evaluates them, then the function
  // ignores what it does not declare) and call the method with its own
  // parameters.
  const closedReceiver =
    adapted === undefined ? lowerer.closedProtocolType(lowerer.typeOf(access.expression)) : null;
  const extra =
    closedReceiver?.kind === "object"
      ? spreadCompletedArgTypes(lowerer, call.arguments.nodes, slotParams.length)
      : null;
  const callArgs =
    extra !== null && extra.length > 0
      ? [...slotParams, ...extra.map((type): ParamShape => ({ type, mode: "required" }))]
      : slotParams;
  const args = lowerer.completeArgs(call.arguments.nodes, callArgs, locOf(call), call);
  const invoke = (recv: IrExpr, supplied: IrExpr[]): IrExpr => {
    if (lowerer.overrideBelow(info, method)) {
      return reconcileOverloadReturn(lowerer, call, {
        kind: "virtualCall",
        className: info.def.name,
        method,
        args: [lowerer.upcastTo(recv, info.def.name), ...supplied],
        type: target.sig.ret,
        loc: locOf(call),
      });
    }
    return reconcileOverloadReturn(lowerer, call, {
      kind: "call",
      callee: `%${target.declarer.def.name}.${method}`,
      args: [lowerer.upcastTo(recv, target.declarer.def.name), ...supplied],
      type: target.sig.ret,
      loc: locOf(call),
    });
  };
  if (extra === null || extra.length === 0) return invoke(receiver, args);
  // Evaluate the receiver and every argument exactly once, in source order,
  // then pass only the parameters the method declares. The closure's hidden
  // locals carry the resolved values across the argument side effects.
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  const receiverLocal = lowerer.declareHiddenLocal("%callReceiver", receiver.type);
  stmts.push({ kind: "varDecl", localId: receiverLocal.id, init: receiver, loc });
  const saved = args.map((arg) => {
    const local = lowerer.declareHiddenLocal("%callArg", arg.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: arg, loc: arg.loc });
    return varRef(local.id, arg.type, arg.loc);
  });
  const result = invoke(
    varRef(receiverLocal.id, receiver.type, loc),
    saved.slice(0, slotParams.length),
  );
  return { kind: "seqExpr", stmts, result, type: result.type, loc };
}

/** A direct call of an abstract method with no implementation below the
 * receiver's static class — `this.count()` inside the abstract class, or a
 * base-typed receiver in a program that constructs no subclass.
 *
 * An abstract declaration emits no prototype function, so in JavaScript the
 * callee reads `undefined`. The receiver and the arguments that were WRITTEN
 * evaluate first, in source order (JavaScript's ArgumentListEvaluation), and
 * the call then throws Node's "<callee> is not a function" TypeError. The
 * abstract signature's defaults never run: no function exists to fill them. */
function abstractMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  callee: ts.Node,
  ret: IrType,
  receiver: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const effects: IrExpr[] = [receiver];
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) {
    // The spread packs (and drains) the written arguments; a non-iterable
    // spread throws Node's TypeError here, before the call.
    effects.push(lowerer.completeArgs(args, [{ type: DYN, mode: "dynRest" }], loc, call)[0]!);
  } else {
    for (const arg of args) effects.push(lowerer.lowerExpr(arg));
  }
  return throwAfterEach(
    effects,
    throwTypeError(
      { kind: "strLit", value: `${v8CalleeText(callee)} is not a function`, type: STRING, loc },
      ret,
      loc,
    ),
    loc,
  );
}

/** A direct call through an abstract re-declaration that no program class
 * implements, of a method a built-in supplies above it (Object.prototype's
 * `toString`, `Array.prototype.join` under `extends Array`). The prototype
 * chain reaches the built-in's function, which the built-in call lowerings
 * do not answer for a name the class declares: the call is refused rather
 * than throwing a TypeError Node does not throw. */
function refuseBuiltinBehindAbstract(
  lowerer: Lowerer,
  call: ts.CallExpression,
  method: string,
): never {
  return lowerer.unsupported(
    "SC1090",
    call,
    `calls of the built-in method '${method}' through an abstract re-declaration that no class implements`,
  );
}

/** A method TypeScript proves callable on every arm of an unrelated class
 * union. Each runtime tag keeps its own direct/virtual dispatch; only the
 * completed argument ABI must agree. Results flow into the checker-selected
 * call type through the ordinary wrap/retag/width machinery. */
function lowerUnionObjectMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiverT: IrType & { kind: "union" },
): IrExpr | null {
  const def = lowerer.unions.get(receiverT.unionId);
  if (!def || def.arms.length < 2 || !def.arms.every((arm) => arm.kind === "object")) return null;
  const method = access.name.text;
  const plans: {
    arm: IrType & { kind: "object" };
    info: ClassInfo;
    found: NonNullable<ReturnType<Lowerer["findMethodOn"]>>;
  }[] = [];
  for (const arm of def.arms as (IrType & { kind: "object" })[]) {
    const info = lowerer.classes.get(arm.className) ?? lowerer.flushDeferredClass(arm.className);
    if (!info) return null;
    const found = lowerer.findMethodOn(info, method);
    if (!found) return null;
    if (found.sig.abstract === true && !lowerer.overrideBelow(info, method)) return null;
    plans.push({ arm, info, found });
  }
  // The widest arm's parameters name the helper's argument slots. An arm
  // may take fewer (JavaScript ignores the extra arguments the call site
  // evaluated); its own parameters must match the prefix.
  const shapes = [
    ...plans.reduce(
      (widest, plan) =>
        plan.found.sig.params.length > widest.length ? plan.found.sig.params : widest,
      plans[0]!.found.sig.params,
    ),
  ];
  // The interface method may declare parameters no arm names (every
  // implementation takes fewer). The call still evaluates and passes them;
  // the helper takes the call's own argument types and each arm ignores the
  // slots it does not declare. A fixed tuple spread names its slots at
  // compile time, so it pads like positional arguments; a runtime-length
  // spread has no slot to pad and keeps the checked dispatch.
  const supplied = spreadCompletedArgTypes(lowerer, call.arguments.nodes, shapes.length);
  if (supplied === null) return null;
  for (const type of supplied) shapes.push({ type, mode: "required" });
  if (plans.some((plan) => isClassCallback(lowerer, plan.info, method))) {
    const loc = locOf(call);
    const local = lowerer.declareHiddenLocal("%unionMethodReceiver", DYN);
    const receiver = varRef(local.id, DYN, loc);
    const callee: IrExpr = {
      kind: "dynKeyGet",
      value: receiver,
      key: { kind: "strLit", value: method, type: STRING, loc },
      type: DYN,
      loc,
    };
    const spread = call.arguments.nodes.some(ts.isSpreadElement)
      ? lowerSpreadArgsCall(lowerer, call, callee, loc)
      : null;
    if (spread && spread.kind !== "dynCall")
      lowerer.unsupported("SC1090", call, "union method spread arguments");
    const value: IrExpr =
      spread !== null
        ? { ...spread, receiver }
        : {
            kind: "dynCall",
            callee,
            receiver,
            calleeName: v8CalleeText(access),
            args: call.arguments.nodes.map((arg) => islandArgument(lowerer, arg)),
            type: DYN,
            loc,
          };
    const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
    const result =
      resultT && !isUnitType(resultT) ? lowerer.coerceToExpected(value, resultT) : value;
    return {
      kind: "seqExpr",
      stmts: [
        {
          kind: "varDecl",
          localId: local.id,
          init: lowerer.coerceInto(access.expression, lowerer.lowerExpr(access.expression), DYN),
          loc,
        },
      ],
      result,
      type: result.type,
      loc,
    };
  }
  if (!plans.every((plan) => paramsArePrefix(shapes, plan.found.sig.params))) return null;
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (!resultT || isUnitType(resultT)) return null;
  const loc = locOf(call);
  const receiver = lowerer.coerceInto(
    access.expression,
    lowerer.lowerExpr(access.expression),
    receiverT,
  );
  const args = lowerer.completeArgs(call.arguments.nodes, shapes, loc, call);
  const helper = unionObjectMethodHelper(
    lowerer,
    call,
    receiverT,
    method,
    plans,
    shapes,
    resultT,
    loc,
  );
  return { kind: "call", callee: helper, args: [receiver, ...args], type: resultT, loc };
}

function paramAbiEqual(shape: ParamShape, other: ParamShape): boolean {
  return (
    typeEquals(shape.type, other.type) &&
    (shape.mode === other.mode ||
      (shape.type.kind === "dyn" &&
        (shape.mode === "required" || shape.mode === "omittable") &&
        (other.mode === "required" || other.mode === "omittable")))
  );
}

/** Whether `short` is the leading parameter list of `long`: an arm that
 * declares fewer parameters ignores the call's extra arguments. */
function paramsArePrefix(long: readonly ParamShape[], short: readonly ParamShape[]): boolean {
  return (
    short.length <= long.length &&
    short.every((shape, i) => {
      const other = long[i];
      return other !== undefined && paramAbiEqual(other, shape);
    })
  );
}

/** The JS-class sibling of union method dispatch: every arm stores the
 * named callable in a checked-dynamic field. A helper selects and retains
 * the field value before the dynCall evaluates its source arguments, so an
 * argument that overwrites the field cannot change this invocation. */
function lowerUnionObjectDynFieldCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiverT: IrType & { kind: "union" },
): IrExpr | null {
  const def = lowerer.unions.get(receiverT.unionId);
  if (!def || def.arms.length < 2 || !def.arms.every((arm) => arm.kind === "object")) return null;
  const field = access.name.text;
  const plans: { arm: IrType & { kind: "object" }; info: ClassInfo }[] = [];
  for (const arm of def.arms as (IrType & { kind: "object" })[]) {
    const info = lowerer.classes.get(arm.className);
    if (!info || info.fields.get(field)?.kind !== "dyn") return null;
    plans.push({ arm, info });
  }
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  const loc = locOf(call);
  const receiver = lowerer.coerceInto(
    access.expression,
    lowerer.lowerExpr(access.expression),
    receiverT,
  );
  const key = `${receiverT.unionId}:dyn-field:${field}`;
  const receiverLocal = lowerer.declareHiddenLocal("%unionCallReceiver", receiverT);
  const receiverRef = varRef(receiverLocal.id, receiverT, loc);
  let helper = lowerer.unionCallHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%union.call", key);
    lowerer.unionCallHelpers.set(key, helper);
    const receiverRef = varRef("this.0", receiverT, loc);
    const branch = (plan: (typeof plans)[number]): IrStmt[] => {
      const concrete: IrExpr = {
        kind: "unionNarrow",
        unionId: receiverT.unionId,
        tag: lowerer.armTag(receiverT.unionId, plan.arm),
        value: receiverRef,
        type: plan.arm,
        loc,
      };
      return [
        {
          kind: "return",
          value: {
            kind: "fieldGet",
            obj: concrete,
            className: plan.info.def.name,
            field,
            type: DYN,
            loc,
          },
          loc,
        },
      ];
    };
    let body = branch(plans[plans.length - 1]!);
    for (let i = plans.length - 2; i >= 0; i--) {
      const plan = plans[i]!;
      body = [
        {
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: receiverT.unionId,
            tag: lowerer.armTag(receiverT.unionId, plan.arm),
            negated: false,
            value: receiverRef,
            type: BOOL,
            loc,
          },
          then: branch(plan),
          else_: body,
          loc,
        },
      ];
    }
    const params: IrParam[] = [{ localId: "this.0", name: "this", type: receiverT }];
    const locals: IrLocal[] = params.map((param) => ({
      id: param.localId,
      name: param.name,
      type: param.type,
      mutable: false,
    }));
    lowerer.liftedFns.push({ name: helper, params, returnType: DYN, locals, body, loc });
  }
  const callee: IrExpr = { kind: "call", callee: helper, args: [receiverRef], type: DYN, loc };
  const args = call.arguments.nodes.map((arg) => islandArgument(lowerer, arg));
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: receiverLocal.id, init: receiver, loc }],
    result: {
      kind: "dynCall",
      callee,
      receiver: lowerer.coerceToExpected(receiverRef, DYN),
      calleeName: v8CalleeText(access),
      args,
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

function unionObjectMethodHelper(
  lowerer: Lowerer,
  sourceCall: ts.CallExpression,
  receiverT: IrType & { kind: "union" },
  method: string,
  plans: {
    arm: IrType & { kind: "object" };
    info: ClassInfo;
    found: NonNullable<ReturnType<Lowerer["findMethodOn"]>>;
  }[],
  shapes: readonly ParamShape[],
  resultT: IrType,
  loc: SrcLoc,
): string {
  const key = `${receiverT.unionId}:${method}:${shapes.map((shape) => `${shape.mode}:${typeKey(shape.type)}`).join(",")}:${typeKey(resultT)}`;
  const existing = lowerer.unionCallHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%union.call", key);
  lowerer.unionCallHelpers.set(key, name);
  // A probe that catches a refusal while the body lowers must not leave
  // the name registered for a helper that was never emitted.
  try {
    lowerer.liftedFns.push(
      unionObjectMethodFunction(
        lowerer,
        name,
        sourceCall,
        receiverT,
        method,
        plans,
        shapes,
        resultT,
        loc,
      ),
    );
  } catch (e) {
    lowerer.unionCallHelpers.delete(key);
    throw e;
  }
  return name;
}

function unionObjectMethodFunction(
  lowerer: Lowerer,
  name: string,
  sourceCall: ts.CallExpression,
  receiverT: IrType & { kind: "union" },
  method: string,
  plans: {
    arm: IrType & { kind: "object" };
    info: ClassInfo;
    found: NonNullable<ReturnType<Lowerer["findMethodOn"]>>;
  }[],
  shapes: readonly ParamShape[],
  resultT: IrType,
  loc: SrcLoc,
): IrFunction {
  const receiver = varRef("this.0", receiverT, loc);
  const argRefs = shapes.map((shape, i) => varRef(`a.${i}`, shape.type, loc));
  const branch = (plan: (typeof plans)[number]): IrStmt[] => {
    const concrete: IrExpr = {
      kind: "unionNarrow",
      unionId: receiverT.unionId,
      tag: lowerer.armTag(receiverT.unionId, plan.arm),
      value: receiver,
      type: plan.arm,
      loc,
    };
    // An arm that declares fewer parameters ignores the extra arguments the
    // call site already evaluated.
    const armArgs = argRefs.slice(0, plan.found.sig.params.length);
    let invoke: IrExpr;
    if (plan.found.declarer.builtinError) {
      invoke = errorToStringCall(lowerer, concrete);
    } else if (lowerer.overrideBelow(plan.info, method)) {
      lowerer.noteVirtualEdge(plan.info, method);
      invoke = {
        kind: "virtualCall",
        className: plan.info.def.name,
        method,
        args: [lowerer.upcastTo(concrete, plan.info.def.name), ...armArgs],
        type: plan.found.sig.ret,
        loc,
      };
    } else {
      lowerer.noteEdge(`%${plan.found.declarer.def.name}.${method}`);
      invoke = {
        kind: "call",
        callee: `%${plan.found.declarer.def.name}.${method}`,
        args: [lowerer.upcastTo(concrete, plan.found.declarer.def.name), ...armArgs],
        type: plan.found.sig.ret,
        loc,
      };
    }
    invoke = reconcileOverloadReturn(lowerer, sourceCall, invoke);
    const result = lowerer.coerceInto(sourceCall, invoke, resultT);
    return resultT.kind === "void"
      ? [
          { kind: "exprStmt", expr: result, loc },
          { kind: "return", value: null, loc },
        ]
      : [{ kind: "return", value: result, loc }];
  };
  let body = branch(plans[plans.length - 1]!);
  for (let i = plans.length - 2; i >= 0; i--) {
    const plan = plans[i]!;
    body = [
      {
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: receiverT.unionId,
          tag: lowerer.armTag(receiverT.unionId, plan.arm),
          negated: false,
          value: receiver,
          type: BOOL,
          loc,
        },
        then: branch(plan),
        else_: body,
        loc,
      },
    ];
  }
  const params: IrParam[] = [
    { localId: "this.0", name: "this", type: receiverT },
    ...shapes.map((shape, i) => ({ localId: `a.${i}`, name: `a${i}`, type: shape.type })),
  ];
  const locals: IrLocal[] = params.map((param) => ({
    id: param.localId,
    name: param.name,
    type: param.type,
    mutable: false,
  }));
  return { name, params, returnType: resultT, locals, body, loc };
}

/** The argument's lowered type for a message (what the static form saw),
 * or the checker's text when the argument itself does not lower. */
function loweredArgumentText(lowerer: Lowerer, arg: ts.Expression): string {
  const probed = tryLowerExpression(lowerer, arg);
  return probed !== null
    ? lowerer.fmt(probed.type)
    : lowerer.checker.typeToString(lowerer.checker.getTypeAtLocation(arg));
}

/** The static global number parsers (parseInt/parseFloat/isNaN/isFinite),
 * shared by the globals and their Number.* aliases. `call` blames arity
 * fences; null when the argument shape has no static form (the caller
 * reports the SC2012 refusal). */
export function lowerStaticNumberGlobal(
  lowerer: Lowerer,
  name: string,
  call: ts.CallExpression,
  args: readonly ts.Expression[],
  loc: SrcLoc,
): IrExpr | null {
  if (name === "parseInt" || name === "isNaN" || name === "isFinite") {
    const maxArgs = name === "parseInt" ? 2 : 1;
    if (args.length < 1 || args.length > maxArgs) {
      lowerer.noLowering(
        `${name} with ${args.length} argument${args.length === 1 ? "" : "s"}`,
        call,
      );
    }
    if (name === "isNaN" || name === "isFinite") {
      // The global's ToNumber turns a missing value into NaN, converts
      // strings, booleans and null, and calls valueOf/toString on objects.
      const x = lowerToNumberArgument(lowerer, args[0]!);
      const fn = name === "isNaN" ? "num.isNaN" : "number.isFinite";
      return { kind: "libCall", fn, args: [x], type: BOOL, loc };
    }
    const radix: IrExpr = args[1]
      ? lowerer.lowerExprExpecting(args[1], F64)
      : { kind: "numLit", value: 0, type: F64, loc };
    let optional = optionalCallValue(lowerer, args[0]!);
    let lowered: IrExpr | null = null;
    // A possibly-missing or untyped text in JavaScript (`parseInt(process.
    // env.PORT, 10)`): TypeScript rejects the call, Node parses the text
    // of whatever arrives ("undefined").
    if (optional === null && isJsSourceFile(ts.getSourceFileOfNode(call))) {
      const argT = lowerer.typeOf(args[0]!);
      const parts = argT.isUnionType() ? ts.constituentTypes(argT) : [argT];
      if (
        parts.some(
          (part) =>
            (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any)) !== 0,
        )
      ) {
        const raw = lowerer.lowerExpr(args[0]!);
        if (raw.type.kind === "union") {
          optional = raw;
          lowered = raw;
        } else {
          const text: IrExpr =
            raw.type.kind === "dyn"
              ? { kind: "libCall", fn: "dyn.toStringCoerce", args: [raw], type: STRING, loc }
              : lowerer.coerceInto(args[0]!, raw, STRING);
          return { kind: "libCall", fn: "num.parseInt", args: [text, radix], type: F64, loc };
        }
      }
    }
    if (optional?.type.kind === "union") {
      const def = lowerer.unions.get(optional.type.unionId);
      const stringTag = def?.arms.findIndex((arm) => arm.kind === "string") ?? -1;
      if (
        def &&
        stringTag >= 0 &&
        def.arms.every((arm) => arm.kind === "string" || isUnitType(arm))
      ) {
        const unionT = optional.type;
        const key = `parseInt.optional:${unionT.unionId}`;
        let helper = lowerer.valueHelpers.get(key);
        if (!helper) {
          helper = keyedHelperName(lowerer, "%parseInt.optional", key);
          lowerer.valueHelpers.set(key, helper);
          const value: IrExpr = { kind: "varRef", localId: "value.0", type: unionT, loc };
          const radixRef: IrExpr = { kind: "varRef", localId: "radix.0", type: F64, loc };
          const body: IrStmt[] = def.arms.flatMap((arm, tag): IrStmt[] =>
            isUnitType(arm)
              ? [
                  {
                    kind: "if",
                    cond: {
                      kind: "unionIsTag",
                      unionId: unionT.unionId,
                      tag,
                      negated: false,
                      value,
                      type: BOOL,
                      loc,
                    },
                    // parseInt(undefined, radix) parses the text
                    // "undefined" (a number from radix 31 up).
                    then: [
                      {
                        kind: "return",
                        value: {
                          kind: "libCall",
                          fn: "num.parseInt",
                          args: [
                            {
                              kind: "strLit",
                              value: arm.kind === "nullT" ? "null" : "undefined",
                              type: STRING,
                              loc,
                            },
                            radixRef,
                          ],
                          type: F64,
                          loc,
                        },
                        loc,
                      },
                    ],
                    else_: null,
                    loc,
                  },
                ]
              : [],
          );
          body.push({
            kind: "return",
            value: {
              kind: "libCall",
              fn: "num.parseInt",
              args: [
                {
                  kind: "unionNarrow",
                  unionId: unionT.unionId,
                  tag: stringTag,
                  value,
                  type: STRING,
                  loc,
                },
                radixRef,
              ],
              type: F64,
              loc,
            },
            loc,
          });
          lowerer.liftedFns.push({
            name: helper,
            params: [
              { localId: "value.0", name: "value", type: unionT },
              { localId: "radix.0", name: "radix", type: F64 },
            ],
            returnType: F64,
            locals: [
              { id: "value.0", name: "value", type: unionT, mutable: true },
              { id: "radix.0", name: "radix", type: F64, mutable: true },
            ],
            body,
            loc,
          });
        }
        return { kind: "call", callee: helper, args: [optional, radix], type: F64, loc };
      }
    }
    const s =
      lowered !== null
        ? lowerer.coerceInto(args[0]!, lowered, STRING)
        : lowerer.lowerExprExpecting(args[0]!, STRING);
    // parseInt(text.slice(start, end), radix) parses the range in place:
    // the runtime maps the UTF-16 bounds and reads the digits without
    // materializing the slice (the common id/value parse in line loops).
    if (
      s.kind === "strIntrinsic" &&
      (s.method === "slice" || s.method === "substring") &&
      s.receiver.type.kind === "string"
    )
      return {
        kind: "libCall",
        fn: "num.parseIntSlice",
        args: [
          s.receiver,
          s.args[0] ?? { kind: "numLit", value: 0, type: F64, loc },
          s.args[1] ?? { kind: "numLit", value: Infinity, type: F64, loc },
          { kind: "boolLit", value: s.method === "substring", type: BOOL, loc },
          radix,
        ],
        type: F64,
        loc,
      };
    return { kind: "libCall", fn: "num.parseInt", args: [s, radix], type: F64, loc };
  }
  // parseFloat takes one argument; Node ignores the rest after evaluating
  // them (`parseFloat(text, 10)`). Literal and identifier extras have
  // nothing to evaluate.
  if (
    name === "parseFloat" &&
    args.length > 1 &&
    args
      .slice(1)
      .every((arg) => ts.isNumericLiteral(arg) || ts.isStringLiteral(arg) || ts.isIdentifier(arg))
  )
    return lowerStaticNumberGlobal(lowerer, name, call, args.slice(0, 1), loc);
  // STATIC parseFloat over string arguments — parseInt's sibling
  // (num.parseFloat is ECMA 19.2.4's decimal-literal prefix parse in
  // scr_string.c). Other argument types retain their native coercion
  // checks or the SC2012 refusal. The probe never emits — lowering is IR
  // construction.
  if (name === "parseFloat" && args.length === 1) {
    const optional = optionalCallValue(lowerer, args[0]!);
    if (optional) {
      const parsed = lowerOptionalStringNumber(
        lowerer,
        optional,
        loc,
        "num.parseFloat",
        "parseFloat",
      );
      if (parsed) return parsed;
    }
    const probed = tryLowerExpression(lowerer, args[0]!);
    if (probed?.type.kind === "string") {
      return { kind: "libCall", fn: "num.parseFloat", args: [probed], type: F64, loc };
    }
    if (probed?.type.kind === "dyn") {
      return {
        kind: "libCall",
        fn: "num.parseFloat",
        args: [{ kind: "libCall", fn: "dyn.toStringCoerce", args: [probed], type: STRING, loc }],
        type: F64,
        loc,
      };
    }
  }
  return null;
}

/** `crypto.getRandomValues(view)` and `crypto.randomUUID()` on the
 * WebCrypto global or webcrypto. Other argument counts (JavaScript only)
 * invoke the dynamic object's method, which ignores extra arguments and
 * throws Node's missing-argument TypeError. */
function lowerWebCryptoMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const member = access.name.text;
  if (
    (member !== "getRandomValues" && member !== "randomUUID") ||
    call.questionDotToken ||
    access.questionDotToken ||
    !isWebCryptoReceiver(lowerer, access.expression)
  )
    return null;
  const args = call.arguments.nodes;
  if (member === "getRandomValues" && args.length === 1) {
    return lowerCryptoGetRandomValues(lowerer, call);
  }
  if (member === "randomUUID" && args.length === 0) {
    return { kind: "libCall", fn: "crypto.randomUUID", args: [], type: STRING, loc: locOf(call) };
  }
  if (args.some(ts.isSpreadElement)) return null;
  return {
    kind: "dynInvoke",
    recv: lowerer.lowerExprExpecting(access.expression, DYN),
    method: member,
    calleeName: v8CalleeText(access),
    args: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    type: DYN,
    loc: locOf(call),
  };
}

/** A then handler's promise-armed result (`.then(() => cached ?? load())`
 * typed `T | Promise<T>`, or a `Promise<void> | void` callback's result):
 * the lifted async body adopts the promise arm and fulfills with the
 * others, like `return u` in an async function. Null for other results. */
function maybePromiseHandlerResult(
  lowerer: Lowerer,
  call: ts.CallExpression,
  value: IrExpr,
  R: IrType,
): IrStmt | null {
  const mp = promiseArmedUnionOf(lowerer, value.type);
  if (!mp || promiseArmedUnionOf(lowerer, R)) return null;
  const stmt = maybePromiseReturnStmt(lowerer, value, mp, R, (e) => lowerer.coerceInto(call, e, R));
  if (stmt === null) {
    lowerer.unsupported(
      "SC1090",
      call,
      `then handlers returning '${lowerer.fmt(value.type)}' into '${lowerer.fmt(R)}' (an arm does not convert to the result)`,
    );
  }
  return stmt;
}

/** `view.m(args)` where `view` is a `Pick<C, K>` / `Omit<C, K>` view (inline
 * or through type aliases, classViewOf) of a
 * program class C and `m` is one of C's GENERIC methods (its overloads
 * included): generic methods have no dispatchable method value, so the
 * view's live receiver is extracted as the C instance it holds (a checked
 * extraction — a value of another class throws Node-style TypeError
 * text naming C) and the call monomorphizes statically against C, the
 * same lowering a C-typed receiver gets. Null for other receivers. */
function pickViewGenericMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recvTs: ts.Type,
): IrExpr | null {
  const view = classViewOf(lowerer.checker, recvTs);
  if (view === null) return null;
  const source = view.source;
  const symbol = source?.getSymbol();
  const info = symbol ? lowerer.classBySymbol.get(symbol) : undefined;
  if (!info || call.questionDotToken || access.questionDotToken) return null;
  const found = findGenericMethodOn(lowerer, info, access.name.text);
  if (!found) return null;
  const loc = locOf(access.expression);
  const lowered = lowerer.lowerExpr(access.expression);
  const instance: IrType = { kind: "object", className: info.def.name };
  // A view that statically holds an instance of another class (a
  // structurally compatible one) calls that class's method in Node, not
  // C's: the call is refused rather than extracted as a C instance.
  if (
    lowered.type.kind === "object" &&
    lowered.type.className !== info.def.name &&
    !lowerer.isSubclassOf(lowered.type.className, info.def.name)
  ) {
    lowerer.unsupported(
      "SC1090",
      access,
      `calling the generic method '${access.name.text}' through a '${view.name}' view of '${info.def.name}' that holds a '${lowerer.fmt(lowered.type)}'`,
    );
  }
  const receiver: IrExpr =
    lowered.type.kind === "object"
      ? lowered
      : { kind: "dynCheck", value: lowerer.coerceToExpected(lowered, DYN), type: instance, loc };
  return lowerClassGenericMethodCall(lowerer, call, access, info, found, receiver);
}

/** `Object.assign(err, ...sources)` in TypeScript onto an error-hierarchy
 * target (`Object.assign(new Error(message), details)`): the sources'
 * own members land on the error — the runtime copy over its
 * checked-dynamic node, whose name, message, stack, cause and code feed
 * back into the typed slots — and the call answers the error itself.
 * Null for every other target. */
function lowerObjectAssignOntoError(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const argNodes = call.arguments.nodes;
  if (
    isJsSourceFile(ts.getSourceFileOfNode(call)) ||
    argNodes.length < 2 ||
    argNodes.some((a) => ts.isSpreadElement(a))
  )
    return null;
  const probe = tryLowerExpression(lowerer, argNodes[0]!);
  if (probe?.type.kind !== "object" || !lowerer.isErrorRootedClass(probe.type.className))
    return null;
  const loc = locOf(call);
  const target = lowerer.lowerExpr(argNodes[0]!);
  const slot = lowerer.declareHiddenLocal("%assignErr", target.type);
  const sources: IrExpr[] = [];
  for (const node of argNodes.slice(1)) {
    const raw = lowerer.lowerExpr(node);
    fenceSymbolFieldCopy(lowerer, node, raw.type);
    const source = lowerer.coerceToExpected(raw, DYN);
    if (source.type.kind !== "dyn") {
      lowerer.unsupported(
        "SC1090",
        node,
        `Object.assign onto an Error from a '${lowerer.fmt(raw.type)}' source (sources enter the error's dynamic properties)`,
      );
    }
    sources.push(source);
  }
  const ref = (): IrExpr => ({ kind: "varRef", localId: slot.id, type: target.type, loc });
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: slot.id, init: target, loc },
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "error.assign",
          args: [ref(), { kind: "dynArrLit", elems: sources, type: DYN, loc }],
          type: VOID,
          loc,
        },
        loc,
      },
    ],
    result: ref(),
    type: target.type,
    loc,
  };
}

/** `Object.freeze(fn)` and the other integrity operations on a function
 * value: the function's checked-dynamic face holds its own properties (the
 * ones a program assigns, `name`, `length`, `prototype`) and their
 * integrity state, which the runtime keeps on its property table. The
 * mutators answer the function itself; the queries answer from the table.
 * Null for other values. */
function functionIntegrity(
  lowerer: Lowerer,
  member: string,
  value: IrExpr,
  node: ts.Expression,
  loc: SrcLoc,
): IrExpr | null {
  if (value.type.kind !== "func" || !lowerer.dynConvertible(value.type)) return null;
  const operations = {
    freeze: "dyn.freeze",
    seal: "dyn.seal",
    preventExtensions: "dyn.preventExtensions",
    isSealed: "dyn.isSealed",
    isExtensible: "dyn.isExtensible",
  } as const;
  if (!(member in operations)) return null;
  const fn = operations[member as keyof typeof operations];
  // The first operation on a function creates its property table, whose
  // `name` comes from the box: give the box the function's JS name, as a
  // closure flowing into any checked-dynamic slot gets.
  const name = jsFuncNameOf(node, lowerer);
  const boxed = (e: IrExpr): IrExpr => {
    const box = lowerer.coerceToExpected(e, DYN);
    return box.kind === "dynFrom" && name !== null ? { ...box, fnName: name } : box;
  };
  if (fn === "dyn.isSealed" || fn === "dyn.isExtensible") {
    return { kind: "libCall", fn, args: [boxed(value)], type: BOOL, loc };
  }
  const held = lowerer.declareHiddenLocal("%integrityFn", value.type);
  const ref = (): IrExpr => ({ kind: "varRef", localId: held.id, type: value.type, loc });
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: held.id, init: value, loc },
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn, args: [boxed(ref())], type: DYN, loc },
        loc,
      },
    ],
    result: ref(),
    type: value.type,
    loc,
  };
}

/** A class instance copied into a fresh object (`Object.assign({},
 * instance)`): the result is a plain object holding the instance's own
 * fields, never an instance, so a result the checker types as the class has
 * no representation (the checked cast would throw). */
function fenceClassCopyIntoFreshObject(
  lowerer: Lowerer,
  call: ts.CallExpression,
  srcNode: ts.Expression,
  rawSource: IrExpr,
): void {
  if (rawSource.type.kind !== "object" || ts.isExpressionStatement(call.parent)) return;
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (resultT === null || resultT.kind !== "object") return;
  lowerer.unsupported(
    "SC1090",
    srcNode,
    `Object.assign copying a '${lowerer.fmt(rawSource.type)}' instance into a fresh object typed as the class (the copy is a plain object holding the instance's own fields, not an instance — build the object literal from the fields you need)`,
  );
}

/** True when an untyped JavaScript receiver names a binding whose declaring
 * file assigns it an own `toString` (the TypeScript namespace downlevel
 * `errorUtil.toString = (message) => ...` in zod): its calls answer what
 * that function returns, not Object.prototype.toString's string. */
function jsAssignsOwnToString(lowerer: Lowerer, receiver: ts.Expression): boolean {
  if (!ts.isIdentifier(receiver)) return false;
  const decl = bindingDeclaration(lowerer, receiver);
  if (decl === undefined) return false;
  const sf = ts.getSourceFileOfNode(decl);
  if (!isJsSourceFile(sf)) return false;
  let targets = lowerer.ownToStringTargets.get(sf);
  if (targets === undefined) {
    targets = ownToStringTargets(lowerer, sf);
    lowerer.ownToStringTargets.set(sf, targets);
  }
  return targets.has(decl);
}

/** The declaration of the binding an identifier names, through imports. */
function bindingDeclaration(lowerer: Lowerer, id: ts.Identifier): ts.Node | undefined {
  let sym = lowerer.checker.getSymbolAtLocation(id);
  if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0)
    sym = lowerer.checker.getAliasedSymbol(sym);
  return sym?.valueDeclaration ?? sym?.declarations?.[0];
}

/** The declarations of the bindings a file's assignments `x.toString = ...`
 * (or `x["toString"] = ...`) give an own `toString`. An assignment through
 * the parameter of an immediately called function counts for the binding
 * the call passes (`(function (ns) { ns.toString = f; })(ns || (ns = {}))`). */
function ownToStringTargets(lowerer: Lowerer, sf: ts.SourceFile): Set<ts.Node> {
  const targets = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = withoutParentheses(node.left);
      const named =
        (ts.isPropertyAccessExpression(left) && left.name.text === "toString") ||
        (ts.isElementAccessExpression(left) &&
          ts.isStringLiteralLike(left.argumentExpression) &&
          left.argumentExpression.text === "toString");
      const target = named
        ? withoutParentheses(
            (left as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression,
          )
        : undefined;
      if (target !== undefined && ts.isIdentifier(target)) {
        const decl = bindingDeclaration(lowerer, target);
        if (decl !== undefined) {
          targets.add(decl);
          const passed = iifeArgumentDeclaration(lowerer, decl);
          if (passed !== undefined) targets.add(passed);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return targets;
}

/** For a parameter of an immediately called function, the declaration of
 * the binding its argument names: `x`, `x || (x = {})` or `(x = {})`. */
function iifeArgumentDeclaration(lowerer: Lowerer, param: ts.Node): ts.Node | undefined {
  if (!ts.isParameter(param)) return undefined;
  const fn = param.parent;
  if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return undefined;
  let callee: ts.Node = fn;
  while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
  const call = callee.parent;
  if (!ts.isCallExpression(call) || call.expression !== callee) return undefined;
  const index = fn.parameters.nodes.indexOf(param);
  let arg = index < 0 ? undefined : call.arguments.nodes[index];
  if (arg === undefined) return undefined;
  arg = withoutParentheses(arg);
  if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    arg = withoutParentheses(arg.left);
  if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    arg = withoutParentheses(arg.left);
  return ts.isIdentifier(arg) ? bindingDeclaration(lowerer, arg) : undefined;
}

/** The runtime calls package shims declare as bodiless functions. */
const SHIM_INTRINSICS: ReadonlyMap<string, { fn: IrLibFn; args: IrType[]; ret: IrType }> = new Map<
  string,
  { fn: IrLibFn; args: IrType[]; ret: IrType }
>([
  ["scriptcUnixDgramSocket", { fn: "dgram.unixSocket", args: [], ret: F64 }],
  ["scriptcUnixDgramConnect", { fn: "dgram.unixConnect", args: [F64, STRING], ret: F64 }],
  ["scriptcUnixDgramSend", { fn: "dgram.unixSend", args: [F64, BYTES_U8], ret: F64 }],
  ["scriptcUnixDgramClose", { fn: "dgram.unixClose", args: [F64], ret: F64 }],
  ["scriptcResponseLight", { fn: "fetch.responseLight", args: [DYN], ret: arrayOf(STRING) }],
]);

function lowerShimIntrinsicCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: ts.Identifier,
  loc: SrcLoc,
): IrExpr | null {
  const decl = lowerer.checker.getSymbolAtLocation(callee)?.valueDeclaration;
  if (
    decl === undefined ||
    !ts.isFunctionDeclaration(decl) ||
    decl.body ||
    !isPackageShimFile(ts.getSourceFileOfNode(decl).fileName)
  )
    return null;
  const hook = lowerFetchDispatcherHook(lowerer, callee, expr, loc);
  if (hook !== null) return hook;
  const intrinsic = SHIM_INTRINSICS.get(callee.text);
  if (intrinsic === undefined || expr.arguments.nodes.length !== intrinsic.args.length) return null;
  const args = expr.arguments.nodes.map((arg, i) =>
    lowerer.lowerExprExpecting(arg, intrinsic.args[i]!),
  );
  return { kind: "libCall", fn: intrinsic.fn, args, type: intrinsic.ret, loc };
}

/** `value.#m(args)` where `value` lowers to a checked-dynamic value and the
 * declaration-level class whose body declares `#m` declares it as a method:
 * the method called on the brand-checked receiver
 * (checkedPrivateMethodReceiver). Null for any other private member call. */
function lowerCheckedPrivateMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (!ts.isPrivateIdentifier(access.name)) return null;
  const name = access.name.text;
  const owner = privateNameClass(lowerer, access.name);
  const found = owner ? lowerer.findMethodOn(owner, name) : null;
  if (!owner || !found || found.declarer !== owner || found.sig.abstract === true) return null;
  checkRefusedMemberUse(lowerer, owner, name, access.name);
  const probed = tryLowerExpression(lowerer, access.expression);
  if (!probed || !checkedDynamicOperand(probed)) return null;
  const value = checkedDynamicOperand(lowerer.lowerExpr(access.expression));
  if (!value) return null;
  const loc = locOf(call);
  const callee = `%${owner.def.name}.${name}`;
  lowerer.noteEdge(callee);
  const receiver = checkedPrivateMethodReceiver(lowerer, owner, name, value, loc);
  const args = lowerer.completeArgs(call.arguments.nodes, found.sig.params, loc, call);
  return { kind: "call", callee, args: [receiver, ...args], type: found.sig.ret, loc };
}

/** `value.#f(args)` where `value` lowers to a checked-dynamic value and the
 * declaration-level class whose body declares `#f` declares it as a field:
 * the call of the field's value, read off the brand-checked receiver, as
 * the call on a receiver of the class's type is (lowerFieldValueCall). A
 * value that is no instance of the class throws Node's TypeError for a
 * missing private member; it is never asked for a property named `#f`.
 * Null for any other private member call. */
function lowerCheckedPrivateFieldCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (!ts.isPrivateIdentifier(access.name) || lowerer.chainBlocked(access, call)) return null;
  const owner = privateNameClass(lowerer, access.name);
  const fieldType = owner?.fields.get(access.name.text);
  if (!fieldType) return null;
  const probed = tryLowerExpression(lowerer, access.expression);
  if (!probed || !checkedDynamicOperand(probed)) return null;
  return lowerFieldValueCall(lowerer, call, access, fieldType);
}

/** A checked-dynamic value, or the dynamic value under a checked extraction. */
function checkedDynamicOperand(expr: IrExpr): IrExpr | null {
  if (expr.type.kind === "dyn") return expr;
  return expr.kind === "dynCheck" && expr.value.type.kind === "dyn" ? expr.value : null;
}

/** The class of the object `node` is statically, or null. */
function objectClassOf(lowerer: Lowerer, node: ts.Expression): ClassInfo | null {
  let t: IrType | null;
  try {
    t = lowerer.mapTypeOf(lowerer.typeOf(node));
  } catch {
    return null;
  }
  if (t?.kind !== "object") return null;
  return lowerer.classes.get(t.className) ?? null;
}

/** The class of an EventEmitter instance (not a stream) that `node` is
 * statically, or null. */
function plainEmitterInfoOf(lowerer: Lowerer, node: ts.Expression): ClassInfo | null {
  const info = objectClassOf(lowerer, node);
  return info && emitterRooted(lowerer, info) && streamSidesOf(lowerer, info) === null
    ? info
    : null;
}

/** `R.<method>.call(thisArg, ...args)` where `R.<method>` is
 * EventEmitter.prototype's method: R is `EventEmitter.prototype` or an
 * EventEmitter instance (not a stream) whose class does not override
 * `emit`, read without effects. Node runs the method with thisArg as
 * `this`. A thisArg that is statically such an emitter takes the method's
 * typed lowering with thisArg as the receiver and static dispatch (the
 * super spelling); any other thisArg calls the untyped
 * EventEmitter.prototype method, which works on the object's `_events`.
 * Null for every other shape. */
function lowerEmitterMethodValueCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const target = access.expression;
  if (!ts.isPropertyAccessExpression(target) || target.questionDotToken) return null;
  const member = target.name.text;
  if (!EMITTER_API_MEMBERS.has(member)) return null;
  const holderNode = target.expression;
  const emitterKind = builtinClassKind(RUNTIME_EMITTER_CLASS)!;
  const isPrototype =
    ts.isPropertyAccessExpression(holderNode) &&
    holderNode.name.text === "prototype" &&
    builtinClassKindOf(lowerer, holderNode.expression) === emitterKind;
  // `EventEmitter.prototype` is a builtin read; any other holder must be
  // effect-free, or its getter (and its exceptions) would be skipped.
  if (!isPrototype && !isPureReference(lowerer, holderNode)) return null;
  const holder = isPrototype ? null : plainEmitterInfoOf(lowerer, holderNode);
  if (!isPrototype && (!holder || (member === "emit" && emitOverrideAtOrAbove(holder))))
    return null;
  // The function this path calls is read from the holder: when its class
  // overrides on, Node reads the override, which this builtin/super
  // dispatch would skip (an override may do authorization).
  if (!isPrototype && holder && member === "on" && onOverrideComparable(holder)) {
    lowerer.noLowering(
      "EventEmitter.prototype.on.call through a holder whose class overrides on",
      call,
      "call on directly through the class that declares the override, or read the method value with a class that does not override on",
    );
  }
  const args = call.arguments.nodes;
  if (args.length === 0 || args.some(ts.isSpreadElement)) return null;
  const thisArg = args[0]!;
  const thisInfo = plainEmitterInfoOf(lowerer, thisArg);
  const thisClass = objectClassOf(lowerer, thisArg);
  if (
    !thisInfo &&
    thisClass !== null &&
    emitterRooted(lowerer, thisClass) &&
    streamSidesOf(lowerer, thisClass) !== null
  ) {
    // A stream keeps its own event table: the untyped method would read
    // fields the compiled stream does not have.
    lowerer.noLowering(
      `EventEmitter.prototype.${member}.call on a stream`,
      call,
      "call the method on the stream directly",
    );
  }
  if (thisInfo && member === "emit" && emitOverrideAtOrAbove(thisInfo)) {
    lowerer.noLowering(
      "EventEmitter.prototype.emit called on an instance whose class overrides emit",
      call,
      "call the override, or emit from a class that does not override emit",
    );
  }
  // Node's once() registers through this.on: even the base method read from
  // EventEmitter.prototype dispatches to an overriding on on this instance.
  if (thisInfo && member === "once" && onOverrideComparable(thisInfo)) {
    lowerer.noLowering(
      "EventEmitter.prototype.once called on an instance whose class overrides on",
      call,
      "Node's once registers through this.on; call once from a class hierarchy that does not override on",
    );
  }
  if (thisInfo) {
    const thisRef = lowerer.lowerExpr(thisArg);
    if (thisRef.type.kind !== "object") return null;
    return lowerEmitterMethodCall(
      lowerer,
      call,
      target,
      thisInfo,
      { thisRef, cls: thisInfo },
      args.slice(1),
    );
  }
  const loc = locOf(call);
  const prototype: IrExpr = {
    kind: "dynKeyGet",
    value: builtinClassValue(emitterKind, loc),
    key: { kind: "strLit", value: "prototype", type: STRING, loc },
    type: DYN,
    loc,
  };
  return {
    kind: "dynInvoke",
    recv: {
      kind: "dynKeyGet",
      value: prototype,
      key: { kind: "strLit", value: member, type: STRING, loc },
      type: DYN,
      loc,
    },
    method: "call",
    calleeName: v8CalleeText(access),
    args: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    type: DYN,
    loc,
  };
}

/** atob(data) / btoa(data), the globals and node:buffer's members (the same
 * functions in Node): str.atob / str.btoa over the argument as a dyn value,
 * str.b64Missing for the zero-argument call. */
export function lowerBase64Call(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  name: "atob" | "btoa",
  loc: SrcLoc,
): IrExpr {
  if (expr.arguments.nodes.length === 0) {
    return { kind: "libCall", fn: "str.b64Missing", args: [], type: STRING, loc };
  }
  if (expr.arguments.nodes.length > 1) {
    lowerer.noLowering(`${name} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const argNode = expr.arguments.nodes[0]!;
  const v = lowerer.lowerExpr(argNode);
  let data: IrExpr;
  if (v.type.kind === "dyn") {
    data = v;
  } else if (v.kind === "unitLit" || lowerer.dynConvertible(v.type)) {
    data = { kind: "dynFrom", value: v, type: DYN, loc };
  } else {
    lowerer.noLowering(
      `${name} with a '${lowerer.fmt(v.type)}' argument`,
      argNode,
      "string-convertible arguments lower (Node ToStrings the value — convert it explicitly)",
    );
  }
  return {
    kind: "libCall",
    fn: name === "atob" ? "str.atob" : "str.btoa",
    args: [data],
    type: STRING,
    loc,
  };
}

/** A method call whose callee is read off a require binding the file
 * reassigns (rebindable-requires.ts): its storage holds whatever the program
 * stored, so the receiver and the method are read from that checked-dynamic
 * value and the call is Node's dynamic invocation. Null for every other
 * call. */
function lowerReboundRequireCall(lowerer: Lowerer, expr: ts.CallExpression): IrExpr | null {
  if (expr.questionDotToken !== undefined) return null;
  const access = expr.expression;
  if (
    (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) ||
    access.questionDotToken !== undefined
  )
    return null;
  if (reboundRequireBindingOf(lowerer, access.expression) === null) return null;
  // A private name is never a string key (see the property read).
  if (ts.isPropertyAccessExpression(access) && ts.isPrivateIdentifier(access.name)) return null;
  const loc = locOf(expr);
  const receiver = lowerer.declareHiddenLocal("%reboundReceiver", DYN);
  const callee = lowerer.declareHiddenLocal("%reboundCallee", DYN);
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: receiver.id,
      init: lowerer.coerceToExpected(lowerer.lowerExpr(access.expression), DYN),
      loc,
    },
  ];
  const key = ts.isPropertyAccessExpression(access)
    ? lowerer.coerceInto(
        access,
        { kind: "strLit", value: access.name.text, type: STRING, loc },
        DYN,
      )
    : lowerer.lowerExprExpecting(access.argumentExpression, DYN);
  stmts.push({
    kind: "varDecl",
    localId: callee.id,
    init: {
      kind: "dynKeyGet",
      value: varRef(receiver.id, DYN, loc),
      key,
      type: DYN,
      loc,
    },
    loc,
  });
  const args: IrExpr[] = [];
  for (const argument of expr.arguments.nodes) {
    if (ts.isSpreadElement(argument)) return null;
    args.push(lowerer.lowerExprExpecting(argument, DYN));
  }
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "dynCall",
      callee: varRef(callee.id, DYN, loc),
      receiver: varRef(receiver.id, DYN, loc),
      calleeName: ts.getTextOfNode(access),
      args,
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** `@scriptc/fs-dir` calls: the descriptor is evaluated first, then the name,
 *  and the runtime call takes them in that order. `mode` is Node's 0o666
 *  default when the program leaves it out. */
function lowerFsDirCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: FsDirMember,
  loc: SrcLoc,
): IrExpr {
  const args = call.arguments.nodes;
  const dirOf = (index: number): IrExpr => lowerer.lowerExprExpecting(args[index]!, F64);
  const textOf = (index: number): IrExpr => lowerer.lowerExprExpecting(args[index]!, STRING);
  switch (member) {
    case "openDirNoFollow":
      return { kind: "libCall", fn: "fs.dirOpenNoFollow", args: [textOf(0)], type: F64, loc };
    case "openChild":
      return {
        kind: "libCall",
        fn: "fs.dirOpenChild",
        args: [dirOf(0), textOf(1), dirOf(2), args.length > 3 ? dirOf(3) : numLit(0o666, loc)],
        type: F64,
        loc,
      };
    case "names": {
      const type: IrType = { kind: "array", elem: STRING };
      return { kind: "libCall", fn: "fs.dirNames", args: [dirOf(0)], type, loc };
    }
    case "childKind":
      return {
        kind: "libCall",
        fn: "fs.dirChildKind",
        args: [dirOf(0), textOf(1)],
        type: F64,
        loc,
      };
  }
}
