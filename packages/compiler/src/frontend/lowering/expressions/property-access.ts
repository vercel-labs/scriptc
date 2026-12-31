import { callableMemberFieldTarget } from "../callable-properties.js";
import { reboundRequireBindingOf } from "../rebindable-requires.js";
import { reprototypedGuard } from "../reprototyped-reads.js";
import { lowerIteratorMemberValue } from "../iterator-prototype.js";
import { lowerCollectionIteratorFirstValue } from "../collection-ingestion.js";
import { widensReducedRecords } from "../function-returns.js";
import { nullishReadTypeError, throwAfterEach } from "../primitive-throws.js";
import { lowerStaticPrivateRead } from "../private-statics.js";
import { lowerModuleNamespaceProperty } from "../module-namespace-elements.js";
import { missingNamespaceMemberValue } from "../missing-namespace-member.js";
import { widthNarrowHelper } from "../coercions/unions.js";
import { boxesLive, lenientCastStorageOf } from "../dyn-cast-bindings.js";
/* Property reads (`a.b`): lowerExprInner's property-access branch, intrinsic and union properties, field reads and targets, and match-group reads. */
import { jsSpecialGlobalValue } from "../global-values.js";
import {
  HOST_GLOBAL_PROTOTYPE_MEMBERS,
  HOST_GLOBAL_STATICS,
  HOST_GLOBAL_VALUE_MEMBERS,
  hostGlobalCallTarget,
  hostGlobalNameOfMember,
  hostGlobalNameOfRead,
  hostGlobalPrototypeOf,
  isGlobalObjectRead,
} from "../host-globals.js";
import { hostGlobalValue } from "../host-global-values.js";
import {
  lowerEventEmitterAsyncResourceProperty,
  lowerEventEmitterReferencingResourceProperty,
} from "../builtins/async-context.js";
import { fenceConsoleMemberValue } from "../coercions/console-records.js";
import { consoleMemberRead, programPatchesConsole } from "../console-overrides.js";
import { globalFunctionValue } from "../global-function-values.js";
import {
  arrayClassDeclaresMember,
  arrayClassMemberOwner,
  arrayClassReceiver,
  lowerArrayClassConstructorRead,
} from "../builtins/array-classes.js";
import { indexedUnionArms, lowerIndexedUnionMember } from "../indexed-unions.js";
import { keyedHelperName } from "../stable-names.js";
import {
  builtinNamespaceMemberValue,
  builtinNamespaceValue,
  wellKnownSymbolValue,
} from "../builtin-namespaces.js";
import { staticallySelected } from "../static-typeof.js";
import { builtinMemberMayBeWritten, builtinObjectOf } from "../builtin-member-writes.js";
import { lowerWebStreamClassRead } from "../builtins/web-streams-dyn.js";
import * as ts from "../../ts7/adapter.js";
import {
  lowerHistogramProperty,
  lowerPerfHooksProperty,
  lowerRecordableHistogramProperty,
} from "../builtins/performance.js";
import { staticFunctionNameRead } from "../static-function-names.js";
import { typedArgumentsArity } from "../typed-arguments.js";
import {
  INSPECT_CUSTOM_DESCRIPTION,
  PROMISIFY_CUSTOM_DESCRIPTION,
  isInspectCustomAccess,
  isPromisifyCustomAccess,
} from "../symbol-fields.js";
import { isThisParameter } from "../call-signatures.js";
import {
  argumentCountSlot,
  contextualCallCount,
  handedWithoutCallCount,
  readsHiddenArguments,
  usedAsValue,
} from "../argument-counts.js";
import {
  checkedPrivateValue,
  localPrivateBrandClass,
  privateNameClass,
} from "../private-brands.js";
import {
  type Lowerer,
  PoisonError,
  builtinValueNameOf,
  jsFuncNameOf,
  neverTaintedJsType,
  own,
} from "../lowerer.js";
import { httpClientFnBindingOf, httpClientSecureRef } from "../lower-server.js";
import {
  ARRAY_METHODS,
  MAP_METHODS,
  NARROW_FIRST,
  SET_COMBINE_METHODS,
  SET_METHODS,
  STDLIB_SURFACE,
  STRING_INDEX_METHODS,
  STR_METHODS,
  DYN_COLLECTION_CLASSES,
  type DynCollectionClass,
  globalObjectMemberName,
  isChildSurfaceMember,
  isWebcryptoObject,
  stdlibGlobalNameOf,
} from "../surfaces.js";
import { lowerIdentifierExpr } from "./identifiers.js";
import { globalObjectWrites, programMayWriteGlobalName } from "../global-object-writes.js";
import {
  isGenericCallableMemberType,
  isLegacyUrlSymbol,
  isModuleConstantsType,
  isOsConstantsType,
  isParseArgsDynTypeName,
} from "../../type-mapper.js";
import {
  BIGINT_T,
  BOOL,
  BYTES_U8,
  DYN,
  F64,
  type IrExpr,
  type IrLocal,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  NULL_T,
  SEARCH_PARAMS_T,
  STRING,
  SYMBOL_T,
  type SrcLoc,
  UNDEFINED_T,
  arrayOf,
  canBoxFuncIntoDyn,
  isDynTypedRefType,
  isUnitType,
  typeEquals,
  sortArms,
  sortArmsTotal,
  typeKey,
  unionContainerArmsOk,
  BYTES_ELEMENT_SIZE,
  DYN_CLASS_PROPERTIES,
  DYN_HANDLE_KINDS,
} from "../../../ir/ir.js";
import { isWorkerThreadsClass, workerStdioSequence } from "../builtins/workers.js";
import { MAP_STORE_FIELD, mapRootOf } from "../builtins/map-classes.js";
import { PROCESS_EMIT, PROCESS_REALLY_EXIT, processOverrideRead } from "../process-overrides.js";
import { lowerNavigatorMember, navigatorValue } from "../builtins/navigator.js";
import { lowerX509IssuerCertificate, lowerX509PublicKey } from "../builtins/x509.js";
import { fenceMimeStaticRead } from "../builtins/mime.js";
import { fenceSqliteStaticRead } from "../builtins/sqlite.js";
import { NODE_COMPAT_VERSION } from "../builtins/process.js";
import {
  cjsAbsentMemberValue,
  cjsConditionalAliasMemberReadOf,
  cjsExportValueByName,
  cjsModuleLacksExport,
  cjsWholeExportValueOf,
  hasWholeExportValue,
  inlineNamespaceRequireOf,
  lowerWithInlineRequireInit,
  wholeExportValue,
} from "../cjs-inline-require.js";
import {
  type FieldTarget,
  constInitializerOf,
  exactUnionWidening,
  hasClassPayload,
  lowerExpr,
  matchAllCallbackRegexOf,
  matchAllRegexOf,
  namedCaptureGroupsOfPattern,
  primitiveCtorClosure,
  primitiveCtorValue,
  recordKeyResultOk,
  representedClassFieldTarget,
  staticRegexPatternOf,
  staticStringOf,
} from "../lower-exprs.js";
import {
  cjsInFileExportGlobalOf,
  cjsPartialExportRead,
  isCjsExportsIdentifier,
  lowerCjsExportsObjectValue,
} from "../cjs-exports-object.js";
import { tscInteropDefaultValueOf } from "../cjs-tsc-interop.js";
import { lifetimeRegionMemberOf } from "../../experimental-import.js";
import { lowerInternTableProperty } from "../intern-tables.js";
import { lowerThreadSlotsProperty } from "../thread-slots.js";
import { builtinClassRefOf, runtimeClassValueOfType } from "../builtins/class-values.js";
import {
  lowerRuntimeConstructor,
  lowerRuntimeConstructorName,
  runtimeConstructorReceiver,
} from "../builtins/runtime-constructor.js";
import { lowerInstanceConstructorRead } from "../class-instance-constructor.js";
import {
  findGenericMethodOn,
  lowerStaticFieldRead,
  lowerStaticSuperRead,
  staticAccessorRead,
  type ClassInfo,
} from "../lower-classes.js";
import { checkRefusedMemberUse } from "../class-member-refusals.js";
import {
  isErrorPrototypeValue,
  lowerClassPrototypeData,
  prototypeMadeClass,
  prototypeViewable,
  receiverPrototypeView,
} from "../class-prototypes.js";
import { isEnumMemberRead, lowerEnumAccess } from "../lower-enums.js";
import {
  hasOptionalChainGuard,
  isOptionalChainTail,
  isRequireMainFilename,
  lowerChainTailRead,
} from "./optional-chains.js";
import {
  isCjsModuleGlobal,
  lowerModuleClassStatic,
  lowerModuleViewMember,
  lowerNodeModuleProperty,
  lowerRequireCacheValue,
  lowerRequireExtensionsProperty,
  lowerRequireMainProperty,
} from "../lower-node-module.js";
import { dynUndefinedExpr, nodeThrowExpr, numLit, strLit, varRef } from "../../../ir/build.js";
import { typedArrayLacksMember } from "../builtins/typed-array-members.js";
import { COMMONJS_MODULE_BINDINGS } from "../../builtin-modules.js";
import {
  nodeGlobalObjectOf,
  unloweredGlobalObjectMember,
  unloweredGlobalValue,
  untypedNodeMemberRead,
} from "../node-value-reads.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import {
  applyDeferredAssertion,
  assertedOptionalMemberRead,
  assertedReceiverNode,
  assertionOperandOf,
  deferredMemberReadTarget,
  deferredProbeReadAccess,
  erasedRecordOperand,
  lowerErasedRecordOperand,
  nullishMutationMessage,
} from "./asserted-receiver.js";
import { lowerRecordInheritedMember } from "../record-inherited.js";
import { MUTABLE_BUFFER_MEMBERS } from "../buffers.js";
import { DATE_METHOD_HINT } from "../builtins/dates.js";
import {
  cjsClassExprWholeExportOf,
  cjsExportAssignmentOf,
  cjsExportDiscardReason,
  isCjsExportTableLiteral,
  isCjsJsFile,
  isJsSourceFile,
  isModuleExportsAccess,
  isNodeEsmFile,
  locOf,
} from "../../program.js";
import {
  ambientNsRootOf,
  ambientUndefReadType,
  ambientUndefVarRootOf,
  cjsNamespaceImportDep,
  contextualUndefReadType,
  cjsNamespaceMemberSnapshotOf,
  fenceEarlyNsMemberRef,
  nodeUndefinedGlobalName,
  nsMemberIdentOf,
  nsReceiverEvaluates,
  nsUndefRead,
} from "../lower-namespaces.js";
import { fenceExpandoRead } from "../lower-expando.js";
import { lowerProtocolPropertyRead } from "../class-protocol-dispatch.js";
import { lowerReadlineProperty } from "../builtins/readline.js";
import { lowerAsyncLocalStorageProperty } from "../builtins/async-context.js";
import { lowerDOMExceptionStaticProperty, lowerEventStaticProperty } from "../builtins/numbers.js";
import { lowerWebSocketStaticProperty } from "../builtins/websocket.js";
import { lowerStreamProperty, lowerStreamStateProperty, streamSidesOf } from "../lower-stream.js";
import { lowerValueStreamProperty } from "../builtins/hash-stream.js";
import { lowerEventObjectProperty } from "../lower-event-target.js";
import { lowerAbortHandleProperty, lowerOptionalAbortProperty } from "../builtins/abort-signal.js";
import { iteratorResultValueRead } from "../lower-generators.js";
import { lowerGlobalObjectValue, lowerGlobalValue } from "../lower-global-value.js";
import {
  globalObjectInheritedValue,
  globalObjectInherits,
  globalObjectMember,
} from "../global-object-names.js";
import { bindingNeverReassigned, nullishGenericBindingUnitOf } from "../binding-analysis.js";
import { blockedBindingUseDiag } from "../../../diagnostics/diagnostic.js";
import { npmStaticPackageOfPath } from "../../npm-static.js";
import { packageBuiltWithoutMember } from "../package-built-values.js";
import { importMetaField, isImportMeta } from "../import-meta.js";
import {
  createRequireCalleeFileOf,
  createRequireRuntimeBaseOf,
} from "../builtins/module-bindings.js";
import {
  createRequireResolveFenceValue,
  createRequireResolveValue,
  heldLoaderMemberThrow,
} from "../builtins/module-resolution.js";
import {
  builtinMethodValue,
  builtinPrototypeMethod,
  lowerCheckedPredicateValue,
  stringTrimMethodName,
} from "../lower-builtin-values.js";
import { constructorStaticValue, objectFreezeValue } from "../builtin-statics.js";
import { lowerBufferPrototypeMember, lowerBufferPrototypeObject } from "../containers/bytes.js";
import { lowerNetAddressStaticRead } from "../builtins/net-address.js";
import { STATS_TYPE_TESTS } from "../builtins/filesystem.js";
import { arrayValueRead, arrayValueType, unionArmsLength, unionArmsView } from "../array-values.js";
import { lowerClassMethodValue } from "../class-method-values.js";
import { reflectMemberValue } from "../builtins/reflection.js";
import {
  objLitGenericFnInfoOf,
  objLitGenericFnNodeOf,
  requireObjLitGenericReceiver,
} from "../generic-functions.js";
import { narrowStoredClassValue, structuralReadType } from "../class-unions.js";
import { InternalCompilerError } from "../../../errors.js";
import { lowerUnionFieldRead, narrowedArmRead, narrowedUnionView } from "./union-fields.js";
import { errorPropertyRead } from "../error-methods.js";
import { isSafeToDiscard, isSafeToRepeat } from "./evaluation-safety.js";
import { partialAssertionFields, partialFieldRead } from "../partial-assertions.js";
import { isZlibStreamMember, lowerZlibStreamBytesWritten } from "../builtins/compression.js";
import { isWebCryptoReceiver } from "../builtins/crypto.js";
import { isFsStreamMember, lowerFsStreamProperty } from "../builtins/fs-streams.js";
import { keyedFieldRead } from "./keyed-field-targets.js";
import { heldEnvValueType } from "../builtins/environment.js";
import { promisePrototypeValue } from "../thenables.js";
import { lowerChildPropertyRead, lowerHandlePropertyRead } from "../handle-properties.js";
import { builtinConstructorNames } from "../held-constructors.js";
import { lowerModuleNamespaceMember } from "../module-namespace-elements.js";

/** True when a property access names an ABSTRACT property declaration
 * (`abstract p: number` — a PropertyDeclaration, not an accessor).
 * These uses need concrete property dispatch because the base has no slot. */
/** `ns.default` through a namespace import of a CommonJS module: Node's
 * namespace answers module.exports as the first import saw it, the value a
 * default import of the same module binds. Null for a static export table
 * (its exports object has no represented value) and for any other read. */
function cjsNamespaceDefaultValueOf(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken !== undefined || !ts.isIdentifier(access.name)) return null;
  if (access.name.text !== "default") return null;
  const dep = cjsNamespaceImportDep(lowerer, access.expression);
  if (dep === null) return null;
  const loc = locOf(access);
  const snapshot = lowerer.cjsRuntimeExportSnapshotOf(dep);
  if (snapshot !== null) return { kind: "varRef", localId: snapshot.id, type: snapshot.type, loc };
  if (!hasWholeExportValue(lowerer, dep)) return null;
  return wholeExportValue(lowerer, dep, access, 0);
}

export function abstractPropertyDeclOf(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): boolean {
  const sym = lowerer.checker.getSymbolAtLocation(expr.name);
  if (!sym) return false;
  return sym.declarations.some(
    (d) =>
      ts.isPropertyDeclaration(d) &&
      ts.getModifiers(d)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true,
  );
}

/** A field declared by node:util's parseArgs checked-dynamic type family.
 * Narrowing a ParseArgsToken exposes one anonymous union arm, so its alias
 * identity no longer reaches mapType; declaration ancestry is the stable
 * provenance check. */
/** The Uint8Array base64/hex prototype methods (ES2026) Node 24 lacks. */
const UINT8ARRAY_BASE64_METHODS: ReadonlySet<string> = new Set([
  "toBase64",
  "toHex",
  "setFromBase64",
  "setFromHex",
]);

/** `Uint8Array.prototype.<base64/hex method>` read off the global. */
function isUint8ArrayBase64Probe(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  if (!UINT8ARRAY_BASE64_METHODS.has(expr.name.text)) return false;
  const proto = expr.expression;
  return (
    ts.isPropertyAccessExpression(proto) &&
    !proto.questionDotToken &&
    proto.name.text === "prototype" &&
    stdlibGlobalNameOf(lowerer, proto.expression) === "Uint8Array"
  );
}

function isParseArgsDynProperty(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  const sym = lowerer.checker.getSymbolAtLocation(expr.name);
  if (!sym) return false;
  return sym.declarations.some((d) => {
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
  });
}

/** The node:module results and option bags that stay the checked-dynamic
 * objects the runtime built: enableCompileCache's result and options, the
 * source-map support record and its options, and a SourceMap (which a
 * compiled program never hands out, since it registers no source map, but
 * whose declared shape must still read). */
const MODULE_DYN_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  EnableCompileCacheResult: ["status", "message", "directory"],
  EnableCompileCacheOptions: ["directory", "portable"],
  SourceMapsSupport: ["enabled", "nodeModules", "generatedCode"],
  SetSourceMapsSupportOptions: ["nodeModules", "generatedCode"],
  SourceMap: ["payload", "findEntry", "findOrigin"],
};

function isModuleDynProperty(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  const name = expr.name.text;
  const symbol = lowerer.checker.getSymbolAtLocation(expr.name);
  return (
    !!symbol &&
    symbol.declarations.some((declaration) => {
      if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration))) return false;
      // @types/node declares SourceMap as a class; the record and its option
      // bags are interfaces.
      const parent: ts.Node | undefined = declaration.parent;
      if (parent === undefined) return false;
      const parentName = ts.isInterfaceDeclaration(parent)
        ? parent.name.text
        : ts.isClassDeclaration(parent) && parent.name !== undefined
          ? parent.name.text
          : undefined;
      if (parentName === undefined) return false;
      const members = MODULE_DYN_MEMBERS[parentName];
      if (members === undefined || !members.includes(name)) return false;
      for (let node: ts.Node | undefined = parent.parent; node; node = node.parent) {
        if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
          return node.name.text === "module" || node.name.text === "node:module";
      }
      return false;
    })
  );
}

/** A member of an `import.meta` value held in a variable: the metadata object
 * importMetaValue builds reads through the checked-dynamic tier. */
function isImportMetaDynProperty(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  if (!["url", "dirname", "filename", "main", "resolve"].includes(expr.name.text)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(expr.name);
  return (
    !!symbol &&
    symbol.declarations.some((declaration) => {
      if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration))) return false;
      const parent = declaration.parent;
      return ts.isInterfaceDeclaration(parent) && parent.name.text === "ImportMeta";
    })
  );
}

function isStatFsDynProperty(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  if (
    !["type", "bsize", "blocks", "bfree", "bavail", "files", "ffree", "bigint"].includes(
      expr.name.text,
    )
  )
    return false;
  const symbol = lowerer.checker.getSymbolAtLocation(expr.name);
  return (
    !!symbol &&
    symbol.declarations.some((declaration) => {
      if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration))) return false;
      const parent = declaration.parent;
      if (!ts.isInterfaceDeclaration(parent)) return false;
      if (
        expr.name.text === "bigint"
          ? parent.name.text !== "StatFsOptions"
          : !["StatsFsBase", "StatsFs", "BigIntStatsFs"].includes(parent.name.text)
      )
        return false;
      for (let node: ts.Node | undefined = parent.parent; node; node = node.parent) {
        if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
          return node.name.text === "fs" || node.name.text === "node:fs";
      }
      return false;
    })
  );
}

/** The Iterator.prototype helpers and the iterator members with no typed
 * value lowering, read as values on a typed iterator in JavaScript.
 * `next` and `return` answer the function Node's prototype chain holds
 * (a generator's, or an iterator helper object's); `throw` is not here
 * because an iterator helper object has none. */
const TYPED_ITERATOR_MEMBER_VALUES = new Set([
  "next",
  "map",
  "filter",
  "take",
  "drop",
  "flatMap",
  "reduce",
  "toArray",
  "forEach",
  "some",
  "every",
  "find",
  "return",
]);

/** The dgram.Socket methods its checked-dynamic handle answers as
 * function values (scr_dgram.c's scr_dgram_dyn_method_names). */
const DGRAM_METHOD_VALUES = new Set([
  "on",
  "once",
  "addListener",
  "removeListener",
  "off",
  "emit",
  "send",
  "close",
  "bind",
  "connect",
  "disconnect",
  "address",
  "ref",
  "unref",
]);

/** A lib builtin iterator whose prototype chain holds no `return` in Node
 * 24: the Array, String, Map and Set iterators. Generators and iterator
 * helper objects do have one. */
function builtinIteratorWithoutReturn(lowerer: Lowerer, node: ts.Expression): boolean {
  const symbol = lowerer.typeOf(node).getSymbol();
  if (symbol === undefined) return false;
  const name = ts.symbolName(symbol);
  if (
    name !== "ArrayIterator" &&
    name !== "StringIterator" &&
    name !== "MapIterator" &&
    name !== "SetIterator"
  )
    return false;
  return (
    symbol.declarations.length > 0 &&
    symbol.declarations.every((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))
  );
}

function isCreateRequireResolveValue(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  let resolve: ts.Expression = expr;
  if (
    expr.name.text === "paths" &&
    ts.isPropertyAccessExpression(expr.expression) &&
    !expr.expression.questionDotToken
  )
    resolve = expr.expression;
  return (
    !expr.questionDotToken &&
    ts.isPropertyAccessExpression(resolve) &&
    resolve.name.text === "resolve" &&
    (createRequireCalleeFileOf(lowerer, resolve.expression) !== null ||
      createRequireRuntimeBaseOf(lowerer, resolve.expression))
  );
}

/** Whether `node` is an identifier that names a declaration of the standard
 * library (the global `String`), not a binding of the program. */
function namesStdlibGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isIdentifier(node)) return false;
  const raw = lowerer.checker.getSymbolAtLocation(node);
  const sym = raw && raw.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(raw) : raw;
  return sym !== undefined && lowerer.isStdlibSymbol(sym);
}

/** A JavaScript source's read of one member of a standard namespace object
 * (`Intl.ListFormat`): the member's own value, WITHOUT materializing the
 * whole namespace object — which would make every other member a fenced
 * function value and report a fence for each. The typed path resolves the
 * same single member. Left to the generic read when the program may replace
 * the namespace or the member, when the access is a call/new callee (those
 * lowerings claim it), and for a name the namespace does not have. */
function lowerBuiltinNamespaceMemberRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (expr.questionDotToken !== undefined) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  if (ts.isPrivateIdentifier(expr.name)) return null;
  // Only the operand of `typeof` takes this path: that is the typed path's
  // static answer (a feature probe), and it observes neither the member's
  // `length` nor its name. Every other read keeps the namespace object,
  // whose members carry Node's arity and attributes.
  let outer: ts.Node = expr;
  while (outer.parent !== undefined && ts.isParenthesizedExpression(outer.parent))
    outer = outer.parent;
  if (outer.parent === undefined || !ts.isTypeOfExpression(outer.parent)) return null;
  const owner = builtinObjectOf(lowerer, expr.expression);
  if (owner === null || owner.includes(".")) return null;
  if (programMayWriteGlobalName(lowerer, owner, expr)) return null;
  if (builtinMemberMayBeWritten(lowerer, owner, expr.name.text)) return null;
  return builtinNamespaceMemberValue(lowerer, owner, expr.name.text, loc);
}

/** `.length` on a union receiver that includes an array or string arm: the
 * read is the runtime value's own length (undefined when the value has
 * none), which is what Node reads off a member a stale guard narrowed. The
 * checked-dynamic keyed read answers by the stored value's kind; a record's
 * number `length` maps to the number arm and the absent/unit answers to
 * undefined. */
function lowerUnionLengthRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (expr.name.text !== "length" || expr.questionDotToken) return null;
  // Only a read the checker narrowed to an array or string while the
  // lowered value kept its signed union (a stale guard) needs this: other
  // union receivers keep their own lowerings.
  const checkerT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (checkerT?.kind !== "array" && checkerT?.kind !== "string") return null;
  // Only a narrowing the stability analysis calls stale needs this read: a
  // fresh guard keeps its ordinary static length lowering.
  if (
    (!ts.isPropertyAccessExpression(expr.expression) &&
      !ts.isElementAccessExpression(expr.expression)) ||
    !lowerer.narrowing.untrusted(expr.expression, checkerT)
  )
    return null;
  const probe = tryLowerExpression(lowerer, expr.expression);
  if (probe?.type.kind !== "union") return null;
  const def = lowerer.unions.get(probe.type.unionId);
  if (!def) return null;
  const resultT = lowerer.withUndefinedArm(F64);
  if (resultT === null) return null;
  const read = (receiver: IrExpr): IrExpr =>
    lowerer.coerceToExpected(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: "length", type: STRING, loc },
        type: DYN,
        loc,
      },
      resultT,
    );
  if (isSafeToRepeat(probe)) return read(probe);
  // The receiver cannot be lowered twice (an effectful read): keep the one
  // evaluation in the temporary and read its length, not the probe's.
  const temp = lowerer.declareHiddenLocal("%lengthReceiver", probe.type);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: temp.id, init: probe, loc }],
    result: read({ kind: "varRef", localId: temp.id, type: probe.type, loc }),
    type: resultT,
    loc,
  };
}

export function lowerPropertyAccessExpr(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  loc: SrcLoc,
): IrExpr {
  const asyncResource = lowerEventEmitterAsyncResourceProperty(lowerer, expr);
  if (asyncResource !== null) return asyncResource;
  const carriedEmitter = lowerEventEmitterReferencingResourceProperty(lowerer, expr);
  if (carriedEmitter !== null) return carriedEmitter;
  // Replaceable process functions read as values (process-overrides.ts):
  // answered before any lowering that would lower the receiver as a value
  // and fence its member.
  if (
    !expr.questionDotToken &&
    (expr.name.text === "emit" || expr.name.text === "reallyExit") &&
    nodeGlobalObjectOf(lowerer, expr.expression) === "process"
  ) {
    return processOverrideRead(
      lowerer,
      expr.name.text === "emit" ? PROCESS_EMIT : PROCESS_REALLY_EXIT,
      locOf(expr),
    );
  }
  // A member read through a binding a cast-erased dynamic value initialized
  // reads the typed record when the fit probe built it, and the dynamic
  // value's own member otherwise (dyn-cast-bindings.ts).
  if (expr.questionDotToken === undefined) {
    const storage = lenientCastStorageOf(lowerer, expr.expression);
    const target = storage?.record?.type;
    const field =
      target?.kind === "record"
        ? lowerer.shapes.get(target.shapeId)?.fields.find((f) => f.name === expr.name.text)
        : undefined;
    if (
      storage !== null &&
      storage.record !== null &&
      storage.fits !== null &&
      target?.kind === "record" &&
      field !== undefined
    ) {
      const typed: IrExpr = {
        kind: "recordGet",
        obj: { kind: "varRef", localId: storage.record.id, type: target, loc },
        shapeId: target.shapeId,
        field: expr.name.text,
        type: field.type,
        loc,
      };
      return {
        kind: "ternary",
        cond: { kind: "varRef", localId: storage.fits.id, type: BOOL, loc },
        then: {
          kind: "dynFrom",
          value: typed,
          ...(boxesLive(field.type) ? { liveRef: true as const } : {}),
          type: DYN,
          loc,
        },
        else_: {
          kind: "dynKeyGet",
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
          value: { kind: "varRef", localId: storage.source.id, type: DYN, loc },
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
    if (storage !== null)
      return {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
        value: { kind: "varRef", localId: storage.source.id, type: DYN, loc },
        type: DYN,
        loc,
      };
  }
  // `map.keys().next().value` on a fresh iterator: the first key (or value),
  // read through the native iteration primitives (no boxed iterator).
  {
    const first = lowerCollectionIteratorFirstValue(lowerer, expr, loc);
    if (first !== null) return first;
  }
  {
    const unionLength = lowerUnionLengthRead(lowerer, expr, loc);
    if (unionLength !== null) return unionLength;
  }
  // A name the JavaScript module does not export, read through its
  // namespace object: undefined (only a named import is a link error).
  const missingNamespaceMember = missingNamespaceMemberValue(lowerer, expr);
  if (missingNamespaceMember !== null) return missingNamespaceMember;
  // `(await import("./m.mjs")).member`: a dynamic namespace value's dotted
  // read takes the export dispatch a computed read takes (the receiver
  // evaluates first). Bound namespaces keep their identifier paths.
  const namespaceValueRead = lowerModuleNamespaceProperty(lowerer, expr);
  if (namespaceValueRead !== null) return namespaceValueRead;
  // `require.cache[file].member` (and the same read through a binding): the
  // Module view's live member, from the registry — Node's view is the
  // module's own object, so `exports` is the module's exports object.
  const moduleViewMember = lowerModuleViewMember(lowerer, expr);
  if (moduleViewMember) return moduleViewMember;
  // A JavaScript source reads one member of a standard namespace object
  // (`Intl.ListFormat`): resolve that member alone instead of building the
  // whole namespace object.
  const namespaceMember = lowerBuiltinNamespaceMemberRead(lowerer, expr, loc);
  if (namespaceMember !== null) return namespaceMember;
  // worker.performance: the Worker's event-loop utilization object. It is a
  // runtime call rather than a plain handle read so a program that reads it
  // links the loop metrics and marks the loop's start, which is what the
  // object reports.
  if (
    !expr.questionDotToken &&
    expr.name.text === "performance" &&
    isWorkerThreadsClass(lowerer, expr.expression, "Worker")
  ) {
    lowerer.usesWorkers = true;
    // The receiver is a Worker instance, so compiled code can run on another
    // thread.
    lowerer.workerThreads = true;
    return {
      kind: "libCall",
      fn: "worker.performance",
      args: [lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN)],
      type: DYN,
      loc,
    };
  }
  // worker.stdout and worker.stderr are Readables Node always answers, with
  // or without the Worker's stdout/stderr option. The streams unit is entered
  // before the read, so the stream the runtime creates on first read exists.
  if (
    !expr.questionDotToken &&
    (expr.name.text === "stdout" || expr.name.text === "stderr") &&
    isWorkerThreadsClass(lowerer, expr.expression, "Worker")
  ) {
    const read: IrExpr = {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
    return workerStdioSequence(read, loc);
  }
  // `fs.readFileSync` where `fs` is a require binding the file reassigns
  // (rebindable-requires.ts): the binding's storage holds whatever the
  // program stored, so the member is read from that checked-dynamic value.
  if (
    reboundRequireBindingOf(lowerer, expr.expression) !== null &&
    // A private name is never a string key: it stays the class's own
    // brand-checked access.
    !ts.isPrivateIdentifier(expr.name)
  ) {
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // A JavaScript source reading a member that resizes, grows or detaches a
  // buffer is the mutableBuffers fact (buffers.ts, t262-dc §2.4). The name
  // decides: the receiver may be a checked-dynamic value.
  if (MUTABLE_BUFFER_MEMBERS.has(expr.name.text) && isJsSourceFile(ts.getSourceFileOfNode(expr)))
    lowerer.buffersMutable = true;
  // `l.renderToString` where `l` is a module-local variable whose whole value
  // is a require() chosen at run time among static export tables
  // (react-dom/server.node.js): the slot the executed write filled, or Node's
  // TypeError when the read runs before that write (cjs-inline-require.ts).
  if (ts.isIdentifier(expr.expression) && expr.questionDotToken === undefined) {
    const aliasMember = cjsConditionalAliasMemberReadOf(lowerer, expr.expression, expr.name.text);
    if (aliasMember !== null) {
      if ("throwMessage" in aliasMember)
        return nodeThrowExpr(1, "", aliasMember.throwMessage, DYN, loc);
      return { kind: "varRef", localId: aliasMember.slot.id, type: aliasMember.slot.type, loc };
    }
  }
  // `ns.member` through a namespace import of a CommonJS module whose
  // namespace object has no such property (Node's lexer detects the
  // module's exports): Node reads undefined, and a namespace object
  // inherits nothing from Object.prototype.
  if (
    expr.questionDotToken === undefined &&
    ts.isIdentifier(expr.expression) &&
    ts.isIdentifier(expr.name)
  ) {
    const nsDep = cjsNamespaceImportDep(lowerer, expr.expression);
    if (nsDep !== null && !lowerer.cjsNamespaceOf(nsDep).names.has(expr.name.text))
      return cjsAbsentMemberValue(lowerer, expr, expr.name);
  }
  // The prototype of a held primitive constructor stays refused by name in
  // the pass that holds constructors untyped, as it is in the typed form (a
  // TypeScript source; JavaScript reads it from the untyped value). The
  // constructor's own name (`String.prototype`) is not a held value: a
  // binding that holds one (`const held = pick(String)`) is.
  if (
    lowerer.untypedConstructors &&
    expr.name.text === "prototype" &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    !namesStdlibGlobal(lowerer, expr.expression) &&
    builtinConstructorNames(lowerer, expr.expression) !== null
  )
    lowerer.noLowering("the prototype of a held built-in constructor", expr);
  // A method or accessor read on an instance whose prototype may have been
  // replaced (reprototyped-reads.ts).
  if (expr.questionDotToken === undefined && ts.isIdentifier(expr.name)) {
    const name = expr.name.text;
    const type = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    const info = type?.kind === "object" ? lowerer.classes.get(type.className) : undefined;
    if (
      info &&
      !info.fields.has(name) &&
      (lowerer.findMethodOn(info, name) || lowerer.findMethodOn(info, `get:${name}`))
    ) {
      const read = reprototypedGuard(
        lowerer,
        expr,
        expr.expression,
        loc,
        (boxed) => ({
          kind: "dynKeyGet",
          value: boxed,
          key: { kind: "strLit", value: name, type: STRING, loc },
          type: DYN,
          loc,
        }),
        () => lowerPropertyAccessExpr(lowerer, expr, loc),
      );
      if (read !== null) return read;
    }
  }
  const heldLoaderMember = heldLoaderMemberThrow(lowerer, expr);
  if (heldLoaderMember !== null) return heldLoaderMember;
  const arrayClassConstructor = lowerArrayClassConstructorRead(lowerer, expr, loc);
  if (arrayClassConstructor !== null) return arrayClassConstructor;
  // `x.constructor`, `x.constructor.name` and a static read through
  // `(x.constructor as typeof K)` on an instance of a program class: the
  // instance's own class answers (class-instance-constructor.ts).
  const instanceConstructor = lowerInstanceConstructorRead(lowerer, expr, loc);
  if (instanceConstructor !== null) return instanceConstructor;
  // `Set.prototype`, `Map.prototype`, `WeakMap.prototype` and
  // `WeakSet.prototype` as values in a JavaScript source: the runtime's
  // %<Class>.prototype% object, whose methods brand-check their receiver and
  // which carries Symbol.toStringTag. Brand-check tests call through it, so
  // this must answer BEFORE the builtin-constructor fence
  // (fenceBuiltinConstructorStaticRead) claims the read.
  {
    const collection = dynCollectionPrototypeClass(lowerer, expr);
    if (collection !== null)
      return {
        kind: "libCall",
        fn: "dyn.collectionPrototype",
        args: [strLit(collection, loc)],
        type: DYN,
        loc,
      };
  }

  // A createRequire loader's resolve read as a value (passed on, or
  // picked by `??`): a function that resolves its request at run time.
  // resolve.paths read as a value has no run-time lowering: a function
  // that throws the fence when called. Claimed before the generic
  // function-member reads below, which would otherwise read `.resolve`
  // off the loader's run-time value form.
  if (isCreateRequireResolveValue(lowerer, expr))
    return expr.name.text === "paths"
      ? createRequireResolveFenceValue(lowerer, expr, loc)
      : createRequireResolveValue(lowerer, expr, loc);
  // `R.#x` for a static private on a checked-dynamic receiver: the brand
  // check, then the native storage (private-statics.ts).
  {
    const staticPrivate = lowerStaticPrivateRead(lowerer, expr, loc);
    if (staticPrivate) return staticPrivate;
  }
  // `value.#x` on a checked-dynamic value, or on a checked extraction of
  // one: the field of the brand-checked receiver (checkedPrivateValue).
  if (ts.isPrivateIdentifier(expr.name)) {
    const owner = privateNameClass(lowerer, expr.name);
    const field = owner?.fields.get(expr.name.text);
    const probed = field ? tryLowerExpression(lowerer, expr.expression) : null;
    if (owner && field && probed && checkedDynamicValue(probed)) {
      const value = checkedDynamicValue(lowerer.lowerExpr(expr.expression))!;
      return {
        kind: "fieldGet",
        obj: checkedPrivateValue(lowerer, owner, expr, value, loc),
        className: owner.def.name,
        field: expr.name.text,
        type: field,
        loc,
      };
    }
  }
  // Node's navigator is never nullish, so `navigator?.userAgent` (zod's
  // Cloudflare probe) folds like `navigator.userAgent`.
  const navigator = lowerNavigatorMember(lowerer, expr, NODE_COMPAT_VERSION);
  if (navigator) return navigator;
  // util.inspect.custom: Symbol.for('nodejs.util.inspect.custom').
  if (isInspectCustomAccess(lowerer, expr)) {
    return {
      kind: "libCall",
      fn: "sym.for",
      args: [{ kind: "strLit", value: INSPECT_CUSTOM_DESCRIPTION, type: STRING, loc }],
      type: SYMBOL_T,
      loc,
    };
  }
  // util.promisify.custom: Symbol.for('nodejs.util.promisify.custom').
  if (isPromisifyCustomAccess(lowerer, expr)) {
    return {
      kind: "libCall",
      fn: "sym.for",
      args: [{ kind: "strLit", value: PROMISIFY_CUSTOM_DESCRIPTION, type: STRING, loc }],
      type: SYMBOL_T,
      loc,
    };
  }
  {
    const member =
      lowerBufferPrototypeMember(lowerer, expr) ?? lowerBufferPrototypeObject(lowerer, expr);
    if (member) return member;
  }
  // socket.type: "udp4" or "udp6", the socket's own family.
  if (
    !expr.questionDotToken &&
    expr.name.text === "type" &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "dgramSocket"
  ) {
    return {
      kind: "libCall",
      fn: "dgram.type",
      args: [lowerer.lowerExpr(expr.expression)],
      type: STRING,
      loc,
    };
  }
  // A dgram socket's method read as a value in JavaScript (`emit:
  // socket.emit.bind(socket)`): the socket crosses as its checked-dynamic
  // handle, whose methods are function values that dispatch on their
  // receiver, as the prototype methods do. The receiver is a native
  // socket whatever its declaration spells (the shipped types declare no
  // EventEmitter members), so the name decides.
  if (
    !expr.questionDotToken &&
    DGRAM_METHOD_VALUES.has(expr.name.text) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "dgramSocket"
  ) {
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // `fn.name` on a function parameter of a generic instance keyed by
  // its argument's static name (call-site specialization).
  {
    const staticName = staticFunctionNameRead(lowerer, expr);
    if (staticName !== null) return { kind: "strLit", value: staticName, type: STRING, loc };
  }
  // performance.nodeTiming / timeOrigin and PerformanceObserver's
  // supportedEntryTypes: the perf_hooks values no call lowering answers.
  {
    const perf = lowerPerfHooksProperty(lowerer, expr);
    if (perf) return perf;
  }
  // An IntervalHistogram's readings (min, max, mean, stddev, count, exceeds).
  {
    const reading = lowerHistogramProperty(lowerer, expr);
    if (reading) return reading;
  }
  // A createHistogram RecordableHistogram's readings and percentiles Map.
  {
    const reading = lowerRecordableHistogramProperty(lowerer, expr);
    if (reading) return reading;
  }
  // An X509Certificate's publicKey KeyObject.
  {
    const publicKey = lowerX509PublicKey(lowerer, expr);
    if (publicKey) return publicKey;
  }
  // An X509Certificate's issuerCertificate: certificates carry no issuer
  // chain, so the getter answers undefined (Node's prototype getter).
  {
    const issuer = lowerX509IssuerCertificate(lowerer, expr);
    if (issuer) return issuer;
  }
  // `.length` of a forwarded fixed tuple (a typed `arguments`, a tuple
  // rest parameter, an alias of either): the signature's arity.
  if (expr.name.text === "length" && !expr.questionDotToken) {
    const arity = typedArgumentsArity(lowerer, expr.expression);
    if (arity !== null) return { kind: "numLit", value: arity, type: F64, loc };
  }
  // `require("./x").member` over a program module's export table: the
  // module's %init at this position, then the member read exactly like
  // a `const m = require("./x")` binding's (cjs-inline-require.ts).
  if (!expr.questionDotToken) {
    const req = inlineNamespaceRequireOf(lowerer, expr.expression);
    if (req !== null && !lowerer.inlineRequireInitDone.has(req.call)) {
      return lowerWithInlineRequireInit(lowerer, req, () => lowerExpr(lowerer, expr));
    }
    // `module.exports` compared by identity inside its own module, or
    // refused by name as any other value (cjs-exports-object.ts).
    if (expr.name.text === "exports") {
      const exportsValue = lowerCjsExportsObjectValue(lowerer, expr);
      if (exportsValue) return exportsValue;
    }
    // tsc's `x_1.default` over a dependency whose whole export is one
    // value: that value (cjs-tsc-interop.ts).
    const interop = tscInteropDefaultValueOf(lowerer, expr);
    if (interop !== null) {
      const value = wholeExportValue(lowerer, interop.dep, expr);
      if (value !== null) return value;
    }
  }
  {
    const member = lifetimeRegionMemberOf(lowerer.program, expr, lowerer.experimentalFiles);
    if (member !== null)
      lowerer.noLowering(
        `LifetimeRegion.${member} (@scriptc/experimental) as a value`,
        expr,
        `call region.${member}(${member === "run" ? "fn" : ""}) directly`,
      );
  }
  {
    const table = lowerInternTableProperty(lowerer, expr);
    if (table) return table;
  }
  lowerThreadSlotsProperty(lowerer, expr);
  // `EventEmitter.name`, `zlib.Gzip.name`, `C.name` over a builtin
  // class alias.
  if (expr.name.text === "name" && !expr.questionDotToken) {
    const ref = builtinClassRefOf(lowerer, expr.expression);
    if (ref !== null) return { kind: "strLit", value: ref.name, type: STRING, loc };
  }
  // `Event.name`, `EventTarget.name`: a stdlib global class with an interned
  // constructor value (GLOBAL_CONSTRUCTOR_VALUES) answers the name the
  // runtime's own value carries, which is the global's name in Node.
  if (expr.name.text === "name" && !expr.questionDotToken) {
    const canonical = stdlibGlobalNameOf(lowerer, expr.expression);
    if (canonical !== null && GLOBAL_CONSTRUCTOR_VALUES.has(canonical))
      return { kind: "strLit", value: canonical, type: STRING, loc };
  }
  // `x.constructor.name` and `x.constructor` on an instance of
  // EventEmitter or a stream class (builtins/runtime-constructor.ts).
  if (expr.name.text === "name" && !expr.questionDotToken) {
    const ctor = runtimeConstructorReceiver(lowerer, expr.expression);
    if (ctor) return lowerRuntimeConstructorName(lowerer, ctor.receiver, loc);
  }
  {
    const ctor = runtimeConstructorReceiver(lowerer, expr);
    if (ctor) return lowerRuntimeConstructor(lowerer, expr, ctor.info);
  }
  // `x.constructor` on an instance of a builtin class (Date, Map, Set,
  // RegExp, Error, a URL, a Response, a typed array's element view, an
  // HTTP handle, ...): the class object the runtime answers a `.constructor`
  // read with, read through the checked-dynamic value. That answer is
  // Node's own — a program subclass of the class reports itself — and it is
  // the interned constructor `Date === Date` compares equal to, so identity
  // and `.name` both work. Program classes and the runtime constructor
  // classes above are claimed before this point.
  if (expr.name.text === "constructor" && !expr.questionDotToken) {
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    const info = mapped?.kind === "object" ? lowerer.classes.get(mapped.className) : undefined;
    const value = mapped?.kind === "object" ? lowerer.lowerExpr(expr.expression) : null;
    if (
      value !== null &&
      (info === undefined || info.decl === null) &&
      value.type.kind !== "dyn" &&
      lowerer.dynConvertible(value.type)
    ) {
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(value, DYN),
        key: { kind: "strLit", value: "constructor", type: STRING, loc },
        type: DYN,
        loc,
      };
    }
  }
  // `C.name` through a runtime-provided class VALUE (a `typeof Readable`
  // parameter): the class object's stored name.
  if (
    expr.name.text === "name" &&
    !expr.questionDotToken &&
    runtimeClassValueOfType(lowerer, lowerer.typeOf(expr.expression)) !== null
  ) {
    const read = lowerer.lowerFieldRead(expr);
    if (read) return read;
  }
  // Expando statics may still be absent even when JS inference sees
  // the eventual assignment's scalar type. Preserve the checked value.
  const staticField = lowerStaticFieldRead(lowerer, expr);
  if (staticField) return staticField;
  const prototypeData = lowerClassPrototypeData(lowerer, expr);
  if (prototypeData) return prototypeData;
  if (ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "prototype") {
    const prototype = lowerClassPrototypeData(lowerer, expr.expression);
    if (prototype)
      return {
        kind: "dynKeyGet",
        value: prototype,
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
  }
  // `F.prototype` on a constructor FUNCTION that is not a class: the live
  // prototype object the function owns, held checked-dynamically. A
  // defineProperty, defineProperties or setPrototypeOf on it mutates the
  // object every `new F()` instance inherits, exactly as in Node. Classes
  // keep the static prototype lowering above, and a standard library
  // global's prototype keeps its own path (Date.prototype's read surface)
  // or its fence, never this dynamic one. A JavaScript source already
  // reaches the function's own property through the untyped value; this is
  // the typed read TypeScript's checker gives the instance type.
  // A value whose checker type is a standard library constructor (the Date
  // constructor reached through an alias, `const D = Date`) keeps the
  // standard library member fence; only a program's own constructor
  // function gets the dynamic prototype read here.
  const receiverTypeSymbol = lowerer.typeOf(expr.expression).getSymbol();
  const stdlibConstructorValue =
    receiverTypeSymbol !== undefined && lowerer.isStdlibSymbol(receiverTypeSymbol);
  if (
    expr.name.text === "prototype" &&
    !expr.questionDotToken &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    stdlibGlobalNameOf(lowerer, expr.expression) === null &&
    !stdlibConstructorValue &&
    builtinConstructorNames(lowerer, expr.expression) === null &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "func"
  ) {
    const receiver = lowerer.lowerExpr(expr.expression);
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(receiver, DYN),
      key: { kind: "strLit", value: "prototype", type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // `super.x`: the base chain's GETTER, called directly (super
  // dispatch is static in JS — never through the dynamic class).
  // super.method() calls are routed at the call site; a bare super
  // property read lands here.
  if (expr.expression.kind === ts.SyntaxKind.SuperKeyword) {
    // In a static member: the base class's static, read with the current
    // receiver class as `this`.
    const viaStatic = lowerStaticSuperRead(lowerer, expr, loc);
    if (viaStatic) return viaStatic;
    return lowerer.lowerSuperAccessorRead(expr);
  }
  // Enum member reads (`E.A`) fold to their compile-time constants —
  // claimed FIRST so no receiver-shaped path (records, the
  // identifier fence on the enum object) sees them. lower-enums.ts.
  {
    const en = lowerEnumAccess(lowerer, expr);
    if (en) return en;
  }
  // `import.meta.<field>` — the file-backed ESM metadata that survives
  // compilation as a constant. Only direct, identifier-named reads are
  // claimed here; the bare meta object, computed access, writes, and
  // unsupported members continue through the generic module-loader fence
  // below. The source file is the module identity, so imported modules
  // receive their own filename/dirname and only the entry receives main.
  const importMeta = importMetaProperty(lowerer, expr);
  if (importMeta) return importMeta;
  // `require.main.filename` / `require.main?.filename` — CommonJS
  // entry-module identity: in a compiled binary require.main IS the
  // entry module (never undefined in a CJS graph, so the chain's guard
  // folds away), and its filename is the ENTRY file's real path —
  // Node's exact value when the same tree runs in place, exactly the
  // __filename stance. Checked BEFORE the optional-chain gate: the
  // checker types the chain `string | undefined`, but the value is a
  // compile-time string.
  if (isRequireMainFilename(lowerer, expr)) {
    return { kind: "strLit", value: lowerer.entry.fileName, type: STRING, loc };
  }
  const requireMain = lowerRequireMainProperty(lowerer, expr);
  if (requireMain) return requireMain;
  // `require.cache` as a value: the live cache object (Module._cache is the
  // same object in Node).
  const requireCacheValue = lowerRequireCacheValue(lowerer, expr);
  if (requireCacheValue) return requireCacheValue;
  const requireExtensions = lowerRequireExtensionsProperty(lowerer, expr);
  if (requireExtensions) return requireExtensions;
  const moduleProperty = lowerNodeModuleProperty(lowerer, expr);
  if (moduleProperty) return moduleProperty;
  const moduleStatic = lowerModuleClassStatic(lowerer, expr);
  if (moduleStatic) return moduleStatic;
  if (
    stdlibGlobalNameOf(lowerer, expr.expression) === "Symbol" &&
    [
      "iterator",
      "asyncIterator",
      "toStringTag",
      "toPrimitive",
      "hasInstance",
      "isConcatSpreadable",
      "match",
      "matchAll",
      "replace",
      "search",
      "split",
      "species",
      "unscopables",
      "dispose",
      "asyncDispose",
    ].includes(expr.name.text)
  ) {
    return {
      kind: "libCall",
      fn: "sym.wellKnown",
      args: [{ kind: "strLit", value: expr.name.text, type: STRING, loc }],
      type: { kind: "symbol" },
      loc,
    };
  }
  if (lowerer.stdlibGlobalMember(expr, "Object") === "freeze")
    return objectFreezeValue(lowerer, loc);
  // An Hmac has no copy() (Hash does): Node answers undefined, which
  // `typeof mac.copy` feature checks read. TypeScript rejects the read.
  if (
    expr.name.text === "copy" &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "cryptoHmac"
  ) {
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: lowerer.lowerExpr(expr.expression), loc }],
      result: dynUndefinedExpr(loc),
      type: DYN,
      loc,
    };
  }
  if (lowerer.stdlibGlobalMember(expr, "globalThis") === "console") {
    return { kind: "libCall", fn: "console.native", args: [], type: DYN, loc };
  }
  {
    // `globalThis.ReadableStream` in JavaScript: the class value.
    const webStream = lowerWebStreamClassRead(lowerer, expr);
    if (webStream) return webStream;
  }
  const consoleMember = lowerer.stdlibGlobalMember(expr, "console");
  if (consoleMember !== null) {
    // A program that replaces console members answers the replacement while
    // it is installed and the native method afterwards (console-overrides.ts);
    // the non-value members are then legitimate saved values.
    if (programPatchesConsole(lowerer))
      return consoleMemberRead(
        lowerer,
        lowerer.coerceToExpected({ kind: "strLit", value: expr.name.text, type: STRING, loc }, DYN),
        loc,
      );
    fenceConsoleMemberValue(lowerer, consoleMember, expr);
    return {
      kind: "dynKeyGet",
      value: { kind: "libCall", fn: "console.native", args: [], type: DYN, loc },
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // A read of a Node 24 global the native runtime does not implement
  // (globalThis.WebSocket, (globalThis as T).FormData, alias.X) is not a
  // capability probe: the branch below would answer undefined, where Node
  // has the constructor. Answer the constructor (host-global-values.ts);
  // constructing or calling it is the use that refuses (SC2020,
  // host-global).
  {
    const hostGlobal = hostGlobalNameOfMember(lowerer, expr);
    if (hostGlobal !== null) {
      if (hostGlobalCallTarget(expr)) lowerer.hostGlobalFence(hostGlobal, expr);
      return hostGlobalValue(lowerer, hostGlobal, expr);
    }
  }
  // A member read off that value (`WebSocket.OPEN`, `FormData.prototype`):
  // the value carries the function intrinsics only, and its prototype
  // carries the constructor link (`FormData.prototype.constructor`). Node's
  // class also has static members and instance methods, which native code
  // does not provide, so reading one is a use of that surface and refuses
  // (SC2020, host-global) instead of answering undefined.
  {
    const hostGlobal = hostGlobalNameOfRead(lowerer, expr.expression);
    if (hostGlobal !== null) {
      const statics = HOST_GLOBAL_STATICS.get(hostGlobal);
      if (
        !HOST_GLOBAL_VALUE_MEMBERS.has(expr.name.text) &&
        !(statics?.has(expr.name.text) ?? false)
      )
        lowerer.hostGlobalFence(hostGlobal, expr);
    } else {
      const prototypeOf = hostGlobalPrototypeOf(lowerer, expr.expression);
      if (prototypeOf !== null && !HOST_GLOBAL_PROTOTYPE_MEMBERS.has(expr.name.text))
        lowerer.hostGlobalFence(prototypeOf, expr);
    }
  }
  // A name the global object inherits from Object.prototype
  // (`globalThis.toString`, `host.hasOwnProperty`) is a read of
  // Object.prototype's member: the same read `Object.prototype.toString`
  // is, so the two compare equal. Without this the name would count as one
  // Node does not define and read as undefined. The read stays on the
  // global object in two cases: the program writes the name on the global
  // object (its own property answers), and a member Object.prototype has no
  // value for yet (it reads undefined there, as before). A call keeps its
  // own lowering.
  if (
    !expr.questionDotToken &&
    globalObjectInherits(expr.name.text) &&
    !isCalleeOf(expr) &&
    isGlobalObjectRead(lowerer, expr.expression)
  ) {
    const globalType = lowerer.typeOf(staticallySelected(lowerer, expr.expression));
    const own =
      globalThisWrittenNames(lowerer, globalType).has(expr.name.text) ||
      lowerer.globalThisComputedWrite;
    const holder: IrExpr =
      own || !globalObjectInheritedValue(expr.name.text)
        ? lowerGlobalObjectValue(lowerer, expr.expression, locOf(expr.expression))
        : { kind: "libCall", fn: "dyn.objectPrototype", args: [], type: DYN, loc };
    return {
      kind: "dynKeyGet",
      value: holder,
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // Missing host globals (Bun/Deno capability probes) have no binding
  // in a native program. Declared globals retain their own lowering;
  // arbitrary global-object mutation remains fenced. Preserve a dyn
  // undefined value so stored probes compose with optional calls. A
  // spelling whose static type names no members (`const host: any =
  // globalThis`) is the same object: the global object's own type says
  // whether the name is missing.
  if (
    stdlibGlobalNameOf(lowerer, expr.expression) === "globalThis" &&
    !lowerer.checker.getPropertyOfType(
      lowerer.typeOf(staticallySelected(lowerer, expr.expression)),
      expr.name.text,
    ) &&
    !globalObjectMember(lowerer, expr)
  ) {
    // A name the program stores on the global object
    // (`(_a = globalThis).__config ?? (_a.__config = {})`) reads back from
    // the global object's own properties.
    const globalType = lowerer.typeOf(staticallySelected(lowerer, expr.expression));
    if (
      globalThisWrittenNames(lowerer, globalType).has(expr.name.text) ||
      lowerer.globalThisComputedWrite
    ) {
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
    }
    // Node's navigator, which no bundled declaration types: JavaScript reads
    // it as a free name (isNavigatorGlobal), and TypeScript reaches it here
    // through a spelling of the global object typed `any`.
    if (expr.name.text === "navigator") return navigatorValue(loc);
    return dynUndefinedExpr(loc);
  }
  // `Uint8Array.prototype.toBase64` and its siblings, the base64/hex
  // feature probes libraries such as jose make: the methods are newer
  // than Node 24, whose Uint8Array prototype answers undefined for them.
  if (isUint8ArrayBase64Probe(lowerer, expr)) return dynUndefinedExpr(loc);
  if (expr.questionDotToken && expr.name.text === "electron") {
    const processProperty = lowerer.lowerProcessProperty(expr);
    if (processProperty) return processProperty;
  }
  // Optional chaining `a?.b`: the guard lowers here (a tag test around
  // the plain property lowering below); the handled marker keeps this
  // re-entrant dispatch from looping.
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) {
    const optionalAbort = lowerOptionalAbortProperty(lowerer, expr);
    if (optionalAbort !== null) return optionalAbort;
    return lowerer.lowerOptionalChain(expr);
  }
  // A member read on the tail of a chain guarded by an optional call
  // (`f?.().x`, `a?.m().x`): the read runs on the call's result inside the
  // callee guard, so an absent callee short-circuits and a present callee's
  // undefined result reaches the required member.
  if (!expr.questionDotToken) {
    const chainRead = lowerChainTailRead(lowerer, expr);
    if (chainRead) return chainRead;
  }
  // `a?.b.c` — the tail of a chain whose token sits deeper: the whole
  // tail short-circuits with the guard.
  if (!expr.questionDotToken && isOptionalChainTail(lowerer, expr)) {
    return lowerer.lowerOptionalChain(expr);
  }
  // Known Web handles retain their declared surface even when their
  // storage uses checked values. Apply this before generic reads.
  lowerer.fenceStaticAbortControllerMemberRead(expr);
  lowerer.fenceStaticResponseMember(expr, "read");
  lowerer.fenceStaticHeadersMember(expr, "read");
  lowerer.fenceStaticReadableStreamMember(expr, "read");
  // A typed Response property read stays in the static tier: read the
  // modeled property through the native handle and convert its box at the
  // boundary, rather than the class-dispatch helper's dynamic operation.
  {
    const staticResponse = lowerer.lowerStaticResponseRead(expr);
    if (staticResponse !== null) return staticResponse;
  }

  // — reading off null/undefined — bridged catchably like everything
  // at the boundary). `o?.x` arrives here too, through the chain
  // lowering's re-dispatch (a questionDotToken past the gate above is
  // always chain-handled; the receiver reads back as the chain's
  // bound handle).

  // `m.index` on a for-of-over-matchAll binding reads the companion-
  // index array at this iteration's cursor — always a number: every
  // drained row matched, so the lib's `.index` is never undefined
  // here (lowerForOfMatchAll).
  if (expr.name.text === "index" && !expr.questionDotToken && ts.isIdentifier(expr.expression)) {
    const sym = lowerer.checker.getSymbolAtLocation(expr.expression);
    const companion = sym !== undefined ? lowerer.matchAllIndexBindings.get(sym) : undefined;
    if (companion !== undefined && companion.ctx === lowerer.ctx) {
      return {
        kind: "arrayGet",
        arr: { kind: "varRef", localId: companion.idxsLocalId, type: arrayOf(F64), loc },
        index: { kind: "varRef", localId: companion.curLocalId, type: F64, loc },
        type: F64,
        loc,
      };
    }
  }
  // `re.exec(s)?.index` takes the same read: the chain lowering binds the
  // guarded receiver (non-nullish inside the guard) before re-dispatching.
  if (expr.name.text === "index" || expr.name.text === "input") {
    const represented = tryLowerExpression(lowerer, expr.expression);
    if (
      represented &&
      isMatchSliceType(lowerer, represented.type) &&
      (lowerer.isStdlibMember(expr) || isJsSourceFile(ts.getSourceFileOfNode(expr)))
    ) {
      const recv = represented;
      const key: IrExpr = { kind: "strLit", value: expr.name.text, type: STRING, loc };
      // A plain slice answers from its match source without a dynamic copy.
      const read: IrExpr = typeEquals(recv.type, arrayOf(STRING))
        ? { kind: "libCall", fn: "regex.resultProp", args: [recv, key], type: DYN, loc }
        : { kind: "dynKeyGet", value: lowerer.coerceToExpected(recv, DYN), key, type: DYN, loc };
      return lowerer.maybeNarrow(read, expr);
    }
  }
  // `m.groups` on a match result whose regex is statically known:
  // the compile-time record projection over the honest slice (or
  // Node's undefined when the pattern has no named groups) — see
  // lowerMatchGroupsRead.
  {
    const g = lowerMatchGroupsRead(lowerer, expr);
    if (g !== null) return g;
  }
  // `arguments.length` in a TYPED function whose signature is
  // FIXED-ARITY (no optional/default/rest parameters): tsc enforces
  // exact arity at every call site and call/apply/bind indirection is
  // fenced, so the actual count IS the declared count — a compile-time
  // constant. Arrows don't bind `arguments` (the walk skips them,
  // exactly JS's scoping). A signature with a parameter that can be
  // absent receives the hidden array of the arguments actually passed
  // instead (call-signatures.ts appendArgumentsParameter), and a
  // JavaScript source reads its array through the checked-dynamic
  // receiver path below.
  if (
    expr.name.text === "length" &&
    !expr.questionDotToken &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "arguments" &&
    ts.symbolNameOf(lowerer.typeOf(expr.expression).getSymbol()) === "IArguments" &&
    lowerer.isStdlibSymbol(lowerer.typeOf(expr.expression).getSymbol())
  ) {
    // The hidden array of the arguments this call received: its length is
    // the count.
    if (readsHiddenArguments(lowerer) && !isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const recv = lowerer.lowerExpr(expr.expression);
      if (recv.type.kind !== "dyn") {
        throw new InternalCompilerError("lowerer bug: hidden arguments array is not dynamic");
      }
      return lowerer.maybeNarrow(
        {
          kind: "dynCheck",
          value: {
            kind: "dynKeyGet",
            value: recv,
            key: { kind: "strLit", value: "length", type: STRING, loc },
            type: DYN,
            loc,
          },
          type: F64,
          loc,
        },
        expr,
      );
    }
    // A JavaScript source with a hidden array keeps the read it always had,
    // through the checked-dynamic receiver path below: there is no constant
    // to fold.
    let fn: ts.Node | undefined = readsHiddenArguments(lowerer) ? undefined : expr.parent;
    while (
      fn !== undefined &&
      !ts.isFunctionDeclaration(fn) &&
      !ts.isFunctionExpression(fn) &&
      !ts.isMethodDeclaration(fn) &&
      !ts.isConstructorDeclaration(fn) &&
      !ts.isGetAccessorDeclaration(fn) &&
      !ts.isSetAccessorDeclaration(fn)
    ) {
      fn = ts.isSourceFile(fn) ? undefined : fn.parent;
    }
    if (fn !== undefined) {
      const fixedArity = (fn as ts.FunctionLikeDeclaration).parameters.nodes.every(
        (p) =>
          p.questionToken === undefined &&
          p.initializer === undefined &&
          p.dotDotDotToken === undefined,
      );
      if (fixedArity) {
        // A `this` parameter is type-only: callers never pass it.
        const declared = (fn as ts.FunctionLikeDeclaration).parameters.nodes.filter(
          (p) => !isThisParameter(p),
        ).length;
        const contextual = contextualArgumentCount(lowerer, fn);
        if (contextual === "varies") {
          lowerer.unsupported(
            "SC1090",
            expr,
            "'arguments.length' in function expressions passed where the expected function type has optional or rest parameters (the count varies per call)",
          );
        }
        // Handed to untyped code, or where no one function type is
        // expected, the expression is called with any number of arguments.
        if (ts.isFunctionExpression(fn) && handedWithoutCallCount(lowerer, fn)) {
          lowerer.unsupported(
            "SC1090",
            expr,
            "'arguments.length' in a function expression handed where no function type is expected (the count each call passes is not known: name the parameters the function uses)",
          );
        }
        // A top-level declaration also used as a value reads the count its
        // caller stored (argument-counts.ts).
        if (ts.isFunctionDeclaration(fn) && lowerer.ctx.argumentCount !== undefined)
          return varRef(lowerer.ctx.argumentCount.id, F64, loc);
        if (
          (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) &&
          usedAsValue(lowerer, fn)
        ) {
          lowerer.unsupported(
            "SC1090",
            expr,
            ts.isFunctionDeclaration(fn) && argumentCountSlot(lowerer, fn) !== null
              ? "'arguments.length' in an arrow function inside a function that is also used as a value"
              : "'arguments.length' in methods, nested, async and generator functions used as values (a caller of the value can pass more arguments than the function declares)",
          );
        }
        const count = Math.max(declared, contextual ?? 0);
        // Calls through the expression's own name pass the declared count,
        // calls through the wider slot pass more: no constant answers both.
        if (count > declared && referencesOwnName(lowerer, fn)) {
          lowerer.unsupported(
            "SC1090",
            expr,
            "'arguments.length' in a function expression that is called both through its own name and through a function type with more parameters (the count varies per call)",
          );
        }
        return { kind: "numLit", value: count, type: F64, loc };
      }
      lowerer.unsupported(
        "SC1090",
        expr,
        "'arguments.length' in functions with optional, default, or rest parameters (the count varies per call — a fixed-arity signature folds to a constant)",
      );
    }
  }
  // CommonJS namespace binding (`const lib = require("./lib.js")`):
  // `lib.member` IS the member — the export table is alias plumbing,
  // so the NAME resolves exactly like a bare identifier reference
  // (resolveValueSymbol lands on the exporter's declaration and every
  // existing path — globals, function values, classes — applies).
  if (
    !expr.questionDotToken &&
    (lowerer.cjsLocalModuleBindingOf(expr.expression) ||
      (ts.isIdentifier(expr.name) &&
        lowerer.cjsWholeExportMemberOf(expr.expression, expr.name.text)))
  ) {
    // A module of a require() cycle whose exports are still being
    // assigned: the read is the live exports object's member, so a
    // member not yet assigned reads undefined while the cycle
    // initializes (and reports Node's warning), exactly as Node's
    // partial exports answer.
    if (ts.isIdentifier(expr.name)) {
      const partialDep = ts.isIdentifier(expr.expression)
        ? lowerer.cjsModuleBindingDepOf(expr.expression)
        : lowerer.cjsModuleRefDepOf(expr.expression);
      const partial =
        partialDep === null
          ? null
          : cjsPartialExportRead(lowerer, partialDep, expr.name.text, expr);
      if (partial !== null) return partial;
    }
    // A binding whose dep is a class-expression WHOLE export
    // (`module.exports = class {…}`): the member surface is the
    // CLASS's — `C.name` folds to NamedEvaluation's answer and own
    // statics read their globals (lowerStaticFieldRead resolves the
    // binding through the expression's own symbol). The plain
    // member-name delegation below would resolve `name` against the
    // stdlib var instead — a wrong VALUE, not a fence. Unknown
    // members fall through to the delegation (expando statics ride
    // their pre-registered export globals).
    const viaClass = lowerStaticFieldRead(lowerer, expr);
    if (viaClass) return viaClass;
    // A module whose whole export is chosen at run time among static
    // export tables (react/index.js's `module.exports = require(…)` in an
    // if/else): the member is that module's own slot, which its executed
    // branch filled. The checker's synthesized member symbols are shared
    // between modules that re-export the same tables, so the module decides.
    if (ts.isIdentifier(expr.name)) {
      const dep = ts.isIdentifier(expr.expression)
        ? lowerer.cjsModuleBindingDepOf(expr.expression)
        : lowerer.cjsModuleRefDepOf(expr.expression);
      const slot =
        dep === null ? null : lowerer.cjsConditionalWholeExportSlotOf(dep, expr.name.text);
      if (slot !== null) return { kind: "varRef", localId: slot.id, type: slot.type, loc };
    }
    // A member the module's exports object carries no export for reads
    // undefined in Node — the shipped JavaScript never defines it
    // (scheduler.production.js omits the log hooks react-dom reads). The
    // read is typed with the declaration it was written against plus the
    // undefined arm the runtime can hold. Object.prototype's own names
    // stay on their existing paths: a plain exports object inherits them.
    if (ts.isIdentifier(expr.name)) {
      const dep = ts.isIdentifier(expr.expression)
        ? lowerer.cjsModuleBindingDepOf(expr.expression)
        : lowerer.cjsModuleRefDepOf(expr.expression);
      if (dep !== null && cjsModuleLacksExport(lowerer, dep, expr.name.text, expr.name))
        return cjsAbsentMemberValue(lowerer, expr, expr.name);
    }
    return lowerExpr(lowerer, expr.name);
  }
  // `module.exports` READ in a CommonJS file whose whole export IS a
  // class expression (`module.exports = class …{}`): the read answers
  // the class VALUE — `new module.exports()` inside the module is the
  // requirer's `new C()` spelled locally. Top-level reads ABOVE the
  // assignment fall through to their existing fences (Node still
  // answers the original export object there); function bodies
  // resolve unconditionally — they run after the module evaluated,
  // the same approximation identifier exports already make. Every
  // other module.exports read keeps its existing story.
  if (
    !expr.questionDotToken &&
    isModuleExportsAccess(expr) &&
    isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)
  ) {
    const whole = cjsClassExprWholeExportOf(ts.getSourceFileOfNode(expr));
    if (whole) {
      let inBody = false;
      for (
        let p: ts.Node | undefined = expr.parent;
        p !== undefined && !ts.isSourceFile(p);
        p = p.parent
      ) {
        if (ts.isFunctionLike(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) {
          inBody = true;
          break;
        }
      }
      if (inBody || ts.tokenStartOfNode(expr) > whole.stmt.end) {
        return lowerer.classValueRef(lowerer.lowerClassExpressionInfo(whole.classExpr), expr);
      }
    }
  }
  // `module.exports` READ in a CommonJS file whose whole export is a single
  // value (`module.exports = function …`): after the assignment the read
  // answers that value, exactly what `module.exports.default =
  // module.exports` stores on the function. Reads above the assignment
  // keep their fences (Node still has the original exports object there).
  if (
    !expr.questionDotToken &&
    isModuleExportsAccess(expr) &&
    isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)
  ) {
    const sf = ts.getSourceFileOfNode(expr);
    const whole = cjsWholeExportValueOf(sf);
    if (whole !== null && ts.tokenStartOfNode(expr) > whole.assign.end) {
      const value = wholeExportValue(lowerer, sf, expr);
      if (value !== null) return value;
    }
  }
  // Replacing `module.exports` leaves `exports` on its original object.
  // Check before export-global lookup: the checker may give this read the
  // replacement's member symbol, despite the objects being different.
  {
    const ex = lowerReplacedExportsRead(lowerer, expr);
    if (ex) return ex;
  }
  // `module.exports.Sub` / `exports.Sub` READ in the same module: an
  // EXPRESSION-valued member rides its pre-registered export global —
  // exactly what requirers see through `require('./x').Sub`, and the
  // global IS the storage every `exports.Sub =` statement assigns, so
  // the read is Node's live member. Identifier-valued members have no
  // global (pure alias plumbing) and fall through unchanged; write
  // positions belong to the export-assignment machinery.
  {
    const writePos =
      ts.isBinaryExpression(expr.parent) &&
      expr.parent.left === expr &&
      expr.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    const g = cjsInFileExportGlobalOf(lowerer, expr);
    if (g && !writePos) return { kind: "varRef", localId: g.id, type: g.type, loc };
  }
  // Namespace-qualified reads (`N.x`, `A.B.C.f`, import= alias
  // chains): the member is a compile-time-known declaration of a
  // lowered namespace block — it resolves exactly like a bare
  // identifier reference (globals, function values, classes), guarded
  // by the namespace source-order fences (lower-namespaces.ts).
  if (!expr.questionDotToken) {
    const cjsDefault = cjsNamespaceDefaultValueOf(lowerer, expr);
    if (cjsDefault) return cjsDefault;
    const nsMember = nsMemberIdentOf(lowerer, expr);
    if (nsMember) {
      const memberSym = lowerer.checker.getSymbolAtLocation(nsMember);
      if (memberSym) fenceEarlyNsMemberRef(lowerer, expr, memberSym);
      // A member the module's functions reassign: Node's namespace kept the
      // value the module finished evaluating with (lower-modules.ts,
      // registerCjsNamespaceSnapshotGlobals).
      const snapshot = cjsNamespaceMemberSnapshotOf(lowerer, expr);
      if (snapshot) return { kind: "varRef", localId: snapshot.id, type: snapshot.type, loc };
      return lowerExpr(lowerer, nsMember);
    }
    // The same read through a receiver that evaluates
    // (`(await import("./m")).f`): the receiver runs first, for what it
    // does (the import evaluates the module, once), then the member reads
    // the exporter's binding. Without it the export's storage is read while
    // the module's body has not run.
    if (nsReceiverEvaluates(expr.expression)) {
      const evaluated = nsMemberIdentOf(lowerer, expr, true);
      if (evaluated) {
        const receiver = lowerExpr(lowerer, expr.expression);
        const value = lowerExpr(lowerer, evaluated);
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
          result: value,
          type: value.type,
          loc: value.loc,
        };
      }
      // A DYNAMIC namespace receiver (`(await import("./m.mjs")).default`):
      // the module's export dispatch answers the member by name (the same
      // path a computed read takes), after the receiver evaluates.
      const namespaceRead = lowerModuleNamespaceProperty(lowerer, expr);
      if (namespaceRead !== null) return namespaceRead;
    }
    // Expando function members (`foo.bar` after `foo.bar = 12`) read
    // through the closure's own-property table (the callable-member path
    // below); this only keeps the source-order fence (lower-expando.ts).
    fenceExpandoRead(lowerer, expr);
    // An AMBIENT namespace receiver (`M.x` where only `declare
    // namespace M` exists): the namespace object never exists at
    // runtime — Node's exact catchable ReferenceError at the access,
    // the ambient `declare const` stance.
    const ambientRoot = ambientNsRootOf(lowerer, expr.expression);
    if (ambientRoot !== null) {
      const t = ambientUndefReadType(lowerer, expr);
      if (t) return nsUndefRead(lowerer, ambientRoot.text, expr, t);
    }
  }
  // `this.<name>` inside a CJS export-table getter: Node binds the
  // receiver to module.exports — the read is the sibling getter's
  // lifted call.
  {
    const tm = lowerCjsExportTableThisMember(lowerer, expr);
    if (tm) return tm;
  }
  // Property signatures of class-backed protocols read implementing
  // classes' fields directly.
  if (!hasOptionalChainGuard(expr.expression)) {
    const typed = lowerProtocolPropertyRead(lowerer, expr);
    if (typed) return typed;
  }
  {
    const promiseMember = lowerPromiseConstructorRead(lowerer, expr);
    if (promiseMember) return promiseMember;
  }
  // A weak collection's method read as a VALUE in a JavaScript source
  // (`wm.has.call(x, k)` — the WeakMap/WeakSet brand-check tests): the
  // runtime's interned prototype function, which applies the method to its
  // own receiver and throws Node's TypeError for a foreign one. A direct
  // call keeps the instance fast path (`dynKeyGet` dispatches to the
  // handle), and an optional read keeps the fence.
  if (
    !expr.questionDotToken &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    !isCalleeOf(expr) &&
    // `WeakMap.prototype.has` is the prototype table's own read: it never
    // lowers the prototype object (a value read of `WeakMap.prototype`
    // is a fence), so leave that spelling there.
    !(
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === "prototype" &&
      stdlibGlobalNameOf(lowerer, expr.expression.expression) !== null
    )
  ) {
    const weak = lowerer.weakCollectionNamesOf(lowerer.typeOf(expr.expression));
    if (
      weak !== null &&
      weak.names.some((prototype) => WEAK_COLLECTION_METHOD_NAMES[prototype].has(expr.name.text))
    )
      return weakCollectionMethodValue(lowerer, expr, weak.names, weak.nullable, expr.name.text);
  }
  // The member reads of a JavaScript source that Node answers with a value
  // the declared type does not describe (node-value-reads.ts): answered
  // before the typed lowerings and never narrowed to the declared type.
  if (!expr.questionDotToken && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const untyped = lowerStreamHookRead(lowerer, expr) ?? untypedNodeMemberRead(lowerer, expr, loc);
    if (untyped !== null) return untyped;
  }
  const handled =
    lowerer.lowerProcessEnvGet(expr) ??
    lowerer.lowerServerProperty(expr) ??
    // diagnostics_channel Channel receivers — name/hasSubscribers
    // over the f64 channel handle.
    lowerer.lowerDiagnosticsChannelProperty(expr) ??
    // AsyncLocalStorage receivers — the name option.
    lowerAsyncLocalStorageProperty(lowerer, expr) ??
    // readline Interface receivers — the history and option members
    // over the f64 interface handle.
    lowerReadlineProperty(lowerer, expr) ??
    // TracingChannel receivers — the five event channels and
    // hasSubscribers over the f64 tracing handle.
    lowerer.lowerTracingChannelProperty(expr) ??
    lowerer.lowerTestCtxProperty(expr) ??
    lowerer.lowerProcessProperty(expr) ??
    lowerer.lowerProcessStreamProperty(expr) ??
    lowerer.lowerFsConstantsProperty(expr) ??
    // http2.constants.NGHTTP2_CANCEL (any constants-object spelling):
    // the baked-literal table.
    lowerer.lowerBuiltinConstantsProperty(expr) ??
    // Builtin namespace imports (`path.sep`, `os.EOL`,
    // `fs.constants.R_OK` where the root is `import * as ...`): the
    // same constants and per-member fences as named builtin imports.
    lowerer.lowerNamespaceBuiltinProperty(expr) ??
    lowerer.lowerJsonProperty(expr) ??
    lowerer.lowerErrorCodeProperty(expr) ??
    lowerer.lowerNumberStaticProperty(expr) ??
    lowerEventStaticProperty(lowerer, expr) ??
    lowerDOMExceptionStaticProperty(lowerer, expr) ??
    lowerWebSocketStaticProperty(lowerer, expr) ??
    lowerer.lowerMathProperty(expr) ??
    lowerer.lowerIntrinsicProperty(expr) ??
    // The _readableState/_writableState scalar READS (the suite's
    // asserts) — checked before the generic stream property surface:
    // the inner access maps no type of its own.
    lowerStreamStateProperty(lowerer, expr) ??
    // The five hooks answer from the stream hook state before the generic
    // stream property surface, which has no lowering for them on a plain
    // constructor stream.
    lowerStreamHookRead(lowerer, expr) ??
    lowerStreamObjectProperty(lowerer, expr) ??
    lowerAbortHandleProperty(lowerer, expr) ??
    lowerEventObjectProperty(lowerer, expr) ??
    lowerer.lowerUnionProperty(expr) ??
    // A builtin constructor reached through another binding (`const D =
    // Date; D.prototype`) holds its interned function value, which
    // models only name, length and constructor: a static member or the
    // prototype that no lowering above claimed keeps the SC2020 fence
    // rather than reading undefined through the field and dynamic reads.
    fenceBuiltinConstructorStaticRead(lowerer, expr) ??
    fenceMimeStaticRead(lowerer, expr) ??
    fenceSqliteStaticRead(lowerer, expr) ??
    lowerer.lowerFieldRead(expr);
  // A union-typed field read narrows like an identifier when the
  // checker has narrowed this use to one arm.
  if (handled) {
    if (
      handled.type.kind === "union" &&
      lowerer.armTag(handled.type.unionId, UNDEFINED_T) >= 0 &&
      handled.kind === "recordGet" &&
      lowerer.isRuntimeOptionalField(handled.shapeId, handled.field)
    )
      return handled;
    // A class field assigned a missing read: the checker narrows this
    // read to the assigned value's bare type, but the stored undefined
    // arm is real (`obj.n = bytes[i]; obj.n` is undefined in Node).
    if (runtimeOptionalClassField(lowerer, handled, expr)) return handled;
    // An erased `declare` field reads the instance (lowerFieldRead): the
    // declaration keeps the checker's type but no storage, and Node answers
    // undefined, so the read passes on unvalidated rather than failing a
    // conversion into that type.
    {
      const receiver = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      if (
        handled.type.kind === "dyn" &&
        receiver?.kind === "object" &&
        erasedDeclareField(lowerer, receiver.className, expr.name.text)
      )
        return handled;
    }
    return iteratorResultValueRead(lowerer, handled, expr) ?? lowerer.maybeNarrow(handled, expr);
  }
  // `globalThis.crypto` is the WebCrypto object the bare `crypto` answers.
  // An optional step off the global object (`globalThis?.crypto`) is the
  // same read: the global object is never nullish, so the chain lowering
  // admitted the guard (chainBlocked, not the raw token).
  if (
    !lowerer.chainBlocked(expr) &&
    stdlibGlobalNameOf(lowerer, expr.expression) === "globalThis" &&
    stdlibGlobalNameOf(lowerer, expr) === "crypto"
  ) {
    return { kind: "libCall", fn: "webcrypto.object", args: [], type: DYN, loc };
  }
  // In a TypeScript source, a built-in function or constructor read from
  // the global object (`globalThis.URL`, `global.Map`) is the read of its
  // bare name where that name has a value. Where it has none (a timer, a
  // built-in the compiler only calls), the read stays what it was: the
  // refusal below, raised when the statement runs, so a read in code the
  // program never reaches does not stop its build. A program that assigns
  // the member reads its own value back. A name Node does not define on
  // the global object (one the declarations type and Node 24 lacks, the
  // CommonJS module bindings) is not concerned: its member read answers
  // undefined where its bare name throws.
  if (!lowerer.chainBlocked(expr) && !isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const member = globalObjectMemberName(lowerer, expr);
    if (
      member !== null &&
      !nodeUndefinedGlobalName(member.text) &&
      !COMMONJS_MODULE_BINDINGS.has(member.text) &&
      builtinGlobalIsCallable(lowerer, member) &&
      !writesGlobalMember(lowerer, expr.expression, member.text)
    ) {
      const value = bareBuiltinValue(lowerer, member, loc);
      if (value !== null) return value;
    }
  }
  // `globalThis.<name>` that no lowering above claimed
  // (globalThis.SubtleCrypto, globalThis.localStorage
  // — the harness's capability-conditional knownGlobals adds): the
  // PROPERTY spelling of the identifier chokepoint's JS rule — a stdlib
  // global taken as a VALUE in a JavaScript source reads the value the
  // bare spelling reads (`globalThis.crypto` IS `crypto`, or identity
  // flows through Sets and === would disagree between the two spellings),
  // and one Node 24 does not define reads undefined. TypeScript sources
  // keep the SC2020 member fence below, like the bare form.
  if (
    !lowerer.chainBlocked(expr) &&
    stdlibGlobalNameOf(lowerer, expr.expression) === "globalThis" &&
    isJsSourceFile(ts.getSourceFileOfNode(expr))
  ) {
    const canonical = stdlibGlobalNameOf(lowerer, expr);
    if (canonical !== null) {
      if (canonical === "globalThis") return lowerGlobalValue(lowerer, expr);
      // A global the declarations type and Node 24 does not define (the
      // temporal global, localStorage), and the CommonJS module bindings,
      // which the global object does not hold by default. The global object
      // is mutable, so a program that installs either name there
      // (`globalThis.localStorage = …`, `globalThis.require = …`) reads its
      // own value back: the property lookup the bracket spelling already
      // performs. A name the program never writes stays the constant.
      if (nodeUndefinedGlobalName(canonical) || COMMONJS_MODULE_BINDINGS.has(canonical)) {
        if (programMayWriteGlobalName(lowerer, canonical, expr))
          return {
            kind: "dynKeyGet",
            value: lowerGlobalObjectValue(lowerer, expr.expression, locOf(expr.expression)),
            key: { kind: "strLit", value: canonical, type: STRING, loc },
            type: DYN,
            loc,
          };
        return dynUndefinedExpr(loc);
      }
      const value = jsSpecialGlobalValue(lowerer, canonical, loc);
      if (value) return value;
      return (
        builtinGlobalValueAt(lowerer, expr, canonical, loc, true) ??
        unloweredGlobalValue(lowerer, canonical, expr, loc)
      );
    }
  }
  // A member of a Node global object that no lowering above claimed
  // (`process.debugPort`, `performance.timeOrigin`, `crypto.subtle.digest`
  // as a value), in a JavaScript source: what Node has under that name
  // decides (node-value-reads.ts). A name Node's object does not have reads
  // undefined, as in Node (`process.browser`); a function is a function
  // value that refuses when it is called; any other value is refused by
  // name. Without this the member would be read off whatever the object
  // itself lowers to as a value, and the object has none. An optional step
  // over the object is the same read: the chain lowering re-dispatches it
  // when the receiver is a Node global that is always defined, so `?.`
  // cannot short-circuit (`process?.browser` reads what `process.browser`
  // does).
  if (
    (expr.questionDotToken === undefined || lowerer.chainHandled.has(expr)) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr))
  ) {
    const object = nodeGlobalObjectOf(lowerer, expr.expression);
    // process.emit / process.reallyExit are replaceable function members
    // with a value of their own (process-overrides.ts): let the later hook
    // answer them instead of the node-object member census.
    const replaceable =
      object === "process" && (expr.name.text === "emit" || expr.name.text === "reallyExit");
    if (object !== null && !replaceable) {
      // The Crypto object's subtle member is the module's SubtleCrypto
      // instance, read through the object the direct path initializes. Only
      // a receiver PROVEN to hold that object at this use can skip the
      // property read: an unproven binding (a var initialized in dead code,
      // a let without a dominating initializer) may be undefined or hold
      // another value, and Node evaluates the read, throwing.
      if (object === "crypto" && expr.name.text === "subtle") {
        let receiverExpr: ts.Expression = expr.expression;
        while (ts.isParenthesizedExpression(receiverExpr)) receiverExpr = receiverExpr.expression;
        const proven =
          stdlibGlobalNameOf(lowerer, receiverExpr) === "crypto" ||
          (!ts.isIdentifier(receiverExpr) &&
            nodeGlobalObjectOf(lowerer, receiverExpr) === "crypto") ||
          isWebcryptoObject(lowerer, receiverExpr, new Set(), expr);
        if (proven) {
          const value = lowerer.webcryptoSubtleValue(loc);
          const receiver = lowerer.lowerExpr(expr.expression);
          return {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: receiver, loc }],
            result: value,
            type: DYN,
            loc,
          };
        }
      } else {
        const value = unloweredGlobalObjectMember(
          lowerer,
          object,
          expr.name.text,
          expr,
          loc,
          lowerer.isStdlibMember(expr),
        );
        if (value !== null) return value;
      }
    }
  }
  // A JS receiver whose CHECKER type has no mapping (`mustCallChecks
  // .length` where the binding is an evolving any[] living as a
  // checked-dynamic global): the stdlib member fence below would blame
  // the unmappable checker type (`any[].length`), but the VALUE is a
  // dyn node — lower the receiver first and read through the dyn keyed
  // read (ARR answers length; everything else JS's own-property
  // answer). Mapped receivers keep the fence-first order: their
  // members' gaps are real surface gaps ([1,2].entries), not
  // representation artifacts. `.length` on a receiver whose checker
  // ARRAY type lowers to the checked-dynamic representation —
  // `unknown[]`, the collapsed `(string | object)[]`, and the `any[]`
  // an Array.isArray guard narrows a collapsed union to — is the checked-dynamic tree
  // array's OWN length (a keyed read the ARR kind answers exactly),
  // never an `Array.prototype` surface gap; both source languages.
  // Prototype-method VALUE reads (`ps.map` unparenthesized) keep the
  // fence-first order: a stored-member undefined would mis-answer
  // them, and calls dispatch through the dyn method machinery
  // instead.
  if (
    (isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      (lowerer.mapTypeOf(lowerer.typeOf(expr.expression)) === null ||
        (lowerer.typeOf(expr.expression).flags & ts.TypeFlags.Never) !== 0 ||
        // A never-tainted receiver type maps (never rides as f64) but
        // its VALUE lowered checked-dynamic — same dyn read.
        neverTaintedJsType(lowerer, expr.expression, lowerer.typeOf(expr.expression)))) ||
    (expr.name.text === "length" &&
      (lowerer.checkerAnyArray(expr.expression) ||
        (lowerer.checker.isArrayType(lowerer.typeOf(expr.expression)) &&
          lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "dyn")))
  ) {
    const recv = lowerer.lowerExpr(expr.expression);
    if (recv.type.kind === "dyn") {
      const key: IrExpr = {
        kind: "strLit",
        value: expr.name.text,
        type: STRING,
        loc: locOf(expr.name),
      };
      const opt = hasOptionalChainGuard(expr.expression, lowerer);
      return lowerer.maybeNarrow(
        {
          kind: "dynKeyGet",
          key,
          ...(opt ? { optional: true as const } : {}),
          value: recv,
          type: DYN,
          loc,
        },
        expr,
      );
    }
    if (
      expr.name.text === "length" &&
      (recv.type.kind === "array" || recv.type.kind === "string")
    ) {
      return recv.type.kind === "array"
        ? { kind: "arrIntrinsic", method: "length", receiver: recv, args: [], type: F64, loc }
        : { kind: "strIntrinsic", method: "length", receiver: recv, args: [], type: F64, loc };
    }
  }
  if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && expr.name.text === "constructor") {
    const receiver = tryLowerExpression(lowerer, expr.expression);
    if (
      receiver?.type.kind === "dyn" ||
      (receiver?.type.kind === "object" &&
        !lowerer.classes.get(receiver.type.className)?.fields.has("constructor"))
    ) {
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: "constructor", type: STRING, loc },
        type: DYN,
        loc,
      };
    }
  }
  // A plain record's inherited Object.prototype members READ as values
  // (`o.constructor`, `o.valueOf`, `({}).toString`, the isPlainObject and
  // deep-equal idioms): the record boxes into its dynamic view, whose
  // read answers the interned Object constructor and Object.prototype
  // methods — the same values `Object` and `Object.prototype.valueOf`
  // read, so identity comparisons are exact. Calls keep their own
  // lowerings; a record declaring the name reads its field.
  if (
    OBJECT_PROTOTYPE_VALUE_READS.has(expr.name.text) &&
    !isCalleeOf(expr) &&
    // `X.prototype.toString` keeps the builtin prototype-method lowering.
    !(ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "prototype")
  ) {
    const receiver = tryLowerExpression(lowerer, expr.expression);
    const name = expr.name.text;
    const shape =
      receiver?.type.kind === "record" ? lowerer.shapes.get(receiver.type.shapeId) : undefined;
    const info =
      receiver?.type.kind === "object" ? lowerer.classes.get(receiver.type.className) : undefined;
    const inherits =
      receiver?.type.kind === "dyn" ||
      (shape !== undefined && !shape.tuple && !shape.fields.some((field) => field.name === name)) ||
      (info !== undefined &&
        name !== "constructor" &&
        !info.fields.has(name) &&
        !lowerer.findMethodOn(info, name) &&
        !lowerer.findMethodOn(info, `get:${name}`));
    if (receiver !== null && receiver !== undefined && inherits) {
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: name, type: STRING, loc },
        type: DYN,
        loc,
      };
    }
  }
  // `f.caller` / `f.arguments` on a FUNCTION-typed JavaScript value: the
  // spec's restricted function properties. Compiled functions are
  // strict-mode function objects, so the own-property lookup misses and
  // Function.prototype's %ThrowTypeError% accessor answers, exactly as in
  // Node. (V8 additionally gives a SLOPPY function own caller/arguments
  // data properties with the value null; that reflection belongs to the
  // engine, not to the strict function objects a compiled function is.)
  if (
    (expr.name.text === "caller" || expr.name.text === "arguments") &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.questionDotToken === undefined
  ) {
    const restricted = tryLowerExpression(lowerer, expr.expression);
    // Every compiled function is a strict-mode function object, so the
    // answer does not depend on whether its value boxes into the dynamic
    // tier: a shape method, a class method, or a generator function throws
    // here exactly like a declared function.
    if (restricted?.type.kind === "func") {
      const thrown = nodeThrowExpr(
        1,
        "",
        "'caller', 'callee', and 'arguments' properties may not be accessed on strict mode functions or the arguments objects for calls to them",
        DYN,
        loc,
      );
      // The receiver is evaluated before the property is read: its effects
      // and its own exception come first (`(step(), f).caller`).
      const read: IrExpr = isSafeToDiscard(restricted)
        ? thrown
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: restricted, loc: restricted.loc }],
            result: thrown,
            type: DYN,
            loc,
          };
      return lowerer.maybeNarrow(read, expr);
    }
  }
  // A client function chosen at run time (`const requestFn = c ?
  // https.request : http.request`): both arms are Node's `request` (the
  // .get pair both are `get`), and the length follows the arm the program
  // picked — https.request.length is 0, http.request.length 3.
  if (expr.name.text === "name" || expr.name.text === "length") {
    const ident = ts.isIdentifier(expr.expression) ? expr.expression : null;
    const sym = ident ? lowerer.resolveValueSymbol(ident) : undefined;
    const binding = sym ? httpClientFnBindingOf(lowerer, sym) : undefined;
    if (binding) {
      if (expr.name.text === "name")
        return { kind: "strLit", value: binding.member, type: STRING, loc };
      const httpLength = 3;
      const httpsLength = binding.member === "get" ? 3 : 0;
      if (httpsLength === httpLength) return { kind: "numLit", value: httpLength, type: F64, loc };
      const secure: IrExpr =
        binding.secureStorage !== undefined
          ? httpClientSecureRef(lowerer, binding, expr, loc)
          : lowerer.lowerCondition(binding.cond);
      return {
        kind: "ternary",
        cond: binding.trueSecure
          ? secure
          : { kind: "unary", op: "!", operand: secure, type: BOOL, loc },
        then: { kind: "numLit", value: httpsLength, type: F64, loc },
        else_: { kind: "numLit", value: httpLength, type: F64, loc },
        type: F64,
        loc,
      };
    }
  }
  // `f.name` / `f.length` / own properties on a FUNCTION-typed JS
  // value (the mustCall wrapper's function-instance members): read
  // through the dyn box — the closure's own-property table answers
  // first (defineProperties writes land there), then the box's
  // best-effort static name and the declared arity; anything else is
  // the own-property answer, undefined. Function.prototype METHOD
  // names stay fenced (a stored-member undefined would mis-answer
  // `f.call` as a value). Static callable values keep the existing TS fence; checked callable
  // storage can expose its own name and length in both source languages.
  if (
    !["apply", "bind", "call", "toString", "caller", "arguments"].includes(expr.name.text) &&
    (isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
      expr.name.text === "name" ||
      expr.name.text === "length" ||
      expr.name.text === "constructor")
  ) {
    const probed = presentFunctionEntry(
      lowerer,
      tryLowerExpression(lowerer, expr.expression),
      expr.name.text,
      locOf(expr),
    );
    // A builtin function value's own name and length are fixed when the
    // adapter is built: answer them without boxing the closure. Node's
    // wrapper names (`process.cwd` is `wrappedCwd`) and lengths that
    // differ from the adapter's parameters (`fs.readFile.length` is 3)
    // come from the same table the boxed value reports.
    if (
      probed?.type.kind === "func" &&
      (expr.name.text === "name" || expr.name.text === "length")
    ) {
      const identity = lowerer.builtinFunctionIdentity(probed);
      if (
        expr.name.text === "name" &&
        identity.fnName !== undefined &&
        !identity.fnNameMainThreadOnly
      )
        return { kind: "strLit", value: identity.fnName, type: STRING, loc };
      if (expr.name.text === "length" && identity.fnLength !== undefined)
        return { kind: "numLit", value: identity.fnLength, type: F64, loc };
    }
    // Inferred callable returns can use checked storage even when the
    // checker still describes a function. Read its actual dyn value;
    // the ambient Function member must not hide its own properties.
    const receiverType = lowerer.typeOf(expr.expression);
    const receiverSymbol = receiverType.getSymbol();
    const checkedFunction =
      lowerer.checker.getCallSignatures(receiverType).length > 0 ||
      (receiverSymbol !== undefined &&
        ts.symbolName(receiverSymbol) === "Function" &&
        lowerer.isStdlibSymbol(receiverSymbol));
    if (probed?.type.kind === "dyn" && checkedFunction) {
      const key: IrExpr = {
        kind: "strLit",
        value: expr.name.text,
        type: STRING,
        loc: locOf(expr.name),
      };
      const opt = hasOptionalChainGuard(expr.expression, lowerer);
      return lowerer.maybeNarrow(
        {
          kind: "dynKeyGet",
          key,
          value: probed,
          ...(opt ? { optional: true as const } : {}),
          type: DYN,
          loc,
        },
        expr,
      );
    }
    if (
      (isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
        expr.name.text === "name" ||
        expr.name.text === "length" ||
        expr.name.text === "constructor") &&
      probed?.type.kind === "func" &&
      canBoxFuncIntoDyn(
        probed.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      // A function is named by its definition, through const aliases: a
      // builtin module member whose Node name differs from the member
      // (`process.cwd` is `wrappedCwd`) by the module table, anything else
      // by the property or function it reads. A builtin function value
      // keeps its length when that is not its adapter's parameter count
      // (`Math.max.length` is 2).
      const builtinName = builtinValueNameOf(expr.expression, lowerer);
      // The static name is the one the source proves (jsFuncNameOf): a
      // member or a parameter holds whatever function was stored in it
      // (`column.parse.name` is "String"), and the box then takes the
      // function's own name.
      const fnName = builtinName ?? jsFuncNameOf(expr.expression, lowerer);
      const identity = lowerer.builtinFunctionIdentity(probed);
      const fnLength = identity.fnLength;
      const boxed: IrExpr = {
        kind: "dynFrom",
        value: probed,
        type: DYN,
        ...(fnName !== null ? { fnName } : {}),
        ...(fnLength !== undefined ? { fnLength } : {}),
        ...(builtinName !== null && identity.fnNameMainThreadOnly
          ? { fnNameMainThreadOnly: true as const }
          : {}),
        loc,
      };
      const key: IrExpr = {
        kind: "strLit",
        value: expr.name.text,
        type: STRING,
        loc: locOf(expr.name),
      };
      return lowerer.maybeNarrow({ kind: "dynKeyGet", key, value: boxed, type: DYN, loc }, expr);
    }
  }
  // A NARROWED IteratorResult receiver (`if (!r.done) r.value` — the
  // checker narrows to IteratorYieldResult/IteratorReturnResult, whose
  // own type cannot map: the shared record shape needs BOTH channels):
  // the receiver's LOWERED record still carries the field, so the read
  // is an ordinary recordGet — maybeNarrow then bridges the union slot
  // to the checker's narrowed arm, exactly like a union field read.
  if (expr.name.text === "done" || expr.name.text === "value") {
    const receiverType = lowerer.typeOf(expr.expression);
    const recvSym =
      ts.symbolNameOf(receiverType.getAliasSymbol()) === "IteratorResult"
        ? receiverType.getAliasSymbol()
        : receiverType.getSymbol();
    if (
      ((recvSym !== undefined && ts.symbolName(recvSym) === "IteratorResult") ||
        (recvSym !== undefined && ts.symbolName(recvSym) === "IteratorYieldResult") ||
        (recvSym !== undefined && ts.symbolName(recvSym) === "IteratorReturnResult")) &&
      recvSym.declarations.some(
        (d) =>
          (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) &&
          lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
      )
    ) {
      const recv = lowerer.lowerExpr(expr.expression);
      if (recv.type.kind === "dyn")
        return lowerer.maybeNarrow(
          {
            kind: "dynKeyGet",
            value: recv,
            key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
            type: DYN,
            loc,
          },
          expr,
        );
      if (recv.type.kind === "record") {
        const shape = lowerer.shapes.get(recv.type.shapeId);
        const field = shape?.fields.find((f) => f.name === expr.name.text);
        if (field) {
          const read: IrExpr = {
            kind: "recordGet",
            obj: recv,
            shapeId: recv.type.shapeId,
            field: field.name,
            type: field.type,
            loc,
          };
          return iteratorResultValueRead(lowerer, read, expr) ?? lowerer.maybeNarrow(read, expr);
        }
      }
    }
  }
  // A chain rooted at an initializer-less ambient `declare const/var`
  // whose declared type has NO mapping (mappable roots compose through
  // the bare-read undefRead and never reach here): Node throws the
  // catchable ReferenceError at the ROOT read before any member
  // matters, so the whole access lowers to that throw — typed by the
  // use site, or by the context it flows into (the throw never
  // returns, so the dummy is never observed).
  {
    const ambientRoot = ambientUndefVarRootOf(lowerer, expr);
    if (ambientRoot !== null) {
      const t = ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr);
      if (t) return nsUndefRead(lowerer, ambientRoot.text, expr, t);
    }
  }
  // Checked-dynamic stdlib results retain ambient property symbols,
  // including parseArgs tokens narrowed to anonymous union arms. Only
  // members owned by these implemented families bypass the stdlib fence.
  const segmentDataSymbol = lowerer.typeOf(expr.expression).getSymbol();
  const segmentDataProperty =
    segmentDataSymbol !== undefined &&
    ts.symbolName(segmentDataSymbol) === "SegmentData" &&
    lowerer.isStdlibSymbol(segmentDataSymbol) &&
    ["segment", "index", "input", "isWordLike"].includes(expr.name.text);
  // os.constants members vary by platform (the declared groups list
  // every platform's names): a number member reads as `number |
  // undefined`, like an array element, and a group stays checked.
  const osConstants = isOsConstantsType(lowerer.typeOf(expr.expression), lowerer.osConstantsCtx());
  // module.constants.compileCacheStatus has the same four numbers
  // everywhere: a member reads as the number it is declared to be.
  const moduleConstants = isModuleConstantsType(
    lowerer.typeOf(expr.expression),
    lowerer.osConstantsCtx(),
  );
  if (
    isParseArgsDynProperty(lowerer, expr) ||
    isStatFsDynProperty(lowerer, expr) ||
    isImportMetaDynProperty(lowerer, expr) ||
    // Covers the compile cache result and options, the source-map support
    // record and its options, and a SourceMap's members.
    isModuleDynProperty(lowerer, expr) ||
    segmentDataProperty ||
    osConstants ||
    moduleConstants ||
    // A record, not the Lowerer itself: the compiler lowers its own source,
    // and a class instance does not width-coerce to this shape.
    isLegacyUrlSymbol(lowerer.checker.getSymbolAtLocation(expr.name), {
      isStdlibFile: (sf: ts.SourceFile) => lowerer.isStdlibFile(sf),
      symbolProvenance: lowerer.symbolProvenance,
      verifySymbolProvenance: lowerer.verifySymbolProvenance,
    })
  ) {
    const recv = lowerer.lowerExpr(expr.expression);
    if (recv.type.kind === "dyn") {
      const key: IrExpr = {
        kind: "strLit",
        value: expr.name.text,
        type: STRING,
        loc: locOf(expr.name),
      };
      const opt = hasOptionalChainGuard(expr.expression, lowerer);
      const read: IrExpr = {
        kind: "dynKeyGet",
        key,
        ...(opt ? { optional: true as const } : {}),
        value: recv,
        type: DYN,
        loc,
      };
      if (osConstants) {
        return lowerer.mapTypeOf(lowerer.typeOf(expr))?.kind === "f64"
          ? lowerer.coerceToExpected(read, lowerer.withUndefinedArm(F64))
          : read;
      }
      if (moduleConstants) {
        return lowerer.mapTypeOf(lowerer.typeOf(expr))?.kind === "f64"
          ? lowerer.coerceToExpected(read, F64)
          : read;
      }
      return lowerer.maybeNarrow(read, expr);
    }
  }
  // A member read through a NULLISH generic binding (`const i: I<A &
  // B> = null as any; const _i: I<A> = i.something` — the receiver
  // provably holds null/undefined forever): the read throws Node's
  // exact TypeError at the access.
  if (ts.isIdentifier(expr.expression) && expr.questionDotToken === undefined) {
    const unit = nullishGenericBindingUnitOf(lowerer, lowerer.resolveValueSymbol(expr.expression));
    if (unit !== null) {
      const t =
        ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr) ?? F64;
      return nodeThrowExpr(
        1,
        "",
        `Cannot read properties of ${unit} (reading '${expr.name.text}')`,
        t,
        loc,
      );
    }
  }
  // A stdlib-declared member (`message` of an interface extending Error)
  // on a catch binding narrowed to a structural type: the binding reads
  // as its checked-dynamic value, so the member does too.
  if (!expr.questionDotToken && lowerer.caughtLocalOf(expr.expression)) {
    const recv = lowerer.lowerExpr(expr.expression);
    if (recv.kind === "caughtToDyn") {
      const read: IrExpr = {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
        value: recv,
        type: DYN,
        loc,
      };
      const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
      return declared && declared.kind !== "void" ? lowerer.coerceToExpected(read, declared) : read;
    }
  }
  // `name` or `message` of a value that is an error object, read through an
  // intersection that restates the member (`Error & { name?: string }`, the
  // result of an assertion or a type guard): the value is the error itself,
  // so the error reader answers, as it does on the class.
  if (
    !expr.questionDotToken &&
    (expr.name.text === "name" || expr.name.text === "message") &&
    lowerer.typeOf(expr.expression).isIntersectionType()
  ) {
    const error = tryLowerExpression(lowerer, expr.expression);
    if (
      error?.type.kind === "object" &&
      (error.type.className === "%Error" || lowerer.isSubclassOf(error.type.className, "%Error"))
    ) {
      return lowerer.maybeNarrow(errorPropertyRead(lowerer, error, expr.name.text), expr);
    }
  }
  // The inherited `size` of a class declared `extends Map` is
  // Map.prototype's getter over the hidden map, claimed before the lib
  // fence sees the stdlib declaration it inherits.
  {
    const recvMapped = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    if (recvMapped?.kind === "object" && expr.name.text === "size") {
      const info = lowerer.classes.get(recvMapped.className);
      const root = info ? mapRootOf(info) : null;
      if (
        info &&
        root !== null &&
        lowerer.findMethodOn(info, "size") === null &&
        lowerer.findMethodOn(info, "get:size") === null &&
        lowerer.findMethodOn(info, "set:size") === null &&
        !info.fields.has("size")
      ) {
        const value = lowerer.lowerExpr(expr.expression);
        if (value.type.kind === "object") {
          const loc = locOf(expr);
          return {
            kind: "mapIntrinsic",
            method: "size",
            receiver: {
              kind: "fieldGet",
              obj: lowerer.upcastTo(value, root.def.name),
              className: root.def.name,
              field: MAP_STORE_FIELD,
              type: {
                kind: "map",
                key: root.extendsMap!.key,
                value: root.extendsMap!.value,
              },
              loc,
            },
            args: [],
            type: F64,
            loc,
          };
        }
      }
    }
  }
  // `process.emit` / `process.reallyExit` as values: the program's
  // replacement when it stored one, the native value before that
  // (process-overrides.ts). A capture of the native value forwards to the
  // runtime's own emission.
  if (
    !expr.questionDotToken &&
    (expr.name.text === "emit" || expr.name.text === "reallyExit") &&
    nodeGlobalObjectOf(lowerer, expr.expression) === "process"
  ) {
    return processOverrideRead(
      lowerer,
      expr.name.text === "emit" ? PROCESS_EMIT : PROCESS_REALLY_EXIT,
      locOf(expr),
    );
  }
  // The lib fence's PROPERTY chokepoint: a stdlib-declared member that
  // no lowering above claimed ([1,2].entries, Math.SQRT2, Promise.all,
  // re.exec as a value, ...) reports SC2020 here.
  lowerer.stdlibMemberFence(expr);
  // The npm chokepoint: a member on a package-typed receiver in a
  // static build — attributed to the package, like every other site.
  lowerer.npmMemberFence(expr);
  // A property read rooted at a BLOCKED binding: the declaration
  // carries the real diagnostic — the SC2004 cascade, not a generic
  // "property access" rejection.
  {
    let root: ts.Expression = expr.expression;
    while (ts.isPropertyAccessExpression(root)) root = root.expression;
    if (ts.isIdentifier(root) && lowerer.isBlockedBinding(lowerer.resolveValueSymbol(root))) {
      lowerer.pushDiag(blockedBindingUseDiag(root.text, loc));
      throw new PoisonError();
    }
  }
  // Nothing claimed the member. Lower the RECEIVER before rejecting:
  // when the receiver itself is the blocker (`(await import(x)).y` —
  // the dynamic import is the unsupported part), ITS diagnostic is the
  // honest one, not a generic recitation about the outer dot. A
  // receiver that lowers cleanly means the MEMBER is the gap — name
  // the property and the receiver's type instead of "property access".
  let recvLowered = lowerer.lowerExpr(expr.expression);
  // A PRESENCE PROBE of a member read through an erased assertion
  // (`typeof (u as R).member`, `(u as R).member !== undefined`): Node
  // reads the property off the value actually stored, so an arm that does
  // not declare it answers undefined. lowerAsExpression deferred the
  // assertion's checked extraction for this read; answer it per arm
  // (assertedMemberRead), and only a member with no per-arm answer applies
  // the extraction the assertion would otherwise have taken (a lying
  // assertion still throws on a real use, never on the probe).
  {
    const assertion = assertedReceiverNode(expr.expression);
    const target = assertion
      ? deferredMemberReadTarget(lowerer, assertion, expr, recvLowered)
      : null;
    if (target !== null) {
      const read = assertedMemberRead(lowerer, expr.expression, expr.name.text, recvLowered, loc);
      if (read) return read;
      recvLowered = applyDeferredAssertion(lowerer, recvLowered, target, loc);
    }
  }
  // A receiver whose value union holds record types the checker's subtype
  // reduction folded into its type (`{ status } | { status, value }` typed
  // `{ status }`, a call of a function with an inferred return type): read
  // through the checker's type, converting the wider arms.
  if (recvLowered.type.kind === "union") {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    if (
      declared !== null &&
      declared.kind === "record" &&
      widensReducedRecords(lowerer, declared, recvLowered.type)
    ) {
      const helper = widthNarrowHelper(lowerer, recvLowered.type.unionId, declared, loc);
      if (helper !== null)
        recvLowered = lowerer.checkedNarrowCall(helper, recvLowered, declared, loc);
    }
  }
  // A dyn receiver — JSON.parse's `any`, or `unknown` the checker
  // narrowed to `object` — reads through the dyn keyed read: member
  // or undefined (JS's own-property answer), throwing JS's TypeError
  // on undefined/null receivers unless an earlier `?.` guards the
  // chain. Scalar-narrowed occurrences bridge via maybeNarrow's
  // validated dynCheck as usual. A private name is not a property key:
  // the brand-checked lowerings above claim the ones that resolve, and
  // the rest keep the refusal below rather than read a public property
  // of the same spelling.
  if (
    !ts.isPrivateIdentifier(expr.name) &&
    (recvLowered.type.kind === "dyn" ||
      (isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        (["f64", "bool", "bigint", "string", "symbol"].includes(recvLowered.type.kind) ||
          (recvLowered.type.kind === "union" && lowerer.dynConvertible(recvLowered.type)))))
  ) {
    const key: IrExpr = {
      kind: "strLit",
      value: expr.name.text,
      type: STRING,
      loc: locOf(expr.name),
    };
    const opt = hasOptionalChainGuard(expr.expression, lowerer);
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        key,
        ...(opt ? { optional: true as const } : {}),
        value: lowerer.coerceToExpected(recvLowered, DYN),
        type: DYN,
        loc,
      },
      expr,
    );
  }
  // The lowered receiver is a module namespace object the checker could not
  // resolve (`(ns as any).name`): Node reads the namespace object like any
  // other object, so an exported name answers the export and a name the
  // module does not export answers undefined. Only an import of a missing
  // name is a load-time error, and shipped JavaScript probes for a package's
  // dev-only members exactly this way (`Scheduler.log` in react-dom's
  // startup, which its production build does not export).
  if (recvLowered.type.kind === "moduleNs") {
    const read = lowerModuleNamespaceMember(lowerer, expr, recvLowered);
    if (read !== null) return read;
  }
  // The lowered receiver is a RECORD the checker spelled wider —
  // `s.match(re).groups.key` in a JS file: the checker says
  // `{ [key: string]: string } | undefined`, but the groups
  // projection already answered the record arm (its null trap
  // included). Declared fields read directly; an index-signature
  // shape serves undeclared keys through the overflow read, exactly
  // the dot-access rule on checker-spelled hybrids.
  if (recvLowered.type.kind === "record") {
    const recvShape = lowerer.shapes.get(recvLowered.type.shapeId);
    const field = recvShape?.fields.find((f) => f.name === expr.name.text);
    if (field) {
      return lowerer.maybeNarrow(
        {
          kind: "recordGet",
          obj: recvLowered,
          shapeId: recvLowered.type.shapeId,
          field: field.name,
          type: field.type,
          loc,
        },
        expr,
      );
    }
    if (recvShape?.indexValue !== undefined && !recvShape.tuple) {
      return lowerer.maybeNarrow(
        {
          kind: "recordKeyGet",
          obj: recvLowered,
          shapeId: recvLowered.type.shapeId,
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
          overflowOnly: true,
          type: recvShape.indexValue,
          loc,
        },
        expr,
      );
    }
    // A GENERIC instantiation keeps every OPTIONAL member the CONSTRAINT
    // declares even when the instantiated type has no such key
    // (`f<TO extends { headers?: H }>(o: TO)`, called with `{ apiKey }`):
    // the read resolves through the constraint and the value was never
    // stored, so it is undefined. The field is declared, not undeclared —
    // nothing here is a failed type assertion.
    if (recvShape && !recvShape.tuple && !isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const declared = lowerer.checker.getPropertyOfType(
        lowerer.typeOf(expr.expression),
        expr.name.text,
      );
      if (declared && (declared.flags & ts.SymbolFlags.Optional) !== 0) {
        const readT = lowerer.mapTypeOf(lowerer.typeOf(expr));
        const missing = readT ? lowerer.wrappedUndefined(readT, loc) : null;
        if (missing) return afterReceiver(recvLowered, missing, loc);
      }
    }
    // An inferred package-JS call specializes a parameter to the
    // caller's own record shape. Optional option names omitted by that
    // caller read undefined; the missing field is not a failed type
    // assertion. Known prototype members were handled/fenced above.
    if (
      recvShape &&
      !recvShape.tuple &&
      lowerer.implicitParamTypes !== null &&
      isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      npmStaticPackageOfPath(ts.getSourceFileOfNode(expr).fileName) !== null
    ) {
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: recvLowered, loc }],
        result: dynUndefinedExpr(loc),
        type: DYN,
        loc,
      };
    }
  }
  // An ABSTRACT property through an abstract-typed receiver: the
  // declaration is erased at runtime — Node defines no field for it,
  // each concrete subclass declares its OWN (at its own layout
  // position), so no shared base slot exists to read. Abstract
  // ACCESSORS are the supported spelling: they declare a vtable slot.
  if (recvLowered.type.kind === "object" && abstractPropertyDeclOf(lowerer, expr)) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `reading the abstract property '${expr.name.text}' through a '${lowerer.checker.typeToString(lowerer.typeOf(expr.expression))}'-typed receiver (abstract property declarations are erased at runtime, so no shared slot exists — type the receiver as the concrete class, or declare an abstract getter instead)`,
    );
  }
  // Array reads may add an undefined arm even when the checker still
  // reports a class. Its property bag must remain reachable, while
  // an absent element takes the normal checked-value TypeError.
  const nativeReceiver = lowerer.stripUndefinedArm(recvLowered.type);
  if (ts.isPrivateIdentifier(expr.name) && recvLowered.type.kind === "object") {
    const field = lowerer.classes.get(recvLowered.type.className)?.fields.get(expr.name.text);
    if (field)
      return {
        kind: "fieldGet",
        obj: recvLowered,
        className: recvLowered.type.className,
        field: expr.name.text,
        type: field,
        loc,
      };
  }
  if (nativeReceiver.kind === "object" && nativeReceiver.className === "%Error") {
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr,
    );
  }
  if (isDynTypedRefType(nativeReceiver)) {
    const info = lowerer.classes.get(nativeReceiver.className);
    if (
      info &&
      !info.def.runtime &&
      !info.builtinError &&
      !info.builtinEmitter &&
      !info.builtinStream
    ) {
      const read: IrExpr = {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      };
      // A name the class's index signature answers: a missing property
      // reads undefined (Lowerer.classIndexSignatureRead).
      const indexValue = lowerer.classIndexSignatureRead(expr);
      const optional = indexValue ? lowerer.withUndefinedArmOf(indexValue) : null;
      return optional ? lowerer.coerceInto(expr, read, optional) : lowerer.maybeNarrow(read, expr);
    }
  }
  // A member a JavaScript module attached to one of its functions
  // (`status.message = codes; module.exports = status`), read from
  // TypeScript: JavaScript stores such members on the function's own
  // property table (`fn.member = v` writes through the function's
  // checked-dynamic face), so the read takes the same path and enters
  // the static code at the type inference gave the member.
  if (recvLowered.type.kind === "func" && jsFunctionExpandoMember(lowerer, expr)) {
    const read: IrExpr = {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(recvLowered, DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      type: DYN,
      loc,
    };
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
    return mapped && mapped.kind !== "void" ? lowerer.coerceInto(expr, read, mapped) : read;
  }
  const asserted = assertedMemberRead(lowerer, expr.expression, expr.name.text, recvLowered, loc);
  if (asserted) return asserted;
  // Lowering erases flow narrowing, so a checker-NARROWED receiver keeps
  // the wider union it stores (`stored?.type` after the earlier arm
  // returned, `(entry as { role: string }).role`): the checker's type
  // names one record while the value still carries its siblings. Read the
  // member off whichever arm the value holds — an arm that does not
  // declare it answers undefined, exactly Node's get — and narrow the
  // answer to the checker's type, which traps on an arm the checker's
  // narrowing ruled out (types do not lie). Reaching this point means no
  // lowering above claimed the read, so only refusals gain a lowering.
  if (recvLowered.type.kind === "union") {
    const read = lowerUnionValueRead(lowerer, expr, recvLowered, true);
    if (read) return lowerer.maybeNarrow(read, expr);
  }
  // A checker-`any` receiver whose value is a FRESH typed result of an
  // earlier step in the chain (`out.split(" ").length`, where split
  // extracted the string and answered a native string[]): the member read
  // goes through the boxed checked-dynamic value, as the method-call twin
  // does. The box copies; a call result has no other holder to observe it.
  if (
    (lowerer.typeOf(expr.expression).flags & ts.TypeFlags.Any) !== 0 &&
    isFreshCallResult(expr.expression) &&
    lowerer.dynConvertible(recvLowered.type)
  ) {
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr,
    );
  }
  const childProperty = lowerChildPropertyRead(lowerer, expr);
  if (childProperty) return childProperty;
  // A member a typed handle's class does not declare (a JavaScript read
  // such as `m.label`): a property table entry of the handle
  // (scr_dyn_handle_props.c).
  {
    const handleProperty = lowerHandlePropertyRead(lowerer, expr, recvLowered);
    if (handleProperty) return handleProperty;
  }
  // A member a typed array's type does not declare (a JavaScript read, or
  // one under @ts-ignore), such as the feature probe `typeof bytes.toHex`:
  // when Node's prototype chain for the value lacks the name too, the read
  // answers undefined, as GetV does there. Names Node has keep the fence.
  // The element size reads the same way where the checker's type of the
  // receiver no longer names a typed array (`a instanceof Uint8Array ||
  // a.BYTES_PER_ELEMENT === 1`, whose right side narrows `a` to never).
  if (recvLowered.type.kind === "bytes" && expr.name.text === "BYTES_PER_ELEMENT") {
    return afterReceiver(recvLowered, numLit(BYTES_ELEMENT_SIZE[recvLowered.type.elem], loc), loc);
  }
  if (
    recvLowered.type.kind === "bytes" &&
    !declaredMemberOf(lowerer, expr.expression, expr.name.text) &&
    typedArrayLacksMember(expr.name.text, recvLowered.type.elem === "u8")
  ) {
    return afterReceiver(recvLowered, dynUndefinedExpr(loc), loc);
  }
  // Buffer.prototype's parent and offset getters, which @types/node does not
  // declare (so only JavaScript reads them): the box answers a Buffer's
  // ArrayBuffer and byteOffset, and undefined for a Uint8Array, by the
  // runtime flag that tells the two apart.
  if (
    recvLowered.type.kind === "bytes" &&
    recvLowered.type.elem === "u8" &&
    (expr.name.text === "parent" || expr.name.text === "offset") &&
    !declaredMemberOf(lowerer, expr.expression, expr.name.text)
  ) {
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(recvLowered, DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // A typed array under a checker `any` (a JS binding its own initializer's
  // inference refers to: hono's etag digest `nextChunk`) reads through its
  // box, as the method-call twin dispatches. The box shares the native
  // storage, so it needs no fresh-result restriction.
  if (
    recvLowered.type.kind === "bytes" &&
    (lowerer.typeOf(expr.expression).flags & ts.TypeFlags.Any) !== 0
  ) {
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr,
    );
  }
  // A checker-`any` receiver whose value is a typed HANDLE (`const ds: any
  // = sock` adopts the socket's static kind): JavaScript's [[Get]] on the
  // value, which the handle's checked-dynamic table answers — Node's own
  // member read (a socket's `server`, a connection's `bufferSize`). The
  // box shares the handle, so it needs no fresh-result restriction.
  if (
    !ts.isPrivateIdentifier(expr.name) &&
    (lowerer.typeOf(expr.expression).flags & ts.TypeFlags.Any) !== 0 &&
    DYN_HANDLE_KINDS.has(recvLowered.type.kind)
  ) {
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr,
    );
  }
  // A NULLISH receiver: JavaScript's RequireObjectCoercible throws Node's
  // TypeError at the read (only an optional chain, lowered elsewhere,
  // answers undefined). A primitive receiver that is not nullish never
  // reaches this fence — its members lower above.
  if (isUnitType(recvLowered.type)) {
    const unit = recvLowered.type.kind === "nullT" ? "null" : "undefined";
    const t = ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr) ?? F64;
    return throwAfterEach([recvLowered], nullishReadTypeError(unit, expr.name.text, t, loc), loc);
  }
  // The site is about to be refused: a checker-narrowed receiver still
  // stores the wider union, whose other arms may be what refuse the member
  // (the OAuth arm's index signature beside `ApiKeyCredential.key`). Read
  // it off the arms the checker still allows, exactly where the refusal
  // would be.
  if (recvLowered.type.kind === "union") {
    const read = narrowedUnionValueRead(lowerer, expr, recvLowered);
    if (read) return read;
  }
  // A member the static type does not declare, read in a JavaScript source
  // file (`__expected.input`, a record's added `note`): JavaScript's [[Get]]
  // answers the own property the program added, then the prototype chain,
  // then undefined. The checked-dynamic view is where such properties live
  // (the `.x = v` statement routes the write there), and only the
  // identity-preserving conversions qualify, so the read sees a write made
  // through any other view of the same object.
  if (
    !expr.questionDotToken &&
    !ts.isPrivateIdentifier(expr.name) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.jsDynamicMemberTarget(recvLowered.type) &&
    !declaredMemberOf(lowerer, expr.expression, expr.name.text)
  ) {
    return lowerer.maybeNarrow(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(recvLowered, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr,
    );
  }
  // An untyped receiver that lowered to a native array can be an instance
  // of a class declared `extends Array` over its elements: a member that
  // class declares is read on the array as a dynamic value, where the
  // dispatch tests the array's class.
  {
    const present =
      recvLowered.type.kind === "union"
        ? lowerer.stripUndefinedArm(recvLowered.type)
        : recvLowered.type;
    if (
      !ts.isPrivateIdentifier(expr.name) &&
      (lowerer.typeOf(expr.expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 &&
      present.kind === "array" &&
      arrayClassDeclaresMember(lowerer, present, expr.name.text) &&
      lowerer.dynConvertible(recvLowered.type)
    )
      return lowerer.maybeNarrow(
        {
          kind: "dynKeyGet",
          value: lowerer.coerceToExpected(recvLowered, DYN),
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
          type: DYN,
          loc,
        },
        expr,
      );
  }
  if (!ts.isPrivateIdentifier(expr.name)) {
    const built = packageBuiltWithoutMember(lowerer, expr.expression, expr.name.text, "reading");
    if (built !== null) lowerer.unsupported("SC1090", expr, built);
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    `reading '${expr.name.text}' from a value of type '${lowerer.checker.typeToString(lowerer.typeOf(expr.expression))}'`,
  );
}

/** The receiver of a `name` or `length` read that is a record entry read in
 * place (`columns[key].name`, `columns.id.length` over a record whose
 * values are functions): the read answers the entry or undefined, so its
 * type is the function beside an undefined arm. The member read is of the
 * entry: a present one is that function, and a missing one throws Node's
 * TypeError for a property read of undefined. Any other receiver is
 * answered as it is. */
function presentFunctionEntry(
  lowerer: Lowerer,
  receiver: IrExpr | null,
  member: string,
  loc: SrcLoc,
): IrExpr | null {
  if (receiver === null || receiver.type.kind !== "union") return receiver;
  if (member !== "name" && member !== "length") return receiver;
  const unionId = receiver.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms ?? [];
  const functionTag = arms.findIndex((arm) => arm.kind === "func");
  const undefinedTag = arms.findIndex((arm) => arm.kind === "undefinedT");
  if (arms.length !== 2 || functionTag < 0 || undefinedTag < 0) return receiver;
  const entry = arms[functionTag]!;
  const held = lowerer.declareHiddenLocal("%entry", receiver.type);
  const value: IrExpr = { kind: "varRef", localId: held.id, type: receiver.type, loc };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: held.id, init: receiver, loc }],
    result: {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId,
        tag: undefinedTag,
        negated: false,
        value,
        type: BOOL,
        loc,
      },
      then: nodeThrowExpr(
        1,
        "",
        `Cannot read properties of undefined (reading '${member}')`,
        entry,
        loc,
      ),
      else_: { kind: "unionNarrow", unionId, tag: functionTag, value, type: entry, loc },
      type: entry,
      loc,
    },
    type: entry,
    loc,
  };
}

/** `result` after evaluating `receiver` for its effects (none to keep when
 * the read is safe to discard). */
function afterReceiver(receiver: IrExpr, result: IrExpr, loc: SrcLoc): IrExpr {
  if (isSafeToDiscard(receiver)) return result;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: receiver, loc }],
    result,
    type: result.type,
    loc,
  };
}

/** A call expression, through parentheses: its value has no other holder. */
function isFreshCallResult(node: ts.Expression): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isCallExpression(e);
}

/** `(source as { repoName: string }).repoName` where the assertion names a
 * member some arms of the stored union of records do not declare: Node
 * reads the property off whichever object it is, so arms that declare it
 * answer their slot (a getter arm calls its getter), an index-signature arm
 * answers its own key (a declared miss reads undefined), an arm with only a
 * setter of that name reads undefined, and the rest answer undefined
 * (native records are closed, so they cannot hold it). The result keeps
 * that undefined arm whatever the assertion claims; a consumer that needs
 * the asserted type checks it like any other narrowing. The arms that
 * declare the member must agree on its type. `receiverNode` is the asserted
 * expression and `name` the member read (the dot and bracket spellings
 * share this answer). Null when the receiver is not such an assertion over
 * records, or no arm answers the member. */
export function assertedMemberRead(
  lowerer: Lowerer,
  receiverNode: ts.Expression,
  name: string,
  recv: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  while (ts.isParenthesizedExpression(receiverNode)) receiverNode = receiverNode.expression;
  if (!ts.isAsExpression(receiverNode) && !ts.isTypeAssertion(receiverNode)) return null;
  if (recv.type.kind !== "union") return null;
  const unionId = recv.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms ?? [];
  let resultType: IrType | null = null;
  let records = 0;
  // A getter arm answers by calling its getter, once per read, as Node's
  // read does; a data arm reads its slot.
  const declaring: { tag: number; shapeId: string; type: IrType; getter: boolean }[] = [];
  // An index-signature arm may hold the key in its overflow map: the read
  // probes it per value (the stored value, or undefined).
  const keyed: { tag: number; shapeId: string; type: IrType }[] = [];
  const units: number[] = [];
  for (let tag = 0; tag < arms.length; tag++) {
    const arm = arms[tag]!;
    if (isUnitType(arm)) {
      units.push(tag);
      continue;
    }
    if (arm.kind !== "record") return null;
    records++;
    const shape = lowerer.shapes.get(arm.shapeId);
    if (!shape || shape.tuple) return null;
    const getter = shape.fields.find((f) => f.name === `%get:${name}`);
    if (getter && getter.type.kind !== "func") return null;
    const field = getter ?? shape.fields.find((f) => f.name === name);
    if (!field) {
      // A setter-only arm reads undefined (Node never invokes a setter on
      // a read); an index-signature arm answers its own key.
      if (shape.indexValue) keyed.push({ tag, shapeId: arm.shapeId, type: shape.indexValue });
      continue;
    }
    const fieldType = field.type.kind === "func" && getter ? field.type.ret : field.type;
    // The declaring arms agree up to an undefined arm (`string` beside
    // `string | undefined`).
    const armResult = lowerer.withUndefinedArmOf(fieldType);
    if (!armResult || (resultType && !typeEquals(resultType, armResult))) return null;
    resultType = armResult;
    declaring.push({ tag, shapeId: arm.shapeId, type: field.type, getter: getter !== undefined });
  }
  // The index-signature arms answer their value type armed with undefined;
  // a union with several shapes uses the union of every arm's answer.
  for (const k of keyed) {
    const armResult = lowerer.withUndefinedArmOf(k.type);
    if (!armResult) return null;
    if (resultType === null || typeEquals(resultType, armResult)) {
      resultType = armResult;
      continue;
    }
    const merged = mergeReadTypes(lowerer, [resultType, armResult]);
    if (!merged) return null;
    resultType = merged;
  }
  if (!resultType || (declaring.length === records && declaring.every((d) => !d.getter)))
    return null;
  const stable = lowerer.declareHiddenLocal("%assertedRecv", recv.type);
  const ref = (): IrExpr => ({ kind: "varRef", localId: stable.id, type: recv.type, loc });
  let result: IrExpr | null = lowerer.wrappedUndefined(resultType, loc);
  if (!result) return null;
  // A unit arm the checker narrowed away reads like Node would read it.
  for (const tag of units) {
    const unit = arms[tag]!.kind === "nullT" ? "null" : "undefined";
    result = {
      kind: "ternary",
      cond: { kind: "unionIsTag", unionId, tag, negated: false, value: ref(), type: BOOL, loc },
      then: nodeThrowExpr(
        1,
        "",
        `Cannot read properties of ${unit} (reading '${name}')`,
        resultType,
        loc,
      ),
      else_: result,
      type: resultType,
      loc,
    };
  }
  for (const { tag, shapeId, type: fieldType, getter } of declaring) {
    const slot: IrExpr = {
      kind: "recordGet",
      obj: { kind: "unionNarrow", unionId, tag, value: ref(), type: arms[tag]!, loc },
      shapeId,
      field: getter ? `%get:${name}` : name,
      type: fieldType,
      loc,
    };
    const read: IrExpr =
      getter && fieldType.kind === "func"
        ? { kind: "callValue", callee: slot, args: [], type: fieldType.ret, loc }
        : slot;
    result = {
      kind: "ternary",
      cond: { kind: "unionIsTag", unionId, tag, negated: false, value: ref(), type: BOOL, loc },
      then: lowerer.coerceToExpected(read, resultType),
      else_: result,
      type: resultType,
      loc,
    };
  }
  for (const { tag, shapeId, type: valueType } of keyed) {
    const axis: IrExpr = { kind: "unionNarrow", unionId, tag, value: ref(), type: arms[tag]!, loc };
    const answer = lowerer.withUndefinedArmOf(valueType);
    if (!answer) return null;
    const read: IrExpr = {
      kind: "recordKeyGet",
      obj: axis,
      shapeId,
      key: { kind: "strLit", value: name, type: STRING, loc },
      overflowOnly: true,
      type: answer,
      loc,
    };
    result = {
      kind: "ternary",
      cond: { kind: "unionIsTag", unionId, tag, negated: false, value: ref(), type: BOOL, loc },
      then: lowerer.coerceToExpected(read, resultType),
      else_: result,
      type: resultType,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: stable.id, init: recv, loc }],
    result,
    type: resultType,
    loc,
  };
}

/** The union of two per-arm read answers (each already carries its
 * undefined arm), or null when the shapes cannot intern as one union. */
function mergeReadTypes(lowerer: Lowerer, types: IrType[]): IrType | null {
  const arms: IrType[] = [];
  for (const t of types) {
    const list = t.kind === "union" ? (lowerer.unions.get(t.unionId)?.arms ?? []) : [t];
    for (const arm of list) if (!arms.some((a) => typeEquals(a, arm))) arms.push(arm);
  }
  if (arms.length === 0) return null;
  if (arms.length === 1) return arms[0]!;
  const canonical = sortArmsTotal(arms);
  return { kind: "union", unionId: lowerer.unions.intern(canonical) };
}

function importMetaProperty(lowerer: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  return isImportMeta(expr.expression) ? importMetaField(lowerer, expr, expr.name.text) : null;
}

const DATE_PROTOTYPE_WRITE_MESSAGE =
  "writing through a standard library prototype (`Date.prototype` is a value for reads; a Date never observes a write to it)";

/** How many member steps separate `node` from `Date.prototype` in the read
 * chain `node` is part of: 0 for `Date.prototype` itself, 1 for a member, 2
 * for a property read on a member (the interned function object). Null when
 * the chain is not rooted at `Date.prototype`. */
function datePrototypeDepth(lowerer: Lowerer, node: ts.Expression): number | null {
  let depth = 0;
  let cur: ts.Expression = node;
  for (;;) {
    if (
      ts.isPropertyAccessExpression(cur) &&
      lowerer.stdlibGlobalMember(cur, "Date") === "prototype"
    )
      return depth;
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      cur = cur.expression;
      depth++;
      continue;
    }
    return null;
  }
}

/** Whether a typed `Date.prototype` read is used AS A VALUE (bound, passed,
 * compared, `typeof`ed, inspected) rather than as the base of a member read
 * (`Date.prototype.getTime`). The prototype object is not a Date, but a
 * typed source's checker gives the read the Date type, so binding the value
 * would convert the object to a Date and trap at run time; a value use keeps
 * a named refusal instead. Member reads through the prototype lower as
 * before. */
function datePrototypeValueUse(expr: ts.Expression): boolean {
  let cur: ts.Node = expr;
  while (ts.isParenthesizedExpression(cur.parent)) cur = cur.parent;
  const parent = cur.parent;
  return !(
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === cur
  );
}

/** The prototype object and its members are a read surface: a write that
 * replaces a member, or a key of the prototype itself, keeps the SC1090
 * refusal it reached before the prototype had a value, because a typed Date
 * never observes it and the write would silently differ from Node. A property
 * OF a member (the interned function object, `Date.prototype.getTime.length
 * = 1`) writes the function the dynamic tier shares with Node, which matches,
 * so it stays open. True when `node` is the target of such a write
 * (assignment, compound assignment, `delete`, `++`/`--`), directly or as the
 * base of the target's member chain. */
export function isDatePrototypeWrite(lowerer: Lowerer, node: ts.Expression): boolean {
  const depth = datePrototypeDepth(lowerer, node);
  if (depth === null) return false;
  let steps = 0;
  let cur: ts.Node = node;
  for (;;) {
    while (ts.isParenthesizedExpression(cur.parent)) cur = cur.parent;
    const parent = cur.parent;
    if (!parent) return false;
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === cur
    ) {
      cur = parent;
      steps++;
      continue;
    }
    const written =
      (ts.isBinaryExpression(parent) &&
        parent.left === cur &&
        (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
          (parent.operatorToken.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
            parent.operatorToken.kind <= ts.SyntaxKind.LastCompoundAssignment))) ||
      ts.isDeleteExpression(parent) ||
      // `++`/`--` write their operand; the other prefix unary forms (`!`,
      // `typeof`, `void`, `+`, `-`, `~`) only read it.
      ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken));
    return written && depth + steps <= 1;
  }
}

/** The fence for a write found while lowering a property access (see
 * isDatePrototypeWrite). The cheap syntactic pre-test keeps every other
 * property access down to one identifier comparison: only a chain rooted at
 * the `Date` global can name the prototype, and the write path reaches this
 * before chainBlocked's early return. */
export function fenceDatePrototypeWrite(lowerer: Lowerer, expr: ts.Expression): void {
  let root: ts.Expression = expr;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
    root = root.expression;
  while (ts.isParenthesizedExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root) || root.text !== "Date") return;
  if (isDatePrototypeWrite(lowerer, expr))
    lowerer.unsupported("SC1090", expr, DATE_PROTOTYPE_WRITE_MESSAGE);
}

/** The same fence for a call-shaped write (`Object.defineProperty`,
 * `Object.assign`) whose target argument is `Date.prototype` or one of its
 * members. */
export function fenceDatePrototypeWriteCall(lowerer: Lowerer, node: ts.Expression): void {
  const depth = datePrototypeDepth(lowerer, node);
  if (depth !== null && depth <= 1)
    lowerer.unsupported("SC1090", node, DATE_PROTOTYPE_WRITE_MESSAGE);
}

/** The TypeError of a deferred-init field read that finds the field
 * unassigned where its declared type cannot hold undefined. */
export const DEFERRED_READ_MESSAGE =
  "undefined is not representable in the target union (a value narrowed or asserted past it still held it)";

/** A collection method read as a VALUE (`s.add`, `m.has` — the `f.call(x)`
 * tests and callback plumbing): the runtime's interned prototype function
 * for that name, which applies the method to its own receiver and throws
 * Node's brand-check TypeError when that receiver is not a collection of
 * the right kind. Only JavaScript sources take this path: a typed source
 * keeps its refusal (the checker's Set/Map signature has no value form).
 * The receiver expression still runs for its effects, and a receiver the
 * checker typed with an undefined arm (an out-of-bounds element of a
 * `Set[]`, `xs[1].has`) throws Node's TypeError at the read itself: the
 * member access on a nullish receiver fails before any method exists. */
function dynCollectionMethodValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  prototype: "Map" | "Set",
  name: string,
): IrExpr {
  const loc = locOf(expr);
  const method: IrExpr = {
    kind: "libCall",
    fn: "dyn.builtinMethod",
    args: [
      { kind: "strLit", value: prototype, type: STRING, loc },
      { kind: "strLit", value: name, type: STRING, loc: locOf(expr.name) },
    ],
    type: DYN,
    loc,
  };
  const receiver = lowerer.lowerExpr(expr.expression);
  const unionType = receiver.type.kind === "union" ? receiver.type : null;
  const units: { tag: number; unit: "null" | "undefined" }[] = [];
  if (unionType) {
    const def = lowerer.unions.get(unionType.unionId);
    def?.arms.forEach((arm, tag) => {
      if (isUnitType(arm)) units.push({ tag, unit: arm.kind === "nullT" ? "null" : "undefined" });
    });
  }
  if (units.length === 0 || unionType === null) {
    return isSafeToDiscard(receiver)
      ? method
      : {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
          result: method,
          type: DYN,
          loc,
        };
  }
  const held = lowerer.declareHiddenLocal("%collectionMethodReceiver", unionType);
  let result: IrExpr = method;
  for (const { tag, unit } of units) {
    result = {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: unionType.unionId,
        tag,
        negated: false,
        value: varRef(held.id, unionType, loc),
        type: BOOL,
        loc,
      },
      then: nodeThrowExpr(1, "", `Cannot read properties of ${unit} (reading '${name}')`, DYN, loc),
      else_: result,
      type: DYN,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: held.id, init: receiver, loc }],
    result,
    type: DYN,
    loc,
  };
}

/** An ES2025 Set composition read as a VALUE (`Set.prototype.union`,
 * `s.union`): the runtime's interned method for that name, which applies
 * the set-like protocol to its own receiver. JavaScript sources only; a
 * typed source keeps the SC1090/SC2020 fence (the checker's Set signature
 * has no value form). The receiver expression still runs for its effects. */
function dynCollectionCombineValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  name: string,
): IrExpr {
  const loc = locOf(expr);
  const method: IrExpr = {
    kind: "libCall",
    fn: "dyn.collectionMethod",
    args: [
      { kind: "strLit", value: "Set", type: STRING, loc },
      { kind: "strLit", value: name, type: STRING, loc: locOf(expr.name) },
    ],
    type: DYN,
    loc,
  };
  const receiver = lowerer.lowerExpr(expr.expression);
  return isSafeToDiscard(receiver)
    ? method
    : {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
        result: method,
        type: DYN,
        loc,
      };
}

/** `Array.from(s).length` and `[...s].length` measure a fresh code-point array
 * that exists only to be counted: scr_str_code_point_count answers the string's
 * code-point count with no array, no character strings and no release. */
function codePointCountOf(receiver: IrExpr, loc: SrcLoc): IrExpr | null {
  if (receiver.kind !== "libCall" || receiver.fn !== "str.codePoints") return null;
  return { kind: "libCall", fn: "str.codePointCount", args: receiver.args, type: F64, loc };
}

/** Property access on a string or array receiver: `.length` lowers to the
 * matching intrinsic; a bare method reference (`const f = s.slice` — a
 * function value) is rejected with a specific message. Returns null for
 * other receivers (the generic property-access rejection applies). Both
 * the receiver type AND the ambient-file provenance of the member are
 * verified — the name alone proves nothing. */
export function lowerIntrinsicProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  for (const name of ["String", "Number", "Boolean", "BigInt"] as (
    | "String"
    | "Number"
    | "Boolean"
    | "BigInt"
  )[]) {
    if (!lowerer.chainBlocked(expr) && lowerer.isStdlibGlobal(expr, name)) {
      return primitiveCtorValue(lowerer, name, locOf(expr));
    }
  }
  // A Reflect member read as a value (a callback table's `Reflect.has`): the
  // same closure a JavaScript namespace read answers, with Node's name and
  // length. Members without a faithful value keep the standard-library fence
  // below.
  {
    const reflectMember = lowerer.stdlibGlobalMember(expr, "Reflect");
    const value =
      reflectMember === null ? null : reflectMemberValue(lowerer, reflectMember, locOf(expr));
    if (value !== null) return value;
  }
  // A write, `delete` or defineProperty through `Date.prototype` keeps its
  // fence: the value below is a read surface, and a typed Date never observes
  // a dynamic write to it. This runs before the chainBlocked early return
  // because a write lowers the prototype read with the chain blocked.
  fenceDatePrototypeWrite(lowerer, expr);
  if (lowerer.chainBlocked(expr)) return null;
  // Iterator.prototype, its members and Iterator's own members in
  // JavaScript: the live objects (scr_js_iterator.c).
  const iteratorMember = lowerIteratorMemberValue(lowerer, expr);
  if (iteratorMember) return iteratorMember;
  // A helper method read as a value on a typed iterator in JavaScript
  // (`g().map === Iterator.prototype.map`), or a member the typed iterator
  // has no lowering for (`[].values().return` is undefined): the value the
  // runtime answers through the boxed iterator, exactly Node's.
  if (
    !expr.questionDotToken &&
    TYPED_ITERATOR_MEMBER_VALUES.has(expr.name.text) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr))
  ) {
    const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    if (recvT?.kind === "generator" && recvT.async !== true) {
      // Node's builtin iterators (%ArrayIteratorPrototype%'s family) hold
      // no `return`; a generator's and an iterator helper object's do.
      if (expr.name.text === "return" && builtinIteratorWithoutReturn(lowerer, expr.expression))
        return {
          kind: "seqExpr",
          stmts: [
            {
              kind: "exprStmt",
              expr: lowerer.lowerExpr(expr.expression),
              loc: locOf(expr.expression),
            },
          ],
          result: dynUndefinedExpr(locOf(expr)),
          type: DYN,
          loc: locOf(expr),
        };
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
        type: DYN,
        loc: locOf(expr),
      };
    }
  }
  // Object.prototype.constructor: the Object constructor value.
  if (
    expr.name.text === "constructor" &&
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "Object") === "prototype"
  )
    return builtinGlobalValue("Object", locOf(expr));
  const primitivePrototype = jsPrimitivePrototypeValue(lowerer, expr);
  if (primitivePrototype) return primitivePrototype;
  const builtinPrototype = builtinPrototypeMethod(lowerer, expr);
  if (builtinPrototype) {
    // The trim family and RegExp's methods have a value of their own
    // (scr_dyn_builtin_methods.c). The invoke unit's table answers a member
    // read on a receiver it already knows; these values have no receiver at
    // read time and brand-check whatever `this` they are later called with,
    // which a receiver-keyed lookup cannot express. The interned value is
    // shared with the `''.trim` and `/a/.exec` spellings below.
    const trim = builtinPrototype === "String" ? stringTrimMethodName(expr.name.text) : null;
    if (trim) return builtinMethodValue("String", trim, locOf(expr));
    if (
      builtinPrototype === "String" &&
      (expr.name.text === "isWellFormed" || expr.name.text === "toWellFormed")
    )
      return builtinMethodValue("String", expr.name.text, locOf(expr));
    if (builtinPrototype === "RegExp" || builtinPrototype === "Function")
      return builtinMethodValue(builtinPrototype, expr.name.text, locOf(expr));
    return {
      kind: "libCall",
      fn: "dyn.builtinMethod",
      args: [
        { kind: "strLit", value: builtinPrototype, type: STRING, loc: locOf(expr) },
        { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      ],
      type: DYN,
      loc: locOf(expr),
    };
  }
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "Array") === "prototype"
  ) {
    return {
      kind: "dynKeyGet",
      value: {
        kind: "libCall",
        fn: "dyn.arrayPrototype",
        args: [],
        type: DYN,
        loc: locOf(expr.expression),
      },
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      type: DYN,
      loc: locOf(expr),
    };
  }
  if (
    expr.name.text === "apply" &&
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "Function") === "prototype"
  )
    return { kind: "libCall", fn: "dyn.functionApply", args: [], type: DYN, loc: locOf(expr) };
  if (lowerer.stdlibGlobalMember(expr, "Array") === "prototype")
    return { kind: "libCall", fn: "dyn.arrayPrototype", args: [], type: DYN, loc: locOf(expr) };
  // DataView.prototype as a value, and its members read through it: the
  // prototype object the language defines — its see-through properties
  // (buffer, byteLength, byteOffset), its getter/setter family and its
  // constructor — not a view. A DataView method CALLED on the prototype
  // object itself throws the TypeError its brand check answers. Typed
  // sources keep the standard-library member fence: their views lower
  // through the intrinsic path, and only a JavaScript source can pass a
  // view around as a value.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.stdlibGlobalMember(expr, "DataView") === "prototype"
  ) {
    return {
      kind: "libCall",
      fn: "dyn.dataViewPrototype",
      args: [wellKnownSymbolValue("toStringTag", locOf(expr))],
      type: DYN,
      loc: locOf(expr),
    };
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "DataView") === "prototype"
  ) {
    return {
      kind: "dynKeyGet",
      value: {
        kind: "libCall",
        fn: "dyn.dataViewPrototype",
        args: [wellKnownSymbolValue("toStringTag", locOf(expr.expression))],
        type: DYN,
        loc: locOf(expr.expression),
      },
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      type: DYN,
      loc: locOf(expr),
    };
  }
  // Date.prototype as a value, and its members read through it: the
  // prototype object the language defines (an ordinary object carrying the
  // interface's methods), not a Date. `Date.prototype.hasOwnProperty("x")`
  // and `Date.prototype.getTime` are reads of that object; a Date method
  // CALLED on it is a TypeError, which the checked-dynamic method dispatch
  // answers because the receiver is not a Date handle. A typed source that
  // BINDS the read has no value form for the object (its checker type is
  // Date), so a value use keeps a named refusal instead of a run-time trap.
  if (lowerer.stdlibGlobalMember(expr, "Date") === "prototype") {
    if (!isJsSourceFile(ts.getSourceFileOfNode(expr)) && datePrototypeValueUse(expr))
      lowerer.noLowering(
        "Date.prototype bound as a value",
        expr,
        "read a member through the prototype (`Date.prototype.getTime`); the prototype object is not a Date",
      );
    return {
      kind: "libCall",
      fn: "dyn.stdlibPrototype",
      args: [{ kind: "strLit", value: "Date", type: STRING, loc: locOf(expr) }],
      type: DYN,
      loc: locOf(expr),
    };
  }
  // ArrayBuffer.prototype in a JavaScript source: the prototype object its
  // views inherit from (its methods and its byteLength/maxByteLength/
  // resizable/detached getters), so an existence test such as
  // `hasOwnProperty.call(ArrayBuffer.prototype, "detached")` answers Node's.
  // A typed source keeps its own lowering and refusal.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.stdlibGlobalMember(expr, "ArrayBuffer") === "prototype"
  ) {
    return {
      kind: "libCall",
      fn: "dyn.stdlibPrototype",
      args: [{ kind: "strLit", value: "ArrayBuffer", type: STRING, loc: locOf(expr) }],
      type: DYN,
      loc: locOf(expr),
    };
  }
  // The standard error subclasses' prototype objects as values: ordinary
  // objects whose parent is Error.prototype (Error.prototype itself has its
  // own lowering above).
  for (const errorClass of [
    "TypeError",
    "RangeError",
    "SyntaxError",
    "ReferenceError",
    "EvalError",
    "URIError",
  ]) {
    if (lowerer.stdlibGlobalMember(expr, errorClass) !== "prototype") continue;
    return {
      kind: "libCall",
      fn: "dyn.stdlibPrototype",
      args: [{ kind: "strLit", value: errorClass, type: STRING, loc: locOf(expr) }],
      type: DYN,
      loc: locOf(expr),
    };
  }
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "Date") === "prototype"
  ) {
    return {
      kind: "dynKeyGet",
      value: {
        kind: "libCall",
        fn: "dyn.stdlibPrototype",
        args: [{ kind: "strLit", value: "Date", type: STRING, loc: locOf(expr.expression) }],
        type: DYN,
        loc: locOf(expr.expression),
      },
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      type: DYN,
      loc: locOf(expr),
    };
  }
  if (lowerer.stdlibGlobalMember(expr, "Object") === "prototype")
    return { kind: "libCall", fn: "dyn.objectPrototype", args: [], type: DYN, loc: locOf(expr) };
  // Error.prototype as a value (`F.prototype = Object.create(Error.prototype)`).
  if (isErrorPrototypeValue(lowerer, expr))
    return { kind: "libCall", fn: "dyn.errorPrototype", args: [], type: DYN, loc: locOf(expr) };
  // Function.prototype as a VALUE (a prototype-chain link:
  // `Object.setPrototypeOf(F.prototype, Function.prototype)`, chain walks):
  // the runtime's one anonymous function answering undefined, with length 0
  // and an empty name, so every read is that same function and every
  // function's chain reaches it. Member forms keep their own lowerings.
  if (lowerer.stdlibGlobalMember(expr, "Function") === "prototype")
    return { kind: "libCall", fn: "dyn.functionPrototype", args: [], type: DYN, loc: locOf(expr) };
  // Array.isArray, Object.keys, Date.now, Error.captureStackTrace (`if
  // (Error.captureStackTrace) ...`) and the other statics with function
  // values: the same values a read through the constructor's untyped value
  // answers (builtin-statics.ts).
  {
    const owner = stdlibGlobalNameOf(lowerer, expr.expression);
    const member = owner === null ? null : lowerer.stdlibGlobalMember(expr, owner);
    const value =
      owner === null || member === null
        ? null
        : constructorStaticValue(lowerer, owner, member, locOf(expr));
    if (value !== null) return value;
  }
  if (lowerer.stdlibGlobalMember(expr, "Buffer") === "poolSize")
    return { kind: "libCall", fn: "buffer.poolSize", args: [], type: F64, loc: locOf(expr) };
  {
    const member = lowerer.stdlibGlobalMember(expr, "Buffer");
    if (member === "name")
      return { kind: "strLit", value: "Buffer", type: STRING, loc: locOf(expr) };
    if (member === "length") return numLit(3, locOf(expr));
    // JavaScript reads the statics from the Buffer function's value, so
    // each has one identity and Node's name and length.
    if (
      member !== null &&
      BUFFER_VALUE_STATICS.has(member) &&
      isJsSourceFile(ts.getSourceFileOfNode(expr))
    ) {
      const loc = locOf(expr);
      return {
        kind: "libCall",
        fn: "buffer.staticValue",
        args: [{ kind: "strLit", value: member, type: STRING, loc }],
        type: DYN,
        loc,
      };
    }
  }
  const netAddressStatic = lowerNetAddressStaticRead(lowerer, expr);
  if (netAddressStatic) return netAddressStatic;
  if (lowerer.stdlibGlobalMember(expr, "Buffer") === "isBuffer")
    return lowerCheckedPredicateValue(lowerer, "Buffer.isBuffer", "buffer", locOf(expr));
  // Buffer statics as function values (`Buffer.byteLength.bind(Buffer)` in
  // truncate-utf8-bytes): the checked forms take any argument as Node does.
  if (lowerer.stdlibGlobalMember(expr, "Buffer") === "byteLength")
    return lowerer.lowerNativeCallableValue(
      {
        fn: "buffer.byteLenValue",
        params: [DYN, DYN],
        result: F64,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      "Buffer.byteLength",
      locOf(expr),
    );
  if (lowerer.stdlibGlobalMember(expr, "Buffer") === "alloc")
    return bufferAllocValue(lowerer, locOf(expr));
  if (lowerer.stdlibGlobalMember(expr, "Buffer") === "compare")
    return lowerer.lowerNativeCallableValue(
      {
        fn: "buffer.compareChk",
        params: [DYN, DYN],
        result: F64,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
      },
      "Buffer.compare",
      locOf(expr),
    );
  // A never-tainted JS receiver type lowered checked-dynamic
  // (neverTaintedJsType — `cmd.length` on `const cmd = ['pwd', []]`):
  // stand down so the dyn keyed read below the chain answers, instead
  // of an array libCall over a dyn receiver hitting the boundary fence.
  let kind = neverTaintedJsType(lowerer, expr.expression, lowerer.typeOf(expr.expression))
    ? undefined
    : lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind;
  // A receiver whose checker type maps to nothing — a closure-captured
  // `any` whose storage is a statically typed local (`P.length` on the
  // variable an enclosing implicit instance bound to a documented array
  // parameter) — still answers `.length` at the type its value holds: the
  // arm dispatch below reads it from the union of sequences.
  if (kind === undefined && expr.name.text === "length") {
    const value = tryLowerExpression(lowerer, expr.expression)?.type;
    const arms = value?.kind === "union" ? (lowerer.unions.get(value.unionId)?.arms ?? []) : [];
    if (arms.length > 1 && arms.every((arm) => arm.kind === "array" || arm.kind === "bytes"))
      kind = "array";
  }
  // A checker-`any[]` receiver (the readonly-array Array.isArray quirk)
  // whose VALUE lowers to a real static array (maybeNarrow's isArray
  // bridge): `.length` and friends ride the array path on the lowered
  // value (re-lowering is pure IR construction).
  if (kind === undefined && lowerer.checkerAnyArray(expr.expression)) {
    const probe = lowerer.lowerExpr(expr.expression);
    if (probe.type.kind === "array") kind = "array";
  }
  if (
    kind !== "string" &&
    kind !== "array" &&
    kind !== "map" &&
    kind !== "set" &&
    kind !== "f64" &&
    kind !== "date" &&
    kind !== "regex" &&
    kind !== "url" &&
    kind !== "searchParams" &&
    kind !== "stats" &&
    kind !== "bigintStats" &&
    kind !== "spawnRes" &&
    kind !== "child" &&
    kind !== "bytes" &&
    kind !== "symbol"
  ) {
    return null;
  }
  // child receivers also admit the user's own child-shaped interface
  // members (the NgrokChildProcess duck rule — see isChildSurfaceMember).
  // The EMPTY tuple `[]` rides the array REPRESENTATION (type-mapper.ts), but
  // its `length` member is the tuple's own synthesized property, not
  // Array.prototype's — provenance alone would refuse it. It reads the
  // runtime length (always 0) through the array intrinsic like any other
  // array; non-empty tuples never reach here (they map to records and
  // fold their arity constant on the record path).
  const tupleLengthOnArray =
    kind === "array" &&
    expr.name.text === "length" &&
    lowerer.checker.isTupleType(
      lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(expr.expression)),
    );
  if (
    kind === "child"
      ? !isChildSurfaceMember(lowerer, expr)
      : !tupleLengthOnArray && !lowerer.isStdlibMember(expr)
  )
    return null;
  const name = expr.name.text;
  if (kind === "array" && name === "constructor" && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const receiver = lowerer.lowerExpr(expr.expression);
    if (receiver.type.kind === "dyn")
      return {
        kind: "dynKeyGet",
        value: receiver,
        key: { kind: "strLit", value: name, type: STRING, loc: locOf(expr) },
        type: DYN,
        loc: locOf(expr),
      };
    const result: IrExpr = {
      kind: "libCall",
      fn: "dyn.arrayConstructor",
      args: [],
      type: DYN,
      loc: locOf(expr),
    };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr) }],
      result,
      type: DYN,
      loc: locOf(expr),
    };
  }
  const strictReceiver = (expected: IrType): IrExpr => {
    const value = lowerer.lowerExpr(expr.expression);
    if (value.type.kind === "dyn") {
      if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && name === "length") return value;
      return lowerer.coerceInto(expr.expression, value, expected);
    }
    return lowerer.runtimeOptionalPropertyReceiver(expr.expression, value, expected, name) ?? value;
  };
  if (kind === "child") {
    const loc = locOf(expr);
    // The lifecycle reads, Node's exact shapes (SEMANTICS.md pins the
    // matrix): pid is `number | undefined` (undefined = spawn failure),
    // exitCode `number | null` (null while running and after a signal
    // death; -errno once a spawn failure settled), killed the
    // sent-a-signal flag. The unions build type-directedly in the
    // backend (the spawnRes.status pattern); a checker-narrowed read
    // extracts through maybeNarrow like any union member.
    if (name === "pid") {
      const receiver = lowerer.lowerExpr(expr.expression);
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern([F64, UNDEFINED_T]) };
      return { kind: "libCall", fn: "child.pid", args: [receiver], type, loc };
    }
    if (name === "exitCode") {
      const receiver = lowerer.lowerExpr(expr.expression);
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern([F64, NULL_T]) };
      return { kind: "libCall", fn: "child.exitCode", args: [receiver], type, loc };
    }
    if (name === "killed") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return { kind: "libCall", fn: "child.killed", args: [receiver], type: BOOL, loc };
    }
    // spawnfile / spawnargs: the file the child was started from, and that
    // file followed by its arguments. A shell spawn reports the shell and
    // its invocation (Node's own record of what it ran).
    if (name === "spawnfile") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return { kind: "libCall", fn: "child.spawnfile", args: [receiver], type: STRING, loc };
    }
    if (name === "spawnargs") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return {
        kind: "libCall",
        fn: "child.spawnargs",
        args: [receiver],
        type: arrayOf(STRING),
        loc,
      };
    }
    // signalCode: `NodeJS.Signals | null`, the signal that terminated the
    // child (null while running, after a normal exit, and after a spawn
    // failure) — the exit listener's second parameter, read as a property.
    // The `string | null` union builds type-directedly over a has/get
    // runtime pair (the spawnRes.signal pattern).
    if (name === "signalCode") {
      const receiver = lowerer.lowerExpr(expr.expression);
      const type: IrType = {
        kind: "union",
        unionId: lowerer.unions.intern([STRING, NULL_T]),
      };
      return { kind: "libCall", fn: "child.signalCode", args: [receiver], type, loc };
    }
    // channel: the IPC channel's Control object — undefined for a spawn,
    // the fork's stable-identity handle, null once the channel disconnected
    // or the child exited. It is a checked-dynamic value; its ref()/unref()
    // reach the runtime handle rather than the ChildProcess' own switch.
    if (name === "channel") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return { kind: "libCall", fn: "child.channel", args: [receiver], type: DYN, loc };
    }
    if (name === "on" || name === "once" || name === "kill" || name === "unref") {
      lowerer.unsupported("SC1090", expr, `child methods as values (call '${name}' directly)`);
    }
    lowerer.noLowering(
      `ChildProcess.${name}`,
      expr,
      'on/once("exit" | "close" | "error", cb), pid, exitCode, killed, spawnfile, spawnargs, channel, kill(signal?), ref(), and unref() are the supported ChildProcess members',
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "spawnRes") {
    // The spawnSync-result reads. status is the interned `number | null`
    // union (null = signal death or spawn failure); stdout/stderr are
    // the captured utf8 strings — under @types/node WITHOUT the
    // {encoding: "utf8"} options argument the checker types them Buffer,
    // which is re-fenced here (the call site already said so).
    const loc = locOf(expr);
    if (name === "pid") {
      // Node's result.pid: the child's id, a plain number (0 when the
      // spawn itself failed) — the declared @types/node member.
      const receiver = lowerer.lowerExpr(expr.expression);
      return { kind: "libCall", fn: "spawnRes.pid", args: [receiver], type: F64, loc };
    }
    if (name === "status") {
      // Always the interned `number | null` union; a checker-NARROWED
      // read (`missing.status === null ? ... : ${missing.status}`)
      // bridges through maybeNarrow like any union read.
      const receiver = lowerer.lowerExpr(expr.expression);
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern([F64, NULL_T]) };
      const read: IrExpr = { kind: "libCall", fn: "spawnRes.status", args: [receiver], type, loc };
      return lowerer.maybeNarrow(read, expr);
    }
    if (name === "stdout" || name === "stderr") {
      // With { encoding: "utf8" } the checker types the capture string and
      // the runtime hands over the captured utf8; without it (@types/node
      // types SpawnSyncReturns<Buffer>) the capture is a Buffer, lowered as
      // the bytes value fs's Buffer reads use — the runtime accessor
      // carries the Buffer brand under the fsBufferBrand feature.
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
      const receiver = lowerer.lowerExpr(expr.expression);
      if (mapped?.kind === "string") {
        const fn = name === "stdout" ? "spawnRes.stdout" : "spawnRes.stderr";
        return { kind: "libCall", fn, args: [receiver], type: STRING, loc };
      }
      if (mapped?.kind === "bytes" && mapped.elem === "u8") {
        const fn = name === "stdout" ? "spawnRes.stdoutBytes" : "spawnRes.stderrBytes";
        return { kind: "libCall", fn, args: [receiver], type: BYTES_U8, loc };
      }
      lowerer.noLowering(
        `spawnSync's ${name} with this type`,
        expr,
        'the capture is string (with { encoding: "utf8" }) or Buffer (without it)',
      );
    }
    if (name === "error") {
      // Node's spawn-failure carrier: `Error | undefined` — a fresh
      // %Error ("spawnSync <file> ENOENT", `code` stamped) when the
      // spawn itself failed, the undefined arm otherwise. The libCall
      // always carries the interned union (the declared `error?: Error`),
      // and a checker-NARROWED read (`if (r.error) r.error.message`)
      // bridges through maybeNarrow like any union read.
      const receiver = lowerer.lowerExpr(expr.expression);
      const type = lowerer.withUndefinedArmOf({ kind: "object", className: "%Error" });
      if (!type) lowerer.badType(expr, lowerer.typeOf(expr));
      const read: IrExpr = { kind: "libCall", fn: "spawnRes.error", args: [receiver], type, loc };
      return lowerer.maybeNarrow(read, expr);
    }
    lowerer.noLowering(
      `SpawnSyncReturns.${name}`,
      expr,
      "status, stdout, stderr, and error are the supported spawnSync-result members",
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "stats" || kind === "bigintStats") {
    const bigintStats = kind === "bigintStats";
    const receiver = lowerer.lowerExpr(expr.expression);
    if (receiver.type.kind === "dyn") {
      // A Stats/BigIntStats spelling over a checked-dynamic value (a stat
      // call lowered to the run-time options ladder, which picks the member
      // table at the call): the member reads off the object at run time.
      return {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: name, type: STRING, loc: locOf(expr) },
        ...(expr.questionDotToken ? { optional: true as const } : {}),
        value: receiver,
        type: DYN,
        loc: locOf(expr),
      };
    }
    if (name === "size") {
      return {
        kind: "libCall",
        fn: bigintStats ? "bigstats.size" : "stats.size",
        args: [receiver],
        type: bigintStats ? BIGINT_T : F64,
        loc: locOf(expr),
      };
    }
    if (Object.hasOwn(STATS_TYPE_TESTS, name)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `${bigintStats ? "BigIntStats" : "Stats"} methods as values (call '${name}' directly)`,
      );
    }
    lowerer.noLowering(
      `${bigintStats ? "BigIntStats" : "Stats"}.${name}`,
      expr,
      bigintStats
        ? "BigIntStats' isFile(), isDirectory(), isSymbolicLink(), isBlockDevice(), isCharacterDevice(), isFIFO(), isSocket(), dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atimeNs, mtimeNs, ctimeNs, birthtimeNs, atimeMs, mtimeMs, ctimeMs, birthtimeMs, atime, mtime, ctime, and birthtime are the supported members"
        : "isFile(), isDirectory(), isSymbolicLink(), isBlockDevice(), isCharacterDevice(), isFIFO(), isSocket(), dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs, atime, mtime, ctime, and birthtime are the supported Stats members",
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "date") {
    // A Date held as a checked-dynamic value (a Date a JavaScript file
    // constructs) answers its method values at run time.
    if (tryLowerExpression(lowerer, expr.expression)?.type.kind === "dyn") return null;
    const methods = new Set([
      "getTime",
      "valueOf",
      "toISOString",
      "getFullYear",
      "getUTCFullYear",
      "getMonth",
      "getUTCMonth",
      "getDate",
      "getUTCDate",
      "getDay",
      "getUTCDay",
      "getHours",
      "getUTCHours",
      "getMinutes",
      "getUTCMinutes",
      "getSeconds",
      "getUTCSeconds",
      "getMilliseconds",
      "getUTCMilliseconds",
      "getTimezoneOffset",
    ]);
    if (methods.has(name)) {
      lowerer.unsupported("SC1090", expr, `Date methods as values (call '${name}' directly)`);
    }
    lowerer.noLowering(
      `Date.prototype.${name}`,
      expr,
      DATE_METHOD_HINT,
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "symbol") {
    const loc = locOf(expr);
    // `.description`: the checker's `string | undefined` — undefined
    // exactly for the description-less Symbol()/Symbol(undefined) forms
    // (Symbol("") answers the EMPTY STRING arm, like Node). The interned
    // union builds in the backend from the runtime's +1-or-NULL answer
    // (the child.stdout pattern); a checker-narrowed read extracts
    // through maybeNarrow like any union member.
    if (name === "description") {
      const receiver = lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), SYMBOL_T);
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern([STRING, UNDEFINED_T]) };
      return { kind: "libCall", fn: "sym.desc", args: [receiver], type, loc };
    }
    if (name === "toString" || name === "valueOf") {
      lowerer.unsupported("SC1090", expr, `symbol methods as values (call '${name}' directly)`);
    }
    lowerer.noLowering(
      `Symbol.prototype.${name}`,
      expr,
      "description and toString() are the supported symbol members",
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "url") {
    // The supported URL getters. Everything else the lib declares
    // (searchParams, setters-as-reads, ...) fences with the
    // member-qualified name and the supported list. `host` is the WHATWG
    // serialization: lowercased hostname, `:port` appended exactly when
    // a non-default port is present (scr_url_host — Node-exact,
    // opaque-path URLs answer ""); `hostname` is the stored port-less
    // host field verbatim, including IPv6 brackets.
    if (
      name === "protocol" ||
      name === "origin" ||
      name === "username" ||
      name === "password" ||
      name === "pathname" ||
      name === "href" ||
      name === "host" ||
      name === "hostname" ||
      name === "port" ||
      name === "search" ||
      name === "hash"
    ) {
      const receiver = lowerer.lowerExpr(expr.expression);
      const fn =
        name === "protocol"
          ? "url.protocol"
          : name === "origin"
            ? "url.origin"
            : name === "username"
              ? "url.username"
              : name === "password"
                ? "url.password"
                : name === "pathname"
                  ? "url.pathname"
                  : name === "host"
                    ? "url.host"
                    : name === "hostname"
                      ? "url.hostname"
                      : name === "port"
                        ? "url.port"
                        : name === "search"
                          ? "url.search"
                          : name === "hash"
                            ? "url.hash"
                            : "url.href";
      return { kind: "libCall", fn, args: [receiver], type: STRING, loc: locOf(expr) };
    }
    // `u.searchParams`: the LIVE cached view (one identity per URL —
    // mutations through it re-serialize into the URL's query, so href
    // reflects immediately; Node's binding exactly).
    if (name === "searchParams") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return {
        kind: "libCall",
        fn: "url.searchParams",
        args: [receiver],
        type: SEARCH_PARAMS_T,
        loc: locOf(expr),
      };
    }
    if (name === "toString" || name === "toJSON") {
      lowerer.unsupported("SC1090", expr, `URL methods as values (call '${name}' directly)`);
    }
    lowerer.noLowering(
      `URL.${name}`,
      expr,
      "protocol, origin, username, password, pathname, href, host, hostname, port, search, hash, searchParams, and toString() are the supported URL members",
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "searchParams") {
    const SEARCH_PARAMS_METHODS = new Set([
      "get",
      "getAll",
      "set",
      "append",
      "delete",
      "has",
      "sort",
      "toString",
      "forEach",
      "keys",
      "values",
      "entries",
    ]);
    // The one data property; every method lowers at its CALL
    // (lowerSearchParamsMethodCall) — bare method references fence.
    if (name === "size") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return { kind: "libCall", fn: "sp.size", args: [receiver], type: F64, loc: locOf(expr) };
    }
    if (SEARCH_PARAMS_METHODS.has(name)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `URLSearchParams methods as values (call '${name}' directly)`,
      );
    }
    lowerer.noLowering(
      `URLSearchParams.${name}`,
      expr,
      "get, getAll, set, append, delete, has, sort, size, toString(), forEach, and for-of iteration are the supported URLSearchParams members",
      lowerer.checker.getSymbolAtLocation(expr.name),
    );
  }
  if (kind === "regex") {
    if (name === "lastIndex") {
      return {
        kind: "regexIntrinsic",
        method: "lastIndex",
        receiver: strictReceiver({ kind: "regex" }),
        args: [],
        type: F64,
        loc: locOf(expr),
      };
    }
    if (name === "source" || name === "flags") {
      const receiver = strictReceiver({ kind: "regex" });
      return {
        kind: "regexIntrinsic",
        method: name,
        receiver,
        args: [],
        type: STRING,
        loc: locOf(expr),
      };
    }
    // The flag getters answer whether `flags` holds the flag's letter.
    const flag = REGEX_FLAG_GETTERS.get(name);
    if (flag !== undefined) {
      const loc = locOf(expr);
      const flags: IrExpr = {
        kind: "regexIntrinsic",
        method: "flags",
        receiver: strictReceiver({ kind: "regex" }),
        args: [],
        type: STRING,
        loc,
      };
      return {
        kind: "strIntrinsic",
        method: "includes",
        receiver: flags,
        args: [{ kind: "strLit", value: flag, type: STRING, loc }],
        type: BOOL,
        loc,
      };
    }
    // A regex method read as a value: the same interned function
    // `RegExp.prototype.exec` is (scr_dyn_builtin_methods.c), which
    // brand-checks its receiver. A compiled regex carries no own member of
    // any of these names, so the read answers the prototype's method exactly
    // as Node does. A direct call keeps its intrinsic lowering: it is
    // statically typed, and the value form would make it a dynamic call.
    if ((name === "exec" || name === "test" || name === "toString") && !isCalleeOf(expr)) {
      // The read still evaluates the receiver first: a call that answers the
      // regex may have side effects or throw before the member is read.
      return afterReceiver(
        lowerer.lowerExpr(expr.expression),
        builtinMethodValue("RegExp", name, locOf(expr)),
        locOf(expr),
      );
    }
    return null;
  }
  if (kind === "f64") {
    if (own(STDLIB_SURFACE.number, name) !== undefined) {
      lowerer.unsupported("SC1090", expr, `number methods as values (call '${name}' directly)`);
    }
    return null;
  }
  if (kind === "bytes") {
    const loc = locOf(expr);
    if (name === "constructor") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceInto(expr.expression, receiver, DYN),
        key: { kind: "strLit", value: name, type: STRING, loc },
        type: DYN,
        loc,
      };
    }
    // The element size: a constant of the element kind (1 for a Buffer).
    if (name === "BYTES_PER_ELEMENT") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      if (receiver.type.kind === "bytes")
        return afterReceiver(receiver, numLit(BYTES_ELEMENT_SIZE[receiver.type.elem], loc), loc);
    }
    if (name === "length" || name === "byteLength") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      let receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      if (receiver.type.kind === "dyn")
        return {
          kind: "dynCheck",
          value: {
            kind: "dynKeyGet",
            value: receiver,
            key: { kind: "strLit", value: name, type: STRING, loc: locOf(expr) },
            type: DYN,
            loc: locOf(expr),
          },
          type: F64,
          loc: locOf(expr),
        };
      if (
        receiver.type.kind === "union" &&
        lowerer.armTag(receiver.type.unionId, UNDEFINED_T) >= 0
      ) {
        const present = lowerer.stripUndefinedArm(receiver.type);
        const helper =
          present.kind === "bytes"
            ? lowerer.narrowedArmHelper(receiver.type.unionId, present, locOf(expr.expression))
            : null;
        receiver = helper
          ? lowerer.checkedNarrowCall(helper, receiver, present, locOf(expr.expression))
          : lowerer.maybeNarrow(receiver, expr.expression);
      }

      // property read, exiting at the declared number type (the array

      return { kind: "bytesIntrinsic", method: name, receiver, args: [], type: F64, loc };
    }
    if (name === "byteOffset") {
      // 0 for owners (scriptc typed arrays own their whole storage —
      // SEMANTICS.md notes the divergence from Node's Buffer pooling),
      // the view's real offset for a DataView. A runtime read, so the
      // receiver's evaluation is never discarded.
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return { kind: "bytesIntrinsic", method: "byteOffset", receiver, args: [], type: F64, loc };
    }
    if (name === "buffer") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return { kind: "bytesIntrinsic", method: "buffer", receiver, args: [], type: DYN, loc };
    }
    // A method read as a value in JavaScript (`buf.indexOf ===
    // Buffer.prototype.indexOf`, `const write = buf.writeUInt8`): the box
    // answers the function Node's prototype holds, which runs on the
    // receiver it is called with.
    if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "bytes" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: name, type: STRING, loc },
        type: DYN,
        loc,
      };
    }
    if (name === "slice" || name === "subarray" || name === "set" || name === "toString") {
      lowerer.unsupported(
        "SC1090",
        expr,
        `typed-array methods as values (call '${name}' directly)`,
      );
    }
    return null; // fill, reverse, ... → the SC2020 member fence
  }
  // An inherited `size` of a class declared `extends Map`: Map.prototype's
  // getter over the instance's hidden map. A class that declares its own
  // `size` member answers with its declaration instead.
  {
    const recvMapped = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    if (recvMapped?.kind === "object") {
      const info = lowerer.classes.get(recvMapped.className);
      const root = info ? mapRootOf(info) : null;
      if (
        info &&
        root !== null &&
        name === "size" &&
        lowerer.findMethodOn(info, "size") === null &&
        lowerer.findMethodOn(info, "get:size") === null &&
        lowerer.findMethodOn(info, "set:size") === null &&
        !info.fields.has("size")
      ) {
        const value = lowerer.lowerExpr(expr.expression);
        if (value.type.kind === "object") {
          const mapT: IrType = {
            kind: "map",
            key: root.extendsMap!.key,
            value: root.extendsMap!.value,
          };
          return {
            kind: "mapIntrinsic",
            method: "size",
            receiver: {
              kind: "fieldGet",
              obj: lowerer.upcastTo(value, root.def.name),
              className: root.def.name,
              field: MAP_STORE_FIELD,
              type: mapT,
              loc: locOf(expr),
            },
            args: [],
            type: F64,
            loc: locOf(expr),
          };
        }
      }
    }
  }
  if (kind === "map") {
    if (name === "size") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "map" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return {
        kind: "mapIntrinsic",
        method: "size",
        receiver,
        args: [],
        type: F64,
        loc: locOf(expr),
      };
    }
    if (MAP_METHODS.has(name) || name === "forEach") {
      if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && !expr.questionDotToken)
        return dynCollectionMethodValue(lowerer, expr, "Map", name);
      lowerer.unsupported("SC1090", expr, `Map methods as values (call '${name}' directly)`);
    }
    return null;
  }
  if (kind === "set") {
    if (name === "size") {
      const expected = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
      const receiver =
        expected?.kind === "set" ? strictReceiver(expected) : lowerer.lowerExpr(expr.expression);
      return {
        kind: "setIntrinsic",
        method: "size",
        receiver,
        args: [],
        type: F64,
        loc: locOf(expr),
      };
    }
    if (SET_METHODS.has(name)) {
      if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && !expr.questionDotToken)
        return dynCollectionMethodValue(lowerer, expr, "Set", name);
      lowerer.unsupported("SC1090", expr, `Set methods as values (call '${name}' directly)`);
    }
    // The ES2025 compositions as values (`Set.prototype.union`,
    // `s.union`): the runtime's interned function, which runs the set-like
    // protocol on whatever receiver it is called with.
    if (SET_COMBINE_METHODS.has(name) && isJsSourceFile(ts.getSourceFileOfNode(expr)))
      return dynCollectionCombineValue(lowerer, expr, name);
    return null;
  }
  if (name === "length") {
    const expected =
      kind === "string" ? STRING : lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    let receiver = lowerer.lowerExpr(expr.expression);
    if (
      receiver.type.kind !== "dyn" &&
      expected &&
      (expected.kind === "string" || expected.kind === "array")
    ) {
      receiver =
        lowerer.runtimeOptionalPropertyReceiver(expr.expression, receiver, expected, name) ??
        receiver;
    }
    if (
      receiver.type.kind === "union" &&
      lowerer.armTag(receiver.type.unionId, UNDEFINED_T) >= 0 &&
      kind === "array"
    ) {
      const present = lowerer.stripUndefinedArm(receiver.type);
      const helper =
        present.kind === "array"
          ? lowerer.narrowedArmHelper(receiver.type.unionId, present, locOf(expr.expression))
          : null;
      receiver = helper
        ? lowerer.checkedNarrowCall(helper, receiver, present, locOf(expr.expression))
        : lowerer.maybeNarrow(receiver, expr.expression);
    }

    // A union of tuples and arrays the checker reads as one array: the
    // length of the arm the value holds, read in place (unionArmsView).
    if (kind === "array") {
      const view = unionArmsView(
        lowerer,
        expr.expression,
        receiver,
        expected,
        locOf(expr.expression),
      );
      if (view) return unionArmsLength(lowerer, view, locOf(expr));
    }

    // A receiver the checker reads as one array but the VALUE holds as a
    // union of sequences (`P.length` for a JS function's parameter bound
    // per call site to `number[] | Int32Array`, the lowered type of an
    // evolving-any `var`): each arm answers its own length, read from the
    // arm the value holds. A typed source already meets these unions in
    // its checker spelling, on the paths above, which lower them in place.
    if (receiver.type.kind === "union" && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      const arms = lowerer.unions.get(receiver.type.unionId)?.arms ?? [];
      if (arms.length > 1 && arms.every((arm) => arm.kind === "array" || arm.kind === "bytes"))
        return perArmUnionRead(
          lowerer,
          expr,
          receiver.type.unionId,
          receiver,
          F64,
          "%unionLength",
          (arm, _tag, ref) =>
            arm.kind === "bytes"
              ? {
                  kind: "bytesIntrinsic",
                  method: "length",
                  receiver: ref,
                  args: [],
                  type: F64,
                  loc: locOf(expr),
                }
              : {
                  kind: "arrIntrinsic",
                  method: "length",
                  receiver: ref,
                  args: [],
                  type: F64,
                  loc: locOf(expr),
                },
        );
    }

    // A CHECKED-DYNAMIC value behind an array-typed checker spelling
    // (`Object.keys(u).length` — the dyn walk answers a dyn array while
    // tsc spells string[]): the runtime-world dispatch — a dyn keyed
    // read validated into the declared number (a lying length throws
    // the catchable TypeError, the dynCheck stance).
    if (receiver.type.kind === "dyn") {
      const read: IrExpr = {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: "length", type: STRING, loc: locOf(expr) },
        ...(expr.questionDotToken ? { optional: true as const } : {}),
        value: receiver,
        type: DYN,
        loc: locOf(expr),
      };
      if (expr.questionDotToken) return read;
      return { kind: "dynCheck", value: read, type: F64, loc: locOf(expr) };
    }
    const counted = codePointCountOf(receiver, locOf(expr));
    if (counted !== null) return counted;
    return kind === "string"
      ? { kind: "strIntrinsic", method: "length", receiver, args: [], type: F64, loc: locOf(expr) }
      : { kind: "arrIntrinsic", method: "length", receiver, args: [], type: F64, loc: locOf(expr) };
  }
  if (
    kind === "string"
      ? own(STR_METHODS, name) !== undefined ||
        STRING_INDEX_METHODS.has(name) ||
        own(STDLIB_SURFACE.string, name) !== undefined
      : ARRAY_METHODS.has(name)
  ) {
    // A JavaScript string method read as a value (smol-toml's
    // `!!(''.isWellFormed)` feature probe): String.prototype's method, the
    // runtime's interned function that runs it on its receiver.
    if (kind === "string" && isJsSourceFile(expr.getSourceFile()) && !expr.questionDotToken) {
      const receiver = lowerer.lowerExpr(expr.expression);
      // `''.trim` is the same interned function as String.prototype.trim, so
      // its call/apply run the method generically (scr_dyn_builtin_methods.c
      // rather than the invoke unit's table, which has no trim entry).
      const trim = stringTrimMethodName(name);
      const owned = trim ?? (name === "isWellFormed" || name === "toWellFormed" ? name : null);
      const method: IrExpr = owned
        ? builtinMethodValue("String", owned, locOf(expr))
        : {
            kind: "libCall",
            fn: "dyn.builtinMethod",
            args: [
              { kind: "strLit", value: "String", type: STRING, loc: locOf(expr) },
              { kind: "strLit", value: name, type: STRING, loc: locOf(expr.name) },
            ],
            type: DYN,
            loc: locOf(expr),
          };
      return isSafeToDiscard(receiver)
        ? method
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
            result: method,
            type: DYN,
            loc: locOf(expr),
          };
    }
    lowerer.unsupported("SC1090", expr, `${kind} methods as values (call '${name}' directly)`);
  }
  return null;
}

/** Buffer.alloc as a function value (`var alloc = Buffer.alloc` in
 * tar-stream): the runtime checks the size, allocates and fills with
 * `fill` and `encoding` as Node's alloc does. */
function bufferAllocValue(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  const name = "%builtin.Buffer.alloc";
  if (!lowerer.builtinCallableValueFns.has(name)) {
    lowerer.builtinCallableValueFns.set(name, name);
    const params = ["size", "fill", "encoding"].map((id) => ({ localId: id, name: id, type: DYN }));
    lowerer.liftedFns.push({
      name,
      params,
      returnType: BYTES_U8,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: DYN, mutable: false })),
      loc,
      body: [
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "buffer.allocValue",
            args: params.map((p) => varRef(p.localId, DYN, loc)),
            type: BYTES_U8,
            loc,
          },
          loc,
        },
      ],
    });
  }
  return {
    kind: "dynFrom",
    value: {
      kind: "closure",
      fnName: name,
      captures: [],
      type: { kind: "func", params: [DYN, DYN, DYN], ret: BYTES_U8 },
      loc,
    },
    fnName: "alloc",
    type: DYN,
    loc,
  };
}

/** A `T | undefined` class field read that the checker narrowed to `T`
 * where the field was assigned a value that may be missing (an unchecked
 * indexed read). TypeScript's assignment narrowing is not a runtime fact
 * there, so the read keeps the stored union instead of extracting `T`. */
function runtimeOptionalClassField(
  lowerer: Lowerer,
  value: IrExpr,
  node: ts.PropertyAccessExpression,
): boolean {
  if (value.kind !== "fieldGet" || value.type.kind !== "union") return false;
  if (lowerer.armTag(value.type.unionId, UNDEFINED_T) < 0) return false;
  if ((lowerer.unions.get(value.type.unionId)?.arms.length ?? 0) !== 2) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(node.name);
  if (!symbol || !lowerer.runtimeOptionalAssignedSymbols.has(symbol)) return false;
  const narrowed = lowerer.mapTypeOf(lowerer.typeOf(node));
  return narrowed !== null && typeEquals(narrowed, lowerer.stripUndefinedArm(value.type));
}

/** `exports.<name>` in a JS module whose `module.exports =` REPLACED the
 * export object, with no `exports.<name> =` attachment anywhere in the
 * file: the read observes the ORIGINAL (empty-here) exports object, so
 * the honest value is undefined (Node's object identity exactly; tsc's
 * CJS model types the read off the replacement — identity-blind). Null
 * everywhere else: no replacement, a rebinding of `exports`, a real
 * attachment of this name, a shadowing binding, or write position. */
function lowerReplacedExportsRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  const recv = expr.expression;
  if (!ts.isIdentifier(recv) || recv.text !== "exports") return null;
  const sf = ts.getSourceFileOfNode(expr);
  if (!isJsSourceFile(sf) || isNodeEsmFile(sf, lowerer.program)) return null;
  if (lowerer.peekLocal(recv) || lowerer.globalOf(recv)) return null; // a user binding shadows
  // Write position is the export-assignment machinery's territory.
  if (
    ts.isBinaryExpression(expr.parent) &&
    expr.parent.left === expr &&
    expr.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return null;
  }
  let replaced = false;
  for (const stmt of sf.statements.nodes) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (!cjs) continue;
    if (cjs.kind === "table" && cjsExportDiscardReason(stmt) === null) {
      // `exports = module.exports = value` updates both bindings.
      if (cjs.rebindsExports) return null;
      replaced = true;
    }
    if (cjs.kind === "member" && ts.isIdentifier(cjs.name) && cjs.name.text === expr.name.text) {
      return null; // a real attachment of this name exists somewhere
    }
  }
  if (!replaced) return null;
  return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
}

/** `this.<name>` INSIDE a CJS export-table accessor (test/common's
 * `get localhostIPv4() { if (this.inFreeBSDJail) ... }`): Node binds the
 * getter's receiver to module.exports, so the read is the SIBLING table
 * member — a sibling getter's lifted call (per-read evaluation, like any
 * accessor read) or a data member's export value. Only arrows inherit the
 * binding (a nested function expression's `this` is its own). Members
 * without a static value are refused. */
function lowerCjsExportTableThisMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.expression.kind !== ts.SyntaxKind.ThisKeyword || expr.questionDotToken) return null;
  const n = cjsExportTableAccessorOf(expr.expression);
  if (n === null) return null;
  const value = cjsExportValueByName(lowerer, ts.getSourceFileOfNode(n), expr.name.text, expr);
  if (value === null) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `reading 'this.${expr.name.text}' in a CommonJS export-table accessor (the member has no static value)`,
    );
  }
  return value;
}

/** The CommonJS export-table accessor whose `this` a `this` expression
 * reads, crossing only arrow boundaries (arrows inherit `this`; any other
 * function form rebinds it). */
export function cjsExportTableAccessorOf(
  thisExpr: ts.Node,
): ts.GetAccessorDeclaration | ts.SetAccessorDeclaration | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(thisExpr))) return null;
  let n: ts.Node | undefined = thisExpr.parent;
  while (n !== undefined && !ts.isGetAccessorDeclaration(n) && !ts.isSetAccessorDeclaration(n)) {
    if ((ts.isFunctionLike(n) && !ts.isArrowFunction(n)) || ts.isSourceFile(n)) return null;
    n = n.parent;
  }
  return n !== undefined &&
    ts.isObjectLiteralExpression(n.parent) &&
    isCjsExportTableLiteral(n.parent)
    ? n
    : null;
}

/** RegExp.prototype's flag getters and the flag each one reads. */
const REGEX_FLAG_GETTERS: ReadonlyMap<string, string> = new Map([
  ["hasIndices", "d"],
  ["global", "g"],
  ["ignoreCase", "i"],
  ["multiline", "m"],
  ["dotAll", "s"],
  ["unicode", "u"],
  ["unicodeSets", "v"],
  ["sticky", "y"],
]);

/** The named-group table of the regex that PRODUCED a match-result
 * expression — the `.groups` desugar's provenance question. Traces
 * (through parens, `!`, and const bindings):
 *   - `re.exec(s)` / `s.match(re)`   → re's static pattern
 *   - a matchAll ROW: `rows[i]`, the for-of binding over a direct
 *     `s.matchAll(re)` or a stored const drain → re's static pattern
 * Answers null when the producing regex isn't statically known (the
 * caller keeps its fence), or the groups list (possibly empty — a
 * traced regex WITHOUT named groups is the Node-undefined case). */
export function matchResultNamedGroupsOf(
  lowerer: Lowerer,
  e: ts.Expression,
): { name: string; index: number }[] | null {
  let expr = e;
  while (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) expr = expr.expression;
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(lowerer, expr);
    if (init !== null) return matchResultNamedGroupsOf(lowerer, init);
  }
  const producer = matchProducerRegexOf(lowerer, e);
  if (producer === null) return null;
  // Global String.match returns whole matches without a groups property,
  // even when the pattern contains named captures.
  if (producer.matchCall) {
    const flags = staticRegexFlagsOf(lowerer, producer.regex);
    if (flags === null) return null;
    if (flags.includes("g")) return [];
  }
  const pattern = staticRegexPatternOf(lowerer, producer.regex);
  if (pattern === null) return null;
  return namedCaptureGroupsOfPattern(pattern);
}

function staticRegexFlagsOf(lowerer: Lowerer, node: ts.Expression): string | null {
  let expr = node;
  while (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) expr = expr.expression;
  if (ts.isRegularExpressionLiteral(expr)) return expr.text.slice(expr.text.lastIndexOf("/") + 1);
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(lowerer, expr);
    return init !== null ? staticRegexFlagsOf(lowerer, init) : null;
  }
  if (
    (ts.isNewExpression(expr) || ts.isCallExpression(expr)) &&
    ts.isIdentifier(expr.expression) &&
    lowerer.isStdlibGlobal(expr.expression, "RegExp")
  ) {
    const flags = expr.arguments?.nodes[1];
    if (!flags) return "";
    return staticStringOf(lowerer, flags);
  }
  return null;
}

/** The ONE expression a helper returns when that is all it can return: an
 * arrow's expression body, or a block body whose returns carry an expression
 * at exactly one place (other returns answer undefined and give no match).
 * EVERY return in the body counts, nested in an `if` or a loop as much as at
 * the top: a nested return runs on its own path, and trusting the top-level
 * return alone would name the other pattern's groups on a match the nested
 * one produced. `X ?? undefined` and `X || undefined` unwrap to X. */
function returnedMatchExpression(body: ts.ConciseBody): ts.Expression | null {
  if (!ts.isBlock(body)) return unwrapUndefinedDefault(body);
  let found: ts.Expression | null = null;
  let ambiguous = false;
  const visit = (node: ts.Node): void => {
    if (ambiguous) return;
    if (ts.isReturnStatement(node)) {
      if (node.expression !== undefined) {
        if (found !== null) ambiguous = true;
        else found = node.expression;
      }
      return;
    }
    // A nested function runs later (or not at all) and a class body is its
    // own scope: their returns are not this body's.
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))
      return;
    ts.forEachChild(node, visit);
  };
  for (const stmt of body.statements.nodes) visit(stmt);
  return ambiguous || found === null ? null : unwrapUndefinedDefault(found);
}

function unwrapUndefinedDefault(expr: ts.Expression): ts.Expression | null {
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
    ts.isIdentifier(expr.right) &&
    expr.right.text === "undefined"
  ) {
    return expr.left;
  }
  return expr;
}

/** The function a local binding names: its const initializer when that is a
 * function expression or an arrow, else the function declaration behind the
 * symbol. Null for anything else, including a binding the file reassigns:
 * a call then runs the replacement, whose returned expression is not this
 * declaration's body. */
function functionExpressionOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): ts.Expression | ts.FunctionDeclaration | null {
  const sym = lowerer.resolveValueSymbol(ident);
  const decl = sym ? sym.valueDeclaration : undefined;
  if (decl !== undefined && (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl))) {
    if (sym && !bindingNeverReassigned(lowerer.bindingScope(), sym, decl)) return null;
    return decl;
  }
  return constInitializerOf(lowerer, ident);
}

/** A traced match producer: the regex expression, and whether a
 * `String.prototype.match` call is the one that produced the result. That
 * call's global form answers whole matches without a groups property, so
 * the caller needs the call's identity, not just the regex behind it. */
interface MatchProducer {
  regex: ts.Expression;
  matchCall: boolean;
}

function producerOf(regex: ts.Expression | null, matchCall: boolean): MatchProducer | null {
  return regex === null ? null : { regex, matchCall };
}

/** The regex EXPRESSION whose match produced `e` (see
 * matchResultNamedGroupsOf for the traced shapes), with whether the traced
 * call is String.prototype.match. */
function matchProducerRegexOf(lowerer: Lowerer, e: ts.Expression, depth = 0): MatchProducer | null {
  let expr = e;
  for (;;) {
    if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) {
      expr = expr.expression;
      continue;
    }
    break;
  }
  // A match a local helper returns: `const matchEscape = (s, i) =>
  // RE.exec(s.slice(i))`, then `matchEscape(s, i).groups`. The helper's one
  // returned expression carries the producer; a body with any other shape
  // keeps the fence.
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && depth < 8) {
    const init = constInitializerOf(lowerer, expr.expression);
    const fn = init ?? functionExpressionOf(lowerer, expr.expression);
    if (
      fn !== null &&
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn))
    ) {
      const body = fn.body;
      if (body !== undefined) {
        const returned = returnedMatchExpression(body);
        if (returned !== null) return matchProducerRegexOf(lowerer, returned, depth + 1);
      }
    }
  }
  // The direct producers: re.exec(s) / s.match(re) — the receiver's
  // mapped type pins the STDLIB operation (a regex for exec, a string
  // or its nullable spelling for match — the claim string-and-regexp
  // makes), so a user method that happens to be named `match` with a
  // regex argument never traces.
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const name = expr.expression.name.text;
    const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression.expression));
    if (name === "exec" && expr.arguments.nodes.length === 1 && recvT?.kind === "regex") {
      return { regex: expr.expression.expression, matchCall: false };
    }
    if (
      name === "match" &&
      expr.arguments.nodes.length === 1 &&
      (recvT?.kind === "string" ||
        (recvT !== null && recvT !== undefined && nullableStringType(lowerer, recvT))) &&
      lowerer.mapTypeOf(lowerer.typeOf(expr.arguments.nodes[0]!))?.kind === "regex"
    ) {
      return { regex: expr.arguments.nodes[0]!, matchCall: true };
    }
  }
  // A matchAll ROW by element access: rows[i] with rows tracing to the
  // drain call — or the direct s.matchAll(re)[i] spelling.
  if (ts.isElementAccessExpression(expr)) {
    return producerOf(matchAllRegexOf(lowerer, expr.expression), false);
  }
  // A row picked by `rows.find(cb)`, `rows.findLast(cb)` or `rows.at(i)`.
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    MATCH_ROW_PICK_METHODS.has(expr.expression.name.text) &&
    lowerer.isStdlibMember(expr.expression)
  ) {
    return producerOf(matchAllRegexOf(lowerer, expr.expression.expression), false);
  }
  if (ts.isIdentifier(expr)) {
    // The for-of binding over a matchAll drain: `for (const m of
    // s.matchAll(re))` (or over a stored const rows).
    const sym = lowerer.resolveValueSymbol(expr);
    const decl = sym ? sym.valueDeclaration : undefined;
    if (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      ts.isVariableDeclarationList(decl.parent) &&
      ts.isForOfStatement(decl.parent.parent)
    ) {
      return producerOf(matchAllRegexOf(lowerer, decl.parent.parent.expression), false);
    }
    // A stored const match result: `const m = re.exec(s)`.
    const init = constInitializerOf(lowerer, expr);
    if (init !== null) return matchProducerRegexOf(lowerer, init);
    // The element parameter of an array callback over matchAll rows:
    // `[...s.matchAll(re)].map((m) => m.groups)`, and Array.from's
    // mapping function over `s.matchAll(re)`.
    if (decl !== undefined && ts.isParameter(decl))
      return producerOf(matchAllCallbackRegexOf(lowerer, decl), false);
  }
  return null;
}

/** Array methods that return one row of the receiver. */
const MATCH_ROW_PICK_METHODS = new Set(["find", "findLast", "at"]);

/** `m.groups` on a match result whose producing regex is statically
 * known: the honest slice already HOLDS every named group's value at
 * its capture index, so the groups object is a compile-time record
 * projection — `{ year: m[1], month: m[2] }` — built by one interned
 * helper per (shape, index list, receiver type). Node's exact shape
 * decisions:
 *   - no named groups → `undefined` (the identifier-receiver shapes —
 *     a call receiver would lose its own null trap, so those keep the
 *     member fence);
 *   - a nullable receiver (the JS `s.match(re).groups` idiom) throws
 *     Node's exact TypeError on the unit arms;
 *   - every declared name is a key (nonparticipating groups hold undefined,
 *     exactly the slice elements they project);
 *   - ES2025 duplicate names (distinct alternatives) project the first
 *     participating occurrence, including a participating empty string;
 *   - key order is group declaration order (declaredOrder), Node's own.
 * The record has a null prototype, like Node's groups object. A
 * JavaScript callback parameter holds the row as a dynamic array; the
 * projection reads its elements through dynamic reads. Null when the
 * receiver isn't a match slice or the regex isn't traceable — the
 * caller's member fence (with the groups hint) names the gap. */
function lowerMatchGroupsRead(lowerer: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  if (expr.name.text !== "groups") return null;
  // `m?.groups` re-dispatches through the optional-chain machinery, which
  // narrows the receiver to its match arm first.
  if (expr.questionDotToken !== undefined && !lowerer.chainHandled.has(expr)) return null;
  const loc = locOf(expr);
  const strArr = arrayOf(STRING);
  const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (!recvT || !isMatchSliceType(lowerer, recvT) || !lowerer.isStdlibMember(expr)) return null;
  const groups = matchResultNamedGroupsOf(lowerer, expr.expression);
  // An untraced regex (a pattern built at run time, a helper's return):
  // the runtime's match result already carries the named-groups object
  // its pattern declares (undefined for a pattern without names), so the
  // read is the match metadata property, exactly as `index`/`input` are.
  if (groups === null) return lowerMatchMetaRead(lowerer, expr, "groups");
  if (groups.length === 0) {
    // Node: a match result of a group-less regex answers undefined —
    // the unit literal, exactly the `undefined` identifier's lowering.
    // Identifier receivers only (evaluation-free): a CALL receiver's
    // exec/match must still run and null-trap, which a folded unit
    // cannot carry — the dynamic metadata read evaluates it once.
    let r: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(r) || ts.isNonNullExpression(r)) r = r.expression;
    if (ts.isIdentifier(r) && typeEquals(recvT, strArr)) {
      return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
    }
    return lowerMatchMetaRead(lowerer, expr, "groups");
  }
  const recv = lowerer.lowerExpr(expr.expression);
  // A JavaScript callback parameter holds the row as a dynamic array.
  const dynRow = recv.type.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(expr));
  if (!dynRow && !isMatchSliceType(lowerer, recv.type)) return null;
  return lowerGroupsProjection(lowerer, recv, groups, loc);
}

/** The match-metadata read (`groups`, `index`, `input`) of a match result
 * whose producing regex is not statically known: the runtime's
 * scr_regex_result_prop answers the property of the match the pattern
 * produced (the named-groups object, the offset, the subject), and a
 * nullable receiver keeps Node's null trap. The receiver is lowered once
 * (tryLowerExpression), so a call receiver's exec/match runs exactly once. */
function lowerMatchMetaRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  name: string,
): IrExpr | null {
  const represented = tryLowerExpression(lowerer, expr.expression);
  if (!represented || !isMatchSliceType(lowerer, represented.type)) return null;
  const loc = locOf(expr);
  const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
  const read: IrExpr = typeEquals(represented.type, arrayOf(STRING))
    ? { kind: "libCall", fn: "regex.resultProp", args: [represented, key], type: DYN, loc }
    : { kind: "dynKeyGet", value: lowerer.coerceToExpected(represented, DYN), key, type: DYN, loc };
  return lowerer.maybeNarrow(read, expr);
}

/** True when the IR type is a string-or-units union — the Dict<string>
 * member spelling (`process.versions.openssl`), match's nullable
 * receiver claim. */
function nullableStringType(lowerer: Lowerer, t: IrType): boolean {
  if (t.kind !== "union") return false;
  const arms = lowerer.unions.get(t.unionId)?.arms ?? [];
  return (
    arms.some((a) => a.kind === "string") && arms.every((a) => a.kind === "string" || isUnitType(a))
  );
}

/** True when the IR type is the honest match slice — `string[]`, or a
 * union of it with unit arms only (`string[] | null`). The groups
 * projection's receiver gate, shared with the destructure interception. */
export function isMatchSliceType(lowerer: Lowerer, t: IrType): boolean {
  if (typeEquals(t, arrayOf(STRING))) return true;
  return t.kind === "union" && matchSliceUnionArms(lowerer, t.unionId) !== null;
}

/** The union-arm layout of a nullable match slice (`string[] | null`,
 * matchAll's checker spellings with undefined arms included): the
 * string[] arm's tag plus each unit arm's tag and spelling. Null when
 * the union holds anything else. */
function matchSliceUnionArms(
  lowerer: Lowerer,
  unionId: string,
): { arrTag: number; units: { tag: number; unit: "null" | "undefined" }[] } | null {
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  const strArr = arrayOf(STRING);
  const arrTag = def.arms.findIndex((a) => typeEquals(a, strArr));
  if (arrTag < 0) return null;
  const units: { tag: number; unit: "null" | "undefined" }[] = [];
  for (let i = 0; i < def.arms.length; i++) {
    if (i === arrTag) continue;
    const a = def.arms[i]!;
    if (!isUnitType(a)) return null;
    units.push({ tag: i, unit: a.kind === "nullT" ? "null" : "undefined" });
  }
  return { arrTag, units };
}

/** Node's TypeError for `.groups` read off null or undefined. */
function groupsReadTypeError(unit: "null" | "undefined", loc: SrcLoc): IrStmt {
  return {
    kind: "throw",
    value: {
      kind: "libCall",
      fn: "error.new",
      args: [strLit(`Cannot read properties of ${unit} (reading 'groups')`, loc)],
      type: { kind: "object", className: "%TypeError" },
      loc,
    },
    loc,
  };
}

/** The groups-record projection holds string | undefined values, including
 * an own overflow entry for every nonparticipating capture. One lifted helper per
 * (index list, receiver representation) builds it; see
 * lowerMatchGroupsRead for the semantics the body encodes. */
export function lowerGroupsProjection(
  lowerer: Lowerer,
  recv: IrExpr,
  groups: { name: string; index: number }[],
  loc: SrcLoc,
): IrExpr {
  // Name → its capture indices, in declaration order (duplicates keep
  // every occurrence — the projection picks the participating one).
  const order: string[] = [];
  const indicesByName = new Map<string, number[]>();
  for (const g of groups) {
    const got = indicesByName.get(g.name);
    if (got) {
      got.push(g.index);
    } else {
      indicesByName.set(g.name, [g.index]);
      order.push(g.name);
    }
  }
  const valueType = arrayValueType(lowerer, STRING);
  const shapeId = lowerer.shapes.intern([], false, valueType);
  const recordT: IrType = { kind: "record", shapeId };
  const recvKey =
    recv.type.kind === "union" ? recv.type.unionId : recv.type.kind === "dyn" ? "dyn" : "arr";
  const key = `regexgroups:${shapeId}:${groups.map((g) => `${g.name}=${g.index}`).join(",")}:${recvKey}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%regex.groups", key);
    lowerer.valueHelpers.set(key, helper);
    const body: IrStmt[] = [];
    const locals: IrLocal[] = [{ id: "m.0", name: "m", type: recv.type, mutable: true }];
    let mRef: IrExpr = { kind: "varRef", localId: "m.0", type: recv.type, loc };
    if (recv.type.kind === "union") {
      // Node's exact TypeError per unit arm, then the checked narrow.
      const arms = matchSliceUnionArms(lowerer, recv.type.unionId)!;
      for (const u of arms.units) {
        body.push({
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: recv.type.unionId,
            tag: u.tag,
            negated: false,
            value: mRef,
            type: BOOL,
            loc,
          },
          then: [groupsReadTypeError(u.unit, loc)],
          else_: null,
          loc,
        });
      }
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: recv.type.unionId,
        tag: arms.arrTag,
        value: mRef,
        type: arrayOf(STRING),
        loc,
      };
      locals.push({ id: "arr.0", name: "arr", type: arrayOf(STRING), mutable: false });
      body.push({ kind: "varDecl", localId: "arr.0", init: narrowed, loc });
      mRef = { kind: "varRef", localId: "arr.0", type: arrayOf(STRING), loc };
    } else if (recv.type.kind === "dyn") {
      // A JavaScript callback parameter holds the row as a dynamic array:
      // Node's TypeError for null and undefined, then dynamic element reads.
      for (const unit of ["null", "undefined"] as const) {
        body.push({
          kind: "if",
          cond: { kind: "dynTest", test: unit, value: mRef, type: BOOL, loc },
          then: [groupsReadTypeError(unit, loc)],
          else_: null,
          loc,
        });
      }
    }

    const elem = (index: number): IrExpr =>
      mRef.type.kind === "dyn"
        ? lowerer.coerceToExpected(
            {
              kind: "dynKeyGet",
              value: mRef,
              key: strLit(String(index), loc),
              type: DYN,
              loc,
            },
            valueType,
          )
        : arrayValueRead(lowerer, mRef, numLit(index, loc), STRING, loc);
    const values = new Map<string, IrExpr>();
    order.forEach((name, i) => {
      const idxs = indicesByName.get(name)!;
      if (idxs.length === 1) {
        values.set(name, elem(idxs[0]!));
        return;
      }
      // Duplicates: the first participating occurrence. Empty strings
      // participate; undefined means this alternative did not match.
      const id = `g${i}.0`;
      locals.push({ id, name: `g${i}`, type: valueType, mutable: true });
      body.push({ kind: "varDecl", localId: id, init: elem(idxs[0]!), loc });
      const gRef: IrExpr = { kind: "varRef", localId: id, type: valueType, loc };
      for (const idx of idxs.slice(1)) {
        body.push({
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: valueType.kind === "union" ? valueType.unionId : "",
            tag: valueType.kind === "union" ? lowerer.armTag(valueType.unionId, UNDEFINED_T) : -1,
            negated: false,
            value: gRef,
            type: BOOL,
            loc,
          },
          then: [{ kind: "assign", localId: id, value: elem(idx), loc }],
          else_: null,
          loc,
        });
      }
      values.set(name, gRef);
    });
    body.push({
      kind: "return",
      value: {
        kind: "recordLit",
        fields: order.map((name) => ({ name, value: values.get(name)!, overflow: true as const })),
        nullProto: true,
        type: recordT,
        loc,
      },
      loc,
    });
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "m.0", name: "m", type: recv.type }],
      returnType: recordT,
      locals,
      body,
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [recv], type: recordT, loc };
}

/** Field reads use the shared FieldTarget union. Native method reads select
 * an interned unbound callable; invocation supplies its receiver separately. */
/** Whether a receiver is a binding or `this`, or a chain of property reads
 * from one whose every member is a plain property (no accessor), so that
 * reading it has no effect. A member the standard library declares is not
 * such a field: its read is a builtin's, with a lowering or a refusal of
 * its own that a caller must not skip (`child.stdio` has none, and is
 * declared as a 5-tuple where Node's array has one entry per stdio slot). */
function plainReadChain(lowerer: Lowerer, node: ts.Expression): boolean {
  let current = node;
  while (ts.isPropertyAccessExpression(current)) {
    if (current.questionDotToken) return false;
    const member = lowerer.checker.getSymbolAtLocation(current.name);
    if (member === undefined || (member.flags & ts.SymbolFlags.Property) === 0) return false;
    if ((member.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) !== 0)
      return false;
    if (lowerer.isStdlibMember(current)) return false;
    current = current.expression;
  }
  return ts.isIdentifier(current) || current.kind === ts.SyntaxKind.ThisKeyword;
}

/** A member read on an object made from a class's prototype
 * (isPrototypeMadeReference): the read stays checked-dynamic, and a name the
 * class declares as a field or accessor keeps an undefined arm, which is
 * what the made object's absent own property yields in Node. Null for every
 * other receiver. */
function prototypeMadeMemberRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  value: IrExpr,
  optional: boolean,
  info: ClassInfo,
  checkedThis: boolean,
): IrExpr | null {
  const getter = lowerer.findMethodOn(info, `get:${expr.name.text}`);
  const setter = getter === null ? lowerer.findMethodOn(info, `set:${expr.name.text}`) : null;
  const member = info.fields.get(expr.name.text) ?? getter?.sig.ret ?? setter?.sig.params[0]?.type;
  const read: IrExpr = {
    kind: "dynKeyGet",
    value,
    key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
    ...(optional ? { optional: true as const } : {}),
    type: DYN,
    loc: locOf(expr),
  };
  if (member === undefined || member.kind === "dyn") return read;
  // A member read through a checked-dynamic `this` runs inside the member
  // over an object that may have no such property: in a TypeScript member a
  // number converts with JavaScript's ToNumber, so an absent field counts
  // as NaN exactly as `undefined * 2` does in Node, rather than failing the
  // declared type. JavaScript members already lower their reads with
  // JavaScript's semantics and keep the plain read.
  if (checkedThis) {
    if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return read;
    return member.kind === "f64"
      ? {
          kind: "libCall",
          fn: "dyn.toNumberCoerce",
          args: [read],
          type: F64,
          loc: locOf(expr),
        }
      : read;
  }
  return lowerer.coerceInto(expr, read, lowerer.withUndefinedArm(member));
}

export function lowerFieldRead(lowerer: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  // A checked receiver already owns its property table. An ambient
  // generic method signature must not divert its value into native
  // object-literal specialization (Array.prototype.map is one example).
  if (ts.isIdentifier(expr.expression) || expr.expression.kind === ts.SyntaxKind.ThisKeyword) {
    const isThis = expr.expression.kind === ts.SyntaxKind.ThisKeyword;
    const stored = isThis
      ? lowerer.resolveThis()
      : (lowerer.peekLocal(expr.expression as ts.Identifier) ??
        lowerer.globalOf(expr.expression as ts.Identifier));
    if (stored?.type.kind === "dyn") {
      const value = lowerer.lowerExpr(expr.expression);
      if (value.type.kind === "dyn") {
        const optional =
          expr.questionDotToken !== undefined || hasOptionalChainGuard(expr.expression, lowerer);
        let info: ClassInfo | null = null;
        if (isThis) {
          const current = lowerer.currentClass;
          info = current && current.decl !== null ? current : null;
        } else {
          const declaration = lowerer.checker.getSymbolAtLocation(
            expr.expression,
          )?.valueDeclaration;
          if (declaration && ts.isVariableDeclaration(declaration))
            info = prototypeMadeClass(lowerer, declaration);
        }
        const made = info
          ? prototypeMadeMemberRead(lowerer, expr, value, optional, info, isThis)
          : null;
        if (made) return made;
        return {
          kind: "dynKeyGet",
          value,
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
          ...(optional ? { optional: true as const } : {}),
          type: DYN,
          loc: locOf(expr),
        };
      }
    }
  }
  // A presence probe of a member read through a record assertion
  // (`typeof (u as R).member`): the field target comes from the ASSERTED
  // checker type and would apply the checked extraction, trapping on the
  // very arm the probe exists to detect. Leave the read to the per-arm
  // answer in lowerPropertyAccessExpr (asserted-receiver.ts).
  if (deferredProbeReadAccess(lowerer, expr)) return null;
  // A `declare` field is erased, so the only value under its name is one
  // an assignment put on the instance. Read the instance rather than a
  // slot: an unassigned name answers undefined, as it does in Node, and
  // a consumer that needs the declared type converts the read value.
  {
    const receiver = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
    if (
      receiver?.kind === "object" &&
      erasedDeclareField(lowerer, receiver.className, expr.name.text)
    ) {
      const value = lowerer.lowerExpr(expr.expression);
      return {
        kind: "dynKeyGet",
        value: value.type.kind === "dyn" ? value : lowerer.coerceInto(expr.expression, value, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
        ...(expr.questionDotToken || hasOptionalChainGuard(expr.expression, lowerer)
          ? { optional: true as const }
          : {}),
        type: DYN,
        loc: locOf(expr),
      };
    }
  }
  // A member only an asserted intersection declares
  // (`(item as Base & { icons?: unknown }).icons`): the assertion's width
  // copy has the name but no value in it, while the record the value
  // actually holds still carries the property in its kept source. Answer
  // from there (assertedOnlyFieldRead), as the destructuring twin does.
  {
    const assertedOnly = assertedOptionalMemberRead(lowerer, expr);
    if (assertedOnly) return assertedOnly;
  }
  const target = lowerer.fieldTarget(expr);
  if (target) return lowerer.fieldGetExpr(target, locOf(expr), expr);
  if (expr.questionDotToken) {
    // `tuple?.length` on the chain's narrowed receiver: the same arity
    // constant the plain read folds. The checker's element list is the
    // arity, and the chain's guard answers undefined for a nullish receiver.
    if (expr.name.text === "length") {
      const type = lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(expr.expression));
      if (lowerer.checker.isTupleType(type)) {
        const arity = lowerer.checker.getTypeArguments(type as ts.TypeReference).length;
        const receiver = lowerer.lowerExpr(expr.expression);
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
          result: { kind: "numLit", value: arity, type: F64, loc: locOf(expr) },
          type: F64,
          loc: locOf(expr),
        };
      }
    }
    return null;
  }
  let receiverIr = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  // The readonly-tuple Array.isArray narrow has no directly mappable
  // checker type (`Result & any[]`), but maybeNarrow extracted the tuple
  // record behind it. Route tuple properties such as `.length` from that
  // lowered value, the element-access bridge's twin.
  const checkerArray = lowerer.checkerArrayValue(expr.expression);
  if (checkerArray?.type.kind === "record") receiverIr = checkerArray.type;
  if (
    receiverIr?.kind === "object" &&
    (lowerer.findMethodOn(lowerer.classes.get(receiverIr.className) ?? null, expr.name.text) ||
      findGenericMethodOn(
        lowerer,
        lowerer.classes.get(receiverIr.className) ?? null,
        expr.name.text,
      ))
  ) {
    const info = lowerer.classes.get(receiverIr.className);
    if (info) return lowerClassMethodValue(lowerer, expr, info);
  }
  // An object-literal GENERIC method as a VALUE (`o.m` — the member is
  // excluded from the record shape): the pinned-value rule verbatim when
  // the receiver is the defining literal's own const binding (the value
  // is the pinned instance's closure — no `this` exists); anything else
  // fences by name inside the helpers.
  {
    const propSym = lowerer.checker.getPropertyOfType(
      lowerer.typeOf(expr.expression),
      expr.name.text,
    );
    if (
      receiverIr?.kind !== "object" &&
      propSym &&
      // The WebCrypto object's generic getRandomValues reads off its
      // dynamic object.
      !isWebCryptoReceiver(lowerer, expr.expression) &&
      isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(propSym), lowerer.checker) &&
      // CLASS members keep the class-path fences (a poisoned class's own
      // diagnostics, the bound-method fence above).
      !propSym.declarations.some(
        (d) =>
          d.parent !== undefined &&
          (ts.isClassDeclaration(d.parent) || ts.isClassExpression(d.parent)),
      )
    ) {
      const found = objLitGenericFnNodeOf(lowerer, propSym);
      if (!found) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `the generic method '${expr.name.text}' as a value with no defining object literal (only methods declared with a body in an object literal compile)`,
        );
      }
      requireObjLitGenericReceiver(lowerer, expr, expr.expression, found.literal, expr.name.text);
      return lowerer.lowerGenericFnValue(
        expr,
        objLitGenericFnInfoOf(lowerer, expr, expr.name.text, found),
      );
    }
  }
  // Dot access to an UNDECLARED key of an index-signature shape
  // (`bag.count` on `Record<string, number>`): tsc allows it without
  // noPropertyAccessFromIndexSignature, but the bracket spelling is the
  // canonical index-signature form here — point at it.
  if (receiverIr?.kind === "record") {
    const shape = lowerer.shapes.get(receiverIr.shapeId);
    if (shape?.indexValue && !shape.fields.some((f) => f.name === expr.name.text)) {
      const actual = tryLowerExpression(lowerer, expr.expression);
      if (actual?.type.kind === "dyn")
        return {
          kind: "dynKeyGet",
          value: actual,
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
          type: DYN,
          loc: locOf(expr),
        };
      if (actual?.type.kind === "record") {
        const field = lowerer.shapes
          .get(actual.type.shapeId)
          ?.fields.find((field) => field.name === expr.name.text);
        if (field)
          return {
            kind: "recordGet",
            obj: actual,
            shapeId: actual.type.shapeId,
            field: field.name,
            type: field.type,
            loc: locOf(expr),
          };
      }
      // Object.prototype's methods read as values: an own entry of the
      // member's function type, else the built-in.
      if (actual?.type.kind === "record") {
        const inherited = lowerRecordInheritedMember(lowerer, actual, expr);
        if (inherited) return inherited;
      }
      // A member the checker declares on the receiver, stored in a pure
      // index-signature record (an object literal that spread one, see
      // dictSpreadLiteralShape): the key is always present, so the keyed
      // read answers the member through the slot type.
      if (
        actual?.type.kind === "record" &&
        shape.fields.length === 0 &&
        declaredMemberOf(lowerer, expr.expression, expr.name.text)
      ) {
        return lowerer.maybeNarrow(
          {
            kind: "recordKeyGet",
            obj: actual,
            shapeId: actual.type.shapeId,
            key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
            type: shape.indexValue,
            loc: locOf(expr),
          },
          expr,
        );
      }
      lowerer.unsupported(
        "SC1090",
        expr,
        `dot access to index-signature keys (spell it r["${expr.name.text}"] — brackets are the index-signature form)`,
      );
    }
  }
  // `t.length` on a tuple: the arity CONSTANT (tuples are fixed-shape —
  // the checker types it as the literal arity too). A binding or `this`,
  // or a chain of plain property reads from one, folds; any other receiver
  // (a call result, a ternary, an assertion, a chain through an accessor)
  // is evaluated first, for its side effects and exceptions, and its value
  // discarded.
  if (receiverIr?.kind === "record" && expr.name.text === "length") {
    const shape = lowerer.shapes.get(receiverIr.shapeId);
    if (shape?.tuple) {
      const arity: IrExpr = {
        kind: "numLit",
        value: shape.fields.length,
        type: F64,
        loc: locOf(expr),
      };
      if (plainReadChain(lowerer, expr.expression)) return arity;
      const receiver = checkerArray ?? lowerer.lowerExpr(expr.expression);
      const loc = locOf(expr);
      // An unchecked element read (`rows[i].length` with `rows: T[]`) answers
      // the element's optional value: a missing element is undefined, and
      // reading `length` from it throws Node's TypeError.
      if (receiver.type.kind === "union") {
        const unionId = receiver.type.unionId;
        const held = lowerer.declareHiddenLocal("%tupleLengthReceiver", receiver.type);
        let result: IrExpr = arity;
        for (const unit of ["undefined", "null"] as const) {
          const tag = lowerer.armTag(unionId, unit === "undefined" ? UNDEFINED_T : NULL_T);
          if (tag < 0) continue;
          result = {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId,
              tag,
              negated: false,
              value: varRef(held.id, receiver.type, loc),
              type: BOOL,
              loc,
            },
            then: nodeThrowExpr(
              1,
              "",
              `Cannot read properties of ${unit} (reading 'length')`,
              F64,
              loc,
            ),
            else_: result,
            type: F64,
            loc,
          };
        }
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: held.id, init: receiver, loc }],
          result,
          type: F64,
          loc,
        };
      }
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
        result: arity,
        type: F64,
        loc,
      };
    }
  }
  return null;
}

/** Whether a receiver is a value the checker ruled UNREACHABLE (`never`),
 * directly or through the parenthesized assertion chain that escapes it
 * (`(x as any)`, `(x as unknown)`, `x!`). The erasure is what hides the
 * value's stored union from the checker; the value itself still holds it. */
function unreachableReceiver(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  let node: ts.Expression = expr.expression;
  for (;;) {
    if ((lowerer.typeOf(node).flags & ts.TypeFlags.Never) !== 0) return true;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAssertionExpression(node)
    ) {
      node = node.expression;
      continue;
    }
    return false;
  }
}

/** The sub-union a shared-field read narrows a checker-narrowed receiver
 * into: the site's arms plus every STORED arm that declares the same field
 * with the site's common type. Lowering narrows the receiver so the field
 * becomes readable (unit and fieldless arms veto `unionDisc`); it is the
 * read that needs those arms gone, not the program. An arm the checker
 * ruled out still answers the read identically, so keeping it strands
 * nothing — and stranding it traps a value Node would read (the negation
 * of a type predicate narrows by the predicate author's claim alone: a
 * shared-field read in its false branch is valid for every arm that
 * declares the field). Null when the site isn't a plain narrowing of the
 * stored union or no stored arm answers the read beside it. */
function widenedReadTarget(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  fromId: string,
  site: IrType & { kind: "union" },
): { type: IrType & { kind: "union" }; alsoStored: Set<number> } | null {
  const from = lowerer.unions.get(fromId);
  const siteDef = lowerer.unions.get(site.unionId);
  if (!from || !siteDef) return null;
  const field = expr.name.text;
  const fieldOf = (arm: IrType): IrType | null => {
    let ft: IrType | undefined;
    if (arm.kind === "record") {
      ft = lowerer.shapes.get(arm.shapeId)?.fields.find((f) => f.name === field)?.type;
    } else if (arm.kind === "object") {
      ft = lowerer.classes.get(arm.className)?.fields.get(field);
    }
    return ft && ft.kind !== "void" && !isUnitType(ft) ? ft : null;
  };
  let common: IrType | null = null;
  for (const arm of siteDef.arms) {
    const ft = fieldOf(arm);
    if (!ft || (common !== null && !typeEquals(common, ft))) return null;
    common = ft;
  }
  if (common === null) return null;
  // Every site arm must be a stored arm: a site naming a subclass the
  // mapper folded into its base is class-route business, not a read.
  const siteTags = new Set<number>();
  for (const arm of siteDef.arms) {
    const tag = lowerer.armTag(fromId, arm);
    if (tag < 0) return null;
    siteTags.add(tag);
  }
  const alsoStored = new Set<number>();
  from.arms.forEach((arm, tag) => {
    if (siteTags.has(tag)) return;
    const ft = fieldOf(arm);
    if (ft && typeEquals(ft, common)) alsoStored.add(tag);
  });
  if (alsoStored.size === 0) return null;
  const arms = from.arms.filter((_, tag) => siteTags.has(tag) || alsoStored.has(tag));
  const unionId = arms.length === from.arms.length ? fromId : lowerer.unions.transform(from, arms);
  return { type: { kind: "union", unionId }, alsoStored };
}

/** Shared-field read `r.f` on a UNION receiver: supported exactly when
 * every arm is a record/class possessing the field with ONE shared IR
 * type — the discriminant pattern (`r.kind`, primitive) and the
 * shared-payload pattern (`spec.config` where every ServiceSpec arm
 * carries the same record). Lowers to `unionDisc` (the backend switches
 * on the runtime tag and reads the field from the concrete arm), which
 * composes with existing strEq/bin/switch nodes, so `r.kind === "ok"`
 * and `switch (r.kind)` work without dedicated test nodes. Anything else
 * on a union receiver is rejected specifically (narrow first). */
export function lowerUnionProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(expr)) return null;
  const spelled =
    structuralReadType(lowerer, expr.expression) ??
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  // Inside an optional-chain body the guarded receiver is checker-typed by
  // its non-nullish narrowing — often one record of a discriminated union
  // — while the bound chain value still carries the whole present union
  // (`stored?.type` after an earlier `stored?.type === "oauth"` return
  // narrowed `stored` to `ApiKeyCredential`, though the runtime-optional
  // storage still holds `ApiKeyCredential | OAuthCredential`). The union
  // reader dispatches on the runtime tag, so take the union the chain
  // binding hands to `lowerExpr` below instead of the spelled narrowing.
  const chainRecv = lowerer.chainRecvByNode.get(expr.expression);
  const chainUnion =
    spelled?.kind !== "union" && chainRecv?.type.kind === "union" ? chainRecv.type : null;
  const receiverIr = chainUnion ?? spelled;
  // The checker can rule the receiver UNREACHABLE and the assertion that
  // escapes it (`const x: never = event; (event as any).type` — the
  // `default:` branch of a switch that exhausts every arm) erases to
  // checked-dynamic, hiding the union the value actually holds. Node reads
  // the member off the object it is; the arms all declare it, so the read
  // is the shared-field read. `never` admits no reachable call site, so no
  // reachable program changes shape.
  const unreachable = receiverIr?.kind !== "union" && unreachableReceiver(lowerer, expr);
  if (receiverIr?.kind !== "union" && !unreachable) return null;
  // Lower the receiver first: its runtime value can still carry the full
  // binding union even when the checker has removed several variants.
  let value = lowerer.lowerExpr(expr.expression);
  // A guard can remove several variants without selecting one record.
  // Materialize that sub-union before looking for common fields; arms
  // ruled out by the guard must not veto a field shared by the survivors.
  // The sub-union keeps every stored arm that answers the field with the
  // survivors' common type (widenedReadTarget): the read needs only the
  // arms that cannot answer removed, and a shared-field read must not
  // strand a value whose field it reads — a type predicate's false branch
  // narrows by its author's claim, not by a test of the value.
  if (
    receiverIr?.kind === "union" &&
    value.type.kind === "union" &&
    !typeEquals(value.type, receiverIr)
  ) {
    const widened = widenedReadTarget(lowerer, expr, value.type.unionId, receiverIr);
    const target = widened?.type ?? receiverIr;
    const helper = lowerer.narrowedRetagHelper(
      expr.expression,
      value.type.unionId,
      target.unionId,
      locOf(expr),
      widened?.alsoStored,
    );
    if (helper)
      value = { kind: "call", callee: helper, args: [value], type: target, loc: locOf(expr) };
    // Optional storage of a base class (a runtime-optional binding holding
    // `Base | undefined`) that `instanceof` narrowed to several subclasses:
    // extract the instance and test its class, as typed slots do.
    else value = narrowStoredClassValue(lowerer, value, receiverIr) ?? value;
  }
  // The spelled type is a narrowing, so every path below (dyn, record,
  // object, array) was unreachable for this read before it took the stored
  // union: answer it only when the union reader can, and otherwise hand the
  // read back to the lowering the spelled type used to reach. A stored arm
  // the checker ruled out that has no such member (`m1?.name` where the
  // stored union still carries a `string` arm) must not turn an accepted
  // program into a refusal.
  if (chainUnion !== null) {
    return value.type.kind === "union" ? lowerUnionValueRead(lowerer, expr, value) : null;
  }
  // A checker-union receiver whose VALUE lowered to a plain RECORD (the
  // merged-signature fiction — `runner(cmd, args)` where runner joined
  // a structural runner type with spawnSync's, and the local adopted
  // the record arm): read the record field directly, the dyn-receiver
  // fallback's discipline.
  // A checker-union receiver whose VALUE lowered checked-dynamic (a
  // never-tainted JS chain — `cmd[1].length` on `const cmd = ['pwd',
  // []]`, where the element read stayed a dyn node): read through the
  // dyn keyed read like the unmappable-receiver path below the chain.
  if (value.type.kind === "dyn") {
    const key: IrExpr = {
      kind: "strLit",
      value: expr.name.text,
      type: STRING,
      loc: locOf(expr.name),
    };
    return { kind: "dynKeyGet", key, value, type: DYN, loc: locOf(expr) };
  }
  if (value.type.kind === "record") {
    const shape = lowerer.shapes.get(value.type.shapeId);
    const f = shape?.fields.find((x) => x.name === expr.name.text);
    if (f) {
      return {
        kind: "recordGet",
        obj: value,
        shapeId: value.type.shapeId,
        field: f.name,
        type: f.type,
        loc: locOf(expr),
      };
    }
    return null;
  }
  // A class instance the checker sees through a wider union (`(concrete
  // as A | B).value`): the value is that class's instance, so read its
  // field directly.
  if (value.type.kind === "object") {
    const className = value.type.className;
    const info = lowerer.classes.get(className) ?? null;
    const field = expr.name.text;
    const fieldType = info?.fields.get(field);
    if (fieldType !== undefined)
      return lowerer.fieldGetExpr(
        { container: "class", obj: value, className, field, fieldType },
        locOf(expr),
        expr,
      );
    const getter = lowerer.findMethodOn(info, `get:${field}`);
    if (getter)
      return lowerer.fieldGetExpr(
        { container: "accessor", obj: value, className, field, fieldType: getter.sig.ret },
        locOf(expr),
        expr,
      );
  }
  // An array the checker sees through a union of arrays (`readdirSync`'s
  // `string[] | Buffer[]`, whose lowering answers the string[] arm).
  if (value.type.kind === "array" && expr.name.text === "length") {
    return {
      kind: "arrIntrinsic",
      method: "length",
      receiver: value,
      args: [],
      type: F64,
      loc: locOf(expr),
    };
  }
  if (isUnitType(value.type)) {
    // A nullish receiver: Node's RequireObjectCoercible TypeError, after
    // the receiver's own evaluation.
    const unit = value.type.kind === "nullT" ? "null" : "undefined";
    return throwAfterEach(
      [value],
      nullishReadTypeError(
        unit,
        expr.name.text,
        lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? DYN,
        locOf(expr),
      ),
      locOf(expr),
    );
  }
  if (value.type.kind !== "union") {
    lowerer.unsupported(
      "SC1090",
      expr,
      "shared property access without a represented union receiver",
    );
  }
  const read =
    lowerUnionValueRead(lowerer, expr, value) ?? narrowedUnionValueRead(lowerer, expr, value);
  if (read) return read;
  lowerer.unsupported(
    "SC1090",
    expr,
    `reading '${expr.name.text}' on a union-typed value (every arm must be an object/record ` +
      `with a same-typed field '${expr.name.text}'; ` +
      `${NARROW_FIRST})`,
  );
}

/** The member read itself on a lowered UNION value: `lowerUnionProperty`
 * after it has produced the value (retagged to the checker's union when
 * the checker removed arms) and the dispatcher's narrowed-receiver
 * fallback, which reaches the same read with the value a checker-narrowed
 * receiver still stores. Returns null when no arm can answer — the caller
 * owns the diagnostic. */
export function lowerUnionValueRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  value: IrExpr,
  missingFieldAsUndefined = false,
): IrExpr | null {
  return unionValueRead(lowerer, expr, value, missingFieldAsUndefined);
}

/** The stored-union read again over the arms the checker's narrowing still
 * allows: an arm it ruled out at this site refused the read (the OAuth
 * arm's index signature beside `ApiKeyCredential.key`, behind an
 * optional-chain discriminant guard). Only the REFUSAL points call this —
 * a site another lowering answers keeps it — so no compiling program
 * gains a second, narrowed lowering. Returns null when the site's type is
 * not a narrowing of the value's union. */
export function narrowedUnionValueRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  value: IrExpr,
): IrExpr | null {
  const narrowed = narrowedUnionView(lowerer, expr.expression, value, locOf(expr));
  if (!narrowed) return null;
  if (narrowed.arm) return narrowedArmRead(lowerer, expr, narrowed.value, narrowed.arm);
  return unionValueRead(lowerer, expr, narrowed.value, false);
}

function unionValueRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  value: IrExpr,
  missingFieldAsUndefined: boolean,
): IrExpr | null {
  if (value.type.kind !== "union") return null;
  const unionId = value.type.unionId;
  const def = lowerer.unions.get(unionId);
  if (!def) throw new InternalCompilerError(`lowerer bug: unknown union ${unionId}`);
  const field = expr.name.text;
  if (field === "length") {
    const presentArms = def.arms.filter((arm) => !isUnitType(arm));
    const present = presentArms.length === 1 ? presentArms[0]! : null;
    if (present?.kind === "string" || present?.kind === "array") {
      const receiver = lowerer.runtimeOptionalPropertyReceiver(
        expr.expression,
        value,
        present,
        field,
      );
      if (receiver !== null) {
        return present.kind === "string"
          ? {
              kind: "strIntrinsic",
              method: "length",
              receiver,
              args: [],
              type: F64,
              loc: locOf(expr),
            }
          : {
              kind: "arrIntrinsic",
              method: "length",
              receiver,
              args: [],
              type: F64,
              loc: locOf(expr),
            };
      }
    }
    // A union of arrays and strings (`Model[] | ModelRef[]`,
    // `string[] | Buffer[]`): every arm answers its own length, so the
    // read dispatches on the tag. Node's `.length` is a number for both,
    // and no arm can be absent here (a unit arm would have to throw on
    // this read, which the checker's narrowing already excludes).
    if (
      def.arms.length > 1 &&
      def.arms.every((arm) => arm.kind === "array" || arm.kind === "string")
    ) {
      return perArmUnionRead(
        lowerer,
        expr,
        unionId,
        value,
        F64,
        "%unionLength",
        (arm, _tag, receiver) =>
          arm.kind === "string"
            ? {
                kind: "strIntrinsic",
                method: "length",
                receiver,
                args: [],
                type: F64,
                loc: locOf(expr),
              }
            : {
                kind: "arrIntrinsic",
                method: "length",
                receiver,
                args: [],
                type: F64,
                loc: locOf(expr),
              },
      );
    }
  }
  const nonUnitArms = def.arms.filter((arm) => !isUnitType(arm));
  // `name` and `message` of an arm rooted at Error are read as on a single
  // class value, through the error reader: an accessor a subclass declares or
  // a prototype defines answers, where the slot alone would not.
  const errorMember =
    (field === "name" || field === "message") &&
    nonUnitArms.length > 0 &&
    nonUnitArms.every(
      (arm) =>
        arm.kind === "object" &&
        (arm.className === "%Error" || lowerer.isSubclassOf(arm.className, "%Error")),
    );
  if (errorMember && nonUnitArms.length === def.arms.length && def.arms.length > 1)
    return perArmUnionRead(
      lowerer,
      expr,
      unionId,
      value,
      STRING,
      "%unionError",
      (_arm, _tag, arm) => errorPropertyRead(lowerer, arm, field),
    );
  if (nonUnitArms.length === 1 && nonUnitArms[0]?.kind === "object") {
    const objectType = nonUnitArms[0];
    const fieldType = lowerer.classes.get(objectType.className)?.fields.get(field);
    if (fieldType !== undefined) {
      let receiver = lowerer.runtimeOptionalPropertyReceiver(
        expr.expression,
        value,
        objectType,
        field,
      );
      if (receiver === null) {
        const helper = lowerer.narrowedArmHelper(unionId, objectType, locOf(expr.expression));
        if (helper !== null)
          receiver = lowerer.checkedNarrowCall(helper, value, objectType, locOf(expr.expression));
      }
      if (receiver !== null) {
        if (errorMember) return errorPropertyRead(lowerer, receiver, field);
        return {
          kind: "fieldGet",
          obj: receiver,
          className: objectType.className,
          field,
          type: fieldType,
          loc: locOf(expr),
        };
      }
    }
  }
  // A member the arms answer through an ACCESSOR (a getter inherited
  // from a shared base class — `renderer.hasOverlayEntries` on
  // `FullscreenRenderer | RegularRenderer`): there is no field slot
  // `unionDisc` could read, so dispatch on the tag and call each arm's
  // own getter. Fires only when some arm's answer is an accessor, so
  // data-field unions keep their `unionDisc` lowering.
  const accessorRead = lowerUnionAccessorRead(lowerer, expr, unionId, value);
  if (accessorRead) return accessorRead;
  let common: IrType | null = null;
  for (const arm of def.arms) {
    let ft: IrType | undefined;
    if (arm.kind === "record") {
      ft = lowerer.shapes.get(arm.shapeId)?.fields.find((f) => f.name === field)?.type;
    } else if (arm.kind === "object") {
      ft = lowerer.classes.get(arm.className)?.fields.get(field);
    }
    if (!ft || ft.kind === "void" || isUnitType(ft) || (common && !typeEquals(common, ft))) {
      common = null;
      break;
    }
    common = ft;
  }
  if (common) {
    return {
      kind: "unionDisc",
      unionId: value.type.unionId,
      field,
      value,
      type: common,
      loc: locOf(expr),
    };
  }
  // The arms answer DIFFERENT types (or through index signatures / unit
  // arms): the JOIN path — `env.PORTLESS_PORT` on `ProcessEnv |
  // Record<string, string>`, the tail read of `loaded?.config.script`.
  const key: IrExpr = { kind: "strLit", value: field, type: STRING, loc: locOf(expr.name) };
  const keyed = lowerUnionKeyedRead(
    lowerer,
    expr,
    unionId,
    value,
    key,
    field,
    missingFieldAsUndefined,
  );
  if (keyed) return keyed;
  // Class arms declaring the field with compatible but different types
  // (`T | undefined` beside `T`): per-arm slot reads widened to one type.
  const widened = lowerUnionFieldRead(lowerer, expr, value);
  if (widened) return widened;
  // JavaScript overloads commonly inspect a class brand on a scalar-or-
  // instance argument (e.g. Matrix4.makeTranslation). Preserve primitive
  // missing-property semantics and dispatch class data through its native
  // capsule instead of demanding a field shared by every union arm.
  if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && lowerer.dynConvertible(value.type)) {
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(value, DYN),
      key,
      ...(hasOptionalChainGuard(expr.expression, lowerer) ? { optional: true as const } : {}),
      type: DYN,
      loc: locOf(expr),
    };
  }
  // A union of typed arrays and number arrays: each arm's own length
  // (and, for typed arrays only, byteLength, byteOffset, BYTES_PER_ELEMENT).
  const indexedArms = indexedUnionArms(lowerer, value.type);
  if (indexedArms) {
    const member = lowerIndexedUnionMember(lowerer, value, indexedArms, field, locOf(expr));
    if (member) return member;
  }
  return null;
}

/** Evaluate `value` once into a hidden local and answer the read by
 * dispatching on the union's tag: arm `tag` (narrowed from the local)
 * answers `answer(arm, tag, narrowed)`. The first non-unit arm's answer
 * is the fallback branch, which a representable union never reaches. */
function perArmUnionRead(
  lowerer: Lowerer,
  expr: ts.Node,
  unionId: string,
  value: IrExpr,
  type: IrType,
  name: string,
  answer: (arm: IrType, tag: number, receiver: IrExpr) => IrExpr,
): IrExpr {
  const loc = locOf(expr);
  const def = lowerer.unions.get(unionId);
  if (!def) throw new InternalCompilerError(`lowerer bug: unknown union ${unionId}`);
  const stable = lowerer.declareHiddenLocal(name, value.type);
  const ref = (): IrExpr => ({ kind: "varRef", localId: stable.id, type: value.type, loc });
  let result: IrExpr | null = null;
  def.arms.forEach((arm, tag) => {
    if (isUnitType(arm)) return;
    const receiver: IrExpr = { kind: "unionNarrow", unionId, tag, value: ref(), type: arm, loc };
    const read = answer(arm, tag, receiver);
    result =
      result === null
        ? read
        : {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId,
              tag,
              value: ref(),
              negated: false,
              type: BOOL,
              loc,
            },
            then: read,
            else_: result,
            type,
            loc,
          };
  });
  if (result === null) throw new InternalCompilerError(`lowerer bug: no arm answers ${name}`);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: stable.id, init: value, loc }],
    result,
    type,
    loc,
  };
}

/** A member read the arms answer through an ACCESSOR — an inherited
 * getter (`this.renderer.hasOverlayEntries`). `unionDisc` reads record
 * and class FIELD slots, so a getter arm needs the tag dispatch: each
 * arm calls its own getter (once per read, as Node's read does). Data
 * arms in the same union read their slot. Every arm must answer one
 * type; a unit arm or an arm without the member declines (the caller's
 * keyed read and fences own those). Null when no arm answers through an
 * accessor — plain field unions keep `unionDisc`. */
function lowerUnionAccessorRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  unionId: string,
  value: IrExpr,
): IrExpr | null {
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  const field = expr.name.text;
  const getterName = `get:${field}`;
  let type: IrType | null = null;
  let anyAccessor = false;
  const arms: { tag: number; read: (receiver: IrExpr) => IrExpr }[] = [];
  for (let tag = 0; tag < def.arms.length; tag++) {
    const arm = def.arms[tag]!;
    if (isUnitType(arm)) return null;
    let answer: IrType;
    let read: (receiver: IrExpr) => IrExpr;
    if (arm.kind === "record") {
      const shape = lowerer.shapes.get(arm.shapeId);
      if (!shape || shape.tuple) return null;
      const data = shape.fields.find((f) => f.name === field);
      if (data) {
        answer = data.type;
        read = (receiver) => ({
          kind: "recordGet",
          obj: receiver,
          shapeId: arm.shapeId,
          field,
          type: data.type,
          loc: locOf(expr),
        });
      } else {
        const getter = shape.fields.find((f) => f.name === getterName);
        if (!getter || getter.type.kind !== "func") return null;
        anyAccessor = true;
        answer = getter.type.ret;
        read = (receiver) =>
          lowerer.coerceToExpected(
            {
              kind: "callValue",
              callee: {
                kind: "recordGet",
                obj: receiver,
                shapeId: arm.shapeId,
                field: getterName,
                type: getter.type,
                loc: locOf(expr),
              },
              args: [],
              type: getter.type.kind === "func" ? getter.type.ret : DYN,
              loc: locOf(expr),
            },
            answer,
          );
      }
    } else if (arm.kind === "object") {
      const info = lowerer.classes.get(arm.className) ?? null;
      const slot = info?.fields.get(field);
      if (slot !== undefined) {
        answer = slot;
        read = (receiver) => ({
          kind: "fieldGet",
          obj: receiver,
          className: arm.className,
          field,
          type: slot,
          loc: locOf(expr),
        });
      } else {
        const getter = lowerer.findMethodOn(info, getterName);
        if (!getter || getter.sig.ret.kind === "void") return null;
        anyAccessor = true;
        answer = getter.sig.ret;
        read = (receiver) =>
          lowerer.fieldGetExpr(
            {
              container: "accessor",
              obj: receiver,
              className: arm.className,
              field,
              fieldType: getter.sig.ret,
            },
            locOf(expr),
            expr,
          );
      }
    } else {
      return null;
    }
    if (answer.kind === "void" || isUnitType(answer)) return null;
    if (type !== null && !typeEquals(type, answer)) return null;
    type = answer;
    arms.push({ tag, read });
  }
  if (!anyAccessor || type === null || arms.length < 2) return null;
  return perArmUnionRead(
    lowerer,
    expr,
    unionId,
    value,
    type,
    "%unionMember",
    (_arm, tag, receiver) => {
      const entry = arms.find((a) => a.tag === tag);
      if (!entry) throw new InternalCompilerError("lowerer bug: accessor arm missing");
      return entry.read(receiver);
    },
  );
}

/** A LITERAL-key read on a union receiver whose stored arm is a scalar
 * primitive the property does not exist on. Lowering erases flow
 * narrowing, so the value keeps arms the checker ruled out
 * (`{ url?: string } | "pending"` read as `x?.url` after the guard); JS
 * boxes a primitive and answers undefined for a name its prototype chain
 * does not carry, which is exactly what the unit and missing-field arms
 * answer. A name the primitive DOES declare (`length`, `toUpperCase`)
 * leaves the read to its own lowering/refusal — `{ n: number } | string`
 * must keep answering the string's own member, not undefined. */
function primitiveArmLacksMember(lowerer: Lowerer, arm: IrType, field: string): boolean {
  // `"abc"[0]` is an element read (JS indexes a string by position), not a
  // missing property: canonical numeric keys keep their own lowering.
  if (/^(?:0|[1-9]\d*)$/.test(field)) return false;
  const checker = lowerer.checker;
  let primitive: ts.Type;
  switch (arm.kind) {
    case "string":
      primitive = checker.getStringType();
      break;
    case "f64":
      primitive = checker.getNumberType();
      break;
    case "bool":
      primitive = checker.getBooleanType();
      break;
    case "bigint":
      primitive = checker.getBigIntType();
      break;
    default:
      return false;
  }
  return checker.getPropertyOfType(primitive, field) === undefined;
}

/** The unionDisc generalization: a keyed read on a union receiver whose
 * arms answer DIFFERENT (but joinable) types. Each arm contributes its
 * declared answer — an array element's type (number keys), a declared field's type (literal keys), an
 * index-signature arm's value type (plus its declared fields' types for
 * runtime keys, which reach them through the keyed-read helper), and
 * UNDEFINED for unit arms (reachable only through optional-chain tails,
 * where JS short-circuits to undefined; a unit arm the checker narrowed
 * away is simply unreachable). The result type is the JOIN of those
 * answers; every arm's answer must be the join itself, one of its
 * arms, or a sub-union whose payload representations are unchanged.
 * Array reads retain the ordinary invalid-index trap policy.
 * Returns null when any arm cannot answer — the caller owns the fence
 * message. The caller (the property/element dispatch) maybeNarrows. */
export function lowerUnionKeyedRead(
  lowerer: Lowerer,
  expr: ts.Node,
  unionId: string,
  value: IrExpr,
  key: IrExpr,
  literalField: string | null,
  missingFieldAsUndefined = false,
): IrExpr | null {
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  // A JavaScript-source read on a dyn-convertible receiver already has a
  // dynamic fallback at every call site (`dynKeyGet`), so the primitive
  // arm's undefined answer would REPLACE a read that compiles today and
  // change a working program's IR. Keep that fallback: the static answer
  // exists to replace a refusal, which is the TypeScript-source case.
  const keepsDynamicFallback =
    isJsSourceFile(ts.getSourceFileOfNode(expr)) && lowerer.dynConvertible(value.type);
  const primitiveArmAnswers = (arm: IrType): boolean =>
    literalField !== null &&
    !keepsDynamicFallback &&
    primitiveArmLacksMember(lowerer, arm, literalField);
  // Pass 1: per-arm declared answers, joined into the result type.
  const joinArms: IrType[] = [];
  const seen = new Set<string>();
  const push = (t: IrType): void => {
    const k = typeKey(t);
    if (!seen.has(k)) {
      seen.add(k);
      joinArms.push(t);
    }
  };
  const pushAnswer = (t: IrType): boolean => {
    if (t.kind === "void") return false;
    if (t.kind === "union") {
      const inner = lowerer.unions.get(t.unionId);
      if (!inner) return false;
      for (const a of inner.arms) push(a);
      return true;
    }
    push(t);
    return true;
  };
  // A record arm that answers the key with the checked-dynamic type: the
  // IR stores no field table for that value (a `dyn` field), so the read
  // hands the caller the stored box itself.
  let dynAnswer = false;
  for (const arm of def.arms) {
    if (isUnitType(arm)) {
      push(UNDEFINED_T);
      continue;
    }
    if (key.type.kind === "f64") {
      if (arm.kind !== "array" || !pushAnswer(arm.elem)) return null;
      continue;
    }
    if (arm.kind !== "record") {
      if (primitiveArmAnswers(arm)) {
        push(UNDEFINED_T);
        continue;
      }
      return null;
    }
    const shape = lowerer.shapes.get(arm.shapeId);
    if (!shape || shape.tuple) return null;
    const declared =
      literalField !== null ? shape.fields.find((f) => f.name === literalField)?.type : undefined;
    if (declared) {
      if (declared.kind === "dyn") {
        dynAnswer = true;
        continue;
      }
      if (!pushAnswer(declared)) return null;
      continue;
    }
    // Runtime keys can reach the declared fields through the keyed-read
    // helper's string switch — every one joins.
    if (literalField === null) {
      for (const f of shape.fields) if (!pushAnswer(f.type)) return null;
    }
    if (!shape.indexValue) {
      if (literalField === null && shape.fields.length > 0) continue;
      // A record arm that does not declare the key at all answers
      // UNDEFINED in JS. Destructuring asks for that answer (its own
      // desugar reads a missing property as undefined, Node-exact); a
      // dotted read keeps refusing until narrowing proves the arm.
      if (literalField !== null && missingFieldAsUndefined) {
        push(UNDEFINED_T);
        continue;
      }
      return null;
    }
    if (!pushAnswer(shape.indexValue)) return null;
  }
  if (joinArms.length === 0 && !dynAnswer) return null;
  // A checked-dynamic answer absorbs the unit answers: `dyn` represents
  // undefined and null directly, so the read keeps the field's own box
  // (no conversion, no copy) and a missing key or a unit arm answers the
  // dyn unit value. Any OTHER static answer would have to convert a
  // record into a fresh dynamic tree, which would split the object from
  // the one Node returns, so it keeps the fence.
  const unitsOnly = (t: IrType): boolean =>
    isUnitType(t) ||
    (t.kind === "union" && (lowerer.unions.get(t.unionId)?.arms ?? []).every(isUnitType));
  const dynJoin = dynAnswer && joinArms.every(unitsOnly);
  if (dynAnswer && !dynJoin) return null;
  // The join must satisfy native union invariants. The caller owns the
  // diagnostic when a container or opaque arm prevents that join.
  if (
    !dynJoin &&
    joinArms.length > 1 &&
    (!unionContainerArmsOk(joinArms) ||
      joinArms.some((a) => a.kind === "dyn" || a.kind === "generator" || a.kind === "caught"))
  ) {
    return null;
  }
  sortArms(joinArms);
  const type: IrType = dynJoin
    ? DYN
    : joinArms.length === 1
      ? joinArms[0]!
      : { kind: "union", unionId: lowerer.unions.intern(joinArms) };
  // Pass 2: every arm's answer must SURFACE as the join, and index arms
  // must pass the single-record keyed-read constraints (the helper is
  // shared with recordKeyGet, its missing-key policy included).
  const surfaces = (t: IrType): boolean =>
    typeEquals(t, type) ||
    (type.kind === "union" && lowerer.armTag(type.unionId, t) >= 0) ||
    exactUnionWidening(lowerer, t, type);
  for (const arm of def.arms) {
    if (isUnitType(arm)) {
      if (!dynJoin && !(type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0))
        return null;
      continue;
    }
    if (key.type.kind === "f64") {
      if (arm.kind !== "array" || !surfaces(arm.elem)) return null;
      continue;
    }
    if (arm.kind !== "record") {
      if (primitiveArmAnswers(arm)) {
        // The primitive's answer above must surface as the join's
        // undefined arm (the backend's missing-key path stores it), or as
        // the dyn unit value of a dyn join.
        if (!dynJoin && !(type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0))
          return null;
        continue;
      }
      return null;
    }
    const shape = lowerer.shapes.get(arm.shapeId);
    if (!shape) return null;
    const declared =
      literalField !== null ? shape.fields.find((f) => f.name === literalField)?.type : undefined;
    if (declared) {
      // A dyn join keeps the dyn answer itself and converts a units-only
      // answer into the dyn unit value (both are the value the field
      // holds, in the checked-dynamic representation).
      if (dynJoin && (declared.kind === "dyn" || unitsOnly(declared))) continue;
      if (!surfaces(declared)) return null;
      continue;
    }
    if (literalField !== null && !shape.indexValue && missingFieldAsUndefined) {
      // The missing-field answer above must surface as the join's
      // undefined arm (the backend's keyed-read miss path stores it), or
      // as the dyn unit value of a dyn join.
      if (!dynJoin && !(type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0))
        return null;
      continue;
    }
    const ovfShape: IrRecordShape =
      literalField !== null && shape.indexValue ? { ...shape, fields: [] } : shape;
    if (!recordKeyResultOk(lowerer, ovfShape, type)) return null;
  }
  return { kind: "unionKeyGet", unionId, key, value, type, loc: locOf(expr) };
}

/** A structural TypeScript view does not change a nominal object's layout
 * or accessor dispatch. Resolve the property from the represented class;
 * the optional checker view must not turn its getter into a record read. */
/** Whether `access` is written: the target of an assignment (`=` or a
 * compound operator), of `++` or `--`, or an element of a destructuring
 * assignment's pattern (`({ v: x.data } = r)`, `for ([x.data] of rows)`). */
function isWrittenAccess(access: ts.Node | undefined): boolean {
  if (!access) return false;
  let node: ts.Node = access;
  for (;;) {
    const up: ts.Node | undefined = node.parent;
    if (!up) return false;
    // A pattern element: the property or element is assigned when the
    // pattern is (a default `x.data = d` inside a pattern is the element).
    if (
      ts.isParenthesizedExpression(up) ||
      ts.isArrayLiteralExpression(up) ||
      ts.isSpreadElement(up) ||
      ts.isSpreadAssignment(up) ||
      (ts.isPropertyAssignment(up) && up.initializer === node) ||
      (ts.isShorthandPropertyAssignment(up) && up.name === node) ||
      (ts.isObjectLiteralExpression(up) && node !== access) ||
      (ts.isBinaryExpression(up) &&
        up.left === node &&
        up.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node === access &&
        up.parent !== undefined &&
        (ts.isArrayLiteralExpression(up.parent) || ts.isPropertyAssignment(up.parent)))
    ) {
      node = up;
      continue;
    }
    break;
  }
  const parent = node.parent;
  if (!parent) return false;
  if (node !== access && ts.isForOfStatement(parent)) return parent.initializer === node;
  if (ts.isBinaryExpression(parent))
    return (
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return (
      parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken
    );
  return false;
}

export function classFieldTarget(
  lowerer: Lowerer,
  receiverNode: ts.Expression,
  receiverType: IrType & { kind: "object" },
  fieldName: string,
  saved?: IrExpr,
): FieldTarget | null {
  const represented = saved ?? lowerer.lowerExpr(receiverNode);
  if (
    represented.type.kind === "dyn" &&
    isJsSourceFile(ts.getSourceFileOfNode(receiverNode)) &&
    !fieldName.startsWith("#")
  ) {
    return { container: "dynamic", obj: represented, field: fieldName, fieldType: DYN };
  }
  // A receiver typed as a class whose collection deferred: the deferred
  // diagnostics are what explains the miss (unless the flush registers
  // the class with dynamic slots, retryDeferred).
  const info =
    lowerer.classes.get(receiverType.className) ??
    lowerer.flushDeferredClass(receiverType.className);
  if (!info) return null;
  const fieldType = info.fields.get(fieldName);
  const lowerObjectReceiver = (): IrExpr => {
    let obj = represented;
    if (obj.type.kind === "union") {
      // A receiver that may hold a missing value (a field assigned an
      // unchecked read): Node's member-read TypeError for the unit arm.
      const present = lowerer.runtimeOptionalPropertyReceiver(
        receiverNode,
        obj,
        receiverType,
        fieldName,
      );
      if (present) return present;
      const helper = lowerer.narrowedArmHelper(obj.type.unionId, receiverType, locOf(receiverNode));
      obj = helper
        ? lowerer.checkedNarrowCall(helper, obj, receiverType, locOf(receiverNode))
        : lowerer.maybeNarrow(obj, receiverNode);
    }
    return lowerer.coerceInto(receiverNode, obj, receiverType);
  };
  if (fieldName === "cause" && receiverType.className !== "%DOMException") {
    let root = info;
    while (root.base) root = root.base;
    if (root.def.name === "%Error") {
      return {
        container: "errorCause",
        obj: lowerObjectReceiver(),
        field: "cause",
        fieldType: DYN,
      };
    }
  }
  if (fieldType) {
    const obj = lowerObjectReceiver();
    if (
      isJsSourceFile(ts.getSourceFileOfNode(receiverNode)) &&
      !fieldName.startsWith("#") &&
      [...lowerer.classes.values()].some(
        (candidate) =>
          lowerer.isSubclassOf(candidate.def.name, receiverType.className) &&
          (candidate.methods.has(`get:${fieldName}`) || candidate.methods.has(`set:${fieldName}`)),
      )
    ) {
      return {
        container: "dynamic",
        obj: lowerer.coerceToExpected(obj, DYN),
        field: fieldName,
        fieldType: DYN,
      };
    }
    return {
      container: "class",
      obj,
      className: receiverType.className,
      field: fieldName,
      fieldType,
    };
  }
  // Accessor property: either half declared anywhere on the chain
  // makes the name an accessor target (fields and accessors share a
  // namespace — tsc rejects mixing them, so the halves agree on kind).
  const getF = lowerer.findMethodOn(info, `get:${fieldName}`);
  const setF = lowerer.findMethodOn(info, `set:${fieldName}`);
  if (getF || setF) {
    const obj = lowerObjectReceiver();
    // A pair may declare different types (`get data(): string` beside
    // `set data(v: string | number)`, as tsc 5.1+ admits): a written
    // access converts its value into the setter's parameter type, and a
    // read answers the getter's return.
    const written = setF !== null && isWrittenAccess(receiverNode.parent);
    return {
      container: "accessor",
      obj,
      className: receiverType.className,
      field: fieldName,
      fieldType: getF && !written ? getF.sig.ret : setF!.sig.params[0]!.type,
    };
  }
  if (info.decl && isJsSourceFile(ts.getSourceFileOfNode(info.decl))) {
    const property = lowerer.checker.getPropertyOfType(
      lowerer.checker.getTypeAtLocation(receiverNode),
      fieldName,
    );
    if (
      property &&
      property.declarations.some(
        (declaration) =>
          ts.isPropertyAccessExpression(declaration) ||
          ts.isBinaryExpression(declaration) ||
          ts.isElementAccessExpression(declaration),
      )
    ) {
      return {
        container: "dynamic",
        obj: lowerer.coerceToExpected(lowerObjectReceiver(), DYN),
        field: fieldName,
        fieldType: DYN,
      };
    }
  }
  return null;
}

/** Recognizes `obj.field` as an assignable field target: receiver is a
 * known class instance OR a record, and the member is a field or (class
 * receivers) a declared accessor property. Returns the pieces of a
 * fieldSet/recordSet/accessor-call (minus value/kind) or null. */
/** The checked-dynamic value `expr` reads: itself, or the value a checked
 * extraction validates. Null for other expressions. */
function checkedDynamicValue(expr: IrExpr): IrExpr | null {
  if (expr.type.kind === "dyn") return expr;
  return expr.kind === "dynCheck" && expr.value.type.kind === "dyn" ? expr.value : null;
}

/** A GENERIC receiver type: a type parameter, or a narrowing of one that
 * intersects it (`"k" in options` refines a type variable to
 * `T & Record<"k", unknown>`). Its stored layout is whatever the call site
 * instantiated it with, and the CONSTRAINT's members are not necessarily
 * stored there. */
function typeParameterReceiver(t: ts.Type): boolean {
  try {
    if ((t.flags & ts.TypeFlags.TypeParameter) !== 0) return true;
    return (
      (t.flags & ts.TypeFlags.Intersection) !== 0 &&
      ts.constituentTypes(t).some((part) => (part.flags & ts.TypeFlags.TypeParameter) !== 0)
    );
  } catch (e) {
    if (ts.isUnreadableConstituentsPanic(e)) return false;
    throw e;
  }
}

/** Whether `access` is only READ (not the target of an assignment, a
 * delete, or an increment). The left operand of `??`, `===` or `&&`, and
 * the operand of `!`, `-` or `typeof`, are reads. */
function readOnlyAccess(access: ts.PropertyAccessExpression): boolean {
  const parent = access.parent;
  if (parent === undefined) return true;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === access &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return false;
  if (ts.isDeleteExpression(parent)) return false;
  if (ts.isPostfixUnaryExpression(parent)) return false;
  return (
    !ts.isPrefixUnaryExpression(parent) ||
    (parent.operator !== ts.SyntaxKind.PlusPlusToken &&
      parent.operator !== ts.SyntaxKind.MinusMinusToken)
  );
}

/** Whether `className` or a base carries `field` only as a `declare`
 * member (ClassInfo.erasedFields): JavaScript emits no field for it, so
 * the name is an own property only when something assigned one, and a
 * real field of the same name anywhere on the chain owns the storage. */
export function erasedDeclareField(lowerer: Lowerer, className: string, field: string): boolean {
  const start = lowerer.classes.get(className) ?? lowerer.flushDeferredClass(className);
  for (let info = start ?? null; info; info = info.base) {
    if (info.fields.has(field)) return false;
    if (info.erasedFields?.has(field) === true) return true;
  }
  return false;
}

/** The unasserted value a member write addresses, when its OWN stored
 * layout holds the member at the asserted type — the erased write of Node
 * (asserted-receiver.ts). The asserted view's conversion may instead build
 * a fresh width record (`%rec.width`), and a write into that temporary is
 * dropped, so a view that adds a member to a record has nothing to write
 * and the caller refuses. Only a RECORD operand converts like that: a dyn
 * value's cast is a checked, identity-preserving view
 * (`dyn-literal-identity.ts`), and the ordinary lowering already writes
 * through it. The static type decides, so the operand is lowered exactly
 * once even when it has side effects. An operand that may be `undefined`
 * or `null` is narrowed to its record first, and a nullish value throws
 * Node's TypeError for the write. */
function assertedWrite(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  fieldType: IrType,
  assertedType: IrType & { kind: "record" },
): { receiver: IrExpr | null; refuse: boolean } {
  const erased = erasedRecordOperand(lowerer, access.expression);
  if (erased === null) return { receiver: null, refuse: false };
  // An assertion that only drops `undefined` or `null` from the operand's
  // own layout converts nothing: the ordinary lowering extracts the record
  // in place.
  if (
    erased.layout.shapeId === assertedType.shapeId &&
    lowerer.mapTypeOf(lowerer.typeOf(erased.operand))?.kind !== "record"
  )
    return { receiver: null, refuse: false };
  const value = lowerErasedRecordOperand(
    lowerer,
    erased,
    nullishMutationMessage(access, access.name.text),
  );
  if (value === null) return { receiver: null, refuse: true };
  if (value.type.kind === "record") {
    const shape = lowerer.shapes.get(value.type.shapeId);
    const field = shape?.fields.find((f) => f.name === access.name.text);
    if (field)
      return typeEquals(field.type, fieldType)
        ? { receiver: value, refuse: false }
        : { receiver: null, refuse: true };
    // An index-signature record holds the property as an entry of its
    // signature (an asserted `Record<string, V>`): the write lands on the
    // value itself through the keyed store.
    if (shape?.indexValue !== undefined && !shape.tuple && typeEquals(shape.indexValue, fieldType))
      return { receiver: value, refuse: false };
    return { receiver: null, refuse: true };
  }
  // The value stayed non-record (a generic body, an aliased layout): keep
  // the assertion's conversion over the value already lowered.
  return { receiver: lowerer.coerceInto(access.expression, value, assertedType), refuse: false };
}

export function fieldTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): FieldTarget | null {
  if (lowerer.cjsLocalModuleBindingOf(access.expression)) return null;
  // `E.A` of an enum whose object is built: the member's constant.
  if (isEnumMemberRead(lowerer, access)) return null;
  // `module.exports` / `module.id`: CommonJS module surface, never a field.
  if (isCjsModuleGlobal(lowerer, access.expression)) return null;
  if (isCjsExportsIdentifier(lowerer, access.expression)) return null;
  if (lowerer.chainBlocked(access)) return null;
  if (
    access.name.text === "stackTraceLimit" &&
    lowerer.isStdlibGlobal(access.expression, "Error")
  ) {
    return {
      container: "errorStackLimit",
      obj: { kind: "numLit", value: 0, type: F64, loc: locOf(access) },
      field: "stackTraceLimit",
      fieldType: F64,
    };
  }
  // `Error.prepareStackTrace`: program state, as in Node — a program may
  // save it, replace it (typically with `void 0`) and restore it. The
  // runtime holds the value and its default function, which throws the
  // named refusal if called (native code has no V8 call-site formatter).
  if (
    access.name.text === "prepareStackTrace" &&
    lowerer.isStdlibGlobal(access.expression, "Error")
  ) {
    return {
      container: "errorPrepareStackTrace",
      obj: { kind: "numLit", value: 0, type: F64, loc: locOf(access) },
      field: "prepareStackTrace",
      fieldType: DYN,
    };
  }
  // `this.#x` in a function-local class's prototype method: the field of
  // the brand-checked receiver (checkedPrivateReceiver).
  if (
    ts.isPrivateIdentifier(access.name) &&
    access.expression.kind === ts.SyntaxKind.ThisKeyword &&
    lowerer.resolveThis()?.type.kind === "dyn"
  ) {
    const owner = localPrivateBrandClass(lowerer, access.name);
    if (owner) {
      const ownerType: IrType & { kind: "object" } = {
        kind: "object",
        className: owner.info.def.name,
      };
      return classFieldTarget(lowerer, access.expression, ownerType, access.name.text);
    }
  }
  // `value.#x = v` on a checked-dynamic value: the field of the
  // brand-checked receiver (checkedPrivateValue).
  if (ts.isPrivateIdentifier(access.name)) {
    const owner = privateNameClass(lowerer, access.name);
    const probed = owner?.fields.has(access.name.text)
      ? tryLowerExpression(lowerer, access.expression)
      : null;
    if (owner && probed && checkedDynamicValue(probed)) {
      const receiver = checkedPrivateValue(
        lowerer,
        owner,
        access,
        checkedDynamicValue(lowerer.lowerExpr(access.expression))!,
        locOf(access),
      );
      return classFieldTarget(
        lowerer,
        access.expression,
        { kind: "object", className: owner.def.name },
        access.name.text,
        receiver,
      );
    }
  }
  // A field declared by a class that extends Array, on an instance (whose
  // type maps to its array): the class object's field.
  {
    const owner = arrayClassMemberOwner(lowerer, access);
    const name = access.name.text;
    if (
      owner !== null &&
      (owner.fields.has(name) ||
        lowerer.findMethodOn(owner, `get:${name}`) ||
        lowerer.findMethodOn(owner, `set:${name}`))
    ) {
      const receiver = arrayClassReceiver(
        lowerer,
        owner,
        lowerer.lowerExpr(access.expression),
        access.expression,
        name,
        ts.isBinaryExpression(access.parent) &&
          access.parent.left === access &&
          access.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ? "set"
          : "read",
      );
      return classFieldTarget(
        lowerer,
        access.expression,
        { kind: "object", className: owner.def.name },
        access.name.text,
        receiver,
      );
    }
  }
  const stored = ts.isIdentifier(access.expression)
    ? (lowerer.peekLocal(access.expression)?.type ?? lowerer.globalOf(access.expression)?.type)
    : undefined;
  const narrowed = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  // Structural record views retain their storage layout, while a nominal
  // subclass guard proves a more specific layout of the same object.
  const receiverIr =
    stored?.kind === "record"
      ? stored
      : stored?.kind === "object" &&
          !(
            narrowed?.kind === "object" &&
            lowerer.isSubclassOf(narrowed.className, stored.className)
          )
        ? stored
        : narrowed;
  if (receiverIr?.kind === "object") {
    const target = classFieldTarget(lowerer, access.expression, receiverIr, access.name.text);
    if (target) return target;
    // Abstract properties declare no base storage. Resolve the concrete
    // instance's live field or accessor through the existing class bridge;
    // inventing a shared field offset would misread subclass layouts.
    if (abstractPropertyDeclOf(lowerer, access)) {
      return {
        container: "dynamic",
        obj: lowerer.coerceInto(access.expression, lowerer.lowerExpr(access.expression), DYN),
        field: access.name.text,
        fieldType: lowerer.irTypeOf(access),
      };
    }
    return null;
  }
  if (receiverIr?.kind === "union" && hasClassPayload(lowerer, receiverIr)) {
    return representedClassFieldTarget(
      lowerer,
      access.expression,
      access.name.text,
      lowerer.lowerExpr(access.expression),
    );
  }
  // `(p as any).k = v` on a record: `any` has no static layout, and Node
  // erases the assertion, so the write reaches the object `p` names. A
  // member the record's own layout declares is that slot (the value
  // converts into the slot's type like any other write); a member it does
  // not declare has no slot, and the statement refuses it by name
  // (anyAssertedUndeclaredWrite).
  if (!receiverIr && !readOnlyAccess(access)) {
    const erased = anyAssertedRecordOperand(lowerer, access.expression);
    const field = erased
      ? lowerer.shapes.get(erased.layout.shapeId)?.fields.find((f) => f.name === access.name.text)
      : undefined;
    if (erased && field) {
      const obj = lowerErasedRecordOperand(
        lowerer,
        erased,
        nullishMutationMessage(access, access.name.text),
      );
      if (obj?.type.kind === "record" && obj.type.shapeId === erased.layout.shapeId) {
        return {
          container: "record",
          obj,
          shapeId: obj.type.shapeId,
          field: access.name.text,
          fieldType: field.type,
        };
      }
    }
  }
  // A member the checker ADMITS on a receiver that has no static layout: a
  // write through an assertion on a checked-dynamic value (a caught binding
  // — `(error as { headers?: Headers }).headers = undefined`). Node erases
  // the assertion, so the write lands on the runtime object as an own
  // property; the checked-dynamic keyed write sets exactly that, and the
  // class-typed value converts at the write like every other dyn→static edge.
  if (receiverIr?.kind === "dyn" && !readOnlyAccess(access)) {
    // The assertion itself may be unrepresentable (a class member on a
    // structural view); it is erased at runtime, so address the operand.
    const writeOperand = assertionOperandOf(access.expression);
    const admitted = lowerer.mapTypeOf(lowerer.typeOf(access));
    if (writeOperand && admitted && admitted.kind !== "void")
      return {
        container: "dynamic",
        obj: lowerer.coerceToExpected(lowerer.lowerExpr(writeOperand), DYN),
        field: access.name.text,
        fieldType: admitted,
      };
  }
  // A member the checker ADMITS but the stored layout cannot hold. The
  // constraint of a type parameter declares it (a generic options bag read
  // through an `"sessionId" in options` guard, or `options?.apiKey` with the
  // guarded spelling), and so does a cast that intersects the member onto a
  // record (`options as Omit<T, "k"> & ProviderRequestOptions<M>`), while the
  // record the value was STORED as has no such slot: the call site omitted the
  // optional member, the instantiation is a union of option shapes, or the cast
  // added a member its source layout never declared. Node reads the property
  // off the object it actually has — undefined when the object lacks it, the
  // value when the value kept one — so the read is the checked-dynamic keyed
  // read of the stored value, entering the static code at the type the checker
  // gave the read (a failed conversion throws; it never diverges).
  //
  // Inside a `?.` chain this lowering runs on the re-dispatch, with the
  // receiver node bound to the chain's present (non-nullish) arm, so the
  // stored value is already the record and the chain supplies the guard.
  if ((!access.questionDotToken || lowerer.chainHandled.has(access)) && readOnlyAccess(access)) {
    const storedIr = stored ?? narrowed;
    const present = storedIr?.kind === "union" ? lowerer.stripUndefinedArm(storedIr) : storedIr;
    const arms =
      present?.kind === "union"
        ? (lowerer.unions.get(present.unionId)?.arms ?? [present])
        : present
          ? [present]
          : [];
    // Every arm is a plain record layout with no slot for the member.
    const layoutMissing =
      arms.length > 0 &&
      arms.every((arm) => {
        if (arm.kind !== "record") return false;
        const shape = lowerer.shapes.get(arm.shapeId);
        return (
          shape !== undefined &&
          !shape.tuple &&
          !shape.indexValue &&
          !shape.fields.some((f) => f.name === access.name.text)
        );
      });
    const admitted = lowerer.mapTypeOf(lowerer.typeOf(access));
    const checkerHolds =
      typeParameterReceiver(lowerer.typeOf(access.expression)) ||
      narrowed === null ||
      (narrowed.kind === "record" &&
        (lowerer.shapes.get(narrowed.shapeId)?.fields.some((f) => f.name === access.name.text) ??
          false));
    if (layoutMissing && checkerHolds && admitted && admitted.kind !== "void") {
      let obj = lowerer.lowerExpr(access.expression);
      if (obj.type.kind === "union" && lowerer.armTag(obj.type.unionId, UNDEFINED_T) >= 0) {
        const presentType = lowerer.stripUndefinedArm(obj.type);
        obj =
          presentType.kind === "record"
            ? (lowerer.runtimeOptionalPropertyReceiver(
                access.expression,
                obj,
                presentType,
                access.name.text,
              ) ?? obj)
            : lowerer.maybeNarrow(obj, access.expression);
      }
      if (!lowerer.dynConvertible(obj.type)) return null;
      return {
        container: "dynamic",
        obj: lowerer.coerceToExpected(obj, DYN),
        field: access.name.text,
        fieldType: admitted,
      };
    }
  }
  if (receiverIr?.kind === "record") {
    const shape = lowerer.shapes.get(receiverIr.shapeId);
    const fieldType = shape?.fields.find((f) => f.name === access.name.text)?.type;
    if (fieldType) {
      const write = readOnlyAccess(access)
        ? null
        : assertedWrite(lowerer, access, fieldType, receiverIr);
      let obj = write?.receiver ?? lowerer.lowerExpr(access.expression);
      const nominal = representedClassFieldTarget(
        lowerer,
        access.expression,
        access.name.text,
        obj,
      );
      if (nominal) return nominal;
      // A checker-record receiver whose VALUE stayed dyn (the erased
      // all-unknown-fields cast — `(err as { code?: unknown }).code`):
      // decline, and the dyn keyed-read fallback answers.
      if (obj.type.kind === "union" && lowerer.armTag(obj.type.unionId, UNDEFINED_T) >= 0) {
        // A nested property read such as `rows[i].value` or
        // `table[k].value`: the outer read can miss. Validate the record
        // arm before fieldGet/recordGet so a missing outer value raises
        // Node's TypeError rather than reaching the backend with a union
        // receiver.
        const present = lowerer.stripUndefinedArm(obj.type);
        const parent = access.parent;
        const written =
          parent !== undefined &&
          ts.isBinaryExpression(parent) &&
          parent.left === access &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        const helper =
          present.kind === "record"
            ? lowerer.narrowedArmHelper(obj.type.unionId, present, locOf(access.expression))
            : null;
        obj =
          (present.kind === "record"
            ? lowerer.runtimeOptionalPropertyReceiver(
                access.expression,
                obj,
                present,
                access.name.text,
                written ? "set" : "read",
              )
            : null) ??
          (helper
            ? lowerer.checkedNarrowCall(helper, obj, present, locOf(access.expression))
            : lowerer.maybeNarrow(obj, access.expression));
      }
      if (obj.type.kind !== "record") return null;
      const actualShape = lowerer.shapes.get(obj.type.shapeId);
      const actualField = actualShape?.fields.find((f) => f.name === access.name.text);
      // The value's stored layout is an index-signature record that does not
      // declare the field (an asserted `Record<string, V>` whose declared
      // type names the key): the property is an entry of the signature, so
      // the read and write are the keyed ones the bracket spelling takes.
      if (
        actualField === undefined &&
        actualShape?.indexValue !== undefined &&
        !actualShape.tuple
      ) {
        return {
          container: "recordOvf",
          obj,
          shapeId: obj.type.shapeId,
          field: access.name.text,
          fieldType: actualShape.indexValue,
        };
      }
      // A write through a type assertion that the value's own layout cannot
      // host would land on the assertion's converted copy (`%rec.width.<id>`)
      // and be dropped. Node erases the assertion and mutates the object the
      // operand names, so refuse rather than diverge silently.
      if (write?.refuse === true) {
        lowerer.unsupported(
          "SC1090",
          access,
          `writing '${access.name.text}' through a type assertion to a member the value's own layout does not hold (the write would land on a converted copy; declare the member on the value's type)`,
        );
      }
      return {
        container: "record",
        obj,
        shapeId: obj.type.shapeId,
        field: access.name.text,
        fieldType: actualField?.type ?? fieldType,
      };
    }
    // A RECORD accessor property: either slot present makes the name an
    // accessor target (get/set share the property namespace — tsc
    // rejects mixing an accessor with a data property, so the halves
    // agree). Reads dispatch the %get: closure, writes the %set: one.
    {
      const getSlot = shape?.fields.find((f) => f.name === `%get:${access.name.text}`)?.type;
      const setSlot = shape?.fields.find((f) => f.name === `%set:${access.name.text}`)?.type;
      if (getSlot?.kind === "func" || setSlot?.kind === "func") {
        const obj = lowerer.lowerExpr(access.expression);
        if (obj.type.kind !== "record") return null; // dyn-valued receiver: the keyed fallback answers
        const getType = getSlot?.kind === "func" ? getSlot : undefined;
        const setType = setSlot?.kind === "func" ? setSlot : undefined;
        return {
          container: "recordAccessor",
          obj,
          shapeId: receiverIr.shapeId,
          field: access.name.text,
          fieldType: getType ? getType.ret : setType!.params[0]!,
          ...(getType ? { getType } : {}),
          ...(setType ? { setType } : {}),
        };
      }
    }
    // Dot access to an UNDECLARED key of an index-signature shape: tsc
    // types it through the signature — the access resolves to NO property
    // symbol (mapped types like Record<string, T>) or to the signature's
    // own `__index` symbol (interface-declared signatures). A real member
    // symbol means a lib member like `toString` — not an index access;
    // those keep their fences below. It IS the bracket access in dot
    // spelling — the same overflow path.
    const nameSym = lowerer.checker.getSymbolAtLocation(access.name);
    if (shape?.indexValue && !shape.tuple) {
      // A member the shape CANONICALIZATION dropped into the overflow
      // (the header family: @types declares `host?: string` on
      // IncomingHttpHeaders while the canonical shape is a pure index
      // record) is the bracket access in dot spelling too: a PROPERTY
      // declaration whose own type fits within the index value. METHOD
      // members (`toString` — the lib's inherited surface) keep their
      // fences: JS finds the prototype function, never an overflow miss.
      const canonicalized = (): boolean => {
        if (!nameSym) return false;
        const nameDecls = nameSym.declarations;
        if (!nameDecls.length) return false;
        if (!nameDecls.every((d) => ts.isPropertySignature(d))) return false;
        const declared = lowerer.mapTypeOf(lowerer.typeOf(access));
        if (!declared) return false;
        const iv = shape.indexValue!;
        if (typeEquals(declared, iv)) return true;
        if (iv.kind !== "union") return false;
        const ivArms = lowerer.unions.get(iv.unionId)?.arms;
        if (!ivArms) return false;
        const declaredArms =
          declared.kind === "union"
            ? (lowerer.unions.get(declared.unionId)?.arms ?? [declared])
            : [declared];
        return declaredArms.every((a) => ivArms.some((b) => typeEquals(a, b)));
      };
      if (!nameSym || ts.symbolName(nameSym) === ts.InternalSymbolName.Index || canonicalized()) {
        let obj = lowerer.lowerExpr(access.expression);
        if (obj.type.kind === "union" && lowerer.armTag(obj.type.unionId, UNDEFINED_T) >= 0) {
          const present = lowerer.stripUndefinedArm(obj.type);
          obj =
            present.kind === "record"
              ? (lowerer.runtimeOptionalPropertyReceiver(
                  access.expression,
                  obj,
                  present,
                  access.name.text,
                ) ?? obj)
              : lowerer.maybeNarrow(obj, access.expression);
        }
        if (obj.type.kind !== "record") return null;
        const actualShape = lowerer.shapes.get(obj.type.shapeId);
        if (!actualShape?.indexValue) return null;
        return {
          container: "recordOvf",
          obj,
          shapeId: obj.type.shapeId,
          field: access.name.text,
          fieldType: actualShape.indexValue,
        };
      }
    }
    return null;
  }
  // A member of a typed CALLABLE: the closure's own-property table
  // (callable-properties.ts). The receiver lowered as a closure, so its
  // members are the function object's own data properties, read through the
  // identity-preserving box with the declared member type checked back.
  if (receiverIr?.kind === "func") {
    const callable = callableMemberFieldTarget(lowerer, access, receiverIr);
    if (callable) return callable;
  }
  return null;
}

/** The read expression for a field target (fieldGet / recordGet /
 * getter call). `blame` locates the rejection of a setter-only read —
 * tsc-clean (the property types as the setter's param), but Node yields
 * undefined, which these property types cannot represent. */
export function fieldGetExpr(
  lowerer: Lowerer,
  target: FieldTarget,
  loc: SrcLoc,
  blame: ts.Node,
): IrExpr {
  // A member read through an unassigned deferred-init field throws Node's
  // member-read TypeError instead of the generic checked extraction.
  if (
    target.container === "class" &&
    ts.isPropertyAccessExpression(blame) &&
    target.obj.type.kind === "object" &&
    lowerer.deferredFieldSlot(target.obj) !== null
  ) {
    const checked = lowerer.runtimeOptionalPropertyReceiver(
      blame.expression,
      target.obj,
      target.obj.type,
      target.field,
    );
    if (checked) target = { ...target, obj: checked };
  }
  if (target.container === "recordKeyed") return keyedFieldRead(lowerer, target, loc);
  if (target.container === "dynamic")
    return lowerer.coerceInto(
      blame,
      {
        kind: "dynKeyGet",
        value: target.obj,
        key: { kind: "strLit", value: target.field, type: STRING, loc },
        type: DYN,
        loc,
      },
      target.fieldType,
    );
  if (
    target.container === "class" &&
    (target.field === "message" || target.field === "name") &&
    (target.className === "%Error" || lowerer.isSubclassOf(target.className, "%Error"))
  )
    return errorPropertyRead(lowerer, target.obj, target.field);
  if (target.container === "errorStackLimit") {
    return { kind: "libCall", fn: "error.stackLimitGet", args: [], type: F64, loc };
  }
  if (target.container === "errorPrepareStackTrace") {
    return { kind: "libCall", fn: "error.prepareStackTraceGet", args: [], type: DYN, loc };
  }
  if (target.container === "errorCause") {
    return { kind: "libCall", fn: "error.cause", args: [target.obj], type: DYN, loc };
  }
  // A record-shaped CHECKER target whose receiver VALUE lives in the checked-dynamic tree
  // (a JS file-scope object-literal global): the checked-dynamic keyed
  // read — dynKeyGet (a missing key answers the dyn undefined, exactly
  // JS); consumers validate (dynCheck) where a static type is required.
  if (
    (target.container === "record" || target.container === "recordOvf") &&
    target.obj.type.kind === "dyn"
  ) {
    return {
      kind: "dynKeyGet",
      key: { kind: "strLit", value: target.field, type: STRING, loc },
      value: target.obj,
      type: DYN,
      loc,
    };
  }
  if (target.container === "staticAccessor") {
    const info = lowerer.classes.get(target.className);
    const read = info ? staticAccessorRead(lowerer, info, target.field, blame, loc) : null;
    if (!read) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `reading the static accessor '${target.field}' of '${target.className}'`,
      );
    }
    return read;
  }
  if (target.container === "unionMember") {
    const receiverNode =
      ts.isPropertyAccessExpression(blame) || ts.isElementAccessExpression(blame)
        ? blame.expression
        : undefined;
    if (receiverNode === undefined) {
      lowerer.unsupported("SC1090", blame, `reading the union member '${target.field}'`);
    }
    const recvType = target.obj.type;
    const recv = lowerer.declareHiddenLocal("%unionMember", recvType);
    const recvRef = (): IrExpr => varRef(recv.id, recvType, loc);
    let result: IrExpr | null = null;
    for (const arm of target.arms) {
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: target.unionId,
        tag: arm.tag,
        value: recvRef(),
        type: arm.type,
        loc,
      };
      const armTarget = classFieldTarget(lowerer, receiverNode, arm.type, target.field, narrowed);
      if (!armTarget) {
        lowerer.unsupported("SC1090", blame, `reading the union member '${target.field}'`);
      }
      const read = lowerer.coerceInto(
        blame,
        fieldGetExpr(lowerer, armTarget, loc, blame),
        target.fieldType,
      );
      result =
        result === null
          ? read
          : {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: target.unionId,
                tag: arm.tag,
                value: recvRef(),
                negated: false,
                type: BOOL,
                loc,
              },
              then: read,
              else_: result,
              type: target.fieldType,
              loc,
            };
    }
    if (result === null) lowerer.unsupported("SC1090", blame, `reading '${target.field}'`);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: recv.id, init: target.obj, loc }],
      result,
      type: target.fieldType,
      loc,
    };
  }
  if (target.container === "accessor") {
    const getF = lowerer.findMethodOn(
      lowerer.classes.get(target.className) ?? null,
      `get:${target.field}`,
    );
    if (!getF) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `reading a property that has only a setter ('${target.field}' — Node would yield undefined)`,
      );
    }
    checkRefusedMemberUse(lowerer, getF.declarer, `get:${target.field}`, blame);
    // A name the program reflects on some class prototype: the shared
    // prototype view may hold a replaced getter (Object.defineProperty on
    // the prototype), so read through it with the instance as the receiver.
    if (
      !target.field.startsWith("#") &&
      lowerer.prototypeMethodAccesses.has(target.field) &&
      prototypeViewable(getF.declarer)
    ) {
      // The read names the receiver up to four times; an effectful
      // expression (`make().x`) runs once, into a hidden local.
      const receiverValue = lowerer.coerceToExpected(target.obj, DYN);
      const stable =
        isSafeToRepeat(receiverValue) || lowerer.fnStack.length === 0
          ? null
          : lowerer.declareHiddenLocal("%prototypeReceiver", DYN);
      const receiver = (): IrExpr =>
        stable === null ? receiverValue : varRef(stable.id, DYN, loc);
      // Node's [[Get]] starts at the receiver: the receiver's own class's
      // prototype may replace what the class that declares the getter put
      // there, and a base-class parameter can hold any subclass instance.
      const view = receiverPrototypeView(
        lowerer,
        lowerer.classes.get(target.className) ?? null,
        getF.declarer,
        receiver(),
        loc,
      );
      if (view && view.start.prototypeReflectionRefusal === undefined) {
        const prototype = view.prototype;
        // [[Get]] starts at the receiver: an own property the program wrote
        // shadows the prototype's, whatever the definition put there.
        const key: IrExpr = { kind: "strLit", value: target.field, type: STRING, loc };
        const read: IrExpr = {
          kind: "ternary",
          cond: {
            kind: "libCall",
            fn: "dyn.hasOwn",
            args: [receiver(), key],
            type: BOOL,
            loc,
          },
          then: {
            kind: "dynKeyGet",
            value: receiver(),
            key,
            type: DYN,
            loc,
          },
          else_: {
            kind: "libCall",
            fn: "dyn.reflectGet",
            args: [prototype, lowerer.coerceToExpected(key, DYN), receiver()],
            type: DYN,
            loc,
          },
          type: DYN,
          loc,
        };
        const result = lowerer.coerceToExpected(read, getF.sig.ret);
        if (stable === null) return result;
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: stable.id, init: receiverValue, loc }],
          result,
          type: result.type,
          loc,
        };
      }
    }
    // Node's [[Get]] starts at the receiver too: an own property the
    // program defined on the instance (Object.defineProperty and friends)
    // answers the read before the class's getter, whose result it replaces.
    if (
      !target.field.startsWith("#") &&
      !isJsSourceFile(ts.getSourceFileOfNode(blame)) &&
      lowerer.instanceDefinesAccessor(target.field) &&
      lowerer.dynConvertible(target.obj.type) &&
      lowerer.dynConvertible(getF.sig.ret)
    ) {
      const receiver = lowerer.declareHiddenLocal("%instanceReadReceiver", target.obj.type);
      const receiverRef = (): IrExpr => varRef(receiver.id, receiver.type, loc);
      const key: IrExpr = { kind: "strLit", value: target.field, type: STRING, loc };
      const dynReceiver = (): IrExpr => lowerer.coerceToExpected(receiverRef(), DYN);
      const read: IrExpr = {
        kind: "ternary",
        cond: {
          kind: "libCall",
          fn: "dyn.hasOwn",
          args: [dynReceiver(), key],
          type: BOOL,
          loc,
        },
        then: lowerer.coerceToExpected(
          { kind: "dynKeyGet", value: dynReceiver(), key, type: DYN, loc },
          getF.sig.ret,
        ),
        else_: lowerer.accessorCall(
          target.className,
          `get:${target.field}`,
          receiverRef(),
          [],
          getF.sig.ret,
          loc,
        ),
        type: getF.sig.ret,
        loc,
      };
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: receiver.id, init: target.obj, loc }],
        result: read,
        type: read.type,
        loc,
      };
    }
    if (
      !target.field.startsWith("#") &&
      isJsSourceFile(ts.getSourceFileOfNode(blame)) &&
      lowerer.dynConvertible(getF.sig.ret)
    ) {
      const value: IrExpr = {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(target.obj, DYN),
        key: { kind: "strLit", value: target.field, type: STRING, loc },
        type: DYN,
        loc,
      };
      return lowerer.coerceToExpected(value, getF.sig.ret);
    }
    return lowerer.accessorCall(
      target.className,
      `get:${target.field}`,
      target.obj,
      [],
      getF.sig.ret,
      loc,
    );
  }
  // Record accessor properties: the read IS a call of the %get: closure
  // — once per read, side effects and all (JS's evaluation). The
  // setter-only read keeps the class-path fence: the property types as
  // the setter's param where Node yields undefined.
  if (target.container === "recordAccessor") {
    if (!target.getType) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `reading a property that has only a setter ('${target.field}' — Node would yield undefined)`,
      );
    }
    const closure: IrExpr = {
      kind: "recordGet",
      obj: target.obj,
      shapeId: target.shapeId,
      field: `%get:${target.field}`,
      type: target.getType,
      loc,
    };
    return { kind: "callValue", callee: closure, args: [], type: target.getType.ret, loc };
  }
  // Overflow dot reads: exactly the bracket read with a literal key —
  // recordKeyGet, overflowOnly (the name declares no field by
  // construction), typed as the index value armed with undefined
  // (mirroring lowerRecordKeyRead).
  if (target.container === "recordOvf") {
    // A dot read through a value HELD from process.env (`const env =
    // process.env; env.X`): the hold aliases the live table, so the read is
    // the same getenv the direct spelling lowers to.
    if (ts.isPropertyAccessExpression(blame)) {
      const live = heldEnvValueType(lowerer, blame.expression);
      if (live !== null) {
        return {
          kind: "libCall",
          fn: "process.envGet",
          args: [{ kind: "strLit", value: target.field, type: STRING, loc }],
          type: live,
          loc,
        };
      }
    }
    let obj = target.obj;
    if (obj.type.kind === "union" && ts.isPropertyAccessExpression(blame)) {
      const present = lowerer.stripUndefinedArm(obj.type);
      if (present.kind === "record") {
        obj =
          lowerer.runtimeOptionalPropertyReceiver(blame.expression, obj, present, target.field) ??
          obj;
      }
    }
    if (obj.type.kind !== "record") {
      lowerer.unsupported(
        "SC1090",
        blame,
        `reading '${target.field}' on a non-record receiver (narrow first)`,
      );
    }
    const shape = lowerer.shapes.get(obj.type.shapeId);
    if (!shape?.indexValue)
      lowerer.unsupported(
        "SC1090",
        blame,
        `reading '${target.field}' on a record without an index signature`,
      );
    let t: IrType = shape.indexValue;
    if (t.kind !== "dyn") {
      const armed = lowerer.withUndefinedArmOf(t);
      if (!armed) lowerer.badType(blame, lowerer.typeOf(blame));
      t = armed;
    }
    return {
      kind: "recordKeyGet",
      obj,
      shapeId: obj.type.shapeId,
      key: { kind: "strLit", value: target.field, type: STRING, loc },
      overflowOnly: true,
      type: t,
      loc,
    };
  }
  if (target.container === "class") {
    const read: IrExpr = {
      kind: "fieldGet",
      obj: target.obj,
      className: target.className,
      field: target.field,
      type: target.fieldType,
      loc,
    };
    /* An own field of a JavaScript class family that keeps no fixed layout
     * can lose its property through an untyped delete. A statically typed
     * read then answers the prototype value or undefined, as Node's [[Get]]
     * does, not the stale slot; the read type admits undefined. A bag that
     * does not exist yet has lost no entry, so the slot answers. */
    const trackedInfo =
      target.field.startsWith("#") || target.field.startsWith("%")
        ? undefined
        : lowerer.classes.get(target.className);
    const widened =
      trackedInfo !== undefined && trackedInfo.deferredInitFields?.has(target.field) !== true
        ? target.fieldType.kind === "dyn"
          ? DYN
          : lowerer.withUndefinedArmOf(target.fieldType)
        : null;
    const trackedRead =
      widened !== null &&
      (widened.kind === "dyn" ||
        (widened.kind === "union" && lowerer.armTag(widened.unionId, UNDEFINED_T) >= 0)) &&
      lowerer.ownFieldBagReadable(trackedInfo!);
    if (trackedRead) {
      const readType = widened!;
      const coerce = (value: IrExpr): IrExpr =>
        readType.kind === "dyn" ? value : lowerer.coerceToExpected(value, readType);
      const stable =
        isSafeToRepeat(target.obj) || lowerer.fnStack.length === 0
          ? null
          : lowerer.declareHiddenLocal("%trackedReceiver", target.obj.type);
      const receiver = (): IrExpr =>
        stable === null ? target.obj : varRef(stable.id, target.obj.type, loc);
      const key: IrExpr = { kind: "strLit", value: target.field, type: STRING, loc };
      const bag: IrExpr = {
        kind: "fieldGet",
        obj: receiver(),
        className: target.className,
        field: DYN_CLASS_PROPERTIES,
        type: DYN,
        loc,
      };
      const view =
        trackedInfo!.decl != null && prototypeViewable(trackedInfo!)
          ? receiverPrototypeView(
              lowerer,
              trackedInfo!,
              trackedInfo!,
              lowerer.coerceToExpected(receiver(), DYN),
              loc,
            )
          : null;
      const absentUndefined: IrExpr =
        readType.kind === "union"
          ? {
              kind: "unionWrap",
              unionId: readType.unionId,
              tag: lowerer.armTag(readType.unionId, UNDEFINED_T),
              value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
              type: readType,
              loc,
            }
          : dynUndefinedExpr(loc);
      const absent: IrExpr =
        view !== null && view.start.prototypeReflectionRefusal === undefined
          ? coerce({
              kind: "libCall",
              fn: "dyn.reflectGet",
              args: [
                view.prototype,
                lowerer.coerceToExpected(key, DYN),
                lowerer.coerceToExpected(receiver(), DYN),
              ],
              type: DYN,
              loc,
            })
          : absentUndefined;
      const slot = (): IrExpr =>
        coerce({
          kind: "fieldGet",
          obj: receiver(),
          className: target.className,
          field: target.field,
          type: target.fieldType,
          loc,
        });
      const tracked: IrExpr = {
        kind: "ternary",
        cond: { kind: "dynTest", test: "undefined", value: bag, type: BOOL, loc },
        then: slot(),
        else_: {
          kind: "ternary",
          cond: {
            kind: "libCall",
            fn: "dyn.hasOwn",
            args: [bag, key],
            type: BOOL,
            loc,
          },
          then: slot(),
          else_: absent,
          type: readType,
          loc,
        },
        type: readType,
        loc,
      };
      lowerer.bagCheckedFieldReads.add(blame);
      if (stable === null) return tracked;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: stable.id, init: target.obj, loc }],
        result: tracked,
        type: readType,
        loc,
      };
    }
    // DEFERRED-INIT fields (`stream!: T` assigned past the constructor's
    // top level — ClassInfo.deferredInitFields): the SLOT is the
    // undefined-armed union; the read CHECKED-extracts the declared type
    // — a genuinely unassigned read throws the catchable TypeError
    // where Node reads an undefined the declared type cannot hold.
    if (
      lowerer.classes.get(target.className)?.deferredInitFields?.has(target.field) === true &&
      target.fieldType.kind === "union"
    ) {
      const inner = lowerer.stripUndefinedArm(target.fieldType);
      // Reference arms over a stable receiver check inline: the present
      // arm is a plain projection of the slot, so ordinary reads keep their
      // borrowed form and only an unassigned slot reaches the throw.
      const unionId = target.fieldType.unionId;
      const presentTag = lowerer.armTag(unionId, inner);
      const undefTag = lowerer.armTag(unionId, UNDEFINED_T);
      if (
        inner.kind === "object" &&
        presentTag >= 0 &&
        undefTag >= 0 &&
        lowerer.unions.get(unionId)?.arms.length === 2 &&
        isSafeToRepeat(read)
      ) {
        return {
          kind: "ternary",
          cond: {
            kind: "unionIsTag",
            unionId,
            tag: undefTag,
            negated: false,
            value: read,
            type: BOOL,
            loc,
          },
          then: nodeThrowExpr(1, "", DEFERRED_READ_MESSAGE, inner, loc),
          else_: { kind: "unionNarrow", unionId, tag: presentTag, value: read, type: inner, loc },
          type: inner,
          loc,
        };
      }
      // A field declared with a union type reads as that union: the
      // unassigned arm traps like the checked extraction of a single arm.
      if (inner.kind === "union" && undefTag >= 0) {
        const retag = lowerer.unionRetagHelper(unionId, inner.unionId, loc, new Set([undefTag]));
        if (retag) {
          lowerer.coercions.deferredRetags.add(retag);
          return { kind: "call", callee: retag, args: [read], type: inner, loc };
        }
      }
      const helper = lowerer.deferredReadHelper(target.fieldType.unionId, inner, loc);
      if (helper) return { kind: "call", callee: helper, args: [read], type: inner, loc };
    }
    return read;
  }
  // A field some partial record assertion leaves unwritten (a partial
  // record view, partial-assertions.ts): a read of an absent field throws
  // the catchable TypeError instead of reading a slot the view lacks.
  if (partialAssertionFields(lowerer, target.shapeId).has(target.field)) {
    const obj = target.obj;
    if (isSafeToRepeat(obj))
      return partialFieldRead(lowerer, obj, target.shapeId, target.field, target.fieldType, loc)!;
    const stable = lowerer.declareHiddenLocal("%partialRecv", obj.type);
    const ref = varRef(stable.id, obj.type, loc);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: stable.id, init: obj, loc }],
      result: partialFieldRead(lowerer, ref, target.shapeId, target.field, target.fieldType, loc)!,
      type: target.fieldType,
      loc,
    };
  }
  return {
    kind: "recordGet",
    obj: target.obj,
    shapeId: target.shapeId,
    field: target.field,
    type: target.fieldType,
    loc,
  };
}

/** The five underscore methods Node's stream machinery reads as ordinary
 * instance properties when it calls them. */
const STREAM_HOOK_NAMES: ReadonlySet<string> = new Set([
  "_flush",
  "_final",
  "_transform",
  "_write",
  "_writev",
]);

/** A read of one of the five hooks on a stream-rooted class instance: the
 * instance's own hook (assigned, defined, or a constructor option) when it
 * has one, else the class's prototype method (or undefined). Node's
 * machinery reads the instance property at call time; answering from the
 * same stream state keeps the read and the call in agreement. Null off the
 * stream hierarchy, for a name the class stores as a field or accessor, and
 * for every other member. */
function lowerStreamHookRead(lowerer: Lowerer, expr: ts.PropertyAccessExpression): IrExpr | null {
  if (expr.questionDotToken) return null;
  const name = expr.name.text;
  if (!STREAM_HOOK_NAMES.has(name)) return null;
  const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (recvT?.kind !== "object") return null;
  const info = lowerer.classes.get(recvT.className);
  if (!info || streamSidesOf(lowerer, info) === null) return null;
  if (info.fields.has(name) || lowerer.findMethodOn(info, `get:${name}`)) return null;
  const loc = locOf(expr);
  const recv = lowerer.lowerExpr(expr.expression);
  if (info.def.runtime) {
    // A plain constructor stream holds a defined or assigned hook in its
    // stream state; there is no compiler prototype value to fall back to
    // here, and no own hook answers undefined.
    return {
      kind: "libCall",
      fn: "stream.hookGetOr",
      args: [recv, strLit(name, loc), lowerer.coerceToExpected(dynUndefinedExpr(loc), DYN)],
      type: DYN,
      loc,
    };
  }
  const method = lowerer.findMethodOn(info, name);
  if (method === null)
    return {
      kind: "libCall",
      fn: "stream.hookGetOr",
      args: [recv, strLit(name, loc), lowerer.coerceToExpected(dynUndefinedExpr(loc), DYN)],
      type: DYN,
      loc,
    };
  /* The prototype fallback lowers the receiver a second time: only a
   * repeatable receiver keeps one evaluation, Node's. */
  if (!isSafeToRepeat(recv)) return null;
  const methodValue = lowerClassMethodValue(lowerer, expr, info);
  if (methodValue === null) return null;
  /* Read the own hook only when the instance has one; the prototype value
   * is evaluated just when it does not, as Node's read of the property
   * does. */
  return {
    kind: "ternary",
    cond: {
      kind: "libCall",
      fn: "stream.hookHas",
      args: [recv, strLit(name, loc)],
      type: BOOL,
      loc,
    },
    then: {
      kind: "libCall",
      fn: "stream.hookGetOr",
      args: [recv, strLit(name, loc), lowerer.coerceToExpected(dynUndefinedExpr(loc), DYN)],
      type: DYN,
      loc,
    },
    else_: methodValue,
    type: DYN,
    loc,
  };
}

/** Stream-rooted receivers' property surface (readableEnded, destroyed,
 * ...): the receiver's mapped class dispatches into lower-stream.ts.
 * Null off the stream hierarchy or for names the spoke does not own. */
function lowerStreamObjectProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) return null;
  const valueStream = lowerValueStreamProperty(lowerer, expr);
  if (valueStream) return valueStream;
  const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (recvT?.kind !== "object") return null;
  const info = lowerer.classes.get(recvT.className);
  if (!info || streamSidesOf(lowerer, info) === null) return null;
  if (expr.name.text === "bytesWritten" && isZlibStreamMember(lowerer, expr)) {
    return lowerZlibStreamBytesWritten(lowerer, expr);
  }
  if (isFsStreamMember(lowerer, expr)) {
    const member = lowerFsStreamProperty(lowerer, expr);
    if (member) return member;
  }
  return lowerStreamProperty(lowerer, expr, info);
}

/** The error constructors among GLOBAL_CONSTRUCTOR_VALUES. Their statics
 * (`Error.stackTraceLimit`, `Error.captureStackTrace`) keep their own
 * lowerings, so fenceBuiltinConstructorStaticRead leaves them alone. */
const ERROR_CONSTRUCTOR_VALUES: ReadonlySet<string> = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
]);

/** The builtin constructors JavaScript sources read as real function
 * values rather than identity tokens: the runtime interns one function per
 * constructor, and dynamic values answer `.constructor` with the same one,
 * so `o.constructor === Object` and `err.constructor === TypeError` are
 * exact identity tests, and `err.constructor.name` is the constructor's
 * name. SharedArrayBuffer, DataView, BigInt64Array, BigUint64Array, Proxy
 * and WeakRef have values with Node's name, length and instanceof answers;
 * calling one throws Node's TypeError, and constructing through the value
 * is fenced, except WeakRef, which builds the reference it builds directly. */
const GLOBAL_CONSTRUCTOR_VALUES: ReadonlySet<string> = new Set([
  "Object",
  "Function",
  "Date",
  "RegExp",
  "Map",
  "Set",
  "Promise",
  "WeakMap",
  "WeakSet",
  "FinalizationRegistry",
  "WeakRef",
  "SharedArrayBuffer",
  "DataView",
  "BigInt64Array",
  "BigUint64Array",
  "Proxy",
  ...ERROR_CONSTRUCTOR_VALUES,
  // The DOM classes the runtime interns a constructor value for (the event
  // and abort units register them): a program reads `Event` as a value for
  // identity (`x.constructor === Event`), `.name`, or storage, and the
  // interned value is what the runtime's own `constructor` reads answer.
  "Event",
  "CustomEvent",
  "EventTarget",
  "AbortController",
  "DOMException",
  "MessageChannel",
  "URLPattern",
]);

/** The builtin global functions JavaScript sources read as interned
 * function values (the `cond ? setImmediate : process.nextTick` feature
 * probe of bcryptjs and async libraries, and the known globals Node's test
 * harness collects): typeof answers "function", identity holds across
 * spellings, and calls run what the direct calls run. */
const GLOBAL_FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "atob",
  "btoa",
  "structuredClone",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "clearImmediate",
  "queueMicrotask",
]);

/** The builtin global function values a TypeScript source reads too: the
 * timer functions and the base64 helpers are one interned runtime function
 * per name, the same function the module member reads, so identity holds
 * across the spellings in TypeScript (`timers.setImmediate ===
 * globalThis.setImmediate`). */
const TS_GLOBAL_FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "atob",
  "btoa",
  "structuredClone",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "clearImmediate",
  "queueMicrotask",
]);

/** A builtin function value: one interned runtime function per name. */
export function builtinFunctionValue(name: string, loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: "dyn.builtinFunction",
    args: [{ kind: "strLit", value: name, type: STRING, loc }],
    type: DYN,
    loc,
  };
}

/** The value a source reads for the stdlib global `canonical` (builtin
 * constructors in both languages, builtin functions in JavaScript), or
 * null when no lowering has a value for it (JavaScript reads answer by
 * node-value-reads.ts; TypeScript reads are fenced). */
export function builtinGlobalValue(canonical: string, loc: SrcLoc, js = false): IrExpr | null {
  if (GLOBAL_FUNCTION_VALUES.has(canonical) && (js || TS_GLOBAL_FUNCTION_VALUES.has(canonical)))
    return builtinFunctionValue(canonical, loc);
  if (js && canonical === "Buffer")
    return { kind: "libCall", fn: "buffer.constructor", args: [], type: DYN, loc };
  if (GLOBAL_CONSTRUCTOR_VALUES.has(canonical)) {
    return {
      kind: "libCall",
      fn: "dyn.globalConstructor",
      args: [{ kind: "strLit", value: canonical, type: STRING, loc }],
      type: DYN,
      loc,
    };
  }
  return null;
}

/** The members the interned builtin function values model (the runtime
 * answers each one as Node does); any other member read through them would
 * answer undefined, so it keeps its static lowering or its fence. */
const BUILTIN_VALUE_MEMBERS: ReadonlySet<string> = new Set(["name", "length", "constructor"]);

/** The Object statics whose answers for an interned builtin function value
 * match Node's (identity, the empty enumerable own-key lists, and
 * extensibility: freezing, sealing and preventExtensions are fenced, so the
 * values stay extensible). */
const BUILTIN_VALUE_REFLECTION: ReadonlySet<string> = new Set([
  "is",
  "keys",
  "values",
  "entries",
  "isExtensible",
  "isFrozen",
  "isSealed",
  // The runtime answers a function value's prototype edge (Function.prototype),
  // which is what reflect-metadata's target checks need.
  "getPrototypeOf",
]);

/** The value `builtinGlobalValue` gives the stdlib global `expr` read at its
 * use site: null when the use reads the global's members (they keep their
 * lowerings and fences), and SC2020 when it is the target of reflection or
 * redefinition (`Object.hasOwn(Object, "hasOwn")`,
 * `Object.defineProperty(Promise, ...)`, `hasOwnProperty.call(Map, ...)`),
 * which would observe or change members the interned value does not
 * model — except an own-key query whose answer the value does model
 * (faithfulOwnKeyQuery). */
/** The interned values whose own properties the runtime models exactly as
 * Node's constructor has them: Proxy is the one builtin constructor with no
 * `prototype` own property, and the runtime's Proxy value carries Node's
 * other own keys (length, name, revocable). The other interns would answer
 * `hasOwnProperty(..., "prototype")` false where Node answers true. */
const BUILTIN_VALUE_OWN_KEYS_FAITHFUL: ReadonlySet<string> = new Set(["Proxy"]);

/** `Object.prototype.hasOwnProperty.call(<interned value>, key)` asks which
 * own keys the value has; it neither reads nor redefines a member. The
 * answer is Node's when the interned value's own keys are
 * (BUILTIN_VALUE_OWN_KEYS_FAITHFUL). */
function faithfulOwnKeyQuery(
  lowerer: Lowerer,
  callee: ts.PropertyAccessExpression,
  canonical: string,
): boolean {
  if (!BUILTIN_VALUE_OWN_KEYS_FAITHFUL.has(canonical) || callee.name.text !== "call") return false;
  const method = callee.expression;
  return (
    ts.isPropertyAccessExpression(method) &&
    method.name.text === "hasOwnProperty" &&
    ts.isPropertyAccessExpression(method.expression) &&
    method.expression.name.text === "prototype" &&
    stdlibGlobalNameOf(lowerer, method.expression.expression) === "Object"
  );
}

export function builtinGlobalValueAt(
  lowerer: Lowerer,
  expr: ts.Expression,
  canonical: string,
  loc: SrcLoc,
  js: boolean,
): IrExpr | null {
  // node:crypto's subtle export bound to a name: the Crypto object's own
  // SubtleCrypto, through the object the direct path initializes.
  if (canonical === "crypto.subtle") return lowerer.webcryptoSubtleValue(loc);
  // A namespace object models its own properties, so member reads and
  // reflection read it like any object.
  const namespace = js ? builtinNamespaceValue(lowerer, canonical, loc) : null;
  if (namespace !== null) return namespace;
  if (readsBuiltinGlobalMembers(expr)) return null;
  const value =
    builtinGlobalValue(canonical, loc, js) ??
    (js ? globalFunctionValue(lowerer, canonical, loc) : null);
  if (value === null) return null;
  let node: ts.Node = expr;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const call = node.parent;
  if (
    call !== undefined &&
    ts.isCallExpression(call) &&
    call.expression !== node &&
    ts.isPropertyAccessExpression(call.expression)
  ) {
    const callee = call.expression;
    const owner = stdlibGlobalNameOf(lowerer, callee.expression);
    const reflects =
      owner === "Reflect" ||
      (owner === "Object" && !BUILTIN_VALUE_REFLECTION.has(callee.name.text)) ||
      ((callee.name.text === "call" || callee.name.text === "apply") &&
        call.arguments.nodes[0] === node &&
        lowerer.isStdlibSymbol(
          lowerer.checker.getSymbolAtLocation(
            ts.isPropertyAccessExpression(callee.expression)
              ? callee.expression.name
              : callee.expression,
          ),
        ) &&
        !faithfulOwnKeyQuery(lowerer, callee, canonical));
    if (reflects && !answersOwnKeyProbe(lowerer, callee, call, node, expr)) {
      const name =
        owner !== null
          ? `${owner}.${callee.name.text}`
          : ts.getTextOfNode(callee).replace(/\s+/g, "");
      lowerer.noLowering(
        `${name}(${canonical}, ...)`,
        expr,
        "builtin constructor and function values model only name, length and constructor, so reflecting on or redefining their members has no lowering",
      );
    }
  }
  return value;
}

/** The `Object.prototype` methods whose answer for a builtin function value
 * follows from the own keys the interned value models: the two own-key
 * probes, and the tag `toString` answers. */
const BUILTIN_VALUE_OWN_KEY_PROBES: ReadonlySet<string> = new Set([
  "hasOwnProperty",
  "propertyIsEnumerable",
  "toString",
]);

/** The globals Node implements as ECMAScript intrinsic functions. Each value
 * owns exactly `length` and `name`, the two properties the interned function
 * value models, and no `prototype`. */
const INTRINSIC_FUNCTION_GLOBALS: ReadonlySet<string> = new Set([
  "eval",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "escape",
  "unescape",
]);

/** Whether `callee` is `Object.prototype.<probe>.call` (`probe` one of
 * BUILTIN_VALUE_OWN_KEY_PROBES) handing the builtin global `expr` to a probe
 * the value answers exactly. The interned function value models a function's
 * own `length` and `name` and nothing else, so:
 *
 * - the tag `toString` answers for every function value;
 * - an intrinsic function global owns exactly those two keys, so any key
 *   answers Node's question;
 * - an ordinary lib-declared function (`setTimeout`, `atob`) also owns
 *   `prototype`, which the interned value does not describe, so a probe that
 *   could name it keeps the fence — a computed key could always be
 *   `"prototype"`;
 * - every other builtin global read as a value (a constructor or namespace
 *   interface) owns `prototype` and its statics, which the interned value
 *   does not describe either, so those keep the fence too. */
function answersOwnKeyProbe(
  lowerer: Lowerer,
  callee: ts.PropertyAccessExpression,
  call: ts.CallExpression,
  value: ts.Node,
  expr: ts.Expression,
): boolean {
  if (callee.name.text !== "call" || call.arguments.nodes[0] !== value) return false;
  const method = callee.expression;
  if (!ts.isPropertyAccessExpression(method) || !BUILTIN_VALUE_OWN_KEY_PROBES.has(method.name.text))
    return false;
  const prototype = method.expression;
  if (
    !ts.isPropertyAccessExpression(prototype) ||
    prototype.name.text !== "prototype" ||
    !lowerer.isStdlibGlobal(prototype.expression, "Object") ||
    !lowerer.isStdlibMember(method)
  )
    return false;
  const name = stdlibGlobalNameOf(lowerer, expr);
  if (name === null) return false;
  const symbol = lowerer.typeOf(expr).getSymbol();
  if (
    symbol === undefined ||
    !lowerer.isStdlibSymbol(symbol) ||
    !symbol.declarations.some((d) => ts.isFunctionDeclaration(d))
  )
    return false;
  if (method.name.text === "toString") return true;
  if (INTRINSIC_FUNCTION_GLOBALS.has(name)) return true;
  const key = call.arguments.nodes[1];
  return key !== undefined && ts.isStringLiteral(key) && key.text !== "prototype";
}

/** Whether the stdlib global `expr` is read for its members (`Map.prototype`,
 * `Date["UTC"]`, `"prototype" in Map`) rather than as a value. Those reads
 * keep the global's member lowerings and fences: its interned function value
 * models only BUILTIN_VALUE_MEMBERS. */
function readsBuiltinGlobalMembers(expr: ts.Expression): boolean {
  let node: ts.Node = expr;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node)
    return !BUILTIN_VALUE_MEMBERS.has(parent.name.text);
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return true;
  return (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    parent.right === node
  );
}

/** Reports SC2020 when `access` reads a stdlib static member or the
 * prototype of a builtin constructor with an interned function value through
 * a receiver the checker types as the constructor's static side
 * (`MapConstructor`); null otherwise. Calls that lower statically never
 * reach the member read. */
function fenceBuiltinConstructorStaticRead(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): null {
  if (BUILTIN_VALUE_MEMBERS.has(access.name.text)) return null;
  const symbol = lowerer.typeOf(access.expression).getSymbol();
  if (
    symbol !== undefined &&
    ts.symbolName(symbol).endsWith("Constructor") &&
    GLOBAL_CONSTRUCTOR_VALUES.has(ts.symbolName(symbol).slice(0, -"Constructor".length)) &&
    !ERROR_CONSTRUCTOR_VALUES.has(ts.symbolName(symbol).slice(0, -"Constructor".length)) &&
    lowerer.isStdlibSymbol(symbol)
  )
    lowerer.stdlibMemberFence(access);
  return null;
}

/** The Buffer statics the Buffer function's value holds
 * (scr_buffer_constructor_value). */
const BUFFER_VALUE_STATICS: ReadonlySet<string> = new Set([
  "from",
  "copyBytesFrom",
  "of",
  "alloc",
  "allocUnsafe",
  "allocUnsafeSlow",
  "isBuffer",
  "compare",
  "isEncoding",
  "concat",
  "byteLength",
]);

/** Object.prototype members a plain record inherits, read as values. */
const OBJECT_PROTOTYPE_VALUE_READS: ReadonlySet<string> = new Set([
  "constructor",
  "valueOf",
  "toString",
  "hasOwnProperty",
  "propertyIsEnumerable",
]);

/** The method names each weak collection's prototype declares. */
const WEAK_COLLECTION_METHOD_NAMES: Record<"WeakMap" | "WeakSet", ReadonlySet<string>> = {
  WeakMap: new Set(["get", "set", "has", "delete"]),
  WeakSet: new Set(["add", "has", "delete"]),
};

/** A weak-collection method read as a VALUE (`wm.has`, the
 * `map.has.call(x, k)` brand-check tests): the runtime's interned prototype
 * function for that name, which applies the method to its own receiver and
 * throws Node's brand-check TypeError when that receiver is not a
 * WeakMap/WeakSet. A receiver typed `WeakMap | WeakSet` picks the function by
 * the collection the value holds, and one that admits `null`/`undefined`
 * throws the property-read TypeError the read itself throws in Node. Only
 * JavaScript sources take this path: a typed source keeps its refusal (the
 * checker's signature has no value form). The receiver expression still runs
 * for its effects. */
function weakCollectionMethodValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  prototypes: readonly ("WeakMap" | "WeakSet")[],
  nullable: boolean,
  name: string,
): IrExpr {
  const loc = locOf(expr);
  const method = (prototype: "WeakMap" | "WeakSet"): IrExpr =>
    WEAK_COLLECTION_METHOD_NAMES[prototype].has(name)
      ? {
          kind: "libCall",
          fn: "dyn.builtinMethod",
          args: [
            { kind: "strLit", value: prototype, type: STRING, loc },
            { kind: "strLit", value: name, type: STRING, loc: locOf(expr.name) },
          ],
          type: DYN,
          loc,
        }
      : // The collection without the method reads it as undefined.
        dynUndefinedExpr(loc);
  const receiver = lowerer.lowerExpr(expr.expression);
  if (!nullable && prototypes.length === 1) {
    const value = method(prototypes[0]!);
    return isSafeToDiscard(receiver)
      ? value
      : {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(expr.expression) }],
          result: value,
          type: DYN,
          loc,
        };
  }
  // The receiver answers the kind and unit tests below, so it waits in a
  // hidden local.
  const held = lowerer.declareHiddenLocal("%weakRecv", DYN);
  const ref = (): IrExpr => varRef(held.id, DYN, loc);
  let value: IrExpr = method(prototypes[0]!);
  if (prototypes.length > 1)
    value = {
      kind: "ternary",
      cond: { kind: "libCall", fn: "weakMap.is", args: [ref()], type: BOOL, loc },
      then: method("WeakMap"),
      else_: method("WeakSet"),
      type: DYN,
      loc,
    };
  if (nullable)
    value = {
      kind: "ternary",
      cond: { kind: "dynTest", test: "nullish", value: ref(), type: BOOL, loc },
      // Node throws from the read itself, naming the unit and the member.
      then: {
        kind: "dynKeyGet",
        value: ref(),
        key: { kind: "strLit", value: name, type: STRING, loc },
        type: DYN,
        loc,
      },
      else_: value,
      type: DYN,
      loc,
    };
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "varDecl",
        localId: held.id,
        init: lowerer.coerceInto(expr.expression, receiver, DYN),
        loc,
      },
    ],
    result: value,
    type: DYN,
    loc,
  };
}

/** Whether `expr` is the callee of a call (`o.toString()`), which keeps its
 * call lowering rather than reading the member as a value. */
function isCalleeOf(expr: ts.PropertyAccessExpression): boolean {
  let node: ts.Node = expr;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  return (
    parent !== undefined &&
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.expression === node
  );
}

/** The constructor a primitive dynamic value answers for `.constructor`:
 * the same interned closure the `Number`/`String`/`Boolean`/`BigInt`
 * identifiers read (dequal's `(ctor = foo.constructor) === bar.constructor`
 * over numbers), or `otherwise` for non-primitives. `value` must be safe to
 * read repeatedly. */
export function primitiveConstructorOr(
  lowerer: Lowerer,
  value: IrExpr,
  otherwise: IrExpr,
  loc: SrcLoc,
): IrExpr {
  let result = otherwise;
  for (const [test, name] of [
    ["bigint", "BigInt"],
    ["boolean", "Boolean"],
    ["string", "String"],
    ["number", "Number"],
  ] as const) {
    result = {
      kind: "ternary",
      cond: { kind: "dynTest", test, value, type: BOOL, loc },
      then: {
        kind: "dynFrom",
        value: primitiveCtorClosure(lowerer, name, loc),
        type: DYN,
        loc,
      },
      else_: result,
      type: DYN,
      loc,
    };
  }
  return result;
}

/** True when `access` reads a member that JavaScript sources attach to a
 * function by assignment (`fn.member = value`): the receiver's type is
 * callable and every declaration of the member is such an assignment in a
 * JS file. */
function jsFunctionExpandoMember(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  if (access.questionDotToken || !ts.isIdentifier(access.name)) return false;
  const recvType = lowerer.typeOf(access.expression);
  if (lowerer.checker.getCallSignatures(recvType).length === 0) return false;
  const member = lowerer.checker.getPropertyOfType(recvType, access.name.text);
  const decls = member ? member.declarations : [];
  return (
    decls.length > 0 &&
    decls.every((d) => {
      if (!isJsSourceFile(ts.getSourceFileOfNode(d))) return false;
      const assign = ts.isBinaryExpression(d) ? d : d.parent;
      return (
        assign !== undefined &&
        ts.isBinaryExpression(assign) &&
        assign.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(assign.left)
      );
    })
  );
}

/** Whether the checker declares `name` as a property of `receiver`'s type
 * (as opposed to reading it through an index signature). */
export function declaredMemberOf(lowerer: Lowerer, receiver: ts.Expression, name: string): boolean {
  const symbol = lowerer.checker.getPropertyOfType(lowerer.typeOf(receiver), name);
  return !!symbol && symbol.declarations.length > 0;
}

/** Whether `expr` reads Promise.prototype, directly or as
 * `promise.constructor.prototype`. The checker types it Promise<any>, but
 * the value is an ordinary object, so a binding inferred from it stays
 * checked-dynamic (as in Node, promise methods called on it throw). */
export function isPromisePrototypeRead(lowerer: Lowerer, expr: ts.Expression | undefined): boolean {
  if (!expr) return false;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken) return false;
  if (expr.name.text !== "prototype") return false;
  if (lowerer.stdlibGlobalMember(expr, "Promise") === "prototype") return true;
  const inner = expr.expression;
  return (
    ts.isPropertyAccessExpression(inner) &&
    !inner.questionDotToken &&
    inner.name.text === "constructor" &&
    lowerer.mapTypeOf(lowerer.typeOf(inner.expression))?.kind === "promise"
  );
}

/** `<Class>.prototype` read in a JavaScript source: the runtime's
 * %<Class>.prototype% object (property-access.ts lowers the read to
 * `dyn.collectionPrototype`), which the checker types `Set<any>` /
 * `Map<any, any>` but which is an ordinary object, so a slot holds it as a
 * checked-dynamic value. */
export function isCollectionPrototypeRead(
  lowerer: Lowerer,
  expr: ts.Expression | undefined,
): boolean {
  return dynCollectionPrototypeClass(lowerer, expr) !== null;
}

/** `<Class>.prototype` read as a value: the class, or null for any other
 * expression. A JavaScript source lowers the read to the runtime's
 * %<Class>.prototype% object. */
export function dynCollectionPrototypeClass(
  lowerer: Lowerer,
  expr: ts.Expression | undefined,
): DynCollectionClass | null {
  if (!expr || !isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken) return null;
  for (const name of DYN_COLLECTION_CLASSES)
    if (lowerer.stdlibGlobalMember(expr, name) === "prototype") return name;
  return null;
}

/** Whether `expr` reads DataView.prototype, or a member read through it, in
 * a JavaScript source. The checker types the read DataView — whose lowering
 * is a bytes view — but the value is the prototype OBJECT
 * (dyn.dataViewPrototype), so a binding inferred from it stays
 * checked-dynamic: the bytes extraction would throw where Node answers the
 * object. */
export function isDataViewPrototypeRead(
  lowerer: Lowerer,
  expr: ts.Expression | undefined,
): boolean {
  if (!expr) return false;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken) return false;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return false;
  if (lowerer.stdlibGlobalMember(expr, "DataView") === "prototype") return true;
  return (
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "DataView") === "prototype"
  );
}

/** A promise's `constructor` (the Promise constructor value), and
 * Promise.prototype read as `promise.constructor.prototype` or
 * `Promise.prototype` (execa's `(async () => {})().constructor.prototype`):
 * an object holding the runtime's then, catch and finally (thenables.ts).
 * Null for other reads. */
function lowerPromiseConstructorRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  const loc = locOf(expr);
  const isPromise = (node: ts.Expression): boolean =>
    lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "promise";
  if (expr.name.text === "prototype") {
    if (lowerer.stdlibGlobalMember(expr, "Promise") === "prototype")
      return promisePrototypeValue(lowerer, loc);
    const inner = expr.expression;
    if (
      ts.isPropertyAccessExpression(inner) &&
      !inner.questionDotToken &&
      inner.name.text === "constructor" &&
      isPromise(inner.expression)
    ) {
      const receiver = lowerer.lowerExpr(inner.expression);
      const prototype = promisePrototypeValue(lowerer, loc);
      return isSafeToDiscard(receiver)
        ? prototype
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: receiver, loc }],
            result: prototype,
            type: DYN,
            loc,
          };
    }
    return null;
  }
  if (expr.name.text === "constructor" && isPromise(expr.expression)) {
    const receiver = lowerer.lowerExpr(expr.expression);
    const ctor = builtinGlobalValue("Promise", loc)!;
    return isSafeToDiscard(receiver)
      ? ctor
      : {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: receiver, loc }],
          result: ctor,
          type: DYN,
          loc,
        };
  }
  return null;
}

/** Whether a named function expression refers to itself by name in its
 * body (a recursive call, or the function escaping under its own name). */
function referencesOwnName(lowerer: Lowerer, fn: ts.Node): boolean {
  if (!ts.isFunctionExpression(fn) || fn.name === undefined || fn.body === undefined) return false;
  const self = lowerer.checker.getSymbolAtLocation(fn.name);
  if (self === undefined) return false;
  const name = fn.name.text;
  let found = false;
  ts.walkPreorder(fn.body, (node) => {
    if (found) return "stop";
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      lowerer.checker.getSymbolAtLocation(node) === self
    )
      found = true;
    return undefined;
  });
  return found;
}

/** The argument count every caller passes a function expression whose
 * value flows into a function type (argument-counts.ts contextualCallCount). */
function contextualArgumentCount(lowerer: Lowerer, fn: ts.Node): number | "varies" | null {
  return ts.isFunctionExpression(fn) ? contextualCallCount(lowerer, fn) : null;
}

/** Whether the program writes `name` on the global object `receiver`
 * spells, by any spelling (global-object-writes.ts). */
function writesGlobalMember(lowerer: Lowerer, receiver: ts.Expression, name: string): boolean {
  const writes = globalObjectWrites(lowerer, lowerer.typeOf(staticallySelected(lowerer, receiver)));
  return writes.computed || writes.names.has(name);
}

/** The value the bare name of a built-in global reads, or null where the
 * name has none (its read is refused). The refusal's diagnostics are
 * dropped: the caller answers the read another way. */
function bareBuiltinValue(lowerer: Lowerer, name: ts.Identifier, loc: SrcLoc): IrExpr | null {
  const saved = lowerer.diagSink;
  const captured: typeof lowerer.diags = [];
  lowerer.diagSink = captured;
  let value: IrExpr;
  try {
    value = lowerIdentifierExpr(lowerer, name, loc);
  } catch (error) {
    lowerer.diagSink = saved;
    if (error instanceof PoisonError) return null;
    throw error;
  }
  lowerer.diagSink = saved;
  for (const diagnostic of captured) lowerer.pushDiag(diagnostic);
  return value;
}

/** Whether the built-in global `name` names is a function or a constructor. */
function builtinGlobalIsCallable(lowerer: Lowerer, name: ts.Identifier): boolean {
  const type = lowerer.typeOf(name);
  return (
    lowerer.checker.getCallSignatures(type).length !== 0 ||
    lowerer.checker.getConstructSignatures(type).length !== 0
  );
}

/** The property names the program assigns on the global object, through
 * `globalThis` or a binding of its type (`(_a = globalThis).x = v`). */
function globalThisWrittenNames(lowerer: Lowerer, globalType: ts.Type): Set<string> {
  const known = lowerer.globalThisWrittenNames;
  if (known) return known;
  const names = new Set<string>();
  lowerer.globalThisWrittenNames = names;
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile || !ts.sourceTextIncludes(sf, "globalThis")) continue;
    ts.walkPreorder(sf, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
          node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken)
      ) {
        if (
          ts.isPropertyAccessExpression(node.left) &&
          lowerer.typeOf(node.left.expression) === globalType
        )
          names.add(node.left.name.text);
        // A write by computed name may store any name: every read of a
        // name the program does not declare consults the global object.
        if (
          ts.isElementAccessExpression(node.left) &&
          lowerer.typeOf(node.left.expression) === globalType
        ) {
          if (ts.isStringLiteralLike(node.left.argumentExpression))
            names.add(node.left.argumentExpression.text);
          else lowerer.globalThisComputedWrite = true;
        }
      }
      return undefined;
    });
  }
  return names;
}

/** `Number.prototype` / `Boolean.prototype` in a JavaScript source: the
 * prototype object the checked-dynamic world builds (with its methods), or
 * one of its members read as a value. Typed sources keep their own
 * lowering, so no typed program links the unit that builds it. */
function jsPrimitivePrototypeValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  const loc = locOf(expr);
  const value = (kind: "Number" | "Boolean"): IrExpr =>
    kind === "Boolean"
      ? // The wrapper unit's Boolean.prototype is the object Boolean
        // instances inherit from, so its valueOf/toString are the interned
        // members and accept a primitive boolean or a Boolean wrapper
        // receiver (the dyn.builtinPrototype builder takes only the kind's
        // primitives).
        {
          kind: "libCall",
          fn: "wrapper.booleanPrototype",
          args: [lowerer.coerceToExpected(primitiveCtorClosure(lowerer, kind, loc), DYN)],
          type: DYN,
          loc,
        }
      : {
          kind: "libCall",
          fn: "dyn.builtinPrototype",
          args: [
            { kind: "strLit", value: kind, type: STRING, loc },
            // The compiled constructor value the prototype belongs to: the
            // unit answers it as the constructor's `prototype` member, so
            // `Object(1).constructor.prototype === Number.prototype`.
            lowerer.coerceToExpected(primitiveCtorClosure(lowerer, kind, loc), DYN),
          ],
          type: DYN,
          loc,
        };
  const receiver = expr.expression;
  if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === "prototype") {
    const kind = primitivePrototypeKind(lowerer, receiver);
    if (!kind) return null;
    return {
      kind: "dynKeyGet",
      value: value(kind),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr.name) },
      type: DYN,
      loc,
    };
  }
  const kind = primitivePrototypeKind(lowerer, expr);
  return kind ? value(kind) : null;
}

/** Whether `expr` names `Number.prototype` or `Boolean.prototype` in a
 * JavaScript source, which lowers to the prototype object above rather than
 * to the wrapper interface's numeric/boolean value. */
export function isPrimitivePrototypeRead(lowerer: Lowerer, expr: ts.Expression): boolean {
  return primitivePrototypeKind(lowerer, expr) !== null;
}

/** The kind whose prototype `expr` names (`Number.prototype`) in a
 * JavaScript source, if any. */
function primitivePrototypeKind(
  lowerer: Lowerer,
  expr: ts.Expression,
): "Number" | "Boolean" | null {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "prototype") return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  if (lowerer.stdlibGlobalMember(expr, "Number") === "prototype") return "Number";
  if (lowerer.stdlibGlobalMember(expr, "Boolean") === "prototype") return "Boolean";
  return null;
}

/** The record a member write through an assertion to `any` addresses:
 * `(p as any).k = v` names `p`. Null when the receiver is not asserted to
 * `any`, or the operand is not a record (a class instance, an array and a
 * function keep their own dynamic member writes). */
function anyAssertedRecordOperand(
  lowerer: Lowerer,
  receiver: ts.Expression,
): ReturnType<typeof erasedRecordOperand> {
  if ((lowerer.typeOf(receiver).flags & ts.TypeFlags.Any) === 0) return null;
  const erased = erasedRecordOperand(lowerer, receiver);
  if (erased === null) return null;
  const shape = lowerer.shapes.get(erased.layout.shapeId);
  return shape && !shape.tuple ? erased : null;
}

/** The reason `(p as any).k = v` is refused when the record `p` names does
 * not declare `k`: Node adds the property to the object, and a native
 * record has no slot for it. Null for every other write. */
export function anyAssertedUndeclaredWrite(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): string | null {
  const erased = anyAssertedRecordOperand(lowerer, access.expression);
  if (erased === null) return null;
  const shape = lowerer.shapes.get(erased.layout.shapeId);
  if (!shape || shape.fields.some((f) => f.name === access.name.text)) return null;
  return `writing '${access.name.text}' through an assertion to 'any' on a '${lowerer.fmt(erased.layout)}' value, whose layout does not declare it (Node adds the property to the object; a native record has no slot for an undeclared member — declare '${access.name.text}' on the value's type)`;
}
